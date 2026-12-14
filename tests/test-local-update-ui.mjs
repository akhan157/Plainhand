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
        updateAvailable: currentVersion === '1.3.0',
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

  // 3b. Same-token recovery: a dropped status poll pushes a second tab into restart-waiting,
  // but the server never restarts (the update fails). The tab must notice the same server
  // answering and show the failure instead of waiting forever. Live events are blocked in
  // this tab so only the restart probe can bring it back. Probes never overlap.
  {
    const glitch = await context.newPage();
    glitch.on('pageerror', error => pageErrors.push(error.message));
    await glitch.route(url => url.pathname === '/api/events', route => route.abort());
    await glitch.goto(`${base}/#home`);
    const glitchNotice = glitch.getByLabel('Local release update');
    await glitchNotice.getByRole('button', { name: 'Try again' }).waitFor();
    await glitchNotice.getByRole('button', { name: 'Try again' }).click();
    await glitch.waitForFunction(() => document.querySelector('.update-banner')?.textContent?.includes('Downloading the new release'));

    let inflight = 0;
    let maxInflight = 0;
    let probes = 0;
    const isPage = url => url.pathname === '/';
    const isStatus = url => url.pathname === '/api/update/status';
    await glitch.route(isPage, async route => {
      probes += 1;
      inflight += 1;
      maxInflight = Math.max(maxInflight, inflight);
      try {
        const response = await route.fetch();
        await new Promise(resolve => setTimeout(resolve, 1200));
        await route.fulfill({ response });
      } catch { /* page closed */ } finally { inflight -= 1; }
    });
    await glitch.route(isStatus, route => route.abort());
    await glitch.waitForFunction(() => document.querySelector('.update-banner')?.textContent?.includes('Restarting Plainhand'));
    // Let a few slow probes run while the update is still going.
    await glitch.waitForTimeout(3000);
    failNextApply = true;
    releaseApply();
    await glitch.unroute(isStatus);
    await glitch.waitForFunction(() => document.querySelector('.update-banner')?.textContent?.includes('could not reach the internet'), null, { timeout: 15000 })
      .catch(async error => { throw new Error(`${error.message}\nbanner: ${await glitch.locator('.update-banner').allInnerTexts()} probes=${probes} max=${maxInflight}`); });
    assert.ok(await glitchNotice.getByRole('button', { name: 'Try again' }).isVisible());
    assert.ok(probes >= 2, `expected repeated restart probes, saw ${probes}`);
    assert.equal(maxInflight, 1, 'restart probes never overlap');
    await glitch.unroute(isPage);

    // 3c. After a reload onto a server that is still on the old version, the toast says so
    // instead of claiming the update worked.
    await glitch.evaluate(() => sessionStorage.setItem('plainhand.updatedToRelease', JSON.stringify({ target: 'v1.3.1', previous: '1.3.0' })));
    await glitch.reload();
    await glitch.getByText('Plainhand restarted, but it is still running 1.3.0, not 1.3.1.').waitFor({ timeout: 10000 });
    assert.equal(await glitch.getByText('Updated to Plainhand 1.3.1.').count(), 0);

    // Pure helpers, loaded in the page as the app loads them.
    const helpers = await glitch.evaluate(async () => {
      const mod = await import('/ui/local-release.mjs');
      const page = token => ({ ok: true, text: async () => `<meta name="plainhand-session" content="${token}">` });
      let reloads = 0;
      let recovers = 0;
      const reload = () => { reloads += 1; };
      return {
        success: mod.completedUpdateMessage({ target: 'v1.3.1', previous: '1.3.0', actual: '1.3.1' }),
        newer: mod.completedUpdateMessage({ target: 'v1.3.1', previous: '1.3.0', actual: '1.3.2' }),
        stale: mod.completedUpdateMessage({ target: 'v1.3.1', previous: '1.3.0', actual: '1.3.0' }),
        unknown: mod.completedUpdateMessage({ target: 'v1.3.1', previous: '1.3.0', actual: null }),
        legacy: mod.parseUpdatedTo('v1.3.1'),
        stored: mod.parseUpdatedTo(JSON.stringify({ target: 'v1.3.1', previous: '1.3.0' })),
        fresh: await mod.probeRestart({ fetchImpl: async () => page('new'), currentToken: 'old', reload }),
        same: await mod.probeRestart({ fetchImpl: async () => page('old'), currentToken: 'old', reload, recover: async () => { recovers += 1; return false; } }),
        recovered: await mod.probeRestart({ fetchImpl: async () => page('old'), currentToken: 'old', reload, recover: async () => { recovers += 1; return true; } }),
        down: await mod.probeRestart({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); }, currentToken: 'old', reload }),
        reloads,
        recovers,
      };
    });
    assert.deepEqual(helpers.success, { ok: true, text: 'Updated to Plainhand 1.3.1.' });
    assert.deepEqual(helpers.newer, { ok: true, text: 'Updated to Plainhand 1.3.2.' });
    assert.equal(helpers.stale.ok, false);
    assert.match(helpers.stale.text, /still running 1\.3\.0, not 1\.3\.1/);
    assert.deepEqual(helpers.unknown, { ok: true, text: 'Plainhand restarted.' });
    assert.deepEqual(helpers.legacy, { target: 'v1.3.1', previous: null });
    assert.deepEqual(helpers.stored, { target: 'v1.3.1', previous: '1.3.0' });
    assert.equal(helpers.fresh, 'reloaded');
    assert.equal(helpers.same, 'same');
    assert.equal(helpers.recovered, 'recovered');
    assert.equal(helpers.down, 'down');
    assert.equal(helpers.reloads, 1);
    assert.equal(helpers.recovers, 2);
    await glitch.close();
  }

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

  assert.equal(await page.getByRole('link', { name: 'Stable downloads and release notes' }).getAttribute('href'), 'https://github.com/akhan157/Plainhand/releases/latest');
  assert.equal(await page.getByRole('link', { name: 'browser preview guide' }).getAttribute('href'), 'https://github.com/akhan157/Plainhand/blob/main/docs/store/browser-previews.md');

  // An opt-in build can be ahead of stable without an available update.
  currentVersion = '1.3.2-beta.1';
  await page.getByRole('button', { name: 'Check local release' }).click();
  await page.getByText('Running version 1.3.2-beta.1').waitFor();
  await page.getByText('The latest stable release is Plainhand 1.3.1.').waitFor();
  assert.equal(await page.getByText('You have the latest local release.').count(), 0);
  assert.equal(await page.getByLabel('Local release update').count(), 0);
  assert.deepEqual(pageErrors, []);
  console.log('Local Update & Restart browser test passed.');
} finally {
  await browser.close();
  await app?.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
