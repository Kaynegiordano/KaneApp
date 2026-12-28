// Tests ciblés des correctifs Studio (étapes 1 & 2) :
// - bouton Chercher présent dans le compositeur
// - validation samplers/schedulers (obsolètes, masqués, alias) et bornage des étapes [1..150]
// - import PNG Hires complet + réinitialisation enable_hr et héritage
// - graine verrouillée (séance / restoreCreation) vs graine persistée ignorée
// - KaneDraw seed2 = 0 conservé
// - codec PNG iTXt (remplacement sans doublon, bloc tronqué ignoré)
// Lancer : node_modules/.bin/electron tools/test-studio-sampling.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanevas-sampling-'));
app.setPath('userData', path.join(tmp, 'profile'));
const preload = path.join(tmp, 'preload.cjs');
fs.writeFileSync(preload, `
window.txtCalls = [];
window.ksNative = {
  gpuMemory: async () => ({ ok: true, used: 1000, total: 16000, measuredAt: Date.now(), devices: [] }),
  setTitle() {}, setTitleBar() {}, setZoom() {}, onCloseRequest() {}, onOpenPath() {},
  getPending: async () => [],
  engineStatus: async () => ({ state: 'ready', url: 'http://127.0.0.1:7862', ours: true }),
  engineStart: async () => ({ state: 'ready', url: 'http://127.0.0.1:7862', ours: true }),
  onEngine() {},
  onVramReleased(fn) { window.emitVramReleased = fn; },
  forgeWarm: async () => {
    if (window.holdWarm) await new Promise(r => { window.releaseWarm = r; });
    window.warmDoneSeq = (window.callSeq = (window.callSeq || 0) + 1);
    return { ok: true };
  },
  forgeStatus: async () => ({ ok: true }),
  forgeCatalog: async () => ({
    ok: true,
    models: [{ title: 'anima.safetensors [abc123]', name: 'anima', hash: 'abc123' }],
    loras: [], modules: [],
    current: { model: 'anima.safetensors [abc123]', modules: [] },
    dtype: 'Automatic',
    samplers: ['SEEDS 3', 'Euler', 'KaneDraw'],
    allSamplers: [
      { name: 'SEEDS 3', aliases: ['seeds_3'] },
      { name: 'Euler', aliases: ['euler'] },
      { name: 'KaneDraw', aliases: [] },
      { name: 'DDIM', aliases: ['ddim'] },
    ],
    hiddenSamplers: ['ddim'],
    schedulers: ['Automatic', 'Beta57', 'Normal'],
    schedulerMeta: [
      { name: 'automatic', label: 'Automatic', aliases: [] },
      { name: 'beta57', label: 'Beta57', aliases: ['beta57'] },
      { name: 'normal', label: 'Normal', aliases: [] },
    ],
    scripts: [], styles: [], presets: {}, upscalers: ['Lanczos'], latent: ['Latent'],
    kdrawInfo: { version: '2.2', defaults: { spots: 0.8, masses: 0.85, guidance: 1, faces: true, seed2: -1, fusion: 0.5, sketch_strength: 1 } },
  }),
  forgeSetOptions: async () => ({ ok: true }),
  forgeTxt2img: async (_u, payload) => {
    window.lastTxtSeq = (window.callSeq = (window.callSeq || 0) + 1);
    window.txtCalls.push(payload);
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const bytes = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer());
    return { ok: true, images: [bytes], info: { seed: payload.seed >= 0 ? payload.seed : 777, infotexts: [payload.prompt + '\\nSteps: ' + payload.steps + ', Sampler: ' + payload.sampler_name + ', Seed: ' + (payload.seed >= 0 ? payload.seed : 777) + ', Size: 64x64'] } };
  },
  forgeProgress: async () => ({ ok: true, progress: 0 }),
  forgeInterrupt: async () => ({ ok: true }),
  aiTranslate: async t => ({ ok: true, text: t }),
  onAiProgress() {},
};
`);

