// Non-régression rendu vidéo : aucune image noire en fin de plan ni au raccord
// (ex. source 4,75 s à 24 i/s placée en 30 i/s → 4,7667 s, rendue à 60 i/s avec ou sans plan IA).
// Lancer : node kaneclip/tests/render-no-black.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { execFileSync } = require('node:child_process');

let uid = 0;
const KC = {
  h() { return {}; },
  prefs: {},
  cmd: {},
  util: {
    uid: () => 'id' + (++uid),
    deep: v => JSON.parse(JSON.stringify(v)),
    clamp: (v, a, b) => v < a ? a : v > b ? b : v,
    dbToGain: () => 1,
    fmtFps: f => String(f),
  },
  FX: {
    f4: v => {
      const n = Math.abs(v) < 1e-6 ? 0 : +Number(v).toFixed(4);
      return String(n);
    },
    tmOf: () => ({ x: 0, y: 0, zoom: 1, rot: 0 }),
    pcAnimated: () => false,
    pcAt: () => ({ cx: 0.5, cy: 0.5, zoom: 1, rot: 0 }),
    ffChain: () => ({ parts: [], images: [] }),
    ffAudioChain: () => '',
  },
  native: {},
  engine: {},
  on() {},
  emit() {},
};

const ctx = vm.createContext({ KC, console });
for (const file of ['project.js', 'render.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../app/js', file), 'utf8'), ctx);
}

const ffmpeg = (() => {
  try { return execFileSync('where', ['ffmpeg'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0].trim(); }
  catch { return null; }
})();

(async () => {
  // 1. Graphe généré pour une source 24 i/s (4,75 s) placée en projet 30 i/s (143/30 s) et rendue en 60 i/s avec flux IA
  KC.project = KC.P.create({ width: 320, height: 180, fps: 30 });
  const media = { id: 'm1', path: 'dummy.mp4', kind: 'video', hasVideo: true, hasAudio: false, duration: 4.75, fps: 24, width: 320, height: 180 };
  KC.project.media.push(media);
  KC.P.placeMedia(media, 0);
  const vt = KC.project.tracks.find(t => t.kind === 'video');
  const ev = KC.project.events.find(e => e.track === vt.id);
  assert.ok(Math.abs(ev.length - 143 / 30) < 1e-6, 'longueur arrondie au projet 30 i/s');

  const g = await KC.render.build({
    video: true, audio: false, width: 320, height: 180, fps: 60, from: 0, to: ev.length,
    aiSources: { [ev.id]: { path: 'ai.mkv', width: 320, height: 180 } },
  });
  assert.match(g.graph, /:eof_action=repeat:/, 'overlay maintient la dernière image jusqu\'à la coupe');
  assert.match(g.graph, /trim=end_frame=286,/, 'trim final calé exactement sur tick(D) = 286 images');
  console.log('OK graphe render.js : eof_action=repeat et trim=end_frame=286');

  if (!ffmpeg) { console.log('SAUTÉ ffmpeg : contrôle pixels ignoré'); return; }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kaneclip-no-black-'));
  try {
    const checkNoBlack = (label, graph, inputs, expectedFrames) => {
      const out = path.join(tmp, label + '.mp4');
      const fullArgs = ['-v', 'error', '-y', ...inputs.flat(), '-filter_complex', graph.graph, '-map', `[${graph.vout}]`, '-r', String(expectedFrames.fps), '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', out];
      execFileSync(ffmpeg, fullArgs, { windowsHide: true });
      const raw = execFileSync(ffmpeg, ['-v', 'error', '-i', out, '-vf', 'scale=16:9,format=rgb24', '-f', 'rawvideo', '-'], { windowsHide: true, maxBuffer: 1 << 28 });
      const fb = 16 * 9 * 3, n = raw.length / fb, blacks = [];
      for (let i = 0; i < n; i++) {
        let s = 0; for (let j = 0; j < fb; j++) s += raw[i * fb + j];
        if (s / fb < 5) blacks.push(i);
      }
      assert.equal(n, expectedFrames.count, `${label} : ${n} images au lieu de ${expectedFrames.count}`);
      assert.deepEqual(blacks, [], `${label} : images noires détectées aux indices ${JSON.stringify(blacks)}`);
    };

    // Cas (a) : exact scénario 3.mp4 (source 24 i/s 4,75 s → MKV IA 285 images à 60 i/s → rendu 286 images)
    const aiMkv = path.join(tmp, 'ai.mkv');
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=60:d=4.75', '-c:v', 'libx264rgb', '-preset', 'ultrafast', '-crf', '6', '-f', 'matroska', aiMkv], { windowsHide: true });
    const ga = await KC.render.build({
      video: true, audio: false, width: 320, height: 180, fps: 60, from: 0, to: ev.length,
      aiSources: { [ev.id]: { path: aiMkv, width: 320, height: 180 } },
    });
    checkNoBlack('caseA_ai_475_60fps', ga, ga.inputs, { count: 286, fps: 60 });
    console.log('OK cas (a) 286 images à 60 i/s depuis flux IA 285 images : 0 image noire');

    // Cas (b) : deux plans collés dont l'audio dépasse la vidéo de 40 ms (durée conteneur 1,04 s > vidéo 1,00 s)
    const clipA = path.join(tmp, 'a.mp4'), clipB = path.join(tmp, 'b.mp4');
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=24:d=1.0', '-f', 'lavfi', '-i', 'sine=f=440:d=1.04', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipA], { windowsHide: true });
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24:d=1.0', '-f', 'lavfi', '-i', 'sine=f=550:d=1.04', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipB], { windowsHide: true });
    KC.project = KC.P.create({ width: 320, height: 180, fps: 30 });
    const mA = { id: 'mA', path: clipA, kind: 'video', hasVideo: true, hasAudio: false, duration: 1.04, fps: 24, width: 320, height: 180 };
    const mB = { id: 'mB', path: clipB, kind: 'video', hasVideo: true, hasAudio: false, duration: 1.04, fps: 24, width: 320, height: 180 };
    KC.project.media.push(mA, mB);
    KC.P.placeMedia(mA, 0);
    KC.P.placeMedia(mB, KC.P.duration());
    const evA = KC.project.events[0], evB = KC.project.events[1];
    evA.loop = false; evB.loop = false;
    const gb = await KC.render.build({ video: true, audio: false, width: 320, height: 180, fps: 30, from: 0, to: KC.P.duration() });
    checkNoBlack('caseB_concat_audio_overhang', gb, gb.inputs, { count: 62, fps: 30 });
    console.log('OK cas (b) deux plans collés (audio +40 ms sans boucle) : 0 image noire au raccord ni à la fin');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();
