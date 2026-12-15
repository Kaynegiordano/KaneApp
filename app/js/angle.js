// Angle v2 : deux moteurs complémentaires dans Studio IA :
// 1. Caméra IA (360°, recommandé) : extrait le squelette 133 pts (GPU), le reprojette en 3D sous n'importe
//    quel angle (Face, ¾, Profil, Dos, Plongée, Contre-plongée, Dutch, Zoom), verrouille l'identité et le
//    style via Anima-Ref-Adapter (Offset-RoPE asymétrique) et réécrit automatiquement les tags caméra.
// 2. Parallaxe pixels (0–15°) : relief Depth Anything V2 texturé en 3D + retouche inpaint des zones découvertes.
'use strict';
(() => {
  const U = KS.util, h = KS.h, N = KS.native, G = KS.gen;
  const D = () => KS.state.doc;
  const F = () => KS.fxui;
  const AC = () => KS.angleCamera;
  const FOV = 40;

  /* ---------------------------------------------------------------- réglages mémorisés */
  const hasKctrl = () => !!(N && N.forgeKctrlExtract);
  const DEF = {
    v: 2,
    mode: hasKctrl() ? 'ai' : 'parallax',
    yaw: 0, pitch: 0, roll: 0, zoom: 1,
    // Caméra IA
    poseStrength: 0.85, poseEnd: 0.72, usePose: true,
    useRef: true, refStrength: 1.0, refGuidance: 3.0, refEnd: 0.65,
    autoTags: true, showGhost: true,
    // Parallaxe pixels (2.5D)
    relief: 1, edge: 0.05, strength: 1, unify: 0.2, showMask: true,
    // Commun
    count: 2, prompt: '', negative: '',
    sampler: 'SEEDS 3', scheduler: 'Beta57', steps: 22,
  };
  const saved = KS.prefs.angle;
  const P = Object.assign({}, DEF, saved && (saved.v === 2 || saved.v === 1) ? { ...saved, v: 2 } : {});
  if (!hasKctrl()) P.mode = 'parallax';
  const save = U.debounce(() => { KS.prefs.angle = P; KS.prefs.save(); }, 400);

  let T = null, Orbit = null, loading = null;
  const S = {
    src: null, name: '', info: '',
    // Caméra IA
    pose: null, projected: null, kctrlInfo: null, dlPoll: null, stage: null, hud: null, sphere: null,
    // Parallaxe pixels (Three.js)
    depth: null, grid: null, renderer: null, scene: null, camera: null, orbit: null, mesh: null, pivot: null,
    matView: null, matColor: null, matMask: null, tex: null,
    // Commun
    result: null, before: false, dirty: true, busy: false, statusText: '', holes: 0,
  };
  let root = null, view = null, side = null, ro = null, raf = 0;

  const forgeUrl = () => (G.settings && G.settings().forgeUrl) || 'http://127.0.0.1:7860';
  const scaled = (src, w, hh) => { const c = U.canvas(w, hh), x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, w, hh); return c; };
  const pngBytes = async c => new Uint8Array(await (await U.blobFromCanvas(c)).arrayBuffer());
  const b64FromCanvas = async c => {
    const bytes = await pngBytes(c);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };

  function loadThree() {
    if (!loading) loading = (async () => {
      T = await import('../vendor/three/three.module.min.js');
      Orbit = (await import('../vendor/three/OrbitControls.js')).OrbitControls;
    })().catch(e => { loading = null; throw e; });
    return loading;
  }

  /* ---------------------------------------------------------------- relief (Depth Anything V2) */
  let depthOk = false;
  async function depthReady() {
    if (depthOk) return true;
    if (!N || !N.aiDepth) return false;
    const m = (await N.aiStatus()).find(x => x.id === 'depth');
    if (!m) return false;
    if (m.installed) return (depthOk = true);
    const id = await KS.ai.downloadDialog([m], {
      title: 'Télécharger le modèle de relief',
      text: 'Le mode Parallaxe pixels calcule le relief de l’image avec Depth Anything V2 Large (1,3 Go, usage personnel), entièrement sur votre PC avec la carte graphique.',
    });
    return (depthOk = !!id);
  }
  async function computeDepth(src) {
    const k = 994 / Math.max(src.width, src.height);
    const w = Math.max(14, Math.round(src.width * k / 14) * 14), hh = Math.max(14, Math.round(src.height * k / 14) * 14);
    const c = U.canvas(w, hh), x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, w, hh); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, w, hh);
    const px = x.getImageData(0, 0, w, hh).data, n = w * hh, input = new Float32Array(3 * n);
    const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    for (let i = 0; i < n; i++) for (let ch = 0; ch < 3; ch++) input[ch * n + i] = (px[i * 4 + ch] / 255 - mean[ch]) / std[ch];
    const r = await N.aiDepth(input, w, hh);
    if (!r.ok) throw new Error(r.error);
    const dims = r.dims, ow = dims[dims.length - 1], oh = dims[dims.length - 2], d = r.depth;
    const sample = []; for (let i = 0; i < d.length; i += 7) sample.push(d[i]);
    sample.sort((a, b) => a - b);
    const lo = sample[Math.floor(sample.length * 0.01)], hi = sample[Math.floor(sample.length * 0.995)], s = 1 / ((hi - lo) || 1);
    const out = new Float32Array(d.length);
    for (let i = 0; i < d.length; i++) out[i] = U.clamp((d[i] - lo) * s, 0, 1);
    return { d: out, w: ow, h: oh, ep: r.ep };
  }

  /* ---------------------------------------------------------------- relief 3D (mode Parallaxe) */
  function gridOf() {
    const src = S.src, k = Math.min(1, 1024 / Math.max(src.width, src.height));
    const gw = Math.max(2, Math.round(src.width * k)) + 1, gh = Math.max(2, Math.round(src.height * k)) + 1;
    const { d, w, h: dh } = S.depth, g = new Float32Array(gw * gh);
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
      const fx = i / (gw - 1) * (w - 1), fy = j / (gh - 1) * (dh - 1), x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(dh - 1, y0 + 1), ax = fx - x0, ay = fy - y0;
      g[j * gw + i] = (d[y0 * w + x0] * (1 - ax) + d[y0 * w + x1] * ax) * (1 - ay) + (d[y1 * w + x0] * (1 - ax) + d[y1 * w + x1] * ax) * ay;
    }
    const sharp = new Float32Array(g), R = 2;
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
      let mn = 1, mx = 0;
      for (let y = Math.max(0, j - R); y <= Math.min(gh - 1, j + R); y++) for (let x = Math.max(0, i - R); x <= Math.min(gw - 1, i + R); x++) { const v = g[y * gw + x]; if (v < mn) mn = v; if (v > mx) mx = v; }
      if (mx - mn > 0.06) { const v = g[j * gw + i]; sharp[j * gw + i] = v - mn < mx - v ? mn : mx; }
    }
    return { g: sharp, gw, gh };
  }
  const zOf = (v, zf) => 1 / (v * (1 - 1 / zf) + 1 / zf);
  function buildMesh() {
    if (!S.grid || !T || !S.scene) return;
    const { g, gw, gh } = S.grid, n = gw * gh, zf = 1 + 0.8 * P.relief;
    const t = Math.tan(FOV * Math.PI / 360), aspect = S.src.width / S.src.height;
    const pos = new Float32Array(n * 3), uv = new Float32Array(n * 2);
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
      const p = j * gw + i, u = i / (gw - 1), v = j / (gh - 1), z = zOf(g[p], zf);
      pos[p * 3] = (u * 2 - 1) * t * aspect * z; pos[p * 3 + 1] = (1 - v * 2) * t * z; pos[p * 3 + 2] = -z;
      uv[p * 2] = u; uv[p * 2 + 1] = 1 - v;
    }
    const idx = new Uint32Array((gw - 1) * (gh - 1) * 6); let m = 0;
    const tau = P.edge;
    for (let j = 0; j < gh - 1; j++) for (let i = 0; i < gw - 1; i++) {
      const a = j * gw + i, b = a + 1, c = a + gw, e = c + 1;
      const mn = Math.min(g[a], g[b], g[c], g[e]), mx = Math.max(g[a], g[b], g[c], g[e]);
      if (mx - mn > tau) continue;
      idx[m++] = a; idx[m++] = c; idx[m++] = b; idx[m++] = b; idx[m++] = c; idx[m++] = e;
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
    geo.setIndex(new T.BufferAttribute(idx.subarray(0, m), 1));
    if (S.mesh) { S.mesh.geometry.dispose(); S.mesh.geometry = geo; }
    else { S.mesh = new T.Mesh(geo, S.matView); S.mesh.frustumCulled = false; S.scene.add(S.mesh); }
    const near = []; for (let p = 0; p < n; p += 3) if (g[p] > 0.55) near.push(g[p]);
    near.sort((a, b) => a - b);
    const zp = zOf(near.length > 50 ? near[near.length >> 1] : 0.5, zf);
    S.pivot = new T.Vector3(0, 0, -zp);
    S.dirty = true;
  }
  const VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
  const STRETCH = `uniform vec2 texSize; uniform float base; varying vec2 vUv;
    float stretched() { vec2 a = dFdx(vUv * texSize), b = dFdy(vUv * texSize); float mx = max(length(a), length(b)); float det = abs(a.x * b.y - a.y * b.x);
      return (det / max(mx, 1e-6)) / base < 0.42 ? 1.0 : 0.0; }`;
  function materials() {
    if (!T || !S.src) return;
    const tex = new T.CanvasTexture(S.src);
    tex.colorSpace = T.NoColorSpace; tex.minFilter = T.LinearMipmapLinearFilter; tex.magFilter = T.LinearFilter; tex.anisotropy = 8; tex.generateMipmaps = true;
    const uniforms = () => ({ map: { value: tex }, texSize: { value: new T.Vector2(S.src.width, S.src.height) }, base: { value: 1 }, showMask: { value: P.showMask ? 1 : 0 } });
    S.tex && S.tex.dispose(); S.tex = tex;
    for (const m of [S.matView, S.matColor, S.matMask]) m && m.dispose();
    S.matView = new T.ShaderMaterial({ uniforms: uniforms(), vertexShader: VERT, side: T.DoubleSide,
      fragmentShader: `uniform sampler2D map; uniform float showMask; ${STRETCH}
        void main() { vec4 c = texture2D(map, vUv); float s = stretched() * showMask; gl_FragColor = vec4(mix(c.rgb, vec3(1.0, 0.1, 0.75), s * 0.6), 1.0); }` });
    S.matColor = new T.ShaderMaterial({ uniforms: uniforms(), vertexShader: VERT, side: T.DoubleSide,
      fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.0); }' });
    S.matMask = new T.ShaderMaterial({ uniforms: uniforms(), vertexShader: VERT, side: T.DoubleSide,
      fragmentShader: `${STRETCH} void main() { gl_FragColor = vec4(vec3(stretched()), 1.0); }` });
    if (S.mesh) S.mesh.material = S.matView;
  }

  function setupScene() {
    if (S.renderer || !T) return;
    const r = S.renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    r.domElement.className = 'ag-gl'; r.domElement.tabIndex = 0;
    S.scene = new T.Scene();
    S.camera = new T.PerspectiveCamera(FOV, 1, 0.02, 100);
    const o = S.orbit = new Orbit(S.camera, r.domElement);
    o.enableDamping = false; o.screenSpacePanning = true; o.rotateSpeed = 0.45; o.zoomSpeed = 0.6;
    o.addEventListener('change', () => { readCamera(); S.dirty = true; });
    o.addEventListener('end', () => { S.result = null; renderSide(); });
  }
  const RAD = Math.PI / 180;
  function applyCamera() {
    if (P.mode === 'ai') {
      reprojectAI();
      S.dirty = true;
      S.sphere && S.sphere.draw();
      updateHud();
      return;
    }
    if (!S.pivot || !S.orbit) return;
    const zp = -S.pivot.z, d = zp / U.clamp(P.zoom, 0.45, 2.2), a = U.clamp(P.yaw, -50, 50) * RAD, e = U.clamp(P.pitch, -40, 40) * RAD;
    S.orbit.target.copy(S.pivot);
    S.camera.position.set(S.pivot.x + Math.sin(a) * Math.cos(e) * d, S.pivot.y + Math.sin(e) * d, S.pivot.z + Math.cos(a) * Math.cos(e) * d);
    S.orbit.minAzimuthAngle = -50 * RAD; S.orbit.maxAzimuthAngle = 50 * RAD;
    S.orbit.minPolarAngle = 50 * RAD; S.orbit.maxPolarAngle = 130 * RAD;
    S.orbit.minDistance = zp * 0.45; S.orbit.maxDistance = zp * 2.2;
    S.orbit.update(); S.dirty = true;
  }
  function readCamera() {
    if (!S.pivot || !S.orbit) return;
    const v = S.camera.position.clone().sub(S.orbit.target), d = v.length();
    P.yaw = Math.round(Math.atan2(v.x, v.z) / RAD * 10) / 10; P.pitch = Math.round(Math.asin(U.clamp(v.y / d, -1, 1)) / RAD * 10) / 10;
    P.zoom = Math.round(-S.pivot.z / d * 100) / 100; save();
    syncSliders();
  }
  function syncSliders() {
    if (!side) return;
    for (const k of ['yaw', 'pitch', 'roll', 'zoom']) {
      const el = side.querySelector(`[data-k="${k}"]`);
      if (el && el.setQuiet) el.setQuiet(P[k]);
    }
    updateTagPreview();
  }

  /* ---------------------------------------------------------------- Caméra IA (squelette 3D + Ref-Adapter) */
  function reprojectAI() {
    if (!AC() || !S.pose || !S.src) { S.projected = null; return; }
    S.projected = AC().projectPose3D(S.pose, {
      yaw: P.yaw, pitch: P.pitch, roll: P.roll, zoom: P.zoom,
      width: S.src.width, height: S.src.height,
      depth: S.depth, relief: 0.45,
    });
  }

  function updateHud() {
    if (!S.hud || !AC()) return;
    S.hud.hidden = P.mode !== 'ai' || !S.src || (!!S.result && !S.before);
    if (!S.hud.hidden) S.hud.textContent = AC().describeCamera(P);
  }

  function updateTagPreview() {
    if (!side || !AC()) return;
    const box = side.querySelector('.ag-tags-live');
    if (!box) return;
    const tags = P.autoTags ? AC().cameraPromptTags(P) : [];
    box.replaceChildren(...(tags.length
      ? tags.map(t => h('span.ag-tag', { text: t }))
      : [h('span.ag-tag.muted', { text: P.autoTags ? 'Angle neutre (aucun tag ajouté)' : 'Tags caméra désactivés' })]));
  }

  async function refreshKctrlInfo() {
    if (!N || !N.forgeKctrlInfo) return null;
    try {
      const r = await N.forgeKctrlInfo(forgeUrl());
      if (r && r.ok && r.info) { S.kctrlInfo = r.info; return r.info; }
    } catch { /* moteur pas encore prêt */ }
    return S.kctrlInfo;
  }

  async function startModelDownload(id) {
    if (!N || !N.forgeKctrlDownload) return;
    try {
      const r = await N.forgeKctrlDownload(forgeUrl(), id);
      if (!r || !r.ok) return KS.toast('Téléchargement impossible : ' + ((r && r.error) || 'erreur'), 'err', 5000);
      if (S.kctrlInfo) S.kctrlInfo.download = r.download;
      renderSide();
      pollDownload();
    } catch (e) { KS.toast('Téléchargement impossible : ' + (e.message || e), 'err', 5000); }
  }

  function pollDownload() {
    if (S.dlPoll) return;
    S.dlPoll = setInterval(async () => {
      if (!N || !N.forgeKctrlDownload) { clearInterval(S.dlPoll); S.dlPoll = null; return; }
      try {
        const r = await N.forgeKctrlDownload(forgeUrl(), '');
        if (!r || !r.ok || !r.download) return;
        if (S.kctrlInfo) S.kctrlInfo.download = r.download;
        const st = r.download.status;
        if (st !== 'downloading') {
          clearInterval(S.dlPoll); S.dlPoll = null;
          if (st === 'done') { KS.toast('Modèle installé : ' + r.download.filename, 'ok', 2800); await refreshKctrlInfo(); }
          else if (st === 'error') KS.toast('Échec téléchargement : ' + r.download.error, 'err', 6000);
        }
        renderSide();
      } catch { clearInterval(S.dlPoll); S.dlPoll = null; }
    }, 500);
  }

  function setupStageInteraction(cv) {
    let drag = null;
    cv.addEventListener('pointerdown', e => {
      if (P.mode !== 'ai' || !S.src) return;
      e.preventDefault(); cv.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, yaw: P.yaw, pitch: P.pitch, roll: P.roll, rollMode: e.shiftKey || e.button === 2 };
      cv.classList.add('grabbing');
    });
    cv.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (drag.rollMode) {
        P.roll = Math.round(U.clamp(drag.roll + dx * 0.28, -45, 45));
      } else {
        P.yaw = Math.round(AC().normYaw(drag.yaw + dx * 0.55));
        P.pitch = Math.round(U.clamp(drag.pitch + dy * 0.35, -60, 60));
      }
      S.result = null; showResult();
      applyCamera(); syncSliders(); save();
    });
    const finish = () => {
      if (!drag) return;
      drag = null; cv.classList.remove('grabbing'); renderSide();
    };
    cv.addEventListener('pointerup', finish);
    cv.addEventListener('pointercancel', finish);
    cv.addEventListener('contextmenu', e => e.preventDefault());
    cv.addEventListener('wheel', e => {
      if (P.mode !== 'ai' || !S.src) return;
      e.preventDefault();
      P.zoom = Math.round(U.clamp(P.zoom * (e.deltaY < 0 ? 1.07 : 0.935), 0.45, 2.0) * 100) / 100;
      S.result = null; showResult();
      applyCamera(); syncSliders(); save();
    }, { passive: false });
  }

  /* ---------------------------------------------------------------- rendus Parallaxe (2.5D) */
  let R2 = null;
  function pass(mat, clear) {
    const w = S.src.width, hh = S.src.height;
    if (!R2) R2 = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    R2.setPixelRatio(1); R2.setSize(w, hh, false);
    const cam = S.camera.clone(); cam.aspect = w / hh; cam.updateProjectionMatrix();
    mat.uniforms.base.value = 1;
    S.mesh.material = mat;
    R2.setClearColor(clear, clear === 0xffffff ? 1 : 0);
    R2.render(S.scene, cam);
    S.mesh.material = S.matView;
    const c = U.canvas(w, hh); c.getContext('2d').drawImage(R2.domElement, 0, 0);
    return c;
  }
  function renderView() {
    const color = pass(S.matColor, 0x000000), m = pass(S.matMask, 0xffffff);
    const w = color.width, hh = color.height, cd = U.getData(color), md = U.getData(m), mask = new ImageData(w, hh);
    let holes = 0;
    for (let i = 0; i < w * hh; i++) {
      const hole = cd.data[i * 4 + 3] < 250 || md.data[i * 4] > 127;
      if (hole) { mask.data[i * 4 + 3] = 255; holes++; }
    }
    const alpha = U.canvas(w, hh); U.putData(alpha, mask);
    return { color, mask: dilate(alpha, 4), holes: holes / (w * hh) };
  }
  const dilate = (m, r) => {
    const b = U.blurCanvas(m, r), d = U.getData(b), px = d.data;
    for (let i = 3; i < px.length; i += 4) px[i] = px[i] > 10 ? 255 : 0;
    U.putData(b, d); return b;
  };
  function pushPull(color, mask) {
    const w = color.width, hh = color.height, cd = U.getData(color).data, md = U.getData(mask).data;
    let lv = { w, h: hh, c: new Float32Array(w * hh * 4) };
    for (let i = 0; i < w * hh; i++) { const a = md[i * 4 + 3] > 127 ? 0 : 1; for (let k = 0; k < 3; k++) lv.c[i * 4 + k] = cd[i * 4 + k] * a; lv.c[i * 4 + 3] = a; }
    const levels = [lv];
    while (lv.w > 1 || lv.h > 1) {
      const nw = Math.max(1, lv.w >> 1), nh = Math.max(1, lv.h >> 1), c = new Float32Array(nw * nh * 4);
      for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
        const o = (y * nw + x) * 4;
        for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
          const s = (Math.min(lv.h - 1, y * 2 + dy) * lv.w + Math.min(lv.w - 1, x * 2 + dx)) * 4;
          for (let k = 0; k < 4; k++) c[o + k] += lv.c[s + k];
        }
        const wt = c[o + 3]; if (wt > 1) for (let k = 0; k < 4; k++) c[o + k] /= wt;
      }
      lv = { w: nw, h: nh, c }; levels.push(lv);
    }
    const top = levels[levels.length - 1].c; if (top[3] > 0) { for (let k = 0; k < 3; k++) top[k] /= top[3]; } top[3] = 1;
    for (let l = levels.length - 2; l >= 0; l--) {
      const a = levels[l], b = levels[l + 1];
      for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
        const o = (y * a.w + x) * 4, wa = a.c[o + 3];
        if (wa >= 1) continue;
        const s = (Math.min(b.h - 1, y >> 1) * b.w + Math.min(b.w - 1, x >> 1)) * 4;
        for (let k = 0; k < 3; k++) a.c[o + k] += (1 - wa) * b.c[s + k];
        a.c[o + 3] = 1;
      }
    }
    const out = new ImageData(w, hh), c0 = levels[0].c;
    for (let i = 0; i < w * hh * 4; i++) out.data[i] = (i & 3) === 3 ? 255 : c0[i];
    const c = U.canvas(w, hh); U.putData(c, out); return c;
  }
  function compose(color, gen, mask) {
    const w = color.width, hh = color.height, out = U.canvas(w, hh), x = out.getContext('2d');
    x.drawImage(gen, 0, 0, w, hh);
    const soft = U.blurCanvas(mask, 3), keep = U.copyCanvas(color), kx = keep.getContext('2d');
    kx.globalCompositeOperation = 'destination-out'; kx.drawImage(soft, 0, 0);
    x.drawImage(keep, 0, 0);
    return out;
  }

  /* ---------------------------------------------------------------- génération (Forge) */
  function parseInfo(info) {
    const t = String(info || ''), i = t.indexOf('\nNegative prompt:'), j = t.search(/\nSteps: /);
    const params = j >= 0 ? t.slice(j + 1) : '';
    const get = k => { const m = params.match(new RegExp('(?:^|, )' + k + ': ([^,]+)')); return m ? +m[1] : null; };
    return { pos: (i >= 0 ? t.slice(0, i) : j >= 0 ? t.slice(0, j) : t).trim(), neg: i >= 0 ? t.slice(i + 17, j > i ? j : undefined).trim() : '',
      cfg: get('CFG scale'), shift: get('Shift') || get('Distilled CFG Scale') };
  }

  // Résolution cible ANIMA optimale au ratio de la source (environ 1,25 MP, multiples de 16)
  function animaSizeFor(w, hh) {
    const k = Math.sqrt(1260000 / Math.max(1, w * hh));
    let ow = Math.max(512, Math.min(1536, Math.round(w * k / 16) * 16));
    let oh = Math.max(512, Math.min(1536, Math.round(hh * k / 16) * 16));
    return [ow, oh];
  }

  async function generateAI() {
    if (!S.src || S.busy) return;
    const forge = await G.forge(true);
    if (!forge) return KS.toast(G.forgeError(), 'err', 5000);
    if (!N || !N.forgeTxt2img) return KS.toast('Génération Forge indisponible', 'err', 4000);

    S.busy = true; S.statusText = 'Génération du nouvel angle…'; renderSide();
    try {
      const src = parseInfo(S.info);
      let basePrompt = (P.prompt || '').trim();
      if (basePrompt && KS.prefs.fx?.translate === true && G.looksFrench(basePrompt)) {
        const en = await G.toEnglish(basePrompt);
        if (en) basePrompt = en;
      }
      const rw = P.autoTags && AC() ? AC().rewritePromptForAngle(basePrompt, P) : { prompt: basePrompt, tags: [] };
      const finalPrompt = rw.prompt || '1girl, solo';
      const [W, H] = animaSizeFor(S.src.width, S.src.height);

      reprojectAI();
      const projClean = S.projected && S.projected.people && S.projected.people.length ? AC().stripInternal(S.projected) : null;
      const refB64 = P.useRef ? await b64FromCanvas(S.src) : null;

      const kctrlArgs = {
        enabled: !!(P.usePose && projClean),
        mode: 'pose',
        model: 'auto',
        strength: U.clamp(+P.poseStrength || 0.85, 0, 2),
        start: 0.0,
        end: U.clamp(+P.poseEnd || 0.72, 0.1, 1.0),
        pose: projClean,
        body: true, hands: true, face: true, feet: true,
        auto_tags: false,
        ref_enabled: !!(P.useRef && refB64),
        ref_image: refB64,
        ref_model: 'auto',
        ref_strength: U.clamp(+P.refStrength || 1.0, 0, 2),
        ref_guidance: U.clamp(+P.refGuidance || 3.0, 1.0, 12.0),
        ref_end: U.clamp(+P.refEnd || 0.65, 0.1, 1.0),
        ref_offset_h: 1.0,
        ref_correction: 'apg',
        ref_megapixels: 1.0,
      };

      const gset = G.settings();
      const payload = {
        prompt: finalPrompt,
        negative_prompt: (P.negative || '').trim(),
        width: W,
        height: H,
        steps: U.clamp(Math.round(+P.steps) || 24, 1, 150),
        cfg_scale: src.cfg || gset.cfg || 4,
        distilled_cfg_scale: src.shift || +gset.shift || 3,
        sampler_name: P.sampler || 'SEEDS 3',
        scheduler: P.scheduler || 'Beta57',
        batch_size: U.clamp(Math.round(+P.count) || 2, 1, 4),
        n_iter: 1,
        seed: -1,
        save_images: false,
        send_images: true,
        alwayson_scripts: { 'Kane Control': { args: [kctrlArgs] } },
      };

      const r = await N.forgeTxt2img(forgeUrl(), payload);
      if (!r || !r.ok || !r.images || !r.images.length) throw new Error((r && r.error) || 'Réponse vide de Forge');

      const variants = [];
      for (const imgBytes of r.images) {
        const cv = await U.canvasFromBlob(new Blob([imgBytes], { type: 'image/png' }));
        variants.push(cv);
      }
      const infos = (r.info && r.info.infotexts) || [];
      S.result = {
        variants,
        i: 0,
        info: infos[0] || (finalPrompt + '\nSteps: ' + payload.steps),
        holes: 0,
        mode: 'ai',
        tags: rw.tags,
      };
      S.before = false;
    } catch (e) {
      KS.toast('Génération impossible : ' + (e.message || e), 'err', 6000);
    }
    S.busy = false; S.statusText = ''; renderSide(); showResult();
  }

  async function generateParallax() {
    if (!S.src || !S.mesh || S.busy) return;
    const prompt = (P.prompt || '').trim();
    if (!prompt) return KS.toast('Décrivez l’image (ou reprenez l’invite de l’image) : Forge s’en sert pour repeindre les zones découvertes', 'info', 5000);
    const forge = await G.forge(true);
    if (!forge) return KS.toast(G.forgeError(), 'err', 5000);
    S.busy = true; S.statusText = 'Calcul et retouche des zones…'; renderSide();
    try {
      const v = renderView();
      const W = v.color.width, H = v.color.height, B = { x: 0, y: 0, w: W, h: H };
      const src = parseInfo(S.info);
      let pos = prompt;
      if (KS.prefs.fx?.translate === true && G.looksFrench(pos)) { const en = await G.toEnglish(pos); if (en) pos = en; }
      const st = { ...G.settings(), prompt: pos, negative: (P.negative || '').trim(), sampler: P.sampler, scheduler: P.scheduler, steps: U.clamp(Math.round(+P.steps) || 22, 1, 150),
        cfg: src.cfg || G.settings().cfg, extra: { distilled_cfg_scale: src.shift || +G.settings().shift || 3 },
        strength: P.strength, count: P.count, maskBlur: 4, fill: 1, megapixels: U.clamp(W * H / 1048576, 0.6, 2.2) };
      let res = { variants: [v.color] };
      if (v.holes > 0.0005) res = await G.forgeGenerate(pushPull(v.color, v.mask), v.mask, B, st, true);
      let out = res.variants.map(g => compose(v.color, g, v.mask));
      if (P.unify > 0) {
        const all = U.canvas(W, H); const ax = all.getContext('2d'); ax.fillStyle = '#000'; ax.fillRect(0, 0, W, H);
        const again = [];
        for (const c of out) {
          const gen = (await G.forgeGenerate(c, all, B, { ...st, strength: P.unify, count: 1, maskBlur: 0 }, true)).variants[0];
          again.push(gen.width === W && gen.height === H ? gen : scaled(gen, W, H));
        }
        out = again;
      }
      S.result = { variants: out, i: 0, info: (res.infos && res.infos[0]) || S.info, holes: v.holes, mode: 'parallax' };
      S.before = false;
      if (pos !== prompt) KS.toast('Envoyé à Forge : « ' + pos.slice(0, 120) + ' »', 'info', 4000);
    } catch (e) { KS.toast('Génération impossible : ' + e.message, 'err', 6000); }
    S.busy = false; S.statusText = ''; renderSide(); showResult();
  }

  async function generate() {
    if (!S.src || S.busy) return;
    if (KS.animationBusy) return KS.toast('Le moteur IA est réservé à Animation Wallpaper Engine. Attendez la fin de sa tâche.', 'info', 4000);
    if (KS.studioApi?.isBusy?.()) return KS.toast('Attendez la fin de la génération en cours dans le Studio.', 'info', 3000);
    if (await KS.trainingRunning?.()) return;
    if (P.mode === 'ai') return generateAI();
    return generateParallax();
  }

  function showResult() {
    if (!view) return;
    const img = view.querySelector('.ag-res');
    const r = S.result, c = r && r.variants[r.i];
    const showGen = !!(c && !S.before);
    img.hidden = !showGen;
    if (c) img.src = c.toDataURL('image/jpeg', 0.92);
    if (S.stage) S.stage.hidden = P.mode !== 'ai' || showGen;
    if (S.renderer) S.renderer.domElement.style.visibility = (P.mode === 'parallax' && !showGen) ? '' : 'hidden';
    updateHud();
  }
  const current = () => S.result ? S.result.variants[S.result.i] : null;

  /* ---------------------------------------------------------------- bascule de mode */
  async function ensureParallaxReady() {
    if (!S.src || S.mesh) return true;
    await loadThree();
    setupScene();
    if (view && S.renderer && !S.renderer.domElement.parentNode) {
      const frame = view.querySelector('.ag-frame');
      frame && frame.insertBefore(S.renderer.domElement, frame.firstChild);
    }
    if (!S.depth) {
      if (!(await depthReady())) return false;
      S.depth = await G.task('Calcul du relief…', () => computeDepth(S.src));
    }
    if (!S.grid) S.grid = gridOf();
    materials(); buildMesh();
    layout();
    return true;
  }

  async function setMode(nextMode) {
    if (nextMode === P.mode || S.busy) return;
    P.mode = nextMode; save();
    S.result = null; S.before = false;
    if (nextMode === 'parallax') {
      P.yaw = U.clamp(P.yaw, -50, 50);
      P.pitch = U.clamp(P.pitch, -40, 40);
      P.roll = 0;
      if (S.src && !S.mesh) {
        S.busy = true; renderSide();
        try {
          const ok = await ensureParallaxReady();
          if (!ok) { P.mode = 'ai'; save(); }
        } catch (e) { KS.toast('Relief impossible : ' + e.message, 'err', 5000); P.mode = 'ai'; save(); }
        S.busy = false;
      }
    } else if (nextMode === 'ai' && S.src && !S.pose && hasKctrl()) {
      await extractSourcePose();
    }
    layout(); applyCamera(); showResult(); renderSide();
  }

  async function extractSourcePose() {
    if (!S.src || !hasKctrl()) return;
    try {
      const bytes = await pngBytes(S.src);
      const r = await N.forgeKctrlExtract(forgeUrl(), { max_people: 4 }, bytes);
      if (r && r.ok && r.pose) {
        S.pose = r.pose;
        reprojectAI();
      }
    } catch { /* pas bloquant : Ref-Adapter + tags caméra fonctionnent même sans squelette */ }
  }

  /* ---------------------------------------------------------------- image source */
  async function setSource(canvas, name, info) {
    if (!canvas || S.busy) return;
    if (P.mode === 'parallax' && !(await depthReady())) return;
    S.busy = true; S.result = null; S.before = false; S.pose = null; S.projected = null; S.depth = null; S.grid = null;
    S.statusText = P.mode === 'ai' ? 'Analyse de la pose sur GPU…' : 'Calcul du relief…';
    renderSide(); showResult();
    try {
      const k = Math.min(1, 2048 / Math.max(canvas.width, canvas.height));
      S.src = k < 1 ? scaled(canvas, Math.round(canvas.width * k), Math.round(canvas.height * k)) : U.copyCanvas(canvas);
      S.name = name || 'Image'; S.info = info || '';
      if (S.info) { const pi = parseInfo(S.info); P.prompt = pi.pos; P.negative = pi.neg; }
      P.yaw = 0; P.pitch = 0; P.roll = 0; P.zoom = 1; save();

      if (P.mode === 'ai') {
        await Promise.all([extractSourcePose(), refreshKctrlInfo()]);
        reprojectAI();
      } else {
        await loadThree();
        setupScene();
        S.depth = await G.task('Calcul du relief…', () => computeDepth(S.src));
        S.grid = gridOf();
        materials(); buildMesh();
      }
      if (view) { const em = view.querySelector('.ag-empty'); if (em) em.remove(); }
      layout(); applyCamera();
    } catch (e) { KS.toast('Chargement impossible : ' + (e.message || e), 'err', 6000); S.src = null; }
    S.busy = false; S.statusText = ''; renderSide(); showResult();
  }

  async function fromDoc() { const d = D(); if (!d) return KS.toast('Aucun document ouvert dans Retouche', 'info'); await setSource(d.composite(), d.name, d.genInfo); }
  async function fromFile(entry) {
    try {
      if (!entry) {
        const files = N && N.openDialog ? await N.openDialog({ title: 'Image à tourner', multi: false, filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] }) : null;
        entry = files && files[0]; if (!entry) return;
      }
      const canvas = await KS.io.canvasFromEntry(entry);
      let info = ''; try { info = (await KS.png.readText(new Uint8Array(entry.data))).parameters || ''; } catch { /* pas un PNG */ }
      await setSource(canvas, entry.name, info);
    } catch (e) { KS.toast('Image illisible : ' + (e.message || e), 'err', 5000); }
  }
  async function fromStudio() {
    const it = KS.studioApi && KS.studioApi.selected();
    if (!it) return KS.toast('Aucune image générée dans Créer', 'info');
    await setSource(it.canvas, it.name || 'Image du Studio', it.info);
  }

  /* ---------------------------------------------------------------- envoi du résultat / pont Pose */
  async function send(target) {
    const c = current() || (P.mode === 'parallax' && S.mesh ? renderView().color : null); if (!c) return;
    const info = S.result ? S.result.info : S.info;
    if (target === 'layer') {
      const d = D(); if (!d) return KS.toast('Aucun document ouvert', 'info');
      KS.io.placeCanvas(d, c.width === d.width && c.height === d.height ? U.copyCanvas(c) : scaled(c, d.width, d.height), 'Nouvel angle', { x: 0, y: 0 });
      await KS.cmd.toggleStudio(false); return KS.toast('Ajouté en calque à « ' + d.name + ' »', 'ok', 1800);
    }
    if (target === 'save') {
      const p = await N.saveDialog({ title: 'Enregistrer le nouvel angle', defaultPath: 'angle.png', filters: [{ name: 'PNG', extensions: ['png'] }] });
      if (!p) return;
      let bytes = new Uint8Array(await (await U.blobFromCanvas(c)).arrayBuffer());
      if (info) bytes = KS.png.writeText(bytes, 'parameters', info);
      await N.writeFile(p, bytes); return KS.toast('Enregistrée', 'ok', 1200);
    }
    if (target === 'reuse') {
      await setSource(c, (S.name || 'Angle') + ' (suite)', info);
      return;
    }
    KS.studioApi.sendCanvas(c, info, target);
  }

  function refineInPoseEditor() {
    if (!S.projected || !KS.studioPose || !KS.studioPose.setPoseFromExternal) return;
    const clean = AC().stripInternal(S.projected);
    KS.studioPose.setPoseFromExternal(clean, S.src, S.name || 'Angle IA', 't2i');
    KS.cmd.openStudioTab('txt2img');
    KS.studioPose.openEditor('t2i');
  }

  /* ---------------------------------------------------------------- interface */
  function layout() {
    if (!view) return;
    const box = view.getBoundingClientRect(), w = S.src ? S.src.width : 832, hh = S.src ? S.src.height : 1216;
    if (box.width < 10 || box.height < 10) return;
    const k = Math.min(box.width / w, box.height / hh), W = Math.floor(w * k), H = Math.floor(hh * k);
    const frame = view.querySelector('.ag-frame');
    if (frame) { frame.style.width = W + 'px'; frame.style.height = H + 'px'; }
    if (S.stage) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      S.stage.width = Math.max(2, Math.round(W * dpr));
      S.stage.height = Math.max(2, Math.round(H * dpr));
    }
    if (S.renderer && S.camera) {
      S.renderer.setSize(W, H, true);
      S.camera.aspect = W / H; S.camera.updateProjectionMatrix();
    }
    S.dirty = true;
  }

  function loop() {
    raf = 0;
    if (!root || !root.isConnected) return;
    if (S.dirty) {
      S.dirty = false;
      if (P.mode === 'ai' && S.stage && AC()) {
        const ctx = S.stage.getContext('2d');
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        ctx.save();
        ctx.scale(dpr, dpr);
        AC().drawCameraStage(ctx, S.stage.width / dpr, S.stage.height / dpr, {
          src: S.src, projected: S.projected, cam: P, showGhost: P.showGhost,
        });
        ctx.restore();
      } else if (P.mode === 'parallax' && S.mesh && S.renderer) {
        S.matView.uniforms.base.value = S.src.width / S.renderer.domElement.width;
        S.matView.uniforms.showMask.value = P.showMask ? 1 : 0;
        S.renderer.setClearColor(0x000000, 0); S.renderer.render(S.scene, S.camera);
      }
    }
    raf = requestAnimationFrame(loop);
  }

  const AI_YAW_PRESETS = [
    ['Face', 0, 0], ['¾ gauche', -40, 0], ['¾ droite', 40, 0],
    ['Profil G', -90, 0], ['Profil D', 90, 0], ['Dos', 180, 0],
  ];
  const AI_CAM_PRESETS = [
    ['Plongée', null, 30, 0, null], ['Vue d’oiseau', null, 52, 0, null],
    ['Contre-plongée', null, -26, 0, null], ['Niveau yeux', null, 0, 0, null],
    ['Dutch', null, null, 15, null], ['Gros plan', null, null, null, 1.65],
    ['Buste', null, null, null, 1.32], ['Plan large', null, null, null, 0.62],
  ];
  const PARALLAX_VIEWS = [
    ['Face', 0, 0], ['¾ gauche', -30, 0], ['¾ droite', 30, 0],
    ['Plongée', 0, 22], ['Contre-plongée', 0, -18], ['Un peu à gauche', -14, 4], ['Un peu à droite', 14, 4],
  ];

  function renderModelsCard() {
    if (!S.kctrlInfo || !S.kctrlInfo.recommended) return null;
    const rec = S.kctrlInfo.recommended;
    const poseMod = rec.find(r => r.id === 'anima-pose-preview2');
    const refMod = rec.find(r => r.id === 'anima-ref-adapter-v2');
    const missing = [refMod, poseMod].filter(m => m && !m.installed);
    const dl = S.kctrlInfo.download || {};
    if (!missing.length && dl.status !== 'downloading') return null;

    const box = h('div.fx-panel.ag-sec.ag-models');
    box.appendChild(h('div.fx-h', { text: 'Modèles ANIMA recommandés' }));
    if (dl.status === 'downloading') {
      const pct = Math.round((dl.progress || 0) * 100);
      box.appendChild(h('div.fx-info', { text: `Téléchargement de ${dl.filename}… ${pct} %` }));
      box.appendChild(h('progress.ag-prog', { max: 100, value: pct }));
      return box;
    }
    box.appendChild(h('div.fx-info', {
      text: 'Téléchargez ces poids légers (1 clic) pour conserver l’identité du personnage et suivre exactement la pose 3D :',
    }));
    for (const m of missing) {
      const row = h('div.ag-dl-row',
        h('div.ag-dl-meta', h('strong', { text: m.name }), h('span', { text: `${m.size_mb} Mo · ${m.source}` })),
        F().tbtn('Installer', () => startModelDownload(m.id), '.sm.primary'));
      box.appendChild(row);
    }
    return box;
  }

  function renderSide() {
    if (!side) return;
    const { tbtn, slider } = F();
    const sc = side.scrollTop;
    const chip = (text, on, fn, tip = '') => { const b = h('button.fx-chip' + (on ? '.on' : ''), { text, title: tip }); b.addEventListener('click', fn); return b; };
    const sec = (title, ...kids) => h('div.fx-panel.ag-sec', h('div.fx-h', { text: title }), ...kids.filter(Boolean));
    const live = (label, k, a, b, step, tip) => {
      const el = slider(label, P, k, a, b, step, tip, () => { save(); S.result = null; showResult(); applyCamera(); updateTagPreview(); });
      el.dataset.k = k;
      const num = el.querySelector('.fx-num'), rng = el.querySelector('.fx-rng');
      el.setQuiet = v => { num.value = v; rng.value = v; rng.style.setProperty('--p', ((U.clamp(v, a, b) - a) / (b - a) * 100) + '%'); };
      return el;
    };

    const blocks = [];

    // Sélecteur de moteur (Caméra IA 360° vs Parallaxe pixels 0–15°)
    if (hasKctrl()) {
      blocks.push(h('div.ag-modebar',
        h('button.ag-mode' + (P.mode === 'ai' ? '.on' : ''), {
          type: 'button', text: 'Caméra IA (360°)',
          title: 'Vrai changement d’angle jusqu’au profil et au dos via Squelette 3D + Ref-Adapter',
          onclick: () => setMode('ai'),
        }),
        h('button.ag-mode' + (P.mode === 'parallax' ? '.on' : ''), {
          type: 'button', text: 'Parallaxe pixels (0–15°)',
          title: 'Micro-décalage 2.5D en conservant les pixels d’origine',
          onclick: () => setMode('parallax'),
        })));
    }

    const srcInfo = S.src
      ? `${S.name} · ${S.src.width} × ${S.src.height}` + (P.mode === 'ai' ? (S.pose && S.pose.people && S.pose.people.length ? ` · ${S.pose.people.length} squelette` : ' · mode scène') : '')
      : (P.mode === 'ai'
        ? 'Choisissez une image : son squelette est extrait en 150 ms, puis tournez librement la caméra à 360°.'
        : 'Choisissez l’image dont vous voulez changer l’angle. Son relief est calculé une fois (quelques secondes).');

    blocks.push(sec('Image',
      h('div.fx-info', { text: S.statusText || srcInfo }),
      h('div.ag-row', tbtn('Depuis Retouche', fromDoc, '.sm'), tbtn('Importer…', () => fromFile(), '.sm'), tbtn('Dernière image créée', fromStudio, '.sm'))));

    if (P.mode === 'ai') {
      const mCard = renderModelsCard();
      if (mCard) blocks.push(mCard);
    }

    if (S.src && P.mode === 'ai') {
      // Sphère caméra 360° + presets
      const sphereWrap = h('div.ag-sphere-wrap');
      if (AC()) {
        S.sphere = AC().createSpherePad({
          getCam: () => P,
          onChange: ({ yaw, pitch, roll, zoom }) => {
            if (yaw !== undefined) P.yaw = yaw;
            if (pitch !== undefined) P.pitch = pitch;
            if (roll !== undefined) P.roll = roll;
            if (zoom !== undefined) P.zoom = zoom;
            S.result = null; showResult(); applyCamera(); syncSliders(); save();
          },
          onEnd: () => renderSide(),
        });
        sphereWrap.appendChild(S.sphere.el);
      }
      const presetCol = h('div.ag-presets',
        h('div.ag-row', ...AI_YAW_PRESETS.map(([l, y, p]) => chip(l, Math.abs(AC().normYaw(P.yaw) - y) < 3 && Math.abs(P.pitch - p) < 3, () => {
          P.yaw = y; P.pitch = p; P.roll = 0; save(); S.result = null; showResult(); applyCamera(); renderSide();
        }))),
        h('div.ag-row', ...AI_CAM_PRESETS.map(([l, y, p, r, z]) => chip(l, false, () => {
          if (y !== null) P.yaw = y;
          if (p !== null) P.pitch = p;
          if (r !== null) P.roll = r;
          if (z !== null) P.zoom = z;
          save(); S.result = null; showResult(); applyCamera(); renderSide();
        }))));
      sphereWrap.appendChild(presetCol);

      blocks.push(sec('Caméra 360°',
        sphereWrap,
        live('Orbite horizontale (Yaw)', 'yaw', -180, 180, 1, '0° = Face · ±45° = ¾ · ±90° = Profil · ±180° = Dos'),
        live('Élévation (Pitch)', 'pitch', -60, 60, 1, 'Positif = plongée · Négatif = contre-plongée'),
        live('Inclinaison (Dutch Roll)', 'roll', -45, 45, 1, 'Inclinaison cinématographique de l’horizon'),
        live('Cadrage (Zoom)', 'zoom', 0.45, 2.0, 0.02, '< 0.8 = plan large · > 1.5 = gros plan'),
        h('div.ag-row',
          tbtn('Réinitialiser (Face)', () => { P.yaw = 0; P.pitch = 0; P.roll = 0; P.zoom = 1; save(); S.result = null; showResult(); applyCamera(); renderSide(); }, '.sm'),
          S.projected && S.projected.people && S.projected.people.length ? tbtn('Affiner le squelette…', refineInPoseEditor, '.sm') : null),
        h('div.fx-info', { text: 'Glisser sur la scène : orbiter · Shift+glisser : Dutch · molette : cadrage.' })));

      // Identité & Guidage
      const chk = (label, key, onChange) => h('label.fx-check', (() => {
        const i = h('input', { type: 'checkbox', checked: !!P[key] });
        i.addEventListener('change', () => { P[key] = i.checked; save(); onChange && onChange(); });
        return i;
      })(), h('span', { text: label }));

      blocks.push(sec('Identité & Pose',
        chk('Verrouiller le personnage et le style (Ref-Adapter)', 'useRef', () => renderSide()),
        P.useRef ? slider('Fidélité identité (Ref guidance)', P, 'refGuidance', 1.0, 6.0, 0.1, '1 = rapide sans passe supplémentaire · 3 = fidélité équilibrée · 5 = copie très stricte', () => save()) : null,
        chk('Guider avec le squelette 3D reprojeté', 'usePose', () => renderSide()),
        P.usePose ? slider('Force de la pose', P, 'poseStrength', 0.2, 1.5, 0.05, 'Plus bas = plus de naturel sur les angles extrêmes (dos, profil)', () => save()) : null,
        chk('Adapter automatiquement les tags d’angle du prompt', 'autoTags', () => updateTagPreview()),
        h('div.ag-tags-live')));

      // Invite & Génération
      const ta = h('textarea.fx-ta.fx-small', { rows: 3, spellcheck: false, placeholder: 'Description de l’image (optionnel, reprise automatiquement du PNG)' });
      ta.value = P.prompt || ''; ta.addEventListener('input', () => { P.prompt = ta.value; save(); });
      ta.addEventListener('keydown', e => e.stopPropagation());
      const neg = h('textarea.fx-ta.fx-small', { rows: 2, spellcheck: false, placeholder: 'Invite négative' });
      neg.value = P.negative || ''; neg.addEventListener('input', () => { P.negative = neg.value; save(); });
      neg.addEventListener('keydown', e => e.stopPropagation());
      const cat = KS.studioApi && KS.studioApi.cat && KS.studioApi.cat();
      const opts = (list, cur) => [...new Set([cur, ...(list || [])].filter(Boolean))];
      blocks.push(sec('Générer le nouvel angle',
        F().field('Invite' + (S.info ? ' (reprise de l’image)' : ''), ta),
        F().field('Invite négative', neg),
        h('div.ag-row2', F().select('Sampler', opts(cat && cat.samplers, P.sampler), P, 'sampler', '', () => save()), F().select('Schedule type', opts(cat && cat.schedulers, P.scheduler), P, 'scheduler', '', () => save())),
        F().slider('Sampling steps', P, 'steps', 1, 80, 1, '', () => save()),
        slider('Variantes', P, 'count', 1, 4, 1, '', () => save()),
        h('div.ag-row', tbtn(S.busy ? 'Génération…' : 'Générer le nouvel angle', generate, '.primary.ag-go'))));
    } else if (S.src && S.mesh && P.mode === 'parallax') {
      blocks.push(sec('Angle',
        h('div.ag-row', ...PARALLAX_VIEWS.map(([l, y, p]) => chip(l, Math.abs(P.yaw - y) < 0.6 && Math.abs(P.pitch - p) < 0.6, () => { P.yaw = y; P.pitch = p; P.zoom = 1; save(); S.result = null; showResult(); applyCamera(); renderSide(); }))),
        live('Tourner (gauche ↔ droite)', 'yaw', -50, 50, 0.5, 'Au-delà de 25° environ, le relief s’étire : préférez le mode Caméra IA'),
        live('Incliner (plongée ↔ contre-plongée)', 'pitch', -40, 40, 0.5),
        live('Rapprocher', 'zoom', 0.5, 2, 0.01),
        slider('Relief', P, 'relief', 0.2, 2.5, 0.05, 'Écart de profondeur entre le sujet et le fond.', () => { save(); buildMesh(); applyCamera(); S.result = null; showResult(); }),
        h('label.fx-check', (() => { const i = h('input', { type: 'checkbox', checked: !!P.showMask }); i.addEventListener('change', () => { P.showMask = i.checked; save(); S.dirty = true; }); return i; })(), h('span', { text: 'Montrer les zones à repeindre (rose, damier)' })),
        h('div.fx-info', { text: 'Glisser dans l’image : tourner · molette : rapprocher · clic droit : décaler.' })));
      const ta = h('textarea.fx-ta.fx-small', { rows: 4, spellcheck: false, placeholder: 'Ce que montre l’image (en français ou en anglais)' });
      ta.value = P.prompt || ''; ta.addEventListener('input', () => { P.prompt = ta.value; save(); });
      ta.addEventListener('keydown', e => e.stopPropagation());
      const neg = h('textarea.fx-ta.fx-small', { rows: 2, spellcheck: false, placeholder: 'Invite négative' });
      neg.value = P.negative || ''; neg.addEventListener('input', () => { P.negative = neg.value; save(); });
      neg.addEventListener('keydown', e => e.stopPropagation());
      const cat = KS.studioApi && KS.studioApi.cat && KS.studioApi.cat();
      const opts = (list, cur) => [...new Set([cur, ...(list || [])].filter(Boolean))];
      blocks.push(sec('Repeindre les zones découvertes',
        F().field('Invite' + (S.info ? ' (reprise de l’image)' : ''), ta),
        F().field('Invite négative' + (S.info ? ' (reprise de l’image)' : ''), neg),
        h('div.ag-row2', F().select('Sampler', opts(cat && cat.samplers, P.sampler), P, 'sampler', '', () => save()), F().select('Schedule type', opts(cat && cat.schedulers, P.scheduler), P, 'scheduler', '', () => save())),
        F().slider('Sampling steps', P, 'steps', 1, 80, 1, '', () => save()),
        slider('Force', P, 'strength', 0.5, 1, 0.01, 'Proche de 1 : Forge invente librement dans les zones découvertes', () => save()),
        slider('Variantes', P, 'count', 1, 4, 1, '', () => save()),
        slider('Unifier le dessin', P, 'unify', 0, 0.5, 0.01, '0 : le reste garde ses pixels. Au-dessus : repasse légère globale.', () => save()),
        h('div.ag-row', tbtn(S.busy ? 'Génération…' : 'Générer le nouvel angle', generate, '.primary.ag-go'))));
    }

    if (S.result) {
      const r = S.result;
      const meta = r.mode === 'ai'
        ? `Variante ${r.i + 1} / ${r.variants.length}` + (r.tags && r.tags.length ? ' · ' + r.tags.join(', ') : '')
        : `Variante ${r.i + 1} / ${r.variants.length} · ${(r.holes * 100).toFixed(1)} % de l’image repeinte`;
      blocks.push(sec('Résultat',
        h('div.fx-info', { text: meta }),
        h('div.ag-row',
          r.variants.length > 1 ? tbtn('◀', () => { r.i = (r.i + r.variants.length - 1) % r.variants.length; showResult(); renderSide(); }, '.sm') : null,
          r.variants.length > 1 ? tbtn('▶', () => { r.i = (r.i + 1) % r.variants.length; showResult(); renderSide(); }, '.sm') : null,
          chip(S.before ? 'Voir le résultat' : (P.mode === 'ai' ? 'Voir la caméra 3D' : 'Voir le relief'), false, () => { S.before = !S.before; showResult(); renderSide(); }),
          tbtn('Effacer', () => { S.result = null; S.before = false; showResult(); renderSide(); }, '.sm')),
        h('div.ag-actions',
          tbtn('Ouvrir dans Retouche', () => send('edit'), '.primary'),
          D() ? tbtn('Ajouter en calque à « ' + D().name + ' »', () => send('layer')) : null,
          tbtn('Tourner depuis ce résultat', () => send('reuse')),
          tbtn('Vers Transformer (img2img, inpaint)', () => send('inpaint')),
          tbtn('Enregistrer PNG…', () => send('save')))));
    }
    side.replaceChildren(...blocks);
    side.scrollTop = sc;
    updateTagPreview();
  }

  function releaseOffscreen() {
    if (ro) { ro.disconnect(); ro = null; }
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (S.dlPoll) { clearInterval(S.dlPoll); S.dlPoll = null; }
    if (R2) { try { R2.dispose(); } catch {} R2 = null; }
  }
  function dispose() {
    releaseOffscreen();
    if (S.mesh) { S.mesh.geometry?.dispose(); S.scene?.remove(S.mesh); S.mesh = null; }
    for (const m of [S.matView, S.matColor, S.matMask]) m && m.dispose();
    S.matView = S.matColor = S.matMask = null;
    if (S.tex) { S.tex.dispose(); S.tex = null; }
    if (S.orbit) { S.orbit.dispose(); S.orbit = null; }
    if (S.renderer) { try { S.renderer.dispose(); } catch {} S.renderer = null; }
    S.scene = S.camera = S.pivot = S.stage = S.hud = S.sphere = null;
    root = view = side = null;
  }

  KS.angleTab = {
    async render(el) {
      root = el;
      el.replaceChildren(h('div.fx-note', { text: 'Chargement…' }));
      if (P.mode === 'parallax') {
        try { await loadThree(); } catch (e) { el.replaceChildren(h('div.fx-note', { text: 'Angle indisponible : ' + e.message })); return; }
        if (root !== el || !el.isConnected) return;
        setupScene();
        if (S.src && S.grid && !S.mesh) { materials(); buildMesh(); }
      }
      if (root !== el || !el.isConnected) return;

      const stage = S.stage = h('canvas.ag-stage');
      setupStageInteraction(stage);
      const hud = S.hud = h('div.ag-hud', { hidden: true });
      const frameKids = [stage, h('img.ag-res', { alt: '', hidden: true }), hud];
      if (S.renderer) frameKids.unshift(S.renderer.domElement);

      view = h('div.ag-view', h('div.ag-frame', ...frameKids),
        S.src ? null : h('div.ag-empty', { text: 'Déposez une image ici, ou choisissez-la à droite' }));
      view.addEventListener('dragover', e => e.preventDefault());
      view.addEventListener('drop', async e => {
        e.preventDefault();
        const f = e.dataTransfer.files[0];
        if (f) await fromFile({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
      });
      side = h('div.ag-side');
      el.replaceChildren(view, side);
      ro && ro.disconnect(); ro = new ResizeObserver(() => layout()); ro.observe(view);
      if (P.mode === 'ai') refreshKctrlInfo().then(() => renderSide());
      layout(); renderSide(); showResult();
      applyCamera();
      if (!raf) raf = requestAnimationFrame(loop);
    },
    async openWith(canvas, name, info) {
      await KS.cmd.openStudioTab('angle');
      await setSource(canvas, name, info);
    },
    onLeave: releaseOffscreen,
    dispose,
    isBusy: () => !!S.busy,
    // pour les tests et l'intégration
    get state() { return S; }, prefs: P, setSource, setMode, renderView, generate, applyCamera,
  };
})();
