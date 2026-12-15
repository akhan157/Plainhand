// Failure paths and "day two" for people with nobody to ask (novice audit, 2026-12-08):
// plain AI-failure messages from the Claude program's real wording, interrupted tasks,
// connectors that survive an update, sign-in errors, the localhost address, the busy
// port, the installer's PATH and shortcut work, and a problem report with no personal data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm, access, chmod } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlainhand } from '../plainhand-server.mjs';
import { exitReason, executeAgent, limitResetTime, connectorsRoot, installProvider, providerById, providerCommand } from '../plainhand/agents.mjs';
import { STOPPED_MESSAGE } from '../plainhand/workflow.mjs';
import { buildProblemReport, redact, serverLog } from '../plainhand/support-report.mjs';
import { candidate, fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { fakeClaudeDir, FAKE_CLAUDE_OUTPUT } from './helpers/fake-claude.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Passed to the shell as an environment value, not spliced into the command text.
const INSTALL_SH = path.join(ROOT, 'install.sh');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const JARGON = /exit(?:ed)? (?:with )?code|\bCLI\b|terminal|\bagent\b/i;

async function waitFor(label, probe, timeout = 8000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await sleep(20);
  }
}

// A fake `claude` first on PATH and an empty connector folder, for the length of one test.
async function withFakeClaude(mode, run, extraEnv = {}) {
  const dir = await fakeClaudeDir();
  const connectors = await mkdtemp(path.join(tmpdir(), 'plainhand-connectors-'));
  const saved = { PATH: process.env.PATH, FAKE_CLAUDE_MODE: process.env.FAKE_CLAUDE_MODE, PLAINHAND_CONNECTORS: process.env.PLAINHAND_CONNECTORS };
  const extra = Object.fromEntries(Object.keys(extraEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, { PATH: `${dir}${path.delimiter}${saved.PATH}`, FAKE_CLAUDE_MODE: mode, PLAINHAND_CONNECTORS: connectors }, extraEnv);
  try { return await run({ dir, connectors }); }
  finally {
    for (const [key, value] of Object.entries({ ...saved, ...extra })) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(dir, { recursive: true, force: true }); await rm(connectors, { recursive: true, force: true });
  }
}

// ── F2, F4: the Claude program's own wording becomes a plain message and a next step ──

const EXPECTED = {
  'limit-json': /You['’]ve reached Claude['’]s usage limit\. It resets at 7:50pm\. Plainhand will keep your work; try again then\./,
  'limit-text': /usage limit\. It resets at 6pm\. Plainhand will keep your work; try again then/,
  network: /could not reach Claude\. Check your internet connection, then press Try again/,
  'free-plan': /Claude plan can['’]t run Plainhand.*Claude Pro or Max.*claude\.ai\/settings/,
  overloaded: /Claude is busy right now.*Try again in a few minutes/,
  timeout: /Claude took too long to answer.*Try again in a few minutes/,
  'signed-out': /not signed in to Claude.*Sign in.*try again/,
  unknown: /Something went wrong while talking to Claude\. Press Try again\..*Get help/,
};

for (const [mode, expected] of Object.entries(EXPECTED)) {
  test(`Claude failure "${mode}" reaches the person as a plain sentence with a next step`, async () => {
    await withFakeClaude(mode, async () => {
      const error = await executeAgent('claude', 'Return {"ok":true}.', {}).then(() => null, e => e);
      assert.ok(error, 'the call must fail');
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, JARGON);
      // The same wording works when the answer is streamed (Profile chat).
      const streamed = await executeAgent('claude', 'Return {"ok":true}.', {}, { onText: () => {} }).then(() => null, e => e);
      assert.match(streamed.message, expected);
      assert.doesNotMatch(streamed.message, JARGON);
    });
  });
}

test('a usage limit is not called a billing problem, and an overloaded service is not called a limit', () => {
  const [, limit] = FAKE_CLAUDE_OUTPUT['limit-json'];
  const text = exitReason(limit, 1, 'Claude');
  assert.doesNotMatch(text, /billing|provider|account before/i);
  const busy = exitReason(FAKE_CLAUDE_OUTPUT.overloaded[1], 1, 'Claude');
  assert.doesNotMatch(busy, /limit|billing|plan/i);
});

test('the reset time is read from the program’s text, in any of its wordings', () => {
  assert.equal(limitResetTime("You've hit your 5-hour limit · resets 7:50pm (America/New_York)"), 'at 7:50pm');
  assert.equal(limitResetTime('You\'ve hit your limit · resets 6pm (America/Chicago)'), 'at 6pm');
  assert.equal(limitResetTime('Usage limit reached. Resets Dec 9, 3am'), 'Dec 9, 3am');
  assert.equal(limitResetTime('Usage limit reached.'), null);
  assert.match(exitReason('Claude AI usage limit reached', 1, 'Claude'), /usage limit\. Plainhand will keep your work; try again in a little while\./);
});

test('every class of failure names a next step and no message mentions an exit code, the CLI or a terminal', () => {
  for (const [mode, [, text]] of Object.entries(FAKE_CLAUDE_OUTPUT)) {
    if (mode === 'ok') continue;
    for (const name of ['Claude', 'ChatGPT', undefined]) {
      const message = exitReason(text, 1, name);
      assert.doesNotMatch(message, JARGON, `${mode}/${name}: ${message}`);
      assert.match(message, /try again|Try again|Sign in|claude\.ai|Get help|Check/, `${mode}/${name} needs a next step: ${message}`);
    }
  }
});

test('a Claude program that is missing, or hangs, fails fast with plain words', async () => {
  const empty = await mkdtemp(path.join(tmpdir(), 'plainhand-nopath-'));
  const saved = { PATH: process.env.PATH, PLAINHAND_CONNECTORS: process.env.PLAINHAND_CONNECTORS };
  process.env.PATH = empty; process.env.PLAINHAND_CONNECTORS = empty;
  try {
    const error = await executeAgent('claude', 'x', {}).then(() => null, e => e);
    assert.match(error.message, /Claude is not set up on this computer yet\. Open Connections/);
    assert.equal(error.code, 'ENOENT', 'other code still tells a missing program from a failed one');
  } finally { Object.assign(process.env, saved); await rm(empty, { recursive: true, force: true }); }
  await withFakeClaude('ok', async ({ dir }) => {
    await writeFile(path.join(dir, 'claude'), '#!/bin/sh\nsleep 30\n');
    const error = await executeAgent('claude', 'x', {}, { timeout: 300 }).then(() => null, e => e);
    assert.match(error.message, /Claude took too long to answer/);
  });
});

// ── F3, F16, F15: a failed or interrupted task says so, in plain words ──

async function openApp(root, options = {}) {
  return createPlainhand({ root, providers: fixtureProviders, startFeatures: false, ...options });
}

async function seedClaude(app) {
  const state = await app.workspace.load();
  await app.workspace.saveProfile({ ...state.profile, ...candidate, resume: 'Fictional resume text for tests only.' }, state.revision);
  await app.workspace.mutate(latest => { latest.provider = 'claude'; });
}

test('a failed interview task stores the plain reason, ready to show next to the message with Try again', async () => {
  await withFakeClaude('limit-json', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plainhand-fail-'));
    const app = await openApp(root);
    try {
      await seedClaude(app);
      await app.workspace.mutate(s => { s.conversation.push({ id: 'm1', role: 'user', text: 'I led a fictional migration.', at: new Date().toISOString() }); });
      const { result } = await app.registry.run('tasks.interview', {}, { actor: 'ui' });
      const task = await waitFor('the task to fail', async () => (await app.workspace.load()).tasks.find(t => t.id === result.taskId && t.status === 'failed'));
      assert.match(task.message, /It resets at 7:50pm/);
      assert.doesNotMatch(task.message, JARGON);
    } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
  });
});

