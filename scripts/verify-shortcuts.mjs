// Keyboard and touch shortcuts: keys keep working after clicking a control, Esc / Alt+← go back,
// library keys (Ctrl+A, Esc, /, Delete), width-insensitive search, "Start over" when resuming,
// N / P between videos and double-tap seeking on touch screens.
// Usage: npm run dev, then `npm run test:shortcuts` (needs `npm run test:fixtures`).
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
const sample = readFileSync('tests/fixtures/sample.mp4');
const files = [1, 2, 3].map(n => ({ name: `clip${n}.mp4`, mimeType: 'video/mp4', buffer: sample }));
const ok = (c, m) => { if (!c) { console.error('FAIL', m); process.exitCode = 1; } else console.log('ok', m); };
const url = `${process.env.VIDEE_URL || 'http://127.0.0.1:5173'}/?lang=ja`;
const browser = await chromium.launch();
const errors = [];
const video = page => page.locator('.player-view video');
const ready = page => page.waitForFunction(() => document.querySelector('.player-view video')?.readyState >= 2);
const time = page => video(page).evaluate(v => v.currentTime);

{
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  await page.locator('.no-results').waitFor();
  await page.locator('input[type=file]').first().setInputFiles(files);
  await ready(page);
  await video(page).evaluate(v => { v.pause(); v.currentTime = 1; });
  await page.mouse.move(640, 400);
  // 1. Clicking a control leaves the shortcuts working.
  await page.getByRole('button', { name: 'ミュート', exact: true }).click();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(200);
  ok(Math.abs(await time(page) - 11) < 0.3, 'ArrowRight seeks after clicking a control');
  await page.keyboard.press('j');
  await page.waitForTimeout(200);
  ok(Math.abs(await time(page) - 1) < 0.3, 'J goes back 10 seconds');
  await page.keyboard.press('Shift+ArrowRight');
  await page.waitForTimeout(200);
  ok(await time(page) > 11, 'Shift+→ jumps ahead (clamped to the end)');
  // 2. N / P move between videos.
  const title = () => page.locator('.player-heading h1').textContent();
  const first = await title();
  ok(!/\.mp4$/.test(first || ''), 'player title has no file extension');
  await page.keyboard.press('n');
  await page.waitForFunction(old => document.querySelector('.player-heading h1')?.textContent !== old, first);
  ok(await title() !== first, 'N opens the next video');
  await ready(page);
  await page.keyboard.press('p');
  await page.waitForFunction(old => document.querySelector('.player-heading h1')?.textContent === old, first);
  ok(true, 'P opens the previous video');
  await ready(page);
  // 3. Esc returns to the library (as the mini player).
  await page.keyboard.press('Escape');
  await page.locator('.library-section').waitFor();
  ok(await page.locator('.mini-player').isVisible(), 'Esc returns to the library and keeps the mini player');
  // Resume offer: a video left at 7 s offers to start over.
  await page.getByRole('button', { name: 'プレイヤーを元に戻す' }).click();
  await ready(page);
  await video(page).evaluate(v => { v.pause(); v.currentTime = 7; });
  await page.waitForTimeout(200);
  await page.keyboard.press('Alt+ArrowLeft');
  await page.locator('.library-section').waitFor();
  ok(true, 'Alt+← returns to the library');
  await page.getByRole('button', { name: 'プレイヤーを閉じる' }).click();
  await page.waitForTimeout(400);
  await page.locator('.video-card .video-open').first().click();
  await ready(page);
  const toast = page.locator('.toast');
  await toast.waitFor({ timeout: 3000 }).catch(() => {});
  ok(/から再開しました/.test(await toast.textContent().catch(() => '') || ''), 'resuming shows "Resumed from"');
  await page.getByRole('button', { name: '最初から' }).click();
  await page.waitForTimeout(200);
  ok(await time(page) < 0.5, '"Start over" goes back to the start');
  await page.keyboard.press('Escape');
  await page.locator('.library-section').waitFor();
  await page.getByRole('button', { name: 'プレイヤーを閉じる' }).click();
  await page.waitForTimeout(400);
  // 4. Library keys.
  await page.locator('body').click({ position: { x: 900, y: 700 } });
  await page.keyboard.press('Control+a');
  ok(await page.locator('.video-card.selected').count() === 3, 'Ctrl+A selects every video shown');
  await page.keyboard.press('Delete');
  ok(await page.getByRole('dialog', { name: 'ライブラリから削除' }).isVisible(), 'Delete asks to remove the selection');
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  ok(await page.locator('.video-card.selected').count() === 0, 'Esc clears the selection');
  await page.keyboard.press('/');
  ok(await page.evaluate(() => document.activeElement?.matches('.search-box input')), '/ focuses search');
  await page.keyboard.type('ＣＬＩＰ２');
  await page.waitForTimeout(200);
  ok(await page.locator('.video-card').count() === 1, 'full-width search matches');
  await page.keyboard.press('Escape');
  await page.locator('body').click({ position: { x: 900, y: 700 } });
  await page.keyboard.press('Control+f');
  ok(await page.evaluate(() => document.activeElement?.matches('.search-box input')), 'Ctrl+F focuses search');
}

{
  // 5. Touch: double-tap the right side to go forward 10 seconds.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  await page.locator('.no-results').waitFor();
  await page.locator('input[type=file]').first().setInputFiles([files[0]]);
  await ready(page);
  await video(page).evaluate(v => { v.pause(); v.currentTime = 1; });
  const box = await page.locator('.video-surface').boundingBox();
  const x = box.x + box.width * 0.85, y = box.y + box.height / 2;
  await page.touchscreen.tap(x, y);
  await page.waitForTimeout(80);
  await page.touchscreen.tap(x, y);
  await page.waitForTimeout(300);
  ok(Math.abs(await time(page) - 11) < 0.3, 'double-tap on the right goes forward 10 seconds');
  ok(!(await page.evaluate(() => !!document.fullscreenElement)), 'double-tap on a side does not go full screen');
  const left = box.x + box.width * 0.15;
  await page.touchscreen.tap(left, y);
  await page.waitForTimeout(80);
  await page.touchscreen.tap(left, y);
  await page.waitForTimeout(300);
  ok(Math.abs(await time(page) - 1) < 0.3, 'double-tap on the left goes back 10 seconds');
}

ok(!errors.length, `no page errors ${errors.join(' | ')}`);
await browser.close();
