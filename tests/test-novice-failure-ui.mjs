// Browser test of what a person with nobody to ask actually sees when things go wrong
// (novice audit, 2026-12-08): a failed task next to their message, a stopped Plainhand
// that reconnects by itself, Connections that cannot contradict itself, sign-in errors,
// an offline "Set up" that stays on screen, and Get help with a clean problem report.
// Fictional data only.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { chromium } from 'playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { exitReason } from '../plainhand/agents.mjs';
import { candidate, fixtureAgent } from '../plainhand/test-fixtures.mjs';
import { fakeClaudeDir } from './helpers/fake-claude.mjs';

const shots = process.env.PLAINHAND_UI_OUTPUT ? path.join(process.env.PLAINHAND_UI_OUTPUT, 'novice-failures') : await mkdtemp(path.join(tmpdir(), 'plainhand-novice-ui-evidence-'));
await mkdir(shots, { recursive: true });

const fakeDir = await fakeClaudeDir();
const connectors = await mkdtemp(path.join(tmpdir(), 'plainhand-novice-connectors-'));
const originalEnv = { ...process.env };
Object.assign(process.env, { PATH: `${fakeDir}${path.delimiter}${process.env.PATH}`, PLAINHAND_CONNECTORS: connectors, PLAINHAND_CODE_WAIT_MS: '1500', FAKE_CLAUDE_MODE: 'ok' });

// What Connections lists: claude is whatever the test says it is.
let claude = { installed: false, installable: true, auth: 'not-installed' };
const providers = async () => [
  { id: 'chatgpt', name: 'ChatGPT', engine: 'Sign in with ChatGPT', command: null, bin: null, package: null, login: null, install: null, docs: 'https://developers.openai.com/', description: 'Sign in with ChatGPT.', builtIn: true, installed: true, installable: false, auth: 'sign-in-needed' },
  { id: 'claude', name: 'Claude', engine: 'Claude Code', command: 'claude', bin: 'claude', package: '@anthropic-ai/claude-code', login: 'claude auth login', install: 'npm install -g @anthropic-ai/claude-code', docs: 'https://code.claude.com/docs/en/headless', description: 'Use your signed-in Claude account.', ...claude },
];

let failWith = null, agentCalls = 0;
const agent = (id, instruction, data, options) => {
  agentCalls++;
  if (failWith) throw new Error(failWith);
  return fixtureAgent(id, instruction, data, options);
};

const FICTION = { name: 'Odalys Verhoeven', email: 'odalys.verhoeven@lanternmail.example', phone: '+1 (206) 555-0142', company: 'Fennimore Kiln Studios', resume: 'Odalys Verhoeven ran glaze-chemistry trials at Fennimore Kiln Studios and cut firing rejects by 23%.' };

async function start(root, port = 0) {
  const app = await createPlainhand({ root, providers, startFeatures: false, workflowOptions: { agent } });
  await new Promise(resolve => app.server.listen(port, '127.0.0.1', resolve));
  return { app, port: app.server.address().port };
}
const freePort = () => new Promise(resolve => { const probe = net.createServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });

const root = await mkdtemp(path.join(tmpdir(), 'plainhand-novice-ui-'));
const port = await freePort();
let { app } = await start(root, port);
const base = `http://127.0.0.1:${port}`;
let state = await app.workspace.load();
await app.workspace.saveProfile({ ...state.profile, ...candidate, name: FICTION.name, email: FICTION.email, phone: FICTION.phone, resume: FICTION.resume }, state.revision);
await app.registry.run('jobs.add', { company: FICTION.company, title: 'Kiln Technician', url: 'https://jobs.fennimore-kiln.example/1', description: `Fire kilns at ${FICTION.company}.` }, { actor: 'ui' });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await context.newPage();
page.setDefaultTimeout(20000);
const pageErrors = [];
page.on('pageerror', error => pageErrors.push(error.message));
const body = async () => (await page.locator('body').innerText());
const nav = name => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name, exact: true });
const JARGON = /\b(?:CLI|MCP|PATH|connectors?)\b|exit code|\bagents?\b/i;

