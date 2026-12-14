// Browser regression suite from the full-product novice visual & interaction audit.
// Verifies the true novice sequence using only visible controls (no seeded provider or
// profile preferences behind the UI): first-visit hierarchy, FastTrack draft persistence
// on interruption, failed lookup & replacement URL recovery, failed save retry, visible
// AI connection, AddSourceDialog inline error handling, low-score one-step override,
// missing profile preferences -> open Step 1 -> return-to-job banner, stale-evaluation
// re-check before prepare, packet approval -> unsent fixture form, keyboard navigation,
// no phone Record-panel overlay leaks, and zero WCAG 2.0/2.1 A/AA critical/serious
// violations + zero overflow at desktop (1280x900) and phone (390x844, 375x812).
// Fictional data only; no external requests.
import { attachBrowserCoverage } from './helpers/browser-coverage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { candidate as baseCandidate, fixtureAgent } from '../plainhand/test-fixtures.mjs';
import { fixtureApplicationBrowser } from '../plainhand/test-browser-fixture.mjs';

const FICTION = {
  ...baseCandidate,
  name: 'Maren Lindqvist',
  email: 'maren.lindqvist@harbor-example.invalid',
  phone: '+1 (503) 555-0194',
  location: 'Portland, OR',
  roles: 'Mechanical Engineer, Graduate Engineer',
};

const JOB_URL_OLD = 'https://jobs.cascade-botanicals.example/warehouse-lead';
const JOB_URL = 'https://jobs.lever.co/cascade-botanicals/ops-coordinator';

async function assertCleanView(page, label, { view = null, allowSheet = false } = {}) {
  const layout = await page.evaluate(() => {
    const h1 = document.querySelector('main h1') || document.querySelector('h1');
    const activeLinks = [...document.querySelectorAll('a[aria-current="page"]')].map(a => a.getAttribute('href'));
    const sheet = document.querySelector('.context.sheet');
    const dialog = document.querySelector('.dialog');
    const navOpen = document.querySelector('.sidenav.open');
    return {
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      h1Visible: Boolean(h1 && h1.offsetParent !== null),
      activeLinks,
      hasSheet: Boolean(sheet && sheet.offsetParent !== null),
      hasDialog: Boolean(dialog && dialog.offsetParent !== null),
      hasNavOpen: Boolean(navOpen),
    };
  });
  assert.ok(layout.h1Visible, `${label}: main h1 must be visible`);
  if (view) {
    assert.ok(layout.activeLinks.includes(`#${view}`), `${label}: active nav must match #${view} (got ${JSON.stringify(layout.activeLinks)})`);
  }
  if (!allowSheet) {
    assert.equal(layout.hasSheet, false, `${label}: unexpected role sheet overlay visible`);
  }
  assert.equal(layout.hasDialog, false, `${label}: unexpected dialog overlay visible`);
  assert.equal(layout.hasNavOpen, false, `${label}: unexpected mobile nav drawer open`);
  assert.ok(
    layout.scrollW <= layout.clientW + 1,
    `${label}: horizontal overflow detected (${layout.scrollW} > ${layout.clientW})`,
  );
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const severe = axe.violations.filter(v => ['critical', 'serious'].includes(v.impact));
  assert.deepEqual(
    severe.map(v => `${v.id}: ${v.help}`),
    [],
    `${label}: unexpected critical/serious axe violations`,
  );
}

