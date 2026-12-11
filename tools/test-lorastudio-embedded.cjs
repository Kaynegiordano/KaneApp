// Test d'intégration Electron : vérifie que Lora Studio est embarqué dans KaneApp (onglet, iframe, ls:* IPC, Merge, thème).
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'kaneapp-lora-test-'));
const appDir = path.resolve(__dirname, '..');

// Copier managed-runtimes.json réel en lecture seule dans le profil isolé pour que ls:merge-list trouve les vrais modèles
const realAppData = path.join(os.homedir(), 'AppData', 'Roaming', 'KaneApp', 'managed-runtimes.json');
if (fs.existsSync(realAppData)) {
  fs.copyFileSync(realAppData, path.join(tmpProfile, 'managed-runtimes.json'));
}

const electronBin = path.join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe');
const harness = path.join(tmpProfile, 'run.cjs');
fs.writeFileSync(harness, `
const { app, BrowserWindow } = require('electron');
const path = require('path');
process.env.KANEVAS_PROFILE = ${JSON.stringify(tmpProfile)};
require(${JSON.stringify(path.join(appDir, 'main.js'))});

const wait = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  try {
    let win = null;
    for (let i = 0; i < 60 && !win; i++) { win = BrowserWindow.getAllWindows()[0]; await wait(150); }
    if (!win) throw new Error('Fenêtre KaneApp non ouverte');
    for (let i = 0; i < 60; i++) {
      const ok = await win.webContents.executeJavaScript('!!(window.KS && window.KS.ws && window.KS.ws.definitions && window.KS.ws.definitions.lora && document.querySelectorAll(".suite-step").length >= 6)');
      if (ok) break;
      await wait(150);
    }
    const homeHasLora = await win.webContents.executeJavaScript(\`
      (() => {
        const btn = document.querySelector('.ws-btn[data-v="lora"]');
        const step = [...document.querySelectorAll('.suite-step b')].find(b => b.textContent.includes('Lora Studio'));
        return { navBtn: !!btn, homeCard: !!step };
      })()
    \`);
    if (!homeHasLora.navBtn || !homeHasLora.homeCard) throw new Error('Bouton/carte Lora Studio absent : ' + JSON.stringify(homeHasLora));

    // Ouvrir l'espace Lora Studio et attendre ready
    await win.webContents.executeJavaScript('KS.ws.go("lora")');
    let ready = false;
    for (let i = 0; i < 80; i++) {
      ready = await win.webContents.executeJavaScript('!!(KS.ws.el.lora && KS.ws.el.lora.ready)');
      if (ready) break;
      await wait(150);
    }
    if (!ready) throw new Error('Iframe Lora Studio non prêt');

    // Tester bascule d'onglet Merge via suite-request
    await win.webContents.executeJavaScript('KS.ws.request("lora", "tab", { tab: "merge" })');
    await wait(500);
    // Vérifier que le subframe a reçu window.ksNative + in-kanevas et que merge-list répond ok
    const subFrame = win.webContents.mainFrame.frames.find(f => /lorastudio\\/app\\/index\\.html/i.test(f.url));
    if (!subFrame) throw new Error('Subframe lorastudio introuvable');
    const subCheck = await subFrame.executeJavaScript(\`
      (async () => {
        const cls = document.documentElement.classList.contains('in-kanevas');
        const hasNative = !!(window.ksNative && window.ksNative.loraCall && window.ksNative.mergeList);
        const ml = await window.ksNative.mergeList();
        const ver = await window.ksNative.appVersion();
        return { cls, hasNative, mergeOk: !!(ml && ml.ok), ckpts: (ml.checkpoints || []).length, loras: (ml.loras || []).length, version: ver && ver.version };
      })()
    \`);
    if (!subCheck.cls || !subCheck.hasNative || !subCheck.mergeOk) throw new Error('Échec contrôle subframe : ' + JSON.stringify(subCheck));

    // Arrêter proprement l'espace
    await win.webContents.executeJavaScript('KS.ws.stop("lora")');
    console.log('OK_LORASTUDIO_EMBEDDED', JSON.stringify(subCheck));
    app.exit(0);
  } catch (err) {
    console.error('FAIL_LORASTUDIO_EMBEDDED', err && err.stack ? err.stack : err);
    app.exit(1);
  }
});
`);

const child = spawn(electronBin, [harness], {
  cwd: appDir,
  env: { ...process.env, KANEVAS_PROFILE: tmpProfile },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '', err = '';
child.stdout.on('data', d => { out += d; });
child.stderr.on('data', d => { err += d; });
const timer = setTimeout(() => { child.kill(); console.error('TIMEOUT'); process.exit(1); }, 45000);
child.on('close', code => {
  clearTimeout(timer);
  try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
  process.stdout.write(out);
  if (code !== 0) { process.stderr.write(err); process.exit(code || 1); }
  if (!out.includes('OK_LORASTUDIO_EMBEDDED')) { console.error('Missing OK marker'); process.exit(1); }
});
