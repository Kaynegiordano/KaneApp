// Réserve le GPU pendant une tâche KaneMotion et libère Forge avant/après.
module.exports = function animationGPU({ release, status, changed, interval = 1000, graceMs = 2000 }) {
  let job = null, timer = null, polling = false, lastError = '';
  const state = () => ({ busy: !!job, dossier: job?.dossier || '', error: job?.error || lastError });
  const emit = () => changed?.(state());
  async function finish(current, { releaseAfter = true } = {}) {
    if (job !== current || current.finishing) return;
    current.finishing = true; clearTimeout(timer);
    try { if (releaseAfter) await release(); }
    catch (e) { current.error = 'Libération VRAM : ' + e.message; }
    finally { lastError = current.error || ''; job = null; emit(); }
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
        if (current.error) { current.error = ''; emit(); }
      } else if (current.acquired) {
        current.idleCount = (current.idleCount || 0) + 1;
        // Laisser le temps au POST de l'iframe d'atteindre KaneMotion avant de relâcher le verrou.
        const elapsed = Date.now() - current.acquiredAt;
        if (current.sawRunning || (elapsed >= graceMs && current.idleCount >= 2)) {
          await finish(current, { releaseAfter: false });
        }
      } else {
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
        return state();
      }
      if (job) throw new Error('Une opération KaneMotion utilise déjà le moteur IA.');
      const current = job = { dossier, acquired: true, acquiredAt: Date.now(), sawRunning: false, idleCount: 0 };
      emit();
      try {
        await release();
        timer = setTimeout(() => poll(current), interval); timer.unref?.();
        return state();
      } catch (e) {
        job = null; lastError = e.message; emit(); throw e;
      }
    },
    async run(dossier, submit, { synchronous = false } = {}) {
      if (job) throw new Error('Une opération KaneMotion utilise déjà le moteur IA.');
      lastError = '';
      const current = job = { dossier }; emit();
      let submitted = false;
      try {
        await release();
        submitted = true;
        const result = await submit();
        if (synchronous || !result.lance) await finish(current);
        else { timer = setTimeout(() => poll(current), interval); timer.unref?.(); }
        return result;
      } catch (e) {
        if (!submitted) { job = null; lastError = e.message; emit(); throw e; }
        if (synchronous && !e.serverResponded) {
          current.error = 'Segmentation : réponse perdue. Arrêtez KaneMotion avant de réutiliser le Studio.'; emit(); throw e;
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
    stopped() { return job ? finish(job, { releaseAfter: !job.acquired }) : Promise.resolve(); },
  };
};
