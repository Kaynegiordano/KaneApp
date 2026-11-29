'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const run = promisify(execFile);
const escapeOption = value => value.replace(/[\\':]/g, '\\$&').replace(/[\\'\[\],;]/g, '\\$&');

async function transcribe({ candidates, media, model, start, duration, signal }) {
  if (typeof media !== 'string' || !path.isAbsolute(media) || typeof model !== 'string' || !path.isAbsolute(model)
      || !Number.isFinite(start) || start < 0 || !Number.isFinite(duration) || duration <= 0 || duration > 14400) {
    throw new Error('Plan ou modèle de transcription invalide.');
  }
  let ffmpeg;
  for (const candidate of new Set(candidates.filter(Boolean))) {
    if (signal.aborted) throw new Error('Transcription annulée.');
    const check = await run(candidate, ['-hide_banner', '-filters'], { windowsHide: true, timeout: 8000, signal }).catch(() => null);
    if (check && /^\s*[.A-Z]+\s+whisper\s/m.test(check.stdout)) { ffmpeg = candidate; break; }
  }
  if (!ffmpeg) throw new Error('La transcription nécessite un FFmpeg compilé avec le filtre whisper.');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kane-transcription-'));
  try {
    const filter = 'atrim=duration=' + duration + ',asetpts=PTS-STARTPTS,whisper=model='
      + escapeOption(model.replaceAll('\\', '/')) + ':queue=15:use_gpu=false:destination=transcription.srt:format=srt';
    await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-ss', String(start),
      '-i', media, '-map', '0:a:0', '-vn', '-af', filter, '-f', 'null', '-'],
    { cwd: dir, windowsHide: true, signal, timeout: 4 * 3600 * 1000, maxBuffer: 1024 * 1024 });
    const output = path.join(dir, 'transcription.srt');
    const stat = await fs.stat(output);
    if (stat.size > 5e6) throw new Error('Transcription trop volumineuse.');
    return (await fs.readFile(output, 'utf8')).trim();
  } catch (e) {
    if (signal.aborted) throw new Error('Transcription annulée.');
    const lines = e.stderr?.trim().split(/\r?\n/) || [];
    const relevant = lines.filter(line => /whisper|mod[eè]l|no streams match/i.test(line));
    const detail = (relevant.length ? relevant.slice(0, 3) : lines.slice(-2)).join(' ');
    throw new Error(detail || e.message);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { transcribe, escapeOption };
