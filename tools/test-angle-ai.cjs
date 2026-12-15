// Test d'intégration Electron d'Angle v2 (Caméra IA 360° + Squelette 3D + Ref-Adapter + bouton Pose du rail).
// Lancer : .\node_modules\.bin\electron.cmd tools\test-angle-ai.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanevas-angle-ai-'));
app.setPath('userData', path.join(tmp, 'profile'));
const preload = path.join(tmp, 'preload.cjs');

// Petit PNG 1x1 valide pour les réponses simulées de Forge
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

fs.writeFileSync(preload, `
window.txt2imgCalls = []; window.extractCalls = 0; window.dlCalls = [];
const samplePose = () => {
  const kpts = Array.from({ length: 133 }, () => [0.5, 0.5]);
  const scores = Array.from({ length: 133 }, () => 0.0);
  const body = {
    0: [0.50, 0.16], 1: [0.52, 0.14], 2: [0.48, 0.14], 3: [0.54, 0.15], 4: [0.46, 0.15],
    5: [0.58, 0.28], 6: [0.42, 0.28], 7: [0.64, 0.42], 8: [0.36, 0.42],
    9: [0.68, 0.54], 10: [0.32, 0.54], 11: [0.55, 0.55], 12: [0.45, 0.55],
    13: [0.56, 0.74], 14: [0.44, 0.74], 15: [0.56, 0.90], 16: [0.44, 0.90],
  };
  for (const [i, xy] of Object.entries(body)) { kpts[+i] = xy; scores[+i] = 0.95; }
  return { width: 320, height: 480, people: [{ keypoints: kpts, scores, bbox: [0.3, 0.1, 0.7, 0.92] }] };
};
const pngBytes = Uint8Array.from(atob('${TINY_PNG}'), c => c.charCodeAt(0));
let refInstalled = false;
window.ksNative = {
  gpuMemory: async () => ({ ok: true, used: 1000, total: 16000, measuredAt: Date.now(), devices: [] }),
  setTitle() {}, setTitleBar() {}, setZoom() {}, onCloseRequest() {}, onOpenPath() {},
  getPending: async () => [], loraThumb: async () => ({ ok: false }), loraCall: async () => ({ ok: true, projects: [], status: null }),
  aiStatus: async () => [{ id: 'depth', kind: 'depth', name: 'Depth', size: 1, installed: false }],
  forgeStatus: async () => ({ ok: true }),
  forgeCatalog: async () => ({ ok: true, models: [{ title: 'anima', name: 'anima' }], loras: [], modules: [], current: { model: 'anima', modules: [] },
    dtype: 'Automatic', samplers: ['SEEDS 3', 'Euler'], schedulers: ['Beta57', 'Automatic'], scripts: ['Kane Control'], styles: [], presets: {}, upscalers: ['Lanczos'] }),
  forgeKctrlInfo: async () => ({ ok: true, info: {
    version: '1.1', detectors: { pose: 'rtmw.onnx', person: 'yolox.onnx' },
    models: refInstalled ? [{ filename: 'anima_ref_adapter_v2_r64.safetensors', kind: 'reference', format: 'ref_adapter' }] : [],
    recommended: [
      { id: 'anima-pose-preview2', name: 'ANIMA Pose Control v1.0', filename: 'anima_pose_preview2.safetensors', kind: 'pose', format: 'control_lora', size_mb: 72, source: 'Claquasse', installed: true },
      { id: 'anima-ref-adapter-v2', name: 'ANIMA Ref-Adapter v2', filename: 'anima_ref_adapter_v2_r64.safetensors', kind: 'reference', format: 'ref_adapter', size_mb: 175, source: 'ElectronGirl', installed: refInstalled },
    ],
    download: { status: 'idle', id: '', filename: '', progress: 0 },
  }}),
  forgeKctrlExtract: async () => { window.extractCalls++; return { ok: true, pose: samplePose(), tags: ['full body'], timeMs: 12 }; },
  forgeKctrlDownload: async (u, id) => {
    if (id) { window.dlCalls.push(id); refInstalled = true; }
    return { ok: true, download: { status: 'done', id: 'anima-ref-adapter-v2', filename: 'anima_ref_adapter_v2_r64.safetensors', progress: 1 } };
  },
  forgeTxt2img: async (url, payload) => {
    window.txt2imgCalls.push(payload);
    return { ok: true, images: Array(payload.batch_size || 1).fill(pngBytes), info: { seed: 42, infotexts: [payload.prompt + '\\nSteps: 24'] } };
  },
  forgeProgress: async () => ({ ok: true, progress: 0.5 }), forgeInterrupt: async () => ({ ok: true }),
  aiTranslate: async t => ({ ok: true, text: t }), onAiProgress() {},
};
`);

