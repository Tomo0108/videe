// In-place renaming: F2 on a card, the info dialog, the sidebar and the collection title.
// Usage: npm run dev, then `npm run test:rename` (needs `npm run test:fixtures`).
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
const sample = readFileSync('tests/fixtures/sample.mp4');
const files = [1, 2, 3, 4].map(n => ({ name: `clip${n}.mp4`, mimeType: 'video/mp4', buffer: sample }));
const ok = (c, m) => { if (!c) { console.error('FAIL', m); process.exitCode = 1; } else console.log('ok', m); };
const browser = await chromium.launch();
const page = await (await browser.newContext({viewport:{width:1280,height:800}})).newPage();
const errors=[]; page.on('pageerror', e => errors.push(e.message));
await page.goto('http://127.0.0.1:5173/?lang=ja');
await page.locator('.no-results').waitFor();
await page.locator('input[type=file]').first().setInputFiles(files);
await page.waitForFunction(() => document.querySelector('.player-view video')?.readyState >= 2);
await page.getByRole('button', { name: 'ライブラリに戻る' }).click();
await page.getByRole('button', { name: 'プレイヤーを閉じる' }).click();
await page.waitForTimeout(600);
// 1. F2 on a card
const open = page.getByRole('button', { name: '「clip2.mp4」を再生' });
await open.focus();
await page.keyboard.press('F2');
const field = page.getByRole('textbox', { name: '動画の名前を変更' });
await field.waitFor();
ok(await field.inputValue() === 'clip2', 'field shows name without extension');
ok(await field.evaluate(el => el.selectionStart === 0 && el.selectionEnd === el.value.length), 'name is selected');
// IME Enter does not commit
await field.fill('旅行');
await field.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, isComposing:true})));
ok(await field.isVisible(), 'IME Enter keeps editing');
await field.fill('旅行の動画');
const t0 = Date.now();
await page.keyboard.press('Enter');
await page.getByText('旅行の動画', {exact:true}).waitFor();
ok(Date.now() - t0 < 1000, `card rename shows at once (${Date.now() - t0} ms)`);
await page.waitForTimeout(100);
ok(await page.evaluate(() => document.activeElement?.classList.contains('video-open')), 'focus returns to card');
// Esc cancels
await page.keyboard.press('F2'); await field.waitFor(); await field.fill('xxx'); await page.keyboard.press('Escape');
ok(await page.getByText('旅行の動画', {exact:true}).isVisible(), 'Esc cancels');
// list layout
await page.getByRole('button', { name: 'リスト表示' }).click(); await page.waitForTimeout(600);
await page.getByRole('checkbox', { name: '「clip3.mp4」を選択' }).focus();
await page.keyboard.press('F2'); await field.waitFor();
await field.fill('リストで変更');
await page.mouse.click(1200, 120); // blur commits
await page.getByText('リストで変更', {exact:true}).waitFor();
ok(true, 'leaving the field saves (list)');
await page.getByRole('button', { name: 'サムネイル表示' }).click();
// 2. info dialog
await page.getByRole('button', { name: '「clip1.mp4」の情報' }).click();
await page.locator('dialog').waitFor();
await page.locator('button.info-name').click();
await field.waitFor();
await field.fill('情報から変更'); await page.keyboard.press('Escape');
ok(await page.locator('dialog').isVisible(), 'Esc in field keeps dialog open');
await page.locator('button.info-name').click(); await field.fill('情報から変更'); await page.keyboard.press('Enter');
await page.locator('button.info-name', {hasText:'情報から変更.mp4'}).waitFor();
ok(true, 'info rename keeps extension');
await page.keyboard.press('Escape'); await page.locator('dialog').waitFor({state:'detached'});
// 3. sidebar folder
await page.getByRole('button', { name: 'フォルダーを作成' }).click();
await page.locator('dialog input').fill('旅行'); await page.keyboard.press('Enter');
await page.waitForTimeout(500);
const row = page.locator('.sidebar-item', {hasText:'旅行'});
await row.dblclick();
const folderField = page.getByRole('textbox', { name: 'フォルダー名を変更' });
await folderField.waitFor();
await folderField.fill('2026 旅行'); await page.keyboard.press('Enter');
await page.locator('.sidebar-item', {hasText:'2026 旅行'}).waitFor();
ok(true, 'sidebar rename');
// 4. header title
await page.locator('.sidebar-item', {hasText:'2026 旅行'}).click();
await page.waitForTimeout(400);
await page.locator('.location-name').hover();
await page.locator('.location-name').click();
await folderField.waitFor();
await folderField.fill('冬の旅行'); await page.keyboard.press('Enter');
await page.locator('.location-name', {hasText:'冬の旅行'}).waitFor();
ok(true, 'header rename');
// persistence
await page.reload(); await page.waitForTimeout(1200);
const body = await page.locator('body').innerText();
ok(['旅行の動画','リストで変更','情報から変更','冬の旅行'].every(n => body.includes(n)), 'names persist after reload');
ok(!errors.length, 'no page errors ' + errors.join('|'));
await browser.close();
