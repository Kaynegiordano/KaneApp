// Angle v2 — Moteur 3D temps réel (squelette 133 pts, sphère caméra, projection perspective et tags caméra ANIMA).
'use strict';
(() => {
  const U = KS.util, h = KS.h;
  const THR = 0.25;

  const BODY_Z = {
    0: 0.16, 1: 0.12, 2: 0.12, 3: 0.01, 4: 0.01,
    5: 0.0, 6: 0.0, 7: -0.02, 8: -0.02, 9: 0.05, 10: 0.05,
    11: 0.0, 12: 0.0, 13: 0.03, 14: 0.03, 15: -0.02, 16: -0.02,
    17: 0.08, 18: 0.07, 19: -0.05, 20: 0.08, 21: 0.07, 22: -0.05,
  };
  const LIMBS = [
    [17, 6], [17, 5], [6, 8], [8, 10], [5, 7], [7, 9],
    [17, 12], [12, 14], [14, 16], [17, 11], [11, 13], [13, 15],
    [17, 0], [0, 2], [2, 4], [0, 1], [1, 3],
  ];
  const COLORS = [
    '#ff3b30', '#ff6b22', '#ffaa00', '#ffee00', '#aaff00', '#4cd964',
    '#00e676', '#00f5a0', '#00e5ff', '#00b8ff', '#2979ff', '#3d5afe',
    '#651fff', '#aa00ff', '#e040fb', '#ff4081', '#ff2d55', '#ff5252',
  ];
  const HAND_EDGES = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [0, 9], [9, 10], [10, 11], [11, 12],
    [0, 13], [13, 14], [14, 15], [15, 16],
    [0, 17], [17, 18], [18, 19], [19, 20],
  ];

  const YAW_CONFLICT = /\b(front\s+view|straight-on|facing\s+viewer|three[- ]quarter\s+view|3\/4\s+view|from\s+side|side\s+view|profile|facing\s+(?:left|right|away)|from\s+behind|back\s+view|back|looking\s+back|looking\s+at\s+viewer|looking\s+to\s+the\s+side)\b/i;
  const PITCH_CONFLICT = /\b(from\s+above|high[- ]angle|high\s+angle|bird'?s[- ]eye\s+view|from\s+below|low[- ]angle|low\s+angle|worm'?s[- ]eye\s+view|eye[- ]level|looking\s+down|looking\s+up)\b/i;
  const ROLL_CONFLICT = /\b(dutch\s+angle|tilted\s+frame|diagonal\s+composition)\b/i;
  const ZOOM_CONFLICT = /\b(close[- ]up|face\s+focus|portrait|upper\s+body|cowboy\s+shot|full\s+body|wide\s+shot|very\s+wide\s+shot|long\s+shot)\b/i;

  function normYaw(yaw) {
    let a = ((+yaw || 0) + 180) % 360;
    if (a < 0) a += 360;
    return a - 180;
  }

  function anatomyZ(idx, scale) {
    if (idx in BODY_Z) return BODY_Z[idx] * scale;
    if (idx >= 23 && idx <= 90) {
      const local = idx - 23;
      if (local < 17) return (0.04 + 0.08 * (1 - Math.abs(local - 8) / 8)) * scale;
      if (local >= 27 && local <= 35) return 0.16 * scale;
      if (local >= 48 && local <= 67) return 0.13 * scale;
      return 0.12 * scale;
    }
    return 0.06 * scale;
  }

  function sampleDepth(depth, u, v) {
    if (!depth || !depth.d || !depth.w || !depth.h) return null;
    const { d, w, h: dh } = depth;
    const x = U.clamp(Math.round(u * (w - 1)), 0, w - 1);
    const y = U.clamp(Math.round(v * (dh - 1)), 0, dh - 1);
    const vals = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = U.clamp(x + dx, 0, w - 1), ny = U.clamp(y + dy, 0, dh - 1);
      vals.push(d[ny * w + nx]);
    }
    vals.sort((a, b) => a - b);
    return vals[vals.length >> 1];
  }

  // Reprojette un squelette 133 pts en 3D depuis la caméra (yaw, pitch, roll, zoom)
  function projectPose3D(poseData, { yaw = 0, pitch = 0, roll = 0, zoom = 1, width = 0, height = 0, depth = null, relief = 0.5 } = {}) {
    if (!poseData || !poseData.people || !poseData.people.length) return null;
    const outW = Math.round(width || poseData.width || 1024);
    const outH = Math.round(height || poseData.height || 1024);
    const aspect = outW / Math.max(1, outH);
    const camDist = 2.6;
    const RAD = Math.PI / 180;
    const ry = -yaw * RAD, rx = pitch * RAD, rz = roll * RAD;
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    const zZoom = U.clamp(+zoom || 1, 0.35, 2.6);
    const ny = normYaw(yaw), absYaw = Math.abs(ny);
    const backView = absYaw > 112;

    const people = [];
    for (const person of poseData.people) {
      const kpts = person.keypoints || [], scores = person.scores || [];
      const n = Math.min(kpts.length, scores.length);
      if (n < 17) continue;

      const torso = [5, 6, 11, 12].filter(i => i < n && scores[i] > THR).map(i => kpts[i]);
      const vis = [];
      for (let i = 0; i < Math.min(17, n); i++) if (scores[i] > THR) vis.push(kpts[i]);
      const anchor = torso.length >= 2 ? torso : vis;
      if (!anchor.length) continue;
      let cx0 = 0, cy0 = 0;
      for (const p of anchor) { cx0 += p[0]; cy0 += p[1]; }
      cx0 /= anchor.length; cy0 /= anchor.length;

      let mnX = 1, mxX = 0, mnY = 1, mxY = 0;
      for (const p of vis) { if (p[0] < mnX) mnX = p[0]; if (p[0] > mxX) mxX = p[0]; if (p[1] < mnY) mnY = p[1]; if (p[1] > mxY) mxY = p[1]; }
      const span = Math.max(0.18, mxY - mnY, (mxX - mnX) * aspect);
      let anatScale = U.clamp(span * 0.45, 0.15, 0.85);
      if (scores[5] > THR && scores[6] > THR) {
        const sw = Math.hypot((kpts[5][0] - kpts[6][0]) * aspect, kpts[5][1] - kpts[6][1]);
        anatScale = U.clamp(sw * 1.45, 0.15, 0.85);
      }

      const pivotD = sampleDepth(depth, cx0, cy0) ?? 0.5;
      const wristZ = {};
      for (const wi of [9, 10]) {
        if (wi < n && scores[wi] > THR) {
          let dz = anatomyZ(wi, anatScale);
          const dv = sampleDepth(depth, kpts[wi][0], kpts[wi][1]);
          if (dv !== null) dz += (dv - pivotD) * relief * 0.65;
          wristZ[wi] = dz;
        }
      }

      const newKpts = new Array(n), newScores = new Array(n), zDepths = new Array(n);
      for (let i = 0; i < n; i++) {
        const u = +kpts[i][0], v = +kpts[i][1];
        let sc = +scores[i];
        if (sc <= 0.05) { newKpts[i] = [u, v]; newScores[i] = 0; zDepths[i] = 0; continue; }
        const px = (u - cx0) * 2 * aspect;
        const py = (cy0 - v) * 2;
        let pz;
        if (i >= 91 && i <= 111 && 9 in wristZ) pz = wristZ[9];
        else if (i >= 112 && i <= 132 && 10 in wristZ) pz = wristZ[10];
        else {
          pz = anatomyZ(i, anatScale);
          if (i < 23 && depth) {
            const dv = sampleDepth(depth, u, v);
            if (dv !== null) pz += (dv - pivotD) * relief * 0.65;
          }
        }
        const x1 = px * cy + pz * sy;
        const z1 = -px * sy + pz * cy;
        const y2 = py * cx - z1 * sx;
        const z2 = py * sx + z1 * cx;
        const x3 = x1 * cz - y2 * sz;
        const y3 = x1 * sz + y2 * cz;

        const dCam = Math.max(0.35, (camDist / zZoom) - z2);
        const proj = camDist / dCam;
        const nu = cx0 + (x3 * proj) / (2 * aspect);
        const nv = cy0 - (y3 * proj) / 2;

        if (backView && (i === 0 || i === 1 || i === 2 || (i >= 23 && i <= 90))) sc = 0;
        else if (absYaw > 72 && (i === 1 || i === 2 || i === 3 || i === 4)) {
          if ((ny > 0 && (i === 1 || i === 3)) || (ny < 0 && (i === 2 || i === 4))) sc = 0;
        }
        newKpts[i] = [Math.round(nu * 1e5) / 1e5, Math.round(nv * 1e5) / 1e5];
        newScores[i] = Math.round(sc * 1e4) / 1e4;
        zDepths[i] = z2;
      }

      let bx0 = 1, by0 = 1, bx1 = 0, by1 = 0, vn = 0;
      for (let i = 0; i < Math.min(17, n); i++) {
        if (newScores[i] <= 0.2) continue;
        const [x, y] = newKpts[i];
        if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
        if (y < by0) by0 = y; if (y > by1) by1 = y;
        vn++;
      }
      people.push({
        keypoints: newKpts,
        scores: newScores,
        bbox: vn ? [bx0, by0, bx1, by1] : (person.bbox || [0, 0, 1, 1]),
        _z: zDepths,
      });
    }
    return { width: outW, height: outH, people };
  }

  function stripInternal(pose) {
    if (!pose) return null;
    return {
      width: pose.width,
      height: pose.height,
      people: (pose.people || []).map(p => ({ keypoints: p.keypoints, scores: p.scores, bbox: p.bbox })),
    };
  }

  function cameraPromptTags({ yaw = 0, pitch = 0, roll = 0, zoom = 1 } = {}) {
    const tags = [];
    const ny = normYaw(yaw), ay = Math.abs(ny);
    if (ay >= 122) tags.push('from behind', 'back');
    else if (ay >= 64) tags.push('from side', 'profile');
    else if (ay >= 18) tags.push('three-quarter view');

    if (pitch >= 38) tags.push('from above', 'high angle', "bird's-eye view");
    else if (pitch >= 16) tags.push('from above', 'high angle');
    else if (pitch <= -38) tags.push('from below', 'low angle', "worm's-eye view");
    else if (pitch <= -16) tags.push('from below', 'low angle');

    if (Math.abs(roll) >= 10) tags.push('dutch angle');

    if (zoom >= 1.55) tags.push('close-up', 'portrait');
    else if (zoom >= 1.22) tags.push('upper body');
    else if (zoom <= 0.62) tags.push('wide shot', 'full body');
    else if (zoom <= 0.80) tags.push('full body');
    return tags;
  }

  function rewritePromptForAngle(prompt, cam) {
    const { yaw = 0, pitch = 0, roll = 0, zoom = 1 } = cam || {};
    const ay = Math.abs(normYaw(yaw));
    const parts = String(prompt || '').split(',').map(s => s.trim()).filter(Boolean);
    const kept = parts.filter(part => {
      if (ay >= 18 && YAW_CONFLICT.test(part)) return false;
      if (Math.abs(pitch) >= 16 && PITCH_CONFLICT.test(part)) return false;
      if (Math.abs(roll) >= 10 && ROLL_CONFLICT.test(part)) return false;
      if ((zoom >= 1.22 || zoom <= 0.80) && ZOOM_CONFLICT.test(part)) return false;
      return true;
    });
    const tags = cameraPromptTags(cam);
    const low = kept.join(', ').toLowerCase();
    for (const t of tags) if (!low.includes(t.toLowerCase())) kept.push(t);
    return { prompt: kept.join(', '), tags };
  }

  function describeCamera({ yaw = 0, pitch = 0, roll = 0, zoom = 1 } = {}) {
    const ny = normYaw(yaw), ay = Math.abs(ny);
    let hLab = 'Face';
    if (ay >= 145) hLab = 'Dos';
    else if (ay >= 115) hLab = ny > 0 ? '¾ dos droit' : '¾ dos gauche';
    else if (ay >= 70) hLab = ny > 0 ? 'Profil droit' : 'Profil gauche';
    else if (ay >= 18) hLab = ny > 0 ? '¾ droit' : '¾ gauche';
    const bits = [`${hLab} (${Math.round(ny)}°)`];
    if (pitch >= 38) bits.push(`Vue d’oiseau +${Math.round(pitch)}°`);
    else if (pitch >= 14) bits.push(`Plongée +${Math.round(pitch)}°`);
    else if (pitch <= -38) bits.push(`Contre-plongée extrême ${Math.round(pitch)}°`);
    else if (pitch <= -14) bits.push(`Contre-plongée ${Math.round(pitch)}°`);
    if (Math.abs(roll) >= 6) bits.push(`Dutch ${roll > 0 ? '+' : ''}${Math.round(roll)}°`);
    if (zoom >= 1.55) bits.push('Gros plan');
    else if (zoom >= 1.22) bits.push('Buste');
    else if (zoom <= 0.65) bits.push('Plan large');
    else if (zoom <= 0.82) bits.push('Pied');
    return bits.join(' · ');
  }

  // Projection d'un point de la grille de sol 3D dans le repère de la caméra
  function proj3D(px, py, pz, cam, w, h) {
    const RAD = Math.PI / 180;
    const ry = -cam.yaw * RAD, rx = cam.pitch * RAD, rz = (cam.roll || 0) * RAD;
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    const x1 = px * cy + pz * sy, z1 = -px * sy + pz * cy;
    const y2 = py * cx - z1 * sx, z2 = py * sx + z1 * cx;
    const x3 = x1 * cz - y2 * sz, y3 = x1 * sz + y2 * cz;
    const dist = (2.6 / U.clamp(cam.zoom || 1, 0.35, 2.6)) - z2;
    if (dist <= 0.25) return null;
    const aspect = w / Math.max(1, h);
    const sc = 2.6 / dist;
    return [w * (0.5 + (x3 * sc) / (2 * aspect)), h * (0.5 - (y3 * sc) / 2), z2];
  }

  // Rendu temps réel 60 FPS de la scène Caméra IA (sol 3D, squelette reprojeté, direction regard, vignette réf)
  function drawCameraStage(ctx, w, h, { src, projected, cam, showGhost = true }) {
    ctx.save();
    ctx.clearRect(0, 0, w, h);

    // Fond studio dégradé sombre lisible
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, Math.min(w, h) * 0.08, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
    bg.addColorStop(0, '#1e2430');
    bg.addColorStop(1, '#0e1118');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Filigrane discret de l'image source uniquement quand l'angle est proche de 0°
    const angleDelta = Math.abs(normYaw(cam.yaw)) + Math.abs(cam.pitch) + Math.abs(cam.roll || 0);
    if (src && showGhost && angleDelta < 26) {
      const alpha = (1 - angleDelta / 26) * 0.28;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.drawImage(src, 0, 0, w, h);
      ctx.restore();
    }

    // Grille de sol 3D en perspective (y = -0.82) pour sentir immédiatement l'orientation et la plongée
    const floorY = -0.82;
    const gridN = 6, step = 0.28;
    ctx.lineWidth = 1;
    for (let i = -gridN; i <= gridN; i++) {
      const a = proj3D(i * step, floorY, -gridN * step, cam, w, h);
      const b = proj3D(i * step, floorY, gridN * step, cam, w, h);
      if (a && b) {
        ctx.strokeStyle = i === 0 ? 'rgba(90, 175, 255, 0.35)' : 'rgba(255, 255, 255, 0.08)';
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      }
      const c = proj3D(-gridN * step, floorY, i * step, cam, w, h);
      const d = proj3D(gridN * step, floorY, i * step, cam, w, h);
      if (c && d) {
        ctx.strokeStyle = i === 0 ? 'rgba(255, 110, 110, 0.35)' : 'rgba(255, 255, 255, 0.08)';
        ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); ctx.stroke();
      }
    }
    // Flèche « AVANT » sur le sol (vers +Z)
    const f0 = proj3D(0, floorY, 0, cam, w, h);
    const f1 = proj3D(0, floorY, 0.72, cam, w, h);
    if (f0 && f1) {
      ctx.strokeStyle = 'rgba(72, 224, 152, 0.72)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(f0[0], f0[1]); ctx.lineTo(f1[0], f1[1]); ctx.stroke();
      ctx.fillStyle = '#48e098';
      ctx.beginPath(); ctx.arc(f1[0], f1[1], 3.5, 0, Math.PI * 2); ctx.fill();
    }

    // Squelette 3D reprojeté
    const people = projected && projected.people ? projected.people : [];
    const lw = Math.max(2.2, Math.min(w, h) * 0.0068);
    const rDot = Math.max(3, Math.min(w, h) * 0.0082);
    for (const p of people) {
      const kp = p.keypoints, sc = p.scores;
      const neckOk = (sc[5] || 0) >= THR && (sc[6] || 0) >= THR;
      const pt = i => i === 17
        ? (neckOk ? [(kp[5][0] + kp[6][0]) * 0.5 * w, (kp[5][1] + kp[6][1]) * 0.5 * h] : null)
        : ((sc[i] || 0) >= THR ? [kp[i][0] * w, kp[i][1] * h] : null);

      ctx.lineCap = 'round';
      for (let li = 0; li < LIMBS.length; li++) {
        const a = pt(LIMBS[li][0]), b = pt(LIMBS[li][1]);
        if (!a || !b) continue;
        ctx.strokeStyle = COLORS[li % COLORS.length];
        ctx.lineWidth = lw;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      }
      // Pieds (17..22)
      for (const [a, b, col] of [[15, 17, '#00c8ff'], [15, 18, '#00c8ff'], [15, 19, '#00a0e0'], [16, 20, '#00ff88'], [16, 21, '#00ff88'], [16, 22, '#00cc66']]) {
        const pa = pt(a), pb = pt(b);
        if (!pa || !pb) continue;
        ctx.strokeStyle = col; ctx.lineWidth = lw * 0.72;
        ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke();
      }
      // Mains (91..111, 112..132)
      if (kp.length >= 133) {
        for (const base of [91, 112]) {
          ctx.lineWidth = Math.max(1.2, lw * 0.45);
          for (let ei = 0; ei < HAND_EDGES.length; ei++) {
            const pa = pt(base + HAND_EDGES[ei][0]), pb = pt(base + HAND_EDGES[ei][1]);
            if (!pa || !pb) continue;
            ctx.strokeStyle = `hsl(${Math.round(ei * 16)}, 95%, 62%)`;
            ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke();
          }
        }
      }
      // Visage (23..90) — masqué automatiquement en vue de dos
      if (kp.length >= 91) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        for (let i = 23; i < 91; i++) {
          if ((sc[i] || 0) < THR) continue;
          ctx.beginPath(); ctx.arc(kp[i][0] * w, kp[i][1] * h, Math.max(1.2, rDot * 0.25), 0, Math.PI * 2); ctx.fill();
        }
      }
      // Articulations principales
      for (let i = 0; i < Math.min(17, kp.length); i++) {
        if ((sc[i] || 0) < THR) continue;
        ctx.fillStyle = COLORS[i % COLORS.length];
        ctx.beginPath(); ctx.arc(kp[i][0] * w, kp[i][1] * h, rDot, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1.2; ctx.stroke();
      }
      // Indicateur de tête en vue de dos (quand le visage est caché)
      if (Math.abs(normYaw(cam.yaw)) > 112 && neckOk) {
        const nx = (kp[5][0] + kp[6][0]) * 0.5 * w;
        const ny = (kp[5][1] + kp[6][1]) * 0.5 * h;
        const sh = Math.hypot((kp[5][0] - kp[6][0]) * w, (kp[5][1] - kp[6][1]) * h);
        const hr = Math.max(12, sh * 0.34);
        ctx.strokeStyle = 'rgba(255, 210, 90, 0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.arc(nx, ny - hr * 1.15, hr, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Si aucun squelette détecté (paysage / objet / créature), affiche un cube caméra de référence au centre
    if (!people.length) {
      const s = 0.36;
      const pts = [
        [-s, -s, -s], [s, -s, -s], [s, s, -s], [-s, s, -s],
        [-s, -s, s], [s, -s, s], [s, s, s], [-s, s, s],
      ].map(([x, y, z]) => proj3D(x, y, z, cam, w, h));
      const edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
      ctx.strokeStyle = 'rgba(120, 200, 255, 0.72)'; ctx.lineWidth = 1.8;
      for (const [i, j] of edges) {
        if (!pts[i] || !pts[j]) continue;
        ctx.beginPath(); ctx.moveTo(pts[i][0], pts[i][1]); ctx.lineTo(pts[j][0], pts[j][1]); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Aucun personnage détecté — guidage par Ref-Adapter + angle caméra', w * 0.5, h - 18);
    }

    // Vignette de l'image de référence verrouillée (coin bas-gauche)
    if (src) {
      const tw = Math.min(110, Math.round(w * 0.22));
      const th = Math.round(tw * (src.height / Math.max(1, src.width)));
      const x0 = 12, y0 = h - th - 12;
      ctx.save();
      ctx.fillStyle = 'rgba(10, 12, 18, 0.82)';
      ctx.fillRect(x0 - 3, y0 - 3, tw + 6, th + 6);
      ctx.drawImage(src, x0, y0, tw, th);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1;
      ctx.strokeRect(x0 - 0.5, y0 - 0.5, tw + 1, th + 1);
      ctx.fillStyle = 'rgba(0,0,0,0.68)';
      ctx.fillRect(x0, y0, tw, 16);
      ctx.fillStyle = '#fff'; ctx.font = '600 10px system-ui, sans-serif';
      ctx.fillText('Référence', x0 + 5, y0 + 11.5);
      ctx.restore();
    }

    ctx.restore();
  }

  // Mini-sphère caméra 360° interactive (cliquer-glisser pour tourner autour du sujet)
  function createSpherePad({ getCam, onChange, onEnd }) {
    const size = 128;
    const cv = h('canvas.ag-sphere', { width: size * 2, height: size * 2, title: 'Glisser pour orienter la caméra autour du sujet (double-clic : Face)' });
    cv.style.width = size + 'px'; cv.style.height = size + 'px';
    const ctx = cv.getContext('2d');

    function draw() {
      const cam = getCam();
      const s = size * 2, cx = s / 2, cy = s / 2, R = s * 0.40;
      ctx.clearRect(0, 0, s, s);
      // Cercle principal (équateur vu du dessus + élévation)
      ctx.fillStyle = 'rgba(20, 24, 34, 0.92)';
      ctx.beginPath(); ctx.arc(cx, cy, R + 8, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.09)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(cx, cy, R * 0.55, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();

      // Repères N/S/E/O (Face en bas = 0°, Dos en haut = 180°, Droite = +90°, Gauche = -90°)
      ctx.fillStyle = 'rgba(255,255,255,0.52)'; ctx.font = '600 16px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('Face', cx, cy + R + 16);
      ctx.fillText('Dos', cx, cy - R - 16);
      ctx.fillText('G', cx - R - 14, cy);
      ctx.fillText('D', cx + R + 14, cy);

      // Sujet au centre (pointe vers Face = bas)
      ctx.fillStyle = '#48e098';
      ctx.beginPath(); ctx.arc(cx, cy, 8, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(cx, cy + 16); ctx.lineTo(cx - 6, cy + 7); ctx.lineTo(cx + 6, cy + 7); ctx.closePath(); ctx.fill();

      // Position de la caméra sur l'orbite
      const RAD = Math.PI / 180;
      const a = (cam.yaw || 0) * RAD;
      const pNorm = U.clamp((cam.pitch || 0) / 65, -1, 1);
      const rCam = R * (1 - Math.abs(pNorm) * 0.42);
      const camX = cx + Math.sin(a) * rCam;
      const camY = cy + Math.cos(a) * rCam;

      ctx.strokeStyle = '#5ab4ff'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(camX, camY); ctx.stroke();
      ctx.fillStyle = pNorm > 0.15 ? '#ffb74d' : (pNorm < -0.15 ? '#ab47bc' : '#5ab4ff');
      ctx.beginPath(); ctx.arc(camX, camY, 10, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke();
    }

    let drag = null;
    cv.addEventListener('pointerdown', e => {
      e.preventDefault(); cv.setPointerCapture(e.pointerId);
      const rect = cv.getBoundingClientRect();
      const apply = ev => {
        const dx = (ev.clientX - rect.left) - rect.width / 2;
        const dy = (ev.clientY - rect.top) - rect.height / 2;
        const yaw = Math.round(Math.atan2(dx, dy) * 180 / Math.PI);
        const dist = Math.hypot(dx, dy) / (rect.width * 0.40);
        const cur = getCam();
        // Si Shift est maintenu : ajuste aussi le pitch selon le rayon ; sinon tourne librement sur 360°
        const pitch = ev.shiftKey ? Math.round(U.clamp((1 - dist) * 65, -60, 60)) : cur.pitch;
        onChange({ yaw, pitch });
        draw();
      };
      drag = true; apply(e);
      const move = ev => { if (drag) apply(ev); };
      const up = () => { drag = false; cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); onEnd && onEnd(); };
      cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up);
    });
    cv.addEventListener('dblclick', () => { onChange({ yaw: 0, pitch: 0, roll: 0, zoom: 1 }); draw(); onEnd && onEnd(); });
    draw();
    return { el: cv, draw };
  }

  KS.angleCamera = {
    normYaw,
    projectPose3D,
    stripInternal,
    cameraPromptTags,
    rewritePromptForAngle,
    describeCamera,
    drawCameraStage,
    createSpherePad,
  };
})();
