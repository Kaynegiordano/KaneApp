'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

const key = file => path.basename(file).toLowerCase();

async function findFiles(directory, files) {
  if (!path.isAbsolute(directory) || !Array.isArray(files) || files.length > 10000) {
    throw new Error('Dossier ou liste de médias invalide.');
  }
  const names = new Map(files.map(file => [key(file.path), []]));
  const pending = [directory];
  let visited = 0;
  while (pending.length) {
    const dir = pending.pop();
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); }
    catch (err) { if (dir === directory || !['EACCES', 'EPERM', 'ENOENT'].includes(err.code)) throw err; else continue; }
    for (const entry of entries) {
      if (++visited > 100000) throw new Error('Recherche trop large. Choisissez un dossier plus précis.');
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isFile() && names.has(key(entry.name))) {
        const stat = await fs.stat(full).catch(() => null);
        if (stat?.isFile()) names.get(key(entry.name)).push({ path: full, size: stat.size });
      }
    }
  }
  return files.map(file => {
    const matches = names.get(key(file.path)).filter(candidate =>
      !Number.isSafeInteger(file.size) || file.size <= 0 || candidate.size === file.size);
    return { id: file.id, name: key(file.path), match: matches.length === 1 ? matches[0].path : null, ambiguous: matches.length > 1 };
  });
}

async function isFile(file) {
  try { return (await fs.stat(file)).isFile(); }
  catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes(err.code)) return false;
    throw err;
  }
}

module.exports = { findFiles, isFile };