test('novice UX regressions: true novice journey, draft/error recovery, keyboard, no phone overlay leak, and a11y', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-novice-audit-reg-'));
  let claude = { installed: false, installable: true, auth: 'not-installed' };
  const providers = async () => [
    { id: 'chatgpt', name: 'ChatGPT', engine: 'Sign in with ChatGPT', command: null, bin: null, package: null, login: null, install: null, docs: 'https://developers.openai.com/', description: 'Sign in with ChatGPT.', builtIn: true, installed: true, installable: false, auth: 'sign-in-needed' },
    { id: 'claude', name: 'Claude', engine: 'Claude Code', command: 'claude', bin: 'claude', package: '@anthropic-ai/claude-code', login: 'claude auth login', install: 'npm install -g @anthropic-ai/claude-code', docs: 'https://code.claude.com/docs/en/headless', description: 'Use your signed-in Claude account.', ...claude },
  ];

  let lowScore = true;
  const ats = fixtureApplicationBrowser({ gated: false });
  const app = await createPlainhand({
    root,
    providers,
    browser: ats.application,
    startFeatures: false,
    workflowOptions: {
      agent: async (id, instruction, data, options) => {
        options?.onUsage?.({ inputTokens: 90, outputTokens: 25, cacheReadTokens: 0, cacheWriteTokens: 0, reportedUsd: 0.001, models: ['synthetic-audit-model'] });
        const result = await fixtureAgent(id, instruction, data, options);
        if (lowScore && result && typeof result === 'object' && 'score' in result && 'recommendation' in result) {
          return { ...result, score: 3.1, recommendation: 'Skip', summary: 'Role asks for 5+ years ERP leadership; your background is 3 years operations.' };
        }
        return result;
      },
      verifier: async () => ({
        state: 'active',
        legitimacy: 'official-ats-unconfirmed-employer',
        description: 'Coordinate regional warehouse schedules, vendor orders, and team onboarding checklists. '.repeat(6),
        checkedAt: new Date().toISOString(),
        reason: 'Synthetic test browser snapshot.',
      }),
      scanner: async () => [{ title: 'Operations Coordinator', company: 'Cascade Botanicals', location: 'Portland, OR', url: JOB_URL }],
    },
  });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'novice-audit-ux-regressions');
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.route('**/*', route => {
    const u = route.request().url();
    if (u.startsWith('http://127.0.0.1:') || u.startsWith('data:') || u.startsWith('blob:')) return route.continue();
    return route.abort();
  });

  try {
    // 1. Confused first visit: single primary CTA on Home
    await page.goto(base + '/#home');
    await page.waitForSelector('h1');
    const firstPrimary = await page.evaluate(() =>
      [...document.querySelectorAll('main .button.primary')].filter(el => el.offsetParent !== null).map(el => el.innerText.trim()),
    );
    assert.deepEqual(firstPrimary, ['Try one job now']);
    await assertCleanView(page, 'home-first-visit-desktop', { view: 'home' });

    // 2. FastTrackDialog: failed lookup, interrupted draft, replacement URL, failed save
    await page.getByRole('button', { name: 'Try one job now' }).click();
    await page.waitForSelector('.dialog');
    await page.locator('#ft-name').fill(FICTION.name);
    await page.locator('#ft-resume').fill(FICTION.resume);

    // Failed lookup gives clear manual entry guidance
    await page.route('**/api/jobs/lookup', route => route.fulfill({ status: 503, json: { error: 'Lookup unavailable' } }));
    await page.locator('#ft-url').fill(JOB_URL_OLD);
    await page.locator('#ft-url').blur();
    await page.waitForFunction(() => document.querySelector('.posting-status')?.textContent?.includes('could not read'));
    await page.unroute('**/api/jobs/lookup');

    await page.locator('#ft-company').fill('Cascade Botanicals');
    await page.locator('#ft-title').fill('Warehouse Lead');
    await page.locator('.dialog summary', { hasText: 'Paste the job description' }).click();
    await page.locator('#ft-description').fill('Old warehouse description.');

    // Escape interruption preserves full draft
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.dialog'));
    await page.getByRole('button', { name: 'Try one job now' }).click();
    await page.waitForSelector('.dialog');
    assert.equal(await page.locator('#ft-name').inputValue(), FICTION.name);
    assert.equal(await page.locator('#ft-url').inputValue(), JOB_URL_OLD);
    assert.equal(await page.locator('#ft-company').inputValue(), 'Cascade Botanicals');
    assert.equal(await page.locator('#ft-title').inputValue(), 'Warehouse Lead');

    // Replacement URL triggers mismatched description warning and Clear description recovers
    await page.locator('#ft-url').fill(JOB_URL);
    await page.locator('#ft-title').fill('Operations Coordinator');
    const linkWarn = page.locator('.dialog [role="alert"]', { hasText: /link changed/i });
    await linkWarn.waitFor();
    await page.getByRole('button', { name: 'Clear description' }).click();
    await page.waitForFunction(() => !document.querySelector('.dialog .notice.tone-warn'));

    // Failed save surfaces inline alert and retry succeeds
    let failOnce = true;
    await page.route('**/api/jobs', route => {
      if (route.request().method() === 'POST' && failOnce) {
        failOnce = false;
        return route.fulfill({ status: 500, json: { error: 'Could not save job right now.' } });
      }
      return route.continue();
    });
    await page.getByRole('button', { name: /Save & connect AI/i }).click();
    const saveErr = page.locator('.dialog .notice.tone-danger[role="alert"]');
    await saveErr.waitFor();
    assert.match(await saveErr.innerText(), /Could not save job right now/);
    await page.unroute('**/api/jobs');

    // Submit without AI connected -> navigates to Connections
    await page.getByRole('button', { name: /Save & connect AI/i }).click();
    await page.waitForFunction(() => location.hash === '#connections');

    // 3. Connect AI via visible controls only (no workspace.mutate behind UI)
    claude = { installed: true, installable: true, auth: 'signed-in' };
    await page.getByRole('button', { name: 'Recheck' }).click();
    await page.getByRole('radio', { name: /Claude Pro or Max/i }).check();
    await page.getByRole('button', { name: 'Check and use' }).click();
    await page.getByText('Next: check your fit for Cascade Botanicals', { exact: true }).waitFor();
    await page.waitForTimeout(250);
    await assertCleanView(page, 'connections-after-fasttrack-desktop', { view: 'connections' });
    await page.getByRole('button', { name: 'Check fit for Cascade Botanicals' }).click();
    await page.waitForSelector('.job-panel');

    // 4. AddSourceDialog shows inline alert on unsupported job board URL
    await page.getByRole('button', { name: 'Add a company board' }).click();
    await page.waitForSelector('.dialog');
    await page.locator('#source-name').fill('LinkedIn Test');
    await page.locator('#source-url').fill('https://www.linkedin.com/jobs/search/?keywords=ops');
    await page.getByRole('button', { name: 'Add source' }).click();
    const inlineAlert = page.locator('.dialog [role="alert"]');
    await inlineAlert.waitFor();
    assert.match(await inlineAlert.innerText(), /LinkedIn/i);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.dialog'));

    // 5. Evaluate low-score role, one-step override, then complete missing profile preferences via UI
    await page.getByRole('button', { name: 'Evaluate fit' }).click();
    await page.getByText('Below 4/5').waitFor({ timeout: 15000 });

    // Choosing without reason shows inline alert and focuses reason field
    await page.getByRole('button', { name: 'Choose this role' }).click();
    const reasonAlert = page.locator('.decision-box [role="alert"]');
    await reasonAlert.waitFor();
    const focusedReasonId = await page.evaluate(() => document.activeElement?.id || '');
    assert.ok(focusedReasonId.includes('overrideReason'));

    await page.locator(`#${focusedReasonId}`).fill('Led regional operations rollouts at Alder Creek.');
    // Hold the selection write so a fast click cannot start a profile draft
    // with the previous workspace revision.
    const selection = page.waitForRequest('**/api/jobs/update');
    let releaseSelection;
    const held = new Promise(resolve => { releaseSelection = resolve; });
    await page.route('**/api/jobs/update', async route => {
      await held;
      await route.continue();
    }, { times: 1 });
    try {
      await page.getByRole('button', { name: 'Save and choose role' }).click();
      await selection;
      assert.ok(await page.getByRole('button', { name: 'Complete profile' }).isDisabled(),
        'profile must wait until the role selection has been saved');
    } finally {
      releaseSelection();
    }
    await page.getByRole('button', { name: 'Selected for application' }).waitFor();

    // Missing profile preferences gate -> Complete profile -> Step 1 opens with the outstanding
    // location/target roles, then Return to the same job. Nothing is seeded behind the UI here; the
    // pending-understanding variant lives in test-profile-return-pending-understanding.mjs.
    await page.getByRole('button', { name: 'Complete profile' }).click();
    await page.waitForFunction(() => location.hash === '#profile');
    await page.locator('#profile-location').waitFor({ state: 'visible' });
    const step1Text = await page.locator('.profile-step').first().innerText();
    assert.match(step1Text, /still needed to prepare documents: location and target roles/i);
    assert.doesNotMatch(step1Text, /\bDone\b/);
    await page.locator('#profile-location').fill(FICTION.location);
    await page.locator('#profile-roles').fill(FICTION.roles);
    await page.getByRole('button', { name: 'Save my profile' }).click();
    const returnBtn = page.getByRole('button', { name: 'Return to Cascade Botanicals' });
    await returnBtn.click();
    await page.waitForSelector('.job-panel');
    assert.equal(await page.locator('.job-panel .panel-title').innerText(), 'Operations Coordinator', 'Return reopens the role that sent the person to Profile');
    assert.equal(await page.locator('.job-panel .eyebrow').first().textContent(), 'Cascade Botanicals');

    // Profile changed -> UI guides to Evaluate again before Prepare (no guaranteed-fail Prepare CTA)
    await page.getByText('Your profile changed since this fit check').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Prepare application' }).count(), 0);
    lowScore = false;
    await page.getByRole('button', { name: 'Evaluate again' }).click();
    await page.getByRole('button', { name: 'Prepare application' }).waitFor({ timeout: 15000 });

    // 6. Prepare -> Approve -> Reach unsent fixture form
    await page.getByRole('button', { name: 'Prepare application' }).click();
    await page.getByRole('tab', { name: 'Packet' }).click();
    await page.locator('#review-confirm').waitFor({ timeout: 15000 });
    await page.locator('#review-confirm').check();
    await page.getByRole('button', { name: 'Approve this packet' }).click();
    await page.getByRole('button', { name: 'Continue to the application form' }).waitFor();
    await page.getByRole('button', { name: 'Continue to the application form' }).click();
    await page.getByRole('button', { name: 'Autofill to final review' }).waitFor();

    const applyPrimary = await page.evaluate(() =>
      [...document.querySelectorAll('.job-panel .button.primary')].filter(el => el.offsetParent !== null).map(el => el.innerText.trim()),
    );
    assert.deepEqual(applyPrimary, ['Autofill to final review']);
    const submittedTabClipped = await page.evaluate(() => {
      const tab = document.getElementById('role-filter-submitted');
      const card = tab?.closest('.card');
      if (!tab || !card) return true;
      return tab.getBoundingClientRect().right > card.getBoundingClientRect().right + 1;
    });
    assert.equal(submittedTabClipped, false, 'Submitted filter tab must remain visible inside the card');
    await assertCleanView(page, 'jobs-apply-desktop', { view: 'jobs' });

    await page.getByRole('button', { name: 'Autofill to final review' }).click();
    await page.getByRole('button', { name: 'Take over the browser' }).waitFor({ timeout: 15000 });
    const afterFill = await app.workspace.load();
    assert.ok(!afterFill.jobs[0].submittedAt, 'Application must remain unsent');
    assert.notEqual(afterFill.jobs[0].status, 'Applied');
    const fixtureForm = await ats.page.evaluate(() => ({
      name: document.querySelector('input[name="name"]')?.value,
      submissionCount: window.submissionCount,
    }));
    assert.equal(fixtureForm.name, FICTION.name);
    assert.equal(fixtureForm.submissionCount, 0);

    // 7. Keyboard navigation in JobPanel tabs and Escape close
    await page.locator('#job-tab-apply').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'job-tab-record');
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'job-tab-fit');
    await page.keyboard.press('Escape');
    await page.locator('.job-panel').waitFor({ state: 'hidden' });

    // 8. Phone overlay regression: Record panel must not leak onto phone Home
    await page.getByRole('button', { name: 'Operations Coordinator' }).click();
    await page.getByRole('tab', { name: 'Record' }).click();
    await page.waitForSelector('#rec-next');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + '/extension-connect.html');
    await page.waitForSelector('h1');
    const backLink = page.getByRole('link', { name: 'Back to Plainhand' });
    assert.ok(await backLink.isVisible(), 'extension-connect must provide a Back to Plainhand link');
    await backLink.click();
    await page.locator('main h1').waitFor();
    await assertCleanView(page, 'workspace-after-extension-connect-phone-390', { view: 'workspace' });

    // Opening a sheet on phone Home and tapping brand/Home closes the sheet
    await page.goto(base + '/#home');
    await page.locator('main h1').waitFor();
    await assertCleanView(page, 'home-phone-390-no-overlay', { view: 'home' });
    await page.getByRole('button', { name: 'Operations Coordinator' }).click();
    await page.getByRole('tab', { name: 'Record' }).click();
    await page.locator('.context.sheet').waitFor();
    await page.locator('a.brand').click({ force: true });
    await page.locator('.context.sheet').waitFor({ state: 'hidden' });

    // 9. All 11 local views + extension-connect at desktop (1280x900) and phone (390x844, 375x812)
    const views = ['home', 'jobs', 'campaigns', 'applications', 'insights', 'usage', 'activity', 'profile', 'connections', 'workspace', 'help'];
    for (const [vpName, vp] of [['desktop', { width: 1280, height: 900 }], ['phone-390', { width: 390, height: 844 }], ['phone-375', { width: 375, height: 812 }]]) {
      await page.setViewportSize(vp);
      for (const view of views) {
        await page.goto(base + '/#' + view);
        await page.locator('a[aria-current="page"][href="#' + view + '"]').first().waitFor({ state: 'attached' });
        await page.locator('main h1').waitFor();
        await assertCleanView(page, `${view}-${vpName}`, { view });
      }
      await page.goto(base + '/extension-connect.html');
      await page.waitForSelector('h1');
      await assertCleanView(page, `extension-connect-${vpName}`);
    }

    assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  } finally {
    await ats.page?.context()?.browser()?.close?.().catch(() => {});
    await context.close();
    await browser.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a completed first-job tap opens the draft even when Safari omits the click', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-first-tap-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = await createPlainhand({ root, providers: async () => [], startFeatures: false });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.goto('http://127.0.0.1:' + app.server.address().port);
    const start = page.getByRole('button', { name: 'Try one job now' });
    const dialog = page.getByRole('dialog', { name: 'Try one job now' });
    for (const interrupted of ['touchmove', 'touchcancel', 'second-finger']) {
      await start.evaluate((button, interruption) => {
        const { x, y } = button.getBoundingClientRect();
        const point = (identifier, dx = 0) => new Touch({ identifier, target: button, clientX: x + 20 + dx, clientY: y + 20 });
        const send = (type, touches, changedTouches = [point(1)]) =>
          button.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches, changedTouches }));
        send('touchstart', [point(1)]);
        if (interruption === 'second-finger') send('touchstart', [point(1), point(2)], [point(2)]);
        else if (interruption === 'touchmove') send('touchmove', [point(1, 40)], [point(1, 40)]);
        else send('touchcancel', []);
        send('touchend', []);
      }, interrupted);
      // Allow the missing-click fallback to run before checking for false opens.
      await page.waitForTimeout(600);
      assert.equal(await dialog.count(), 0, interrupted);
    }
    // A normal touch must deliver its native click and must not open twice.
    await start.evaluate(button => button.addEventListener('click', e => { window.nativeTap = e.isTrusted; }));
    await start.tap();
    await dialog.waitFor();
    assert.equal(await page.evaluate(() => window.nativeTap), true);
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    await page.waitForTimeout(600);
    assert.equal(await dialog.count(), 0);
    for (const afterReload of [false, true]) {
      // Reproduce the native trace: touchstart and touchend, no compatibility click.
      await start.evaluate(button => {
        button.addEventListener('touchstart', e => e.preventDefault(), { passive: false, once: true });
        button.addEventListener('click', () => { window.firstJobClicked = true; });
      });
      await start.tap();
      await dialog.waitFor({ timeout: 3000 });
      assert.equal(await page.evaluate(() => Boolean(window.firstJobClicked)), false);
      const name = dialog.getByLabel('Full name');
      if (afterReload) assert.equal(await name.inputValue(), 'Alex Example');
      else {
        await name.tap();
        await page.keyboard.type('Alex Example');
        await page.reload();
      }
    }
  } finally {
    await browser.close();
    await app.close();
  }
});
