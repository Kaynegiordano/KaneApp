// Une palette commune, un accent discret par activité. Les préférences restent dans le profil.
'use strict';
(() => {
  const A = KS.appearance = {
    active: 'project',
    labels: { project: 'Projet · KaneApp', edit: 'Retouche', studio: 'Studio IA', lora: 'Lora Studio', wallpaper: 'Animation Live2D', comfyui: 'Vidéo IA', kanedlss: 'Kane DLSS', video: 'Montage' },
    shortLabels: { project: 'Projet', edit: 'Retouche', studio: 'Studio IA', lora: 'Lora Studio', wallpaper: 'Animation Live2D', comfyui: 'Vidéo IA', kanedlss: 'Kane DLSS', video: 'Montage' },
    defaults: { project: '#5b82b3', edit: '#3b82f6', studio: '#8b5cf6', lora: '#d98a1c', wallpaper: '#14b8a6', comfyui: '#e07b39', kanedlss: '#0ea5e9', video: '#6366f1' },
  };
  A.color = id => /^#[\da-f]{6}$/i.test(KS.prefs.spaceColors?.[id] || '') ? KS.prefs.spaceColors[id] : id === 'project' ? KS.prefs.accent || A.defaults.project : A.defaults[id] || KS.prefs.accent;
  A.activate = id => {
    const next = A.labels[id] ? id : 'edit';
    document.body.dataset.space = next;
    const lbl = document.querySelector('#titlebar .kn-cur-label');
    if (lbl) lbl.textContent = A.shortLabels[next] || A.labels[next] || next;
    const dot = document.querySelector('#titlebar .kn-dot');
    if (dot) dot.style.background = A.color(next);
    if (next !== A.active) { A.active = next; KS.applyPrefs?.(); }
    A.refreshTabs();
  };
  A.refreshTabs = () => document.querySelectorAll('.ws-btn[data-v]').forEach(b => b.style.setProperty('--space-color', A.color(b.dataset.v)));
  A.controls = () => {
    const h = KS.h, ui = KS.ui, rows = h('div.appearance-colors');
    for (const [id, name] of Object.entries(A.labels)) {
      const input = h('input', { type: 'color', value: A.color(id), 'aria-label': 'Couleur · ' + name, 'data-space-color': id });
      input.addEventListener('input', () => { (KS.prefs.spaceColors ||= {})[id] = input.value; KS.prefs.save(); KS.applyPrefs(); A.refreshTabs(); });
      rows.append(h('label', h('span', { text: name }), input));
    }
    rows.append(ui.btn('Rétablir les couleurs des espaces', () => {
      KS.prefs.spaceColors = {}; KS.prefs.save(); KS.applyPrefs(); A.refreshTabs();
      rows.querySelectorAll('input[data-space-color]').forEach(i => i.value = A.color(i.dataset.spaceColor));
    }, '.small'));
    return rows;
  };
})();
