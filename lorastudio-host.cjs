// Espace « Lora Studio » : entraînement LoRA ANIMA et Merge intégrés dans KaneApp.
// Son interface (lorastudio/app) tourne dans un cadre de la page ; ce module porte ses canaux IPC « ls:… »,
// ses passerelles Python isolées (lora_bridge.py, merge_bridge.py) et sa jauge GPU temps réel.
const { app, ipcMain, dialog, shell, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');
const pulse = require('./kane-pulse.cjs');

const PULSE_KEY = 'lorastudio';
const PULSE_ACCENT = '#a855f7';

function setup(getWin, { managedRuntime, outputPaths, engine }) {
  const dir = path.join(__dirname, 'lorastudio');
  const unpackedDir = dir.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
  const appUrl = pathToFileURL(path.join(dir, 'app')).href;

  let frame = null;
  let closeGuard = '';
  let mergeChild = null;
  let mergeOut = '';
  let forgeBase = '';
  let loraTrainingActive = false;
  let loraPulseMeta = { id: 'lora-train', title: 'Entraînement LoRA' };

  const fromMain = e => {
    const win = getWin();
    return !!(win && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame);
  };
  const fromLs = e => {
    const u = (e.senderFrame && e.senderFrame.url) || '';
    return decodeURIComponent(u).replace(/\\/g, '/').toLowerCase().startsWith(decodeURIComponent(appUrl).replace(/\\/g, '/').toLowerCase());
  };
  const H = (ch, fn) => ipcMain.handle('ls:' + ch, (e, ...a) => {
    if (!fromLs(e)) throw new Error('Refusé');
    return fn(e, ...a);
  });
  const O = (ch, fn) => ipcMain.on('ls:' + ch, (e, ...a) => {
    if (fromLs(e)) fn(e, ...a);
  });
  const send = (ch, payload) => {
    try { if (frame && !frame.isDestroyed()) frame.send(ch, payload); } catch { frame = null; }
  };

  const insideDir = (root, p) => {
    if (!root || !p) return false;
    const a = path.resolve(root) + path.sep;
    const b = path.resolve(String(p));
    return process.platform === 'win32' ? b.toLowerCase().startsWith(a.toLowerCase()) : b.startsWith(a);
  };

  function dirs() {
    const m = managedRuntime.read();
    if (m.active && m.components && m.components.studio) {
      return {
        data: m.components.studio.directory,
        models: m.models,
        lora: path.join(m.models, 'Lora'),
        root: m.source || path.dirname(path.dirname(path.dirname(m.components.studio.directory))),
      };
    }
    let d = null;
    try { d = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'forge-dirs.json'), 'utf8')); } catch { /* jamais vu */ }
    if (!d || !d.data) throw new Error('Moteur Studio introuvable : démarrez Studio IA une fois, puis revenez ici.');
    return { data: d.data, models: d.models, lora: d.lora || path.join(d.models, 'Lora'), root: path.dirname(d.data) };
  }
  const studioEnv = () => { try { return managedRuntime.environment('studio'); } catch { return process.env; } };
  const unpacked = f => path.join(unpackedDir, f);

  /* ------------------------------------------------------------------ suivi GPU (démarré à l'ouverture de l'espace) */
  const gpuMonitor = require(path.join(dir, 'gpu-monitor.cjs')).createMonitor(s => send('ls:gpu-stats', s));

  const stopMerge = () => {
    if (!mergeChild) return;
    mergeChild.killedByUs = true;
    try { mergeChild.kill(); } catch { /* déjà fini */ }
    if (mergeOut) try { fs.rmSync(mergeOut + '.tmp', { force: true }); } catch { /* rien */ }
    pulse.clear(PULSE_KEY);
  };
  const stopAll = () => {
    stopMerge();
    gpuMonitor.stop();
    closeGuard = '';
    frame = null;
    if (!loraTrainingActive) pulse.clear(PULSE_KEY);
    try { const w = getWin(); if (w && !w.isDestroyed()) w.setProgressBar(-1); } catch { /* rien */ }
  };
  app.on('will-quit', stopAll);

  /* ------------------------------------------------------------------ canaux fenêtre principale */
  ipcMain.handle('ls-url', e => {
    if (!fromMain(e)) throw new Error('Refusé');
    return pathToFileURL(path.join(dir, 'app', 'index.html')).href;
  });
  ipcMain.handle('ls-stop', e => {
    if (!fromMain(e)) throw new Error('Refusé');
    stopAll();
    return { ok: true };
  });
  ipcMain.handle('ls-close-guard', e => {
    if (!fromMain(e)) throw new Error('Refusé');
    return closeGuard;
  });

  /* ------------------------------------------------------------------ cycle de vie du cadre */
  O('hello', e => {
    frame = e.senderFrame;
    gpuMonitor.start();
  });
  O('set-close-guard', (_e, text) => { closeGuard = String(text || '').slice(0, 800); });
  O('set-progress', (_e, value, mode) => {
    try {
      const w = getWin();
      if (w && !w.isDestroyed()) {
        w.setProgressBar(Number.isFinite(+value) ? +value : -1, { mode: ['normal', 'error', 'paused'].includes(mode) ? mode : 'normal' });
      }
      if (!Number.isFinite(+value) || +value < 0) {
        if (!loraTrainingActive && !mergeChild) pulse.clear(PULSE_KEY);
      }
    } catch { /* rien */ }
  });
  H('gpu-stats', () => gpuMonitor.last());
  H('app-version', () => ({ version: app.getVersion() }));

  /* ------------------------------------------------------------------ atelier LoRA (lora_bridge.py) */
  H('lora-call', async (_e, cmd, args = {}) => {
    try {
      const d = dirs();
      const py = path.join(d.data, 'venv', 'Scripts', 'python.exe');
      if (!fs.existsSync(py)) throw new Error('Python du moteur introuvable : ' + py);
      if (!/^[a-z_]+$/.test(cmd)) throw new Error('Commande invalide');
      const output_dir = cmd === 'start' ? outputPaths.loraDirectory(d.models) : outputPaths.directory('lora');
      const input = JSON.stringify({ ...args, data_dir: d.data, model_ref: d.models, lora_dir: d.lora, output_dir });
      return await new Promise((resolve, reject) => {
        const child = spawn(py, [unpacked('lora_bridge.py'), cmd], {
          cwd: d.data,
          windowsHide: true,
          env: { ...studioEnv(), PYTHONIOENCODING: 'utf-8' },
        });
        let so = '', se = '';
        child.stdout.on('data', x => { so += x; });
        child.stderr.on('data', x => { se += x; if (se.length > 20000) se = se.slice(-20000); });
        child.on('error', reject);
        child.on('close', code => {
          try {
            const parsed = JSON.parse(so);
            if (cmd === 'status' && parsed && parsed.ok && parsed.status) {
              const st = parsed.status;
              const id = `lora-${st.run || 'train'}`;
              const title = st.project ? `LoRA · ${st.project}` : loraPulseMeta.title;
              const outPath = typeof (st.output || st.file) === 'string' ? (st.output || st.file) : null;
              if (st.running) {
                loraTrainingActive = true;
                loraPulseMeta = { id, title };
                const pct = Number.isFinite(+st.pct) ? Math.max(0, Math.min(1, +st.pct / 100)) : null;
                const etaRaw = st.eta_s ?? st.eta;
                const eta = Number.isFinite(+etaRaw) ? Math.max(0, Math.round(+etaRaw)) : null;
                pulse.emit(PULSE_KEY, {
                  id,
                  app: 'Lora Studio',
                  title,
                  detail: st.text || (pct !== null ? `${Math.round(pct * 100)} %` : 'Entraînement en cours…'),
                  progress: pct,
                  eta_s: eta,
                  output_path: outPath,
                  accent: PULSE_ACCENT,
                  ttl_s: 30,
                }, { force: true });
              } else if (loraTrainingActive) {
                loraTrainingActive = false;
                if (st.state === 'done') {
                  pulse.finish(PULSE_KEY, {
                    id,
                    app: 'Lora Studio',
                    title,
                    detail: outPath ? path.basename(outPath) : 'Entraînement LoRA terminé',
                    output_path: outPath,
                    accent: PULSE_ACCENT,
                    ttl_s: 8,
                  });
                } else {
                  pulse.clear(PULSE_KEY);
                }
              }
            } else if (cmd === 'stop' && loraTrainingActive) {
              loraTrainingActive = false;
              pulse.clear(PULSE_KEY);
            }
            resolve(parsed);
          }
          catch { reject(new Error('Passerelle : réponse illisible (' + code + ') ' + se.slice(-400))); }
        });
        child.stdin.end(input);
      });
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });

  const inProjects = file => {
    const d = dirs();
    return insideDir(path.join(d.data, 'lora_training'), file)
      || insideDir(d.lora, file)
      || insideDir(path.join(d.root, 'output', 'lora'), file);
  };
  H('lora-thumb', async (_e, file, width = 256) => {
    try {
      if (!inProjects(file)) throw new Error('Chemin refusé');
      const ni = nativeImage.createFromBuffer(await fs.promises.readFile(file));
      if (ni.isEmpty()) throw new Error('Image illisible');
      const sz = ni.getSize();
      return { ok: true, data: new Uint8Array((sz.width > width ? ni.resize({ width, quality: 'good' }) : ni).toJPEG(85)), w: sz.width, h: sz.height };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });
  H('pick-image-paths', async () => {
    const r = await dialog.showOpenDialog(getWin(), {
      title: 'Images pour l\'entraînement',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
    });
    return r.canceled ? [] : r.filePaths;
  });
  H('pick-folder', async (_e, title) => {
    const r = await dialog.showOpenDialog(getWin(), { title: title || 'Dossier', properties: ['openDirectory'] });
    return r.canceled || !r.filePaths[0] ? '' : r.filePaths[0];
  });
  H('open-folder', (_e, p) => {
    try {
      const d = dirs();
      if (insideDir(d.data, p) || insideDir(d.lora, p) || insideDir(path.join(d.root, 'output'), p)) shell.openPath(p);
    } catch { /* rien */ }
  });
  H('lora-shutdown', async (_e, on, message) => {
    const args = on
      ? ['/s', '/t', '120', '/c', String(message || 'KaneApp Lora Studio : entraînement LoRA terminé. Le PC s\'éteint dans 2 minutes (shutdown /a pour annuler).').slice(0, 500)]
      : ['/a'];
    return new Promise(res => execFile('shutdown', args, { windowsHide: true }, err => res({ ok: !err || !on, error: err ? String(err.message) : '' })));
  });

  /* ------------------------------------------------------------------ Merge (merge_bridge.py) */
  const mergeRoots = () => {
    const d = dirs();
    if (!d || !d.models) throw new Error('Démarrez Studio IA une fois pour détecter vos dossiers de modèles.');
    return {
      ckpt: path.join(d.models, 'Stable-diffusion'),
      lora: d.lora || path.join(d.models, 'Lora'),
      vae: path.join(d.models, 'VAE'),
      te: path.join(d.models, 'text_encoder'),
    };
  };
  const mergeResolve = id => {
    const m = /^(ckpt|lora|vae|te):(.+)$/.exec(String(id || ''));
    if (!m) throw new Error('Modèle invalide');
    const root = mergeRoots()[m[1]], file = path.resolve(root, m[2]);
    if (!insideDir(root, file) || !/\.safetensors$/i.test(file) || !fs.existsSync(file)) throw new Error('Modèle introuvable : ' + m[2]);
    return file;
  };
  const mergeSpawn = (cmd, input, onLine) => new Promise((resolve, reject) => {
    const d = dirs();
    const py = path.join(d.data, 'venv', 'Scripts', 'python.exe');
    if (!fs.existsSync(py)) return reject(new Error('Python du Studio introuvable : ' + py));
    const child = spawn(py, [unpacked('merge_bridge.py'), cmd], {
      cwd: d.data,
      windowsHide: true,
      env: { ...studioEnv(), PYTHONIOENCODING: 'utf-8' },
    });
    mergeChild = child;
    let buf = '', last = null, err = '';
    const feed = chunk => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        try {
          last = JSON.parse(line);
          if (last.progress !== undefined && onLine) onLine(last);
        } catch { /* bruit de bibliothèque */ }
      }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', feed);
    child.stderr.on('data', x => { err = (err + x).slice(-4000); });
    child.on('error', reject);
    child.on('close', code => {
      mergeChild = null;
      feed('\n');
      if (child.killedByUs) return resolve({ ok: false, cancelled: true, error: 'Fusion annulée' });
      last && last.ok !== undefined ? resolve(last) : reject(new Error('Fusion interrompue (' + code + ') ' + err.slice(-300)));
    });
    child.stdin.end(JSON.stringify(input));
  });
  const walkModels = (rootDir, out = [], depth = 0) => {
    let ents = [];
    try { ents = fs.readdirSync(rootDir, { withFileTypes: true }); } catch { return out; }
    for (const e of ents) {
      const f = path.join(rootDir, e.name);
      if (e.isDirectory() || (e.isSymbolicLink() && fs.statSync(f, { throwIfNoEntry: false })?.isDirectory())) {
        if (depth < 4) walkModels(f, out, depth + 1);
      } else if (/\.safetensors$/i.test(e.name)) out.push(f);
    }
    return out;
  };
  H('merge-list', () => {
    try {
      const roots = mergeRoots();
      const list = kind => walkModels(roots[kind]).map(f => {
        const st = fs.statSync(f), rel = path.relative(roots[kind], f).replace(/\\/g, '/');
        return { id: kind + ':' + rel, name: rel.replace(/\.safetensors$/i, ''), size: st.size, mtime: st.mtimeMs };
      }).sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
      return { ok: true, checkpoints: list('ckpt'), loras: list('lora'), vaes: list('vae'), encoders: list('te') };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });
  H('merge-inspect', async (_e, ids) => {
    try {
      if (mergeChild) throw new Error('Une fusion est en cours');
      mergeRoots();
      if (!Array.isArray(ids) || !ids.length || ids.length > 8) throw new Error('Demande invalide');
      return await mergeSpawn('inspect', { files: ids.map(mergeResolve) });
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });
  H('merge-run', async (_e, job) => {
    let out = '';
    try {
      if (mergeChild) throw new Error('Une fusion est déjà en cours');
      const roots = mergeRoots(), models = roots.ckpt.replace(/[\\/]Stable-diffusion$/i, '');
      const kind = job && job.kind;
      if (!['checkpoints', 'lora_into_checkpoint', 'loras', 'embed'].includes(kind)) throw new Error('Type de fusion inconnu');
      const dtype = ['source', 'bf16', 'fp16', 'fp32'].includes(job.dtype) ? job.dtype : 'source';
      const num = (v, lo, hi, def) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def; };
      const loraList = () => {
        const l = (job.loras || []).slice(0, 12).map(x => ({ path: mergeResolve(x.id), weight: num(x.weight, -4, 4, 1) }));
        if (!l.length) throw new Error('Choisissez au moins un LoRA');
        return l;
      };
      const input = { dtype };
      if (kind !== 'loras' && job.embed) {
        input.embed = { vae: job.embed.vae ? mergeResolve(job.embed.vae) : null, text_encoder: job.embed.text_encoder ? mergeResolve(job.embed.text_encoder) : null };
      }
      if (kind === 'checkpoints') {
        Object.assign(input, { models: (job.models || []).slice(0, 3).map(mergeResolve), mode: job.mode === 'diff' ? 'diff' : 'sum', alpha: num(job.alpha, -2, 3, 0.5), alpha_end: job.alpha_end == null ? null : num(job.alpha_end, -2, 3, 0.5) });
      } else if (kind === 'lora_into_checkpoint') {
        Object.assign(input, { model: mergeResolve(job.model), loras: loraList() });
      } else if (kind === 'embed') {
        Object.assign(input, { model: mergeResolve(job.model) });
      } else {
        Object.assign(input, { loras: loraList(), method: job.method === 'svd' ? 'svd' : 'concat', rank: Math.round(num(job.rank, 1, 256, 32)) });
      }
      const outDir = kind === 'loras' ? outputPaths.loraDirectory(models) : outputPaths.mergeDirectory(models);
      const stem = String(job.name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w .-]/g, '_').replace(/^\.+|\.+$/g, '').trim().slice(0, 80) || 'merge';
      out = path.join(outDir, stem + '.safetensors');
      for (let i = 2; fs.existsSync(out); i++) out = path.join(outDir, `${stem}_${i}.safetensors`);
      input.out = out;
      mergeOut = out;
      pulse.emit(PULSE_KEY, {
        id: 'lora-merge',
        app: 'Lora Studio',
        title: 'Fusion Lora Studio',
        detail: path.basename(out),
        progress: 0,
        output_path: out,
        accent: PULSE_ACCENT,
        ttl_s: 30,
      }, { force: true });
      const r = await mergeSpawn(kind, input, m => {
        send('ls:merge-progress', m);
        const p = Number(m.progress);
        pulse.emit(PULSE_KEY, {
          id: 'lora-merge',
          app: 'Lora Studio',
          title: 'Fusion Lora Studio',
          detail: m.step || path.basename(out),
          progress: Number.isFinite(p) ? (p > 1 ? p / 100 : p) : null,
          output_path: out,
          accent: PULSE_ACCENT,
          ttl_s: 30,
        });
      });
      if (!r.ok) {
        try { fs.rmSync(out + '.tmp', { force: true }); } catch { /* rien */ }
        pulse.clear(PULSE_KEY);
        return r;
      }
      pulse.finish(PULSE_KEY, {
        id: 'lora-merge',
        app: 'Lora Studio',
        title: 'Fusion terminée',
        detail: path.basename(out),
        output_path: out,
        accent: PULSE_ACCENT,
        ttl_s: 8,
      });
      return { ...r, name: path.basename(out, '.safetensors'), id: (kind === 'loras' ? 'lora:KaneApp/' : 'ckpt:KaneApp/') + path.basename(out) };
    } catch (err) {
      if (out) try { fs.rmSync(out + '.tmp', { force: true }); } catch { /* rien */ }
      pulse.clear(PULSE_KEY);
      return { ok: false, error: String(err.message || err) };
    }
  });
  H('merge-cancel', () => { stopMerge(); return { ok: true }; });

  /* ------------------------------------------------------------------ moteur Studio IA (interrogé/déchargé) */
  async function forgeCall(route, body, timeout = 600000, base = forgeBase) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(base + route, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal } : { signal: ctl.signal });
      const txt = await res.text();
      if (!res.ok) throw new Error('Studio HTTP ' + res.status + (txt ? ' : ' + txt.slice(0, 300) : ''));
      return txt ? JSON.parse(txt) : null;
    } catch (err) {
      if (err.name === 'AbortError') throw new Error('Le moteur Studio ne répond pas');
      if (err.cause && err.cause.code === 'ECONNREFUSED') throw new Error('Le moteur Studio n\'est pas démarré');
      throw err;
    } finally { clearTimeout(t); }
  }
  async function findForge() {
    const candidates = [];
    const active = engine && engine.url && engine.url();
    if (active) candidates.push(active);
    for (const port of [7862, 7860]) {
      const u = 'http://127.0.0.1:' + port;
      if (!candidates.includes(u)) candidates.push(u);
    }
    for (const base of candidates) {
      try { await forgeCall('/sdapi/v1/progress?skip_current_image=true', null, 1500, base); forgeBase = base; return base; } catch { /* suivant */ }
    }
    forgeBase = '';
    return '';
  }
  const forgeHandler = fn => async (_e, ...a) => {
    try {
      if (!forgeBase || !(await forgeCall('/sdapi/v1/progress?skip_current_image=true', null, 1500).then(() => true, () => false))) await findForge();
      if (!forgeBase) throw new Error('Le moteur Studio n\'est pas démarré');
      return { ok: true, ...(await fn(...a)) };
    } catch (err) { return { ok: false, error: String(err.message || err) }; }
  };
  const forgeMemory = r => {
    const cuda = (r && r.cuda) || {}, sys = cuda.system || {};
    return { used: sys.used || 0, total: sys.total || 0, own: (cuda.reserved && cuda.reserved.current) || 0 };
  };
  H('forge-alive', async () => {
    const base = await findForge();
    if (!base) return { ok: true, up: false };
    let used = 0, total = 0, own = 0;
    try { const m = forgeMemory(await forgeCall('/sdapi/v1/memory', null, 3000)); used = m.used; total = m.total; own = m.own; } catch { /* rien */ }
    return { ok: true, up: true, port: +base.split(':').pop(), used, total, own, loaded: own > 1.5 * 1024 ** 3 };
  });
  H('forge-progress', forgeHandler(async () => {
    const r = await forgeCall('/sdapi/v1/progress?skip_current_image=true', null, 4000);
    const st = (r && r.state) || {};
    return { progress: r ? r.progress : 0, eta: r ? r.eta_relative : 0, step: st.sampling_step, steps: st.sampling_steps, jobs: st.job_count };
  }));
  H('forge-unload', forgeHandler(async () => { await forgeCall('/sdapi/v1/unload-checkpoint', {}, 60000); return {}; }));
  H('forge-memory', forgeHandler(async () => forgeMemory(await forgeCall('/sdapi/v1/memory', null, 4000))));
  H('forge-refresh-loras', forgeHandler(async () => { await forgeCall('/sdapi/v1/refresh-loras', {}, 60000); return {}; }));
  H('forge-refresh-checkpoints', forgeHandler(async () => { await forgeCall('/sdapi/v1/refresh-checkpoints', {}, 60000); return {}; }));

  return { stop: stopAll, closeGuard: () => closeGuard };
}

module.exports = { setup };
