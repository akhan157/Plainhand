// Regression tests for blind fresh-user desktop & narrow phone web usability fixes
// and privacy-safe local diagnostic context in the Help problem report.
// Fictional users, free fixture AI, and fake employer form only; no external calls or submissions.
import { attachBrowserCoverage } from './helpers/browser-coverage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { buildProblemReport, diagnosticContext, JOURNEY_STEPS, TASK_ERROR_CODES } from '../plainhand/support-report.mjs';
import { fixtureAgent } from '../plainhand/test-fixtures.mjs';
import { fixtureApplicationBrowser } from '../plainhand/test-browser-fixture.mjs';

const RESUME_LINE_1 = 'Managed inventory and safety checklists for Harbor Diagnostics lab operations (2024-2026).';
const RESUME_LINE_2 = 'B.S. Biology, Pacific State University, 2024.';
const RESUME_TEXT = `${RESUME_LINE_1} ${RESUME_LINE_2}`;

function makeFixtureAgent(scoreMode) {
  const ev1 = [{ sourceId: 'cv', quote: RESUME_LINE_1 }];
  const ev2 = [{ sourceId: 'cv', quote: RESUME_LINE_2 }];
  return async (id, instruction, data, options) => {
    options?.onUsage?.({ inputTokens: 80, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, reportedUsd: 0.001, models: ['fixture-free'] });
    if (instruction.includes('connection test')) return { ok: true };
    if (instruction.includes('Evaluate this')) {
      if (scoreMode() === 'low') {
        return {
          score: 2.6, recommendation: 'Skip',
          summary: 'Role asks for 8+ years clinical trial direction; your background is lab operations.',
          matches: [{ text: 'Lab operations and safety checklists', evidence: ev1 }],
          gaps: ['Requires 8+ years clinical trial leadership.'],
          questions: [],
          legitimacyNotes: ['Confirm employer identity on official site.'],
        };
      }
      return {
        score: 4.5, recommendation: 'Apply',
        summary: 'Your lab operations and safety checklist work fits this coordinator role well.',
        matches: [{ text: 'Inventory and safety checklist management', evidence: ev1 }],
        gaps: [],
        questions: [],
        legitimacyNotes: ['Official ATS posting.'],
      };
    }
    if (instruction.includes('Prepare a')) {
      return {
        headline: 'Lab Operations Coordinator',
        resume: [
          { section: 'Experience', text: RESUME_LINE_1, evidence: ev1 },
          { section: 'Education', text: RESUME_LINE_2, evidence: ev2 },
        ],
        coverLetter: 'I would like to bring my lab operations and safety checklist experience to this coordinator role.',
        answers: [{ question: 'Describe relevant operations work.', answer: RESUME_LINE_1, evidence: ev1 }],
        questions: [],
      };
    }
    return fixtureAgent(id, instruction, data, options);
  };
}

