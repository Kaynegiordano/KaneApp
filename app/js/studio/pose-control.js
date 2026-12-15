// Kane Control (Pose) : extraction de squelette 133 pts sur GPU, éditeur de squelette interactif
// et pilotage natif ANIMA (Control-LoRA / ControlNet-LLLite v2 + repli sans modèle).
'use strict';
(() => {
  const U = KS.util, h = KS.h, ui = KS.ui, N = KS.native;
  const THR = 0.3;

  // Articulations COCO-17 (noms français pour l'info-bulle au survol)
  const JOINT_NAMES = [
    'Nez', 'Œil G', 'Œil D', 'Oreille G', 'Oreille D',
    'Épaule G', 'Épaule D', 'Coude G', 'Coude D', 'Poignet G', 'Poignet D',
    'Hanche G', 'Hanche D', 'Genou G', 'Genou D', 'Cheville G', 'Cheville D',
  ];
  // Membres OpenPose-18 (17 = cou = milieu des épaules 5 et 6)
  const LIMBS = [
    [17, 6], [17, 5], [6, 8], [8, 10], [5, 7], [7, 9],
    [17, 12], [12, 14], [14, 16], [17, 11], [11, 13], [13, 15],
    [17, 0], [0, 2], [2, 4], [0, 1], [1, 3],
  ];
  const COLORS = [
    '#ff2828', '#ff6420', '#ffaa00', '#ffee00', '#aaff00', '#55ff22',
    '#00ee44', '#00ff88', '#00ffcc', '#00d8ff', '#0099ff', '#2266ff',
    '#4444ff', '#7733ff', '#b033ff', '#ee33ff', '#ff33aa', '#ff3366',
  ];
  const HAND_EDGES = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [0, 9], [9, 10], [10, 11], [11, 12],
    [0, 13], [13, 14], [14, 15], [15, 16],
    [0, 17], [17, 18], [18, 19], [19, 20],
  ];
  // Paires gauche/droite à échanger lors d'un miroir horizontal pour garder la symétrie anatomique
  const LR_PAIRS = [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 20], [18, 21], [19, 22]];

  const clone = o => JSON.parse(JSON.stringify(o));
  const pngBytes = async c => new Uint8Array(await (await U.blobFromCanvas(c)).arrayBuffer());

  const DEFAULTS = () => ({
    v: 2,
    enabled: false,
    model: 'auto',
    strength: 1.0,
    start: 0.0,
    end: 0.85,
    cfg_boost: 0.65,
    body: true,
    hands: true,
    face: true,
    feet: true,
    auto_tags: true,
    align_prompt: true,
    thick: false,
    tame_kanedraw: true,
    refOpacity: 0.32,
  });

  // État en séance (squelette édité, squelette d'origine, image de référence en filigrane, pile d'annulation)
  const SESS = {
    t2i: { pose: null, orig: null, refCanvas: null, refName: '', tags: [], undo: [], sel: 0 },
    i2i: { pose: null, orig: null, refCanvas: null, refName: '', tags: [], undo: [], sel: 0 },
  };
  let C = null; // contexte injecté par studio.js

  function ensureOpts(k) {
    const st = C.FX[k];
    if (!st.kctrl || typeof st.kctrl !== 'object') {
      st.kctrl = DEFAULTS();
    } else {
      const oldV = +st.kctrl.v || 1;
      st.kctrl = { ...DEFAULTS(), ...st.kctrl };
      if (oldV < 2) {
        if (+st.kctrl.strength <= 0.91) st.kctrl.strength = 1.0;
        if (+st.kctrl.end <= 0.76) st.kctrl.end = 0.85;
        st.kctrl.auto_tags = true;
        st.kctrl.align_prompt = true;
        st.kctrl.cfg_boost = 0.65;
        st.kctrl.tame_kanedraw = true;
        st.kctrl.v = 2;
      }
    }
    return st.kctrl;
  }

  // Adapte les coordonnées normalisées [0..1] d'une pose source (sw×sh) au ratio cible (tw×th) sans étirement (contain centré)
  function fitPoseToAspect(pose, tw, th) {
    if (!pose || !pose.people || !pose.people.length) return pose;
    const sw = Math.max(1, pose.width || tw), sh = Math.max(1, pose.height || th);
    const sRatio = sw / sh, tRatio = tw / th;
    if (Math.abs(sRatio - tRatio) < 0.01) return { ...clone(pose), width: tw, height: th };
    const sx = sRatio < tRatio ? sRatio / tRatio : 1;
    const sy = sRatio > tRatio ? tRatio / sRatio : 1;
    const ox = (1 - sx) * 0.5, oy = (1 - sy) * 0.5;
    const out = clone(pose);
    out.width = tw; out.height = th;
    for (const p of out.people) {
      for (const pt of p.keypoints) { pt[0] = ox + pt[0] * sx; pt[1] = oy + pt[1] * sy; }
      if (p.box) p.box = [ox + p.box[0] * sx, oy + p.box[1] * sy, ox + p.box[2] * sx, oy + p.box[3] * sy];
    }
    return out;
  }

  function personBounds(p) {
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0, n = 0;
    for (let i = 0; i < Math.min(17, p.keypoints.length); i++) {
      if ((p.scores[i] || 0) < THR) continue;
      const [x, y] = p.keypoints[i];
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      n++;
    }
    return n ? { x0, y0, x1, y1, cx: (x0 + x1) * 0.5, cy: (y0 + y1) * 0.5, w: Math.max(0.02, x1 - x0), h: Math.max(0.02, y1 - y0) }
      : { x0: 0.3, y0: 0.2, x1: 0.7, y1: 0.8, cx: 0.5, cy: 0.5, w: 0.4, h: 0.6 };
  }

  function translatePerson(p, dx, dy) {
    for (const pt of p.keypoints) { pt[0] += dx; pt[1] += dy; }
    if (p.box) { p.box[0] += dx; p.box[1] += dy; p.box[2] += dx; p.box[3] += dy; }
  }

  function scalePerson(p, factor) {
    const b = personBounds(p);
    for (const pt of p.keypoints) {
      pt[0] = b.cx + (pt[0] - b.cx) * factor;
      pt[1] = b.cy + (pt[1] - b.cy) * factor;
    }
  }

  function mirrorPerson(p) {
    for (const pt of p.keypoints) pt[0] = 1 - pt[0];
    const swap = (a, b) => {
      if (a >= p.keypoints.length || b >= p.keypoints.length) return;
      [p.keypoints[a], p.keypoints[b]] = [p.keypoints[b], p.keypoints[a]];
      [p.scores[a], p.scores[b]] = [p.scores[b], p.scores[a]];
    };
    for (const [a, b] of LR_PAIRS) swap(a, b);
    // Échange main gauche (91..111) et main droite (112..132)
    if (p.keypoints.length >= 133) for (let i = 0; i < 21; i++) swap(91 + i, 112 + i);
  }

  function centerFitPerson(p) {
    const b = personBounds(p);
    const scale = Math.min(0.76 / b.w, 0.82 / b.h);
    scalePerson(p, scale);
    const nb = personBounds(p);
    translatePerson(p, 0.5 - nb.cx, 0.5 - nb.cy);
  }

  // Déplace une articulation (0..16) et fait suivre les sous-points liés (mains avec poignets, visage avec nez, pieds avec chevilles)
  function moveJoint(p, idx, nx, ny) {
    const [ox, oy] = p.keypoints[idx];
    const dx = nx - ox, dy = ny - oy;
    p.keypoints[idx][0] = nx;
    p.keypoints[idx][1] = ny;
    p.scores[idx] = Math.max(p.scores[idx] || 0, 0.9);
    const shiftRange = (a, b) => {
      for (let i = a; i <= b && i < p.keypoints.length; i++) {
        p.keypoints[i][0] += dx;
        p.keypoints[i][1] += dy;
      }
    };
    if (idx === 0) { shiftRange(1, 4); shiftRange(23, 90); }
    else if (idx === 9) shiftRange(91, 111);
    else if (idx === 10) shiftRange(112, 132);
    else if (idx === 15) shiftRange(17, 19);
    else if (idx === 16) shiftRange(20, 22);
  }

  function neckOf(p) {
    const kp = p.keypoints, sc = p.scores;
    if (kp.length > 6 && (sc[5] || 0) >= THR && (sc[6] || 0) >= THR) {
      return [(kp[5][0] + kp[6][0]) * 0.5, (kp[5][1] + kp[6][1]) * 0.5, Math.min(sc[5], sc[6])];
    }
    return null;
  }

  // Rendu interactif du squelette sur le canvas éditeur
  function drawEditor(canvas, sess, opts, hover, selIdx) {
    const W = canvas.width, H = canvas.height;
    const x = canvas.getContext('2d');
    x.clearRect(0, 0, W, H);
    x.fillStyle = '#0d0f14';
    x.fillRect(0, 0, W, H);

    // Grille subtile de cadrage (règle des tiers)
    x.strokeStyle = 'rgba(255,255,255,0.06)';
    x.lineWidth = 1;
    for (const f of [1 / 3, 2 / 3]) {
      x.beginPath(); x.moveTo(W * f, 0); x.lineTo(W * f, H); x.stroke();
      x.beginPath(); x.moveTo(0, H * f); x.lineTo(W, H * f); x.stroke();
    }

    // Image de référence en filigrane (cadrée en contain, comme la pose)
    if (sess.refCanvas && opts.refOpacity > 0.01) {
      const sw = sess.refCanvas.width, sh = sess.refCanvas.height;
      const k = Math.min(W / sw, H / sh), dw = sw * k, dh = sh * k;
      x.save();
      x.globalAlpha = U.clamp(+opts.refOpacity, 0, 1);
      x.drawImage(sess.refCanvas, (W - dw) * 0.5, (H - dh) * 0.5, dw, dh);
      x.restore();
    }

    const people = sess.pose && sess.pose.people ? sess.pose.people : [];
    if (!people.length) {
      x.fillStyle = 'rgba(255,255,255,0.45)';
      x.font = '500 13px system-ui';
      x.textAlign = 'center';
      x.fillText('Déposez une image de référence ici', W * 0.5, H * 0.5 - 8);
      x.font = '12px system-ui';
      x.fillStyle = 'rgba(255,255,255,0.3)';
      x.fillText('Photo, dessin ou capture : le squelette est extrait sur le GPU', W * 0.5, H * 0.5 + 14);
      return;
    }

    people.forEach((p, pi) => {
      const active = pi === selIdx;
      const kp = p.keypoints, sc = p.scores;
      const neck = neckOf(p);
      const pt = i => i === 17 ? (neck ? [neck[0] * W, neck[1] * H, neck[2]] : [0, 0, 0])
        : (i < kp.length ? [kp[i][0] * W, kp[i][1] * H, sc[i] || 0] : [0, 0, 0]);

      x.save();
      if (!active && people.length > 1) x.globalAlpha = 0.5;

      // Membres du corps
      if (opts.body !== false) {
        x.lineCap = 'round';
        LIMBS.forEach(([a, b], li) => {
          const pa = pt(a), pb = pt(b);
          if (pa[2] < THR || pb[2] < THR) return;
          x.strokeStyle = COLORS[li % COLORS.length];
          x.lineWidth = active ? 5 : 3.5;
          x.beginPath(); x.moveTo(pa[0], pa[1]); x.lineTo(pb[0], pb[1]); x.stroke();
        });
      }

      // Pieds
      if (opts.feet !== false && kp.length >= 23) {
        x.strokeStyle = '#00c8ff'; x.lineWidth = 2;
        for (const [a, b] of [[15, 17], [15, 18], [15, 19], [16, 20], [16, 21], [16, 22]]) {
          const pa = pt(a), pb = pt(b);
          if (pa[2] < THR || pb[2] < THR) continue;
          x.beginPath(); x.moveTo(pa[0], pa[1]); x.lineTo(pb[0], pb[1]); x.stroke();
        }
      }

      // Mains (21 pts chacune)
      if (opts.hands !== false && kp.length >= 133) {
        x.lineWidth = 1.6;
        for (const off of [91, 112]) {
          HAND_EDGES.forEach(([a, b], ei) => {
            const pa = pt(off + a), pb = pt(off + b);
            if (pa[2] < THR || pb[2] < THR) return;
            x.strokeStyle = `hsl(${Math.round(ei / HAND_EDGES.length * 360)}, 95%, 60%)`;
            x.beginPath(); x.moveTo(pa[0], pa[1]); x.lineTo(pb[0], pb[1]); x.stroke();
          });
        }
      }

      // Visage (68 pts)
      if (opts.face !== false && kp.length >= 91) {
        x.fillStyle = 'rgba(255,255,255,0.85)';
        for (let i = 23; i < 91; i++) {
          const pf = pt(i);
          if (pf[2] < THR) continue;
          x.beginPath(); x.arc(pf[0], pf[1], 1.6, 0, Math.PI * 2); x.fill();
        }
      }

      // Articulations manipulables (0..16)
      if (opts.body !== false) {
        for (let i = 0; i < Math.min(17, kp.length); i++) {
          const pj = pt(i);
          if (pj[2] < THR) continue;
          const isHov = hover && hover.pi === pi && hover.ji === i;
          const r = isHov ? 7.5 : (active ? 5 : 3.5);
          x.fillStyle = isHov ? '#ffffff' : COLORS[i % COLORS.length];
          x.strokeStyle = '#0d0f14';
          x.lineWidth = isHov ? 2.5 : 1.5;
          x.beginPath(); x.arc(pj[0], pj[1], r, 0, Math.PI * 2); x.fill(); x.stroke();
        }
      }

      // Étiquette de l'articulation survolée
      if (hover && hover.pi === pi && hover.ji >= 0) {
        const pj = pt(hover.ji), lbl = JOINT_NAMES[hover.ji] || '';
        if (lbl) {
          x.font = '600 11px system-ui';
          const tw = x.measureText(lbl).width + 12;
          const tx = U.clamp(pj[0] - tw * 0.5, 6, W - tw - 6), ty = Math.max(24, pj[1] - 16);
          x.fillStyle = 'rgba(15,18,24,0.92)';
          x.beginPath(); x.roundRect(tx, ty - 14, tw, 20, 5); x.fill();
          x.fillStyle = '#fff'; x.textAlign = 'center';
          x.fillText(lbl, tx + tw * 0.5, ty);
        }
      }
      x.restore();
    });
  }

  // Recherche du point (articulation ou torse) sous le curseur
  function hitTest(sess, canvas, cx, cy, selIdx) {
    const people = sess.pose && sess.pose.people ? sess.pose.people : [];
    const W = canvas.width, H = canvas.height;
    let best = null, bestD = 14;
    // Priorité au personnage sélectionné
    const order = people.map((_, i) => i).sort((a, b) => (a === selIdx ? -1 : b === selIdx ? 1 : 0));
    for (const pi of order) {
      const p = people[pi], kp = p.keypoints, sc = p.scores;
      for (let ji = 0; ji < Math.min(17, kp.length); ji++) {
        if ((sc[ji] || 0) < THR) continue;
        const d = Math.hypot(kp[ji][0] * W - cx, kp[ji][1] * H - cy);
        if (d < bestD) { bestD = d; best = { kind: 'joint', pi, ji }; }
      }
      if (best) return best;
    }
    for (const pi of order) {
      const b = personBounds(people[pi]);
      const nx = cx / W, ny = cy / H;
      if (nx >= b.x0 - 0.04 && nx <= b.x1 + 0.04 && ny >= b.y0 - 0.04 && ny <= b.y1 + 0.04) {
        return { kind: 'person', pi, ji: -1 };
      }
    }
    return null;
  }

  async function extractFromCanvas(canvas, name, k = 't2i') {
    if (!canvas) return false;
    if (!(await C.ensureCat())) return false;
    if (!N || !N.forgeKctrlExtract) { KS.toast('Extraction de pose indisponible dans cette version.', 'err', 4000); return false; }
    const bytes = await pngBytes(canvas);
    const r = await N.forgeKctrlExtract(C.url(), { max_people: 6 }, bytes);
    if (!r || !r.ok) { KS.toast('Pose : ' + ((r && r.error) || 'échec de l’extraction'), 'err', 5000); return false; }
    const st = C.FX[k], opts = ensureOpts(k), sess = SESS[k];
    const fitted = fitPoseToAspect(r.pose, +st.width || 1024, +st.height || 1024);
    sess.pose = fitted;
    sess.orig = clone(fitted);
    sess.refCanvas = U.copyCanvas(canvas);
    sess.refName = name || 'Image de référence';
    sess.tags = r.tags || [];
    sess.undo = [];
    sess.sel = 0;
    opts.enabled = !!(fitted && fitted.people && fitted.people.length);
    C.save();
    C.onChanged();
    const n = fitted.people.length;
    KS.toast(n ? `Pose extraite (${n} personnage${n > 1 ? 's' : ''}${r.timeMs ? ` · ${Math.round(r.timeMs)} ms` : ''})` : 'Aucun personnage détecté dans cette image', n ? 'ok' : 'info', 2600);
    return n > 0;
  }

  async function openEditor(k = 't2i') {
    const st = C.FX[k], opts = ensureOpts(k), sess = SESS[k];
    const { slider, select, check, tbtn } = KS.fxui;
    let cat = C.getCat();
    let kinfo = (cat && cat.kctrlInfo) || null;
    if (!kinfo && N && N.forgeKctrlInfo && KS.engine && KS.engine.ready()) {
      const r = await N.forgeKctrlInfo(C.url());
      if (r && r.ok && r.info) { kinfo = r.info; if (cat) cat.kctrlInfo = r.info; }
    }

    const tw = +st.width || 1024, th = +st.height || 1024;
    const maxW = 480, maxH = 520;
    const sc = Math.min(maxW / tw, maxH / th);
    const cv = h('canvas.kp-canvas', { width: Math.max(200, Math.round(tw * sc)), height: Math.max(200, Math.round(th * sc)) });
    const stage = h('div.kp-stage', cv);
    const side = h('div.kp-side');
    const bar = h('div.kp-tbar');
    const status = h('div.kp-status');
    let hover = null, drag = null, mode = 'joint', dlPoll = null, dlg = null;

    const pushUndo = () => {
      if (!sess.pose) return;
      sess.undo.push(clone(sess.pose));
      if (sess.undo.length > 25) sess.undo.shift();
    };
    const undo = () => {
      if (!sess.undo.length) return;
      sess.pose = sess.undo.pop();
      redraw();
    };
    const redraw = () => {
      drawEditor(cv, sess, opts, hover, sess.sel);
      const n = sess.pose && sess.pose.people ? sess.pose.people.length : 0;
      status.textContent = n
        ? `${n} personnage${n > 1 ? 's' : ''} · Cadre ${tw} × ${th} px${sess.tags.length ? ' · ' + sess.tags.join(', ') : ''}`
        : `Cadre cible : ${tw} × ${th} px · Aucune pose chargée`;
    };

    const canvasCoords = e => {
      const r = cv.getBoundingClientRect();
      return [(e.clientX - r.left) * (cv.width / Math.max(1, r.width)), (e.clientY - r.top) * (cv.height / Math.max(1, r.height))];
    };

    cv.addEventListener('pointerdown', e => {
      if (!sess.pose || !sess.pose.people.length) return;
      const [cx, cy] = canvasCoords(e);
      const hit = hitTest(sess, cv, cx, cy, sess.sel);
      if (!hit) return;
      cv.setPointerCapture(e.pointerId);
      sess.sel = hit.pi;
      pushUndo();
      const useMove = mode === 'move' || e.altKey || hit.kind === 'person';
      drag = { kind: useMove ? 'person' : 'joint', pi: hit.pi, ji: hit.ji, x0: cx / cv.width, y0: cy / cv.height, snap: clone(sess.pose.people[hit.pi]) };
      renderSide(); redraw();
    });
    cv.addEventListener('pointermove', e => {
      const [cx, cy] = canvasCoords(e);
      if (drag && sess.pose && sess.pose.people[drag.pi]) {
        const nx = U.clamp(cx / cv.width, 0, 1), ny = U.clamp(cy / cv.height, 0, 1);
        const p = sess.pose.people[drag.pi];
        if (drag.kind === 'joint' && drag.ji >= 0) {
          sess.pose.people[drag.pi] = clone(drag.snap);
          moveJoint(sess.pose.people[drag.pi], drag.ji, nx, ny);
        } else {
          sess.pose.people[drag.pi] = clone(drag.snap);
          translatePerson(sess.pose.people[drag.pi], nx - drag.x0, ny - drag.y0);
        }
        redraw();
        return;
      }
      const next = sess.pose ? hitTest(sess, cv, cx, cy, sess.sel) : null;
      const changed = (next?.pi !== hover?.pi) || (next?.ji !== hover?.ji) || (next?.kind !== hover?.kind);
      hover = next;
      cv.style.cursor = !next ? 'default' : (mode === 'move' || next.kind === 'person' ? 'grab' : 'pointer');
      if (changed) redraw();
    });
    const endDrag = () => { drag = null; };
    cv.addEventListener('pointerup', endDrag);
    cv.addEventListener('pointercancel', endDrag);
    cv.addEventListener('wheel', e => {
      if (!sess.pose || !sess.pose.people[sess.sel]) return;
      e.preventDefault();
      pushUndo();
      scalePerson(sess.pose.people[sess.sel], e.deltaY < 0 ? 1.06 : 0.94);
      redraw();
    }, { passive: false });

    // Glisser-déposer une image directement sur l'éditeur de squelette
    stage.addEventListener('dragover', e => { e.preventDefault(); stage.classList.add('drop'); });
    stage.addEventListener('dragleave', () => stage.classList.remove('drop'));
    stage.addEventListener('drop', async e => {
      e.preventDefault(); stage.classList.remove('drop');
      const f = e.dataTransfer.files && e.dataTransfer.files[0]; if (!f) return;
      try {
        const canvas = await KS.io.canvasFromEntry({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
        await extractFromCanvas(canvas, f.name, k);
        renderBar(); renderSide(); redraw();
      } catch (err) { KS.toast('Image illisible : ' + err.message, 'err', 4000); }
    });

    async function pickFile() {
      if (!N || !N.openDialog) return;
      const files = await N.openDialog({ title: 'Image de pose', multi: false, filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] });
      if (!files || !files[0]) return;
      try {
        const canvas = await KS.io.canvasFromEntry(files[0]);
        await extractFromCanvas(canvas, files[0].name, k);
        renderBar(); renderSide(); redraw();
      } catch (err) { KS.toast('Image illisible : ' + err.message, 'err', 4000); }
    }

    async function refreshInfo() {
      if (!N || !N.forgeKctrlInfo) return;
      const r = await N.forgeKctrlInfo(C.url());
      if (r && r.ok && r.info) {
        kinfo = r.info;
        cat = C.getCat();
        if (cat) cat.kctrlInfo = r.info;
        renderSide();
      }
    }

    async function startDownload(id) {
      if (!N || !N.forgeKctrlDownload) return;
      const r = await N.forgeKctrlDownload(C.url(), id);
      if (!r || !r.ok) return KS.toast('Téléchargement impossible : ' + ((r && r.error) || ''), 'err', 5000);
      if (kinfo) kinfo.download = r.download;
      renderSide();
      clearInterval(dlPoll);
      dlPoll = setInterval(async () => {
        const s = await N.forgeKctrlDownload(C.url(), null);
        if (!s || !s.ok || !s.download) return;
        if (kinfo) kinfo.download = s.download;
        if (s.download.status === 'done') {
          clearInterval(dlPoll); dlPoll = null;
          KS.toast('Modèle ANIMA Pose téléchargé et prêt !', 'ok', 3200);
          await refreshInfo();
        } else if (s.download.status === 'error') {
          clearInterval(dlPoll); dlPoll = null;
          KS.toast('Échec du téléchargement : ' + s.download.error, 'err', 6000);
          renderSide();
        } else renderSide();
      }, 600);
    }

    function renderBar() {
      const has = !!(sess.pose && sess.pose.people && sess.pose.people.length);
      const p = has ? sess.pose.people[sess.sel] : null;
      bar.replaceChildren(
        tbtn('Importer une image…', pickFile, '.primary.sm'),
        C.getDoc() ? tbtn('Depuis Retouche', async () => { const d = C.getDoc(); if (d) { await extractFromCanvas(d.composite(), d.name, k); renderBar(); renderSide(); redraw(); } }, '.sm') : null,
        C.getSelected() ? tbtn('Dernière image', async () => { const it = C.getSelected(); if (it) { await extractFromCanvas(it.canvas, it.name || 'Image Studio', k); renderBar(); renderSide(); redraw(); } }, '.sm') : null,
        h('div.spacer'),
        has ? tbtn(mode === 'joint' ? 'Articulations' : 'Déplacer tout', () => { mode = mode === 'joint' ? 'move' : 'joint'; renderBar(); }, '.sm' + (mode === 'move' ? '.on' : ''), 'Basculer entre déplacer une articulation ou tout le personnage (ou maintenir Alt)') : null,
        has ? tbtn('Miroir ↔', () => { pushUndo(); mirrorPerson(p); redraw(); }, '.sm', 'Retourner le squelette horizontalement (échange gauche/droite)') : null,
        has ? tbtn('Centrer', () => { pushUndo(); centerFitPerson(p); redraw(); }, '.sm', 'Centrer et ajuster le squelette au cadre cible') : null,
        has && sess.undo.length ? tbtn('Annuler', undo, '.sm', 'Ctrl+Z') : null,
        has && sess.orig ? tbtn('Réinitialiser', () => { pushUndo(); sess.pose = clone(sess.orig); sess.sel = 0; redraw(); renderBar(); }, '.sm') : null,
        has ? tbtn('Effacer', () => { sess.pose = null; sess.orig = null; sess.refCanvas = null; sess.tags = []; opts.enabled = false; C.save(); C.onChanged(); renderBar(); renderSide(); redraw(); }, '.sm') : null,
      );
    }

    function renderSide() {
      const models = (kinfo && kinfo.models) || [];
      const poseModels = models.filter(m => m.kind === 'pose' || m.kind === '3dpose');
      const recPose = ((kinfo && kinfo.recommended) || []).filter(r => r.kind === 'pose');
      const dl = kinfo && kinfo.download;

      const modelOpts = [['auto', poseModels.length ? `Automatique (${poseModels[0].name})` : 'Automatique (sans modèle installé)']];
      for (const m of models) modelOpts.push([m.filename, `${m.name} (${m.size_mb} Mo)`]);

      const dlBox = h('div.kp-dl');
      if (dl && dl.status === 'downloading') {
        const pct = Math.round((dl.progress || 0) * 100);
        dlBox.append(h('div.fx-info', { text: `Téléchargement de ${dl.filename}… ${pct} %` }),
          h('div.kp-pbar', h('div.kp-pfill', { style: { width: pct + '%' } })));
      } else if (recPose.some(r => !r.installed)) {
        if (!poseModels.length) {
          dlBox.append(h('div.kp-warn', { text: 'Aucun modèle ControlNet ANIMA installé : sans modèle, seul un guidage léger de composition + balises sera appliqué. Téléchargez un modèle ci-dessous pour un vrai suivi de pose :' }));
        }
        for (const r of recPose.filter(x => !x.installed)) {
          dlBox.append(h('div.kp-rec',
            h('div.kp-rec-t', h('b', { text: r.name }), h('small', { text: `${r.size_mb} Mo · ${r.description}` })),
            tbtn('Télécharger', () => startDownload(r.id), '.primary.sm')));
        }
      }

      const people = sess.pose && sess.pose.people ? sess.pose.people : [];
      const personPicker = people.length > 1 ? h('div.kp-people',
        h('span.fx-lbl', { text: 'Personnage à éditer' }),
        h('div.kp-prow', ...people.map((_, i) => tbtn('#' + (i + 1), () => { sess.sel = i; renderSide(); redraw(); }, '.sm' + (sess.sel === i ? '.on' : ''))),
          tbtn('Retirer #' + (sess.sel + 1), () => { pushUndo(); people.splice(sess.sel, 1); sess.sel = Math.max(0, sess.sel - 1); if (!people.length) opts.enabled = false; C.save(); C.onChanged(); renderBar(); renderSide(); redraw(); }, '.sm'))) : null;

      side.replaceChildren(
        check('Activer Kane Control (Pose) à la génération', opts, 'enabled', '', () => { C.save(); C.onChanged(); }),
        personPicker,
        select('Modèle ANIMA', modelOpts, opts, 'model', 'Poids dans models/ControlNet', () => C.save()),
        dlBox.childElementCount ? dlBox : null,
        slider('Force du contrôle', opts, 'strength', 0, 1.5, 0.05, '0,9–1,15 : pose fidèle tout en gardant le style ANIMA', () => C.save()),
        slider('Priorité à la pose (boost CFG)', opts, 'cfg_boost', 0, 1.2, 0.05, 'Amplifie uniquement le squelette en début de génération sans altérer le décor ni les LoRA', () => C.save()),
        slider('Début du guidage', opts, 'start', 0, 0.9, 0.05, 'Part du débruitage où la pose commence', () => C.save()),
        slider('Fin du guidage', opts, 'end', 0.1, 1.0, 0.05, '0,8–0,95 : recommandé sur ANIMA / Beta57', () => C.save()),
        h('div.kp-parts',
          h('span.fx-lbl', { text: 'Parties envoyées au modèle' }),
          h('div.kp-checks',
            check('Corps', opts, 'body', '', () => { C.save(); redraw(); }),
            check('Mains', opts, 'hands', '', () => { C.save(); redraw(); }),
            check('Visage', opts, 'face', '', () => { C.save(); redraw(); }),
            check('Pieds', opts, 'feet', '', () => { C.save(); redraw(); }))),
        check('Ajouter les balises de pose à l’invite', opts, 'auto_tags', 'Cadrage, orientation et posture déduits du squelette', () => C.save()),
        check('Adapter les positions contradictoires de l’invite', opts, 'align_prompt', 'Corrige gauche/droite ou debout/assis dans le texte s’ils contredisent la pose', () => C.save()),
        check('Traits épais (poses difficiles)', opts, 'thick', 'Épaissit le squelette pour forcer les bras ou postures complexes', () => C.save()),
        sess.refCanvas ? slider('Opacité de l’image de référence', opts, 'refOpacity', 0, 1, 0.05, '', () => { C.save(); redraw(); }) : null,
        h('div.fx-info', { text: 'Glisser une articulation pour la corriger · Glisser le torse (ou Alt) pour déplacer · Molette pour agrandir/réduire.' }),
      );
    }

    renderBar(); renderSide(); redraw();
    const body = h('div.kp-wrap', bar, h('div.kp-main', h('div.kp-left', stage, status), side));
    const onKey = e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.matches('input, textarea')) {
        e.preventDefault(); undo(); renderBar();
      }
    };
    document.addEventListener('keydown', onKey);
    dlg = KS.modal({
      title: 'Kane Control — Pose (squelette ANIMA)',
      width: 920,
      body,
      buttons: [{ label: 'Fermer', primary: true, value: 'ok' }],
      onClose: () => {
        document.removeEventListener('keydown', onKey);
        if (dlPoll) { clearInterval(dlPoll); dlPoll = null; }
        C.onChanged();
      },
    });
  }

  function isActive(k = 't2i') {
    if (!C) return false;
    const opts = ensureOpts(k), sess = SESS[k];
    return !!(opts.enabled && sess.pose && sess.pose.people && sess.pose.people.length);
  }

  function pillLabel(k = 't2i') {
    const sess = SESS[k], n = sess.pose && sess.pose.people ? sess.pose.people.length : 0;
    return isActive(k) ? (n > 1 ? `Pose · ${n}` : 'Pose · actif') : (n ? 'Pose (en pause)' : 'Pose');
  }

  function payload(k, st) {
    if (!isActive(k)) return null;
    const opts = ensureOpts(k), sess = SESS[k];
    return {
      'Kane Control': {
        args: [{
          enabled: true,
          mode: 'pose',
          model: opts.model || 'auto',
          strength: +opts.strength || 1.0,
          start: +opts.start || 0.0,
          end: +opts.end || 0.85,
          cfg_boost: opts.cfg_boost != null ? +opts.cfg_boost : 0.65,
          body: opts.body !== false,
          hands: opts.hands !== false,
          face: opts.face !== false,
          feet: opts.feet !== false,
          auto_tags: opts.auto_tags !== false,
          align_prompt: opts.align_prompt !== false,
          thick: !!opts.thick,
          tame_kanedraw: opts.tame_kanedraw !== false,
          pose: clone(sess.pose),
        }],
      },
    };
  }

  KS.studioPose = {
    defaults: DEFAULTS,
    init(ctx) { C = ctx; },
    isActive,
    pillLabel,
    open: openEditor,
    openEditor,
    setPoseFromExternal(pose, refCanvas = null, refName = '', k = 't2i') {
      if (!pose || !pose.people || !pose.people.length) return;
      const sess = SESS[k], opts = ensureOpts(k);
      sess.pose = clone(pose);
      sess.orig = clone(pose);
      sess.refCanvas = refCanvas ? U.copyCanvas(refCanvas) : null;
      sess.refName = refName || '';
      sess.undo = [];
      sess.sel = 0;
      opts.enabled = true;
      C && C.save && C.save();
      C && C.onChanged && C.onChanged();
    },
    async importCanvas(canvas, name, k = 't2i') {
      await extractFromCanvas(canvas, name, k);
      openEditor(k);
    },
    payload,
    state: k => SESS[k || 't2i'],
    // Utilitaires exposés pour tests unitaires et réutilisation par Angle v2
    fitPoseToAspect,
    mirrorPerson,
    moveJoint,
    centerFitPerson,
  };
})();
