// Moteur de pinceau. Un tracé accumule ses empreintes (au « flux ») dans un tampon,
// puis le tampon est appliqué au calque à l'« opacité » : même comportement que
// Photoshop. Les cibles en niveaux de gris (masque, masque rapide) sont peintes
// directement, empreinte par empreinte.
'use strict';
(() => {
  const U = KS.util;
  const tipCache = new Map();

  // Empreinte ronde : diamètre d, dureté h (0..1), couleur css
  function tip(d, h, color, aliased) {
    d = Math.max(1, Number.isFinite(d) ? d : 1);
    h = U.clamp(Number.isFinite(h) ? h : 1, 0, 1);
    const key = `${Math.round(d * 4)}|${Math.round(h * 100)}|${color}|${aliased ? 1 : 0}`;
    let c = tipCache.get(key);
    if (c) return c;
    if (tipCache.size > 64) tipCache.clear();
    const S = Math.ceil(d) + 2;
    c = U.canvas(S, S);
    const x = c.getContext('2d'), r = d / 2, cx = S / 2;
    if (aliased) {
      const img = x.createImageData(S, S), p = img.data, rgb = U.parseHex(color) || { r: 0, g: 0, b: 0 };
      for (let yy = 0; yy < S; yy++) for (let xx = 0; xx < S; xx++) {
        if (Math.hypot(xx + 0.5 - cx, yy + 0.5 - cx) <= r + 0.01) { const i = (yy * S + xx) * 4; p[i] = rgb.r; p[i + 1] = rgb.g; p[i + 2] = rgb.b; p[i + 3] = 255; }
      }
      x.putImageData(img, 0, 0);
    } else if (h >= 0.99) {
      x.fillStyle = color; x.beginPath(); x.arc(cx, cx, r, 0, Math.PI * 2); x.fill();
    } else {
      const g = x.createRadialGradient(cx, cx, 0, cx, cx, r);
      const rgb = U.parseHex(color) || { r: 0, g: 0, b: 0 }, col = a => `rgba(${rgb.r},${rgb.g},${rgb.b},${a})`;
      g.addColorStop(0, col(1));
      g.addColorStop(Math.max(0, h * 0.98), col(1));
      for (let i = 1; i <= 8; i++) {
        const t = i / 8, pos = h + (1 - h) * t, a = 1 - t, sm = a * a * (3 - 2 * a);
        g.addColorStop(Math.min(1, pos), col(sm));
      }
      x.fillStyle = g; x.beginPath(); x.arc(cx, cx, r, 0, Math.PI * 2); x.fill();
    }
    tipCache.set(key, c);
    return c;
  }

  // Dessine une empreinte (éventuellement elliptique et tournée) centrée en (cx, cy)
  function drawTip(ctx, cx, cy, size, hardness, color, { aliased = false, roundness = 1, angle = 0 } = {}) {
    const rd = U.clamp(Number.isFinite(roundness) ? roundness : 1, 0.05, 1);
    const tp = tip(aliased ? Math.round(size) : size, hardness, color, aliased);
    ctx.imageSmoothingEnabled = !aliased;
    if (rd >= 0.99) {
      if (aliased) ctx.drawImage(tp, Math.round(cx - size / 2) - 1, Math.round(cy - size / 2) - 1);
      else ctx.drawImage(tp, cx - tp.width / 2, cy - tp.height / 2);
      return tp;
    }
    ctx.save();
    ctx.translate(cx, cy);
    if (angle) ctx.rotate(angle);
    ctx.scale(1, rd);
    ctx.drawImage(tp, -tp.width / 2, -tp.height / 2);
    ctx.restore();
    return tp;
  }

  // Points symétriques pour une position document (x, y) et un angle d'empreinte (radians)
  function symmetryPoints(x, y, ang, sym) {
    if (!sym || !sym.mode || sym.mode === 'off') return [{ x, y, ang }];
    const cx = Number.isFinite(sym.x) ? sym.x : 0;
    const cy = Number.isFinite(sym.y) ? sym.y : 0;
    const dx = x - cx, dy = y - cy;
    switch (sym.mode) {
      case 'v': return [{ x, y, ang }, { x: cx - dx, y, ang: Math.PI - ang }];
      case 'h': return [{ x, y, ang }, { x, y: cy - dy, ang: -ang }];
      case 'vh': return [
        { x, y, ang },
        { x: cx - dx, y, ang: Math.PI - ang },
        { x, y: cy - dy, ang: -ang },
        { x: cx - dx, y: cy - dy, ang: ang + Math.PI },
      ];
      case 'radial': {
        const n = U.clamp(Math.round(sym.count || 6), 2, 24), out = [];
        for (let i = 0; i < n; i++) {
          const a = i * Math.PI * 2 / n, ca = Math.cos(a), sa = Math.sin(a);
          out.push({ x: cx + dx * ca - dy * sa, y: cy + dx * sa + dy * ca, ang: ang + a });
        }
        return out;
      }
      case 'kaleido': {
        const n = U.clamp(Math.round(sym.count || 6), 2, 16), out = [];
        for (let i = 0; i < n; i++) {
          const a = i * Math.PI * 2 / n, ca = Math.cos(a), sa = Math.sin(a);
          out.push({ x: cx + dx * ca - dy * sa, y: cy + dx * sa + dy * ca, ang: ang + a });
          out.push({ x: cx - dx * ca - dy * sa, y: cy - dx * sa + dy * ca, ang: Math.PI - ang + a });
        }
        return out;
      }
    }
    return [{ x, y, ang }];
  }

  // Préréglages intégrés de formes et dynamiques de pinceau
  const PRESETS = [
    { id: 'hard-round', name: 'Rond dur', opts: { size: 24, hardness: 100, roundness: 100, angle: 0, followAngle: false, spacing: 8, scatter: 0, sizeJitter: 0, angleJitter: 0, flow: 100, smoothing: 10, pullString: false } },
    { id: 'soft-round', name: 'Rond doux', opts: { size: 60, hardness: 0, roundness: 100, angle: 0, followAngle: false, spacing: 8, scatter: 0, sizeJitter: 0, angleJitter: 0, flow: 100, smoothing: 10, pullString: false } },
    { id: 'airbrush', name: 'Aérographe', opts: { size: 90, hardness: 0, roundness: 100, angle: 0, followAngle: false, spacing: 6, scatter: 0, sizeJitter: 0, angleJitter: 0, flow: 25, opacity: 100, smoothing: 15, pullString: false } },
    { id: 'calligraphy', name: 'Calligraphie', opts: { size: 36, hardness: 95, roundness: 28, angle: 325, followAngle: false, spacing: 4, scatter: 0, sizeJitter: 0, angleJitter: 0, flow: 100, smoothing: 25, pullString: false } },
    { id: 'flat', name: 'Pinceau plat', opts: { size: 48, hardness: 85, roundness: 35, angle: 0, followAngle: true, spacing: 6, scatter: 0, sizeJitter: 0, angleJitter: 0, flow: 85, smoothing: 20, pullString: false } },
    { id: 'charcoal', name: 'Fusain / Grain', opts: { size: 34, hardness: 65, roundness: 55, angle: 20, followAngle: false, spacing: 18, scatter: 25, sizeJitter: 35, angleJitter: 60, flow: 75, smoothing: 10, pullString: false } },
    { id: 'splatter', name: 'Éclaboussures', opts: { size: 18, hardness: 90, roundness: 75, angle: 0, followAngle: false, spacing: 95, scatter: 140, sizeJitter: 70, angleJitter: 100, flow: 90, smoothing: 0, pullString: false } },
    { id: 'inker', name: 'Encre précise', opts: { size: 10, hardness: 100, roundness: 100, angle: 0, followAngle: false, spacing: 4, scatter: 0, sizeJitter: 0, angleJitter: 0, flow: 100, smoothing: 45, pullString: true } },
  ];

  // Poids du pinceau (0..1) à la distance relative t = d / r
  function weight(t, h) {
    if (t >= 1) return 0;
    if (t <= h) return 1;
    const a = 1 - (t - h) / (1 - h);
    return a * a * (3 - 2 * a);
  }

  // Tampons réutilisés d'un coup de pinceau à l'autre : allouer deux canevas de la taille du
  // calque (des dizaines de mégapixels) à chaque trait coûtait plus que le trait lui-même.
  const pool = { buffer: null, tmp: null, sbuf: null, last: null };
  function takeBuffers(W, H, needSel) {
    if (!pool.buffer || pool.buffer.width !== W || pool.buffer.height !== H) {
      pool.buffer = U.canvas(W, H); pool.tmp = U.canvas(1, 1); pool.sbuf = null;
    } else if (pool.last && pool.last.rect) {
      const r = pool.last.rect, x = pool.buffer.getContext('2d');
      x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
      if (Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.w) && Number.isFinite(r.h)) {
        x.clearRect(r.x - 2, r.y - 2, r.w + 4, r.h + 4);
      } else {
        x.clearRect(0, 0, W, H);
      }
    }
    if (needSel && (!pool.sbuf || pool.sbuf.width !== W || pool.sbuf.height !== H)) pool.sbuf = U.canvas(W, H);
    return pool;
  }

  class Stroke {
    // o : { doc, target, size, hardness, opacity, flow, spacing, color, mode, blend, aliased,
    //       roundness, angle, followAngle, scatter, sizeJitter, angleJitter, symmetry,
    //       pressureSize, pressureOpacity, direct, cloneSource, cloneOffset, lockAlpha }
    constructor(o) {
      Object.assign(this, o);
      this.t = o.target;
      this.rect = null;
      this.last = null;
      this.rest = 0;
      this.dirAngle = null;
      this.roundness = U.clamp(Number.isFinite(o.roundness) ? o.roundness : 1, 0.1, 1);
      this.baseAngle = (Number.isFinite(o.angle) ? o.angle : 0) * Math.PI / 180;
      this.followAngle = !!o.followAngle;
      this.scatter = U.clamp(Number.isFinite(o.scatter) ? o.scatter : 0, 0, 2);
      this.sizeJitter = U.clamp(Number.isFinite(o.sizeJitter) ? o.sizeJitter : 0, 0, 1);
      this.angleJitter = U.clamp(Number.isFinite(o.angleJitter) ? o.angleJitter : 0, 0, 1);
      this.symmetry = o.symmetry && o.symmetry.mode && o.symmetry.mode !== 'off' ? o.symmetry : null;
      this.sel = o.doc.selection.mask && !o.ignoreSelection ? o.doc.selection.mask : null;
      if (!this.direct) {
        const P = takeBuffers(this.t.canvas.width, this.t.canvas.height, !!this.sel);
        P.last = this;
        this.buffer = P.buffer; this.bctx = this.buffer.getContext('2d');
        this.tmp = P.tmp;
        this.sbuf = this.sel ? P.sbuf : null;
      }
      this.css = this.mode === 'erase' ? '#000000' : U.hex(this.color || { r: 0, g: 0, b: 0 });
    }
    // p : { x, y, pressure } en coordonnées document
    start(p) {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
      const pr = Number.isFinite(p.pressure) ? U.clamp(p.pressure, 0.05, 1) : 1;
      this.last = { x: p.x, y: p.y, pressure: pr };
      this.rest = 0;
      this.dirAngle = null;
      this.dab(p.x, p.y, pr);
    }
    move(p) {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
      const pr = Number.isFinite(p.pressure) ? U.clamp(p.pressure, 0.05, 1) : 1;
      const np = { x: p.x, y: p.y, pressure: pr };
      const a = this.last;
      if (!a) return this.start(np);
      const dx = np.x - a.x, dy = np.y - a.y, dist = Math.hypot(dx, dy);
      if (dist < 1e-6) { this.last = np; return; }
      this.dirAngle = Math.atan2(dy, dx);
      const stepFor = pv => Math.max(0.5, this.size * (this.pressureSize ? Math.max(0.1, pv) : 1) * this.spacing);
      let s = stepFor(pr), t = Math.max(0, s - this.rest);
      if (dist < t) { this.rest += dist; this.last = np; return; }
      while (t <= dist) {
        const k = t / dist;
        const ip = a.pressure + (pr - a.pressure) * k;
        this.dab(a.x + dx * k, a.y + dy * k, ip);
        s = stepFor(ip);
        t += s;
      }
      this.rest = Math.max(0, dist - (t - s));
      this.last = np;
    }
    dab(x, y, pr) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      pr = Number.isFinite(pr) ? U.clamp(pr, 0.05, 1) : 1;
      let size = Math.max(0.5, this.size * (this.pressureSize ? Math.max(0.05, pr) : 1));
      if (this.sizeJitter > 0) size = Math.max(0.5, size * (1 - Math.random() * this.sizeJitter));
      const alpha = U.clamp(this.flow * (this.pressureOpacity ? pr : 1), 0, 1);
      let sx = x, sy = y;
      if (this.scatter > 0) {
        const sa = Math.random() * Math.PI * 2, sr = Math.random() * this.scatter * size;
        sx += Math.cos(sa) * sr; sy += Math.sin(sa) * sr;
      }
      let ang = this.baseAngle + (this.followAngle && this.dirAngle != null ? this.dirAngle : 0);
      if (this.angleJitter > 0) ang += (Math.random() - 0.5) * Math.PI * 2 * this.angleJitter;
      const pts = symmetryPoints(sx, sy, ang, this.symmetry);
      for (const pt of pts) this._stamp(pt.x, pt.y, size, alpha, pt.ang);
    }
    _stamp(x, y, size, alpha, ang) {
      const tx = x - this.t.ox, ty = y - this.t.oy;
      const r = size / 2;
      let dx = tx - r, dy = ty - r;
      if (this.aliased) { dx = Math.round(dx); dy = Math.round(dy); }
      const box = { x: Math.floor(dx) - 2, y: Math.floor(dy) - 2, w: Math.ceil(size) + 5, h: Math.ceil(size) + 5 };
      this.rect = U.rectUnion(this.rect, box);
      // zones touchées depuis le dernier aperçu / la dernière recomposition (coordonnées du calque)
      this.dirtyPreview = U.rectUnion(this.dirtyPreview, box);
      this.dirtyChange = U.rectUnion(this.dirtyChange, box);
      if (this.mode === 'clone') return this._dabClone(tx, ty, size, alpha, dx, dy);
      const ctx = this.direct ? this.t.canvas.getContext('2d') : this.bctx;
      const tipOpts = { aliased: this.aliased, roundness: this.roundness, angle: ang };
      if (this.direct) {
        // directement sur la cible (masques) : on rogne l'empreinte à la sélection
        ctx.globalAlpha = U.clamp(alpha * this.opacity, 0, 1);
        ctx.globalCompositeOperation = 'source-over';
        if (this.sel) {
          const S = Math.ceil(size) + 4;
          if (!this._ds || this._ds.width < S || this._ds.height < S) this._ds = U.canvas(S, S);
          const small = this._ds, sx = small.getContext('2d');
          const px = tx - S / 2, py = ty - S / 2;
          sx.globalCompositeOperation = 'source-over';
          sx.clearRect(0, 0, S, S);
          drawTip(sx, S / 2, S / 2, size, this.hardness, this.css, tipOpts);
          sx.globalCompositeOperation = 'destination-in';
          sx.drawImage(this.sel, -(px + this.t.ox), -(py + this.t.oy));
          sx.globalCompositeOperation = 'source-over';
          ctx.drawImage(small, 0, 0, S, S, px, py, S, S);
        } else {
          drawTip(ctx, tx, ty, size, this.hardness, this.css, tipOpts);
        }
        ctx.globalAlpha = 1;
        this.dirtyMove = U.rectUnion(this.dirtyMove, box);
        return;
      }
      ctx.globalAlpha = alpha;
      drawTip(ctx, tx, ty, size, this.hardness, this.css, tipOpts);
      ctx.globalAlpha = 1;
    }
    _dabClone(tx, ty, size, alpha, dx, dy) {
      const src = this.cloneSource, off = this.cloneOffset;
      const S = Math.ceil(size) + 2;
      if (!this._cs || this._cs.width !== S) this._cs = U.canvas(S, S);
      const small = this._cs, sx = small.getContext('2d');
      sx.globalCompositeOperation = 'source-over'; sx.clearRect(0, 0, S, S);
      // position source en coordonnées du canevas source
      const docX = tx + this.t.ox + off.dx, docY = ty + this.t.oy + off.dy;
      sx.drawImage(src.canvas, -(docX - src.ox - S / 2), -(docY - src.oy - S / 2));
      sx.globalCompositeOperation = 'destination-in';
      const tp = tip(size, this.hardness, '#000000');
      sx.drawImage(tp, (S - tp.width) / 2, (S - tp.height) / 2);
      this.bctx.globalAlpha = alpha;
      this.bctx.drawImage(small, tx - S / 2, ty - S / 2);
      this.bctx.globalAlpha = 1;
      void dx; void dy;
    }
    // Zone modifiée depuis le dernier appel, en coordonnées document (null : rien)
    takeDirty() {
      const r = this.direct ? this.dirtyMove : this.dirtyChange;
      this.dirtyChange = null;
      return r ? { x: r.x + this.t.ox, y: r.y + this.t.oy, w: r.w, h: r.h } : null;
    }
    // Tampon rogné à la sélection (sur la zone r seulement, si donnée)
    _clippedBuffer(r) {
      if (!this.sel) return this.buffer;
      const s = this.sbuf, x = s.getContext('2d');
      if (s.width !== this.buffer.width || s.height !== this.buffer.height) { s.width = this.buffer.width; s.height = this.buffer.height; }
      const z = r || { x: 0, y: 0, w: s.width, h: s.height };
      x.save(); x.beginPath(); x.rect(z.x, z.y, z.w, z.h); x.clip();
      x.clearRect(z.x, z.y, z.w, z.h);
      x.drawImage(this.buffer, 0, 0);
      x.globalCompositeOperation = 'destination-in';
      x.drawImage(this.sel, -this.t.ox, -this.t.oy);
      x.restore();
      return s;
    }
    _applyTo(ctx, r) {
      const op = this.mode === 'erase' ? 'destination-out' : KS.blendOp(this.blend || 'normal');
      const buf = this._clippedBuffer(r);
      if (this.lockAlpha && this.mode !== 'erase') {
        if (op === 'source-over') {
          ctx.globalAlpha = this.opacity;
          ctx.globalCompositeOperation = 'source-atop';
          ctx.drawImage(buf, 0, 0);
          ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
          return;
        }
        // Verrouillage de la transparence + mode de fusion : on compose sur un tampon rogné puis on réapplique l'alpha d'origine
        const z = r || { x: 0, y: 0, w: ctx.canvas.width, h: ctx.canvas.height };
        if (z.w > 0 && z.h > 0) {
          const tmp = U.canvas(z.w, z.h), tx = tmp.getContext('2d');
          tx.drawImage(ctx.canvas, z.x, z.y, z.w, z.h, 0, 0, z.w, z.h);
          tx.globalAlpha = this.opacity;
          tx.globalCompositeOperation = op;
          tx.drawImage(buf, z.x, z.y, z.w, z.h, 0, 0, z.w, z.h);
          tx.globalAlpha = 1;
          tx.globalCompositeOperation = 'destination-in';
          tx.drawImage(ctx.canvas, z.x, z.y, z.w, z.h, 0, 0, z.w, z.h);
          ctx.globalAlpha = 1;
          ctx.globalCompositeOperation = 'copy';
          ctx.drawImage(tmp, z.x, z.y);
          ctx.globalCompositeOperation = 'source-over';
        }
        return;
      }
      ctx.globalAlpha = this.opacity;
      ctx.globalCompositeOperation = op;
      ctx.drawImage(buf, 0, 0);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
    // Aperçu : copie du calque + tampon. La copie est faite une fois ; ensuite seules les
    // zones touchées depuis le dernier aperçu sont refaites (calque d'origine + tampon).
    preview() {
      if (this.direct) return null;
      const W = this.t.canvas.width, H = this.t.canvas.height, c = this.tmp, x = c.getContext('2d');
      if (!this._pv || c.width !== W || c.height !== H) {
        U.fitCanvas(c, W, H);
        x.drawImage(this.t.canvas, 0, 0);
        this._applyTo(x);
        this._pv = true;
      } else {
        const r = this.dirtyPreview && U.rectIntersect(this.dirtyPreview, { x: 0, y: 0, w: W, h: H });
        if (r) {
          x.save(); x.beginPath(); x.rect(r.x, r.y, r.w, r.h); x.clip();
          x.clearRect(r.x, r.y, r.w, r.h);
          x.drawImage(this.t.canvas, 0, 0);
          this._applyTo(x, r);
          x.restore();
        }
      }
      this.dirtyPreview = null;
      return { canvas: c, x: this.t.ox, y: this.t.oy };
    }
    commit() {
      // seul le rectangle du coup de pinceau est reporté sur le calque
      const r = this.rect && U.rectIntersect(this.rect, { x: 0, y: 0, w: this.t.canvas.width, h: this.t.canvas.height });
      if (!this.direct && r) {
        const x = this.t.canvas.getContext('2d');
        x.save(); x.beginPath(); x.rect(r.x, r.y, r.w, r.h); x.clip();
        this._applyTo(x, r);
        x.restore();
      }
      return this.rect;
    }
  }

  KS.Brush = { tip, drawTip, weight, symmetryPoints, PRESETS, Stroke };
})();
