// Utilitaires Forge partagés avec Retouche (réglages, scripts MultiDiffusion, super résolution)
// et codec PNG Info (lecture/écriture des métadonnées `parameters` à l'ouverture et à l'export PNG).
'use strict';
(() => {
  const C = KS.cmd, G = KS.gen;
  const DEF = {
    size: { w: 1024, h: 1024 },
    i2iStrength: 0.5,
    md: { factor: 1.5, upscaler: '', tile: 1024, overlap: 64, method: 'Mixture of Diffusers', denoise: 0.3, steps: 20 },
    hr: { enabled: false, scale: 1.5, upscaler: '', steps: 0, denoise: 0.4, cfg: 0 },
    refiner: { model: '', at: 0.8 },
    batchCount: 1, varSeed: -1, varStrength: 0,
    sketchStrength: 0.85, inpaintFill: 1, maskBlur: 8, inpaintPad: 96, inpaintArea: 'zone', softInpaint: false, neverOom: false,
  };
  G.studio = () => {
    const s = G.settings(), o = { ...DEF };
    for (const k in s) if (s[k] !== undefined) o[k] = s[k];
    for (const k of ['size', 'md', 'hr', 'refiner']) o[k] = { ...DEF[k], ...(s[k] || {}) };
    return o;
  };

  /* ---------------------------------------------------------------- scripts (MultiDiffusion) */
  G.scriptsFor = async (st, kind, opt = {}) => {
    const s = {};
    if (opt.md) { const m = st.md || DEF.md; s['MultiDiffusion Integrated'] = { args: [true, m.method, +m.tile, +m.tile, +m.overlap, 1] }; }
    return s;
  };
  G.addScripts = (payload, scripts) => {
    if (scripts && typeof scripts.then === 'function') throw new Error('scripts asynchrones');
    if (!scripts || !Object.keys(scripts).length) return;
    payload.alwayson_scripts = { ...(payload.alwayson_scripts || {}), ...scripts };
  };

  /* ---------------------------------------------------------------- agrandir et détailler */
  C.upscaleDetail = () => C.superResolution({ method: 'gen' });

  /* ---------------------------------------------------------------- PNG Info */
  // Paramètres de génération rangés dans les PNG (bloc « parameters », comme Forge) : lus à l'ouverture,
  // réécrits à l'export, et renvoyables au Studio.
  const PNG = KS.png = {};
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = bytes => { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const isPng = u8 => u8 && u8.length > 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47;
  const inflate = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  PNG.readText = async u8 => {
    const out = {};
    if (!isPng(u8)) return out;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), dec = new TextDecoder('utf-8'), lat = new TextDecoder('latin1');
    for (let o = 8; o + 12 <= u8.length;) {
      const len = dv.getUint32(o);
      if (o + 12 + len > u8.length) break;
      const type = String.fromCharCode(u8[o + 4], u8[o + 5], u8[o + 6], u8[o + 7]), data = u8.subarray(o + 8, o + 8 + len);
      if (type === 'tEXt') { const z = data.indexOf(0); if (z > 0) out[lat.decode(data.subarray(0, z))] = lat.decode(data.subarray(z + 1)); }
      else if (type === 'iTXt') {
        const z = data.indexOf(0);
        if (z > 0 && z + 3 <= data.length) {
          const key = lat.decode(data.subarray(0, z)), comp = data[z + 1];
          const z1 = data.indexOf(0, z + 3);
          const z2 = z1 >= 0 ? data.indexOf(0, z1 + 1) : -1;
          if (z2 >= 0) {
            const body = data.subarray(z2 + 1);
            try { out[key] = dec.decode(comp ? await inflate(body) : body); } catch { /* bloc illisible */ }
          }
        }
      } else if (type === 'zTXt') { const z = data.indexOf(0); if (z > 0 && z + 2 <= data.length) try { out[lat.decode(data.subarray(0, z))] = lat.decode(await inflate(data.subarray(z + 2))); } catch { /* rien */ } }
      if (type === 'IEND') break;
      o += 12 + len;
    }
    return out;
  };
  // Le PNG a-t-il déjà un bloc texte de cette clé (tEXt, iTXt ou zTXt) ? Saute de bloc en bloc sans lire les pixels.
  PNG.hasText = (u8, key) => {
    if (!isPng(u8)) return false;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), k = new TextEncoder().encode(key + '\0');
    for (let o = 8; o + 12 <= u8.length;) {
      const len = dv.getUint32(o);
      if (o + 12 + len > u8.length) return false;
      const type = String.fromCharCode(u8[o + 4], u8[o + 5], u8[o + 6], u8[o + 7]);
      if (type === 'IEND') return false;
      if ((type === 'tEXt' || type === 'iTXt' || type === 'zTXt') && len >= k.length && k.every((b, i) => u8[o + 8 + i] === b)) return true;
      o += 12 + len;
    }
    return false;
  };
  // Ajoute (ou remplace) un bloc texte UTF-8 (iTXt) juste avant la fin du PNG
  PNG.writeText = (u8, key, text) => {
    if (!isPng(u8)) return u8;
    const enc = new TextEncoder(), k = enc.encode(key), k0 = enc.encode(key + '\0'), t = enc.encode(text);
    const data = new Uint8Array(k.length + 5 + t.length); data.set(k, 0); data.set(t, k.length + 5);
    const chunk = new Uint8Array(12 + data.length), cv = new DataView(chunk.buffer);
    cv.setUint32(0, data.length); chunk.set(enc.encode('iTXt'), 4); chunk.set(data, 8);
    cv.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const parts = [u8.subarray(0, 8)];
    let o = 8, foundEnd = false;
    while (o + 12 <= u8.length) {
      const len = dv.getUint32(o);
      if (o + 12 + len > u8.length) return u8;
      const type = String.fromCharCode(u8[o + 4], u8[o + 5], u8[o + 6], u8[o + 7]);
      if (type === 'IEND') { parts.push(chunk, u8.subarray(o, o + 12 + len)); foundEnd = true; break; }
      const sameKey = (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') && len >= k0.length && k0.every((b, i) => u8[o + 8 + i] === b);
      if (!sameKey) parts.push(u8.subarray(o, o + 12 + len));
      o += 12 + len;
    }
    if (!foundEnd) return u8;
    const total = parts.reduce((n, p) => n + p.length, 0), out = new Uint8Array(total);
    let pos = 0; for (const p of parts) { out.set(p, pos); pos += p.length; }
    return out;
  };
  // Infotexte de Forge / A1111 → { prompt, negative, params: { Steps, Sampler… }, loras: [{ name, weight }] }
  PNG.parseInfo = text => {
    const lines = String(text || '').replace(/\r/g, '').split('\n');
    let pi = -1; for (let i = lines.length - 1; i >= 0; i--) if (/^Steps: /.test(lines[i])) { pi = i; break; }
    const head = (pi >= 0 ? lines.slice(0, pi) : lines).join('\n');
    const ni = head.indexOf('\nNegative prompt:');
    const prompt = (ni >= 0 ? head.slice(0, ni) : head.startsWith('Negative prompt:') ? '' : head).trim();
    const negative = ni >= 0 ? head.slice(ni + 17).trim() : head.startsWith('Negative prompt:') ? head.slice(16).trim() : '';
    const params = {};
    if (pi >= 0) for (const m of lines.slice(pi).join(', ').matchAll(/\s*([\w ./+-]+?):\s*("(?:\\.|[^\\"])*"|[^,]*)(?:,|$)/g)) params[m[1].trim()] = m[2].trim().replace(/^"|"$/g, '');
    const loras = [...prompt.matchAll(/<lora:([^:>]+):?([-\d.]*)>/g)].map(m => ({ name: m[1], weight: m[2] ? +m[2] : 1 }));
    return { prompt, negative, params, loras };
  };

  // Ouverture : lire les paramètres ; export PNG : les réécrire
  const io = KS.io;
  const decode0 = io.decode, encode0 = io.encode;
  io.decode = async f => {
    const doc = await decode0(f);
    try { if (doc && /\.png$/i.test(f.name)) { const t = await PNG.readText(f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data)); if (t.parameters) doc.genInfo = t.parameters; } } catch { /* rien */ }
    return doc;
  };
  io.encode = async (doc, fmt, opts = {}) => {
    const data = await encode0(doc, fmt, opts);
    if (fmt === 'png' && doc && doc.genInfo && KS.prefs.keepGenInfo !== false) return PNG.writeText(data, 'parameters', doc.genInfo);
    return data;
  };
})();
