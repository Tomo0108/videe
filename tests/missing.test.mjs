import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, writeFile, rename, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const { volumeRoot, missingVideoIds } = createRequire(import.meta.url)('../electron/missing.cjs');

test('volume roots: drive letters, shares, Mac volumes, Linux mounts', () => {
  assert.equal(volumeRoot('D:\\Videos\\a.mp4', 'win32'), 'D:\\');
  assert.equal(volumeRoot('\\\\nas\\share\\a.mkv', 'win32'), '\\\\nas\\share\\');
  assert.equal(volumeRoot('/Volumes/USB/Movies/a.mp4', 'darwin'), '/Volumes/USB');
  assert.equal(volumeRoot('/Users/me/Movies/a.mp4', 'darwin'), '/');
  assert.equal(volumeRoot('/media/me/USB/a.mp4', 'linux'), '/media/me/USB');
  assert.equal(volumeRoot('/run/media/me/USB/a.mp4', 'linux'), '/run/media/me/USB');
  assert.equal(volumeRoot('/mnt/data/a.mp4', 'linux'), '/mnt/data');
  assert.equal(volumeRoot('/home/me/a.mp4', 'linux'), '/');
});

test('moved, renamed and deleted files are reported; files still in place are not', async () => {
  const root = await mkdtemp(join(tmpdir(), 'videe-missing-'));
  try {
    for (const name of ['kept.mp4', 'moved.mp4', 'renamed.mkv', 'deleted.mov']) await writeFile(join(root, name), 'x');
    await mkdir(join(root, 'elsewhere'));
    const registry = {
      kept: { path: join(root, 'kept.mp4') },
      moved: { path: join(root, 'moved.mp4') },
      renamed: { path: join(root, 'renamed.mkv') },
      deleted: { path: join(root, 'deleted.mov') },
      folder: { path: join(root, 'gone-folder', 'a.mp4') },
    };
    await rename(join(root, 'moved.mp4'), join(root, 'elsewhere', 'moved.mp4'));
    await rename(join(root, 'renamed.mkv'), join(root, 'new name.mkv'));
    await rm(join(root, 'deleted.mov'));
    const missing = await missingVideoIds(registry, Object.keys(registry));
    assert.deepEqual(missing.sort(), ['deleted', 'folder', 'moved', 'renamed']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('videos on a drive that is not connected, unknown ids and edited copies are kept', async () => {
  const root = await mkdtemp(join(tmpdir(), 'videe-missing-keep-'));
  try {
    await writeFile(join(root, 'edited.mp4'), 'x');
    const registry = {
      usb: { path: '/media/me/Unplugged-Drive/a.mp4' },
      edited: { path: join(root, 'original.mp4'), converted: join(root, 'edited.mp4'), convertedKind: 'edited' },
      optimized: { path: join(root, 'original2.mp4'), converted: join(root, 'edited.mp4'), convertedKind: 'optimized' },
    };
    const missing = await missingVideoIds(registry, ['usb', 'edited', 'optimized', 'not-in-registry'], { platform: 'linux' });
    assert.deepEqual(missing, ['optimized']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('files that cannot be read for other reasons are kept', async () => {
  const stat = async () => { const error = new Error('busy'); error.code = 'EBUSY'; throw error; };
  assert.deepEqual(await missingVideoIds({ a: { path: '/x/a.mp4' } }, ['a'], { stat, platform: 'linux' }), []);
});
