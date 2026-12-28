// Outils d'invite du Studio IA : poids Ctrl+↑/↓, chercher/remplacer, nettoyer, Surprends-moi et historique.
'use strict';
(() => {
  const U = KS.util, h = KS.h, ui = KS.ui;
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // Poids dans l'invite, comme Forge : Ctrl+↑ / Ctrl+↓ sur une balise <lora:…> (pas de 0,05) ou sur un mot, (mot:1.1)
  function editWeight(ta, dir) {
    const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
    for (const m of v.matchAll(/<lora:([^:>]+):?(-?[\d.]*)>/g)) {
      if (a >= m.index && a <= m.index + m[0].length) {
        const w = Math.round(((m[2] === '' ? 1 : +m[2]) + dir * 0.05) * 100) / 100;
        const rep = `<lora:${m[1]}:${w}>`;
        ta.value = v.slice(0, m.index) + rep + v.slice(m.index + m[0].length);
        ta.selectionStart = ta.selectionEnd = m.index + rep.length - 1;
        return ta.dispatchEvent(new Event('input'));
      }
    }
    for (const m of v.matchAll(/\(([^()]+):(-?[\d.]+)\)/g)) {
      if (a >= m.index && a <= m.index + m[0].length) {
        const w = Math.round((+m[2] + dir * 0.1) * 100) / 100;
        const rep = w === 1 ? m[1] : `(${m[1]}:${w})`;
        ta.value = v.slice(0, m.index) + rep + v.slice(m.index + m[0].length);
        ta.selectionStart = m.index + (w === 1 ? 0 : 1); ta.selectionEnd = ta.selectionStart + m[1].length;
        return ta.dispatchEvent(new Event('input'));
      }
    }
    let s = a, e = b;
    if (s === e) { while (s > 0 && !/[,\n(]/.test(v[s - 1])) s--; while (e < v.length && !/[,\n)]/.test(v[e])) e++; }
    const word = v.slice(s, e).trim(); if (!word) return;
    const lead = v.slice(s, e).indexOf(word); s += lead; e = s + word.length;
    const w = Math.round((1 + dir * 0.1) * 100) / 100, rep = `(${word}:${w})`;
    ta.value = v.slice(0, s) + rep + v.slice(e);
    ta.selectionStart = s + 1; ta.selectionEnd = s + 1 + word.length;
    ta.dispatchEvent(new Event('input'));
  }

  // Chercher / remplacer dans l'invite, repris de l'extension forge_prompt_find : Ctrl+F dans une invite ou 🔍,
  // Entrée / Maj+Entrée = suivant / précédent, Échap ou Ctrl+F = ranger.
  function findBar(c) {
    const input = h('input.fx-in.kf-input', { type: 'text', placeholder: 'Chercher dans l’invite', spellcheck: false });
    const count = h('span.kf-count');
    const field = h('div.kf-field', h('span.kf-glass', { text: '🔍' }), input, count);
    const btn = (text, tip) => h('button.kf-btn', { type: 'button', text, title: tip, 'aria-label': tip });
    const prev = btn('▲', 'Précédent (Maj+Entrée)'), next = btn('▼', 'Suivant (Entrée)');
    const caseBtn = btn('Aa', 'Respecter la casse'), wordBtn = btn('Mot', 'Mot entier');
    const scope = h('select.fx-sel.kf-scope', { title: 'Où chercher', 'aria-label': 'Où chercher' }, ...[['both', 'Tout'], ['prompt', 'Invite'], ['neg', 'Négative']].map(([v, t]) => h('option', { value: v, text: t })));
    const replBtn = btn('⇄', 'Remplacer'), close = btn('✕', 'Ranger (Échap ou Ctrl+F)');
    const rinput = h('input.fx-in.kf-rinput', { type: 'text', placeholder: 'Remplacer par…', spellcheck: false });
    const one = btn('Remplacer', 'Remplacer l’occurrence surlignée (Entrée)'), all = btn('Tout remplacer', 'Remplacer toutes les occurrences');
    const row2 = h('div.kf-row.kf-row2', rinput, one, all); row2.hidden = true;
    const bar = h('div.kf-bar', h('div.kf-row', field, prev, next, caseBtn, wordBtn, scope, replBtn, close), row2);
    bar.hidden = true;
    const F = { bar, open: false, matches: [], index: -1 };
    const prompts = () => [c.promptTa, c.negTa].filter(Boolean);
    const targets = () => scope.value === 'prompt' ? [c.promptTa] : scope.value === 'neg' ? [c.negTa] : prompts();
    const mirror = ta => {
      if (!ta._kfMirror) {
        ta._kfMirror = h('div.kf-mirror');
        ta.parentElement.appendChild(ta._kfMirror);
        ta.addEventListener('scroll', () => { ta._kfMirror.scrollTop = ta.scrollTop; });
      }
      if (!ta._kfRo) {
        ta._kfRo = new ResizeObserver(() => {
          if (!ta.isConnected) { ta._kfRo.disconnect(); ta._kfRo = null; return; }
          ta._kfStyled = false;
          if (F.open && ta._kfMirror.style.display !== 'none') mirror(ta);
        });
        ta._kfRo.observe(ta);
      }
      const m = ta._kfMirror;
      m.style.display = '';
      if (!ta._kfStyled) {
        const cs = getComputedStyle(ta);
        for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'letterSpacing', 'lineHeight', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'wordSpacing']) m.style[p] = cs[p];
        ta._kfStyled = true;
      }
      Object.assign(m.style, { left: ta.offsetLeft + ta.clientLeft + 'px', top: ta.offsetTop + ta.clientTop + 'px', width: ta.clientWidth + 'px', height: ta.clientHeight + 'px' });
      m.scrollTop = ta.scrollTop;
      return m;
    };
    const paint = () => {
      const cur = F.matches[F.index];
      for (const ta of prompts()) {
        const list = F.open ? F.matches.filter(x => x.ta === ta) : [];
        if (!list.length) { if (ta._kfMirror) { ta._kfMirror.innerHTML = ''; ta._kfMirror.style.display = 'none'; } continue; }
        let html = '', last = 0;
        for (const mt of list) { html += escHtml(ta.value.slice(last, mt.start)) + `<mark${mt === cur ? ' class="kf-cur"' : ''}>` + escHtml(ta.value.slice(mt.start, mt.end)) + '</mark>'; last = mt.end; }
        mirror(ta).innerHTML = html + escHtml(ta.value.slice(last)) + '\n';
      }
      const n = F.matches.length;
      count.textContent = !input.value ? '' : n ? `${F.index + 1}/${n}` : '0';
      field.classList.toggle('kf-none', !!input.value && !n);
    };
    const compute = keep => {
      const previous = keep && F.matches[F.index];
      F.matches = [];
      if (input.value) {
        let src = esc(input.value);
        if (wordBtn.classList.contains('on')) src = '(?<![\\w@])' + src + '(?![\\w@])';
        const re = new RegExp(src, caseBtn.classList.contains('on') ? 'g' : 'gi');
        for (const ta of targets()) for (const m of ta.value.matchAll(re)) if (m[0]) F.matches.push({ ta, start: m.index, end: m.index + m[0].length });
      }
      F.index = F.matches.length ? 0 : -1;
      if (previous) { const k = F.matches.findIndex(x => x.ta === previous.ta && x.start >= previous.start); if (k >= 0) F.index = k; }
      paint();
    };
    const reveal = () => {
      const mt = F.matches[F.index]; if (!mt) return;
      const mark = mt.ta._kfMirror && mt.ta._kfMirror.querySelector('mark.kf-cur');
      if (mark) mt.ta.scrollTop = Math.max(0, mark.offsetTop - mt.ta.clientHeight / 3);
      mt.ta.setSelectionRange(mt.start, mt.end);
    };
    const step = d => {
      if (!F.matches.length) compute(false);
      if (!F.matches.length) return;
      F.index = (F.index + d + F.matches.length) % F.matches.length;
      paint(); reveal();
    };
    // insertText garde l'annulation native (Ctrl+Z) et déclenche « input » ; setRangeText prend le relais proprement sinon
    const insertRange = (ta, start, end, text) => {
      ta.focus({ preventScroll: true }); ta.setSelectionRange(start, end);
      if (!document.execCommand || !document.execCommand('insertText', false, text)) {
        ta.setRangeText(text, start, end, 'end');
        ta.dispatchEvent(new Event('input'));
      }
    };
    const replaceAt = (mt, text) => insertRange(mt.ta, mt.start, mt.end, text);
    const replaceOne = () => { const mt = F.matches[F.index]; if (!mt) return; replaceAt(mt, rinput.value); compute(true); reveal(); rinput.focus(); };
    const replaceAll = () => {
      const list = F.matches.slice().sort((a, b) => a.ta === b.ta ? b.start - a.start : 0);   // de la fin vers le début
      if (!list.length) return;
      for (const mt of list) replaceAt(mt, rinput.value);
      KS.toast(list.length + ' remplacement' + (list.length > 1 ? 's' : ''), 'ok', 1500);
      compute(false); input.focus();
    };
    F.show = (seed = '') => {
      F.open = true; bar.hidden = false;
      if (seed) input.value = seed;
      input.focus(); input.select(); compute(false); if (F.matches.length) reveal();
      if (c.findBtn) c.findBtn.classList.add('on');
    };
    F.hide = () => {
      F.open = false; bar.hidden = true; F.matches = []; F.index = -1; paint();
      for (const ta of prompts()) { if (ta._kfRo) { ta._kfRo.disconnect(); ta._kfRo = null; } }
      if (c.findBtn) c.findBtn.classList.remove('on');
      if (c.promptTa) c.promptTa.focus({ preventScroll: true });
    };
    F.destroy = () => {
      for (const ta of prompts()) { if (ta._kfRo) { ta._kfRo.disconnect(); ta._kfRo = null; } }
    };
    F.toggle = () => F.open ? F.hide() : F.show();
    F.refresh = () => { if (F.open) compute(true); };
    input.addEventListener('input', U.debounce(() => compute(false), 100));
    scope.addEventListener('change', () => compute(false));
    for (const b of [caseBtn, wordBtn]) b.addEventListener('click', () => { b.classList.toggle('on'); compute(false); input.focus(); });
    prev.addEventListener('click', () => step(-1));
    next.addEventListener('click', () => step(1));
    replBtn.addEventListener('click', () => { row2.hidden = !row2.hidden; replBtn.classList.toggle('on', !row2.hidden); (row2.hidden ? input : rinput).focus(); });
    one.addEventListener('click', replaceOne);
    all.addEventListener('click', replaceAll);
    close.addEventListener('click', F.hide);
    bar.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) { e.preventDefault(); F.hide(); }
      else if (e.key === 'Enter' && e.target === input) { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
      else if (e.key === 'Enter' && e.target === rinput) { e.preventDefault(); replaceOne(); }
    });
    return F;
  }

  // Nettoyer : par ligne, découpe aux virgules hors (), [], {}, <> ; retire espaces en trop, tags vides et doublons
  function cleanPrompt(text) {
    let removed = 0;
    const lines = String(text || '').split('\n').map(line => {
      const parts = []; let depth = 0, cur = '';
      for (const ch of line) {
        if ('([{<'.includes(ch)) depth++;
        else if (')]}>'.includes(ch)) depth = Math.max(0, depth - 1);
        if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
      }
      parts.push(cur);
      const seen = new Set(), out = [];
      for (const p of parts) {
        const t = p.replace(/\s+/g, ' ').trim(); if (!t) continue;
        const key = t.toLowerCase();
        if (seen.has(key)) { removed++; continue; }
        seen.add(key); out.push(t);
      }
      return out.join(', ');
    });
    return { text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), removed };
  }
  function cleanPrompts(c) {
    let removed = 0, changed = 0;
    for (const ta of [c.promptTa, c.negTa]) {
      if (!ta) continue;
      const r = cleanPrompt(ta.value);
      removed += r.removed;
      if (r.text === ta.value) continue;
      changed++;
      if (!document.execCommand || (ta.focus({ preventScroll: true }), ta.select(), !document.execCommand('insertText', false, r.text))) {
        ta.setRangeText(r.text, 0, ta.value.length, 'end');
        ta.dispatchEvent(new Event('input'));
      }
    }
    KS.toast(!changed ? 'Invite déjà propre' : removed ? `Invite nettoyée : ${removed} doublon${removed > 1 ? 's' : ''} retiré${removed > 1 ? 's' : ''} (Ctrl+Z pour annuler)` : 'Invite nettoyée (Ctrl+Z pour annuler)', 'ok', 2600);
  }

  // Surprends-moi : mise en scène tirée au hasard, ajoutée à la fin de l'invite
  const SURPRISE_TIP = 'Surprends-moi : ajoute à l’invite un cadrage, une lumière, un lieu et une ambiance tirés au hasard (cliquer encore pour changer, Ctrl+Z pour annuler)';
  const SURPRISE = [
    ['from above', 'vu d’en haut'], ['from below', 'en contre-plongée'], ['from behind, looking back', 'de dos, regard par-dessus l’épaule'], ['dutch angle', 'cadre penché'],
    ['close-up', 'gros plan'], ['wide shot', 'plan large'], ['from side, profile', 'de profil'], ['fisheye', 'très grand angle'], ['pov', 'vue subjective'], ['cowboy shot', 'plan américain'],
  ].map(t => ['cadrage', ...t]).concat([
    ['golden hour', 'heure dorée'], ['backlighting', 'contre-jour'], ['rim light', 'liseré de lumière'], ['moonlight', 'clair de lune'], ['neon lights', 'néons'],
    ['candlelight', 'lueur de bougie'], ['dappled sunlight', 'soleil à travers les feuilles'], ['sunbeam', 'rayons de soleil'], ['chiaroscuro', 'clair-obscur'], ['lens flare', 'reflets d’objectif'],
  ].map(t => ['lumière', ...t]), [
    ['rooftop, cityscape', 'sur un toit, la ville au loin'], ['bamboo forest', 'forêt de bambous'], ['library', 'bibliothèque'], ['train interior', 'dans un train'], ['flower field', 'champ de fleurs'],
    ['rainy street', 'rue sous la pluie'], ['beach, ocean', 'plage'], ['greenhouse', 'serre'], ['snowy mountain', 'montagne enneigée'], ['aquarium', 'aquarium'], ['night market', 'marché de nuit'], ['ruins, overgrown', 'ruines envahies de verdure'],
  ].map(t => ['lieu', ...t]), [
    ['falling petals', 'pétales qui tombent'], ['wind, floating hair', 'vent dans les cheveux'], ['rain', 'pluie'], ['fog', 'brume'], ['fireflies', 'lucioles'],
    ['bubbles', 'bulles'], ['starry sky', 'ciel étoilé'], ['autumn leaves', 'feuilles d’automne'], ['snowing', 'neige'], ['light particles', 'particules de lumière'],
  ].map(t => ['ambiance', ...t]));
  function surprise(text, last, rnd = Math.random) {
    let base = String(text || '').trimEnd();
    if (last && base.endsWith(last)) base = base.slice(0, -last.length).trimEnd();
    base = base.replace(/,+$/, '').trimEnd();
    const low = base.toLowerCase(), has = tag => tag.split(', ').some(t => new RegExp('(^|[^a-z])' + t.replace(/[-]/g, '[- ]') + '([^a-z]|$)').test(low));
    const tags = [], labels = [];
    for (const kind of ['cadrage', 'lumière', 'lieu', 'ambiance']) {
      const all = SURPRISE.filter(t => t[0] === kind);
      if (all.some(t => has(t[1]))) continue;
      const pool = all.filter(t => !(last || '').split(', ').includes(t[1].split(', ')[0]));
      const pick = pool[Math.floor(rnd() * pool.length)];
      tags.push(pick[1]); labels.push(pick[2]);
    }
    const added = tags.join(', ');
    return { text: !added ? base : base ? base + ', ' + added : added, added, labels };
  }
  function surprisePrompt(c) {
    const ta = c.promptTa; if (!ta) return;
    const r = surprise(ta.value, c.surprise);
    if (!r.added) return KS.toast('L’invite décrit déjà le cadrage, la lumière, le lieu et l’ambiance : rien à ajouter', 'info', 3000);
    c.surprise = r.added;
    ta.focus({ preventScroll: true }); ta.select();
    if (!document.execCommand('insertText', false, r.text)) { ta.value = r.text; ta.dispatchEvent(new Event('input')); }
    ta.setSelectionRange(r.text.length - r.added.length, r.text.length);
    KS.toast('Surprise : ' + r.labels.join(' · ') + ' (cliquer encore pour changer)', 'ok', 4000);
  }

  // Historique : les 60 dernières invites envoyées à Forge (txt2img et img2img), avec recherche
  const HISTORY_MAX = 60;
  KS.studioPromptTools = ({ FX, save, ebtn, getPeers, renderGenButtons }) => {
    function rememberPrompt(st) {
      const p = String(st.prompt || '').trim(), n = String(st.negative_prompt || '').trim();
      if (!p && !n) return;
      const list = (FX.promptHistory || []).filter(e => !(e.p === p && e.n === n));
      FX.promptHistory = [{ p, n, t: Date.now() }, ...list].slice(0, HISTORY_MAX); save();
    }
    function historyDialog(c) {
      const st = FX[c.k];
      const q = h('input.fx-in', { type: 'search', placeholder: 'Chercher dans l’historique (mots de l’invite ou de l’invite négative)', spellcheck: false });
      const list = h('div.kf-hist');
      const when = t => new Date(t).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      let dlg;
      const apply = (e, withNeg) => {
        st.prompt = e.p; if (withNeg) st.negative_prompt = e.n; save();
        if (c.syncPrompt) c.syncPrompt();
        for (const peer of getPeers()) if (peer !== c && peer.k === c.k && peer.syncPrompt) peer.syncPrompt();
        renderGenButtons(); dlg.close(null);
        KS.toast('Invite reprise de l’historique', 'ok', 1500);
      };
      const draw = () => {
        const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
        const all = FX.promptHistory || [];
        const found = all.filter(e => words.every(w => (e.p + '\n' + e.n).toLowerCase().includes(w)));
        list.replaceChildren(...(found.length ? found.map(e => {
          const row = h('div.kf-hrow', { role: 'button', tabIndex: 0, title: 'Cliquer : reprendre l’invite et l’invite négative' },
            h('div.kf-hmeta', h('span', { text: when(e.t) }), ebtn('➕', 'Reprendre seulement l’invite (garder l’invite négative actuelle)', ev => { ev.stopPropagation(); apply(e, false); }, '.sm'),
              ebtn('🗑️', 'Retirer de l’historique', ev => { ev.stopPropagation(); FX.promptHistory = (FX.promptHistory || []).filter(x => x !== e); save(); draw(); }, '.sm')),
            h('div.kf-hp', { text: e.p || '—' }),
            e.n ? h('div.kf-hn', { text: e.n }) : null);
          row.addEventListener('click', () => apply(e, true));
          row.addEventListener('keydown', ev => { if (ev.target === row && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); apply(e, true); } });
          return row;
        }) : [h('div.fx-info', { text: all.length ? 'Aucune invite ne contient ces mots.' : 'L’historique se remplit à chaque génération.' })]));
      };
      q.addEventListener('input', draw);
      draw();
      const clear = ui.btn('Tout effacer', () => { FX.promptHistory = []; save(); draw(); KS.toast('Historique effacé', 'ok', 1500); });
      dlg = KS.modal({ title: 'Historique des invites', width: 720, body: h('div.kf-hbox', q, list), buttons: [{ label: 'Fermer', value: null }], left: [clear] });
      setTimeout(() => q.focus(), 0);
    }
    return { editWeight, findBar, cleanPrompt, cleanPrompts, SURPRISE_TIP, surprise, surprisePrompt, rememberPrompt, historyDialog };
  };
})();
