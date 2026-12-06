// The Packet tab in a real browser: "Use suggested wording" changes the packet being
// reviewed and says so, and a packet the factual review stopped names the sentence and
// the options. Fictional data, a scripted provider, no network.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { REVIEW_INSTRUCTION } from '../plainhand/agents.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'plainhand-packet-ui-'));
const SUMMARY = 'Mechanical engineer who tests chassis designs.';
const BETTER = 'Mechanical engineer who designed and tested a lightweight chassis for a Formula SAE team.';
let reviewIssues = [];
const app = await createPlainhand({ root, providers: fixtureProviders, workflowOptions: {
  agent: (provider, instruction, data) => {
    const result = fixtureAgent(provider, instruction, data);
    if (instruction === REVIEW_INSTRUCTION) {
      const packet = data.packet;
      return { passed: !reviewIssues.length, issues: reviewIssues, calibration: [{ id: 'resume:0', claim: packet.resume[0].text, rating: 'undersold', kind: 'results', reason: 'Leaves out what you built.', suggestion: BETTER }] };
    }
    if (instruction.includes('Prepare a') && result.resume?.length) result.resume[0] = { ...result.resume[0], text: SUMMARY };
    return result;
  },
  verifier: async () => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: 'Graduate engineering design and testing role. '.repeat(15), checkedAt: new Date().toISOString(), reason: 'Synthetic test browser snapshot.' }),
} });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
const state = await app.workspace.load();
await app.workspace.saveProfile({ ...state.profile, ...candidate }, state.revision);
await app.workspace.mutate(s => { s.provider = 'codex'; });
const ui = (name, input) => app.registry.run(name, input, { actor: 'ui' });
const settle = async () => { for (let i = 0; i < 6; i++) await app.workflow.queue; };
await ui('tasks.standard', {}); await settle(); await ui('standard.approve', {});
const jobId = (await ui('jobs.add', { company: 'Test Company', title: 'Graduate Engineer', url: 'https://jobs.lever.co/test/ui-1' })).result.id;
await ui('tasks.evaluate', { jobId }); await settle();
await ui('jobs.select', { jobId, selected: true });
await ui('tasks.prepare', { jobId }); await settle();

let browser;
const errors = [];
try {
  browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.getByRole('button', { name: 'Graduate Engineer', exact: true }).first().click();
  await page.getByRole('tab', { name: 'Packet', exact: true }).click();
  const panel = page.locator('aside.context');
  await panel.getByRole('heading', { name: 'You can say more', exact: true }).waitFor({ timeout: 20000 });
  assert.ok((await panel.locator('.document').first().textContent()).includes(SUMMARY));

  // 1. Use suggested wording: a visible confirmation, the packet text changes, the card goes.
  await panel.getByRole('button', { name: 'Use suggested wording', exact: true }).click();
  await page.locator('[role="status"], .toast').filter({ hasText: 'Suggested wording is now in your packet' }).first().waitFor({ timeout: 20000 });
  await panel.getByRole('heading', { name: 'You can say more', exact: true }).waitFor({ state: 'detached', timeout: 10000 });
  assert.ok((await panel.locator('.document').first().textContent()).includes(BETTER), 'the resume preview carries the suggested wording');
  assert.ok(!(await panel.locator('.document').first().textContent()).includes(SUMMARY), 'and no longer the old line');
  const saved = (await app.workspace.load()).jobs.find(job => job.id === jobId);
  assert.equal(saved.packet.resume[0].text, BETTER);
  assert.equal(saved.approvedHash, null);
  assert.equal((await app.workspace.load()).claimLine.decisions.at(-1).decision, 'use-suggestion');

  // 2. A packet the review stopped: the sentence and the options, in plain words.
  reviewIssues = ['cover:0 ("I grew the account book by 40%."): 40% is not in any factual source'];
  await ui('tasks.prepare', { jobId }); await settle();
  await page.reload();
  await page.getByRole('button', { name: 'Graduate Engineer', exact: true }).first().click();
  await page.getByRole('tab', { name: 'Packet', exact: true }).click();
  const failure = panel.locator('.notice').filter({ hasText: 'Plainhand could not finish this packet' });
  await failure.waitFor({ timeout: 20000 });
  const text = await failure.textContent();
  assert.ok(text.includes('I grew the account book by 40%.'), 'it quotes the sentence');
  assert.match(text, /Edit:.*Your answers or corrections/s);
  assert.match(text, /Try again:/);
  await failure.getByRole('button', { name: 'Add it on the Fit tab', exact: true }).click();
  await panel.getByRole('heading', { name: 'Job description & your context' }).waitFor();
  assert.deepEqual(errors, []);
  console.log('packet review UI: ok');
} finally {
  await browser?.close();
  await app.close();
  await rm(root, { recursive: true, force: true });
}
