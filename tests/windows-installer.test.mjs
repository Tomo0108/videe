import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const main = readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8');

// electron-builder only passes --keep-shortcuts to the old uninstaller when the installer
// does not offer a folder choice. Without it, every manual update deletes the Start menu
// shortcut and Windows drops the taskbar pin with it.
test('Windows updates keep the shortcuts so the taskbar pin survives', () => {
  assert.equal(pkg.build.nsis.allowToChangeInstallationDirectory, false);
});

test('the app uses the same AppUserModelID as its shortcut', () => {
  assert.ok(main.includes(`app.setAppUserModelId('${pkg.build.appId}')`));
});
