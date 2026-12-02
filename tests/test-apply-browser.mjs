#!/usr/bin/env node

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { chromium } from 'playwright';
import {
  consumeVerifiedDraftSave,
  draftLedgerWriter,
  fillApplicationPage,
  main as applyBrowserMain,
  parseAnswerBank,
  saveDraft,
  verifyDraftSaveApproval,
} from '../lib/apply-browser.mjs';
import { BrowserCheckpointStore, createBrowserCheckpoint } from '../lib/browser-checkpoints.mjs';
import { parseTable, upsertRow } from '../lib/application-drafts.mjs';
import { evaluateApplicationGates } from '../lib/application-gates.mjs';
import { advanceApplicationPage, navigateApplicationPage } from '../lib/application-navigation.mjs';

const tempDir = mkdtempSync(join(tmpdir(), 'career-ops-apply-fixture-'));
const resumePath = join(tempDir, 'cv-test-candidate-acme-mechanical-engineer-2026-08-11.pdf');
writeFileSync(resumePath, '%PDF-1.4 deterministic fixture');

const profile = {
  candidate: {
    full_name: 'Test Candidate',
    email: 'candidate@example.test',
  },
  address: { city: 'New York' },
};
const answers = parseAnswerBank(`
## Q2 Why this role
This role matches my verified experience and interests.
`);

