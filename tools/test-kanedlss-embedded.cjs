// Test d'intégration Electron : vérifie que Kane DLSS est embarqué dans KaneApp (onglet, iframe, kd:* IPC, thème, bascule mode).
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'kaneapp-dlss-test-'));
const appDir = path.resolve(__dirname, '..');
const shotDir = process.env.KANEAPP_SHOT_DIR || '';

const electronBin = path.join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe');
const harness = path.join(tmpProfile, 'run.cjs');
fs.writeFileSync(harness, `
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
process.env.KANEVAS_PROFILE = ${JSON.stringify(tmpProfile)};
const shotDir = ${JSON.stringify(shotDir)};
require(${JSON.stringify(path.join(appDir, 'main.js'))});

const wait = ms => new Promise(r => setTimeout(r, ms));
async function snap(win, name) {
  if (!shotDir) return;
  fs.mkdirSync(shotDir, { recursive: true });
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(shotDir, name), img.toPNG());
}

app.whenReady().then(async () => {
  try {
    let win = null;
    for (let i = 0; i < 60 && !win; i++) { win = BrowserWindow.getAllWindows()[0]; await wait(150); }
    if (!win) throw new Error('Fenêtre KaneApp non ouverte');
    for (let i = 0; i < 60; i++) {
      const ok = await win.webContents.executeJavaScript('!!(window.KS && window.KS.ws && window.KS.ws.definitions && window.KS.ws.definitions.kanedlss && document.querySelectorAll(".suite-step").length >= 7)');
      if (ok) break;
      await wait(150);
    }
    await wait(500);
    await snap(win, 'kaneapp-home.png');

    const homeCheck = await win.webContents.executeJavaScript(\`
      (() => {
        const nav = document.getElementById('kane-nav');
        const edge = document.getElementById('kane-nav-edge');
        const btn = document.querySelector('.ws-btn[data-v="kanedlss"]');
        const step = [...document.querySelectorAll('.suite-step b')].find(b => b.textContent.includes('Kane DLSS'));
        const dynamicClosed = !!(nav && nav.hidden && edge);
        window.KS?.nav?.open?.();
        const opensCleanly = !!(nav && !nav.hidden);
        window.KS?.nav?.close?.();
        return { dynamicClosed, opensCleanly, navBtn: !!btn, homeCard: !!step };
      })()
    \`);
    if (!homeCheck.navBtn || !homeCheck.homeCard || !homeCheck.dynamicClosed || !homeCheck.opensCleanly) {
      throw new Error('Bouton/carte/rail Kane DLSS incomplet : ' + JSON.stringify(homeCheck));
    }

    await win.webContents.executeJavaScript('KS.ws.go("kanedlss")');
    let ready = false;
    for (let i = 0; i < 80; i++) {
      ready = await win.webContents.executeJavaScript('!!(KS.ws.el.kanedlss && KS.ws.el.kanedlss.ready)');
      if (ready) break;
      await wait(150);
    }
    if (!ready) throw new Error('Iframe Kane DLSS non prêt');
    await wait(500);
    await snap(win, 'kaneapp-kanedlss.png');

    await win.webContents.executeJavaScript('KS.ws.request("kanedlss", "mode", { mode: "enhance" })');
    await wait(300);

    const subFrame = win.webContents.mainFrame.frames.find(f => /kanedlss\\/app\\/index\\.html/i.test(f.url));
    if (!subFrame) throw new Error('Subframe kanedlss introuvable');
    const subCheck = await subFrame.executeJavaScript(\`
      (async () => {
        const cls = document.documentElement.classList.contains('in-kanevas');
        const hasNative = !!(window.kaneDlss && window.kaneDlss.embedded && window.kaneDlss.init);
        const init = await window.kaneDlss.init();
        const modeEnhance = document.querySelector('.mode-tab[data-mode="enhance"]')?.classList.contains('active');
        return { cls, hasNative, modeEnhance, version: init && init.version, unets: (init?.models?.unets || []).length };
      })()
    \`);
    if (!subCheck.cls || !subCheck.hasNative || !subCheck.modeEnhance) {
      throw new Error('Échec contrôle subframe Kane DLSS : ' + JSON.stringify(subCheck));
    }

    await win.webContents.executeJavaScript('KS.ws.stop("kanedlss")');
    console.log('OK_KANEDLSS_EMBEDDED', JSON.stringify(subCheck));
    app.exit(0);
  } catch (err) {
    console.error('FAIL_KANEDLSS_EMBEDDED', err && err.stack ? err.stack : err);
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
  if (!out.includes('OK_KANEDLSS_EMBEDDED')) { console.error('Missing OK marker'); process.exit(1); }
});
