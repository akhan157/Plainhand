// Multi-browser QA regressions for Plainhand web UI:
// fresh fictional users (no seeded success, no external submissions, no paid AI),
// browser diversity (Chromium + Firefox when available), keyboard-only navigation,
// mobile viewports (390px + 320px), interrupted low-fit paths, back/forward/refresh,
// multiple roles, error recovery, and WCAG 2.0/2.1 A/AA accessibility via axe-core.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { chromium, firefox, webkit } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { fixtureApplicationBrowser } from '../plainhand/test-browser-fixture.mjs';

async function findCachedFirefox() {
  const cacheDir = path.join(homedir(), '.cache', 'ms-playwright');
  try {
    const entries = await fs.readdir(cacheDir);
    for (const dir of entries.filter(e => e.startsWith('firefox-')).sort().reverse()) {
      const exe = path.join(cacheDir, dir, 'firefox', 'firefox');
      try {
        await fs.access(exe);
        return exe;
      } catch {}
    }
  } catch {}
  return null;
}

async function findWebKitLibDir() {
  if (process.platform !== 'linux') return null;
  const candidates = [
    process.env.PLAINHAND_WEBKIT_LIB_DIR,
    path.join(homedir(), '.local', 'lib', 'playwright-webkit-libs'),
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      await fs.access(path.join(dir, 'libicudata.so.74'));
      return dir;
    } catch {}
  }
  return null;
}

async function launchBrowser(kind) {
  if (kind === 'webkit') {
    try {
      return await webkit.launch({ headless: true });
    } catch (err) {
      const libDir = await findWebKitLibDir();
      if (!libDir) throw err;
      const wpeDir = path.join(path.dirname(webkit.executablePath()), 'minibrowser-wpe');
      const miniBrowserBin = path.join(wpeDir, 'bin', 'MiniBrowser');
      await fs.access(miniBrowserBin);
      const ldParts = [
        path.join(wpeDir, 'lib'),
        path.join(wpeDir, 'sys', 'lib'),
        libDir,
      ];
      return webkit.launch({
        headless: true,
        executablePath: miniBrowserBin,
        env: {
          ...process.env,
          WEBKIT_EXEC_PATH: path.join(wpeDir, 'bin'),
          WEBKIT_INJECTED_BUNDLE_PATH: path.join(wpeDir, 'lib'),
          WEBKIT_INSPECTOR_RESOURCES_PATH: path.join(wpeDir, 'share'),
          WEBKIT_FORCE_COMPLEX_TEXT: '1',
          LD_LIBRARY_PATH: ldParts.join(':'),
        },
      });
    }
  }
  if (kind === 'chromium') return chromium.launch({ headless: true });
  if (kind === 'firefox') {
    try {
      return await firefox.launch({ headless: true });
    } catch {
      const exe = await findCachedFirefox();
      if (!exe) return null;
      return firefox.launch({ headless: true, executablePath: exe });
    }
  }
  return null;
}

async function assertNoAxeViolations(page, label) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  assert.equal(
    result.violations.length,
    0,
    `${label}: expected 0 WCAG A/AA violations, got ${result.violations.map(v => `${v.id} (${v.impact})`).join(', ')}`
  );
}

async function assertNoHorizontalOverflow(page, label) {
  const { vw, sw } = await page.evaluate(() => ({
    vw: window.innerWidth,
    sw: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
  }));
  assert.ok(sw <= vw + 1, `${label}: horizontal overflow detected (scrollWidth=${sw}px > innerWidth=${vw}px)`);
}

