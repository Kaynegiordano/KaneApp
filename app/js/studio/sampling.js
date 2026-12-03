// Validation et normalisation de l'échantillonnage du Studio (samplers, schedulers, alias, étapes).
'use strict';
(() => {
  const U = KS.util, h = KS.h;
  const clampSteps = (v, allowZero = false) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return allowZero ? 0 : 20;
    const r = Math.round(n);
    return allowZero ? U.clamp(r, 0, 150) : U.clamp(r, 1, 150);
  };
  function resolveSampler(cat, name, { allowSame = false } = {}) {
    const raw = String(name || '').trim();
    if (allowSame && (!raw || raw === 'Use same sampler')) return { ok: true, value: 'Use same sampler' };
    if (!cat) return { ok: true, value: raw };
    const vis = Array.isArray(cat.samplers) ? cat.samplers : [];
    const all = Array.isArray(cat.allSamplers) ? cat.allSamplers : null;
    const hidden = new Set((cat.hiddenSamplers || []).map(x => String(x || '').toLowerCase()));
    const lc = raw.toLowerCase();
    const exactVis = vis.find(s => s === raw);
    if (exactVis) return { ok: true, value: exactVis };
    if (all) {
      const match = all.find(s => s.name.toLowerCase() === lc || (s.aliases || []).some(a => String(a).toLowerCase() === lc));
      if (match) {
        const isHidden = hidden.has(match.name.toLowerCase()) && !vis.includes(match.name);
        return { ok: true, value: match.name, hidden: isHidden, alias: match.name !== raw ? raw : null };
      }
      return { ok: false, value: raw, fallback: vis[0] || (all[0] && all[0].name) || 'Euler' };
    }
    const ci = vis.find(s => s.toLowerCase() === lc);
    if (ci) return { ok: true, value: ci, alias: ci !== raw ? raw : null };
    return { ok: false, value: raw, fallback: vis[0] || 'Euler' };
  }
  function resolveScheduler(cat, name, { allowSame = false } = {}) {
    const raw = String(name || '').trim();
    if (allowSame && (!raw || raw === 'Use same scheduler')) return { ok: true, value: 'Use same scheduler' };
    if (!cat) return { ok: true, value: raw };
    const vis = Array.isArray(cat.schedulers) ? cat.schedulers : [];
    const meta = Array.isArray(cat.schedulerMeta) ? cat.schedulerMeta : null;
    const lc = raw.toLowerCase();
    const exactVis = vis.find(s => s === raw);
    if (exactVis) return { ok: true, value: exactVis };
    if (meta) {
      const match = meta.find(s => (s.label || '').toLowerCase() === lc || (s.name || '').toLowerCase() === lc || (s.aliases || []).some(a => String(a).toLowerCase() === lc));
      if (match) return { ok: true, value: match.label || match.name, alias: (match.label || match.name) !== raw ? raw : null };
      return { ok: false, value: raw, fallback: vis[0] || 'Automatic' };
    }
    const ci = vis.find(s => s.toLowerCase() === lc);
    if (ci) return { ok: true, value: ci, alias: ci !== raw ? raw : null };
    return { ok: false, value: raw, fallback: vis[0] || 'Automatic' };
  }
  function samplingWarn(cat, st, sKey, scKey, { allowSame = false, tbtn, onFix } = {}) {
    if (!cat || cat.stale) return null;
    const sr = resolveSampler(cat, st[sKey], { allowSame }), scr = resolveScheduler(cat, st[scKey], { allowSame });
    const msgs = [];
    if (!sr.ok) msgs.push(`Échantillonneur « ${sr.value} » indisponible`);
    else if (sr.hidden) msgs.push(`« ${sr.value} » est masqué dans Forge`);
    if (!scr.ok) msgs.push(`Planificateur « ${scr.value} » indisponible`);
    if (!msgs.length) return null;
    const fix = () => {
      if (!sr.ok || sr.hidden) st[sKey] = allowSame ? 'Use same sampler' : sr.fallback;
      if (!scr.ok) st[scKey] = allowSame ? 'Use same scheduler' : scr.fallback;
      onFix && onFix();
    };
    return h('div.fx-warn', h('span', { text: msgs.join(' · ') }), tbtn('Choisir un valide', fix, '.sm'));
  }
  KS.studioSampling = { clampSteps, resolveSampler, resolveScheduler, samplingWarn };
})();