try {
  // ── F3: a failed task shows its reason next to the message, with Try again ──
  await app.workspace.mutate(s => { s.provider = 'claude'; });
  claude = { installed: true, installable: true, auth: 'signed-in' };
  failWith = exitReason(`You've hit your 5-hour limit · resets 7:50pm (America/New_York)`, 1, 'Claude');
  await page.goto(base + '/#profile');
  await page.getByRole('heading', { name: 'Let’s connect the dots.' }).waitFor();
  await page.locator('#composer-interview').fill('I ran glaze trials for a fictional studio.');
  await page.locator('#composer-interview').press('Enter');
  const notice = page.locator('.task-failure');
  await notice.waitFor();
  assert.match(await notice.innerText(), /You've reached Claude's usage limit\. It resets at 7:50pm\. Plainhand will keep your work; try again then\./);
  assert.match(await notice.innerText(), /Build candidate understanding did not finish/);
  assert.ok(await notice.getByRole('button', { name: 'Try again' }).isVisible());
  // It sits inside the conversation card, next to the message box, not only in Activity.
  assert.equal(await page.locator('.interview .task-failure').count(), 1);
  await page.screenshot({ path: path.join(shots, '01-failed-chat-task.png') });
  const before = agentCalls;
  failWith = null;
  await notice.getByRole('button', { name: 'Try again' }).click();
  await page.waitForFunction(() => !document.querySelector('.task-failure'));
  // Wait for the retried interview task to finish before setting failWith and queuing another.
  for (let i = 0; i < 100; i++) {
    const s = await app.workspace.load();
    if (!s.tasks.some(t => t.kind === 'interview' && ['queued', 'running'].includes(t.status))) break;
    await new Promise(r => setTimeout(r, 50));
  }
  assert.ok(agentCalls > before, 'Try again ran the task');
  // A failure that cannot be fixed by waiting comes back with its new reason, then can be dismissed.
  failWith = exitReason('API Error: 529 overloaded_error', 1, 'Claude');
  await app.registry.run('tasks.interview', {}, { actor: 'ui' });
  // Step 3 has closed by now (a summary is waiting on step 4), so the notice is on that step.
  await page.locator('.task-failure').waitFor();
  assert.match(await page.locator('.task-failure').innerText(), /Claude is busy right now\. Your work is saved\. Try again in a few minutes\./);
  await page.locator('.task-failure').getByRole('button', { name: 'Dismiss' }).click();
  await page.waitForFunction(() => !document.querySelector('.task-failure'));
  failWith = null;

  // ── F16: a task stopped by closing Plainhand reads as that ──
  await app.workspace.mutate(s => { s.tasks.unshift({ id: 'stopped-1', kind: 'prepare', jobId: s.jobs[0].id, input: {}, status: 'interrupted', message: 'Stopped when Plainhand closed. Try again.', createdAt: new Date().toISOString(), finishedAt: new Date().toISOString() }); });
  await nav('Activity').click();
  await page.getByText('Stopped when Plainhand closed. Try again.').first().waitFor();
  assert.doesNotMatch(await body(), /Task canceled|continue from saved work/);
  assert.ok(await page.getByRole('button', { name: 'Try again' }).first().isVisible());

  // ── F5: Connections never says "In use" while step 1 says "Set up" ──
  await page.goto(base + '/#connections');
  await page.getByRole('radio', { name: /Claude Pro or Max/ }).check();
  await page.getByRole('heading', { name: 'Claude', exact: true }).waitFor();
  assert.ok(await page.getByText('In use', { exact: true }).isVisible(), 'installed and chosen: in use');
  assert.match(await body(), /Claude is connected/);
  claude = { installed: false, installable: true, auth: 'not-installed' };   // an update removed the program
  await page.getByRole('button', { name: 'Recheck' }).click();
  await page.getByText('Needs setting up', { exact: true }).waitFor();
  const text = await body();
  assert.doesNotMatch(text, /In use/, 'not "In use" while it is not there');
  assert.doesNotMatch(text, /Claude is connected/);
  assert.match(text, /Claude needs to be set up again/);
  assert.ok(await page.getByRole('button', { name: 'Set up Claude' }).isVisible());
  assert.equal(await page.locator('.nav-item[href="#connections"] .status-dot').count(), 0, 'the menu dot is gone too');
  await page.screenshot({ path: path.join(shots, '02-connections-not-set-up.png') });

  // ── F17: setting up while offline fails fast and the message stays ──
  process.env.npm_config_registry = 'http://127.0.0.1:9/';
  const originalPath = process.env.PATH;
  process.env.PATH = path.dirname(process.execPath);   // no `claude` anywhere
  const started = Date.now();
  await page.getByRole('button', { name: 'Set up Claude' }).click();
  const offline = page.getByText(/could not reach the internet/);
  await offline.first().waitFor({ timeout: 20000 });
  assert.ok(Date.now() - started < 20000, `offline setup took ${Date.now() - started} ms`);
  await page.waitForTimeout(6000);   // the toast is gone by now; the message must not be
  assert.ok(await page.locator('.provider .notice', { hasText: /could not reach the internet.*press Set up Claude again/ }).isVisible(), 'inline message stays after the toast');
  assert.ok(await page.getByRole('button', { name: 'Try again: set up Claude' }).isVisible());
  await page.screenshot({ path: path.join(shots, '03-offline-setup.png') });
  process.env.PATH = originalPath; delete process.env.npm_config_registry;

  // ── F11, F12: sign-in ──
  claude = { installed: true, installable: true, auth: 'sign-in-needed' };
  process.env.FAKE_CLAUDE_LOGIN = 'ignore-code';
  await page.getByRole('button', { name: 'Recheck' }).click();
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('link', { name: 'Continue sign-in' }).waitFor();
  // Pressing Check and use now says so, on the card and not only in a toast.
  await page.getByRole('button', { name: 'Check and use' }).click();
  const first = page.locator('.provider .notice', { hasText: 'Finish signing in first.' });
  await first.waitFor();
  assert.doesNotMatch(await first.innerText(), /Open Connections/);
  // A code that does not work ends the wait with an error and a way forward.
  await page.getByLabel(/Only if Claude’s page showed you a code/).fill('not-a-real-code-123');
  await page.getByRole('button', { name: 'Send code' }).click();
  const bad = page.locator('.provider .notice', { hasText: /That code didn[’']t work/ });
  await bad.waitFor({ timeout: 15000 });
  assert.match(await bad.innerText(), /Press Sign in to get a new code/);
  const guide = bad.getByRole('link', { name: /setup guide/ });
  assert.match(await guide.getAttribute('href'), /^https:\/\/code\.claude\.com\//);
  await page.screenshot({ path: path.join(shots, '04-wrong-code.png') });
  // The "official setup guide" words are a real link, not plain text.
  assert.doesNotMatch(await bad.innerText(), /official setup guide/);

  // ── F14: a stale tab says one thing, then reconnects by itself ──
  await page.goto(base + '/#home');
  await page.getByRole('heading', { name: /Welcome back/ }).waitFor();
  const firstSession = await page.evaluate(() => document.querySelector('meta[name="plainhand-session"]').content);
  await app.close();
  const banner = page.getByRole('alert').filter({ hasText: 'Plainhand has stopped' });
  await banner.waitFor({ timeout: 15000 });
  const stopped = await banner.innerText();
  assert.match(stopped, /Your saved work is safe/);
  assert.match(stopped, /type plainhand and press (?:Enter|Return)/);
  assert.match(stopped, /reconnects by itself/);
  assert.doesNotMatch(stopped, /session expired|Connection lost/i);
  await page.screenshot({ path: path.join(shots, '05-stopped.png') });
  ({ app } = await start(root, port));
  await page.waitForFunction(() => document.querySelector('meta[name="plainhand-session"]')?.content && !document.querySelector('.offline-banner'), null, { timeout: 20000 });
  const secondSession = await page.evaluate(() => document.querySelector('meta[name="plainhand-session"]').content);
  assert.notEqual(secondSession, firstSession, 'the page reloaded itself against the restarted copy');
  assert.doesNotMatch(await body(), /session expired/i);
  await page.getByRole('heading', { name: /Welcome back/ }).waitFor();

  // ── F19, F21: Get help, and wording on the screens a novice reads ──
  await app.workspace.mutate(s => { s.provider = 'claude'; s.tasks.unshift({ id: 'leak', kind: 'prepare', jobId: null, input: {}, status: 'failed', message: `Could not write for ${FICTION.name} at ${FICTION.company}: ${FICTION.email} ${FICTION.phone}`, createdAt: new Date().toISOString() }); });
  claude = { installed: true, installable: true, auth: 'signed-in' };
  await nav('Get help').click();
  await page.getByRole('heading', { name: 'Get help', exact: true }).waitFor();
  assert.match(await body(), /Claude says I have reached my usage limit/);
  await page.getByText('I closed the window and Plainhand stopped').click();
  assert.match(await body(), /use the Plainhand shortcut the installer made/);
  assert.ok(await page.getByRole('link', { name: 'Report a problem on GitHub' }).getAttribute('href').then(href => href.startsWith('https://github.com/akhan157/Plainhand/issues')));
  // A browser failure before a task exists should still explain where it happened.
  await page.route('**/api/jobs/lookup', route => route.fulfill({ status: 503, json: { error: 'private-error-123' } }));
  await page.evaluate(async () => {
    const { api } = await import('/ui/core.mjs');
    try { await api('jobs/lookup', { url: 'https://private.invalid/secret' }); } catch {}
  });
  await page.getByRole('button', { name: 'Copy a problem report' }).click();
  const report = await page.locator('#problem-report').inputValue();
  assert.match(report, /^Plainhand problem report/);
  assert.match(report, /Connected AI: Claude/);
  assert.match(report, /help  jobs\/lookup  HTTP 503/);
  assert.doesNotMatch(report, /private-error-123|private\.invalid/);
  assert.match(report, /prepare failed/);
  for (const piece of [FICTION.name, 'Odalys', 'Verhoeven', FICTION.email, 'lanternmail', '555-0142', FICTION.company, 'Fennimore', 'glaze', 'Kiln Technician', 'fennimore-kiln']) assert.ok(!report.includes(piece), `report leaked "${piece}"`);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), report, 'the same text is on the clipboard');
  await page.screenshot({ path: path.join(shots, '06-get-help.png') });

  await page.route('**/api/support/report', route => route.abort());
  await page.getByRole('button', { name: 'Copy a problem report' }).click();
  await page.waitForFunction(() => document.querySelector('#problem-report').value.includes('browser only'));
  const fallback = await page.locator('#problem-report').inputValue();
  assert.match(fallback, /support\/report  network error/);
  assert.doesNotMatch(fallback, /private-error-123|private\.invalid/);

  // Words a novice would not know, on the screens they must read.
  for (const [view, label] of [['home', 'Home'], ['connections', 'Connections'], ['profile', 'Profile & brain'], ['activity', 'Activity'], ['usage', 'AI usage'], ['help', 'Get help']]) {
    await page.goto(`${base}/#${view}`);
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    await page.waitForTimeout(150);
    const visible = await body();
    const jargon = JARGON.exec(visible);
    assert.equal(jargon, null, `${label}: "${jargon?.[0]}" in: ${visible.slice(Math.max(0, (jargon?.index ?? 0) - 80), (jargon?.index ?? 0) + 60).replace(/\n/g, " | ")}`);
    const hit = /.{0,50}\bworkspace\b.{0,30}/i.exec(visible);
    assert.equal(hit, null, `${label} says "workspace": ${hit?.[0]}`);
  }
  await page.goto(`${base}/#connections`);
  for (const choice of ['ChatGPT Plus or Pro', 'Claude Pro or Max', 'A Google account', 'None of these yet']) {
    await page.getByRole('radio', { name: new RegExp(choice) }).check();
    assert.doesNotMatch(await body(), /\bCLI\b|\bMCP\b|\bPATH\b|\bagent\b/i, `Connections / ${choice}`);
  }
  assert.deepEqual(pageErrors, []);
  console.log('Novice failure-path browser test passed.');
} finally {
  await browser.close();
  await app.close().catch(() => {});
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
  await rm(root, { recursive: true, force: true }); await rm(fakeDir, { recursive: true, force: true }); await rm(connectors, { recursive: true, force: true });
}
