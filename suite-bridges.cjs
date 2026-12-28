// Adaptateur de l'interface locale : exécuté dans la page, sans accès Node ni IPC.
module.exports = function installSuiteBridge(kind) {
  if (window.__kanevasSuite) return;
  window.__kanevasSuite = true;
  const send = data => window.parent.postMessage({ kv: 'suite-event', kind, ...data }, '*');
  let comfy = null, last = '', running = false;
  const inFlightSaves = new Set();
  if (kind === 'animation') {
    const fetchOriginal = window.fetch.bind(window), pending = new Map();
    window.addEventListener('message', e => {
      if (e.source !== window.parent || e.data?.kv !== 'suite-native-response') return;
      const entry = pending.get(e.data.id); if (!entry) return;
      clearTimeout(entry.timer); pending.delete(e.data.id); entry.resolve(e.data);
    });
    const request = (op, args = {}, delay = 120000) => new Promise(resolve => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => { pending.delete(id); resolve({ ok: false, error: 'KaneMotion ne répond pas. Réessayez.' }); }, delay);
      pending.set(id, { resolve, timer });
      window.parent.postMessage({ kv: 'suite-native-request', op, id, ...args }, '*');
    });
    // Ouverture de calques.psd dans KaneApp Retouche depuis KaneMotion
    window.__kaneOpenDocument = dossier => request('animation-open-document', { dossier });
    // Découpe en calques dans Retouche (silhouette BiRefNet, calques à masques modifiables)
    window.kaneDecoupeRetouche = dossier => request('animation-cut-project', { dossier }, 1800000);
    // Import d'image via KaneApp (le prompt() natif n'est pas pris en charge dans Electron)
    window.creer = async file => {
      if (!file || file.size > 100 * 1024 * 1024) throw new Error('Choisissez une image de moins de 100 Mo');
      const response = await request('animation-import', { name: file.name, data: new Uint8Array(await file.arrayBuffer()) });
      if (!response.ok) throw new Error(response.error);
      return response;
    };
    const HEAVY_GPU_POST = /^\/api\/(upload|inpaint\/forge|export-puppet-scene|reload-psd-kaneapp|layers\/(detach|preview|import-png|replace-core|import-pack|[^/]+\/mask)|hair\/auto|bg-flow\/auto|bones\/auto|rig|normals\/rebuild|video\/start)$/;
    const LIGHT_SAVE_ROUTE = /^\/api\/(project\/settings|mask\/[^/]+|layers\/[^/]+)$/;
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
      const method = (init?.method || (input instanceof Request ? input.method : 'GET') || 'GET').toUpperCase();
      if (url.origin === location.origin) {
        // KaneMotion v1.1.0 : suivi des auto-saves légers (/api/project/settings, masques, propriétés de calques) sans verrou GPU
        if ((method === 'POST' || method === 'PATCH') && LIGHT_SAVE_ROUTE.test(url.pathname) && !HEAVY_GPU_POST.test(url.pathname)) {
          const p = fetchOriginal(input, init);
          inFlightSaves.add(p);
          p.finally(() => inFlightSaves.delete(p));
          return p;
        }
        // KaneMotion : acquérir le verrou GPU (décharge Forge + animationBusy = true + poll /api/status) avant les POST GPU lourds
        if (method === 'POST' && HEAVY_GPU_POST.test(url.pathname)) {
          const acq = await request('animation-gpu-acquire', { route: url.pathname }, 65000);
          if (!acq.ok) {
            return new Response(JSON.stringify({ error: acq.error || 'Studio IA occupé' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
          }
        }
        // /api/projets/select peut lancer une extraction IA en tâche de fond si le projet n'a que scene.png (autoExtract)
        if (method === 'POST' && url.pathname === '/api/projets/select') {
          const res = await fetchOriginal(input, init);
          if (res.ok) {
            res.clone().json().then(data => {
              if (data?.extracting) request('animation-gpu-acquire', { route: '/api/projets/select' }, 65000).catch(() => {});
            }).catch(() => {});
          }
          return res;
        }
      }
      return fetchOriginal(input, init);
    };
  }
  function theme(p) {
    const root = document.documentElement;
    for (const [key, value] of Object.entries(p.colors || {})) if (/^--[\w-]+$/.test(key) && typeof value === 'string') root.style.setProperty(key, value);
    if (kind === 'animation') {
      if (p.colors?.['--accent']) root.style.setProperty('--accent-gold', p.colors['--accent']);
    } else {
      root.style.setProperty('--comfy-menu-bg', p.colors?.['--panel'] || '');
      root.style.setProperty('--comfy-input-bg', p.colors?.['--field'] || '');
      root.style.setProperty('--fg-color', p.colors?.['--text'] || '');
      root.style.setProperty('--bg-color', p.colors?.['--bg'] || '');
      root.style.setProperty('--p-primary-color', p.colors?.['--accent'] || '');
      root.style.setProperty('--p-primary-contrast-color', p.colors?.['--accent-ink'] || '');
      root.style.setProperty('--comfy-menu-secondary-bg', p.colors?.['--panel-2'] || '');
      root.style.setProperty('--border-color', p.colors?.['--border'] || '');
      let style = document.getElementById('kanevas-comfy-flat');
      if (!style) { style = document.createElement('style'); style.id = 'kanevas-comfy-flat'; document.head.append(style); }
      style.textContent = 'body{font-family:var(--ui);background:var(--bg);color:var(--text)}button,.p-button,.p-dialog,.p-panel,.comfy-menu,.comfyui-menu{border-radius:8px!important;box-shadow:none!important;background-image:none!important}.p-dialog,.p-panel,.comfy-menu,.comfyui-menu{background:var(--panel);color:var(--text);border-color:var(--border)}';
    }
  }
  window.addEventListener('message', async e => {
    const m = e.data;
    if (e.source !== window.parent || !m || m.kv !== 'suite-request') return;
    try {
      let value = null;
      if (m.op === 'theme') theme(m);
      else if (kind === 'animation') {
        if (m.op === 'flush') {
          if (inFlightSaves.size) await Promise.allSettled([...inFlightSaves]);
          value = { ok: true };
        } else {
          const until = Date.now() + 15000;
          while ((!window.__kaneLive2D || !window.__kaneLive2D.ready) && Date.now() < until) await new Promise(r => setTimeout(r, 100));
          if (m.op === 'open') {
            if (!window.__kaneLive2DHost) throw new Error('KaneMotion pas encore prêt');
            await window.__kaneLive2DHost.openDossier(m.dossier);
          } else if (m.op === 'export') window.__kaneLive2D?.openExport?.();
          else if (m.op === 'video') window.__kaneLive2D?.openVideo?.();
          else if (m.op === 'state') {
            const r = window.__kaneLive2D?.getRig?.() || {};
            value = { dossier: window.__kaneActiveDossier || null, width: r.width || 0, height: r.height || 0 };
          } else throw new Error('Commande KaneMotion inconnue');
        }
      } else {
        if (!comfy) comfy = (await import('/scripts/app.js')).app;
        if (!comfy?.graph) throw new Error('ComfyUI initialise son graphe. Réessayez dans un instant.');
        if (m.op === 'workflow') {
          if (!Array.isArray(m.workflow?.nodes)) throw new Error('Choisissez un workflow ComfyUI au format interface (.json)');
          await comfy.loadGraphData(m.workflow);
        } else if (m.op === 'preflight') {
          const response = await fetch('/object_info');
          if (!response.ok) throw new Error('Catalogue de nœuds ComfyUI indisponible.');
          const catalog = await response.json();
          const issues = [];
          const graph = comfy.graph.serialize();
          for (const node of graph.nodes || []) {
            if (String(node.type).startsWith('Missing') && !catalog[node.type]) issues.push('Nœud indisponible : ' + (node.title || node.type));
          }
          const prompt = (await comfy.graphToPrompt()).output;
          for (const [id, node] of Object.entries(prompt || {})) {
            const def = catalog[node.class_type];
            if (!def) { issues.push('#' + id + ' · Nœud indisponible : ' + node.class_type); continue; }
            const inputs = { ...def.input?.required, ...def.input?.optional };
            for (const [key, choice] of Object.entries(node.inputs || {})) {
              if (!/^(?:ckpt|unet|vae|lora|(?:clip|text_encoder)\d*|model)_name(?:\d+)?$/i.test(key) || typeof choice !== 'string') continue;
              const available = Array.isArray(inputs[key]?.[0]) ? inputs[key][0] : inputs[key]?.[1]?.options;
              if (Array.isArray(available) && !available.includes(choice)) issues.push('#' + id + ' · Modèle introuvable : ' + choice);
            }
          }
          value = { issues };
        } else if (m.op === 'image') {
          const nodes = (comfy.graph._nodes || []).filter(n => n.type === 'LoadImage' && n.widgets?.some(w => w.name === 'image'));
          if (!nodes.length) throw new Error('Ce workflow ne contient aucun nœud LoadImage. Chargez un workflow avec une image en entrée.');
          const node = m.node != null ? nodes.find(n => String(n.id) === String(m.node)) : nodes.length === 1 ? nodes[0] : null;
          if (!node) value = { nodes: nodes.map(n => ({ id: n.id, title: n.title || 'LoadImage' })) };
          else {
            const widget = node.widgets.find(w => w.name === 'image');
            if (widget.options?.values && !widget.options.values.includes(m.name)) widget.options.values.push(m.name);
            widget.value = m.name; widget.callback?.(m.name); node.onWidgetChanged?.('image', m.name); node.setDirtyCanvas?.(true, true);
            value = { applied: true, node: node.id };
          }
        } else if (m.op !== 'theme') throw new Error('Commande ComfyUI inconnue');
      }
      window.parent.postMessage({ kv: 'suite-response', id: m.id, value }, '*');
    } catch (err) { window.parent.postMessage({ kv: 'suite-response', id: m.id, error: err.message }, '*'); }
  });
  if (kind === 'animation') setInterval(async () => {
    try {
      const st = await (await fetch('/api/status')).json();
      const dossier = window.__kaneActiveDossier || st.dossier || null;
      const status = st.step || 'Prêt';
      const busy = !!st.running;
      const next = dossier + '|' + status + '|' + busy;
      if (next !== last) { last = next; send({ dossier, status, busy, completed: running && !busy }); running = busy; }
    } catch { /* ignoré */ }
  }, 1400);
  else setInterval(async () => {
    try {
      const response = await fetch('/queue'); if (!response.ok) return;
      const queue = await response.json(), busy = !!queue.queue_running?.length;
      const next = busy + ':' + (queue.queue_pending?.length || 0);
      if (next !== last) { last = next; send({ busy, status: busy ? 'Workflow en cours' : 'Workflow terminé', completed: running && !busy }); running = busy; }
    } catch { /* moteur arrêté */ }
  }, 2000);
  send({ ready: true });
};
