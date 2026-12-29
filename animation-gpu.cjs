// Réserve le GPU pendant une tâche KaneMotion et libère Forge avant/après.
const pulse = require('./kane-pulse.cjs');

const PULSE_KEY = 'kanemotion';
const PULSE_ACCENT = '#f59e0b';

module.exports = function animationGPU({ release, status, changed, interval = 1000, graceMs = 2000, enablePulse = true }) {
  let job = null, timer = null, polling = false, lastError = '';
  const state = () => ({ busy: !!job, dossier: job?.dossier || '', error: job?.error || lastError });
  const emit = () => changed?.(state());
  const pulseOn = () => enablePulse && process.env.KANEPULSE_DISABLE !== '1';
  const emitPulse = (current, detail, extra = {}) => {
    if (!pulseOn() || !current) return;
    pulse.emit(PULSE_KEY, {
      id: 'kanemotion-' + (current.dossier || 'gpu'),
      app: 'KaneMotion',
      title: current.dossier ? `KaneMotion · ${current.dossier}` : 'KaneMotion',
      detail: detail || 'Traitement GPU en cours…',
      progress: extra.progress ?? null,
      eta_s: extra.eta_s ?? null,
      output_path: extra.output_path ?? current.outputPath ?? null,
      accent: PULSE_ACCENT,
      ttl_s: 25,
    }, { force: Boolean(extra.force) });
  };
  async function finish(current, { releaseAfter = true } = {}) {
    if (job !== current || current.finishing) return;
    current.finishing = true; clearTimeout(timer);
    try { if (releaseAfter) await release(); }
    catch (e) { current.error = 'Libération VRAM : ' + e.message; }
    finally {
      lastError = current.error || '';
      if (pulseOn()) {
        if (!current.error && current.outputPath) {
          pulse.finish(PULSE_KEY, {
            id: 'kanemotion-' + (current.dossier || 'gpu'),
            app: 'KaneMotion',
            title: current.dossier ? `KaneMotion · ${current.dossier}` : 'KaneMotion',
            detail: 'Rendu terminé',
            output_path: current.outputPath,
            accent: PULSE_ACCENT,
            ttl_s: 8,
          });
        } else {
          pulse.clear(PULSE_KEY);
        }
      }
      job = null;
      emit();
    }
  }
  const isRunning = s => !!(s && (s.running === true || s.etat === 'en cours'));
  async function poll(current) {
    if (job !== current || polling) return;
    polling = true;
    try {
      const s = await status(current.dossier);
      if (isRunning(s)) {
        current.sawRunning = true;
        current.idleCount = 0;
        if (typeof s.output_path === 'string' && s.output_path) current.outputPath = s.output_path;
        if (current.error) { current.error = ''; emit(); }
        const progress = typeof s.progress === 'number' ? (s.progress > 1 ? s.progress / 100 : s.progress) : null;
        const eta_s = typeof s.eta_s === 'number' ? s.eta_s : null;
        emitPulse(current, s.step || 'Calcul IA en cours…', { progress, eta_s, output_path: current.outputPath });
      } else if (current.acquired) {
        current.idleCount = (current.idleCount || 0) + 1;
        // Laisser le temps au POST de l'iframe d'atteindre KaneMotion avant de relâcher le verrou.
        const elapsed = Date.now() - current.acquiredAt;
        if (current.sawRunning || (elapsed >= graceMs && current.idleCount >= 2)) {
          await finish(current, { releaseAfter: false });
        }
      } else {
        if (s && typeof s.output_path === 'string' && s.output_path) current.outputPath = s.output_path;
        await finish(current);
      }
    } catch (e) {
      // Une panne de liaison ne prouve pas que le GPU est libre.
      const error = 'État KaneMotion indisponible : ' + e.message;
      if (current.error !== error) { current.error = error; emit(); }
    } finally {
      polling = false;
      if (job === current) { timer = setTimeout(() => poll(current), interval); timer.unref?.(); }
    }
  }
  return {
    state,
    // Acquiert le verrou GPU avant un POST lourd KaneMotion : décharge Forge, passe busy=true et suit /api/status.
    async acquire(dossier = 'kanemotion') {
      lastError = '';
      if (job && job.acquired) {
        job.dossier = dossier || job.dossier;
        job.acquiredAt = Date.now();
        job.idleCount = 0;
        await release();
        emitPulse(job, 'Préparation GPU…', { force: true });
        return state();
      }
      if (job) throw new Error('Une opération KaneMotion utilise déjà le moteur IA.');
      const current = job = { dossier, acquired: true, acquiredAt: Date.now(), sawRunning: false, idleCount: 0, outputPath: null };
      emit();
      try {
        await release();
        emitPulse(current, 'Traitement GPU en cours…', { force: true });
        timer = setTimeout(() => poll(current), interval); timer.unref?.();
        return state();
      } catch (e) {
        job = null; lastError = e.message; if (pulseOn()) pulse.clear(PULSE_KEY); emit(); throw e;
      }
    },
    async run(dossier, submit, { synchronous = false } = {}) {
      if (job) throw new Error('Une opération KaneMotion utilise déjà le moteur IA.');
      lastError = '';
      const current = job = { dossier, outputPath: null }; emit();
      let submitted = false;
      try {
        await release();
        submitted = true;
        emitPulse(current, synchronous ? 'Segmentation IA en cours…' : 'Traitement GPU en cours…', { force: true });
        const result = await submit();
        if (result && typeof result.output_path === 'string' && result.output_path) current.outputPath = result.output_path;
        if (synchronous || !result.lance) await finish(current);
        else { timer = setTimeout(() => poll(current), interval); timer.unref?.(); }
        return result;
      } catch (e) {
        if (!submitted) { job = null; lastError = e.message; if (pulseOn()) pulse.clear(PULSE_KEY); emit(); throw e; }
        if (synchronous && !e.serverResponded) {
          current.error = 'Segmentation : réponse perdue. Arrêtez KaneMotion avant de réutiliser le Studio.';
          if (pulseOn()) pulse.clear(PULSE_KEY);
          emit(); throw e;
        }
        // La réponse peut être perdue après acceptation : vérifier avant de décharger.
        if (submitted) {
          let active = true;
          try { active = isRunning(await status(dossier)); } catch { /* état inconnu : rester réservé */ }
          if (active) { timer = setTimeout(() => poll(current), interval); timer.unref?.(); throw e; }
        }
        await finish(current); throw e;
      }
    },
    stopped() { return job ? finish(job, { releaseAfter: !job.acquired }) : (pulseOn() && pulse.clear(PULSE_KEY), Promise.resolve()); },
  };
};