test('diagnosticContext emits strictly allowlisted journey steps, setup keys, counts, and task error codes with zero PII', () => {
  const cases = [
    [{ profile: {}, jobs: [] }, 'no_profile_or_job', ['name', 'resume', 'location', 'roles', 'ai_provider']],
    [{ profile: { name: 'Nadia Solberg', resume: RESUME_TEXT }, jobs: [] }, 'needs_job', ['location', 'roles', 'ai_provider']],
    [{ profile: {}, jobs: [{ id: 'j1', company: 'Northwind Bio', title: 'Coordinator' }] }, 'needs_resume', ['name', 'resume', 'location', 'roles', 'ai_provider']],
    [{ profile: { name: 'Nadia Solberg', resume: RESUME_TEXT }, jobs: [{ id: 'j1' }] }, 'needs_ai', ['location', 'roles', 'ai_provider']],
    [{ provider: 'claude', profile: { name: 'Nadia Solberg', resume: RESUME_TEXT }, jobs: [{ id: 'j1' }] }, 'needs_evaluation', ['location', 'roles']],
    [{ provider: 'claude', profile: { name: 'Nadia Solberg', resume: RESUME_TEXT }, jobs: [{ id: 'j1', evaluation: { score: 2.6 } }] }, 'low_fit_decision', ['location', 'roles']],
    [{ provider: 'claude', profile: { name: 'Nadia Solberg', resume: RESUME_TEXT }, jobs: [{ id: 'j1', evaluation: { score: 4.5 } }] }, 'review_fit', ['location', 'roles']],
    [{ provider: 'claude', profile: { name: 'Nadia Solberg', resume: RESUME_TEXT }, jobs: [{ id: 'j1', selected: true, evaluation: { score: 2.6 } }] }, 'needs_profile_preferences', ['location', 'roles']],
    [{ provider: 'claude', contextHash: 'h2', profile: { name: 'Nadia Solberg', resume: RESUME_TEXT, location: 'Tacoma, WA', roles: 'Lab Coordinator' }, jobs: [{ id: 'j1', selected: true, contextHash: 'h1', evaluation: { score: 4.4 } }] }, 'needs_re_evaluation', []],
    [{ provider: 'claude', profile: { name: 'Nadia Solberg', resume: RESUME_TEXT, location: 'Tacoma, WA', roles: 'Lab Coordinator' }, jobs: [{ id: 'j1', selected: true, evaluation: { score: 4.5 } }] }, 'ready_to_prepare', []],
    [{ provider: 'claude', profile: { name: 'Nadia Solberg', resume: RESUME_TEXT, location: 'Tacoma, WA', roles: 'Lab Coordinator' }, jobs: [{ id: 'j1', selected: true, evaluation: { score: 4.5 }, packet: { headline: 'Lab' } }] }, 'packet_review', []],
    [{ provider: 'claude', profile: { name: 'Nadia Solberg', resume: RESUME_TEXT, location: 'Tacoma, WA', roles: 'Lab Coordinator' }, jobs: [{ id: 'j1', selected: true, evaluation: { score: 4.5 }, packet: { headline: 'Lab' }, approvedHash: 'abc' }] }, 'ready_to_apply', []],
    [{ provider: 'claude', profile: { name: 'Nadia Solberg', resume: RESUME_TEXT, location: 'Tacoma, WA', roles: 'Lab Coordinator' }, jobs: [{ id: 'j1', status: 'Applied', submittedAt: '2026-12-12T10:00:00Z' }] }, 'submitted_active', []],
  ];

  for (const [state, expectedStep, expectedMissing] of cases) {
    const diag = diagnosticContext(state);
    assert.ok(JOURNEY_STEPS.has(diag.journeyStep), `journeyStep ${diag.journeyStep} must be allowlisted`);
    assert.equal(diag.journeyStep, expectedStep);
    assert.deepEqual(diag.missingSetup, expectedMissing);
    assert.ok(TASK_ERROR_CODES.has(diag.lastTaskErrorCode));
  }

  const report = buildProblemReport({
    state: {
      provider: 'claude',
      profile: { name: 'Nadia Solberg', email: 'nadia@harbor-example.invalid', resume: RESUME_TEXT },
      jobs: [{ id: 'j1', company: 'Northwind Bio', title: 'Clinical Trial Director', selected: true, evaluation: { score: 2.6 } }],
      tasks: [{ id: 't1', kind: 'evaluate', status: 'failed', message: 'An evaluation claim lacks valid source evidence for Nadia Solberg at Northwind Bio.', createdAt: '2026-12-12T12:00:00Z' }],
    },
    ai: 'Claude',
    log: [],
  });
  assert.match(report, /Local diagnostic context \(allowlisted codes only\):/);
  assert.match(report, /Journey step: needs_profile_preferences/);
  assert.match(report, /Missing setup fields: location, roles/);
  assert.match(report, /Role counts: total=1 evaluated=1 low_fit=1 selected=1 prepared=0 approved=0 submitted=0 sources=0/);
  assert.match(report, /Last task error code: evidence_validation_failed/);
  for (const pii of ['Nadia', 'Solberg', 'harbor-example', 'Northwind', 'Clinical Trial', 'Harbor Diagnostics']) {
    assert.ok(!report.toLowerCase().includes(pii.toLowerCase()), `report leaked "${pii}"`);
  }
});

