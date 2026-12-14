import { attachBrowserCoverage } from './helpers/browser-coverage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPlainhand } from '../plainhand-server.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;

async function withWorkspace(connected, run, profile = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-fast-track-'));
  const local = await createPlainhand({ root, providers: fixtureProviders, workflowOptions: {
    agent: fixtureAgent,
    verifier: async () => ({ state: 'active', legitimacy: 'synthetic-test', description: 'Mechanical Engineer designing and testing lightweight chassis components. '.repeat(8), checkedAt: new Date().toISOString() }),
  } });
  await new Promise(resolve => local.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${local.server.address().port}`;
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'fast-track');

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    await local.workspace.mutate(state => {
      if (connected) state.provider = 'codex';
      Object.assign(state.profile, profile);
    });

    await page.goto(base, { waitUntil: 'networkidle' });
    const trigger = page.getByRole('button', { name: 'Try one job now' });
    await trigger.waitFor({ state: 'visible' });
    await trigger.click();

    const dialog = page.getByRole('dialog', { name: 'Try one job now' });
    await dialog.waitFor({ state: 'visible' });

    await run({ page, dialog, local });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await local.close();
    await rm(root, { recursive: true, force: true });
  }
}

const posting = { found: true, company: 'Northstar Robotics', title: 'Mechanical Engineer', location: 'Boston, MA' };
test('fast-track saves a first job and opens Connections without a selected AI', () =>
  withWorkspace(false, async ({ page, dialog, local }) => {
    await page.route('**/api/jobs/lookup', route => route.fulfill({ json: posting }));
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    assert.deepEqual(violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })), [], 'fast-track dialog passes WCAG 2.1 AA');

    await dialog.getByLabel('Full name').fill('Alex Morgan');
    await dialog.getByLabel('Or paste your resume text').fill('Alex Morgan\nBoston, MA | alex@example.invalid\n\nEXPERIENCE\nNorthstar Robotics — Mechanical Intern (2025)\nDesigned and tested a lightweight chassis bracket.');
    await dialog.getByLabel('Job posting URL').fill('https://boards.greenhouse.io/northstar/jobs/42');
    await dialog.getByLabel('Company').focus();

    await page.waitForFunction(() => document.getElementById('ft-company')?.value === 'Northstar Robotics');
    assert.equal(await dialog.getByLabel('Role').inputValue(), 'Mechanical Engineer');

    await dialog.getByRole('button', { name: /Save &/ }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 10000 });

    const state = await local.workspace.load();
    assert.equal(state.profile.name, 'Alex Morgan');
    assert.match(state.profile.resume, /lightweight chassis bracket/);
    assert.equal(state.jobs.length, 1);
    assert.equal(state.jobs[0].company, 'Northstar Robotics');
    assert.equal(state.jobs[0].title, 'Mechanical Engineer');
    await page.waitForURL('**/#connections');
    assert.equal(state.tasks.length, 0);
  }));

test('unreadable link stays editable, then a changed URL discards the previous posting', () =>
  withWorkspace(false, async ({ page, dialog, local }) => {
    await page.route('**/api/jobs/lookup', route => route.fulfill({ json: route.request().postDataJSON().url.endsWith('/one') ? posting : { found: false } }));
    await dialog.locator('#ft-name').fill('Alex Morgan');
    await dialog.locator('#ft-resume').fill(candidate.resume);
    const url = dialog.locator('#ft-url');
    await url.fill('https://example.org/one');
    await url.press('Tab');
    await page.waitForFunction(() => document.querySelector('#ft-company').value === 'Northstar Robotics');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Try one job now' }).click();
    assert.equal(await dialog.locator('#ft-company').inputValue(), posting.company);
    await url.fill('https://example.org/two');
    await url.press('Enter');
    await dialog.getByRole('alert').waitFor({ timeout: 3000 });
    assert.equal(await dialog.locator('#ft-company').inputValue(), '');
    assert.equal((await local.workspace.load()).profile.resume, '');
    await dialog.locator('#ft-company').fill('New employer');
    await dialog.locator('#ft-title').fill('Designer');
    await dialog.getByRole('button', { name: /Save &/ }).click();
    await page.waitForURL('**/#connections');
    const { jobs } = await local.workspace.load();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].company, 'New employer');
    assert.equal(jobs[0].location || '', '');
  }));

for (const failed of [true, false]) test('connected fast-track ' + (failed ? 'explains a rejected evaluation and offers retry' : 'requests evaluation for the saved role'), () =>
  withWorkspace(true, async ({ page, dialog, local }) => {
    await page.route('**/api/jobs/lookup', route => route.fulfill({ json: posting }));
    if (failed) await page.route('**/api/tasks', route => route.fulfill({ status: 503, json: { error: 'Queue unavailable' } }), { times: 1 });
    await dialog.locator('#ft-name').fill('Alex Morgan');
    await dialog.locator('#ft-resume').fill(candidate.resume);
    await dialog.locator('#ft-url').fill('https://example.org/one');
    const request = page.waitForRequest('**/api/tasks', { timeout: 5000 });
    await dialog.getByRole('button', { name: 'Save & evaluate' }).click();
    const body = (await request).postDataJSON();
    const { jobs } = await local.workspace.load();
    assert.equal(jobs.length, 1);
    assert.deepEqual(body, { kind: 'evaluate', jobId: jobs[0].id });
    if (failed) {
      await page.getByText(/Queue unavailable/).waitFor({ timeout: 3000 });
      await page.getByRole('button', { name: 'Evaluate fit' }).click();
    }
    await page.getByText('Your hands-on engineering project is relevant.').first().waitFor({ timeout: 5000 });
    const saved = await local.workspace.load();
    assert.equal(saved.jobs.length, 1);
    assert.equal(saved.jobs[0].evaluation.score, 4.4);
    assert.equal(saved.tasks.filter(task => task.kind === 'evaluate').length, 1);
    assert.ok(!saved.profile.roles && !saved.profile.location);
    await assert.rejects(local.workflow.enqueue('prepare', jobs[0].id), /target roles, and location/);
    await page.getByRole('button', { name: 'Complete profile', exact: true }).click({ timeout: 3000 });
    await page.waitForURL('**/#profile', { timeout: 3000 });
  }));

test('a late lookup cannot overwrite the new link or manual edits', () =>
  withWorkspace(false, async ({ page, dialog }) => {
    const first = Promise.withResolvers();
    await page.route('**/api/jobs/lookup', route => {
      if (route.request().postDataJSON().url.endsWith('/one')) first.resolve(route);
      else return route.fulfill({ json: { ...posting, title: 'Designer' } });
    });
    const url = dialog.locator('#ft-url');
    await url.fill('https://example.org/one');
    await url.press('Tab');
    const stale = await first.promise;
    await url.fill('https://example.org/two');
    await dialog.locator('#ft-company').fill('My correction');
    await page.waitForFunction(() => document.querySelector('#ft-title').value === 'Designer');
    const finished = page.waitForEvent('requestfinished', req => req === stale.request());
    await stale.fulfill({ json: posting });
    await finished;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await dialog.locator('#ft-company').inputValue(), 'My correction');
    assert.equal(await dialog.locator('#ft-title').inputValue(), 'Designer');
    assert.equal(await url.inputValue(), 'https://example.org/two');
  }));

test('a saved resume without a name can finish setup and review text after changing a link', () =>
  withWorkspace(false, async ({ page, dialog, local }) => {
    await page.route('**/api/jobs/lookup', route => route.fulfill({ json: { found: false } }));
    await dialog.getByLabel('Full name').fill('Alex Morgan');
    const url = dialog.locator('#ft-url');
    await url.fill('https://example.org/old');
    await dialog.locator('summary').click();
    await dialog.locator('#ft-description').fill('Mechanical engineering and design.');
    await url.fill('https://example.org/new');
    await dialog.getByRole('button', { name: 'Keep description' }).click();
    await dialog.locator('#ft-company').fill('Northstar');
    await dialog.locator('#ft-title').fill('Designer');
    await dialog.getByRole('button', { name: /Save &/ }).click();
    await page.waitForURL('**/#connections', { timeout: 5000 });
    const { jobs, profile } = await local.workspace.load();
    assert.equal(profile.name, 'Alex Morgan');
    assert.equal(profile.resume, candidate.resume.trim());
    assert.equal(jobs[0].description, 'Mechanical engineering and design.');
    assert.equal(jobs[0].url, 'https://example.org/new');
  }, { resume: candidate.resume }));
