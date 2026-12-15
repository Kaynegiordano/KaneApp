// Gestes et raccourcis « à la Photoshop » de Retouche, avec de vrais événements souris et clavier (fenêtre hors écran).
// Lancer : node_modules/electron/dist/electron.exe tools/test-retouche.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanevas-retouche-'));
app.setPath('userData', path.join(tmp, 'profile'));
const preload = path.join(tmp, 'preload.cjs');
fs.writeFileSync(preload, `
localStorage.setItem('kanevas.prefs', JSON.stringify({ kanevasPalette: true, startPage: 'edit' }));
window.ksNative = { setTitle() {}, setTitleBar() {}, setZoom() {}, onCloseRequest() {}, onOpenPath() {}, onEngine() {}, getPending: async () => [],
  engineStatus: async () => ({ state: 'off', tail: [] }), forgeStatus: async () => ({ ok: false }), gpuMemory: async () => ({ ok: false }) };
`);
setTimeout(() => { console.log('ABANDON : plus de 120 s'); app.exit(2); }, 120000);
let fails = 0;
const check = (ok, msg) => { console.log((ok ? 'OK ' : 'ÉCHEC ') + msg); if (!ok) fails++; };

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1400, height: 900, useContentSize: true, webPreferences: { preload, contextIsolation: false, sandbox: false, backgroundThrottling: false, offscreen: true } });
  const errors = [], wrfWarnings = [];
  win.webContents.on('console-message', d => {
    if (d.level === 'error') errors.push(d.message);
    if (/willReadFrequently/i.test(d.message)) wrfWarnings.push(d.message);
  });
  await win.loadFile(path.join(__dirname, '../app/index.html'));
  const js = s => win.webContents.executeJavaScript(s);
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const send = ev => win.webContents.sendInputEvent(ev);
  const key = async (keyCode, type = 'both', modifiers = []) => {
    if (type !== 'up') send({ type: 'keyDown', keyCode, modifiers });
    if (type === 'both') await pause(20);
    if (type !== 'down') send({ type: 'keyUp', keyCode, modifiers });
    await pause(40);
  };
  // glisser réel : bouton, touches tenues, trajet en quelques pas
  const drag = async (x0, y0, x1, y1, { button = 'left', modifiers = [], steps = 6, hold } = {}) => {
    send({ type: 'mouseMove', x: x0, y: y0, modifiers });
    send({ type: 'mouseDown', x: x0, y: y0, button, clickCount: 1, modifiers }); await pause(30);
    for (let i = 1; i <= steps; i++) { send({ type: 'mouseMove', x: Math.round(x0 + (x1 - x0) * i / steps), y: Math.round(y0 + (y1 - y0) * i / steps), button, modifiers }); await pause(15); }
    if (hold) await hold();
    send({ type: 'mouseUp', x: x1, y: y1, button, clickCount: 1, modifiers }); await pause(60);
  };
  try {
    await js(`new Promise(r => { const t = () => KS.tools && KS.tools.byId && KS.tools.byId.brush ? r() : setTimeout(t, 50); t(); })`);
    await js(`(async () => {
      if (KS.studio && KS.studio.on) await KS.cmd.toggleStudio(false);
      KS.suite?.hideHome?.();
      KS.addDoc(KS.createDoc({ name: 'Gestes', width: 800, height: 600, background: 'white' }));
      await new Promise(r => setTimeout(r, 300));
      KS.view.setZoom(1); KS.view.center();
      KS.setFG({ r: 200, g: 30, b: 40 }); KS.cmd.fillFG();
      KS.resetColors(); KS.tools.select('brush');
      Object.assign(KS.tools.byId.brush.o, { size: 30, hardness: 80, opacity: 100, flow: 100 });
    })()`);
    await pause(300);
    // centre de la zone de travail, en coordonnées de la fenêtre
    const c = await js(`(() => { const r = KS.view.canvas.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    const st = () => js(`({ tool: KS.tools.current.id, size: KS.tools.byId.brush.o.size, hard: KS.tools.byId.brush.o.hardness, op: KS.tools.byId.brush.o.opacity, flow: KS.tools.byId.brush.o.flow,
      fg: KS.util.hex(KS.state.fg), hist: KS.state.doc.history.items.length, gesture: KS.tools.brushGesture.active })`);

    // 1. Alt + clic gauche glissé : taille / dureté, sans peindre ni changer la couleur
    let a = await st();
    await drag(c.x, c.y, c.x + 120, c.y + 40, { modifiers: ['alt'] });
    let b = await st();
    check(b.size > a.size + 50 && b.hard > a.hard && b.fg === a.fg && b.hist === a.hist && !b.gesture, `Alt + clic gauche glissé : taille ${a.size} → ${b.size} px, dureté ${a.hard} → ${b.hard} %, couleur et document intacts`);
    // 2. Alt + clic simple : pipette
    send({ type: 'mouseMove', x: c.x + 5, y: c.y + 5, modifiers: ['alt'] });
    send({ type: 'mouseDown', x: c.x + 5, y: c.y + 5, button: 'left', clickCount: 1, modifiers: ['alt'] }); await pause(30);
    send({ type: 'mouseUp', x: c.x + 5, y: c.y + 5, button: 'left', clickCount: 1, modifiers: ['alt'] }); await pause(60);
    b = await st();
    check(b.fg === '#c81e28' && b.tool === 'brush', 'Alt + clic sans bouger : pipette (' + b.fg + '), le pinceau reste l’outil');
    // 3. Alt + clic droit glissé (Photoshop) : toujours la taille
    a = await st();
    await drag(c.x, c.y, c.x - 80, c.y, { button: 'right', modifiers: ['alt'] });
    b = await st();
    check(b.size < a.size && b.hist === a.hist, `Alt + clic droit glissé : taille ${a.size} → ${b.size} px`);
    check(!(await js(`!!document.querySelector('.menu')`)), 'Pas de menu contextuel après le geste');
    // 4. Ctrl + Alt + clic droit glissé : opacité / flux
    a = await st();
    await drag(c.x, c.y, c.x - 100, c.y + 60, { button: 'right', modifiers: ['control', 'alt'] });
    b = await st();
    check(b.op < a.op && b.flow < a.flow && b.size === a.size, `Ctrl + Alt + clic droit glissé : opacité ${a.op} → ${b.op} %, flux ${a.flow} → ${b.flow} %`);
    // 5. Maj + Alt + clic droit : couleur au curseur ; Échap rend la couleur d'avant
    a = await st();
    await drag(c.x, c.y, c.x - 60, c.y - 70, { button: 'right', modifiers: ['shift', 'alt'] });
    b = await st();
    check(b.fg !== a.fg && b.hist === a.hist, `Maj + Alt + clic droit glissé : nouvelle couleur ${a.fg} → ${b.fg}`);
    let seen = false;
    await drag(c.x, c.y, c.x + 40, c.y + 50, { button: 'right', modifiers: ['shift', 'alt'], hold: async () => { seen = (await st()).fg !== b.fg; send({ type: 'keyDown', keyCode: 'Escape', modifiers: ['shift', 'alt'] }); await pause(40); } });
    check(seen && (await st()).fg === b.fg, 'La couleur change en direct, Échap la rend');
    // 6. Opacité à deux chiffres
    await key('4'); await key('5');
    check((await st()).op === 45, 'Taper 4 puis 5 : opacité 45 %');
    await pause(800); await key('7');
    check((await st()).op === 70, 'Un seul chiffre : 70 %');
    // 7. [ ] : la taille change et une bulle l'annonce près du curseur
    a = await st(); await key(']');
    check((await st()).size > a.size && await js(`!!document.querySelector('.brush-hud.flash') && document.querySelector('.brush-hud.flash').textContent.startsWith('Taille')`), '] agrandit le pinceau, bulle « Taille » près du curseur');
    // 8. Outil à ressort : E maintenu + tracé → retour au pinceau ; E bref → gomme gardée
    a = await st();
    await key('E', 'down'); await pause(60);
    check((await st()).tool === 'eraser', 'E maintenu : gomme');
    await drag(c.x - 100, c.y - 100, c.x + 50, c.y - 100);
    await key('E', 'up');
    b = await st();
    check(b.tool === 'brush' && b.hist === a.hist + 1, 'Tracé à la gomme puis E relâché : retour au pinceau (le tracé est bien fait)');
    await key('E');
    check((await st()).tool === 'eraser', 'Appui bref sur E : la gomme reste choisie');
    await js(`KS.tools.select('brush')`);
    // 9. Calques : Alt + [ / ], Maj + / −
    await js(`(() => { KS.cmd.newLayer(); KS.cmd.newLayer(); })()`); await pause(100);
    const layer = () => js(`({ i: KS.state.doc.layers.indexOf(KS.state.doc.active), n: KS.state.doc.layers.length, blend: KS.state.doc.active.blend || 'normal' })`);
    a = await layer();
    await key('[', 'both', ['alt']);
    b = await layer();
    check(b.i === a.i - 1, `Alt + [ : calque du dessous (${a.i} → ${b.i})`);
    await key(']', 'both', ['alt', 'shift']);
    check((await layer()).i === a.n - 1, 'Alt + Maj + ] : calque tout en haut');
    const bmode = () => js(`KS.tools.byId.brush.o.blend || 'normal'`);
    const bm0 = await bmode();
    await key('Plus', 'both', ['shift']);
    const bm1 = await bmode();
    check(bm0 === 'normal' && bm1 !== 'normal', `Maj + + (pinceau) : mode de fusion du pinceau (${bm0} → ${bm1})`);
    await key('numsub', 'both', ['shift']);
    check((await bmode()) === 'normal', 'Maj + − (pinceau) : retour au mode Normal');
    await js(`KS.tools.select('move')`); await pause(40);
    a = await layer();
    await key('Plus', 'both', ['shift']);
    b = await layer();
    check(a.blend === 'normal' && b.blend !== 'normal', `Maj + + (déplacement) : mode de fusion du calque (${a.blend} → ${b.blend})`);
    await key('numsub', 'both', ['shift']);
    check((await layer()).blend === 'normal', 'Maj + − (déplacement) : retour au mode précédent');
    await js(`KS.tools.select('brush')`);
    // 10. Vue d'ensemble : zoom 400 %, H maintenu + clic glissé, relâcher → même zoom, autre endroit, retour au pinceau
    await js(`KS.view.setZoom(4); KS.tools.select('brush')`);
    const v0 = await js(`({ z: KS.view.zoom, ox: KS.view.ox, oy: KS.view.oy })`);
    await key('H', 'down'); await pause(60);
    let zoomDuring = 0;
    await drag(c.x, c.y, c.x + 200, c.y + 120, { hold: async () => { zoomDuring = await js('KS.view.zoom'); } });
    await key('H', 'up');
    const v1 = await js(`({ z: KS.view.zoom, ox: KS.view.ox, oy: KS.view.oy, tool: KS.tools.current.id })`);
    check(zoomDuring < v0.z / 2 && v1.z === v0.z && (v1.ox !== v0.ox || v1.oy !== v0.oy) && v1.tool === 'brush', `Vue d’ensemble : zoom ${v0.z} → ${zoomDuring.toFixed(2)} pendant l’appui → ${v1.z}, vue déplacée, retour au pinceau`);
    // 11. Tous les outils qui ont une taille : Alt + clic gauche glissé et Alt + clic droit glissé
    await js(`KS.view.setZoom(1); KS.view.center()`); await pause(100);
    const ids = await js(`Object.values(KS.tools.byId).filter(t => KS.tools.brushGesture.sizeable(t) && !t.hidden).map(t => t.id)`);
    check(['eraser', 'remove', 'clone', 'heal-spot', 'dodge', 'blur', 'adjust-brush'].every(id => ids.includes(id)), 'Outils à taille reconnus : ' + ids.join(', '));
    for (const id of ids) {
      const size = () => js(`KS.tools.byId[${JSON.stringify(id)}].o.size`);
      await js(`KS.tools.select(${JSON.stringify(id)}); KS.tools.byId[${JSON.stringify(id)}].o.size = 40`); await pause(40);
      const h0 = await js('KS.state.doc.history.items.length'), altPaints = await js(`!!KS.tools.byId[${JSON.stringify(id)}].altPaints`);
      await drag(c.x, c.y, c.x - 30, c.y, { button: 'right', modifiers: ['alt'] });
      const sRight = await size();
      await js(`KS.tools.byId[${JSON.stringify(id)}].o.size = 40`);
      let sLeft = 40;
      if (!altPaints) { await drag(c.x, c.y, c.x + 60, c.y, { modifiers: ['alt'] }); sLeft = await size(); }
      const h1 = await js('KS.state.doc.history.items.length');
      check(sRight < 40 && (altPaints || sLeft > 40) && h1 === h0, `${id} : Alt + clic droit glissé 40 → ${sRight} px` + (altPaints ? ' (Alt + clic gauche garde son rôle : peindre en retirant)' : `, Alt + clic gauche glissé 40 → ${sLeft} px`) + ', document intact');
    }
    await js(`KS.tools.select('clone'); KS.tools.byId.clone.src = null`);
    send({ type: 'mouseMove', x: c.x, y: c.y, modifiers: ['alt'] });
    send({ type: 'mouseDown', x: c.x, y: c.y, button: 'left', clickCount: 1, modifiers: ['alt'] }); await pause(30);
    send({ type: 'mouseUp', x: c.x, y: c.y, button: 'left', clickCount: 1, modifiers: ['alt'] }); await pause(60);
    check(await js(`!!KS.tools.byId.clone.src`), 'Tampon : Alt + clic sans bouger définit toujours la source');
    // 12. Clic droit avec un pinceau : sélecteur de forme ; « Autres actions… » ouvre le menu habituel
    await js(`KS.tools.select('eraser'); Object.assign(KS.tools.byId.eraser.o, { size: 40, hardness: 70 })`); await pause(40);
    send({ type: 'mouseMove', x: c.x, y: c.y }); send({ type: 'mouseDown', x: c.x, y: c.y, button: 'right', clickCount: 1 }); await pause(20);
    send({ type: 'mouseUp', x: c.x, y: c.y, button: 'right', clickCount: 1 }); await pause(120);
    check(await js(`!!document.querySelector('.brush-picker') && !document.querySelector('.menu')`), 'Clic droit avec la gomme : sélecteur de forme (pas le menu)');
    await js(`document.querySelector('.brush-picker [data-h="0"]').click(); document.querySelector('.brush-picker [data-s="100"]').click()`);
    check(await js(`KS.tools.byId.eraser.o.hardness === 0 && KS.tools.byId.eraser.o.size === 100 && document.querySelector('.brush-picker [data-s="100"]').classList.contains('on')`), 'Forme « rond doux » et taille 100 px choisies d’un clic');
    await key('Escape');
    check(await js(`!document.querySelector('.brush-picker')`), 'Échap ferme le sélecteur de forme');
    send({ type: 'mouseDown', x: c.x, y: c.y, button: 'right', clickCount: 1 }); await pause(20); send({ type: 'mouseUp', x: c.x, y: c.y, button: 'right', clickCount: 1 }); await pause(120);
    await js(`[...document.querySelectorAll('.brush-picker button')].find(b => b.textContent.startsWith('Autres actions')).click()`); await pause(80);
    check(await js(`!document.querySelector('.brush-picker') && !!document.querySelector('.menu')`), '« Autres actions… » ouvre le menu contextuel habituel');
    await key('Escape'); await js(`KS.ui.closeMenus?.()`);
    // 13. Chiffres avec l'outil de déplacement : opacité du calque (deux chiffres = valeur exacte)
    await js(`KS.tools.select('move')`); await pause(40);
    await key('3'); await key('5');
    check(await js(`Math.round(KS.state.doc.active.opacity * 100) === 35`), 'Déplacement + 3 puis 5 : opacité du calque 35 %');
    await key('0', 'both', ['control']); await pause(50);
    await js(`KS.state.doc.history.undo(); KS.emit('layers', KS.state.doc)`);
    check(await js(`Math.round(KS.state.doc.active.opacity * 100) === 30`), 'Ctrl+Z annule le dernier réglage d’opacité (35 → 30)');
    // 14. Ctrl+H : extras masqués
    await key('H', 'both', ['control']);
    check(await js('KS.view.hideExtras === true'), 'Ctrl+H masque les extras');
    await key('H', 'both', ['control']);
    check(await js('!KS.view.hideExtras'), 'Ctrl+H les réaffiche');
    // 15. Alt + clic sur la vignette d'un masque : le masque seul
    await js(`(() => { const d = KS.state.doc; d.active.addMask(d, 'reveal'); KS.emit('layers', d); })()`); await pause(150);
    const mt = await js(`(() => { const r = document.querySelector('.layer-row.active .thumb + .thumb, .layer.active .thumb:nth-of-type(2)')?.getBoundingClientRect() || [...document.querySelectorAll('[data-tip^="Masque"]')][0]?.getBoundingClientRect(); return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null; })()`);
    if (mt) {
      send({ type: 'mouseMove', x: mt.x, y: mt.y, modifiers: ['alt'] }); send({ type: 'mouseDown', x: mt.x, y: mt.y, button: 'left', clickCount: 1, modifiers: ['alt'] }); await pause(20);
      send({ type: 'mouseUp', x: mt.x, y: mt.y, button: 'left', clickCount: 1, modifiers: ['alt'] }); await pause(120);
    }
    const px = async () => js(`(() => { const d = KS.util.getData(KS.view.canvas, { x: Math.round(KS.view.canvas.width / 2), y: Math.round(KS.view.canvas.height / 2), w: 1, h: 1 }).data; return [d[0], d[1], d[2]].join(','); })()`);
    const shown = await js('KS.state.doc.maskView === KS.state.doc.active');
    await js('KS.view.render()'); const pxMask = await px();
    check(!!mt && shown && pxMask === '255,255,255', 'Alt + clic sur la vignette du masque : masque seul à l’écran (pixel ' + pxMask + ')');
    await js(`KS.cmd.viewMask(KS.state.doc.active); KS.view.render()`);
    check(!(await js('KS.state.doc.maskView')) && (await px()) !== '255,255,255', 'Encore une fois : retour à l’image');
    // 16. Maj+Tab, F, double-clic sur la main
    await key('Tab', 'both', ['shift']);
    check(await js(`document.body.classList.contains('no-dock') && getComputedStyle(document.querySelector('#dock')).display === 'none' && getComputedStyle(document.querySelector('#toolbar')).display !== 'none'`), 'Maj+Tab masque les panneaux de droite, garde les outils');
    await key('Tab', 'both', ['shift']);
    await key('F'); await key('F');
    check(await js(`KS.state.screenMode === 2 && document.body.classList.contains('screen-full')`), 'F, F : plein écran, image seule');
    // dans ce test le plein écran est celui du navigateur, qui garde Échap pour lui : on envoie Échap à la page (dans KaneApp, plein écran Electron, la vraie touche arrive)
    await js(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`);
    check(await js(`!KS.state.screenMode && !document.body.classList.contains('screen-full')`), 'Échap : retour au mode standard');
    await pause(150);
    await js(`KS.view.setZoom(3)`);
    const hb = await js(`(() => { const r = document.querySelector('.tool-btn[data-group="hand"]')?.getBoundingClientRect(); return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null; })()`);
    if (hb) { send({ type: 'mouseMove', x: hb.x, y: hb.y }); for (const n of [1, 2]) { send({ type: 'mouseDown', x: hb.x, y: hb.y, button: 'left', clickCount: n }); send({ type: 'mouseUp', x: hb.x, y: hb.y, button: 'left', clickCount: n }); } await pause(100); }
    check(!!hb && await js('KS.view.zoom < 3'), 'Double-clic sur la main : taille écran ' + JSON.stringify(hb) + ' ' + await js('KS.view.zoom'));
    // 17. Peinture réelle au pinceau et non-régression des correctifs Retouche
    await js(`(() => {
      const d = KS.createDoc({ name: 'TestPinceau', width: 400, height: 300, background: 'white' });
      KS.addDoc(d); KS.view.setZoom(1); KS.view.center();
      KS.setFG({ r: 220, g: 20, b: 30 });
      KS.tools.select('brush');
      Object.assign(KS.tools.byId.brush.o, { size: 24, hardness: 100, opacity: 100, flow: 100, smoothing: 15, spacing: 8, blend: 'normal', pressureSize: true, pressureOpacity: false });
    })()`);
    await pause(120);
    const c2 = await js(`(() => { const r = KS.view.canvas.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    // 17a. Tracé réel à la souris + annulation/rétablissement
    await drag(c2.x - 60, c2.y, c2.x + 60, c2.y, { steps: 10 });
    const painted = await js(`(() => {
      const d = KS.state.doc, L = d.active;
      const p = KS.util.getData(L.canvas, { x: 200, y: 150, w: 1, h: 1 }).data;
      return { r: p[0], g: p[1], b: p[2], a: p[3], hist: d.history.items.length };
    })()`);
    check(painted.r > 200 && painted.g < 40 && painted.b < 50 && painted.a === 255, `Pinceau (tracé réel) : pixel peint (${painted.r},${painted.g},${painted.b})`);
    await js(`KS.state.doc.history.undo()`);
    const undone = await js(`(() => { const p = KS.util.getData(KS.state.doc.active.canvas, { x: 200, y: 150, w: 1, h: 1 }).data; return p[0] === 255 && p[1] === 255 && p[2] === 255; })()`);
    check(undone, 'Pinceau : Ctrl+Z annule le tracé');
    // 17b. Double-0 ne doit jamais mettre l'opacité du pinceau à 0 %
    await key('0'); await key('0');
    check(await js(`KS.tools.byId.brush.o.opacity === 100`), 'Double-0 au pinceau : opacité maintenue à 100 % (jamais 0 %)');
    // 17c. Baisse de pression avec dist=0 (ex. stylet / lissage) : pas de NaN, tracé bien validé
    const penOk = await js(`(() => {
      const d = KS.state.doc, L = d.active, b = KS.tools.byId.brush;
      b.down({ x: 80, y: 80, pressure: 0.9, shift: false, alt: false, ctrl: false }, d);
      b.move({ x: 81, y: 80, pressure: 0.9, shift: false, alt: false, ctrl: false }, d);
      b.move({ x: 81, y: 80, pressure: 0.1, shift: false, alt: false, ctrl: false }, d);
      const validRect = b.stroke && b.stroke.rect && Number.isFinite(b.stroke.rect.x) && Number.isFinite(b.stroke.rect.w);
      b.up({ x: 81, y: 80, pressure: 0.1, shift: false, alt: false, ctrl: false }, d);
      const p = KS.util.getData(L.canvas, { x: 80, y: 80, w: 1, h: 1 }).data;
      return validRect && p[0] > 180 && p[1] < 80;
    })()`);
    check(penOk, 'Pinceau (baisse de pression à dist=0) : aucun NaN, pixels bien validés');
    // 17d. Mode de fusion du pinceau (Produit) + verrouillage transparence
    const blendOk = await js(`(() => {
      const d = KS.state.doc;
      const L = new KS.Layer({ name: 'BlendTest', w: d.width, h: d.height });
      L.ctx.fillStyle = '#00ff00'; L.ctx.fillRect(100, 100, 80, 80);
      L.lockAlpha = true;
      d.addLayer(L);
      KS.setFG({ r: 255, g: 0, b: 0 });
      const b = KS.tools.byId.brush;
      b.o.blend = 'multiply'; b.o.size = 40; b.o.hardness = 100; b.o.opacity = 100; b.o.flow = 100;
      b.down({ x: 100, y: 140, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      b.up({ x: 100, y: 140, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      b.o.blend = 'normal';
      const inside = KS.util.getData(L.canvas, { x: 110, y: 140, w: 1, h: 1 }).data;
      const outside = KS.util.getData(L.canvas, { x: 90, y: 140, w: 1, h: 1 }).data;
      return inside[0] < 10 && inside[1] < 10 && inside[2] < 10 && inside[3] === 255 && outside[3] === 0;
    })()`);
    check(blendOk, 'Pinceau : mode de fusion Produit + verrouillage de la transparence');
    // 17e. Trait hors sélection active : avertissement sans entrée vide dans l'historique
    const outSelOk = await js(`(() => {
      const d = KS.state.doc, L = d.layers[0]; d.setActive(L);
      d.selection.rect({ x: 10, y: 10, w: 30, h: 30 }, 'new', 0);
      const h0 = d.history.items.length, b = KS.tools.byId.brush;
      b.down({ x: 300, y: 200, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      b.up({ x: 300, y: 200, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      d.selection.clear();
      return d.history.items.length === h0;
    })()`);
    check(outSelOk, 'Pinceau hors sélection : aucune entrée fantôme ajoutée à l’historique');
    // 17f. Calque dans un groupe masqué ou à opacité 0 % : blocage explicite
    const blockedOk = await js(`(() => {
      const d = KS.state.doc, L = d.layers[0];
      L.opacity = 0;
      const r0 = KS.tools.pixelLayer(d, { quiet: true });
      L.opacity = 1;
      const G = new KS.Layer({ name: 'Grp', kind: 'group', visible: false });
      d.addLayer(G);
      const child = new KS.Layer({ name: 'Enfant', w: d.width, h: d.height, parent: G.id });
      d.addLayer(child, d.layers.indexOf(G));
      d.setActive(child);
      const r1 = KS.tools.pixelLayer(d, { quiet: true });
      return r0 === null && r1 === null;
    })()`);
    check(blockedOk, 'Calque à opacité 0 % ou dans un groupe masqué : refusé avec message');
    // 17g. Annulation (cancel) sur masque en mode direct et sur outil Goutte d'eau
    const cancelOk = await js(`(() => {
      const d = KS.state.doc, L = d.layers[0]; d.setActive(L);
      L.addMask(d, 'reveal'); L.editMask = true;
      KS.setFG({ r: 0, g: 0, b: 0 });
      const b = KS.tools.byId.brush;
      b.down({ x: 50, y: 50, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      const mid = KS.util.getData(L.mask.canvas, { x: 50, y: 50, w: 1, h: 1 }).data[0];
      b.cancel(d);
      const after = KS.util.getData(L.mask.canvas, { x: 50, y: 50, w: 1, h: 1 }).data[0];
      L.editMask = false;
      return mid < 50 && after === 255 && !b.stroke && !b.target;
    })()`);
    check(cancelOk, 'Pinceau sur masque : cancel() restaure les pixels d’origine');
    // 18. Nouvelles améliorations Retouche : formes/préréglages, symétrie, ficelle tirée, aperçu dégradé sur masque, 0 avertissement willReadFrequently
    const shapeOk = await js(`(() => {
      const d = KS.createDoc({ name: 'TestAmelio', width: 400, height: 300, background: 'white' });
      KS.addDoc(d); KS.view.setZoom(1); KS.view.center();
      KS.setFG({ r: 20, g: 40, b: 220 });
      KS.tools.select('brush');
      const b = KS.tools.byId.brush;
      Object.assign(b.o, { size: 40, hardness: 100, opacity: 100, flow: 100, roundness: 25, angle: 0, scatter: 0, sizeJitter: 0, angleJitter: 0, followAngle: false, smoothing: 0, pullString: false });
      b.down({ x: 200, y: 150, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      b.up({ x: 200, y: 150, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      const wide = KS.util.getData(d.active.canvas, { x: 215, y: 150, w: 1, h: 1 }).data;
      const tall = KS.util.getData(d.active.canvas, { x: 200, y: 165, w: 1, h: 1 }).data;
      b.o.roundness = 100;
      return wide[2] > 180 && wide[0] < 60 && tall[0] === 255 && tall[1] === 255 && tall[2] === 255;
    })()`);
    check(shapeOk, 'Forme elliptique (arrondi 25 %) : empreinte large et fine');
    const presetOk = await js(`(() => {
      KS.tools.select('brush'); KS.tools.renderOptions();
      document.querySelector('#optionsbar canvas').click();
      const cal = document.querySelector('.brush-picker [data-preset="calligraphy"]');
      if (!cal) return false;
      cal.click();
      const b = KS.tools.byId.brush;
      const afterCal = b.o.roundness === 28 && b.o.angle === 325;
      const add = document.querySelector('.brush-picker .bp-preset.add');
      const n0 = (KS.prefs.brushPresets || []).length;
      add && add.click();
      const n1 = (KS.prefs.brushPresets || []).length;
      KS.tools.brushGesture.closePicker();
      return afterCal && n1 === n0 + 1;
    })()`);
    check(presetOk, 'Préréglages de pinceau : Calligraphie appliquée et enregistrement d’un préréglage perso');
    const symOk = await js(`(() => {
      const d = KS.createDoc({ name: 'TestSym', width: 400, height: 300, background: 'white' });
      KS.addDoc(d); KS.view.setZoom(1); KS.view.center();
      KS.setFG({ r: 10, g: 180, b: 30 });
      const b = KS.tools.byId.brush;
      Object.assign(b.o, { size: 16, hardness: 100, opacity: 100, flow: 100, roundness: 100, angle: 0, scatter: 0, sizeJitter: 0, angleJitter: 0, smoothing: 0, pullString: false });
      d.symmetry = { mode: 'v', x: null, y: null, count: 6 };
      b.down({ x: 120, y: 150, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      b.up({ x: 120, y: 150, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      const mir = KS.util.getData(d.active.canvas, { x: 280, y: 150, w: 1, h: 1 }).data;
      d.symmetry = { mode: 'radial', x: 200, y: 150, count: 4 };
      KS.setFG({ r: 220, g: 20, b: 20 });
      b.down({ x: 260, y: 150, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      b.up({ x: 260, y: 150, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      const r1 = KS.util.getData(d.active.canvas, { x: 200, y: 210, w: 1, h: 1 }).data;
      const r2 = KS.util.getData(d.active.canvas, { x: 140, y: 150, w: 1, h: 1 }).data;
      const r3 = KS.util.getData(d.active.canvas, { x: 200, y: 90, w: 1, h: 1 }).data;
      d.symmetry.mode = 'off';
      return mir[1] > 150 && mir[0] < 40 && r1[0] > 180 && r2[0] > 180 && r3[0] > 180;
    })()`);
    check(symOk, 'Symétrie de pinceau : miroir vertical et radiale (4 axes)');
    const pullOk = await js(`(() => {
      const d = KS.createDoc({ name: 'TestFicelle', width: 400, height: 300, background: 'white' });
      KS.addDoc(d); KS.view.setZoom(1); KS.view.center();
      KS.setFG({ r: 0, g: 0, b: 0 });
      const b = KS.tools.byId.brush;
      Object.assign(b.o, { size: 12, hardness: 100, opacity: 100, flow: 100, smoothing: 50, pullString: true, roundness: 100, scatter: 0, sizeJitter: 0, angleJitter: 0 });
      b.down({ x: 100, y: 150, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      b.move({ x: 115, y: 150, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      const stayed = Math.abs(b.lazy.x - 100) < 0.01;
      b.move({ x: 220, y: 150, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      const pulledX = b.lazy.x;
      b.up({ x: 220, y: 150, pressure: 1, shift: false, alt: false, ctrl: false }, d);
      const endNotWhipped = KS.util.getData(d.active.canvas, { x: 218, y: 150, w: 1, h: 1 }).data[0] === 255;
      const midPainted = KS.util.getData(d.active.canvas, { x: Math.round(pulledX), y: 150, w: 1, h: 1 }).data[0] < 40;
      b.o.pullString = false;
      return stayed && pulledX > 150 && pulledX < 190 && endNotWhipped && midPainted;
    })()`);
    check(pullOk, 'Lissage ficelle tirée : maintien dans le rayon, suivi tendu et arrêt net au relâchement');
    const gradMaskOk = await js(`(() => {
      const d = KS.createDoc({ name: 'TestGradMasque', width: 200, height: 200, background: 'white' });
      KS.addDoc(d); KS.view.setZoom(1); KS.view.center();
      const L = d.active; L.addMask(d, 'reveal'); L.editMask = true;
      KS.setFG({ r: 0, g: 0, b: 0 }); KS.setBG({ r: 255, g: 255, b: 255 });
      KS.tools.select('gradient');
      const g = KS.tools.byId.gradient;
      g.o.preset = 'fgbg'; g.o.type = 'linear'; g.o.opacity = 100; g.o.blend = 'normal'; g.o.reverse = false;
      g.down({ x: 0, y: 100, shift: false }, d);
      g.move({ x: 200, y: 100, shift: false }, d);
      g.preRender();
      const liveLeft = KS.util.getData(L.mask.canvas, { x: 5, y: 100, w: 1, h: 1 }).data[0];
      g.cancel(d);
      const afterCancel = KS.util.getData(L.mask.canvas, { x: 5, y: 100, w: 1, h: 1 }).data[0];
      g.down({ x: 0, y: 100, shift: false }, d);
      g.move({ x: 200, y: 100, shift: false }, d);
      g.preRender();
      g.up({ x: 200, y: 100, shift: false }, d);
      const committed = KS.util.getData(L.mask.canvas, { x: 5, y: 100, w: 1, h: 1 }).data[0];
      d.history.undo();
      const afterUndo = KS.util.getData(L.mask.canvas, { x: 5, y: 100, w: 1, h: 1 }).data[0];
      return liveLeft < 30 && afterCancel === 255 && committed < 30 && afterUndo === 255;
    })()`);
    check(gradMaskOk, 'Dégradé sur masque : aperçu en direct, annulation (cancel) et Ctrl+Z exacts');
    check(!wrfWarnings.length, 'Aucun avertissement Chromium willReadFrequently' + (wrfWarnings.length ? ' (' + wrfWarnings.length + ')' : ''));
    const visibleErrors = errors.filter(e => !/favicon|ResizeObserver/.test(e));
    check(!visibleErrors.length, 'Aucune erreur dans la console' + (visibleErrors.length ? ' : ' + visibleErrors.slice(0, 3).join(' | ') : ''));
    if (process.env.RETOUCHE_SHOT) {
      // capture du sélecteur de couleur ouvert
      await js(`KS.view.setZoom(1); KS.view.center(); KS.tools.select('brush')`); await pause(200);
      send({ type: 'mouseMove', x: c.x, y: c.y, modifiers: ['shift', 'alt'] });
      send({ type: 'mouseDown', x: c.x, y: c.y, button: 'right', clickCount: 1, modifiers: ['shift', 'alt'] }); await pause(40);
      send({ type: 'mouseMove', x: c.x + 40, y: c.y - 30, button: 'right', modifiers: ['shift', 'alt'] }); await pause(250);
      fs.writeFileSync(process.env.RETOUCHE_SHOT, (await win.webContents.capturePage()).toPNG());
      send({ type: 'mouseUp', x: c.x + 40, y: c.y - 30, button: 'right', clickCount: 1, modifiers: ['shift', 'alt'] }); await pause(60);
      await js(`KS.tools.select('brush')`); await pause(60);
      send({ type: 'mouseMove', x: c.x - 150, y: c.y - 120 }); send({ type: 'mouseDown', x: c.x - 150, y: c.y - 120, button: 'right', clickCount: 1 }); await pause(20);
      send({ type: 'mouseUp', x: c.x - 150, y: c.y - 120, button: 'right', clickCount: 1 }); await pause(250);
      fs.writeFileSync(process.env.RETOUCHE_SHOT.replace('.png', '-forme.png'), (await win.webContents.capturePage()).toPNG());
    }
  } catch (e) { console.log('ÉCHEC ' + (e.stack || e)); fails++; }
  console.log(fails ? fails + ' échec(s)' : 'Tout est bon');
  app.exit(fails ? 1 : 0);
});