const applicationFixture = ({ extraFields = '', finalLabel = 'Submit application' } = {}) => `<!doctype html>
  <form id="application">
    <label for="full-name">Full name</label>
    <input id="full-name" name="full-name" required>
    <label for="email">Email address</label>
    <input id="email" name="email" type="email" required>
    <label for="city">City</label>
    <input id="city" name="city">
    <label for="why">Why this role?</label>
    <textarea id="why" name="why"></textarea>
    <label for="resume">Exact resume / CV upload</label>
    <input id="resume" name="resume" type="file" required>
    ${extraFields}
    <button type="button" id="save" onclick="window.saved = true">Save draft</button>
    <button type="submit" id="submit" onclick="window.submitted = true">${finalLabel}</button>
  </form>`;

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.setContent(applicationFixture());

  const result = await fillApplicationPage(page, { profile, answers, resumePath });
  assert.equal(await page.locator('#full-name').inputValue(), 'Test Candidate');
  assert.equal(await page.locator('#email').inputValue(), 'candidate@example.test');
  assert.equal(await page.locator('#city').inputValue(), 'New York');
  assert.match(await page.locator('#why').inputValue(), /verified experience/);
  assert.equal(
    await page.locator('#resume').evaluate((input) => input.files[0].name),
    'cv-test-candidate-acme-mechanical-engineer-2026-08-11.pdf',
  );
  assert.deepEqual(result.forbiddenControls, ['Submit application']);
  assert.equal(result.filled.find((entry) => entry.label.includes('resume'))?.action, 'upload');

  const save = await saveDraft(page);
  assert.deepEqual(save, { status: 'clicked', label: 'Save draft' });
  assert.equal(await page.evaluate(() => window.saved), true);
  assert.equal(await page.evaluate(() => window.submitted), undefined);

  await page.setContent(applicationFixture({
    extraFields: '<label for="portfolio">Portfolio URL</label><input id="portfolio" name="portfolio" required>',
    finalLabel: 'Review and Submit',
  }));
  const blocked = await fillApplicationPage(page, { profile, answers, resumePath });
  assert.equal(await page.locator('#portfolio').inputValue(), '');
  assert.ok(blocked.skipped.some((entry) => entry.label.startsWith('Portfolio URL')));
  assert.ok(blocked.blockers.some((message) => message.includes('required field has no approved value: Portfolio URL')));
  const approvalIdentity = {
    company: 'Acme',
    role: 'Mechanical Engineer',
    reportId: 'report-7',
    packetId: 'packet-7',
  };
  const artifactIdentity = { id: 'resume-7', fingerprint: 'sha-7' };
  const approvalRecord = (overrides = {}) => ({
    id: 'approval-7',
    status: 'approved',
    actionType: 'save_draft',
    callerPath: 'apply-browser.main',
    identity: approvalIdentity,
    artifactIdentity,
    sensitiveFields: ['salary', 'work_authorization'],
    sensitiveConfirmations: ['salary', 'work_authorization'],
    expiresAt: '2099-08-11T12:00:00.000Z',
    ...overrides,
  });
  const fakeLedger = (record) => {
    let consumed = false;
    return {
      load: () => ({ approvals: { [record.id]: record } }),
      consume: (id, input) => {
        consumed = true;
        return { id, status: 'consumed', input };
      },
      wasConsumed: () => consumed,
    };
  };

  assert.throws(
    () => verifyDraftSaveApproval({ approvalLedger: fakeLedger(approvalRecord()), identity: approvalIdentity, artifactIdentity }),
    /approval ID is required/,
  );
  assert.throws(
    () => verifyDraftSaveApproval({
      approvalId: 'approval-7',
      approvalLedger: fakeLedger(approvalRecord({ identity: { ...approvalIdentity, packetId: 'wrong-packet' } })),
      identity: approvalIdentity,
      artifactIdentity,
    }),
    /exactly match/,
  );
  assert.throws(
    () => verifyDraftSaveApproval({
      approvalId: 'approval-7',
      approvalLedger: fakeLedger(approvalRecord({ status: 'revoked' })),
      identity: approvalIdentity,
      artifactIdentity,
    }),
    /revoked/,
  );
  assert.throws(
    () => verifyDraftSaveApproval({
      approvalId: 'approval-7',
      approvalLedger: fakeLedger(approvalRecord({ expiresAt: '2026-08-11T09:00:00.000Z' })),
      identity: approvalIdentity,
      artifactIdentity,
      now: '2026-08-11T10:00:00.000Z',
    }),
    /expired/,
  );
  assert.throws(
    () => verifyDraftSaveApproval({
      approvalId: 'approval-7',
      approvalLedger: fakeLedger(approvalRecord({ status: 'requested' })),
      identity: approvalIdentity,
      artifactIdentity,
    }),
    /requested|not ready/,
  );
  assert.throws(
    () => verifyDraftSaveApproval({
      approvalId: 'approval-7',
      approvalLedger: fakeLedger(approvalRecord({ sensitiveConfirmations: ['salary'] })),
      identity: approvalIdentity,
      artifactIdentity,
    }),
    /sensitive-field confirmations/,
  );
  assert.throws(
    () => verifyDraftSaveApproval({
      approvalId: 'approval-7',
      approvalLedger: fakeLedger(approvalRecord()),
      identity: approvalIdentity,
      artifactIdentity,
      packetReview: { ok: false, status: 'blocked' },
    }),
    /readiness/,
  );

  const approvedLedger = fakeLedger(approvalRecord());
  const verifiedApproval = verifyDraftSaveApproval({
    approvalId: 'approval-7',
    approvalLedger: approvedLedger,
    identity: approvalIdentity,
    artifactIdentity,
    packetReview: { ok: true, status: 'ready_for_review' },
  });
  assert.throws(
    () => consumeVerifiedDraftSave({
      approval: verifiedApproval,
      approvalLedger: approvedLedger,
      identity: approvalIdentity,
      artifactIdentity,
      save: { status: 'clicked' },
    }),
    /verified draft-save/,
  );
  const consumed = consumeVerifiedDraftSave({
    approval: verifiedApproval,
    approvalLedger: approvedLedger,
    identity: approvalIdentity,
    artifactIdentity,
    save: { status: 'verified' },
    now: '2026-08-11T10:05:00.000Z',
  });
  assert.equal(consumed.status, 'consumed');
  assert.equal(approvedLedger.wasConsumed(), true);

  const checkpointRoot = mkdtempSync(join(tmpdir(), 'career-ops-apply-checkpoint-'));
  try {
    const store = new BrowserCheckpointStore({ rootPath: checkpointRoot });
    const checkpointInput = {
      callerPath: 'apply-browser.main',
      identity: approvalIdentity,
      artifactIdentity,
      portalUrl: 'https://example.test/application',
      currentStep: 'open',
      saveState: { status: 'verified' },
      fieldState: { filledCount: 3, skippedCount: 1, blockerCount: 0, forbiddenCount: 1 },
    };
    store.save(checkpointInput, { now: '2026-08-11T10:00:00.000Z' });
    const resumed = store.resume(checkpointInput, { now: '2026-08-11T10:01:00.000Z' });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.checkpoint.timestamps.lastResumedAt, '2026-08-11T10:01:00.000Z');
    const invalidated = store.resume({
      ...checkpointInput,
      identity: { ...approvalIdentity, role: 'Principal Engineer' },
    }, { now: '2026-08-11T10:02:00.000Z' });
    assert.equal(invalidated.ok, false);
    assert.equal(invalidated.status, 'invalidated');
    assert.equal(store.load().invalidated, true);
    assert.throws(
      () => createBrowserCheckpoint({ ...checkpointInput, controls: ['Submit application'] }),
      /finalizing control rejected/,
    );
  } finally {
    rmSync(checkpointRoot, { recursive: true, force: true });
  }

  assert.ok(blocked.blockers.some((message) => message.includes('finalizing controls')));

  const saveWithFinalControl = await saveDraft(page);
  assert.deepEqual(saveWithFinalControl, { status: 'clicked', label: 'Save draft' });
  assert.equal(await page.evaluate(() => window.submitted), undefined);

  // A dry run never writes the drafts ledger, so a recoverable saved_draft row
  // survives it unchanged (it used to be overwritten with filled_not_saved).
  assert.equal(draftLedgerWriter({ dryRun: true }, { upsertRow: () => { throw new Error('ledger written'); } })(), null);
  const ledgerDir = mkdtempSync(join(tmpdir(), 'career-ops-apply-dry-run-'));
  try {
    const draftsPath = join(ledgerDir, 'application-drafts.md');
    const roleUrl = 'https://boards.greenhouse.io/acme/jobs/7';
    upsertRow({ draftsPath, silent: true, company: 'Acme', role: 'Mechanical Engineer', draftStatus: 'saved_draft',
      resume: 'output/cv-saved.pdf', resumeUrl: `${roleUrl}/draft`, roleUrl, notes: 'saved draft' });
    const before = parseTable(draftsPath);
    const ledgerCalls = [];
    const dryRunBrowser = await chromium.launch({ headless: true });
    const realLog = console.log;
    console.log = () => {};
    try {
      await applyBrowserMain({
        url: roleUrl, company: 'Acme', role: 'Mechanical Engineer', portal: 'greenhouse', reportId: 'report-7', packetId: 'packet-7',
        artifactIdentity, approvalId: 'approval-7', resume: resumePath, dryRun: true,
      }, {
        approvalLedger: fakeLedger(approvalRecord()),
        checkpointStore: { save: () => null, resume: () => null },
        assertApplicationGates: (input) => ({ ok: true, run: evaluateApplicationGates(input).run }),
        upsertRow: (row) => { ledgerCalls.push(row); return upsertRow({ ...row, draftsPath, silent: true }); },
        launchBrowser: async () => ({
          newPage: async () => {
            const dryRunPage = await dryRunBrowser.newPage();
            await dryRunPage.route('**/*', (route) => route.request().url() === roleUrl
              ? route.fulfill({ contentType: 'text/html', body: applicationFixture() })
              : route.abort());
            return dryRunPage;
          },
          close: async () => {},
        }),
      });
    } finally {
      console.log = realLog;
      await dryRunBrowser.close();
    }
    assert.deepEqual(ledgerCalls, [], 'dry run must not write the drafts ledger');
    assert.deepEqual(parseTable(draftsPath), before);
    assert.equal(parseTable(draftsPath)[0].draftStatus, 'saved_draft');
  } finally {
    rmSync(ledgerDir, { recursive: true, force: true });
  }

  // A real (non-dry-run) engine pass through the custom-portal adapter: it saves and
  // verifies the draft, consumes the approval exactly once and only after a verified
  // save, follows one unambiguous Next, and stops at the final control untouched.
  // Ambiguity blocks before any save, and a failed page load records a recoverable
  // failure. Every page is a local fixture served through page.route.
  {
    const engineBrowser = await chromium.launch({ headless: true });
    const saveButton = `<button type="button" onclick="document.body.insertAdjacentHTML('beforeend', '<p>Draft saved</p>')">Save draft</button>`;
    const pagesByPath = {
      '/acme/7': `<!doctype html><form><label for="n">Full name</label><input id="n" name="full-name">${saveButton}<button type="button" onclick="location.href = '/acme/7/step-2'">Next</button></form>`,
      '/acme/7/step-2': `<!doctype html><form onsubmit="window.submitted = true; return false"><label for="w">Why this role</label><textarea id="w"></textarea>${saveButton}<button type="submit">Submit application</button></form>`,
      '/acme/8': '<!doctype html><form><label for="n">Full name</label><input id="n"><button type="button">Next</button><button type="button">Continue</button></form>',
      // A save control that is clicked but never confirms (no "saved" message, no change).
      '/acme/9': `<!doctype html><form onsubmit="window.submitted = true; return false"><label for="n">Full name</label><input id="n" name="full-name"><button type="button" onclick="window.saveClicks = (window.saveClicks || 0) + 1">Save draft</button></form>`,
    };
    const engine = async (url, { abort = false } = {}) => {
      let consumed = 0;
      const rows = [], failures = [], logs = [], opened = [];
      const ledger = { load: () => ({ approvals: { 'approval-7': approvalRecord() } }), consume: (id) => { consumed += 1; return { id, status: 'consumed' }; } };
      const realLog = console.log;
      console.log = (...line) => logs.push(line.join(' '));
      let error = null;
      try {
        await applyBrowserMain({
          url, company: 'Acme', role: 'Mechanical Engineer', portal: 'custom', reportId: 'report-7', packetId: 'packet-7',
          artifactIdentity, approvalId: 'approval-7', resume: resumePath, headed: false,
        }, {
          approvalLedger: ledger,
          checkpointStore: { save: () => null, resume: () => null, recoverFailure: (failure) => failures.push(failure) },
          assertApplicationGates: (input) => ({ ok: true, run: evaluateApplicationGates(input).run }),
          upsertRow: (row) => rows.push(row),
          launchBrowser: async () => ({
            newPage: async () => {
              const enginePage = await engineBrowser.newPage();
              opened.push(enginePage);
              await enginePage.route('**/*', (route) => {
                const body = pagesByPath[new URL(route.request().url()).pathname];
                return abort || !body ? route.abort() : route.fulfill({ contentType: 'text/html', body });
              });
              return enginePage;
            },
            close: async () => {},
          }),
        });
      } catch (caught) {
        error = caught;
      } finally {
        console.log = realLog;
      }
      const report = logs.map((line) => { try { return JSON.parse(line); } catch { return null; } }).find(Boolean) || null;
      const submitted = opened.length ? await opened[0].evaluate(() => window.submitted).catch(() => undefined) : undefined;
      const saveClicks = opened.length ? await opened[0].evaluate(() => window.saveClicks || 0).catch(() => 0) : 0;
      return { consumed, rows, failures, report, error, submitted, saveClicks, url: opened[0]?.url() };
    };
    try {
      const saved = await engine('https://apply.example.test/acme/7');
      assert.equal(saved.error, null);
      assert.equal(saved.report.draftStatus, 'review_ready');
      assert.deepEqual(saved.report.pages.map((entry) => entry.save.status), ['verified']);
      // The adapter's own continuation clicks the single Next, finds the final step
      // and hands off there, so the engine stops after one pass.
      assert.equal(saved.report.navigation.status, 'review_required');
      assert.equal(saved.report.navigation.adapter.step, 'step 2');
      assert.match(saved.report.navigation.reason, /Submit application/);
      assert.equal(saved.consumed, 1, 'the approval is consumed exactly once, after the first verified save');
      assert.equal(saved.submitted, undefined, 'the final control is never clicked');
      assert.equal(new URL(saved.url).pathname, '/acme/7/step-2', 'the single non-final Next was followed');
      assert.deepEqual(saved.rows.map((row) => row.draftStatus), ['review_ready']);

      const ambiguous = await engine('https://apply.example.test/acme/8');
      assert.equal(ambiguous.error, null);
      assert.equal(ambiguous.report.navigation.status, 'ambiguous');
      assert.equal(ambiguous.report.draftStatus, 'blocked_before_save');
      assert.equal(ambiguous.consumed, 0, 'no verified save, so the approval stays unconsumed');
      assert.match(ambiguous.rows[0].notes, /draft save blocked; values may not be persisted/);

      // The save control was clicked, but the page never confirmed a save: the run is not
      // a verified save, and the approval is not consumed.
      const unconfirmed = await engine('https://apply.example.test/acme/9');
      assert.equal(unconfirmed.error, null);
      assert.equal(unconfirmed.saveClicks, 1, 'the single safe save control was clicked once');
      assert.deepEqual(unconfirmed.report.pages.map((entry) => entry.save.status), ['unconfirmed']);
      assert.equal(unconfirmed.report.pages[0].save.adapter.saved, false);
      assert.match(unconfirmed.report.pages[0].save.adapter.blockers.join(' '), /no save confirmation/);
      assert.equal(unconfirmed.consumed, 0, 'an unconfirmed save never consumes the approval');
      assert.equal(unconfirmed.report.draftStatus, 'filled_not_saved');
      assert.deepEqual(unconfirmed.rows.map((row) => row.draftStatus), ['filled_not_saved']);
      assert.match(unconfirmed.rows[0].notes, /draft save unconfirmed; values may not be persisted/);
      assert.equal(unconfirmed.submitted, undefined, 'nothing was submitted');

      const failed = await engine('https://apply.example.test/acme/7', { abort: true });
      assert.ok(failed.error, 'an unreachable form fails the run');
      assert.equal(failed.consumed, 0);
      assert.equal(failed.failures.length, 1);
      assert.equal(failed.failures[0].saveState.status, 'failed');
      assert.equal(failed.failures[0].currentStep, 'pause');
      assert.deepEqual(failed.rows.map((row) => row.draftStatus), ['blocked_before_save']);
    } finally {
      await engineBrowser.close();
    }
  }

  // advanceApplicationPage clicks only one unambiguous, non-final, enabled
  // Continue/Next control. Every other state is a handoff that clicks nothing.
  const navPage = await browser.newPage();
  try {
    const step = async (body, options) => {
      await navPage.setContent(`<!doctype html><form onsubmit="window.submitted = true; return false">${body}</form>`);
      await navPage.evaluate(() => { window.clicked = []; document.addEventListener('click', (event) => window.clicked.push(event.target.textContent || event.target.value), true); });
      const result = await advanceApplicationPage(navPage, options);
      return { result, clicked: await navPage.evaluate(() => window.clicked), submitted: await navPage.evaluate(() => window.submitted) };
    };
    const handoff = async (body, status, reason) => {
      const { result, clicked, submitted } = await step(body);
      assert.equal(result.status, status, body);
      assert.equal(result.action, status === 'manual_authentication' ? 'handoff_authentication' : 'handoff_review');
      assert.match(result.reason, reason);
      assert.deepEqual(clicked, [], `${status} must not click anything`);
      assert.equal(submitted, undefined);
      return result;
    };
    await handoff('<label>Password <input type="password"></label><button type="button">Next</button>', 'manual_authentication', /manually/);
    await handoff('<p>Sign in with your one-time passcode</p><button type="button">Next</button>', 'manual_authentication', /manually/);
    const review = await handoff('<button type="button">Next</button><button type="submit">Submit application</button>', 'review_required', /stops before candidate submission/);
    assert.deepEqual(review.controls.map((control) => control.label), ['Submit application']);
    await handoff('<button type="button">Review your application</button>', 'review_required', /review\/finalizing/);
    await handoff('<button type="submit">Next</button>', 'review_required', /review\/finalizing/);
    const ambiguous = await handoff('<button type="button">Next</button><a href="#two" role="button">Continue</a>', 'ambiguous', /multiple/);
    assert.equal(ambiguous.controls.length, 2);
    const blocked = await handoff('<button type="button" disabled>Next</button>', 'blocked', /disabled/);
    assert.equal(blocked.controls[0].classification, 'disabled_continue');
    await handoff('<button type="button">Upload a file</button>', 'checkpoint', /no unambiguous/);

    const planned = await step('<button type="button">Save and continue</button><button type="button">Cancel</button>', { dryRun: true });
    assert.equal(planned.result.status, 'planned');
    assert.equal(planned.result.control.label, 'Save and continue');
    assert.deepEqual(planned.clicked, [], 'a dry run plans the click without performing it');

    const clicked = await step('<button type="button">Cancel</button><button type="button">Next</button>');
    assert.deepEqual([clicked.result.status, clicked.result.action, clicked.result.control.label], ['clicked', 'continue_non_final', 'Next']);
    assert.deepEqual(clicked.clicked, ['Next'], 'exactly the single non-final control was clicked');
    assert.equal(clicked.submitted, undefined);
    assert.equal(navigateApplicationPage, advanceApplicationPage);
  } finally {
    await navPage.close();
  }

  console.log('apply-browser fixture contract: passed');
} finally {
  await browser.close();
  rmSync(tempDir, { recursive: true, force: true });
}