test('blind fresh-user web UX fixes & Help problem report diagnostics (desktop + narrow phone)', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-blind-reg-'));
  let scoreMode = 'low';
  const claudeState = { installed: false, installable: true, auth: 'not-installed' };
  const providers = async () => [
    {
      id: 'chatgpt', name: 'ChatGPT', engine: 'Sign in with ChatGPT', command: null, bin: null, package: null,
      login: null, install: null, docs: 'https://developers.openai.com/', description: 'Sign in with ChatGPT.',
      builtIn: true, installed: true, installable: false, auth: 'sign-in-needed',
    },
    {
      id: 'claude', name: 'Claude', engine: 'Claude Code', command: 'claude', bin: 'claude',
      package: '@anthropic-ai/claude-code', login: 'claude auth login', install: 'npm install -g @anthropic-ai/claude-code',
      docs: 'https://code.claude.com/docs/en/headless', description: 'Use your signed-in Claude account.',
      ...claudeState,
    },
  ];
  const ats = fixtureApplicationBrowser({ gated: false });
  const startApp = async () => {
    const app = await createPlainhand({
      root, providers, browser: ats.application, startFeatures: false,
      workflowOptions: {
        agent: makeFixtureAgent(() => scoreMode),
        verifier: async (url) => ({
          state: 'active', legitimacy: 'official-ats-unconfirmed-employer',
          description: `Fictional posting at ${url}. Manage lab schedules, safety logs, and inventory tracking. `.repeat(4),
          checkedAt: new Date().toISOString(), reason: 'Fixture snapshot.',
        }),
        scanner: async () => [],
      },
    });
    await new Promise(r => app.server.listen(0, '127.0.0.1', r));
    return { app, base: `http://127.0.0.1:${app.server.address().port}` };
  };

  let srv = await startApp();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'blind-trial-ux-and-support-report');
  const externalAttempts = [];

  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.route('**/*', r => {
      const u = r.request().url();
      if (u.startsWith('http://127.0.0.1:') || u.startsWith('data:') || u.startsWith('blob:')) return r.continue();
      externalAttempts.push(u);
      return r.abort();
    });

    // 1. FastTrack reload interruption preserves draft
    await page.goto(srv.base + '/#home');
    await page.waitForSelector('h1');
    await page.getByRole('button', { name: 'Try one job now' }).click();
    await page.waitForSelector('.dialog');
    await page.locator('#ft-name').fill('Nadia Solberg');
    await page.locator('#ft-resume').fill(RESUME_TEXT);
    await page.locator('#ft-url').fill('not-a-valid-url');
    await page.locator('#ft-company').fill('Northwind Bio');
    await page.locator('#ft-title').fill('Clinical Trial Director');
    // Submit bad URL once to trigger allowlisted invalid_job_url diagnostic
    await page.locator('.dialog .button.primary').click();
    await page.waitForSelector('.dialog .notice.tone-danger');

    // Reload mid-FastTrack and confirm draft survived
    await page.reload();
    await page.waitForSelector('h1');
    await page.getByRole('button', { name: 'Try one job now' }).click();
    await page.waitForSelector('.dialog');
    assert.equal(await page.locator('#ft-url').inputValue(), 'not-a-valid-url');
    assert.equal(await page.locator('#ft-company').inputValue(), 'Northwind Bio');
    assert.equal(await page.locator('#ft-title').inputValue(), 'Clinical Trial Director');

    // Fix URL and save without AI connected
    await page.locator('#ft-url').fill('not-a-valid-url');
    await page.locator('.dialog .button.primary').click();
    await page.waitForSelector('.dialog .notice.tone-danger');
    await page.locator('#ft-url').fill('https://jobs.lever.co/northwind-bio/lab-ops');
    await page.locator('.dialog .button.primary').click();
    await page.waitForFunction(() => location.hash === '#connections');

    // 2. Wrong turn to Jobs before AI connected: Fit tab guides to Connections (no doomed Evaluate fit 400)
    await page.goto(srv.base + '/#jobs');
    await page.waitForSelector('h1');
    await page.locator('button, .job-card, .job-row, .list-row', { hasText: /Clinical Trial Director|Northwind Bio/i }).first().click();
    await page.waitForSelector('.context');
    assert.equal(await page.locator('.context button', { hasText: /^Evaluate fit$/ }).count(), 0, 'Evaluate fit must not be shown while no AI is connected');
    const connectBtn = page.locator('.context button', { hasText: 'Connect an account' });
    assert.equal(await connectBtn.isVisible(), true, 'Fit tab must offer Connect an account when no AI is connected');
    await connectBtn.click();
    await page.waitForFunction(() => location.hash === '#connections');

    // 3. Visibly connect Claude -> Evaluate -> Low fit (2.6) -> Missing reason block -> Override
    claudeState.installed = true;
    claudeState.auth = 'signed-in';
    await page.getByRole('button', { name: 'Recheck' }).click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: /Claude/i }).first().click().catch(() => {});
    await page.getByRole('button', { name: /Check and use|Use Claude/i }).first().click();
    await page.waitForTimeout(600);

    await page.goto(srv.base + '/#jobs');
    await page.locator('button, .job-card, .job-row, .list-row', { hasText: /Clinical Trial Director|Northwind Bio/i }).first().click();
    await page.getByRole('button', { name: 'Evaluate fit' }).click();
    await page.waitForFunction(() => document.body.innerText.includes('2.6'), { timeout: 10000 });

    // Try choosing low-fit role without a reason -> records low_fit_reason_required
    await page.locator('.context button', { hasText: 'Choose this role' }).click();
    await page.waitForFunction(() => document.querySelector('.context')?.innerText?.includes('Enter a specific reason'));

    // Enter reason and select role
    await page.locator('.decision-box textarea, .decision-box input[type="text"]').first().fill('Stretching into operations leadership.');
    await page.locator('.decision-box button', { hasText: 'Save and choose role' }).click();
    await page.waitForFunction(() => document.querySelector('.context')?.innerText?.includes('Selected for application'));

    // 4. Help problem report includes privacy-safe allowlisted local diagnostic context (no PII, no auto-send)
    await page.goto(srv.base + '/#help');
    await page.waitForSelector('h1');
    await page.getByRole('button', { name: 'Copy a problem report' }).click();
    await page.waitForSelector('#problem-report');
    const desktopReport = await page.locator('#problem-report').inputValue();
    assert.match(desktopReport, /Local diagnostic context \(allowlisted codes only\):/);
    assert.match(desktopReport, /Journey step: needs_profile_preferences/);
    assert.match(desktopReport, /Missing setup fields: location, roles/);
    assert.match(desktopReport, /Viewport: desktop/);
    assert.match(desktopReport, /Last screen before Help: fit/);
    assert.match(desktopReport, /Recent steps: .*fit -> help/);
    assert.match(desktopReport, /Recent stuck signals \(screen, code\):[\s\S]*fit  ai_not_connected/);
    assert.match(desktopReport, /Recent stuck signals \(screen, code\):[\s\S]*fit  low_fit_reason_required/);
    assert.match(desktopReport, /fast-track  jobs  HTTP 400 \(invalid_job_url\)/);
    for (const pii of ['Nadia', 'Solberg', 'Northwind', 'Clinical Trial', 'Harbor Diagnostics', 'Stretching into operations']) {
      assert.ok(!desktopReport.toLowerCase().includes(pii.toLowerCase()), `Desktop Help report leaked "${pii}"`);
    }
    assert.deepEqual(externalAttempts, [], 'No external requests may be sent automatically');
    await ctx.close();

    // 5. Return next day (fresh context + server restart) on desktop & narrow phone (360px & 320px)
    await srv.app.close();
    srv = await startApp();

    for (const vp of [{ name: 'phone360', width: 360, height: 780 }, { name: 'phone320', width: 320, height: 640 }]) {
      const pCtx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const pPage = await pCtx.newPage();
      pPage.setDefaultTimeout(12000);
      pPage.on('pageerror', e => pageErrors.push(`${vp.name}: ${e.message}`));
      await pPage.route('**/*', r => {
        const u = r.request().url();
        if (u.startsWith('http://127.0.0.1:') || u.startsWith('data:') || u.startsWith('blob:')) return r.continue();
        externalAttempts.push(u);
        return r.abort();
      });

      await pPage.goto(srv.base + '/#home');
      await pPage.waitForSelector('h1');
      // Return-next-day hero CTA advances past "Review your fit" to "Finish your profile to prepare"
      const homeText = await pPage.evaluate(() => document.querySelector('main')?.innerText || '');
      assert.match(homeText, /Finish your profile to prepare/);
      assert.doesNotMatch(homeText, /Review your fit\s+Northwind Bio/);

      // Zero horizontal overflow, zero clipped buttons (including .suggestions), zero severe axe violations
      const layout = await pPage.evaluate(() => {
        const clipped = [...document.querySelectorAll('button, a.button')]
          .filter(el => el.offsetParent !== null)
          .map(el => {
            const r = el.getBoundingClientRect();
            return { text: el.innerText.trim().slice(0, 40), clipped: r.right > window.innerWidth + 1 || r.left < -1 };
          })
          .filter(b => b.clipped);
        return { scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, clipped };
      });
      assert.ok(layout.scrollW <= layout.clientW + 1, `${vp.name}: overflow ${layout.scrollW} > ${layout.clientW}`);
      assert.deepEqual(layout.clipped, [], `${vp.name}: clipped buttons on Home`);

      const axe = await new AxeBuilder({ page: pPage }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      assert.deepEqual(axe.violations.filter(v => ['critical', 'serious'].includes(v.impact)), [], `${vp.name}: severe axe violations`);

      // Narrow phone Help report shows Viewport: narrow-phone
      await pPage.goto(srv.base + '/#help');
      await pPage.waitForSelector('h1');
      await pPage.getByRole('button', { name: 'Copy a problem report' }).click();
      await pPage.waitForSelector('#problem-report');
      const phoneReport = await pPage.locator('#problem-report').inputValue();
      assert.match(phoneReport, /Viewport: narrow-phone/);
      assert.match(phoneReport, /Last screen before Help: home/);
      assert.match(phoneReport, /Journey step: needs_profile_preferences/);

      await pCtx.close();
    }

    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
    await srv.app.close();
    await rm(root, { recursive: true, force: true });
  }
});
