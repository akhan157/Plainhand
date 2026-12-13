// Loads the real unpacked extension in Chromium: the manifest is accepted, the
// background service worker starts without errors, and the toolbar popup renders.
// Catches packaging mistakes (missing action, wrong icon types, bad permissions)
// that tests of the fill logic alone cannot see.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { attachBrowserCoverage } from './helpers/browser-coverage.mjs';

const EXTENSION = new URL('../extension/', import.meta.url).pathname;

test('manifest is store-ready: PNG icons, toolbar popup, no unused permissions', async () => {
  const manifest = JSON.parse(await readFile(path.join(EXTENSION, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.description.length <= 132, 'Chrome Web Store limit is 132 characters');
  for (const icon of [...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon)]) assert.match(icon, /\.png$/);
  assert.equal(manifest.action.default_popup, 'popup/popup.html');
  assert.deepEqual([...manifest.permissions].sort(), ['activeTab', 'identity', 'scripting', 'storage']);
  // Only this computer is a fixed host: local Plainhand, at 127.0.0.1 (a typed
  // "localhost" is rewritten to it, so no second host is asked for). Application sites
  // are optional and requested at the moment of use; nothing asks for every site.
  assert.deepEqual(manifest.host_permissions, ['http://127.0.0.1/*']);
  assert.ok(manifest.optional_host_permissions.includes('https://*.myworkdayjobs.com/*'));
  for (const pattern of [...manifest.host_permissions, ...manifest.optional_host_permissions]) assert.doesNotMatch(pattern, /<all_urls>|^\*:|^https?:\/\/\*\//, pattern);
  assert.equal(manifest.content_scripts, undefined, 'scripts are injected on a popup click only');
  assert.doesNotMatch(manifest.content_security_policy.extension_pages, /unsafe-eval|https?:/, 'no remote code');
  const { validExtensionVersion } = await import('../scripts/extension-version.mjs');
  assert.ok(validExtensionVersion(manifest.version));
  for (const invalid of ['0.0.0', '1.2.65536', '1.02.3', 'dev', null]) assert.equal(validExtensionVersion(invalid), false);
});

test('every local address a person types is sent to 127.0.0.1, the one host the extension may fetch', async () => {
  const { normalizeLocal, DEFAULT_LOCAL } = await import('../extension/background/local.js');
  assert.equal(DEFAULT_LOCAL, 'http://127.0.0.1:3210');
  for (const [typed, site] of [
    ['', 'http://127.0.0.1:3210'], ['3211', 'http://127.0.0.1:3211'],
    ['http://localhost:3210', 'http://127.0.0.1:3210'], ['localhost:3212', 'http://127.0.0.1:3212'], ['http://LOCALHOST:3213/', 'http://127.0.0.1:3213'],
    ['http://[::1]:3214', 'http://127.0.0.1:3214'], ['http://127.0.0.1:3215/settings', 'http://127.0.0.1:3215'],
  ]) assert.equal(normalizeLocal(typed), site, typed);
  const manifest = JSON.parse(await readFile(path.join(EXTENSION, 'manifest.json'), 'utf8'));
  for (const typed of ['localhost:3210', 'http://localhost', '[::1]:9']) {
    const pattern = new URL(normalizeLocal(typed));
    assert.ok(manifest.host_permissions.includes(`${pattern.protocol}//${pattern.hostname}/*`), typed);
  }
  for (const typed of ['https://127.0.0.1:3210', 'http://192.168.1.5:3210', 'http://evil.example', 'http://localhost.evil.example']) assert.throws(() => normalizeLocal(typed), /this computer|127\.0\.0\.1/, typed);
});

test('the extension installs, its service worker starts and the popup renders', { timeout: 60000 }, async () => {
  const profile = await mkdtemp(path.join(tmpdir(), 'plainhand-ext-'));
  const context = attachBrowserCoverage(await chromium.launchPersistentContext(profile, {
    headless: true,
    channel: 'chromium', // the headless shell does not run extensions
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  }), 'extension-load');
  try {
    let [worker] = context.serviceWorkers();
    worker ||= await context.waitForEvent('serviceworker', { timeout: 20000 });
    const id = new URL(worker.url()).host;
    assert.match(id, /^[a-p]{32}$/);
    // Without an "action" in the manifest chrome.action is undefined and the toolbar button does nothing.
    assert.equal(await worker.evaluate(() => typeof chrome.action?.setBadgeText), 'function');
    const errors = [];
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`chrome-extension://${id}/popup/popup.html`);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(500);
    assert.deepEqual(errors, []);
    assert.match(await page.locator('body').innerText(), /Plainhand|Sign in/i);
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