test('closing an idle app releases its shutdown timer immediately', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-idle-close-'));
  try {
    const app = await openApp(root);
    const scheduled = t.mock.method(globalThis, 'setTimeout');
    const cleared = t.mock.method(globalThis, 'clearTimeout');
    await Promise.all([app.close(), app.close()]);
    const deadlines = scheduled.mock.calls.filter(call => call.arguments[1] === 8000);
    assert.equal(deadlines.length, 1);
    assert.ok(cleared.mock.calls.some(call => call.arguments[0] === deadlines[0].result));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('closing Plainhand mid-task records "Stopped when Plainhand closed", not "Task canceled"', async () => {
  await withFakeClaude('ok', async ({ dir }) => {
    await writeFile(path.join(dir, 'claude'), '#!/bin/sh\ncat >/dev/null\nsleep 30\n');
    const root = await mkdtemp(path.join(tmpdir(), 'plainhand-stop-'));
    const app = await openApp(root);
    let taskId;
    try {
      await seedClaude(app);
      await app.workspace.mutate(s => { s.conversation.push({ id: 'm1', role: 'user', text: 'Fictional answer.', at: new Date().toISOString() }); });
      taskId = (await app.registry.run('tasks.interview', {}, { actor: 'ui' })).result.taskId;
      await waitFor('the task to start', async () => (await app.workspace.load()).tasks.find(t => t.id === taskId)?.status === 'running');
    } finally { await app.close(); }
    const task = (await app.workspace.load()).tasks.find(t => t.id === taskId);
    assert.equal(task.status, 'interrupted');
    assert.equal(task.message, 'Stopped when Plainhand closed. Try again.');
    assert.equal(STOPPED_MESSAGE, task.message);
    assert.doesNotMatch(task.message, /canceled|continue from saved work/i);
    await rm(root, { recursive: true, force: true });
  });
});

test('a task left running by a crash is marked stopped on the next start, without promising to continue', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-crash-'));
  const first = await openApp(root);
  await first.workspace.mutate(s => { s.tasks.unshift({ id: 't1', kind: 'standard', jobId: null, input: {}, status: 'running', message: 'Writing', createdAt: new Date().toISOString() }, { id: 't2', kind: 'interview', jobId: null, input: {}, status: 'queued', message: 'Waiting to start', createdAt: new Date().toISOString() }); });
  await first.close();
  const second = await openApp(root);
  try {
    const tasks = (await second.workspace.load()).tasks;
    for (const id of ['t1', 't2']) {
      const task = tasks.find(t => t.id === id);
      assert.equal(task.status, 'interrupted');
      assert.equal(task.message, 'Stopped when Plainhand closed. Try again.');
    }
  } finally { await second.close(); await rm(root, { recursive: true, force: true }); }
});

// ── F5: connectors live in the workspace and survive a re-install ──

test('an AI program downloaded once is found in the workspace folder, and an update keeps it', async () => {
  const connectors = await mkdtemp(path.join(tmpdir(), 'plainhand-conn-'));
  const bin = path.join(connectors, 'claude', 'node_modules', '.bin');
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, 'claude'), '#!/bin/sh\necho 2.1.0\n'); await chmod(path.join(bin, 'claude'), 0o755);
  const saved = process.env.PLAINHAND_CONNECTORS;
  process.env.PLAINHAND_CONNECTORS = connectors;
  try {
    assert.equal(connectorsRoot(), connectors);
    assert.equal(providerCommand(providerById('claude')).command, path.join(bin, 'claude'));
    // "Set up" finds it already there and downloads nothing.
    assert.equal((await installProvider(providerById('claude'))).command, path.join(bin, 'claude'));
  } finally { if (saved === undefined) delete process.env.PLAINHAND_CONNECTORS; else process.env.PLAINHAND_CONNECTORS = saved; await rm(connectors, { recursive: true, force: true }); }
});

