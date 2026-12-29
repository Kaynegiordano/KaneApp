// Émetteur KanePulse (Live Activities) vers %LOCALAPPDATA%\KaneBar\activities\<app>.json.
// Écriture atomique (.tmp + rename), nettoyage automatique en sortie, repli silencieux si KaneBar est absent.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const activeFiles = new Set();
const lastEmitAt = new Map();
let exitHookInstalled = false;

function activitiesDir() {
  if (process.env.KANEPULSE_DIR) return process.env.KANEPULSE_DIR;
  const local = process.env.LOCALAPPDATA;
  if (!local) return null;
  return path.join(local, 'KaneBar', 'activities');
}

function safeKey(appKey) {
  return String(appKey || 'app').replace(/[^a-z0-9_-]/gi, '_').toLowerCase() || 'app';
}

function fileFor(appKey) {
  const dir = activitiesDir();
  if (!dir) return null;
  return path.join(dir, `${safeKey(appKey)}.json`);
}

function installExitCleanup() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const file of activeFiles) {
      try { fs.unlinkSync(file); } catch { /* déjà supprimé */ }
    }
    activeFiles.clear();
  });
}

function clampProgress(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return null;
  return Math.max(0, Math.min(1, Number(v)));
}

function normalizeEta(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return null;
  return Math.max(0, Math.round(Number(v)));
}

function normalizeAccent(v) {
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim() : null;
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, file);
}

function emit(appKey, payload = {}, opts = {}) {
  if (process.env.KANEPULSE_DISABLE === '1') return false;
  const file = fileFor(appKey);
  if (!file) return false;
  const key = safeKey(appKey);
  const done = Boolean(payload.done);
  const minIntervalMs = opts.minIntervalMs ?? 250;
  const now = Date.now();
  if (!done && !opts.force && now - (lastEmitAt.get(key) || 0) < minIntervalMs) return false;

  const ttl = Math.max(1, Math.min(3600, Math.round(Number(payload.ttl_s ?? (done ? 8 : 30)) || (done ? 8 : 30))));
  const doc = {
    schema: 1,
    id: String(payload.id || key).slice(0, 120),
    app: String(payload.app || 'KaneApp').slice(0, 80),
    title: String(payload.title || 'Tâche en cours').slice(0, 160),
    detail: String(payload.detail || '').slice(0, 240),
    progress: clampProgress(payload.progress),
    eta_s: normalizeEta(payload.eta_s),
    output_path: typeof payload.output_path === 'string' && payload.output_path.trim() ? payload.output_path.trim() : null,
    accent: normalizeAccent(payload.accent),
    done,
    ts: Math.floor(now / 1000),
    ttl_s: ttl,
    ttl_secs: ttl,
  };

  try {
    writeAtomic(file, doc);
    lastEmitAt.set(key, now);
    if (done) {
      activeFiles.delete(file);
    } else {
      installExitCleanup();
      activeFiles.add(file);
    }
    return true;
  } catch {
    return false;
  }
}

function finish(appKey, payload = {}) {
  return emit(appKey, {
    ...payload,
    progress: 1.0,
    eta_s: 0,
    done: true,
    ttl_s: payload.ttl_s ?? 8,
  }, { force: true });
}

function clear(appKey) {
  const file = fileFor(appKey);
  if (!file) return false;
  const key = safeKey(appKey);
  lastEmitAt.delete(key);
  activeFiles.delete(file);
  try { fs.unlinkSync(file); } catch { /* déjà absent */ }
  try { fs.unlinkSync(`${file}.tmp.${process.pid}`); } catch { /* déjà absent */ }
  return true;
}

module.exports = { emit, finish, clear, activitiesDir, fileFor };
