// Gestes sur la zone de travail, sans peindre sur le document (comme Photoshop, et un peu plus) :
//   Alt + clic droit glissé (ou Alt + clic gauche glissé)  : taille (horizontal) / dureté (vertical)
//   Ctrl + Alt + clic droit glissé                          : opacité (horizontal) / flux (vertical)
//   Maj + Alt + clic droit                                  : sélecteur de couleur au curseur (carré + bande de teinte)
'use strict';
(() => {
  const T = KS.tools, V = KS.view, U = KS.util;
  // Tout outil à empreinte ronde qui a une taille : pinceaux, gomme, Suppression, correcteurs, tampon, densité, pinceau de réglage…
  const sizeable = t => !!t && !!t.o && Number.isFinite(t.o.size) && t.cursor === 'none';
  const SQ = 200, BAR = 26, GAP = 10; // sélecteur de couleur : carré saturation/luminosité + bande de teinte
  let gesture = null, suppressUntil = 0;
  const G = T.brushGesture = {};
  Object.defineProperty(G, 'active', { get: () => !!gesture });
  G.sizeable = sizeable;
  // Alt + clic gauche glissé : sauf les outils qui peignent déjà avec Alt (sélection rapide, pinceau de réglage)
  G.altLeft = t => sizeable(t) && !t.altPaints;

  const hudEl = () => { const el = KS.h('div.brush-hud', { 'aria-label': 'Réglage du pinceau' }); KS.$('#overlay-ui').appendChild(el); return el; };
  function placeHud(el, sx, sy) {
    el.style.left = U.clamp(sx + 18, 8, Math.max(8, V.w - el.offsetWidth - 8)) + 'px';
    el.style.top = U.clamp(sy + 20, 8, Math.max(8, V.h - el.offsetHeight - 8)) + 'px';
  }
  function label(g) {
    const t = g.tool;
    if (g.mode === 'color') return U.hex(KS.state.fg).toUpperCase();
    if (g.mode === 'opacity') return `Opacité : ${t.o.opacity} %${g.hasFlow ? ' · Flux : ' + t.o.flow + ' %' : ''}`;
    return `Taille : ${t.o.size} px${g.hasHardness ? ' · Dureté : ' + t.o.hardness + ' %' : ''}`;
  }
  function refresh() {
    if (!gesture) return;
    const g = gesture, t = g.tool;
    if (g.mode !== 'color') { T.refreshBrushCtl(t); if (t.id === 'quick-select' || g.mode === 'opacity') T.renderOptions(); }
    g.hud.textContent = label(g);
    if (g.mode === 'color') placeHud(g.hud, g.ox + SQ + GAP + BAR - 18, g.oy + SQ - 12);
    else { const p = V.toScreen(g.point.x, g.point.y); placeHud(g.hud, p.x, p.y); }
    KS.requestRender();
  }
  function start(e, doc, mode, from) {
    const tool = T.current;
    const pos = V.eventPos(e), point = V.toDoc(pos.sx, pos.sy);
    gesture = { tool, doc, mode, id: e.pointerId, startX: from ? from.x : e.clientX, startY: from ? from.y : e.clientY, zoom: V.zoom, point,
      size: tool.o.size, hardness: tool.o.hardness, hasHardness: Number.isFinite(tool.o.hardness),
      opacity: tool.o.opacity, flow: tool.o.flow, hasFlow: Number.isFinite(tool.o.flow), hud: hudEl() };
    if (mode === 'color') {
      const g = gesture; g.fg = { ...KS.state.fg }; g.hsv = U.rgb2hsv(KS.state.fg);
      // comme Photoshop : la couleur actuelle se trouve sous le curseur à l'ouverture
      g.ox = U.clamp(pos.sx - g.hsv.s * SQ, 6, Math.max(6, V.w - SQ - GAP - BAR - 6));
      g.oy = U.clamp(pos.sy - (1 - g.hsv.v) * SQ, 6, Math.max(6, V.h - SQ - 6));
      g.hud.classList.add('color');
    }
    try { if (!V.canvas.hasPointerCapture(e.pointerId)) V.canvas.setPointerCapture(e.pointerId); } catch { /* pointeur non capturable */ }
    V.mouse = { ...pos, ...point };
    V.canvas.style.cursor = mode === 'color' ? 'crosshair' : 'none';
    refresh(); return true;
  }
  // Alt + clic droit (Ctrl : opacité, Maj : couleur)
  G.begin = (e, doc) => {
    if (e.button === 2 && !e.altKey && !gesture) suppressUntil = 0;
    const tool = T.current;
    if (gesture || T.isDragging() || KS.modalOpen() || KS.pickingColor || T.spaceDown || e.button !== 2 || !e.altKey) return false;
    const mode = e.shiftKey ? 'color' : (e.ctrlKey || e.metaKey) ? 'opacity' : 'size';
    if (mode === 'color' ? !tool : !sizeable(tool)) return false;
    if (mode === 'opacity' && !Number.isFinite(tool.o.opacity)) return false;
    e.preventDefault();
    return start(e, doc, mode);
  };
  // Alt + clic gauche glissé : la pipette du simple clic laisse la place au réglage de taille dès que le pointeur bouge
  G.beginFromDrag = (e, doc, from) => {
    if (gesture || !sizeable(T.current)) return false;
    return start(e, doc, 'size', from);
  };
  G.move = e => {
    const g = gesture;
    if (!g || e.pointerId !== g.id) return false;
    e.preventDefault();
    if (KS.state.doc !== g.doc || (g.mode !== 'color' && T.current !== g.tool)) { G.finish(true); return true; }
    if (g.mode === 'color') {
      const { sx, sy } = V.eventPos(e);
      if (sx >= g.ox + SQ + GAP / 2) g.hsv.h = U.clamp((sy - g.oy) / SQ, 0, .9999) * 360;
      else { g.hsv.s = U.clamp((sx - g.ox) / SQ, 0, 1); g.hsv.v = U.clamp(1 - (sy - g.oy) / SQ, 0, 1); }
      KS.setFG(U.hsv2rgb(g.hsv));
      refresh(); return true;
    }
    const dx = e.clientX - g.startX, dy = e.clientY - g.startY;
    const delta = v => Math.abs(v) <= 3 ? 0 : v - Math.sign(v) * 3;
    if (g.mode === 'opacity') {
      g.tool.o.opacity = U.clamp(Math.round(g.opacity + delta(dx) * .4), 1, 100);
      if (g.hasFlow) g.tool.o.flow = U.clamp(Math.round(g.flow - delta(dy) * .4), 1, 100);
    } else {
      const min = g.tool.id === 'quick-select' ? 2 : 1, max = g.tool.id === 'quick-select' ? 800 : 2500;
      g.tool.o.size = U.clamp(Math.round(g.size + 2 * delta(dx) / Math.max(.01, g.zoom)), min, max);
      if (g.hasHardness) g.tool.o.hardness = U.clamp(Math.round(g.hardness + delta(dy) * .5), 0, 100);
    }
    refresh(); return true;
  };
  G.finish = cancel => {
    const g = gesture; if (!g) return;
    gesture = null; suppressUntil = Date.now() + 500;
    if (g.mode === 'color') { if (cancel) KS.setFG(g.fg); }
    else if (cancel) {
      g.tool.o.size = g.size;
      if (g.hasHardness) g.tool.o.hardness = g.hardness;
      if (Number.isFinite(g.opacity)) g.tool.o.opacity = g.opacity;
      if (g.hasFlow) g.tool.o.flow = g.flow;
    }
    else T.saveOpts(g.tool);
    g.hud.remove();
    try { if (V.canvas.hasPointerCapture(g.id)) V.canvas.releasePointerCapture(g.id); } catch { /* déjà relâché */ }
    T.refreshBrushCtl(g.tool); T.renderOptions(); T.updateCursor(); KS.requestRender();
  };
  G.end = e => {
    if (!gesture || e.pointerId !== gesture.id) return false;
    e.preventDefault();
    G.finish(e.type !== 'pointerup'); return true;
  };
  G.contextMenu = () => !!gesture || Date.now() < suppressUntil;
  G.draw = ctx => {
    const g = gesture; if (!g) return;
    ctx.save();
    if (g.mode === 'color') {
      const { ox, oy, hsv } = g, bx = ox + SQ + GAP;
      ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 18;
      ctx.fillStyle = U.hex(U.hsv2rgb({ h: hsv.h, s: 1, v: 1 })); ctx.fillRect(ox, oy, SQ, SQ);
      ctx.shadowBlur = 0;
      let gr = ctx.createLinearGradient(ox, 0, ox + SQ, 0); gr.addColorStop(0, '#fff'); gr.addColorStop(1, 'rgba(255,255,255,0)'); ctx.fillStyle = gr; ctx.fillRect(ox, oy, SQ, SQ);
      gr = ctx.createLinearGradient(0, oy, 0, oy + SQ); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, '#000'); ctx.fillStyle = gr; ctx.fillRect(ox, oy, SQ, SQ);
      gr = ctx.createLinearGradient(0, oy, 0, oy + SQ);
      for (let i = 0; i <= 6; i++) gr.addColorStop(i / 6, U.hex(U.hsv2rgb({ h: (i * 60) % 360, s: 1, v: 1 })));
      ctx.fillStyle = gr; ctx.fillRect(bx, oy, BAR, SQ);
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.strokeRect(ox + .5, oy + .5, SQ - 1, SQ - 1); ctx.strokeRect(bx + .5, oy + .5, BAR - 1, SQ - 1);
      // repères : point de la couleur, curseur de teinte, ancienne / nouvelle couleur
      const px = ox + hsv.s * SQ, py = oy + (1 - hsv.v) * SQ, hy = oy + hsv.h / 360 * SQ;
      ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2); ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.stroke(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.strokeRect(bx - 2, hy - 3, BAR + 4, 6);
      ctx.fillStyle = U.hex(g.fg); ctx.fillRect(ox, oy + SQ + 6, SQ / 2, 14);
      ctx.fillStyle = U.hex(KS.state.fg); ctx.fillRect(ox + SQ / 2, oy + SQ + 6, SQ / 2, 14);
    } else {
      const p = V.toScreen(g.point.x, g.point.y), radius = Math.max(.5, g.tool.o.size * V.zoom / 2);
      const hardness = g.hasHardness ? g.tool.o.hardness / 100 : 1;
      const rd = U.clamp(Number.isFinite(g.tool.o.roundness) ? g.tool.o.roundness / 100 : 1, 0.1, 1);
      const ang = (Number.isFinite(g.tool.o.angle) ? g.tool.o.angle : 0) * Math.PI / 180;
      const alpha = g.mode === 'opacity' ? .7 * g.tool.o.opacity / 100 : .5;
      const tint = g.mode === 'opacity' ? KS.state.fg : { r: 239, g: 68, b: 68 }, rgba = a => `rgba(${tint.r},${tint.g},${tint.b},${a})`;
      ctx.save();
      ctx.translate(p.x, p.y);
      if (rd < 0.99) { if (ang) ctx.rotate(ang); ctx.scale(1, rd); }
      ctx.beginPath(); ctx.arc(0, 0, radius, 0, Math.PI * 2);
      if (hardness >= .99) ctx.fillStyle = rgba(alpha * .9);
      else {
        const gradient = ctx.createRadialGradient(0, 0, radius * hardness, 0, 0, radius);
        gradient.addColorStop(0, rgba(alpha)); gradient.addColorStop(1, rgba(0)); ctx.fillStyle = gradient;
      }
      ctx.fill();
      ctx.restore();
      ctx.beginPath();
      if (rd < 0.99) ctx.ellipse(p.x, p.y, radius, Math.max(.5, radius * rd), ang, 0, Math.PI * 2);
      else ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.stroke();
      ctx.lineWidth = 1; ctx.strokeStyle = '#ffffff'; ctx.stroke();
    }
    ctx.restore();
  };
  // Sélecteur de forme (clic droit ou clic sur l'aperçu) : taille, dureté, préréglages, dynamique de forme
  let picker = null;
  G.closePicker = () => { if (picker) { picker.remove(); picker = null; document.removeEventListener('pointerdown', outside, true); } };
  const outside = e => { if (picker && !picker.contains(e.target)) G.closePicker(); };
  function presetPreviewCanvas(opts) {
    const cv = KS.h('canvas', { width: 28, height: 22 });
    const x = cv.getContext('2d');
    const col = getComputedStyle(document.body).getPropertyValue('--text').trim() || '#fff';
    const hard = (opts.hardness ?? 100) / 100;
    const rd = U.clamp((opts.roundness ?? 100) / 100, 0.15, 1);
    const ang = ((opts.angle ?? 0) * Math.PI) / 180;
    const sc = (opts.scatter ?? 0) / 100;
    if (sc > 0.15) {
      const pts = [[7, 13, 5], [14, 7, 4], [21, 15, 5.5], [12, 16, 3.5], [19, 8, 4]];
      for (const [px, py, s] of pts) KS.Brush.drawTip(x, px, py, s, hard, col, { roundness: rd, angle: ang });
    } else {
      KS.Brush.drawTip(x, 14, 11, 16, hard, col, { roundness: rd, angle: ang });
    }
    return cv;
  }
  G.picker = (tool, x, y, more) => {
    G.closePicker();
    const h = KS.h, ui = KS.ui, hasH = Number.isFinite(tool.o.hardness), hasShape = Number.isFinite(tool.o.roundness);
    const max = tool.id === 'quick-select' ? 800 : 2500;
    const clampPos = () => {
      if (!picker) return;
      const r = picker.getBoundingClientRect();
      picker.style.left = U.clamp(parseFloat(picker.style.left) || x + 4, 8, Math.max(8, innerWidth - r.width - 8)) + 'px';
      picker.style.top = U.clamp(parseFloat(picker.style.top) || y + 4, 8, Math.max(8, innerHeight - r.height - 8)) + 'px';
    };
    const set = (k, v) => { T.setOpt(tool, k, v); T.refreshBrushCtl(tool); T.renderOptions(); sync(); KS.requestRender(); };
    const size = ui.paramRow({ id: 'size', label: 'Taille', min: 1, max, unit: 'px', log: true }, tool.o.size, v => set('size', Math.round(v)));
    const hard = hasH ? ui.paramRow({ id: 'hardness', label: 'Dureté', min: 0, max: 100, unit: '%' }, tool.o.hardness, v => set('hardness', Math.round(v))) : null;
    // formes : rond dur → rond doux, dessinées avec leur vrai flou
    const tips = hasH ? h('div.bp-tips', ...[100, 80, 60, 40, 20, 0].map(v => {
      const b = h('button.bp-tip', { type: 'button', title: v === 100 ? 'Rond dur' : v === 0 ? 'Rond doux' : 'Dureté ' + v + ' %', 'data-h': v },
        h('i', { style: { width: '20px', height: '20px', background: `radial-gradient(circle, var(--text) ${v * .7}%, transparent 71%)` } }));
      b.addEventListener('click', () => { set('hardness', v); hard?.set(v); });
      return b;
    })) : null;
    const sizes = h('div.bp-tips', ...[5, 10, 25, 50, 100, 200].map(v => {
      const b = h('button.bp-tip', { type: 'button', title: v + ' px', 'data-s': v }, h('i', { style: { width: Math.max(3, Math.round(4 + Math.sqrt(v) * 1.5)) + 'px', height: Math.max(3, Math.round(4 + Math.sqrt(v) * 1.5)) + 'px', background: 'var(--text)' } }), h('small', { text: String(v) }));
      b.addEventListener('click', () => { set('size', v); size.set(v); });
      return b;
    }));
    let dynBlock = null, presetWrap = null, dynCtls = {};
    const applyPreset = p => {
      for (const [k, v] of Object.entries(p.opts || {})) if (k in tool.o) tool.o[k] = v;
      T.saveOpts(tool); T.refreshBrushCtl(tool); T.renderOptions();
      size.set(tool.o.size); hard?.set(tool.o.hardness);
      dynCtls.roundness?.set(tool.o.roundness); dynCtls.angle?.set(tool.o.angle);
      dynCtls.followAngle?.set(tool.o.followAngle); dynCtls.scatter?.set(tool.o.scatter);
      dynCtls.sizeJitter?.set(tool.o.sizeJitter); dynCtls.angleJitter?.set(tool.o.angleJitter);
      sync(); KS.requestRender();
      G.flash(`Forme : ${p.name}`);
    };
    if (hasShape) {
      const presetGrid = h('div.bp-presets');
      const renderPresets = () => {
        presetGrid.innerHTML = '';
        const custom = Array.isArray(KS.prefs.brushPresets) ? KS.prefs.brushPresets : [];
        const all = [...(KS.Brush.PRESETS || []), ...custom.map(p => ({ ...p, custom: true }))];
        for (const p of all) {
          const b = h('button.bp-preset' + (p.custom ? '.custom' : ''), {
            type: 'button', 'data-preset': p.id,
            title: p.name + (p.custom ? ' (clic droit pour supprimer)' : ''),
          }, presetPreviewCanvas(p.opts), h('span', { text: p.name }));
          b.addEventListener('click', () => applyPreset(p));
          if (p.custom) {
            b.addEventListener('contextmenu', e => {
              e.preventDefault(); e.stopPropagation();
              KS.prefs.brushPresets = custom.filter(x => x.id !== p.id);
              KS.prefs.save(); renderPresets();
            });
          }
          presetGrid.appendChild(b);
        }
        const addBtn = h('button.bp-preset.add', { type: 'button', title: 'Enregistrer la forme actuelle comme préréglage' },
          h('span', { html: KS.icon('plus') }), h('span', { text: 'Enregistrer' }));
        addBtn.addEventListener('click', () => {
          const list = Array.isArray(KS.prefs.brushPresets) ? KS.prefs.brushPresets.slice() : [];
          const id = 'user-' + Date.now();
          const name = `Perso ${list.length + 1}`;
          const keys = ['size', 'hardness', 'roundness', 'angle', 'followAngle', 'spacing', 'scatter', 'sizeJitter', 'angleJitter', 'flow', 'smoothing', 'pullString'];
          const opts = {};
          for (const k of keys) if (k in tool.o) opts[k] = tool.o[k];
          list.push({ id, name, opts });
          KS.prefs.brushPresets = list; KS.prefs.save();
          renderPresets(); clampPos();
          G.flash(`Préréglage enregistré : ${name}`);
        });
        presetGrid.appendChild(addBtn);
      };
      renderPresets();
      presetWrap = h('div.bp-sec', h('div.bp-sec-title', { text: 'Préréglages' }), presetGrid);

      const hasActiveDyn = (tool.o.roundness ?? 100) < 100 || (tool.o.scatter ?? 0) > 0 || (tool.o.sizeJitter ?? 0) > 0 || (tool.o.angleJitter ?? 0) > 0 || !!tool.o.followAngle;
      dynCtls.roundness = ui.paramRow({ id: 'roundness', label: 'Arrondi', min: 10, max: 100, unit: '%' }, tool.o.roundness ?? 100, v => set('roundness', Math.round(v)));
      dynCtls.angle = ui.paramRow({ id: 'angle', label: 'Angle', min: 0, max: 360, unit: '°' }, tool.o.angle ?? 0, v => set('angle', Math.round(v)));
      dynCtls.followAngle = ui.check('Suivre la direction du tracé', !!tool.o.followAngle, v => set('followAngle', v));
      dynCtls.scatter = ui.paramRow({ id: 'scatter', label: 'Dispersion', min: 0, max: 200, unit: '%' }, tool.o.scatter ?? 0, v => set('scatter', Math.round(v)));
      dynCtls.sizeJitter = ui.paramRow({ id: 'sizeJitter', label: 'Variation de taille', min: 0, max: 100, unit: '%' }, tool.o.sizeJitter ?? 0, v => set('sizeJitter', Math.round(v)));
      dynCtls.angleJitter = ui.paramRow({ id: 'angleJitter', label: 'Variation d’angle', min: 0, max: 100, unit: '%' }, tool.o.angleJitter ?? 0, v => set('angleJitter', Math.round(v)));
      const resetDyn = ui.btn('Réinitialiser la forme', () => {
        Object.assign(tool.o, { roundness: 100, angle: 0, followAngle: false, scatter: 0, sizeJitter: 0, angleJitter: 0 });
        T.saveOpts(tool); T.refreshBrushCtl(tool); T.renderOptions();
        dynCtls.roundness.set(100); dynCtls.angle.set(0); dynCtls.followAngle.set(false);
        dynCtls.scatter.set(0); dynCtls.sizeJitter.set(0); dynCtls.angleJitter.set(0);
        KS.requestRender();
      }, '.small');
      dynBlock = h('details.bp-dyn', hasActiveDyn ? { open: true } : null,
        h('summary', { text: 'Forme & dynamique' }),
        h('div.bp-dyn-body', dynCtls.roundness, dynCtls.angle, dynCtls.followAngle, dynCtls.scatter, dynCtls.sizeJitter, dynCtls.angleJitter, resetDyn));
      dynBlock.addEventListener('toggle', () => setTimeout(clampPos));
    }
    const moreBtn = more ? KS.ui.btn('Autres actions…', () => { G.closePicker(); more(); }, '.small.bp-more') : null;
    picker = h('div.brush-picker', { role: 'dialog', 'aria-label': 'Forme de ' + tool.name },
      h('div.bp-head', h('span', { text: tool.name }), h('span.note', { text: 'Entrée / Échap : fermer' })),
      size, hard, tips, sizes, presetWrap, dynBlock, moreBtn);
    function sync() {
      picker?.querySelectorAll('[data-h]').forEach(b => b.classList.toggle('on', +b.dataset.h === tool.o.hardness));
      picker?.querySelectorAll('[data-s]').forEach(b => b.classList.toggle('on', +b.dataset.s === tool.o.size));
    }
    picker.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); G.closePicker(); } });
    document.body.appendChild(picker); sync();
    picker.style.left = (x + 4) + 'px';
    picker.style.top = (y + 4) + 'px';
    clampPos();
    setTimeout(() => document.addEventListener('pointerdown', outside, true));
    return picker;
  };
  window.addEventListener('keydown', e => { if (picker && (e.key === 'Escape' || e.key === 'Enter')) { e.preventDefault(); e.stopImmediatePropagation(); G.closePicker(); } }, true);
  KS.on('tool', () => G.closePicker());
  // Bulle brève près du curseur (raccourcis [ ], chiffres, modes de fusion…) à la place d'une notification
  let flashEl = null, flashTimer = 0;
  G.flash = text => {
    if (!flashEl || !flashEl.isConnected) { flashEl = hudEl(); flashEl.classList.add('flash'); }
    flashEl.textContent = text;
    const m = V.mouse || { sx: V.w / 2 - 60, sy: V.h / 2 - 20 };
    placeHud(flashEl, m.sx, m.sy);
    clearTimeout(flashTimer); flashTimer = setTimeout(() => { flashEl?.remove(); flashEl = null; }, 900);
  };
  window.addEventListener('keydown', e => {
    if (!gesture) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); G.finish(true); return; }
    // Ne pas changer d'outil ou déclencher une commande au milieu du geste.
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);
  window.addEventListener('keyup', e => { if (gesture && e.key === 'Alt') { e.preventDefault(); G.finish(false); } }, true);
  window.addEventListener('blur', () => G.finish(false));
  KS.on('doc', () => { if (gesture && KS.state.doc !== gesture.doc) G.finish(true); });
  KS.on('tool', () => { if (gesture && gesture.mode !== 'color' && T.current !== gesture.tool) G.finish(true); });
})();