test('the installer moves an old in-app connector into the workspace and leaves a newer one alone', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'plainhand-inst-'));
  try {
    const app = path.join(home, 'app'), workspace = path.join(home, 'workspace');
    await mkdir(path.join(app, 'data/plainhand/connectors/claude'), { recursive: true });
    await writeFile(path.join(app, 'data/plainhand/connectors/claude/marker'), 'old');
    const run = () => spawnSync('sh', ['-c', `PLAINHAND_INSTALL_LIB=1 . "$PLAINHAND_INSTALL_SH"; APP="$TEST_APP"; WORKSPACE="$TEST_WORKSPACE"; keep_connectors`], { env: { PATH: process.env.PATH, HOME: home, PLAINHAND_INSTALL_SH: INSTALL_SH, TEST_APP: app, TEST_WORKSPACE: workspace }, encoding: 'utf8' });
    assert.equal(run().status, 0);
    assert.equal(await readFile(path.join(workspace, 'data/plainhand/connectors/claude/marker'), 'utf8'), 'old');
    // A second update, with a connector already in the workspace, must not overwrite it.
    await mkdir(path.join(app, 'data/plainhand/connectors/claude'), { recursive: true });
    await writeFile(path.join(app, 'data/plainhand/connectors/claude/marker'), 'newer-in-app');
    assert.equal(run().status, 0);
    assert.equal(await readFile(path.join(workspace, 'data/plainhand/connectors/claude/marker'), 'utf8'), 'old');
  } finally { await rm(home, { recursive: true, force: true }); }
});

