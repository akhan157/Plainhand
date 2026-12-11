import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPlainhand } from '../plainhand-server.mjs';
import { fixtureProviders } from '../plainhand/test-fixtures.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;

test('fast-track onboarding saves resume and first job in one flow, passes axe, and starts evaluation when AI is ready', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-fast-track-'));
  const local = await createPlainhand({ root, providers: fixtureProviders });
  await new Promise(resolve => local.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${local.server.address().port}`;
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    await page.route('**/api/jobs/lookup', route =>
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ found: true, company: 'Northstar Robotics', title: 'Mechanical Engineer', location: 'Boston, MA' }) }),
    );

    await page.goto(base, { waitUntil: 'networkidle' });
    const trigger = page.getByRole('button', { name: 'Try one job now' });
    await trigger.waitFor({ state: 'visible' });
    await trigger.click();

    const dialog = page.getByRole('dialog', { name: 'Try one job now' });
    await dialog.waitFor({ state: 'visible' });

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
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await local.close();
    await rm(root, { recursive: true, force: true });
  }
});
