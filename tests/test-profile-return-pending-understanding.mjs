// Edge case split out of the unseeded novice journey (test-novice-audit-ux-regressions):
// a person who already has an understanding awaiting review, and a selected role that still
// needs target roles and location. "Complete profile" from that role must open step 1 (the
// fields the role asked for), not the pending review, and "Return to <company>" must reopen
// that same role, out of two. Saving the profile clears the old understanding by design
// (store.saveProfile), because it was built from the profile that changed.
// Without a role to return to, the pending review still comes first.
// Fictional data only; no external requests.
import { attachBrowserCoverage } from './helpers/browser-coverage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';

const verifier = async () => ({ state: 'active', legitimacy: 'synthetic-test', description: 'Mechanical Engineer designing and testing lightweight chassis components. '.repeat(8), checkedAt: new Date().toISOString() });

async function settle(app) {
  for (let i = 0; i < 1500; i++) {
    await app.workflow.queue;
    const state = await app.workspace.load();
    if (!state.tasks.some(task => ['queued', 'running'].includes(task.status))) return state;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('tasks did not settle');
}

test('Complete profile from a role opens step 1 over a pending understanding, and Return reopens that role', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-return-pending-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false, workflowOptions: { agent: fixtureAgent, verifier } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const ui = (name, input) => app.registry.run(name, input, { actor: 'ui' });
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'profile-return-pending-understanding');
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/*', route => (/^(http:\/\/127\.0\.0\.1:|data:|blob:)/.test(route.request().url()) ? route.continue() : route.abort()));
  try {
    // Name and resume only (no roles or location), two evaluated roles, the second selected.
    let state = await app.workspace.load();
    await app.workspace.saveProfile({ ...state.profile, name: candidate.name, resume: candidate.resume, roles: '', location: '' }, state.revision);
    await app.workspace.mutate(latest => { latest.provider = 'codex'; });
    const { result: { id: otherId } } = await ui('jobs.add', { company: 'Beta Motors', title: 'Test Engineer', url: 'https://jobs.lever.co/beta/return-pending-1' });
    const { result: { id: jobId } } = await ui('jobs.add', { company: 'Acme Robotics', title: 'Graduate Mechanical Engineer', url: 'https://jobs.lever.co/acme/return-pending-2' });
    await ui('tasks.evaluate', { jobId: otherId });
    await ui('tasks.evaluate', { jobId });
    await settle(app);
    await ui('jobs.select', { jobId, selected: true });
    const pending = { approved: false, result: { summary: 'Graduate engineer who tests chassis parts and writes plainly.', strengths: [], gaps: [], questions: [] } };
    await app.workspace.mutate(latest => { latest.understanding = structuredClone(pending); });

    // Without a role to return to, the pending review is the step that opens.
    await page.goto(base + '/#profile');
    await page.locator('.profile-step.open').waitFor();
    assert.match(await page.locator('.profile-step.open').innerText(), /Check how Plainhand sees you/);

    // From the selected role: Complete profile → step 1, not the pending review.
    await page.goto(base + '/#jobs');
    await page.getByRole('button', { name: 'Graduate Mechanical Engineer' }).first().click();
    await page.locator('.job-panel .panel-title', { hasText: 'Graduate Mechanical Engineer' }).waitFor();
    await page.getByRole('button', { name: 'Complete profile' }).click();
    await page.waitForFunction(() => location.hash === '#profile');
    await page.locator('#profile-location').waitFor({ state: 'visible' });
    const open = page.locator('.profile-step.open');
    assert.equal(await open.count(), 1, 'one step is open');
    assert.match(await open.innerText(), /Your basics and resume/);
    assert.match(await open.innerText(), /still needed to prepare documents: location and target roles/i);
    assert.doesNotMatch(await page.locator('.profile-step').first().innerText(), /\bDone\b/);

    await page.locator('#profile-location').fill(candidate.location);
    await page.locator('#profile-roles').fill(candidate.roles);
    await page.getByRole('button', { name: 'Save my profile' }).click();
    await page.getByRole('button', { name: 'Return to Acme Robotics' }).click();

    // The same role, not the other one, and the fit check is flagged for a new evaluation.
    await page.waitForFunction(() => location.hash.startsWith('#jobs'));
    await page.locator('.job-panel .panel-title').waitFor();
    assert.equal(await page.locator('.job-panel .panel-title').innerText(), 'Graduate Mechanical Engineer');
    assert.equal(await page.locator('.job-panel .eyebrow').first().textContent(), 'Acme Robotics');
    await page.getByText('Your profile changed since this fit check').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Prepare application' }).count(), 0);

    state = await app.workspace.load();
    assert.equal(state.profile.location, candidate.location);
    assert.equal(state.profile.roles, candidate.roles);
    assert.equal(state.understanding, null, 'a saved profile clears the understanding built from the old one');
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