// ── F17: offline setup fails fast and plainly ──

test('"Set up Claude" while offline fails within seconds with a message that says what to do', async () => {
  const empty = await mkdtemp(path.join(tmpdir(), 'plainhand-offline-'));
  const saved = { PATH: process.env.PATH, PLAINHAND_CONNECTORS: process.env.PLAINHAND_CONNECTORS, npm_config_registry: process.env.npm_config_registry };
  // No claude on PATH, an empty connector folder, and a registry nobody answers.
  Object.assign(process.env, { PATH: `${path.dirname(process.execPath)}`, PLAINHAND_CONNECTORS: empty, npm_config_registry: 'http://127.0.0.1:9/' });
  const started = Date.now();
  try {
    const error = await installProvider(providerById('claude')).then(() => null, e => e);
    assert.ok(error, 'must fail');
    assert.ok(Date.now() - started < 15000, `failed in ${Date.now() - started} ms`);
    assert.match(error.message, /could not reach the internet.*press Set up Claude again/i);
    assert.doesNotMatch(error.message, JARGON);
  } finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } await rm(empty, { recursive: true, force: true }); }
});

// ── F11, F12, F18, F19: the running server ──

async function startServer(options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-srv-'));
  const app = await openApp(root, options);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const call = async (route, data) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: data === undefined ? 'GET' : 'POST', headers: { 'x-plainhand-token': app.token, ...(data === undefined ? {} : { 'content-type': 'application/json' }) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: response.status, body: await response.json() };
  };
  return { app, root, port, call, stop: async () => { await app.close(); await rm(root, { recursive: true, force: true }); } };
}

// A real HTTP request with a chosen Host header (fetch will not let a test lie about it).
const requestWithHost = (port, host, requestPath = '/') => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: requestPath, headers: { host } }, res => { let body = ''; res.on('data', c => { body += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body })); });
  req.on('error', reject); req.end();
});

test('typing localhost sends the person to the 127.0.0.1 address instead of showing code', async () => {
  const s = await startServer();
  try {
    const reply = await requestWithHost(s.port, `localhost:${s.port}`, '/');
    assert.equal(reply.status, 307);
    assert.equal(reply.headers.location, `http://127.0.0.1:${s.port}/`);
    // Not for the API: a script that guesses the name gets nothing.
    const api = await requestWithHost(s.port, `localhost:${s.port}`, '/api/state');
    assert.equal(api.status, 403);
    assert.match(api.body, /Open Plainhand at http:\/\/127\.0\.0\.1:/);
    // An address that is not Plainhand's still gets nothing.
    assert.equal((await requestWithHost(s.port, 'evil.example', '/')).status, 403);
    // A wrong page is a page, not JSON.
    const missing = await requestWithHost(s.port, `127.0.0.1:${s.port}`, '/nothing-here');
    assert.equal(missing.status, 404);
    assert.match(missing.headers['content-type'], /text\/html/);
    assert.match(missing.body, /isn’t part of Plainhand.*127\.0\.0\.1/s);
  } finally { await s.stop(); }
});

async function startLogin(s, mode) {
  process.env.FAKE_CLAUDE_LOGIN = mode;
  const started = await s.call('provider/login', { id: 'claude' });
  assert.equal(started.status, 202);
  await waitFor('the sign-in link', async () => (await s.call('state')).body.loginSessions.find(l => l.id === started.body.id && l.url && l.acceptsCode));
  return started.body.id;
}
const loginOf = async (s, id) => (await s.call('state')).body.loginSessions.find(l => l.id === id);