async function runFreshUserBrowserChallenge(browserName, t) {
  const browser = await launchBrowser(browserName);
  if (!browser) {
    if (process.env.PLAINHAND_CROSS_BROWSER) assert.fail(`${browserName} is required for cross-browser QA`);
    t.skip(`${browserName} executable is not installed on this host`);
    return;
  }

  const root = await fs.mkdtemp(path.join(tmpdir(), `plainhand-qa-reg-${browserName}-`));
  const ats = fixtureApplicationBrowser({ gated: true });
  const marenEvidence = [{ sourceId: 'cv', quote: 'led glass-ceramic thermal cycling tests and reduced kiln defect rates by 19%.' }];
  let failEvalOnce = true;

  const customAgent = (provider, instruction, data, options) => {
    if (instruction.includes('Evaluate this') && failEvalOnce) {
      failEvalOnce = false;
      throw new Error('Synthetic temporary provider outage');
    }
    if (instruction.includes('Evaluate this') && JSON.stringify(data || '').includes('Vesper Capital')) {
      return {
        score: 2.4,
        recommendation: 'Skip',
        summary: 'Quantitative trading role does not match materials engineering background.',
        matches: [{ text: 'Analytical measurement discipline', evidence: marenEvidence }],
        gaps: ['Requires C++ low-latency trading systems', 'Requires derivatives pricing'],
        questions: [],
        legitimacyNotes: ['Synthetic local test role.'],
      };
    }
    return fixtureAgent(provider, instruction, data, options);
  };

  const app = await createPlainhand({
    root,
    providers: fixtureProviders,
    browser: ats.application,
    workflowOptions: {
      agent: customAgent,
      verifier: async () => ({
        state: 'active',
        legitimacy: 'official-ats-unconfirmed-employer',
        description: 'Materials and thermal processing engineering role description. '.repeat(6),
        checkedAt: new Date().toISOString(),
        reason: 'Synthetic local verification.',
      }),
    },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const pageErrors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => pageErrors.push(error.message));

    // 1. Fresh empty user boot & light/dark axe scan
    await page.goto(base);
    await page.getByRole('heading', { level: 1 }).waitFor();
    await assertNoAxeViolations(page, `${browserName}:home-empty-light`);
    await page.getByRole('button', { name: 'Switch to dark mode', exact: true }).click();
    await assertNoAxeViolations(page, `${browserName}:home-empty-dark`);
    await page.getByRole('button', { name: 'Switch to light mode', exact: true }).click();

    // 2. Keyboard-only Skip-to-content on non-home view (#jobs) must keep the view & focus #main
    await page.goto(`${base}/#jobs`);
    await page.reload();
    await page.getByRole('heading', { level: 1, name: /Jobs/i }).waitFor();
    await page.keyboard.press('Tab');
    const focusedSkip = await page.evaluate(() => document.activeElement?.className || '');
    assert.match(focusedSkip, /skip-link/, 'First Tab stop on fresh load should be skip-link');
    await page.keyboard.press('Enter');
    await page.locator('#main:focus').waitFor();
    const afterSkip = await page.evaluate(() => ({
      hash: location.hash,
      h1: document.querySelector('h1')?.textContent?.trim(),
      activeId: document.activeElement?.id,
    }));
    assert.equal(afterSkip.hash, '#jobs', 'Skip-to-content must not rewrite hash to #main or navigate to Home');
    assert.match(afterSkip.h1 || '', /Jobs/i, 'Skip-to-content must keep the user on Jobs');
    assert.equal(afterSkip.activeId, 'main', 'Skip-to-content must move focus to #main');

    // 3. Fresh fictional user connects synthetic AI & completes profile via UI (no seeded success)
    await page.goto(`${base}/#connections`);
    await page.getByRole('heading', { level: 1 }).waitFor();
    const connection = page.waitForResponse(`${base}/api/provider/test`);
    await page.getByRole('button', { name: 'Check and use', exact: true }).first().click();
    assert.ok((await connection).ok());
    // Provider verification still refreshes the workspace after the HTTP response.
    // Wait for the UI to acknowledge the new revision before editing the profile.
    await page.getByText(/works\. .*Next: build your profile\./).waitFor();

    await page.goto(`${base}/#profile`);
    await page.getByRole('heading', { level: 1 }).waitFor();
    await page.getByLabel('Full name', { exact: true }).fill('Maren Solvang');
    await page.getByLabel('Email', { exact: true }).fill('maren.solvang@nordicmail.example');
    await page.getByLabel('Location', { exact: true }).fill('Portland, OR');
    await page.getByLabel('Roles you’re looking for', { exact: true }).fill('Materials Engineer, Process Engineer');
    await page.getByLabel('Your resume', { exact: true }).fill(
      'Maren Solvang\nPortland, OR | maren.solvang@nordicmail.example\nMaterials Engineer at Cascade Thermal (2022-2026): led glass-ceramic thermal cycling tests and reduced kiln defect rates by 19%.'
    );
    const savedProfile = page.waitForResponse(`${base}/api/profile`);
    await page.getByRole('button', { name: 'Save my profile', exact: true }).click();
    const saved = await savedProfile;
    if (!saved.ok()) assert.fail(`Profile save returned ${saved.status()}: ${(await saved.json()).error}`);
    assert.equal((await app.workspace.load()).profile.name, 'Maren Solvang');

    // 4. Browser Back dismisses an open modal dialog cleanly instead of leaving it orphaned
    await page.goto(`${base}/#home`);
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Jobs', exact: true }).click();
    await page.waitForFunction(() => location.hash === '#jobs');
    await page.getByRole('button', { name: 'Add a job', exact: true }).click();
    await page.getByRole('dialog').waitFor();
    await page.goBack();
    await page.waitForFunction(() => location.hash === '#home');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('dialog').count(), 0, 'Modal dialog must close when Browser Back changes route');
    const backCurrent = await page.locator('nav[aria-label="Main navigation"] a[aria-current="page"]').textContent();
    assert.match(backCurrent || '', /Home/i);
    await page.goForward();
    await page.waitForFunction(() => location.hash === '#jobs');
    const fwdCurrent = await page.locator('nav[aria-label="Main navigation"] a[aria-current="page"]').textContent();
    assert.match(fwdCurrent || '', /Jobs/i);

    // 5. Add multiple roles with validation error recovery, 503 server error recovery, and dialog Tab trap
    await page.getByRole('button', { name: 'Add a job', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await assertNoAxeViolations(page, `${browserName}:add-job-dialog`);
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      const inDialog = await page.evaluate(() => !!document.activeElement?.closest?.('[role="dialog"]'));
      assert.equal(inDialog, true, 'Tab focus must remain trapped inside open modal dialog');
    }

    // Invalid URL rejected, then recovered
    await dialog.getByLabel('Job posting URL', { exact: true }).fill('javascript:alert(1)');
    await dialog.getByLabel('Company', { exact: true }).fill('Vesper Capital');
    await dialog.getByLabel('Role', { exact: true }).fill('Senior Quant Trader');
    await dialog.getByLabel('Job description', { exact: true }).fill('Low-latency C++ derivatives pricing.');
    await dialog.getByRole('button', { name: 'Save role', exact: true }).click();
    await dialog.locator('[role="alert"]').waitFor();
    assert.equal(await dialog.isVisible(), true, 'Dialog stays open on invalid URL');

    await dialog.getByLabel('Job posting URL', { exact: true }).fill('https://jobs.vesper-capital.example/quant-9');
    await dialog.getByRole('button', { name: 'Save role', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });

    // Simulated 503 on POST /api/jobs preserves dialog & draft, then retry succeeds
    // Inject at the local server so a service worker cannot bypass page.route.
    const [serve] = app.server.listeners('request');
    assert.equal(app.server.listenerCount('request'), 1);
    app.server.off('request', serve);
    function failSaveOnce(req, res) {
      if (req.method !== 'POST' || req.url !== '/api/jobs') return serve.call(this, req, res);
      app.server.off('request', failSaveOnce);
      app.server.on('request', serve);
      req.resume();
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Temporary local busy error' }));
    }
    app.server.on('request', failSaveOnce);
    await page.getByRole('button', { name: 'Add a job', exact: true }).click();
    await dialog.waitFor();
    await dialog.getByLabel('Job posting URL', { exact: true }).fill('https://jobs.solis-glassworks.example/mat-1');
    await dialog.getByLabel('Company', { exact: true }).fill('Solis Glassworks International Ceramics Division');
    await dialog.getByLabel('Role', { exact: true }).fill('Principal Glass-Ceramic Thermal Processing Engineer');
    await dialog.getByLabel('Job description', { exact: true }).fill('Lead glass-ceramic thermal cycling tests and SPC.');
    await dialog.getByRole('button', { name: 'Save role', exact: true }).click();
    await dialog.locator('[role="alert"]').filter({ hasText: 'Temporary local busy error' }).waitFor();
    assert.equal(await dialog.getByLabel('Role', { exact: true }).inputValue(), 'Principal Glass-Ceramic Thermal Processing Engineer');
    await dialog.getByRole('button', { name: 'Save role', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });


    // Add third role for clear/delete checks
    await page.getByRole('button', { name: 'Add a job', exact: true }).click();
    await dialog.waitFor();
    await dialog.getByLabel('Job posting URL', { exact: true }).fill('https://jobs.alder-ceramics.example/lab-3');
    await dialog.getByLabel('Company', { exact: true }).fill('Alder Ceramics');
    await dialog.getByLabel('Role', { exact: true }).fill('Lab Process Coordinator');
    await dialog.getByLabel('Job description', { exact: true }).fill('Coordinate ceramic kiln schedules.');
    await dialog.getByRole('button', { name: 'Save role', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });

    // Keyboard arrow navigation on Role filter tabs
    const allTab = page.getByRole('tab', { name: /^All/i });
    await page.locator('.panel-title:focus').filter({ hasText: 'Lab Process Coordinator' }).waitFor();
    await allTab.focus();
    await page.keyboard.press('ArrowRight');
    const nextTabText = await page.evaluate(() => document.activeElement?.textContent?.trim() || '');
    assert.match(nextTabText, /To evaluate/i, 'ArrowRight on Role filter tabs must focus next tab');
    await page.keyboard.press('Home');

    // 6. Interrupted low-fit path: eval error -> retry -> missing reason guard -> role switch -> reload -> select -> blank guard
    await page.getByRole('button', { name: 'Senior Quant Trader', exact: true }).click();
    const panel = page.locator('aside.context');
    await panel.getByRole('button', { name: /Evaluate/i }).first().click();
    await panel.getByRole('button', { name: /Try again/i }).waitFor({ timeout: 15000 });
    await panel.getByRole('button', { name: /Try again/i }).click();
    await panel.getByText('2.4').first().waitFor({ timeout: 15000 });

    await panel.getByRole('button', { name: /Choose this role/i }).click();
    const missingReasonAlert = await panel.locator('[role="alert"]').textContent();
    assert.match(missingReasonAlert || '', /reason/i);

    await panel.getByLabel(/Why pursue this role/i).fill('Referral from former lab director');
    await page.getByRole('button', { name: 'Principal Glass-Ceramic Thermal Processing Engineer', exact: true }).click();
    await panel.getByRole('heading', { name: 'Principal Glass-Ceramic Thermal Processing Engineer' }).waitFor();
    await page.getByRole('button', { name: 'Senior Quant Trader', exact: true }).click();
    await panel.getByRole('heading', { name: 'Senior Quant Trader' }).waitFor();
    assert.equal(await panel.getByLabel(/Why pursue this role/i).inputValue(), 'Referral from former lab director');

    await page.reload();
    await panel.getByRole('heading', { name: 'Senior Quant Trader' }).waitFor({ timeout: 10000 });
    assert.equal(await panel.getByLabel(/Why pursue this role/i).inputValue(), 'Referral from former lab director');

    await panel.getByRole('button', { name: /Choose this role/i }).click();
    await panel.getByRole('button', { name: /Selected for application/i }).waitFor();
    await panel.getByLabel(/Why pursue this role/i).fill('');
    await panel.getByRole('button', { name: /Save without changing selection/i }).click();
    const guardAlert = await panel.locator('[role="alert"]').textContent();
    assert.match(guardAlert || '', /reason/i);
    await panel.getByLabel(/Why pursue this role/i).fill('Referral from former lab director');

    // Dark mode axe on populated Jobs + low-fit JobPanel
    await page.getByRole('button', { name: 'Switch to dark mode', exact: true }).click();
    await assertNoAxeViolations(page, `${browserName}:dark-jobs-lowfit`);
    await page.getByRole('button', { name: 'Switch to light mode', exact: true }).click();

    // Clear unstarted roles protects selected low-fit role, Undo restores cleared roles
    await page.getByRole('button', { name: 'Clear searched roles', exact: true }).click();
    const clearDlg = page.getByRole('dialog');
    await clearDlg.waitFor();
    await clearDlg.getByRole('radio', { name: /Every role you haven't started/i }).check();
    await clearDlg.getByRole('button', { name: /Clear 2 roles/i }).click();
    await clearDlg.waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('button', { name: 'Senior Quant Trader', exact: true }).count(), 1);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.getByRole('button', { name: 'Lab Process Coordinator', exact: true }).waitFor();

    // Removing an open role closes its panel cleanly
    await page.getByRole('button', { name: 'Lab Process Coordinator', exact: true }).click();
    await panel.getByRole('heading', { name: 'Lab Process Coordinator' }).waitFor();
    await page.getByRole('button', { name: 'Remove Lab Process Coordinator at Alder Ceramics', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('aside.context.has-focus'));

    // 7. Mobile (320px narrow phone) overflow + keyboard #sidenav drawer focus management + mobile sheet axe
    const mobileCtx = await browser.newContext({
      viewport: { width: 320, height: 568 },
      hasTouch: true,
      isMobile: browserName === 'chromium',
    });
    const mPage = await mobileCtx.newPage();
    mPage.setDefaultTimeout(15000);
    mPage.on('pageerror', error => pageErrors.push(`mobile: ${error.message}`));

    for (const view of ['home', 'jobs', 'applications', 'profile', 'connections', 'workspace', 'help']) {
      await mPage.goto(`${base}/#${view}`);
      await mPage.locator(`#sidenav a[href="#${view}"][aria-current="page"]`).waitFor({ state: 'attached' });
      await mPage.getByRole('heading', { level: 1 }).waitFor();
      await assertNoHorizontalOverflow(mPage, `${browserName}:mobile320-${view}`);
    }

    // Mobile #sidenav drawer keyboard entry, Tab trap, and Escape focus restoration
    await mPage.goto(`${base}/#jobs`);
    await mPage.getByRole('heading', { level: 1 }).waitFor();
    const navToggle = mPage.getByRole('button', { name: 'Toggle navigation', exact: true });
    await navToggle.focus();
    await mPage.keyboard.press('Enter');
    await mPage.waitForFunction(() => document.getElementById('sidenav')?.classList.contains('open'));
    const movedIntoNav = await mPage.evaluate(() => !!document.activeElement?.closest?.('#sidenav'));
    assert.equal(movedIntoNav, true, 'Opening mobile #sidenav must move focus inside #sidenav');
    for (let i = 0; i < 20; i++) {
      await mPage.keyboard.press('Tab');
      const stayedInNav = await mPage.evaluate(() => !!document.activeElement?.closest?.('#sidenav'));
      assert.equal(stayedInNav, true, 'Tab must remain trapped inside open mobile #sidenav');
    }
    await mPage.keyboard.press('Escape');
    await mPage.waitForFunction(() => !document.getElementById('sidenav')?.classList.contains('open'));
    const restoredLabel = await mPage.evaluate(() => document.activeElement?.getAttribute?.('aria-label') || '');
    assert.equal(restoredLabel, 'Toggle navigation', 'Closing mobile #sidenav with Escape must restore focus to Toggle navigation');

    // Mobile JobPanel sheet overflow + axe + Escape
    await mPage.getByRole('button', { name: 'Senior Quant Trader', exact: true }).click();
    const sheet = mPage.locator('aside.context.sheet');
    await sheet.waitFor();
    await assertNoHorizontalOverflow(mPage, `${browserName}:mobile320-job-sheet`);
    await assertNoAxeViolations(mPage, `${browserName}:mobile320-job-sheet`);
    await mPage.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });

    await mobileCtx.close();
    await context.close();
  } finally {
    await browser.close();
    await new Promise(resolve => app.server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }

  assert.deepEqual(pageErrors, [], `${browserName}: unexpected uncaught page errors`);
}

test('fresh-user browser QA regressions pass in Chromium', async t => {
  await runFreshUserBrowserChallenge('chromium', t);
});

test('fresh-user browser QA regressions pass in Firefox when available', async t => {
  await runFreshUserBrowserChallenge('firefox', t);
});

if (process.env.PLAINHAND_CROSS_BROWSER) {
  test('fresh-user browser QA regressions pass in WebKit', async t => {
    await runFreshUserBrowserChallenge('webkit', t);
  });
}
