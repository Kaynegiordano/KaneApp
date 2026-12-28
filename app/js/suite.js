// Projet commun, bibliothèque durable et parcours Illustration → Animation → Montage.
'use strict';
(() => {
  const N = KS.native, h = KS.h, ui = KS.ui, C = KS.cmd, U = KS.util;
  if (!N?.suiteCall) return;
  const S = KS.suite = { project: null, tasks: [], selected: null };
  let home, drawer, nav, list, stage, details, taskButton, projectButton, search = '', filter = 'all', started = false, extra = 0;
  // Nombre de médias montrés dans la bibliothèque (préférence libraryCount ; 0 = tous) : un projet de plusieurs centaines
  // d'images ne charge plus toutes ses vignettes à l'ouverture de KaneApp. « Afficher plus » en ajoute pour la séance.
  const COUNTS = [[12, '12'], [24, '24'], [48, '48'], [96, '96'], [200, '200'], [0, 'Tous']];
  const shown = () => { const n = +(KS.prefs.libraryCount ?? 48); return n > 0 ? n + extra : Infinity; };
  let resolveReady; S.ready = new Promise(r => resolveReady = r);
  const captures = new WeakMap(), animations = new Map();
  const mediaURL = p => 'kcm://f/' + encodeURIComponent(p);
  const titleOf = source => ({ edition: 'Retouche', studio: 'Studio IA', lora: 'Lora Studio', wallpaper: 'KaneMotion', comfyui: 'Vidéo IA', kanedlss: 'Kane DLSS', video: 'Montage', import: 'Import' })[source] || source;
  const action = (label, fn, cls = '', disabled = false, icon) => {
    const b = ui.btn(label, () => S.run(label, fn).catch(() => {}), cls, icon); b.disabled = disabled; return b;
  };
  async function call(op, args = {}) {
    const result = await N.suiteCall(op, { project: S.project?.id, ...args });
    if (!result.ok) throw new Error(result.error); return result.value;
  }
  function adopt(p) {
    if (!p || p.id !== S.project?.id) return;
    S.project = p; render(); KS.emit('suite-project', p);
  }
  S.run = async (label, fn) => {
    const task = { id: crypto.randomUUID(), label, phase: 'running', time: Date.now() };
    S.tasks.unshift(task); S.tasks = S.tasks.slice(0, 40); renderTasks();
    try { const value = await fn(); task.phase = 'done'; return value; }
    catch (err) { task.phase = 'error'; task.error = err.message; if (!err.suiteShown) { KS.toast(err.message, 'err', 6000); err.suiteShown = true; } throw err; }
    finally { renderTasks(); }
  };
  function externalTask(id, m) {
    let task = S.tasks.find(t => t.external === id && t.phase === 'running');
    if (m.busy) {
      if (!task) { task = { id: crypto.randomUUID(), external: id, label: '', phase: 'running', time: Date.now() }; S.tasks.unshift(task); }
      task.label = m.status || (id === 'wallpaper' ? 'Animation en cours' : 'Traitement vidéo');
    } else if (task) { task.phase = /[ée]chec|erreur/i.test(m.status || '') ? 'error' : 'done'; task.error = task.phase === 'error' ? m.status : null; }
    renderTasks();
  }
  S.event = (id, m) => {
    if (typeof m.busy === 'boolean') externalTask(id, m);
    if (m.error) KS.toast(m.error, 'err', 6000);
    if (id === 'wallpaper' && m.dossier) animations.set(id, m);
    if (id === 'wallpaper' && m.completed && S.project?.animation?.dossier === m.dossier) {
      S.run('Récupération de la boucle', async () => {
        const project = S.project.id, outputs = await N.svcOutputs('wallpaper', 100);
        for (const it of outputs.filter(it => it.path.split(/[\\/]/).includes(m.dossier))) {
          const result = await call('import', { project, path: it.path, source: 'wallpaper' }); adopt(result.project);
        }
      }).catch(() => {});
    }
  };
  function renderTasks() {
    if (!taskButton) return;
    const busy = S.tasks.filter(t => t.phase === 'running');
    taskButton.textContent = busy.length ? busy.length + ' tâche(s) en cours' : 'Activité';
    taskButton.classList.toggle('working', !!busy.length);
  }
  S.showTasks = () => {
    const body = h('div.suite-tasklist');
    const fill = () => {
      body.replaceChildren();
      for (const t of S.tasks) body.append(h('div.suite-task', { 'data-phase': t.phase }, h('span', { text: t.phase === 'running' ? '◌' : t.phase === 'error' ? '!' : '✓' }),
        h('div', h('b', { text: t.label }), h('small', { text: t.error || (t.phase === 'running' ? 'En cours…' : 'Terminé') }))));
      if (!S.tasks.length) body.append(h('p.note', { text: 'Les transferts, animations et rendus apparaîtront ici.' }));
    };
    const modal = KS.modal({ title: 'Activité de la suite', width: 580, body, buttons: [{ label: 'Fermer', primary: true }] });
    fill(); const timer = setInterval(fill, 800); modal.done.then(() => clearInterval(timer));
  };
  S.theme = id => {
    const cs = getComputedStyle(document.body), colors = {};
    for (const key of ['--bg', '--chrome', '--panel', '--panel-2', '--raised', '--hover', '--field', '--border', '--border-2', '--text', '--text-2', '--muted', '--accent', '--accent-2', '--accent-rgb', '--accent-soft', '--accent-ink', '--ui', '--mono', '--radius', '--radius-lg']) colors[key] = cs.getPropertyValue(key).trim();
    const acc = U.parseHex(KS.appearance.color(id || KS.appearance.active));
    colors['--accent'] = U.hex(acc); colors['--accent-rgb'] = `${acc.r}, ${acc.g}, ${acc.b}`;
    colors['--accent-2'] = KS.prefs.theme === 'light' ? U.hex({ r: acc.r * .72, g: acc.g * .72, b: acc.b * .72 }) : U.hex({ r: acc.r + (255 - acc.r) * .18, g: acc.g + (255 - acc.g) * .18, b: acc.b + (255 - acc.b) * .18 });
    colors['--accent-soft'] = `rgba(${acc.r}, ${acc.g}, ${acc.b}, .12)`;
    return { theme: KS.prefs.theme, flat: true, colors };
  };
  S.hideHome = () => document.body.classList.remove('suite-home');
  S.home = async () => {
    await S.ready; await C.toggleStudio(false); KS.ws.go(null);
    document.body.classList.add('suite-home'); KS.ws.sync(); render();
  };
  S.library = async () => {
    await S.ready;
    if (document.body.classList.contains('suite-home') && KS.prefs.showLibrary === true) { search = ''; render(); list?.scrollIntoView({ block: 'nearest' }); return; }
    drawer.hidden = !drawer.hidden; if (!drawer.hidden) renderLibrary(drawer);
  };
  async function inputName(title, initial) {
    const input = h('input.field', { value: initial, placeholder: 'Nom du projet', maxLength: 120, style: { width: '360px' } });
    const modal = KS.modal({ title, body: input, buttons: [{ label: 'Annuler', value: false }, { label: 'Enregistrer', primary: true, value: true }] });
    setTimeout(() => { input.focus(); input.select(); }, 0);
    return (await modal.done) ? input.value.trim() : null;
  }
  function canSwitch() {
    if (KS.studioApi?.isBusy() || S.tasks.some(t => t.phase === 'running')) throw new Error('Attendez la fin des tâches avant de changer de projet');
  }
  async function choose(p) {
    if (KS.ws.el.video?.ready) await KS.ws.request('video', 'save');
    if (KS.ws.el.wallpaper?.ready) await KS.ws.request('wallpaper', 'flush');
    if (KS.ws.el.video?.ready) await KS.ws.request('video', 'project', { project: p });
    S.project = p; S.selected = p.items[0]?.id || null;
    KS.prefs.suiteProject = p.id; KS.prefs.save();
    render(); KS.emit('suite-project', p); await S.home();
  }
  S.newProject = async () => {
    await S.ready; canSwitch(); const name = await inputName('Nouveau projet créatif', 'Mon projet');
    if (name) await S.run('Création du projet', async () => choose(await call('create', { name })));
  };
  S.chooseProject = async () => {
    await S.ready; const projects = await call('list');
    const body = h('div.suite-projectlist');
    for (const p of projects) body.append(ui.btn(p.name + ' · ' + p.count + ' média(s)', async () => {
      try { canSwitch(); modal.close(); await S.openProject(p.id); } catch (e) { if (!e.suiteShown) KS.toast(e.message, 'err'); }
    }, '.suite-projectchoice' + (p.id === S.project.id ? '.on' : ''), 'folder-open'));
    const modal = KS.modal({ title: 'Vos projets', body, width: 480, buttons: [{ label: 'Nouveau projet', value: 'new' }, { label: 'Fermer', value: false }] });
    if ((await modal.done) === 'new') await S.newProject();
  };
  S.openProject = async id => { await S.ready; canSwitch(); await S.run('Ouverture du projet', async () => choose(await call('get', { project: id }))); };
  S.rename = async () => { const name = await inputName('Renommer le projet', S.project.name); if (name) adopt(await call('rename', { name })); };
  S.checkMedia = async () => {
    const project = S.project.id;
    const missing = await call('mediaHealth', { project });
    if (!missing.length) { KS.toast('Tous les médias de la bibliothèque sont présents.', 'ok'); return; }
    const describe = list => h('ul', ...list.map(it => h('li', { text: it.name + (it.ambiguous ? ' · plusieurs fichiers possibles' : it.error ? ' · ' + it.error : '') })));
    const search = await KS.modal({ title: 'Médias manquants', body: describe(missing),
      buttons: [{ label: 'Fermer', value: false }, { label: 'Chercher dans un dossier…', value: true, primary: true }] }).done;
    if (!search) return;
    const directory = await N.suitePickFolder();
    if (!directory) return;
    const result = await call('relinkMedia', { project, directory });
    adopt(result.project);
    await KS.modal({ title: 'Recherche terminée', body: h('div', h('p', { text: result.restored.length + ' média(s) retrouvé(s).' }),
      result.unresolved.length ? describe(result.unresolved) : null), buttons: [{ label: 'Fermer', primary: true }] }).done;
  };
  S.import = async paths => {
    await S.ready; const project = S.project.id;
    const files = paths || await N.suitePick();
    for (const path of files) { const r = await call('import', { project, path, source: 'import' }); adopt(r.project); S.selected = r.item.id; }
    render();
  };
  S.capture = async (scope = 'document') => {
    KS.panels.defs.properties?.commitPending?.();
    await S.ready; const d = KS.state.doc; if (!d) throw new Error('Ouvrez une illustration dans Retouche');
    const project = S.project.id, known = captures.get(d), revision = d.revision;
    if (scope === 'document' && known?.project === project && known.revision === revision) return S.project.items.find(it => it.id === known.id);
    let canvas = U.copyCanvas(d.composite()), suffix = '';
    const snapshotPromise = scope === 'document' ? KS.io.writeKSP(d) : null;
    if (scope === 'selection') {
      const bounds = d.selection.bounds; if (!bounds) throw new Error('Sélectionnez une zone dans l’illustration');
      canvas = U.copyCanvas(canvas, bounds); const x = canvas.getContext('2d'); x.globalCompositeOperation = 'destination-in'; x.drawImage(d.selection.mask, bounds.x, bounds.y, bounds.w, bounds.h, 0, 0, bounds.w, bounds.h); suffix = ' — sélection';
    }
    const thumb = U.canvas(Math.max(1, Math.round(canvas.width * 320 / Math.max(canvas.width, canvas.height))), Math.max(1, Math.round(canvas.height * 320 / Math.max(canvas.width, canvas.height))));
    thumb.getContext('2d').drawImage(canvas, 0, 0, thumb.width, thumb.height);
    let data = new Uint8Array(await (await U.blobFromCanvas(canvas)).arrayBuffer());
    if (d.genInfo) data = KS.png.writeText(data, 'parameters', d.genInfo);
    if (d.kaneReference) data = KS.png.writeText(data, 'KaneReference', d.kaneReference);
    const snapshot = await snapshotPromise;
    const r = await call('capture', { project, name: d.name.replace(/\.[^.]+$/, '') + suffix + '.png', data, snapshot,
      thumb: new Uint8Array(await (await U.blobFromCanvas(thumb, 'image/jpeg', .8)).arrayBuffer()), source: 'edition', info: d.genInfo,
      parent: scope === 'document' && known?.project === project ? known.id : null });
    adopt(r.project); S.selected = r.item.id;
    if (scope === 'document') captures.set(d, { project, id: r.item.id, revision });
    return r.item;
  };
  S.collect = async items => {
    await S.ready; const project = S.project.id;
    await S.run('Archivage des générations', async () => {
      for (const it of items) {
        // le PNG de Forge tel quel (pas de second encodage, ses métadonnées gardées) ; sinon encodé depuis l'image
        const data = it.bytes || new Uint8Array(await (await U.blobFromCanvas(it.canvas)).arrayBuffer());
        const tagged = it.info && !KS.png.hasText(data, 'parameters') ? KS.png.writeText(data, 'parameters', it.info) : data;
        const r = await call('capture', { project, name: 'Création ' + new Date().toLocaleTimeString('fr-FR').replace(/:/g, '-') + '.png', data: tagged, source: 'studio', info: it.info }); adopt(r.project);
      }
    });
  };
  S.open = async it => {
    const path = it.snapshotPath || it.path;
    const existing = KS.state.docs.find(d => captures.get(d)?.id === it.id && captures.get(d)?.project === S.project.id && captures.get(d)?.revision === d.revision);
    await C.toggleStudio(false);
    if (existing) { KS.switchDoc(existing); return; }
    const f = await N.readFile(path); if (f.error) throw new Error(f.error);
    // Les instantanés sont immuables : enregistrer le document propose un fichier de travail distinct.
    const d = await KS.io.openEntry({ ...f, path: null });
    if (!d) throw new Error('Illustration illisible');
    d.name = it.name.replace(/\.[^.]+$/, '') + (it.snapshotPath ? '.ksp' : '.png'); d.genInfo = it.info || '';
    captures.set(d, { project: S.project.id, id: it.id, revision: d.revision });
  };
  S.toStudio = async (it, target) => {
    const f = await N.readFile(it.path); if (f.error) throw new Error(f.error);
    const canvas = await KS.io.canvasFromEntry(f); await KS.studioApi.sendCanvas(canvas, it.info || '', target);
  };
  S.addLayer = async it => {
    const d = KS.state.doc; if (!d) throw new Error('Ouvrez d’abord un document destinataire');
    const f = await N.readFile(it.path); if (f.error) throw new Error(f.error);
    const canvas = await KS.io.canvasFromEntry(f);
    if (!KS.state.docs.includes(d)) throw new Error('Le document destinataire a été fermé');
    await C.toggleStudio(false); KS.switchDoc(d);
    KS.io.placeCanvas(d, canvas, it.name.replace(/\.[^.]+$/, ''), canvas.width <= d.width && canvas.height <= d.height ? { x: Math.round((d.width - canvas.width) / 2), y: Math.round((d.height - canvas.height) / 2) } : null);
    drawer.hidden = true;
  };
  async function modalChoice(title, message, buttons) { return (await KS.modal({ title, body: h('p', { text: message }), buttons }).done); }
  S.importAnimation = async file => {
    await S.ready;
    if (!file) file = (await N.openDialog({ title:'Ouvrir une image dans KaneMotion', multi:false, filters:[{name:'Images',extensions:['png','jpg','jpeg','webp','bmp','gif','avif']}] }))?.[0];
    if (!file) return;
    if (file.error) throw new Error(file.error);
    if (!file.data || file.data.byteLength > 100 * 1024 * 1024) throw new Error('Choisissez une image de moins de 100 Mo');
    let canvas;
    try { canvas = await KS.io.canvasFromEntry(file); }
    catch { throw new Error('Cette image est illisible ou son format n’est pas pris en charge.'); }
    const data = new Uint8Array(await (await U.blobFromCanvas(canvas)).arrayBuffer());
    const r = await call('capture', { name:String(file.name || 'Image').replace(/\.[^.]+$/, '') + '.png', data, source:'wallpaper' });
    adopt(r.project); S.selected = r.item.id;
    return S.animate(r.item);
  };
  S.animate = async (it, psd = null) => {
    if (it.kind !== 'image') throw new Error('Choisissez une image pour l’animation');
    const project = S.project.id, linked = S.project.animation;
    // document en calques (découpe 4.0) : toujours une nouvelle animation, construite sur ses calques
    const decision = psd ? 'new' : linked ? await modalChoice('Animation du projet', 'Reprendre les zones existantes avec cette version, ou créer une autre animation ?',
      [{ label: 'Annuler', value: null }, { label: 'Nouvelle animation', value: 'new' }, { label: 'Mettre à jour la source', primary: true, value: 'update' }]) : 'new';
    if (!decision) return false;
    await KS.ws.ensure('wallpaper');
    const f = await N.readFile(it.path); if (f.error) throw new Error(f.error);
    let dossier;
    if (decision === 'update') {
      await KS.ws.request('wallpaper', 'flush'); const result = await N.weaUpdate(linked.dossier, f.data);
      if (!result.ok) throw new Error(result.error); dossier = linked.dossier;
    } else { const result = await N.weaNew(S.project.name, psd || f.data); if (!result.ok) throw new Error(result.error); dossier = result.dossier; }
    const p = await call('animation', { project, value: { dossier, item: it.id, updated: Date.now() } }); adopt(p);
    await KS.ws.request('wallpaper', 'open', { dossier });
    drawer.hidden = true; KS.toast(decision === 'update' ? 'Source mise à jour. Les zones sont conservées ; vérifiez-les avant de régénérer.' : 'Animation prête : peignez les zones à mettre en mouvement.', 'ok', 4500);
    return true;
  };
  S.animateFromStudio = async ({ blob, bytes, canvas, name, prompt, path: filePath } = {}) => {
    await S.ready;
    let data = null;
    if (bytes instanceof Uint8Array) data = bytes;
    else if (blob) data = new Uint8Array(await blob.arrayBuffer());
    else if (canvas) data = new Uint8Array(await (await U.blobFromCanvas(canvas)).arrayBuffer());
    else if (filePath) {
      const f = await N.readFile(filePath);
      if (f.error) throw new Error(f.error);
      data = new Uint8Array(f.data);
    }
    if (!data || !data.byteLength) throw new Error('Aucune image à animer dans KaneMotion');
    const title = String(name || (prompt ? String(prompt).split(/[,\n]/)[0].trim() : '') || S.project?.name || 'Illustration').slice(0, 80);
    // 1) Décharger Forge (libération VRAM)
    if (N.vramRelease) {
      const rel = await N.vramRelease().catch(() => null);
      if (rel?.kanemotion === 'busy') throw new Error('KaneMotion est occupé. Attendez la fin de sa tâche.');
    }
    // 2) Assurer KaneMotion
    await KS.ws.ensure('wallpaper');
    // 3) Envoyer le PNG via N.weaNew
    const created = await N.weaNew(title, data);
    if (!created?.ok) throw new Error(created?.error || 'Impossible de créer le projet KaneMotion');
    const dossier = created.dossier;
    if (S.project?.id) {
      try {
        const p = await call('animation', { project: S.project.id, value: { dossier, updated: Date.now() } });
        adopt(p);
      } catch { /* facultatif */ }
    }
    // 4) Basculer sur l'espace wallpaper et ouvrir le dossier dans KaneMotion
    KS.ws.go('wallpaper');
    await KS.ws.request('wallpaper', 'open', { dossier });
    drawer.hidden = true;
    KS.toast('Image envoyée dans KaneMotion.', 'ok', 4500);
    return { ok: true, dossier };
  };
  S.resumeAnimation = async () => {
    const link = S.project.animation; if (!link) return KS.ws.go('wallpaper');
    await KS.ws.ensure('wallpaper'); await KS.ws.request('wallpaper', 'open', { dossier: link.dossier });
  };
  S.openVideo = async () => { await S.ready; await KS.ws.ensure('video'); await KS.ws.request('video', 'project', { project: S.project }); };
  S.toVideo = async it => { await S.openVideo(); await KS.ws.request('video', 'add', { path: it.path }); drawer.hidden = true; KS.toast('Média ajouté au montage du projet.', 'ok'); };
  S.replaceVideo = async it => {
    await S.openVideo(); const state = await KS.ws.request('video', 'state');
    const options = state.media.filter(m => m.path !== it.path); if (!options.length) throw new Error('Le montage ne contient aucun autre média à remplacer');
    const select = ui.select(options.map(m => [m.path, m.name]), options[0].path);
    const ok = await KS.modal({ title: 'Mettre à jour un média du montage', body: h('div.form-col', h('p', { text: 'Les événements utilisant ce média garderont leurs coupes, effets et positions. Vérifiez la durée si la nouvelle vidéo est plus courte.' }), select),
      buttons: [{ label: 'Annuler', value: false }, { label: 'Remplacer', primary: true, value: true }] }).done;
    if (ok) { await KS.ws.request('video', 'replace', { previous: select.value, path: it.path }); drawer.hidden = true; }
  };
  S.toComfy = async it => {
    await KS.ws.ensure('comfyui'); const f = await N.readFile(it.path); if (f.error) throw new Error(f.error);
    const r = await N.comfyUpload(it.name, f.data); if (!r.ok) throw new Error(r.error);
    const result = await KS.ws.request('comfyui', 'image', { name: r.name });
    if (result?.nodes) {
      const select = ui.select(result.nodes.map(n => [n.id, n.title + ' · #' + n.id]), result.nodes[0].id);
      const ok = await KS.modal({ title: 'Choisir l’entrée du workflow', body: select, buttons: [{ label: 'Annuler', value: false }, { label: 'Utiliser cette entrée', primary: true, value: true }] }).done;
      if (!ok) return; await KS.ws.request('comfyui', 'image', { name: r.name, node: select.value });
    }
    drawer.hidden = true; KS.toast('Image placée dans l’entrée du workflow.', 'ok');
  };
  S.toLora = async it => {
    await KS.ws.ensure('lora');
    await KS.ws.request('lora', 'add-images', { paths: [it.path] });
    drawer.hidden = true;
    KS.toast('Image ajoutée au dataset actif de Lora Studio.', 'ok');
  };
  S.toKaneDlss = async it => {
    await KS.ws.ensure('kanedlss');
    await KS.ws.request('kanedlss', 'load-media', { path: it.path, kind: it.kind === 'video' ? 'video' : 'image' });
    drawer.hidden = true;
    KS.toast('Média chargé dans Kane DLSS.', 'ok');
  };
  S.loadWorkflow = async () => {
    const files = await N.openDialog({ filters: [{ name: 'Workflow ComfyUI', extensions: ['json'] }], multi: false }); if (!files.length) return;
    const workflow = JSON.parse(new TextDecoder().decode(files[0].data));
    await KS.ws.ensure('comfyui'); await KS.ws.request('comfyui', 'workflow', { workflow });
    KS.toast('Workflow chargé. Choisissez une image dans la bibliothèque pour son entrée.', 'ok', 4500);
  };
  S.checkWorkflow = async () => {
    await KS.ws.ensure('comfyui');
    const result = await KS.ws.request('comfyui', 'preflight');
    const body = result.issues.length ? h('ul', ...result.issues.map(text => h('li', { text })))
      : h('p', { text: 'Les nœuds et les modèles sélectionnés sont disponibles.' });
    await KS.modal({ title: 'Vérifier le workflow Vidéo IA', body, buttons: [{ label: 'Fermer', primary: true }] }).done;
  };
  S.collectOutputs = async id => {
    if (S.tasks.some(t => t.external === id && t.phase === 'running')) throw new Error('Attendez la fin du traitement avant de récupérer les résultats');
    const project = S.project.id;
    let outputs = await N.svcOutputs(id, 80);
    if (id === 'wallpaper' && S.project.animation) outputs = outputs.filter(it => it.path.split(/[\\/]/).includes(S.project.animation.dossier));
    const selected = new Set(), grid = h('div.suite-outputpick');
    for (const it of outputs) {
      const preview = it.video ? h('video', { src: mediaURL(it.path), preload: 'metadata', muted: true }) : h('img', { src: mediaURL(it.path), loading: 'lazy', alt: '' });
      const check = h('input', { type: 'checkbox' }); check.addEventListener('change', () => check.checked ? selected.add(it.path) : selected.delete(it.path));
      grid.append(h('label', check, preview, h('span', { text: it.name })));
    }
    if (!outputs.length) grid.append(h('p.note', { text: 'Aucun résultat disponible. Exportez une vidéo depuis KaneMotion ou exécutez votre workflow.' }));
    const ok = await KS.modal({ title: 'Ajouter des résultats au projet', width: 760, body: grid, buttons: [{ label: 'Annuler', value: false }, { label: 'Ajouter la sélection', primary: true, value: true }] }).done;
    if (!ok) return;
    for (const path of selected) { const r = await call('import', { project, path, source: id }); adopt(r.project); }
    await S.library();
  };
  function renderLibrary(container) {
    const input = h('input.field', { placeholder: 'Rechercher un média…', value: search, 'aria-label': 'Rechercher un média' });
    const type = ui.select([['all', 'Tous les médias'], ['image', 'Images'], ['video', 'Vidéos'], ['audio', 'Audio']], filter);
    const count = ui.select(COUNTS.map(([v, l]) => [String(v), v ? l + ' affichés' : 'Tout afficher']), String(+(KS.prefs.libraryCount ?? 48)));
    count.title = 'Nombre de médias montrés à l’ouverture (les plus récents d’abord)';
    count.classList.add('suite-count');
    const grid = h('div.suite-media-grid');
    const fill = () => {
      const all = S.project.items.filter(it => (filter === 'all' || it.kind === filter) && (it.name + ' ' + titleOf(it.source)).toLowerCase().includes(search.toLowerCase()));
      const items = all.slice(0, shown());
      grid.replaceChildren();
      for (const it of items) {
        const b = h('button.suite-media' + (it.id === S.selected ? '.selected' : ''), { 'data-item': it.id, title: it.name, 'aria-pressed': String(it.id === S.selected) });
        const preview = h('div.suite-media-preview');
        if (it.kind === 'image') preview.append(h('img', { src: mediaURL(it.thumbPath || it.path), loading: 'lazy', alt: '' }));
        else if (it.kind === 'video') preview.append(h('video', { src: mediaURL(it.path), preload: 'metadata', muted: true }));
        else preview.append(h('span', { text: '♫' }));
        preview.append(h('span.suite-badge', { text: it.snapshotPath ? 'Calques' : it.kind === 'video' ? 'Vidéo' : it.kind === 'audio' ? 'Audio' : 'Image' }));
        b.append(preview, h('b', { text: it.name }), h('small', { text: titleOf(it.source) + ' · v' + it.revision }));
        b.addEventListener('click', () => { S.selected = it.id; fill(); renderDetails(detail); });
        b.addEventListener('dblclick', () => S.run('Ouverture du média', () => it.kind === 'image' ? S.open(it) : S.toVideo(it)).catch(() => {}));
        grid.append(b);
      }
      if (all.length > items.length) {
        const rest = all.length - items.length, step = Math.min(rest, +(KS.prefs.libraryCount ?? 48) || 48);
        const more = h('div.suite-more', h('span', { text: items.length + ' sur ' + all.length + ' médias' }),
          ui.btn('Afficher ' + step + ' de plus', () => { extra += step; fill(); }, '.small'),
          ui.btn('Tout afficher', () => { extra = Infinity; fill(); }, '.small'));
        grid.append(more);
      }
      if (!items.length) grid.append(h('div.suite-library-empty', h('span', { html: KS.icon('image') }), h('b', { text: S.project.items.length ? 'Aucun média correspondant' : 'Votre projet commence ici' }), h('p', { text: 'Importez une image, créez-la dans le Studio ou capturez votre document avec ses calques.' })));
    };
    input.addEventListener('input', () => { search = input.value; fill(); });
    type.addEventListener('change', () => { filter = type.value; fill(); });
    count.addEventListener('change', () => { KS.prefs.libraryCount = +count.value; KS.prefs.save(); extra = 0; fill(); });
    const detail = h('aside.suite-detail');
    container.replaceChildren(h('div.suite-library-head', h('b', { text: 'Bibliothèque du projet' }), h('span', { text: S.project.items.length + ' média(s)' }), h('div.spacer'),
      action('Vérifier les médias…', S.checkMedia, '.small'),
      action('Importer…', () => S.import(), '.small', false, 'folder-open'), container === drawer ? ui.iconBtn('close', 'Fermer la bibliothèque', () => drawer.hidden = true) : null),
      h('div.suite-library-tools', input, type, count), h('div.suite-library-body', h('div.suite-media-scroll', grid), detail));
    fill(); renderDetails(detail);
  }
  function renderDetails(el) {
    const it = S.project.items.find(x => x.id === S.selected);
    if (!it) { el.replaceChildren(h('p.note', { text: 'Choisissez un média pour poursuivre sa création.' })); return; }
    const image = it.kind === 'image';
    el.replaceChildren(h('span.suite-eyebrow', { text: titleOf(it.source) + ' · version ' + it.revision }), h('h3', { text: it.name }),
      h('p.note', { text: (it.snapshotPath ? 'Document avec calques conservé · ' : '') + U.fmtBytes(it.size) + ' · ' + new Date(it.added).toLocaleDateString('fr-FR') }),
      action(it.snapshotPath ? 'Reprendre avec les calques' : 'Ouvrir dans Retouche', () => S.open(it), '.primary', !image, 'image'),
      action(KS.state.doc ? 'Ajouter en calque · ' + KS.state.doc.name : 'Ajouter en calque', () => S.addLayer(it), '.small', !image || !KS.state.doc, 'layers'),
      action('Animer cette image', () => S.animate(it), '', !image, 'sparkles'),
      action('Ajouter au montage', () => S.toVideo(it), '', false, 'play'),
      action('Mettre à jour un média du montage…', () => S.replaceVideo(it), '.small'),
      h('div.suite-detail-sep'),
      action('Transformer dans le Studio', () => S.toStudio(it, 'img2img'), '.small', !image),
      it.source === 'studio' && it.info ? action('Reprendre les réglages du Studio', () => KS.studioApi.restoreCreation(it.info), '.small') : null,
      action('Retoucher une zone', () => S.toStudio(it, 'inpaint'), '.small', !image),
      action('Faire une vidéo IA', () => S.toComfy(it), '.small', !image),
      action('Ajouter à Lora Studio', () => S.toLora(it), '.small', !image),
      action(image ? 'Animer dans Kane DLSS' : 'Améliorer dans Kane DLSS', () => S.toKaneDlss(it), '.small'),
      action('Afficher le fichier', () => N.showInFolder(it.path), '.small'));
    if (it.parent) { const parent = S.project.items.find(x => x.id === it.parent); if (parent) el.append(action('Voir la version précédente', () => { S.selected = parent.id; render(); }, '.small')); }
    if (it.info) el.append(h('details.suite-parameters', h('summary', { text: 'Paramètres de génération' }), h('pre', { text: it.info })));
    if (/\.png$/i.test(it.path) && it.size <= 30 * 1024 ** 2) {
      el.append(action('Lire la référence Web', async () => {
        const f = await N.readFile(it.path);
        if (f.error) throw new Error(f.error);
        const data = new Uint8Array(f.data);
        if (!KS.png.hasText(data, 'KaneReference')) { KS.toast('Ce PNG ne contient pas de référence Web.', 'info'); return; }
        const text = (await KS.png.readText(data)).KaneReference;
        if (!text || text.length > 5000) throw new Error('Référence Web illisible.');
        const ref = JSON.parse(text), url = new URL(ref.url);
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Adresse Web non reconnue.');
        await KS.modal({ title: 'Référence Web', body: h('div', h('p', { text: ref.titre || '' }),
          h('input.field', { value: url.href, readOnly: true, 'aria-label': 'Adresse de la page' })), buttons: [{ label: 'Fermer', primary: true }] }).done;
      }, '.small'));
    }
  }
  function render() {
    if (!home || !S.project) return;
    projectButton.textContent = S.project.name; projectButton.title = 'Changer de projet';
    const p = S.project;
    list = h('section.suite-library');
    const showLib = KS.prefs.showLibrary === true;
    list.hidden = !showLib;
    const mediaCount = (p.items || []).length;
    const metaBadges = [
      h('span.suite-meta-pill', { text: `${mediaCount} média${mediaCount > 1 ? 's' : ''}` }),
      p.animation ? h('span.suite-meta-pill.accent', { text: 'Animation liée : ' + p.animation.dossier }) : null,
      KS.state.doc ? h('span.suite-meta-pill.accent', { text: 'Document : ' + KS.state.doc.name }) : null,
    ].filter(Boolean);
    const stepBadge = id => {
      if (id === 'studio') return KS.engine?.ready() ? 'Moteur prêt' : '';
      if (id === 'edit') return KS.state.doc ? `${KS.state.doc.layers.length} calque${KS.state.doc.layers.length > 1 ? 's' : ''}` : '';
      if (id === 'wallpaper') return p.animation ? 'Liée au projet' : (KS.ws?.st?.wallpaper?.state === 'ready' ? 'Moteur prêt' : '');
      if (id === 'comfyui') return KS.ws?.st?.comfyui?.state === 'ready' ? 'Moteur prêt' : '';
      if (id === 'lora') return KS.ws?.el?.lora?.frame ? 'Ouvert' : '';
      if (id === 'kanedlss') return KS.ws?.el?.kanedlss?.frame ? 'Ouvert' : '';
      if (id === 'video') return KS.ws?.el?.video?.frame ? 'Ouvert' : '';
      return '';
    };
    home.replaceChildren(h('div.suite-home-scroll', h('section.suite-hero',
      h('div.suite-hero-copy',
        h('span.suite-eyebrow', { text: 'KANEAPP · SUITE CRÉATIVE' }),
        h('h1', { text: p.name }),
        h('p', { text: 'Générez, entraînez, retouchez, animez dans KaneMotion et montez — tout votre flux créatif unifié.' }),
        h('div.suite-hero-meta', ...metaBadges)),
      h('div.suite-project-actions',
        action('Nouveau document', () => KS.cmd.newDoc(), '.primary.small', false, 'file-plus'),
        action('Importer…', () => S.import(), '.small', false, 'import'),
        action('Changer de projet', () => S.chooseProject(), '.small', false, 'folder-open'),
        action('Renommer', () => S.rename(), '.small'),
        action('Dossier', () => N.openFolder(p.folder), '.small'))),
      h('div.suite-pipeline',
        pipeline('01', 'Studio IA', 'Générez des images haute définition avec vos modèles ANIMA et LoRA.', 'sparkles', () => C.openStudioTab('txt2img'), { space: 'studio', wide: true, badge: stepBadge('studio') }),
        pipeline('02', 'Retouche', 'Composez, découpez par IA, appliquez vos calques, masques et filtres.', 'image', () => C.toggleStudio(false), { space: 'edit', wide: true, badge: stepBadge('edit') }),
        pipeline('03', 'Lora Studio', 'Entraînez vos LoRA ANIMA et fusionnez checkpoints ou LoRA.', 'layers', () => KS.ws.go('lora'), { space: 'lora', badge: stepBadge('lora') }),
        pipeline('04', 'KaneMotion', p.animation ? 'Reprenez votre animation KaneMotion et ses exports.' : 'Donnez vie à une illustration en temps réel 60 i/s avec KaneMotion.', 'motion', () => S.resumeAnimation(), { space: 'wallpaper', badge: stepBadge('wallpaper') }),
        pipeline('05', 'Vidéo IA', 'Créez des séquences vidéo génératives avec ComfyUI et vos workflows.', 'film', () => KS.ws.go('comfyui'), { space: 'comfyui', badge: stepBadge('comfyui') }),
        pipeline('06', 'Kane DLSS', 'Générez en FL2VA (MiniMax H3), upscalez en 2K/4K Multi-Zones et fluidifiez en 60 i/s.', 'upscale', () => KS.ws.go('kanedlss'), { space: 'kanedlss', wide: true, badge: stepBadge('kanedlss') }),
        pipeline('07', 'Montage', 'Assemblez vos plans, effets, sous-titres et bande son avec rendu IA.', 'timeline', () => S.openVideo(), { space: 'video', wide: true, badge: stepBadge('video') })),
      list,
      h('footer.suite-home-footer',
        h('span', { text: 'Les médias importés et les générations du Studio sont archivés automatiquement dans ce projet.' }),
        h('div.suite-footer-actions',
          action('Bibliothèque', () => S.library(), '.small', false, 'folder'),
          action('Vérifier le workflow…', S.checkWorkflow, '.small')))));
    if (showLib) renderLibrary(list); // masquée par défaut : rien à préparer
    if (!drawer.hidden) renderLibrary(drawer);
    KS.ws?.sync(); renderTasks();
  }
  function pipeline(num, title, description, icon, fn, opts = {}) {
    const color = opts.space === 'kanedlss' ? '#29b6f6' : (KS.appearance?.color(opts.space) || 'var(--accent)');
    const b = h('button.suite-step' + (opts.wide ? '.wide' : ''), { 'data-space-card': opts.space || '' },
      h('span.suite-step-top',
        h('span.suite-step-ico', { html: KS.icon(icon) }),
        h('span.suite-step-right',
          opts.badge ? h('span.suite-step-badge', { text: opts.badge }) : null,
          h('span.suite-step-num', { text: num }))),
      h('b', { text: title }),
      h('small', { text: description }),
      h('span.suite-step-go', { 'aria-hidden': 'true', text: '→' }));
    b.style.setProperty('--step-accent', color);
    b.addEventListener('click', () => S.run(title, fn).catch(() => {}));
    return b;
  }
  S.rerender = () => { if (home && document.body.classList.contains('suite-home')) render(); };
  S.refresh = async () => { adopt(await call('get')); };
  let lastCount = KS.prefs.libraryCount;
  KS.on('prefs', () => { if (KS.prefs.libraryCount !== lastCount) { lastCount = KS.prefs.libraryCount; extra = 0; render(); } });
  KS.on('doc', d => { if (d && (document.body.classList.contains('suite-home') || KS.ws.cur)) C.toggleStudio(false); });
  KS.on('ui-ready', () => setTimeout(async () => {
    if (started) return; started = true;
    home = h('section#suite-home'); KS.$('#main').append(home);
    drawer = h('aside#suite-library-drawer', { hidden: true, 'aria-label': 'Bibliothèque du projet' }); document.body.append(drawer);
    projectButton = ui.btn('KaneApp', () => S.chooseProject(), '.suite-project-button', 'folder-open');
    taskButton = ui.btn('Activité', () => S.showTasks(), '.small.sb-activity');
    const sw = document.querySelector('.ws-switch');
    const projectTab = h('button.ws-btn', { 'data-v': 'project', text: 'Projet' }); projectTab.addEventListener('click', () => S.home()); sw.prepend(projectTab);
    document.querySelector('.ws-to-studio')?.remove();
    const captureButton = ui.btn('Capturer ▾', e => {
      const r = e.currentTarget.getBoundingClientRect(); ui.menu([
        { label: 'Document avec ses calques', disabled: !KS.state.doc, action: () => S.run('Capture du document', () => S.capture()).catch(() => {}) },
        { label: 'Sélection seule', disabled: !KS.state.doc?.selection.bounds, action: () => S.run('Capture de la sélection', () => S.capture('selection')).catch(() => {}) },
      ], r.left, r.bottom + 4);
    }, '.small.sb-capture');
    const SPACE_ICONS = { project: 'folder', edit: 'image', studio: 'sparkles', lora: 'layers', wallpaper: 'motion', comfyui: 'film', kanedlss: 'upscale', video: 'timeline' };
    const decorateNavButtons = () => {
      sw.querySelectorAll('.ws-btn[data-v]').forEach(btn => {
        if (btn.querySelector('.ws-ico')) return;
        const id = btn.dataset.v, label = btn.textContent;
        const ico = SPACE_ICONS[id];
        if (!ico) return;
        btn.replaceChildren(h('span.ws-ico', { 'aria-hidden': 'true', html: KS.icon(ico) }), h('span.ws-lbl', { text: label }));
      });
    };
    decorateNavButtons();
    setTimeout(decorateNavButtons, 60);
    // Navigation KaneApp : panneau dynamique par défaut (apparaît au survol du bord gauche ou du bouton KaneApp en haut, sinon masqué).
    if (!KS.prefs.navDynamicMigrated) {
      KS.prefs.navPinned = false;
      KS.prefs.navDynamicMigrated = true;
      KS.prefs.save();
    }
    const pinButton = ui.btn('', () => {
      cancelHoverTimers();
      KS.prefs.navPinned = !KS.prefs.navPinned;
      KS.prefs.save();
      KS.emit('prefs');
    }, '.small.kn-pin');
    const brand = KS.$('#titlebar .brand');
    const edge = h('div#kane-nav-edge', { 'aria-hidden': 'true' });
    nav = h('aside#kane-nav', { hidden: !KS.prefs.navPinned, 'aria-label': 'Navigation KaneApp' },
      h('div.kn-head', projectButton, pinButton),
      h('div.kn-title', { text: 'Espaces' }), sw,
      h('div.kn-title', { text: 'Projet' }),
      h('div.kn-actions', captureButton, ui.btn('Bibliothèque', () => S.library(), '.small.sb-library'), taskButton),
      h('div.kn-foot', ui.btn('Préférences', () => KS.dialogs.prefs(), '.small', 'settings')));
    document.body.append(edge, nav);
    const pinned = () => !!KS.prefs.navPinned;
    let hoverOpenTimer = null, hoverCloseTimer = null, openedByHoverAt = 0;
    const cancelHoverTimers = () => {
      clearTimeout(hoverOpenTimer); hoverOpenTimer = null;
      clearTimeout(hoverCloseTimer); hoverCloseTimer = null;
    };
    const layoutNav = () => {
      const open = !nav.hidden;
      const root = document.documentElement;
      const wasPinnedLayout = root.classList.contains('kn-pinned');
      const isPinnedLayout = open && pinned();
      root.classList.toggle('kn-pinned', isPinnedLayout);
      root.classList.toggle('kn-open', open);
      brand?.classList.toggle('kn-on', open);
      pinButton.textContent = pinned() ? 'Détacher' : 'Épingler';
      pinButton.title = pinned() ? 'Passer en mode dynamique (apparaît au survol du bord gauche ou de KaneApp)' : 'Garder le panneau affiché en permanence';
      if (wasPinnedLayout !== isPinnedLayout) {
        setTimeout(() => { window.dispatchEvent(new Event('resize')); try { KS.view.resize(); } catch { /* pas encore prêt */ } }, 0);
      }
    };
    const setNav = open => {
      if (!open) { cancelHoverTimers(); openedByHoverAt = 0; }
      else { clearTimeout(hoverCloseTimer); hoverCloseTimer = null; }
      nav.hidden = !open;
      layoutNav();
    };
    KS.nav = { open: () => setNav(true), close: () => setNav(false), toggle: () => setNav(nav.hidden) };
    // Ouverture/fermeture dynamique au survol du bord gauche ou du bouton KaneApp en haut à gauche
    let menuFromNav = false;
    const canAutoOpen = e => !pinned() && !KS.modalOpen() && !document.body.classList.contains('screen-full') && !(e && e.buttons);
    const scheduleOpen = (delay, e) => {
      if (!canAutoOpen(e)) return;
      clearTimeout(hoverCloseTimer); hoverCloseTimer = null;
      if (!nav.hidden) return;
      clearTimeout(hoverOpenTimer);
      hoverOpenTimer = setTimeout(() => {
        hoverOpenTimer = null;
        if (!canAutoOpen()) return;
        openedByHoverAt = Date.now();
        setNav(true);
      }, delay);
    };
    const scheduleClose = (delay = 220) => {
      clearTimeout(hoverOpenTimer); hoverOpenTimer = null;
      if (pinned() || nav.hidden || menuFromNav) return;
      clearTimeout(hoverCloseTimer);
      hoverCloseTimer = setTimeout(() => {
        hoverCloseTimer = null;
        if (pinned() || menuFromNav) return;
        if (nav.matches(':hover') || brand?.matches(':hover') || edge.matches(':hover')) return;
        setNav(false);
      }, delay);
    };
    edge.addEventListener('pointerenter', e => scheduleOpen(80, e));
    edge.addEventListener('pointermove', e => { if (nav.hidden && !hoverOpenTimer) scheduleOpen(80, e); });
    edge.addEventListener('pointerleave', () => { clearTimeout(hoverOpenTimer); hoverOpenTimer = null; if (!nav.hidden) scheduleClose(220); });
    nav.addEventListener('pointerenter', () => { clearTimeout(hoverCloseTimer); hoverCloseTimer = null; });
    nav.addEventListener('pointerleave', () => scheduleClose(220));
    document.addEventListener('pointerleave', () => scheduleClose(180));
    window.addEventListener('blur', () => { if (!pinned() && !menuFromNav && !nav.hidden) setNav(false); });
    if (brand) {
      brand.classList.add('kn-brand');
      brand.setAttribute('role', 'button');
      brand.tabIndex = 0;
      brand.title = 'KaneApp : survoler ou cliquer pour afficher les espaces et le projet';
      if (!brand.querySelector('.kn-current')) {
        brand.append(h('span.kn-current',
          h('i.kn-dot', { 'aria-hidden': 'true' }),
          h('span.kn-cur-label', { text: KS.appearance?.shortLabels?.[KS.appearance.active] || 'Projet' }),
          h('span.kn-caret', { 'aria-hidden': 'true', text: '▾' })));
      }
      brand.addEventListener('pointerenter', e => scheduleOpen(65, e));
      brand.addEventListener('pointerleave', () => scheduleClose(220));
      brand.addEventListener('click', () => {
        cancelHoverTimers();
        if (!nav.hidden && !pinned() && Date.now() - openedByHoverAt < 450) { openedByHoverAt = 0; return; }
        KS.nav.toggle();
      });
      brand.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); KS.nav.toggle(); } });
    }
    // Le panneau se ferme tout de suite (avant le travail lourd d'un espace qui se charge), puis la commande choisie est lancée à l'image suivante.
    const passing = new WeakSet();
    // Un menu ouvert depuis le panneau (clic droit sur un espace, Capturer) passe au-dessus ; le panneau se referme avec lui.
    nav.addEventListener('contextmenu', () => { menuFromNav = true; clearTimeout(hoverCloseTimer); hoverCloseTimer = null; });
    KS.on('menus-closed', () => { if (menuFromNav) { menuFromNav = false; if (!pinned()) setTimeout(() => setNav(false), 0); } });
    nav.addEventListener('click', e => {
      const target = e.target.closest('.ws-btn, .kn-actions .btn, .suite-project-button');
      if (!target || pinned()) return;
      if (passing.delete(target)) return;
      // Capturer ouvre un menu placé sous le bouton : le panneau reste jusqu'à la fermeture de ce menu.
      if (target.matches('.sb-capture')) { setTimeout(() => { menuFromNav = true; clearTimeout(hoverCloseTimer); hoverCloseTimer = null; }, 0); return; }
      e.stopPropagation(); e.preventDefault();
      setNav(false);
      requestAnimationFrame(() => setTimeout(() => { passing.add(target); target.click(); }, 0));
    }, true);
    document.addEventListener('pointerdown', e => { if (!nav.hidden && !pinned() && !nav.contains(e.target) && !e.target.closest('.brand, .menu, .modal-back')) setNav(false); }, true);
    KS.on('prefs', () => { if (pinned() && nav.hidden) setNav(true); else layoutNav(); });
    setNav(pinned());
    const themeObserver = new MutationObserver(() => { for (const id in KS.ws.el) KS.ws.theme(id); });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !KS.modalOpen()) { drawer.hidden = true; if (!KS.prefs.navPinned) KS.nav?.close(); } });
    drawer.addEventListener('keydown', e => { if (e.target.matches('input,select')) e.stopPropagation(); });
    try {
      const projects = await call('list'); const current = projects.find(p => p.id === KS.prefs.suiteProject) || projects[0];
      S.project = current ? await call('get', { project: current.id }) : await call('create', { name: 'KaneApp' });
      if (S.project.name === 'Mon atelier') S.project = await call('rename', { name: 'KaneApp' });
      KS.prefs.suiteProject = S.project.id; KS.prefs.save(); S.selected = S.project.items[0]?.id;
      render(); resolveReady();
      if (!KS.state.doc && !KS.studio?.on && (KS.prefs.startPage || 'project') === 'project') await S.home();
    } catch (err) { resolveReady(); KS.toast('Projet indisponible : ' + err.message, 'err', 8000); }
  }, 0));
})();