async function scenario() {
  const results = [];
  const assert = (ok, message) => { if (!ok) throw new Error(message); results.push(message); };
  const wait = async (test, label = '') => { for (let i = 0; i < 300; i++) { if (test()) return; await new Promise(r => setTimeout(r, 25)); } throw new Error('Timeout ' + label); };
  const button = label => [...document.querySelectorAll('#studio button')].find(b => b.textContent === label);
  localStorage.removeItem('kanevas.prefs');

  const W = 320, H = 480, d = new KS.Doc({ name: 'Perso', width: W, height: H }), c = KS.util.canvas(W, H), x = c.getContext('2d');
  x.fillStyle = '#335577'; x.fillRect(0, 0, W, H);
  d.addLayer(new KS.Layer({ name: 'Fond', canvas: c }), 0);
  d.genInfo = '1girl, blue hair, front view, looking at viewer, red jacket\nNegative prompt: lowres\nSteps: 24, Sampler: SEEDS 3, CFG scale: 4, Shift: 3.5, Seed: 7';
  KS.addDoc(d);

  await KS.cmd.openStudioTab('angle');
  await wait(() => document.querySelector('.ag-stage') && button('Depuis Retouche'), 'onglet Angle v2');

  const rail = [...document.querySelectorAll('.fx-rail button')].map(b => b.textContent);
  assert(rail.includes('Pose') && rail.indexOf('Angle') === rail.indexOf('Transformer') + 1, 'Rail contient Angle puis Pose : ' + rail.join(', '));

  // Charger le document dans Caméra IA (sans avoir besoin de Depth Anything V2)
  button('Depuis Retouche').click();
  const A = KS.angleTab, S = A.state;
  await wait(() => S.src && S.pose && !S.busy, 'extraction pose');
  assert(window.extractCalls === 1, 'Extraction squelette GPU exécutée une fois');
  assert(document.querySelector('.ag-models') && button('Installer'), 'Bandeau installation 1 clic affiché pour Ref-Adapter');

  // Cliquer sur Installer Ref-Adapter
  button('Installer').click();
  await wait(() => window.dlCalls.includes('anima-ref-adapter-v2'), 'téléchargement Ref-Adapter');
  assert(true, 'Téléchargement 1 clic de anima-ref-adapter-v2 déclenché');

  // Choisir Dos (180°) puis Plongée (+30°)
  [...document.querySelectorAll('.ag-sec .fx-chip')].find(b => b.textContent === 'Dos').click();
  assert(A.prefs.yaw === 180, 'Préréglage Dos = 180° : ' + A.prefs.yaw);
  assert(S.projected.people[0].scores[0] === 0, 'En vue de dos, le nez est masqué dans le squelette reprojeté');

  [...document.querySelectorAll('.ag-sec .fx-chip')].find(b => b.textContent === 'Plongée').click();
  assert(A.prefs.pitch === 30, 'Préréglage Plongée = +30°');

  // Générer en mode Caméra IA
  button('Générer le nouvel angle').click();
  await wait(() => S.result && !S.busy, 'génération Angle IA');
  assert(window.txt2imgCalls.length === 1, 'Appel forgeTxt2img envoyé');
  const p = window.txt2imgCalls[0];
  assert(!p.prompt.includes('front view') && !p.prompt.includes('looking at viewer'), 'Tags contradictoires retirés : ' + p.prompt);
  assert(p.prompt.includes('from behind') && p.prompt.includes('from above') && p.prompt.includes('blue hair'), 'Nouveaux tags caméra injectés : ' + p.prompt);
  const kc = p.alwayson_scripts && p.alwayson_scripts['Kane Control'] && p.alwayson_scripts['Kane Control'].args[0];
  assert(kc && kc.enabled === true && kc.ref_enabled === true && !!kc.ref_image && kc.pose && kc.pose.people.length === 1,
    'alwayson_scripts Kane Control envoie Pose 3D + Ref-Adapter ensemble');
  assert(kc.pose.people[0].scores[0] === 0, 'Le squelette envoyé au moteur a bien le visage masqué de dos');

  // Pont « Affiner le squelette… » -> éditeur Pose + bouton Pose dans le rail
  button('Affiner le squelette…').click();
  await wait(() => document.querySelector('.kp-stage'), 'éditeur Pose ouvert depuis Angle');
  assert(KS.studioPose.isActive('t2i'), 'Le squelette 3D d’Angle est bien transféré et actif dans Kane Control');
  return results;
}

app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 1440, height: 1000, webPreferences: { preload, contextIsolation: false, sandbox: false, backgroundThrottling: false } });
    const errors = [];
    win.webContents.on('console-message', d => { if (d.level === 'error') { errors.push(d.message); console.error(d.message); } });
    await win.loadFile(path.join(__dirname, '../app/index.html'));
    const results = await win.webContents.executeJavaScript('(' + scenario.toString() + ')()');
    if (errors.length) throw new Error(errors.join('\n'));
    for (const r of results) console.log('OK ' + r);
    app.exit(0);
  } catch (error) {
    console.error('ÉCHEC', error.message);
    app.exit(1);
  }
});