async function scenario() {
  const results = [];
  const assert = (ok, msg) => { if (!ok) throw new Error(msg); results.push(msg); };
  const wait = async (fn, label = '') => { for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 25)); } throw new Error('Timeout ' + label); };
  localStorage.removeItem('kanevas.prefs');
  await KS.cmd.openStudioTab('txt2img');
  await wait(() => KS.studioApi.cat() && document.querySelector('.fx-prompts .fx-ptools'), 'studio ready');

  // 1. Bouton Chercher présent dans la barre d'outils du compositeur
  const findBtn = [...document.querySelectorAll('.fx-prompts .fx-ptools button')].find(b => /Chercher et remplacer/.test(b.title || ''));
  assert(!!findBtn, 'Le bouton Chercher dans l’invite est présent dans le compositeur');

  // 2. Codec PNG : writeText remplace sans dupliquer + readText tolère un iTXt tronqué
  const c = KS.util.canvas(16, 16);
  const raw = new Uint8Array(await (await KS.util.blobFromCanvas(c)).arrayBuffer());
  const w1 = KS.png.writeText(raw, 'parameters', 'first prompt');
  const w2 = KS.png.writeText(w1, 'parameters', 'second prompt');
  const countChunks = (u8, type) => {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); let n = 0;
    for (let o = 8; o + 12 <= u8.length;) {
      const len = dv.getUint32(o), t = String.fromCharCode(u8[o + 4], u8[o + 5], u8[o + 6], u8[o + 7]);
      if (t === type) n++;
      if (t === 'IEND') break;
      o += 12 + len;
    }
    return n;
  };
  const r2 = await KS.png.readText(w2);
  assert(r2.parameters === 'second prompt' && countChunks(w2, 'iTXt') === 1, 'PNG.writeText remplace le bloc iTXt existant sans le dupliquer');
  // iTXt tronqué (sans second \0)
  const bad = new Uint8Array(w2);
  const dv = new DataView(bad.buffer);
  for (let o = 8; o + 12 <= bad.length;) {
    const len = dv.getUint32(o), t = String.fromCharCode(bad[o + 4], bad[o + 5], bad[o + 6], bad[o + 7]);
    if (t === 'iTXt') { bad.fill(65, o + 8 + 11, o + 8 + len); break; }
    o += 12 + len;
  }
  const rBad = await KS.png.readText(bad);
  assert(!rBad.parameters, 'PNG.readText ignore proprement un bloc iTXt malformé');

  // 3. Validation sampling : sampler obsolète refusé avant envoi, alias résolu, steps bornés
  const st = KS.prefs.fx.t2i;
  st.prompt = 'test sampling';
  st.sampler_name = 'Removed sampler';
  st.scheduler = 'Beta57';
  const n0 = window.txtCalls.length;
  await KS.cmd.studioGenerate();
  assert(window.txtCalls.length === n0, 'Un échantillonneur obsolète est bloqué avant envoi à Forge');

  // Alias résolu + étapes hors bornes ramenées dans [1..150]
  st.sampler_name = 'seeds_3';
  st.scheduler = 'beta57';
  st.steps = 999;
  st.enable_hr = true;
  st.hr_second_pass_steps = 0;
  await KS.cmd.studioGenerate();
  assert(window.txtCalls.length === n0 + 1, 'Un alias valide passe la validation');
  const last = window.txtCalls.at(-1);
  assert(last.sampler_name === 'SEEDS 3' && last.scheduler === 'Beta57', 'Les alias sampler/scheduler sont résolus en noms canoniques');
  assert(last.steps === 150 && last.hr_second_pass_steps === 0, 'Steps bornés à [1..150] et Hires steps = 0 préservé');

  // 4. Import PNG Hires complet + réinitialisation lorsque absent
  await KS.gen.applyInfo('hero\nNegative prompt: bad\nSteps: 28, Sampler: Euler, Schedule type: Normal, Hires upscale: 2, Hires steps: 14, Hires upscaler: Lanczos, Hires sampler: SEEDS 3, Hires schedule type: Beta57, Size: 512x512');
  assert(st.enable_hr === true && st.hr_sampler_name === 'SEEDS 3' && st.hr_scheduler === 'Beta57' && st.hr_second_pass_steps === 14, 'Import PNG restaure Hires sampler, Hires schedule type et Hires steps');
  await KS.gen.applyInfo('plain\nSteps: 20, Sampler: Euler, Schedule type: Normal, Size: 512x512');
  assert(st.enable_hr === false && st.hr_sampler_name === 'Use same sampler' && st.hr_scheduler === 'Use same scheduler' && st.hr_second_pass_steps === 0, 'Import PNG sans Hires réinitialise enable_hr et l’héritage Hires');

  // 5. Restauration de création avec graine fixe fonctionnelle
  await KS.studioApi.restoreCreation('restored\nSteps: 22, Sampler: Euler, Schedule type: Normal, Seed: 123456, Model: anima, Size: 512x512');
  await KS.cmd.studioGenerate();
  assert(window.txtCalls.at(-1).seed === 123456, 'restoreCreation verrouille la graine pour la séance et l’envoie réellement');

  // 6. KaneDraw accepte la graine 0 sans la remplacer par -1
  st.sampler_name = 'KaneDraw'; st.open.kdraw = true; st.open._sub = 'generation'; KS.prefs.fx.drawer = true;
  await KS.cmd.openStudioTab('txt2img');
  const seed2Inp = [...document.querySelectorAll('#studio input[type="number"]')].find(i => /Graine de la matière/.test(i.title || ''));
  assert(!!seed2Inp, 'Champ seconde graine KaneDraw trouvé');
  seed2Inp.value = '0'; seed2Inp.dispatchEvent(new Event('change'));
  assert(st.kdraw.seed2 === 0, 'KaneDraw conserve la graine 0 sans la remplacer par -1');

  // 7. Traduction automatique désactivée par défaut + zéro faux positif sur les invites anglaises et triggers LoRA
  assert(KS.prefs.fx.translate === false, 'La traduction automatique est désactivée par défaut');
  const enWithGrand = 'masterpiece, best quality, newest, year 2026, 1girl, solo, reclining across broad sunlit golden stone steps of a grand cathedral staircase <lora:ins_3v1l2027:0.3> ins_3v1l2027';
  assert(KS.gen.looksFrench(enWithGrand) === false, 'Une invite anglaise contenant « grand » et des triggers LoRA n’est jamais détectée comme française');
  assert(KS.gen.looksFrench('une petite maison dans la forêt avec des fleurs') === true, 'Une vraie invite française reste détectée si l’utilisateur réactive la traduction');

  // 8. Accélération DiT (First-Block Cache) : désactivée par défaut, injectée dans override_settings si > 0
  st.sampler_name = 'Euler';
  assert(String(KS.prefs.fx.fbcache) === '0', 'Accélération DiT désactivée par défaut (qualité max)');
  await KS.cmd.studioGenerate();
  assert(!('anima_fbcache_threshold' in (window.txtCalls.at(-1).override_settings || {})), 'Par défaut, anima_fbcache_threshold n’est pas injecté dans override_settings');
  await KS.cmd.openStudioTab('settings');
  const fbcSel = [...document.querySelectorAll('#studio select')].find(s => [...s.options].some(o => /First-Block Cache|Turbo/.test(o.textContent)));
  assert(!!fbcSel, 'Sélecteur Accélération DiT présent dans Réglages');
  fbcSel.value = '0.06'; fbcSel.dispatchEvent(new Event('change'));
  await KS.cmd.openStudioTab('txt2img');
  await KS.cmd.studioGenerate();
  assert(window.txtCalls.at(-1).override_settings.anima_fbcache_threshold === 0.06, 'Mode Équilibré injecte anima_fbcache_threshold = 0.06');
  KS.prefs.fx.fbcache = '0.1';
  await KS.cmd.studioGenerate();
  assert(window.txtCalls.at(-1).override_settings.anima_fbcache_threshold === 0.1, 'Mode Turbo injecte anima_fbcache_threshold = 0.1');
  KS.prefs.fx.fbcache = '0';

  // 9. Course warm() vs Générer : Générer attend proprement la fin du préchauffage en cours
  window.emitVramReleased?.();
  window.holdWarm = true;
  const warming = KS.studioApi.warm();
  await wait(() => typeof window.releaseWarm === 'function', 'warm started');
  const nBeforeWarm = window.txtCalls.length;
  const genDuringWarm = KS.cmd.studioGenerate();
  await new Promise(r => setTimeout(r, 40));
  assert(window.txtCalls.length === nBeforeWarm, 'txt2img n’entre pas en collision pendant que warm() tourne');
  window.holdWarm = false;
  const rel = window.releaseWarm; window.releaseWarm = null; rel();
  await Promise.all([warming, genDuringWarm]);
  assert(window.txtCalls.length === nBeforeWarm + 1 && window.warmDoneSeq < window.lastTxtSeq, 'Générer démarre aussitôt après la fin de warm()');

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