test('a wrong pasted sign-in code shows an error and ends the sign-in instead of waiting ten minutes', async () => {
  await withFakeClaude('ok', async () => {
    const s = await startServer();
    try {
      const id = await startLogin(s, 'wrong-code');
      assert.equal((await s.call('provider/login/code', { id, code: 'not-a-real-code-123' })).status, 200);
      const login = await waitFor('the error', async () => { const l = await loginOf(s, id); return l.status === 'failed' && l; });
      assert.match(login.message, /That code didn['’]t work\. Press Sign in to get a new code/);
    } finally { await s.stop(); }
  });
});

test('a pasted code that Claude never answers is called wrong after a short wait', async () => {
  await withFakeClaude('ok', async () => {
    const s = await startServer();
    try {
      const id = await startLogin(s, 'ignore-code');
      await s.call('provider/login/code', { id, code: 'not-a-real-code-123' });
      assert.equal((await loginOf(s, id)).status, 'running');
      const login = await waitFor('the timeout', async () => { const l = await loginOf(s, id); return l.status === 'failed' && l; }, 5000);
      assert.match(login.message, /That code didn['’]t work/);
    } finally { await s.stop(); }
  }, { PLAINHAND_CODE_WAIT_MS: '400' });
});

test('"Check and use" during a sign-in says to finish signing in first', async () => {
  await withFakeClaude('ok', async () => {
    const s = await startServer();
    try {
      const id = await startLogin(s, 'ignore-code');
      const reply = await s.call('provider/test', { id: 'claude' });
      assert.equal(reply.status, 400);
      assert.match(reply.body.error, /^Finish signing in first\./);
      assert.doesNotMatch(reply.body.error, /Open Connections, press Sign in/);
      await s.call('provider/login/cancel', { id });
      // Once the sign-in is over, checking works again.
      assert.equal((await s.call('provider/test', { id: 'claude' })).status, 200);
    } finally { await s.stop(); }
  });
});

// ── F19: the problem report ──

const FICTION = {
  name: 'Quentin Marlowe-Vance', email: 'quentin.marlowe@zephyrmail.example', phone: '+1 (415) 555-0187', location: 'Tacoma, WA',
  company: 'Brightwater Orrery Works', title: 'Senior Gearwheel Archivist', url: 'https://jobs.brightwater-orrery.example/postings/48213',
  resume: 'Quentin Marlowe-Vance. Led the Brightwater Orrery Works clock-tower restoration, cutting calibration time by 41%.',
  secretToken: 'sk-ant-oat01-ABCDEF1234567890abcdef1234567890',
};

test('a problem report built from a populated fictional workspace contains none of its personal details', async () => {
  const s = await startServer();
  try {
    const state = await s.app.workspace.load();
    await s.app.workspace.saveProfile({ ...state.profile, name: FICTION.name, email: FICTION.email, phone: FICTION.phone, location: FICTION.location, resume: FICTION.resume, story: `I restored the ${FICTION.company} tower.`, roles: FICTION.title }, state.revision);
    await s.app.registry.run('jobs.add', { company: FICTION.company, title: FICTION.title, url: FICTION.url, description: `Maintain gearwheels at ${FICTION.company}. Contact recruiting@brightwater-orrery.example` }, { actor: 'ui' });
    await s.app.workspace.mutate(latest => {
      latest.provider = 'claude';
      latest.conversation.push({ id: 'c1', role: 'user', text: `My work at ${FICTION.company}: ${FICTION.resume}`, at: new Date().toISOString() });
      // Errors can repeat whatever they were reading back.
      latest.tasks.unshift(
        { id: 'a', kind: 'prepare', jobId: null, status: 'failed', message: `Could not write for ${FICTION.name} at ${FICTION.company} (${FICTION.email}, ${FICTION.phone}) token ${FICTION.secretToken} ${FICTION.url} "${FICTION.resume}"`, createdAt: new Date().toISOString() },
        { id: 'b', kind: 'interview', jobId: null, status: 'failed', message: "You've reached Claude's usage limit. It resets at 7:50pm. Plainhand will keep your work; try again then.", createdAt: new Date().toISOString() },
        { id: 'c', kind: 'evaluate', jobId: null, status: 'complete', message: 'Finished', createdAt: new Date().toISOString() },
      );
    });
    serverLog.clear();
    serverLog.add(`POST /api/jobs failed: could not read ${FICTION.url} for ${FICTION.name}`);
    serverLog.add(`Bearer ${FICTION.secretToken} sent from ${FICTION.email} on /home/${FICTION.name.split(' ')[0].toLowerCase()}/Plainhand`);
    const { body } = await s.call('support/report');
    assert.equal(s.app && typeof body.report, 'string');
    const report = body.report;
    const everything = [FICTION.name, 'Quentin', 'Marlowe', FICTION.email, 'zephyrmail', FICTION.phone, '555-0187', FICTION.location, 'Tacoma', FICTION.company, 'Brightwater', 'Orrery', FICTION.title, 'Gearwheel', FICTION.url, 'brightwater-orrery', FICTION.resume, 'clock-tower', 'calibration time', 'recruiting@', FICTION.secretToken, 'ABCDEF1234567890', 'sk-ant'];
    for (const piece of everything) assert.ok(!report.toLowerCase().includes(piece.toLowerCase()), `the report must not contain "${piece}"\n${report}`);
    // What support needs is there.
    assert.match(report, /Plainhand version: \d+\.\d+\.\d+/);
    assert.match(report, new RegExp(`Computer: ${process.platform}`));
    assert.ok(report.includes(`Node.js: ${process.versions.node}`), 'report names the Node.js version');
    assert.match(report, /Connected AI: Claude/);
    assert.match(report, /prepare failed/);
    assert.match(report, /interview failed.*usage limit.*7:50pm/);
    assert.match(report, /evaluate complete/);
    assert.match(report, /Recent Plainhand messages:/);
  } finally { await s.stop(); }
});

test('the report lists at most the last 20 tasks and says so when there are none', () => {
  const tasks = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, kind: 'evaluate', status: 'complete', createdAt: `2026-12-08T10:${String(i).padStart(2, '0')}:00Z` }));
  const report = buildProblemReport({ state: { tasks, profile: {}, jobs: [] }, version: '1.2.3', ai: 'Claude', aiVersion: '2.1.0 (Claude Code)', log: [] });
  assert.equal(report.split('\n').filter(line => /evaluate complete/.test(line)).length, 20);
  assert.match(report, /Last 20 AI tasks/);
  assert.match(report, /version 2\.1\.0/);
  assert.match(buildProblemReport({ state: {}, log: [] }), /none connected[\s\S]*none yet/);
});

test('redaction removes links, emails, numbers, long keys and the person’s own folder name', () => {
  const state = { profile: { name: 'Zora Pellegrino', email: 'zora@pellegrino.example' }, jobs: [{ company: 'Acme Quillworks', title: 'Tester' }] };
  const out = redact('Zora Pellegrino (zora@pellegrino.example) +44 20 7946 0958 https://acme.example/x?y=1 AAAAAAAAAAAAAAAAAAAAAAAAAAAA at /home/zora/Plainhand "free text here" Acme Quillworks', state, { home: '/home/zora' });
  for (const piece of ['Zora', 'Pellegrino', 'zora@', '7946', 'acme.example', 'AAAAAAAA', 'free text', 'Quillworks']) assert.ok(!out.includes(piece), `${piece} survived: ${out}`);
});

// ── F18: the launcher ──

function runLauncher(args, { env = {}, timeout = 60000 } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin/plainhand.mjs'), ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', c => { out += c; }); child.stderr.on('data', c => { out += c; });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('exit', code => { clearTimeout(timer); resolve({ code, out }); });
  });
}
const freePort = () => new Promise(resolve => { const probe = net.createServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });

test('the launcher opens the copy that is already running, picks another port when another program has it, and stops cleanly', { timeout: 180000 }, async () => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'plainhand-launch-'));
  const connectors = await mkdtemp(path.join(tmpdir(), 'plainhand-launch-conn-'));
  const env = { PLAINHAND_CONNECTORS: connectors };
  try {
    const port = await freePort();
    // First start: in the background, so this test (like a closed Terminal) cannot stop it.
    const first = await runLauncher(['--background', '--no-open', '--port', String(port), '--data-root', dataRoot], { env });
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, new RegExp(`Plainhand is running in the background: http://127\\.0\\.0\\.1:${port}`));
    assert.match(first.out, /You can close this window\. To stop Plainhand later, type: plainhand stop/);
    // Second start on the same port: no error, it points at the copy that is running.
    const second = await runLauncher(['--no-open', '--port', String(port), '--data-root', dataRoot], { env });
    assert.equal(second.code, 0, second.out);
    assert.match(second.out, new RegExp(`Plainhand is already running\\. Opening it: http://127\\.0\\.0\\.1:${port}`));
    assert.doesNotMatch(second.out, /EADDRINUSE|already in use/);
    assert.equal((await requestWithHost(port, `localhost:${port}`)).status, 307);
    // Stop it.
    const stopped = await runLauncher(['stop', '--data-root', dataRoot], { env });
    assert.match(stopped.out, /Plainhand stopped\. Your work is saved\./);
    await waitFor('the server to exit', async () => !(await requestWithHost(port, `127.0.0.1:${port}`).then(() => true, () => false)), 10000);
    assert.match((await runLauncher(['stop', '--data-root', dataRoot], { env })).out, /not running in the background/);

    // Another program holds the port: Plainhand takes the next free one.
    const blocker = net.createServer(); const busy = await freePort();
    await new Promise(resolve => blocker.listen(busy, '127.0.0.1', resolve));
    try {
      const moved = await runLauncher(['--background', '--no-open', '--port', String(busy), '--data-root', dataRoot], { env });
      assert.equal(moved.code, 0, moved.out);
      const match = /Plainhand will use (\d+) instead/.exec(moved.out);
      assert.ok(match, moved.out);
      assert.notEqual(Number(match[1]), busy);
      assert.match(moved.out, new RegExp(`running in the background: http://127\\.0\\.0\\.1:${match[1]}`));
      assert.doesNotMatch(moved.out, /EADDRINUSE/);
    } finally { blocker.close(); await runLauncher(['stop', '--data-root', dataRoot], { env }); }
  } finally { await runLauncher(['stop', '--data-root', dataRoot], { env }).catch(() => {}); await rm(dataRoot, { recursive: true, force: true }); await rm(connectors, { recursive: true, force: true }); }
});

