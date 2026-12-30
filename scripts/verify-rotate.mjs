// Rotate video: the picture turns 90° at a time, stays inside the player, and the turn is remembered.
// Run with `npm run dev` (127.0.0.1:5173) and fixtures from `npm run test:fixtures`.
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const out = process.argv[2] || '/tmp';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = []; page.on('pageerror', error => errors.push(error.message));
const video = () => page.locator('.player-view video');
const loaded = () => page.waitForFunction(() => document.querySelector('.player-view video')?.readyState >= 2);
const turn = () => video().evaluate(v => getComputedStyle(v).transform);
const box = () => page.evaluate(() => { const v = document.querySelector('.player-view video').getBoundingClientRect(); const s = document.querySelector('.video-surface').getBoundingClientRect(); return { v: { w: v.width, h: v.height }, s: { w: s.width, h: s.height } }; });
const thumbShape = name => page.evaluate(async n => { const img = document.querySelector(`[aria-label="Play ${n}"] img`); if (!img) return null; await img.decode(); return img.naturalWidth / img.naturalHeight; }, name);
const settle = () => page.waitForTimeout(450);
try {
  await page.goto('http://127.0.0.1:5173/?lang=en');
  const buffer = await readFile('tests/fixtures/sample.mp4');
  await page.locator('input[type=file]').first().setInputFiles([{ name: 'Clip.mp4', mimeType: 'video/mp4', buffer }]);
  await loaded(); await video().evaluate(v => v.pause());
  const dims = await video().evaluate(v => ({ w: v.videoWidth, h: v.videoHeight }));
  const rotate = page.getByRole('button', { name: 'Rotate video', exact: true });
  if (!(await rotate.isVisible())) await page.getByRole('button', { name: 'More controls' }).click();
  await rotate.click(); await settle();
  // The element box is the player area; the turned picture inside must fit in it.
  const m = await turn(); const [a, b] = m.match(/matrix\(([^)]+)\)/)[1].split(',').map(Number);
  const scale = Math.hypot(a, b); assert.ok(Math.abs(a) < 1e-6 && b > 0, `turned 90°: ${m}`);
  const { s } = await box();
  const upright = Math.min(s.w / dims.w, s.h / dims.h);
  const shown = { w: dims.h * upright * scale, h: dims.w * upright * scale };
  assert.ok(shown.w <= s.w + 1 && shown.h <= s.h + 1, `fits: ${JSON.stringify({ shown, s })}`);
  assert.ok(Math.abs(shown.h - s.h) < 1.5 || Math.abs(shown.w - s.w) < 1.5, 'fills one side');
  await page.screenshot({ path: `${out}/rotate-90-1280.png` });
  // Keyboard: R turns it again (180°).
  await page.locator('.player-stage').click({ position: { x: 20, y: 20 } }).catch(() => {});
  await page.locator('body').press('r'); await settle();
  const half = (await turn()).match(/matrix\(([^)]+)\)/)[1].split(',').map(Number);
  assert.ok(half[0] < -0.99, `180°: ${half}`);
  await page.locator('body').press('r'); await settle();
  // Remembered after reload (270°), and the library preview is turned too.
  await page.reload(); await page.locator('.library-section').waitFor();
  await page.waitForFunction(() => document.querySelector('[aria-label="Play Clip.mp4"] img'));
  const ratio = await thumbShape('Clip.mp4');
  assert.ok(ratio < 1, `portrait preview, got ${ratio}`);
  await page.screenshot({ path: `${out}/rotate-library-1280.png` });
  await page.getByRole('button', { name: 'Play Clip.mp4' }).click(); await loaded();
  const back = (await turn()).match(/matrix\(([^)]+)\)/)[1].split(',').map(Number);
  assert.ok(Math.abs(back[0]) < 1e-6 && back[1] < 0, `270° after reload: ${back}`);
  // Phone size.
  await page.setViewportSize({ width: 390, height: 844 }); await settle();
  const phone = await box(); const ps = Math.hypot(back[0], back[1]);
  await page.screenshot({ path: `${out}/rotate-270-390.png` });
  assert.ok(phone.s.w > 0 && ps > 0);
  // Back to upright.
  if (!(await rotate.isVisible())) await page.getByRole('button', { name: 'More controls' }).click();
  await rotate.click(); await settle();
  const upright2 = (await turn()).match(/matrix\(([^)]+)\)/)[1].split(',').map(Number);
  assert.ok(upright2[0] > 0.99 && Math.abs(upright2[1]) < 1e-6, `upright: ${upright2}`);
  assert.deepEqual(errors, []);
  console.log('rotate ok');
} finally { await browser.close(); }
