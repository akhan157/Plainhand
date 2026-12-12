// Browser regression suite from the full-product novice visual & interaction audit.
// Verifies first-visit hierarchy, FastTrack draft persistence on interruption,
// context-aware post-AI-connection routing, AddSourceDialog inline error handling,
// low-score override guidance, ApplyTab single primary CTA, extension-connect escape
// hatch, and zero WCAG 2.0/2.1 A/AA critical/serious violations + zero overflow on
// desktop (1280x900) and phone (390x844). Fictional data only; no external requests.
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

const JOB_URL = 'https://jobs.cascade-botanicals.example/ops-coordinator';

async function assertCleanA11yAndLayout(page, label) {
  const layout = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
  }));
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

test('novice UX regressions: hierarchy, draft recovery, inline errors, routing, and a11y', async () => {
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

  const browser = await chromium.launch({ headless: true });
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
    await assertCleanA11yAndLayout(page, 'home-first-visit-desktop');

    // 2. FastTrackDialog preserves draft across Escape interruption
    await page.getByRole('button', { name: 'Try one job now' }).click();
    await page.waitForSelector('.dialog');
    await page.locator('#ft-name').fill(FICTION.name);
    await page.locator('#ft-resume').fill(FICTION.resume);
    await page.locator('#ft-url').fill(JOB_URL);
    await page.locator('#ft-company').fill('Cascade Botanicals');
    await page.locator('#ft-title').fill('Operations Coordinator');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.dialog'));

    await page.getByRole('button', { name: 'Try one job now' }).click();
    await page.waitForSelector('.dialog');
    assert.equal(await page.locator('#ft-name').inputValue(), FICTION.name);
    assert.equal(await page.locator('#ft-url').inputValue(), JOB_URL);
    assert.equal(await page.locator('#ft-company').inputValue(), 'Cascade Botanicals');
    assert.equal(await page.locator('#ft-title').inputValue(), 'Operations Coordinator');

    // Submit without AI connected -> navigates to Connections
    await page.getByRole('button', { name: /Save & connect AI/i }).click();
    await page.waitForFunction(() => location.hash === '#connections');

    // 3. Connections banner routes to saved unevaluated job once AI is connected
    claude = { installed: true, installable: true, auth: 'signed-in' };
    await app.workspace.mutate(s => { s.provider = 'claude'; });
    await page.getByRole('button', { name: 'Recheck' }).click();
    await page.getByText('Next: check your fit for Cascade Botanicals').waitFor();
    await assertCleanA11yAndLayout(page, 'connections-after-fasttrack-desktop');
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

    // 5. Ensure full profile preferences so Prepare works, then evaluate low-score role
    const st = await app.workspace.load();
    await app.workspace.saveProfile({ ...st.profile, ...FICTION }, st.revision);
    await page.reload();
    await page.waitForSelector('.job-panel');
    await page.getByRole('button', { name: 'Evaluate fit' }).click();
    for (let i = 0; i < 40; i++) {
      const cur = await app.workspace.load();
      if (cur.jobs[0]?.evaluation) break;
      await new Promise(r => setTimeout(r, 150));
    }
    await page.getByText('Below 4/5').waitFor();

    // Choosing without reason shows inline alert and focuses reason field
    await page.getByRole('button', { name: 'Choose this role' }).click();
    const reasonAlert = page.locator('.decision-box [role="alert"]');
    await reasonAlert.waitFor();
    assert.ok(await page.evaluate(() => document.activeElement?.id?.includes('overrideReason')));

    const jobId = (await app.workspace.load()).jobs[0].id;
    await page.locator(`#ctx-${jobId}-overrideReason`).fill('Led regional operations rollouts at Alder Creek.');
    await page.getByRole('button', { name: 'Save and choose role' }).click();
    await page.getByRole('button', { name: 'Prepare application' }).waitFor();

    // Prepare & approve packet
    lowScore = false;
    await page.getByRole('button', { name: 'Prepare application' }).click();
    for (let i = 0; i < 60; i++) {
      const cur = await app.workspace.load();
      if (cur.jobs[0]?.packet) break;
      await new Promise(r => setTimeout(r, 150));
    }
    await page.getByRole('tab', { name: 'Packet' }).click();
    await page.locator('#review-confirm').waitFor();
    await page.locator('#review-confirm').check();
    await page.getByRole('button', { name: 'Approve this packet' }).click();
    await page.getByRole('button', { name: 'Continue to the application form' }).waitFor();

    // 6. ApplyTab has a single primary button and role filter tabs do not clip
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
    await assertCleanA11yAndLayout(page, 'jobs-apply-desktop');

    // 7. A11y across Applications, Insights, Usage, Profile, Workspace, Help, Extension Connect
    await page.getByRole('button', { name: 'Close panel' }).click();
    await page.locator('.job-panel').waitFor({ state: 'hidden' });
    const views = ['home', 'jobs', 'campaigns', 'applications', 'insights', 'usage', 'activity', 'profile', 'connections', 'workspace', 'help'];
    for (const view of views) {
      await page.goto(base + '/#' + view);
      await page.locator('a[aria-current="page"][href="#' + view + '"]').first().waitFor({ state: 'attached' });
      await page.locator('main h1').waitFor();
      await assertCleanA11yAndLayout(page, `${view}-desktop`);
    }

    await page.goto(base + '/extension-connect.html');
    await page.waitForSelector('h1');
    const backLink = page.getByRole('link', { name: 'Back to Plainhand' });
    assert.ok(await backLink.isVisible(), 'extension-connect must provide a Back to Plainhand link');
    await assertCleanA11yAndLayout(page, 'extension-connect-desktop');

    // 8. Phone viewport (390x844): zero overflow and zero critical/serious axe violations
    await page.setViewportSize({ width: 390, height: 844 });
    for (const view of views) {
      await page.goto(base + '/#' + view);
      await page.locator('a[aria-current="page"][href="#' + view + '"]').first().waitFor({ state: 'attached' });
      await page.locator('main h1').waitFor();
      if (await page.locator('.context.sheet').isVisible().catch(() => false)) {
        await page.keyboard.press('Escape');
      }
      await assertCleanA11yAndLayout(page, `${view}-phone`);
    }

    assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  } finally {
    await context.close();
    await browser.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