test('the server itself explains a busy address without code words', async () => {
  const blocker = net.createServer(); const port = await freePort();
  await new Promise(resolve => blocker.listen(port, '127.0.0.1', resolve));
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'plainhand-busy-'));
  try {
    const out = await new Promise(resolve => {
      const child = spawn(process.execPath, [path.join(ROOT, 'plainhand-server.mjs'), '--port', String(port), '--data-root', dataRoot], { env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
      let text = ''; child.stdout.on('data', c => { text += c; }); child.stderr.on('data', c => { text += c; });
      child.on('exit', () => resolve(text)); setTimeout(() => child.kill('SIGKILL'), 30000);
    });
    assert.match(out, /Plainhand may already be running: open http:\/\/127\.0\.0\.1:\d+ in your browser/);
    assert.doesNotMatch(out, /EADDRINUSE/);
  } finally { blocker.close(); await rm(dataRoot, { recursive: true, force: true }); }
});

// ── F1, F20: the installer ──

test('the installer adds the folder to the right startup file once, and a new shell finds plainhand', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'plainhand-path-'));
  try {
    await mkdir(path.join(home, '.local/bin'), { recursive: true });
    await writeFile(path.join(home, '.local/bin/plainhand'), '#!/bin/sh\necho hi\n'); await chmod(path.join(home, '.local/bin/plainhand'), 0o755);
    const shells = [['/bin/zsh', '.zshrc'], ['/usr/bin/zsh', '.zshrc'], ['/bin/bash', '.bashrc'], ['/usr/bin/bash', '.bashrc']].filter(([shell]) => spawnSync('test', ['-x', shell]).status === 0);
    assert.ok(shells.length, 'a shell to test with');
    const seen = new Set();
    for (const [shell, profile] of shells) {
      const kind = path.basename(shell); if (seen.has(kind)) continue; seen.add(kind);
      const run = script => spawnSync('sh', ['-c', `PLAINHAND_INSTALL_LIB=1 . "$PLAINHAND_INSTALL_SH"; ${script}`], { env: { PLAINHAND_INSTALL_SH: INSTALL_SH, PATH: '/usr/bin:/bin', HOME: home, SHELL: shell }, encoding: 'utf8' });
      const first = run('add_to_path && echo added');
      assert.match(first.stdout, /added/, first.stderr);
      const again = run('add_to_path && echo again');
      assert.match(again.stdout, /again/);
      const text = await readFile(path.join(home, profile), 'utf8');
      assert.equal(text.split('Added by the Plainhand installer').length - 1, 1, `${profile} got the line exactly once`);
      assert.match(text, /export PATH="\$HOME\/\.local\/bin:\$PATH"/);
      assert.match(run('plainhand_on_path_in_new_shell && echo found').stdout, /found/, `a new ${kind} window finds plainhand`);
      await rm(path.join(home, profile), { force: true });
    }
    // The file is left alone when the person opts out, and an existing file keeps its other lines.
    await writeFile(path.join(home, '.zshrc'), 'alias ll="ls -l"\n');
    const optOut = spawnSync('sh', ['-c', `PLAINHAND_INSTALL_LIB=1 . "$PLAINHAND_INSTALL_SH"; EDIT_PROFILE=0; add_to_path || echo skipped`], { env: { PLAINHAND_INSTALL_SH: INSTALL_SH, PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/zsh' }, encoding: 'utf8' });
    assert.match(optOut.stdout, /skipped/);
    assert.equal(await readFile(path.join(home, '.zshrc'), 'utf8'), 'alias ll="ls -l"\n');
    spawnSync('sh', ['-c', `PLAINHAND_INSTALL_LIB=1 . "$PLAINHAND_INSTALL_SH"; add_to_path`], { env: { PLAINHAND_INSTALL_SH: INSTALL_SH, PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/zsh' } });
    assert.equal((await readFile(path.join(home, '.zshrc'), 'utf8')).startsWith('alias ll="ls -l"\n'), true);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('the installer makes an app-menu entry and ends with one plain "Next time" sentence', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'plainhand-short-'));
  try {
    const result = spawnSync('sh', ['-c', `PLAINHAND_INSTALL_LIB=1 . "$PLAINHAND_INSTALL_SH"; APP=/x; make_shortcut; next_time_sentence plainhand linux; next_time_sentence "$BIN_DIR/plainhand" ""; next_time_sentence plainhand mac`], { env: { PLAINHAND_INSTALL_SH: INSTALL_SH, PATH: '/usr/bin:/bin', HOME: home, XDG_DATA_HOME: path.join(home, 'share') }, encoding: 'utf8' });
    const lines = result.stdout.trim().split('\n');
    if (process.platform === 'linux') {
      const desktop = await readFile(path.join(home, 'share/applications/plainhand.desktop'), 'utf8');
      assert.match(desktop, /^Name=Plainhand$/m);
      assert.match(desktop, /^Exec="[^"]*\.local\/bin\/plainhand"$/m);
      assert.match(desktop, /^Terminal=false$/m);
    }
    const sentences = lines.filter(line => line.startsWith('Next time, open Plainhand '));
    assert.equal(sentences.length, 3, result.stdout);
    assert.match(sentences[0], /app menu.*typing plainhand\.$/);
    assert.match(sentences[2], /Command\+Space.*typing Plainhand.*Terminal and typing plainhand\.$/);
    for (const sentence of sentences) assert.doesNotMatch(sentence, /PATH|CLI|port/);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('the install script is quiet by default, keeps detail behind --verbose, and never says PATH', async () => {
  const sh = await readFile(path.join(ROOT, 'install.sh'), 'utf8');
  const ps = await readFile(path.join(ROOT, 'install.ps1'), 'utf8');
  for (const [name, text] of [['install.sh', sh], ['install.ps1', ps]]) {
    assert.match(text, /--verbose/, name);
    assert.match(text, /--no-update-notifier/, `${name} silences npm's "new version" notice`);
    assert.match(text, /--loglevel=error/, name);
    assert.match(text, /--no-progress/, name);
    assert.match(text, /Next time, open Plainhand by/, name);
    const spoken = text.split('\n').filter(line => /\b(?:echo|Write-Host)\b/.test(line)).join('\n');
    assert.doesNotMatch(spoken, /\bPATH\b/, `${name} must not show the word PATH to the person`);
    assert.doesNotMatch(spoken, /Playwright|BEWARE|npm notice/i, name);
  }
  assert.match(sh, /plainhand_on_path_in_new_shell/);
  assert.match(sh, /Applications\/Plainhand\.app/);
  assert.match(sh, /plainhand\.desktop/);
  assert.match(ps, /Plainhand\.lnk/);
  assert.match(ps, /connectors/);
  // Start the installed command in the background, so closing Terminal does not stop it.
  assert.match(sh, /PLAINHAND_DEFAULT_BACKGROUND=1/);
  assert.match(ps, /PLAINHAND_DEFAULT_BACKGROUND/);
});

test('the installer’s quiet step keeps output in a log and shows it only when the step fails', async () => {
  const run = script => spawnSync('sh', ['-c', `PLAINHAND_INSTALL_LIB=1 . "$PLAINHAND_INSTALL_SH"; TMP=$(mktemp -d); LOG="$TMP/install.log"; VERBOSE=0; ${script}`], { env: { PLAINHAND_INSTALL_SH: INSTALL_SH, PATH: '/usr/bin:/bin', HOME: '/tmp' }, encoding: 'utf8' });
  const ok = run('step "A step" sh -c "echo noisy npm notice; echo more"; echo finished');
  assert.equal(ok.stdout.trim(), 'finished');
  assert.equal(ok.stderr, '');
  const bad = run('step "A step" sh -c "echo the real reason; exit 3"');
  assert.match(bad.stderr, /A step did not finish\. The last lines it printed:\nthe real reason/);
});
