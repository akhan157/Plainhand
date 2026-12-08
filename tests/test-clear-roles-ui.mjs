// Browser check for Jobs → Your roles: "Clear searched roles" with its confirmation
// dialog, per-row removal and undo, at desktop and phone widths.
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { fixtureProviders } from '../plainhand/test-fixtures.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'plainhand-clear-ui-'));
const shots = process.env.PLAINHAND_UI_OUTPUT || await mkdtemp(path.join(tmpdir(), 'plainhand-clear-ui-evidence-'));
await mkdir(shots, { recursive: true });
console.log(`Browser evidence: ${shots}`);
const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
const at = new Date().toISOString();
const role = (id, title, extra = {}) => ({ id, company: 'Firefly', title, location: 'Cedar Park, TX', url: `https://fireflyspace.wd115.myworkdayjobs.com/en-US/Firefly/job/Cedar-Park-TX/${id}_JR1`, stage: 'inbox', selected: false, description: '', createdAt: at, discovered: { source: 'Firefly', at }, ...extra });
const seed = () => app.workspace.mutate(state => {
  state.jobs = [
    role('f1', 'Propulsion Intern'), role('f2', 'Avionics Technician'), role('f3', 'GNC Engineer'),
    role('f4', 'Test Engineer', { evaluation: { score: 3.1, recommendation: 'Investigate', summary: 'Partial fit.', matches: [], gaps: [], questions: [], legitimacyNotes: [] }, stage: 'evaluated', status: 'Evaluated' }),
    role('p1', 'Systems Engineer', { selected: true, evaluation: { score: 4.4, recommendation: 'Apply', summary: 'Strong fit.', matches: [], gaps: [], questions: [], legitimacyNotes: [] }, stage: 'evaluated' }),
    role('p2', 'Launch Engineer', { submittedAt: at, status: 'Applied', stage: 'submitted', evaluation: { score: 4.6, recommendation: 'Apply', summary: 'Strong fit.', matches: [], gaps: [], questions: [], legitimacyNotes: [] } }),
    { ...role('m1', 'Saved By Hand'), company: 'Acme', discovered: undefined, url: 'https://jobs.lever.co/acme/1' },
  ];
});
const shot = async (page, name) => { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: path.join(shots, name), fullPage: true }); };
const titles = page => page.locator('.job-list .job-title').allInnerTexts();
let browser;
const errors = [];
try {
  await seed();
  browser = await chromium.launch({ headless: true });
  for (const [label, viewport] of [['desktop', { width: 1440, height: 1000 }], ['mobile', { width: 390, height: 844 }]]) {
    await seed();
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(`${label}: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`${label}: ${m.text()}`); });
    await page.goto(base + '/#jobs');
    const roles = page.locator('section.card', { has: page.getByRole('heading', { name: 'Your roles' }) });
    await roles.getByText('Propulsion Intern').waitFor();
    assert.equal((await titles(page)).length, 7, `${label}: all roles listed`);

    // Started roles have no remove button; untouched ones do.
    assert.equal(await page.getByRole('button', { name: 'Remove Systems Engineer at Firefly' }).count(), 0, `${label}: a chosen role cannot be removed`);
    assert.equal(await page.getByRole('button', { name: 'Remove Launch Engineer at Firefly' }).count(), 0, `${label}: an applied role cannot be removed`);
    assert.equal(await page.getByRole('button', { name: 'Remove Propulsion Intern at Firefly' }).count(), 1, `${label}: an untouched role can be removed`);

    await roles.getByRole('button', { name: 'Clear searched roles' }).click();
    const dialog = page.getByRole('dialog', { name: 'Clear searched roles?' });
    await dialog.waitFor();
    // Default: discovered, unevaluated, unstarted roles only.
    await dialog.getByText('3 roles will be removed.').waitFor();
    assert.match(await dialog.innerText(), /Roles found by checking sources \(3\)/);
    assert.match(await dialog.innerText(), /Every role you haven't started \(4\)/);
    assert.match(await dialog.innerText(), /Kept: 1 evaluated, 1 chosen, 1 applied to\./);
    assert.match(await dialog.innerText(), /never cleared/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${label}: the dialog fits without sideways scrolling`);
    const box = await dialog.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1, `${label}: the dialog is inside the viewport`);
    await shot(page, `clear-roles-dialog-${label}.png`);

    // Options change the count before anything happens.
    await dialog.getByRole('checkbox', { name: /Also clear evaluated roles/ }).check();
    await dialog.getByText('4 roles will be removed.').waitFor();
    await dialog.getByRole('radio', { name: /Every role you haven't started/ }).check();
    await dialog.getByText('5 roles will be removed.').waitFor();
    await dialog.getByRole('radio', { name: /Roles found by checking sources/ }).check();
    await dialog.getByRole('checkbox', { name: /Also clear evaluated roles/ }).uncheck();
    await dialog.getByText('3 roles will be removed.').waitFor();

    // Keeping them changes nothing.
    await dialog.getByRole('button', { name: 'Keep them' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal((await titles(page)).length, 7, `${label}: Keep them removes nothing`);

    await roles.getByRole('button', { name: 'Clear searched roles' }).click();
    await dialog.getByRole('button', { name: 'Clear 3 roles' }).click();
    await dialog.waitFor({ state: 'detached' });
    const undoBar = roles.getByRole('status').filter({ hasText: 'Cleared 3 roles.' });
    await undoBar.waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.job-list .job-title').length === 4);
    assert.deepEqual((await titles(page)).sort(), ['Launch Engineer', 'Saved By Hand', 'Systems Engineer', 'Test Engineer'], `${label}: only untouched searched roles were cleared`);
    const tabs = await page.getByRole('tablist', { name: 'Role filter' }).innerText();
    assert.match(tabs, /All\s*4/, `${label}: counts update right away`);
    await shot(page, `clear-roles-after-${label}.png`);
    let state = await app.workspace.load();
    assert.equal(state.dismissedRoles.length, 3);

    await undoBar.getByRole('button', { name: 'Undo' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.job-list .job-title').length === 7);
    state = await app.workspace.load();
    assert.equal(state.jobs.length, 7, `${label}: undo restores every cleared role`);

    // One role at a time, with the same undo.
    await page.getByRole('button', { name: 'Remove Saved By Hand at Acme' }).click();
    const one = roles.getByRole('status').filter({ hasText: 'Removed Saved By Hand at Acme.' });
    await one.waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.job-list .job-title').length === 6);
    await one.getByRole('button', { name: 'Undo' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.job-list .job-title').length === 7);
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log('Clear searched roles UI: desktop and mobile passed.');
} finally {
  await browser?.close();
  await app.close();
  await rm(root, { recursive: true, force: true });
}
