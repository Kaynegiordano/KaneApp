// Test Electron de Kane Control (Pose) : pastille, éditeur de squelette 133 pts, miroir, déplacement, téléchargement 1 clic, envoi alwayson_scripts.
// Lancer : node_modules/.bin/electron tools/test-studio-pose.cjs
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanevas-pose-'));
app.setPath('userData', path.join(tmp, 'profile'));

const preload = path.join(tmp, 'preload.cjs');
fs.writeFileSync(preload, `
const makePose = () => {
  const pts = Array.from({ length: 133 }, () => [0.5, 0.5]);
  const sc = Array(133).fill(0);
  const body = {
    0: [0.5, 0.18], 5: [0.58, 0.28], 6: [0.42, 0.28],
    7: [0.64, 0.36], 8: [0.36, 0.36], 9: [0.68, 0.44], 10: [0.32, 0.44],
    11: [0.55, 0.55], 12: [0.45, 0.55], 13: [0.56, 0.74], 14: [0.44, 0.74],
    15: [0.56, 0.90], 16: [0.44, 0.90],
  };
  for (const [k, v] of Object.entries(body)) { pts[+k] = v.slice(); sc[+k] = 0.9; }
  for (let i = 91; i < 112; i++) { pts[i] = [0.68, 0.46]; sc[i] = 0.8; }
  for (let i = 112; i < 133; i++) { pts[i] = [0.32, 0.46]; sc[i] = 0.8; }
  return { width: 512, height: 768, people: [{ id: 0, box: [0.3, 0.1, 0.7, 0.95], keypoints: pts, scores: sc }] };
};
const png1x1 = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,2,0,0,0,144,119,83,222,0,0,0,12,73,68,65,84,8,215,99,248,207,192,0,0,3,1,1,0,24,221,141,176,0,0,0,0,73,69,78,68,174,66,96,130]);
window.__dlInstalled = false;
window.__txtCalls = [];
window.__extractCalls = 0;
const kctrlInfo = () => ({
  version: '1.0',
  detectors: { pose: 'rtmw.onnx', person: 'yolox.onnx' },
  models: window.__dlInstalled ? [{ filename: 'anima_pose_preview2.safetensors', name: 'ANIMA Pose Control v1.0', format: 'control_lora', kind: 'pose', size_mb: 72 }] : [],
  recommended: [{ id: 'anima-pose-preview2', name: 'ANIMA Pose Control v1.0 (recommandé)', filename: 'anima_pose_preview2.safetensors', kind: 'pose', size_mb: 72, description: 'Test', installed: window.__dlInstalled }],
  download: { status: window.__dlInstalled ? 'done' : 'idle', progress: window.__dlInstalled ? 1 : 0 },
});
window.ksNative = {
  gpuMemory: async () => ({ ok: true, used: 1200, total: 16300, measuredAt: Date.now(), devices: [{ name: 'RTX', used: 1200, total: 16300 }] }),
  setTitle() {}, setTitleBar() {}, setZoom() {}, onCloseRequest() {}, onOpenPath() {}, onOpenStudio() {}, onAddPrompt() {}, onVramReleased() {},
  getPending: async () => [], getPendingStudio: async () => null, pendingPrompt: async () => null,
  loraTrainingRunning: async () => ({ ok: true, running: null }),
  engineStatus: async () => ({ state: 'ready', url: 'http://127.0.0.1:7862', ours: true, profile: 'test', tail: [] }),
  engineStart: async () => ({ state: 'ready', url: 'http://127.0.0.1:7862', ours: true, profile: 'test', tail: [] }),
  engineStop: async () => ({ state: 'off', url: '', ours: false, tail: [] }),
  engineProfiles: async () => ({ data: '', profiles: [] }),
  engineLog: async () => '',
  onEngine() {}, onUpdateStatus() {}, onSvc() {}, onAnimationGPU() {}, onRuntimeMigration() {},
  forgeStatus: async () => ({ ok: true, model: 'anima_aestheticV11.safetensors', upscalers: ['Lanczos'] }),
  forgeCatalogCache: async () => ({ ok: false }),
  forgeWarm: async () => ({ ok: true }),
  forgeCatalog: async () => ({
    ok: true,
    models: [{ title: 'anima_aestheticV11.safetensors', name: 'anima_aestheticV11' }],
    loras: [], modules: [], current: { model: 'anima_aestheticV11.safetensors', modules: [] },
    dtype: 'Automatic', samplers: ['SEEDS 3'], allSamplers: [{ name: 'SEEDS 3', aliases: [] }], hiddenSamplers: [],
    schedulers: ['Beta57'], schedulerMeta: [{ name: 'beta57', label: 'Beta57', aliases: [] }],
    scripts: [], styles: [], presets: {}, upscalers: ['Lanczos'],
    kctrlInfo: kctrlInfo(),
  }),
  forgeKctrlInfo: async () => ({ ok: true, info: kctrlInfo() }),
  forgeKctrlExtract: async () => { window.__extractCalls++; return { ok: true, pose: makePose(), tags: ['full body'], timeMs: 42 }; },
  forgeKctrlDownload: async (_url, id) => {
    if (id) { window.__dlInstalled = true; return { ok: true, download: { status: 'downloading', filename: 'anima_pose_preview2.safetensors', progress: 0.5 } }; }
    return { ok: true, download: { status: 'done', filename: 'anima_pose_preview2.safetensors', progress: 1.0 } };
  },
  forgeTxt2img: async (_url, payload) => { window.__txtCalls.push(payload); return { ok: true, images: [png1x1], info: 'ok\\nSteps: 22, Seed: 42' }; },
  forgeProgress: async () => ({ ok: true, progress: 0.5, state: {} }),
  saveOutput: async () => ({ ok: true }),
  openDialog: async () => [{ name: 'ref.png', data: png1x1 }],
};
`);

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440, height: 900, show: false,
    webPreferences: { preload, contextIsolation: false, nodeIntegration: false },
  });
  await win.loadFile(path.join(__dirname, '..', 'app', 'index.html'));
  const report = await win.webContents.executeJavaScript(`(async () => {
    const out = [];
    const assert = (ok, msg) => { if (!ok) throw new Error('FAIL: ' + msg); out.push('OK ' + msg); };
    const wait = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await new Promise(r => setTimeout(r, 40)); } throw new Error('timeout'); };

    await KS.cmd.toggleStudio(true);
    await wait(() => document.querySelector('.fx-pill[data-id="pose"]'));
    const pill = document.querySelector('.fx-pill[data-id="pose"]');
    assert(!!pill && pill.textContent.includes('Pose'), 'Pastille Pose présente dans Créer');

    // Test utilitaires purs : fitPoseToAspect, moveJoint (poignet -> main suit), mirrorPerson (échange G/D)
    const fakeCanvas = KS.util.canvas(120, 180);
    fakeCanvas.getContext('2d').fillStyle = '#336'; fakeCanvas.getContext('2d').fillRect(0, 0, 120, 180);
    await KS.studioPose.importCanvas(fakeCanvas, 'photo.png', 't2i');
    await wait(() => document.querySelector('.kp-canvas'));
    assert(window.__extractCalls === 1, 'Extraction GPU appelée via forgeKctrlExtract');
    assert(KS.studioPose.isActive('t2i'), 'Kane Control activé automatiquement après extraction');

    const sess = KS.studioPose.state('t2i');
    const p = sess.pose.people[0];
    const handBefore = p.keypoints[91][0];
    KS.studioPose.moveJoint(p, 9, p.keypoints[9][0] + 0.05, p.keypoints[9][1]);
    assert(Math.abs(p.keypoints[91][0] - (handBefore + 0.05)) < 1e-6, 'Déplacer le poignet déplace automatiquement les 21 points de la main');

    const leftShoulderBefore = p.keypoints[5][0];
    const rightShoulderBefore = p.keypoints[6][0];
    KS.studioPose.mirrorPerson(p);
    assert(Math.abs(p.keypoints[5][0] - (1 - rightShoulderBefore)) < 1e-6 && Math.abs(p.keypoints[6][0] - (1 - leftShoulderBefore)) < 1e-6,
      'Miroir horizontal inverse X et échange correctement gauche/droite');

    // Téléchargement 1 clic depuis l'éditeur
    const dlBtn = [...document.querySelectorAll('.kp-rec button')].find(b => /Télécharger/.test(b.textContent));
    assert(!!dlBtn, 'Bouton Télécharger 1 clic affiché quand aucun modèle Pose n’est installé');
    dlBtn.click();
    await wait(() => window.__dlInstalled && !document.querySelector('.kp-rec button'));
    assert(true, 'Téléchargement 1 clic met à jour la liste des modèles automatiquement');

    // Fermer la modale et lancer une génération -> vérifier alwayson_scripts['Kane Control']
    document.querySelector('.modal .btn.primary')?.click();
    await wait(() => !document.querySelector('.kp-canvas'));
    assert(document.querySelector('.fx-pill[data-id="pose"]').classList.contains('on'), 'Pastille Pose allumée quand la pose est active');

    KS.prefs.fx.t2i.prompt = '1girl, standing, studio lighting';
    const genBtn = document.querySelector('.fx-generate');
    genBtn.click();
    await wait(() => window.__txtCalls.length > 0);
    const call = window.__txtCalls[0];
    const kc = call.alwayson_scripts && call.alwayson_scripts['Kane Control'] && call.alwayson_scripts['Kane Control'].args[0];
    assert(!!kc && kc.enabled === true && kc.mode === 'pose' && kc.pose && kc.pose.people.length === 1,
      'alwayson_scripts["Kane Control"] envoyé à Forge avec le squelette édité');
    return out;
  })()`);
  for (const line of report) console.log(line);
  app.quit();
}).catch(err => {
  console.error(err);
  process.exit(1);
});
