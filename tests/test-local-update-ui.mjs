// Browser test of one-click in-app Update & Restart for local Plainhand:
// startup banner, busy guard, failure recovery with Try again, live progress,
// calm restart banner (no scary "Plainhand has stopped" alert), and automatic
// reload onto the restarted server with a confirmation toast.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';

const freePort = () => new Promise(resolve => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

const root = await mkdtemp(path.join(tmpdir(), 'plainhand-update-ui-'));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;

let currentVersion = '1.3.0';
let failNextApply = false;
let releaseApply = null;
let app = null;

async function startInstance() {
  const instance = await createPlainhand({
    root,
    providers: fixtureProviders,
    startFeatures: false,
    releaseNotices: true,
    workflowOptions: { agent: fixtureAgent },
    localUpdateOptions: {
      checkFn: async () => ({
        kind: 'installer',
        version: currentVersion,
        latest: 'v1.3.1',
        updateAvailable: currentVersion !== '1.3.1',
      }),
      applyFn: async ({ onStep }) => {
        onStep('Downloading the new release…');
        await new Promise(resolve => { releaseApply = resolve; });
        if (failNextApply) {
          throw new Error('Could not reach https://github.com/akhan157/Plainhand.git');
        }
        onStep('Updating your saved data…');
        currentVersion = '1.3.1';
        return { status: 'updated', install: 'installer', previousVersion: '1.3.0', version: '1.3.1' };
      },
      restartDelayMs: 120,
      restartFn: async () => {
        // Simulate the detached restart helper: wait for old server to close, then start new one on the same port.
        setTimeout(async () => {
          await instance.close();
          app = await startInstance();
        }, 150);
      },
      onRestart: async () => {
        // Handled by restartFn timeout above so the browser briefly observes the restarting state.
      },
    },
  });
  await new Promise(resolve => instance.server.listen(port, '127.0.0.1', resolve));
  return instance;
}

app = await startInstance();
const initialState = await app.workspace.load();
await app.workspace.saveProfile({ ...initialState.profile, ...candidate, name: 'Klara Lindholm' }, initialState.revision);

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
page.setDefaultTimeout(20000);
const pageErrors = [];
page.on('pageerror', error => pageErrors.push(error.message));

try {
  // 1. Startup banner shows Update & restart and Later, with plain language.
  await page.goto(`${base}/#home`);
  const notice = page.getByLabel('Local release update');
  await notice.waitFor();
  const initialBanner = await notice.innerText();
  assert.match(initialBanner, /Plainhand 1\.3\.1 is available\./);
  assert.match(initialBanner, /Your saved work is kept\./);
  assert.ok(await notice.getByRole('button', { name: 'Update & restart' }).isVisible());
  assert.ok(await notice.getByRole('button', { name: 'Later' }).isVisible());

  // 2. Active task blocks Update & restart with a clear inline message.
  await app.workspace.mutate(s => {
    s.tasks.unshift({ id: 'busy-1', kind: 'evaluate', jobId: null, input: {}, status: 'running', message: 'Working', createdAt: new Date().toISOString() });
  });
  await notice.getByRole('button', { name: 'Update & restart' }).click();
  await page.waitForFunction(() => document.querySelector('.update-banner')?.textContent?.includes('task is still running'));
  assert.ok(await notice.getByRole('button', { name: 'Try again' }).isVisible());

  // 3. Clear task; a failed update shows a friendly error and keeps the app usable.
  await app.workspace.mutate(s => { s.tasks[0].status = 'complete'; });
  failNextApply = true;
  await notice.getByRole('button', { name: 'Try again' }).click();
  await page.waitForFunction(() => document.querySelector('.update-banner')?.textContent?.includes('Downloading the new release'));
  releaseApply();
  await page.waitForFunction(() => document.querySelector('.update-banner')?.textContent?.includes('could not reach the internet'));
  assert.ok(await notice.getByRole('button', { name: 'Try again' }).isVisible());

  // Settings → Local app updates reflects the same failure and Update & restart state.
  await page.goto(`${base}/#workspace`);
  await page.getByRole('heading', { name: 'Local app updates' }).waitFor();
  assert.match(await page.locator('.card', { hasText: 'Local app updates' }).innerText(), /Update did not finish/);

  // 4. Retry succeeds: streams progress, shows calm Restarting banner (no offline-banner),
  // reloads automatically against the new server token, and shows confirmation toast.
  failNextApply = false;
  const firstToken = await page.evaluate(() => document.querySelector('meta[name="plainhand-session"]')?.content);
  await notice.getByRole('button', { name: 'Try again' }).click();
  await page.waitForFunction(() => document.querySelector('.update-banner')?.textContent?.includes('Downloading the new release'));
  releaseApply();

  await page.waitForFunction(() => document.querySelector('.update-banner')?.textContent?.includes('Restarting Plainhand'));
  assert.equal(await page.locator('.offline-banner').count(), 0, 'scary offline banner stays hidden during intentional restart');

  // Wait for automatic reload onto the restarted server with a brand-new session token.
  await page.waitForFunction(prev => {
    const next = document.querySelector('meta[name="plainhand-session"]')?.content;
    return Boolean(next && next !== prev);
  }, firstToken, { timeout: 20000 });

  await page.getByRole('heading', { name: 'Local app updates' }).waitFor();
  await page.getByText('Updated to Plainhand 1.3.1.').waitFor({ timeout: 10000 });

  // After reload on 1.3.1, the update banner is gone and Settings confirms latest version.
  await page.waitForTimeout(300);
  assert.equal(await page.getByLabel('Local release update').count(), 0);
  await page.getByRole('button', { name: 'Check local release' }).click();
  await page.getByText('Running version 1.3.1').waitFor();
  await page.getByText('You have the latest local release.').waitFor();

  assert.deepEqual(pageErrors, []);
  console.log('Local Update & Restart browser test passed.');
} finally {
  await browser.close();
  await app?.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
