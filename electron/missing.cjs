const fs = require('node:fs/promises');
const path = require('node:path');

/**
 * The folder a drive is mounted at, so an unplugged drive or a disconnected network share is not
 * mistaken for files that were moved or deleted. Windows: `D:\` or `\\server\share\`. Mac:
 * `/Volumes/<name>`. Linux: `/media/<user>/<name>`, `/run/media/<user>/<name>` or `/mnt/<name>`.
 * Anything else lives on the system drive, which is always there.
 */
function volumeRoot(file, platform = process.platform) {
  if (platform === 'win32') return path.win32.parse(file).root;
  const parts = file.split('/').filter(Boolean);
  if (platform === 'darwin' && parts[0] === 'Volumes' && parts.length > 2) return `/${parts.slice(0, 2).join('/')}`;
  if (platform !== 'darwin') {
    if (parts[0] === 'media' && parts.length > 3) return `/${parts.slice(0, 3).join('/')}`;
    if (parts[0] === 'run' && parts[1] === 'media' && parts.length > 4) return `/${parts.slice(0, 4).join('/')}`;
    if (parts[0] === 'mnt' && parts.length > 2) return `/${parts.slice(0, 2).join('/')}`;
  }
  return '/';
}

const GONE = new Set(['ENOENT', 'ENOTDIR']);
async function gone(file, stat) {
  try { return !(await stat(file)).isFile(); }
  catch (error) { return GONE.has(error?.code); }
}
async function reachable(dir, stat) {
  try { return (await stat(dir)).isDirectory(); } catch { return false; }
}

/**
 * Ids of library videos whose file was moved, renamed or deleted. A video is kept when its drive is
 * not connected right now, when the file can't be read for another reason (permissions, a busy disk),
 * or when an edit saved in the library still has a copy to play.
 */
async function missingVideoIds(registry, ids, { stat = fs.stat, platform = process.platform } = {}) {
  const roots = new Map();
  const missing = [];
  for (const id of ids) {
    const entry = registry[id];
    // Not in the registry: unknown here (for example if library.json could not be read), so keep it.
    if (!entry?.path) continue;
    if (!await gone(entry.path, stat)) continue;
    if (entry.converted && entry.convertedKind === 'edited' && !await gone(entry.converted, stat)) continue;
    const root = volumeRoot(entry.path, platform);
    if (!roots.has(root)) roots.set(root, await reachable(root, stat));
    if (roots.get(root)) missing.push(id);
  }
  return missing;
}

module.exports = { volumeRoot, missingVideoIds };
