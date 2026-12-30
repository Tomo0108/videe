// Desktop: videos whose file was moved, renamed or deleted leave the library by themselves.
import { _electron as electron } from '@playwright/test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
const userData = await mkdtemp('/tmp/videe-missing-test-');
const dir = join(userData, 'videos'); await mkdir(dir);
const names = ['keep.mp4', 'move.mp4', 'delete.mp4', 'later.mp4'];
for (const name of names) await copyFile(resolve('tests/fixtures/sample.mp4'), join(dir, name));
const app = await electron.launch({ args: ['.'], env: { ...process.env, VIDEE_TEST_USER_DATA: userData, VIDEE_LANG: 'en' } });
const page = await app.firstWindow(); const errors = []; page.on('pageerror', e => errors.push(e.message));
const card = name => page.getByRole('button', { name: `Play ${name}`, exact: true });
const focus = () => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.webContents.executeJavaScript("window.dispatchEvent(new Event('focus'))"); });
try {
  await page.getByRole('button', { name: 'Open folder', exact: true }).waitFor();
  await app.evaluate(({ dialog }, files) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files }); }, names.slice(0, 3).map(name => join(dir, name)));
  await page.getByRole('button', { name: 'Open video', exact: true }).click();
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  if (await page.locator('.player-view').count()) await page.getByRole('button', { name: /^(Back|Back to library|Close)/ }).first().click().catch(() => {});
  for (const name of names.slice(0, 3)) await card(name).waitFor();
  // Moved and deleted while the app is in the background: gone when the window comes back.
  await mkdir(join(dir, 'moved')); await rename(join(dir, 'move.mp4'), join(dir, 'moved', 'move.mp4'));
  await rm(join(dir, 'delete.mp4'));
  await page.waitForTimeout(3100); await focus();
  await page.getByText('Removed 2 videos from the library', { exact: false }).waitFor({ timeout: 10000 });
  await card('move.mp4').waitFor({ state: 'detached' }); await card('delete.mp4').waitFor({ state: 'detached' });
  assert.equal(await card('keep.mp4').count(), 1);
  // Deleted while the app is closed: gone at the next launch.
  await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, join(dir, 'later.mp4'));
  await page.getByRole('button', { name: 'Open video', exact: true }).click();
  await page.waitForTimeout(800);
  await page.reload();
  await card('later.mp4').waitFor();
  await rm(join(dir, 'later.mp4'));
  await page.reload();
  await page.getByText('Removed a video from the library', { exact: false }).waitFor({ timeout: 10000 });
  await card('later.mp4').waitFor({ state: 'detached' });
  assert.equal(await card('keep.mp4').count(), 1);
  assert.deepEqual(errors, []);
  console.log('PASS: moved and deleted files leave the library on focus and at launch; files still in place stay.');
} finally { await app.close(); await rm(userData, { recursive: true, force: true }); }
