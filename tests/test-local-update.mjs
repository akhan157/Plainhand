// One-click in-app Update & Restart for local Plainhand:
// security & auth checks, busy guards, single-flight idempotency, failure recovery,
// SSE progress updates, and a real end-to-end child-process Update & Restart test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { cp, mkdtemp, mkdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlainhand, LOCAL_API_FILE } from '../plainhand-server.mjs';
import { createLocalUpdater, friendlyUpdateError, parseUpdateStep, runApplyProcess, spawnRestartHelper } from '../plainhand/local-update.mjs';
import { cleanupHelper, openPrivateLog, restartServer, waitForReady } from '../lib/plainhand-restart.mjs';
import { acquireUpdateLock, handoffUpdateLock, holdsUpdateLock, LOCK_TOKEN_ENV, readUpdateLock, releaseUpdateLock, updateLockPath } from '../lib/update-lock.mjs';
import { npmInvocation, resolveNpmCommand } from '../lib/npm-command.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(label, probe, timeout = 15000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await sleep(40);
  }
}

const freePort = () => new Promise(resolve => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

async function startTestServer(options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-local-upd-'));
  const app = await createPlainhand({
    root,
    providers: fixtureProviders,
    startFeatures: false,
    workflowOptions: { agent: fixtureAgent },
    ...options,
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const call = async (route, data, extraHeaders = {}) => {
    const response = await fetch(`${base}/api/${route}`, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        'x-plainhand-token': app.token,
        ...(data === undefined ? {} : { 'content-type': 'application/json' }),
        ...extraHeaders,
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    return { status: response.status, body: await response.json() };
  };
  return {
    app,
    root,
    port,
    base,
    call,
    stop: async () => {
      await app.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('parseUpdateStep and friendlyUpdateError produce plain-language messages without jargon', () => {
  assert.equal(parseUpdateStep('step: fetch releases'), 'Downloading the new release…');
  assert.equal(parseUpdateStep('Downloading Plainhand v1.3.1…'), 'Downloading the new release…');
  assert.equal(parseUpdateStep('→ npm ci --no-audit --no-fund'), 'Updating required components…');
  assert.equal(parseUpdateStep('step: migrate workspace state'), 'Updating your saved data…');
  assert.equal(parseUpdateStep(''), null);

  const dirty = friendlyUpdateError('This checkout has changes to versioned files:\n M plainhand-server.mjs', 'checkout');
  assert.match(dirty, /uncommitted changes/i);
  const offline = friendlyUpdateError('Could not reach https://github.com/akhan157/Plainhand.git', 'checkout');
  assert.match(offline, /could not reach the internet/i);
  assert.match(offline, /saved work was not changed/i);
  const npmFail = friendlyUpdateError('npm ci failed. The app was not switched', 'checkout');
  assert.match(npmFail, /Nothing was switched/i);
  const installerFail = friendlyUpdateError('The installer did not finish. Your workspace was not touched.', 'installer');
  assert.match(installerFail, /could not finish downloading or installing/i);
});

test('local update routes require session token, JSON content-type, and are hidden in desktop runtime', async () => {
  const s = await startTestServer({
    localUpdateOptions: {
      checkFn: async () => ({ kind: 'installer', version: '1.3.0', latest: 'v1.3.1', updateAvailable: true }),
    },
  });
  try {
    // Missing session token -> 403
    assert.equal((await fetch(`${s.base}/api/update/status`)).status, 403);
    assert.equal((await fetch(`${s.base}/api/update/apply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);

    // Wrong Content-Type -> 415
    assert.equal((await fetch(`${s.base}/api/update/apply`, { method: 'POST', headers: { 'x-plainhand-token': s.app.token, 'content-type': 'text/plain' }, body: '{}' })).status, 415);

    // Cross-origin -> 403
    assert.equal((await fetch(`${s.base}/api/update/apply`, { method: 'POST', headers: { 'x-plainhand-token': s.app.token, 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' })).status, 403);

    // Authenticated status works
    const status = await s.call('update/status');
    assert.equal(status.status, 200);
    assert.equal(status.body.state, 'idle');

    // Desktop runtime hides local update routes
    const saved = process.env.PLAINHAND_RUNTIME;
    process.env.PLAINHAND_RUNTIME = 'desktop';
    try {
      assert.equal((await s.call('update/check')).status, 404);
      assert.equal((await s.call('update/status')).status, 404);
      assert.equal((await s.call('update/apply', {})).status, 404);
    } finally {
      if (saved === undefined) delete process.env.PLAINHAND_RUNTIME;
      else process.env.PLAINHAND_RUNTIME = saved;
    }
  } finally {
    await s.stop();
  }
});

test('GET /api/update/check caches results and honors force refresh', async () => {
  let checks = 0;
  const s = await startTestServer({
    localUpdateOptions: {
      checkFn: async () => {
        checks += 1;
        return { kind: 'installer', version: '1.3.0', latest: checks === 1 ? 'v1.3.0' : 'v1.3.1', updateAvailable: checks > 1 };
      },
    },
  });
  try {
    const first = await s.call('update/check');
    assert.equal(first.status, 200);
    assert.equal(first.body.updateAvailable, false);
    const second = await s.call('update/check');
    assert.equal(second.body.updateAvailable, false);
    assert.equal(checks, 1, 'second check uses 60s cache');

    const forcedHeader = await s.call('update/check', undefined, { 'x-plainhand-check-force': '1' });
    assert.equal(forcedHeader.body.updateAvailable, true);
    assert.equal(forcedHeader.body.latest, 'v1.3.1');
    assert.equal(checks, 2);

    const forcedQuery = await s.call('update/check?force=1');
    assert.equal(forcedQuery.status, 200);
    assert.equal(checks, 3);
  } finally {
    await s.stop();
  }
});

test('POST /api/update/apply refuses with 409 when tasks, assistant chat, or browser windows are active', async () => {
  let applyCalls = 0;
  let browserOpen = false;
  const fakeBrowser = {
    sessions: new Map(),
    closeAll: async () => {},
  };
  const s = await startTestServer({
    browser: fakeBrowser,
    localUpdateOptions: {
      applyFn: async () => { applyCalls += 1; return { status: 'current', version: '1.3.0' }; },
      restartDelayMs: 0,
    },
  });
  try {
    // Active task blocks update
    await s.app.workspace.mutate(state => {
      state.tasks.unshift({ id: 't-run', kind: 'evaluate', jobId: null, input: {}, status: 'running', message: 'Working', createdAt: new Date().toISOString() });
    });
    const busyTask = await s.call('update/apply', {});
    assert.equal(busyTask.status, 409);
    assert.equal(busyTask.body.code, 'UPDATE_BUSY');
    assert.match(busyTask.body.error, /task is still running/i);
    assert.equal(applyCalls, 0);

    // Clear task; open browser window blocks update
    await s.app.workspace.mutate(state => { state.tasks[0].status = 'complete'; });
    browserOpen = true;
    fakeBrowser.sessions.set('job-1', { page: { isClosed: () => !browserOpen } });
    const busyBrowser = await s.call('update/apply', {});
    assert.equal(busyBrowser.status, 409);
    assert.match(busyBrowser.body.error, /browser window is still open/i);
    assert.equal(applyCalls, 0);

    // Close browser window; active assistant turn blocks update
    browserOpen = false;
    s.app.agent.turn = { id: 'turn-1', controller: new AbortController() };
    const busyAgent = await s.call('update/apply', {});
    assert.equal(busyAgent.status, 409);
    assert.match(busyAgent.body.error, /answering in chat/i);
    s.app.agent.turn = null;

    // Now idle -> update starts and finishes cleanly as current (no restart)
    const ok = await s.call('update/apply', {});
    assert.equal(ok.status, 202);
    await s.app.localUpdater.whenIdle();
    assert.equal(applyCalls, 1);
    const finalStatus = await s.call('update/status');
    assert.equal(finalStatus.body.state, 'current');
  } finally {
    await s.stop();
  }
});

test('POST /api/update/apply is single-flight, streams progress over SSE, and recovers cleanly from failure', async () => {
  let applyCalls = 0;
  let releaseFirst;
  let shouldFail = true;
  let restartCalls = 0;
  let onRestartCalls = 0;

  const s = await startTestServer({
    localUpdateOptions: {
      checkFn: async () => ({ kind: 'installer', version: '1.3.0', latest: 'v1.3.1', updateAvailable: true }),
      applyFn: async ({ onStep }) => {
        applyCalls += 1;
        onStep('Downloading the new release…');
        if (applyCalls === 1) await new Promise(resolve => { releaseFirst = resolve; });
        if (shouldFail) throw new Error('Could not reach https://github.com/akhan157/Plainhand.git');
        onStep('Updating your saved data…');
        return { status: 'updated', install: 'installer', previousVersion: '1.3.0', version: '1.3.1' };
      },
      restartFn: async ({ port }) => {
        restartCalls += 1;
        assert.equal(port, s.port);
      },
      onRestart: async () => { onRestartCalls += 1; },
      restartDelayMs: 10,
    },
  });

  // Subscribe to SSE to verify live update.status events.
  const events = [];
  const sseAbort = new AbortController();
  const ssePromise = fetch(`${s.base}/api/events?token=${encodeURIComponent(s.app.token)}`, { signal: sseAbort.signal }).then(async response => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      for (const frame of buf.split('\n\n')) {
        if (!frame.includes('event: update.status')) continue;
        const dataLine = frame.split('\n').find(line => line.startsWith('data: '));
        if (dataLine) events.push(JSON.parse(dataLine.slice(6)));
      }
      buf = buf.slice(buf.lastIndexOf('\n\n') + 2);
    }
  }).catch(() => {});

  try {
    await s.call('update/check');
    const first = await s.call('update/apply', {});
    assert.equal(first.status, 202);
    assert.equal(first.body.state, 'updating');

    // Concurrent second request returns 202 without starting a second run.
    const second = await s.call('update/apply', {});
    assert.equal(second.status, 202);
    assert.equal(second.body.state, 'updating');
    assert.equal(applyCalls, 1);

    // Let first run fail -> server stays up and reports friendly error.
    releaseFirst();
    await s.app.localUpdater.whenIdle();
    const failed = await s.call('update/status');
    assert.equal(failed.body.state, 'failed');
    assert.match(failed.body.error, /could not reach the internet/i);
    assert.equal(failed.body.fallbackCommand, 'plainhand update');
    assert.equal(restartCalls, 0);
    assert.equal(onRestartCalls, 0);

    // Server is still healthy and responsive; retry succeeds and triggers restart handoff.
    shouldFail = false;
    const retry = await s.call('update/apply', {});
    assert.equal(retry.status, 202);
    await s.app.localUpdater.whenIdle();
    const restarted = await s.call('update/status');
    assert.equal(restarted.body.state, 'restarting');
    assert.equal(restarted.body.version, '1.3.1');
    assert.equal(restartCalls, 1);
    assert.equal(onRestartCalls, 1);

    await waitFor('SSE update.status events', () => events.some(e => e.state === 'restarting'));
    assert.ok(events.some(e => e.state === 'updating'));
    assert.ok(events.some(e => e.state === 'failed'));
    assert.ok(events.some(e => e.state === 'restarting' && e.version === '1.3.1'));
  } finally {
    sseAbort.abort();
    await ssePromise;
    await s.stop();
  }
});

test('real child-process Update & Restart updates a local git checkout, restarts on the same port, and keeps saved workspace data', { timeout: 90000 }, async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), 'plainhand-e2e-restart-'));
  const repo = path.join(work, 'app');
  const remote = path.join(work, 'origin.git');
  const connectors = path.join(work, 'connectors');
  let childPid = null;
  let restartedPid = null;

  try {
    await mkdir(repo, { recursive: true });
    await mkdir(connectors, { recursive: true });

    // Copy the minimal runtime needed for plainhand-server.mjs + plainhand-update.mjs.
    for (const item of ['plainhand-server.mjs', 'package.json', 'package-lock.json', 'VERSION', 'bin', 'plainhand', 'providers', 'adapters', 'lib', 'dashboard/node', 'dashboard-web']) {
      await mkdir(path.dirname(path.join(repo, item)), { recursive: true });
      await cp(path.join(ROOT, item), path.join(repo, item), { recursive: true });
    }
    await writeFile(path.join(repo, '.gitignore'), 'node_modules/\ndata/\nconfig/\ncv.md\noutput/\n');
    await writeFile(path.join(repo, 'VERSION'), '1.3.0\n');

    const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(work, ['init', '--bare', '--quiet', remote]);
    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.invalid']);
    git(repo, ['config', 'user.name', 'Plainhand Test']);
    git(repo, ['remote', 'add', 'origin', remote]);
    git(repo, ['add', '.']);
    git(repo, ['commit', '--quiet', '-m', 'v1.3.0']);
    git(repo, ['tag', 'v1.3.0']);
    git(repo, ['push', '--quiet', 'origin', 'main', '--tags']);

    // Commit v1.3.1 and push its tag, then check out v1.3.0 as the running install.
    await writeFile(path.join(repo, 'VERSION'), '1.3.1\n');
    git(repo, ['add', 'VERSION']);
    git(repo, ['commit', '--quiet', '-m', 'v1.3.1']);
    git(repo, ['tag', 'v1.3.1']);
    git(repo, ['push', '--quiet', 'origin', 'main', '--tags']);
    git(repo, ['checkout', '--quiet', '--detach', 'v1.3.0']);

    // Symlink node_modules (untracked, ignored) so the test repo starts immediately with no network.
    await symlink(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');

    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const apiFile = path.join(repo, LOCAL_API_FILE);

    // Start the real v1.3.0 server process.
    const child = spawn(process.execPath, [path.join(repo, 'plainhand-server.mjs'), '--port', String(port), '--data-root', repo], {
      cwd: repo,
      env: { ...process.env, PLAINHAND_CONNECTORS: connectors },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    childPid = child.pid;
    let bootLogs = '';
    child.stdout.on('data', c => { bootLogs += c; });
    child.stderr.on('data', c => { bootLogs += c; });

    await waitFor('v1.3.0 server to listen', async () => {
      try {
        const res = await fetch(`${base}/`);
        return res.ok && /plainhand-session/.test(await res.text());
      } catch { return false; }
    }, 20000);

    const readToken = async () => {
      const html = await (await fetch(`${base}/`)).text();
      return /<meta name="plainhand-session" content="([^"]+)"/.exec(html)?.[1] || null;
    };
    const firstToken = await readToken();
    assert.ok(firstToken, `expected session token; logs:\n${bootLogs}`);

    // Save candidate profile data before updating to prove it survives untouched.
    const stateBefore = await (await fetch(`${base}/api/state`, { headers: { 'x-plainhand-token': firstToken } })).json();
    const saveRes = await fetch(`${base}/api/profile`, {
      method: 'POST',
      headers: { 'x-plainhand-token': firstToken, 'content-type': 'application/json' },
      body: JSON.stringify({ profile: { ...stateBefore.profile, ...candidate, name: 'Maren Solberg' }, revision: stateBefore.revision }),
    });
    assert.equal(saveRes.status, 200);

    // Verify /api/update/check reports v1.3.1 available.
    const checkBefore = await (await fetch(`${base}/api/update/check`, { headers: { 'x-plainhand-token': firstToken } })).json();
    assert.equal(checkBefore.kind, 'checkout');
    assert.equal(checkBefore.version, '1.3.0');
    assert.equal(checkBefore.latest, 'v1.3.1');
    assert.equal(checkBefore.updateAvailable, true);

    // Trigger one-click Update & Restart.
    const applyRes = await fetch(`${base}/api/update/apply`, {
      method: 'POST',
      headers: { 'x-plainhand-token': firstToken, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(applyRes.status, 202);

    // Wait for the old process to exit and the restarted v1.3.1 server to answer with a NEW session token.
    const secondToken = await waitFor('restarted server with new session token', async () => {
      try {
        const next = await readToken();
        return next && next !== firstToken ? next : null;
      } catch { return null; }
    }, 30000);
    assert.notEqual(secondToken, firstToken);

    const localInfo = await waitFor('updated local-api.json with new pid', async () => {
      try {
        const info = JSON.parse(await readFile(apiFile, 'utf8'));
        return info.pid && info.pid !== childPid ? info : null;
      } catch { return null; }
    }, 10000);
    restartedPid = localInfo.pid;
    assert.equal(localInfo.port, port);
    assert.notEqual(restartedPid, childPid);

    // Verify new server is running 1.3.1 and kept the candidate's saved profile.
    const checkAfter = await (await fetch(`${base}/api/update/check`, { headers: { 'x-plainhand-token': secondToken } })).json();
    assert.equal(checkAfter.version, '1.3.1');
    assert.equal(checkAfter.updateAvailable, false);

    const stateAfter = await (await fetch(`${base}/api/state`, { headers: { 'x-plainhand-token': secondToken } })).json();
    assert.equal(stateAfter.profile.name, 'Maren Solberg');

    // The restart helper took the install lock over and released it once v1.3.1 answered.
    await waitFor('update lock released after restart', async () => !existsSync(updateLockPath(repo)), 10000);
    assert.equal(existsSync(path.join(repo, 'data', 'plainhand', 'restart-error.json')), false);
  } finally {
    for (const pid of [restartedPid, childPid]) {
      if (pid) { try { process.kill(pid, 'SIGTERM'); } catch { /* already stopped */ } }
    }
    await sleep(300);
    await rm(work, { recursive: true, force: true });
  }
});

// ── v1.4.1 hardening ────────────────────────────────────────────

const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};

// Runs fn with os.tmpdir() pointing at a private folder, so temp-dir assertions never
// see another test's files.
async function withPrivateTmp(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'plainhand-tmp-scope-'));
  const saved = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
  process.env.TMPDIR = dir; process.env.TMP = dir; process.env.TEMP = dir;
  try { return await fn(dir); }
  finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

const restartDirs = dir => readdirSync(dir).filter(name => name.startsWith('plainhand-restart-'));

test('two simultaneous start() calls never launch two updaters, even while the busy check is pending', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-race-'));
  try {
    const busyGate = deferred();
    const applyGate = deferred();
    let busyChecks = 0;
    let applyCalls = 0;
    const updater = createLocalUpdater({
      appRoot: root,
      dataRoot: root,
      isBusy: async () => { busyChecks += 1; await busyGate.promise; return null; },
      applyFn: async () => { applyCalls += 1; await applyGate.promise; return { status: 'current', version: '1.4.0' }; },
      restartDelayMs: 0,
    });
    const first = updater.start();
    const second = updater.start();
    assert.equal(updater.isUpdating(), true, 'the slot is reserved before the first await');
    busyGate.resolve();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.started, true);
    assert.equal(b.started, false);
    assert.equal(b.status.state, 'updating');
    assert.equal(busyChecks, 1);
    assert.equal(applyCalls, 1);
    applyGate.resolve();
    await updater.whenIdle();
    assert.equal(updater.status().state, 'current');
    assert.equal(updater.isUpdating(), false);

    // A busy refusal and a failed busy check both free the slot again.
    const busy = createLocalUpdater({ appRoot: root, dataRoot: root, isBusy: async () => 'A task is still running.', applyFn: async () => ({ status: 'current' }) });
    await assert.rejects(busy.start(), error => error.statusCode === 409 && error.code === 'UPDATE_BUSY');
    assert.equal(busy.isUpdating(), false);
    const broken = createLocalUpdater({ appRoot: root, dataRoot: root, isBusy: async () => { throw new Error('state unreadable'); }, applyFn: async () => ({ status: 'current' }) });
    await assert.rejects(broken.start(), /state unreadable/);
    assert.equal(broken.isUpdating(), false);
    assert.equal(existsSync(updateLockPath(root)), false, 'no lock is left behind by a refused start');

    // With no way to restart, an installed update ends as a clear manual-restart message,
    // never an endless "restarting" that keeps every change frozen.
    const noRestart = createLocalUpdater({ appRoot: root, dataRoot: root, restartDelayMs: 0, applyFn: async () => ({ status: 'updated', version: '1.4.1', previousVersion: '1.4.0' }) });
    await noRestart.start();
    await noRestart.whenIdle();
    assert.equal(noRestart.status().state, 'failed');
    assert.match(noRestart.status().error, /Stop Plainhand and open it again/);
    assert.equal(noRestart.isUpdating(), false);
    assert.equal(existsSync(updateLockPath(root)), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('simultaneous POST /api/update/apply requests start exactly one updater process', async () => {
  let applyCalls = 0;
  const gate = deferred();
  const s = await startTestServer({
    localUpdateOptions: {
      applyFn: async () => { applyCalls += 1; await gate.promise; return { status: 'current', version: '1.4.0' }; },
      restartDelayMs: 0,
    },
  });
  try {
    const responses = await Promise.all(Array.from({ length: 5 }, () => s.call('update/apply', {})));
    assert.ok(responses.every(r => r.status === 202));
    assert.ok(responses.every(r => r.body.state === 'updating'));
    gate.resolve();
    await s.app.localUpdater.whenIdle();
    assert.equal(applyCalls, 1);
  } finally { await s.stop(); }
});

test('while an update runs, writes get 409 UPDATE_IN_PROGRESS and reads stay responsive', async () => {
  const gate = deferred();
  const s = await startTestServer({
    localUpdateOptions: {
      checkFn: async () => ({ kind: 'installer', version: '1.4.0', latest: 'v1.4.1', updateAvailable: true }),
      applyFn: async () => { await gate.promise; return { status: 'current', version: '1.4.0' }; },
      restartDelayMs: 0,
    },
  });
  try {
    const before = await s.call('state');
    assert.equal((await s.call('update/apply', {})).status, 202);

    const profile = await s.call('profile', { profile: { ...before.body.profile, ...candidate, name: 'Changed During Update' }, revision: before.body.revision });
    assert.equal(profile.status, 409);
    assert.equal(profile.body.code, 'UPDATE_IN_PROGRESS');
    assert.equal(profile.body.error, 'Plainhand is updating right now. Wait a moment for it to finish and restart.');
    for (const route of ['tasks', 'jobs/update', 'conversation', 'mcp/action']) {
      const frozen = await s.call(route, {});
      assert.equal(frozen.status, 409, `${route} is frozen`);
      assert.equal(frozen.body.code, 'UPDATE_IN_PROGRESS');
    }
    const extension = await fetch(`${s.base}/api/extension/pair/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(extension.status, 409, 'extension writes are frozen too');
    // Background work cannot queue either.
    await assert.rejects(s.app.workflow.enqueue('discover', null, {}), error => error.code === 'UPDATE_IN_PROGRESS');

    assert.equal((await s.call('state')).status, 200);
    assert.equal((await s.call('update/status')).body.state, 'updating');
    assert.equal((await s.call('update/check')).status, 200);
    const events = await fetch(`${s.base}/api/events?token=${encodeURIComponent(s.app.token)}`);
    assert.equal(events.status, 200);
    await events.body.cancel();

    gate.resolve();
    await s.app.localUpdater.whenIdle();
    const after = await s.call('profile', { profile: { ...before.body.profile, ...candidate, name: 'Changed After Update' }, revision: before.body.revision });
    assert.equal(after.status, 200, 'writes resume once the update has finished');
  } finally { await s.stop(); }
});

test('the install-level update lock is exclusive, recovers stale locks, and only its holder can release it', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-lock-'));
  try {
    const first = acquireUpdateLock(root, { source: 'app' });
    const record = readUpdateLock(root);
    assert.equal(record.pid, process.pid);
    assert.equal(record.source, 'app');
    assert.ok(Date.parse(record.startedAt));
    assert.throws(() => acquireUpdateLock(root, { source: 'cli' }), error => error.code === 'UPDATE_LOCKED' && error.statusCode === 409);
    assert.equal(releaseUpdateLock(root, 'not-the-token'), false);
    assert.equal(holdsUpdateLock(root, first.token), true);
    assert.equal(handoffUpdateLock(updateLockPath(root), { token: 'not-the-token', pid: 4242 }), false);
    assert.equal(handoffUpdateLock(updateLockPath(root), { token: first.token, pid: 4242 }), true);
    assert.equal(readUpdateLock(root).pid, 4242);
    assert.equal(readUpdateLock(root).token, first.token);
    assert.equal(readUpdateLock(root).phase, 'restart');
    assert.equal(releaseUpdateLock(root, first.token), true);
    assert.equal(existsSync(updateLockPath(root)), false);

    // A lock whose process is gone is stale.
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']).pid;
    await writeFile(updateLockPath(root), JSON.stringify({ pid: dead, startedAt: new Date().toISOString(), source: 'cli', token: 'old' }));
    const afterDead = acquireUpdateLock(root, { source: 'app' });
    assert.notEqual(afterDead.token, 'old');
    afterDead.release();

    // A lock whose owner is still alive is never taken over, however old it is (a long
    // npm ci must not let a second updater in).
    await writeFile(updateLockPath(root), JSON.stringify({ pid: process.pid, startedAt: new Date(Date.now() - 31 * 60_000).toISOString(), source: 'cli', token: 'ancient' }));
    assert.throws(() => acquireUpdateLock(root, { source: 'app' }), error => error.code === 'UPDATE_LOCKED');
    assert.equal(readUpdateLock(root).token, 'ancient', 'the live owner keeps its lock');
    await rm(updateLockPath(root));

    // An unreadable lock is stale only once it has sat unreadable past the grace period
    // (it may be mid-write); a fresh live one is not.
    await writeFile(updateLockPath(root), 'not json');
    assert.throws(() => acquireUpdateLock(root, { attempts: 2 }), /already running/);
    const old = new Date(Date.now() - 60_000);
    await utimes(updateLockPath(root), old, old);
    acquireUpdateLock(root).release();
    await writeFile(updateLockPath(root), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), source: 'cli', token: 'live' }));
    assert.throws(() => acquireUpdateLock(root), /already running/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the in-app updater and the CLI updater share the install lock', { timeout: 30000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-lock-share-'));
  const app = await mkdtemp(path.join(os.tmpdir(), 'plainhand-lock-app-'));
  const cli = (env = {}) => spawnSync(process.execPath, [path.join(ROOT, 'lib', 'plainhand-update.mjs'), 'apply', '--data-root', root, '--offline', '--json'], {
    encoding: 'utf8', env: { ...process.env, PLAINHAND_APP_ROOT: app, [LOCK_TOKEN_ENV]: '', ...env },
  });
  try {
    // A CLI update in progress blocks the in-app one, which stays idle.
    const held = acquireUpdateLock(root, { source: 'cli:apply' });
    let applyCalls = 0;
    const updater = createLocalUpdater({ appRoot: app, dataRoot: root, applyFn: async () => { applyCalls += 1; return { status: 'current' }; } });
    await assert.rejects(updater.start(), error => error.code === 'UPDATE_LOCKED' && error.statusCode === 409);
    assert.equal(applyCalls, 0);
    assert.equal(updater.status().state, 'idle');
    assert.equal(updater.isUpdating(), false);

    // The CLI refuses while someone else holds the lock...
    const refused = cli();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Another Plainhand update is already running/);
    // ...but an updater child handed the holder's token runs (and fails offline here, safely).
    const inherited = cli({ [LOCK_TOKEN_ENV]: held.token });
    assert.equal(inherited.status, 1);
    assert.match(inherited.stderr, /needs the network/);
    assert.equal(holdsUpdateLock(root, held.token), true, 'the child does not release a lock it did not take');
    held.release();

    // A CLI run takes the lock itself and always releases it, even when it fails.
    const own = cli();
    assert.match(own.stderr, /needs the network/);
    assert.equal(existsSync(updateLockPath(root)), false);

    // The in-app updater holds the lock while its updater runs, passes the token to it,
    // and releases it when the run ends without a restart.
    let seenToken = null;
    const app2 = createLocalUpdater({
      appRoot: app, dataRoot: root,
      applyFn: async ({ lockToken }) => { seenToken = lockToken; assert.equal(holdsUpdateLock(root, lockToken), true); return { status: 'current' }; },
    });
    await app2.start();
    await app2.whenIdle();
    assert.ok(seenToken);
    assert.equal(existsSync(updateLockPath(root)), false);

    // runApplyProcess hands the token to the child process through the environment.
    const script = path.join(app, 'echo-token.mjs');
    await writeFile(script, `console.log(JSON.stringify({ token: process.env.${LOCK_TOKEN_ENV} }));\n`);
    const echoed = await runApplyProcess({ appRoot: app, dataRoot: root, lockToken: 'token-123', script, args: [] });
    assert.equal(echoed.token, 'token-123');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(app, { recursive: true, force: true });
  }
});

test('a timed-out updater is stopped with everything it started', { skip: process.platform === 'win32', timeout: 20000 }, async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), 'plainhand-tree-'));
  try {
    const pidFile = path.join(work, 'grandchild.pid');
    const script = path.join(work, 'hang.mjs');
    await writeFile(script, `
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid));
      setInterval(() => {}, 1000);
    `);
    await assert.rejects(runApplyProcess({ appRoot: work, dataRoot: work, script, args: [], timeoutMs: 800 }), /timed out/);
    const grandchild = Number(await readFile(pidFile, 'utf8'));
    const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
    await waitFor('grandchild process to stop', async () => !alive(grandchild), 8000);
  } finally { await rm(work, { recursive: true, force: true }); }
});

test('Windows npm resolution never needs a shell unless it must, and then passes only fixed arguments', () => {
  assert.deepEqual(resolveNpmCommand({ platform: 'linux' }), { command: 'npm', prefixArgs: [], verbatim: false });
  assert.deepEqual(npmInvocation(['ci', '--no-audit'], { platform: 'darwin' }), { command: 'npm', args: ['ci', '--no-audit'], windowsVerbatimArguments: false });

  const execPath = 'C:\\Program Files\\nodejs\\node.exe';
  const fromEnv = 'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\npm\\bin\\npm-cli.js';
  const beside = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js';
  const only = set => file => set.includes(file);

  assert.deepEqual(
    npmInvocation(['ci'], { platform: 'win32', execPath, env: { npm_execpath: fromEnv }, exists: only([fromEnv, beside]) }),
    { command: execPath, args: [fromEnv, 'ci'], windowsVerbatimArguments: false },
  );
  // npm_execpath that is not npm-cli.js (yarn, pnpm) is ignored.
  assert.deepEqual(
    resolveNpmCommand({ platform: 'win32', execPath, env: { npm_execpath: 'C:\\yarn\\yarn.js' }, exists: only([beside]) }),
    { command: execPath, prefixArgs: [beside], verbatim: false },
  );
  const viaShell = npmInvocation(['ci', '--no-audit', '--no-fund', '--offline'], { platform: 'win32', execPath, env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, exists: only([]) });
  assert.deepEqual(viaShell, {
    command: 'C:\\Windows\\system32\\cmd.exe',
    args: ['/d', '/s', '/c', '"npm.cmd ci --no-audit --no-fund --offline"'],
    windowsVerbatimArguments: true,
  });
  for (const bad of ['ci & calc', 'ci|whoami', '"ci"', '%PATH%', '^ci', 'ci\nx']) {
    assert.throws(() => npmInvocation([bad], { platform: 'win32', execPath, env: {}, exists: only([]) }), /unexpected npm argument/);
  }
});

test('the restart helper waits for the old process and the port, and refuses to start onto an occupied port', { timeout: 30000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-restart-checks-'));
  const blocker = net.createServer();
  let stubborn = null;
  try {
    await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve));
    const busyPort = blocker.address().port;
    await assert.rejects(
      restartServer({ pid: 0, port: busyPort, appRoot: ROOT, dataRoot: root, portOptions: { timeoutMs: 300 } }),
      /Port \d+ is still in use/,
    );

    stubborn = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' });
    await new Promise(resolve => stubborn.once('spawn', resolve));
    await sleep(200);
    await assert.rejects(
      restartServer({ pid: stubborn.pid, port: await freePort(), appRoot: ROOT, dataRoot: root, exitOptions: { graceMs: 100, forceMs: 200 } }),
      /did not stop/,
    );
  } finally {
    stubborn?.kill('SIGKILL');
    await new Promise(resolve => blocker.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test('the restart helper reports success only once the replacement server answers', { timeout: 40000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-restart-ready-'));
  const started = [];
  try {
    const crash = path.join(root, 'crash.mjs');
    await writeFile(crash, 'process.exit(3);\n');
    await assert.rejects(
      restartServer({ pid: 0, port: await freePort(), appRoot: root, dataRoot: root, serverEntry: crash, readyTimeoutMs: 5000 }),
      /stopped right after starting/,
    );

    // A server that answers, reporting its version the way /api/extension/health does.
    const good = path.join(root, 'good.mjs');
    await writeFile(good, `
      import http from 'node:http';
      const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
      setTimeout(() => http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, version: process.env.FAKE_VERSION }));
      }).listen(port, '127.0.0.1'), 300);
    `);
    const ok = await restartServer({ pid: 0, port: await freePort(), appRoot: root, dataRoot: root, serverEntry: good, expectedVersion: 'v1.4.1', env: { ...process.env, FAKE_VERSION: '1.4.1' } });
    started.push(ok.pid);
    assert.ok(Number.isInteger(ok.pid));
    assert.equal(ok.version, '1.4.1');
    assert.equal(ok.warning, null);

    // A healthy server on another version is kept running (never killed, leaving nothing
    // running) and reported as a warning.
    const mismatchPort = await freePort();
    const mismatch = await restartServer({ pid: 0, port: mismatchPort, appRoot: root, dataRoot: root, serverEntry: good, expectedVersion: '1.4.1', env: { ...process.env, FAKE_VERSION: '1.4.0' } });
    started.push(mismatch.pid);
    assert.match(mismatch.warning, /running 1\.4\.0, not 1\.4\.1/);
    const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
    assert.equal(alive(mismatch.pid), true, 'the working server on the wrong version is left running');
    assert.equal((await fetch(`http://127.0.0.1:${mismatchPort}/`)).ok, true);

    // A server that answers but never says which version it is: kept, with a warning.
    const unversioned = await waitForReady({ port: 1, expectedVersion: '1.4.1', timeoutMs: 300, pollMs: 20, probe: async () => ({ ok: true, version: null }) });
    assert.match(unversioned.warning, /did not say which version/);

    // A server that never answers times out instead of being reported as restarted.
    await assert.rejects(waitForReady({ port: 1, timeoutMs: 300, pollMs: 50, probe: async () => ({ ok: false }) }), /did not answer/);
    let probes = 0;
    const ready = await waitForReady({ port: 1, timeoutMs: 3000, pollMs: 10, probe: async () => (++probes >= 3 ? { ok: true, version: '1.4.1' } : { ok: false }) });
    assert.equal(ready.version, '1.4.1');
  } finally {
    for (const pid of started) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
    await rm(root, { recursive: true, force: true });
  }
});

test('a failed detached restart writes restart-error.json, releases the lock and removes its private temp folder', { timeout: 40000 }, async () => {
  await withPrivateTmp(async tmp => {
    const root = await mkdtemp(path.join(tmp, 'data-'));
    const app = await mkdtemp(path.join(tmp, 'app-'));
    await writeFile(path.join(app, 'plainhand-server.mjs'), 'console.error("boom"); process.exit(4);\n');
    const lock = acquireUpdateLock(root, { source: 'app' });
    const helperPid = await spawnRestartHelper({ appRoot: app, dataRoot: root, port: await freePort(), pid: 0, lockToken: lock.token, expectedVersion: '1.4.1' });
    assert.ok(Number.isInteger(helperPid));
    const errorFile = path.join(root, 'data', 'plainhand', 'restart-error.json');
    const report = await waitFor('restart-error.json', async () => {
      try { return JSON.parse(await readFile(errorFile, 'utf8')); } catch { return null; }
    }, 20000);
    assert.match(report.error, /stopped right after starting/);
    assert.equal(report.log, path.join(root, 'data', 'plainhand', 'server.log'));
    await waitFor('lock released', async () => !existsSync(updateLockPath(root)), 10000);
    await waitFor('helper temp folder removed', async () => restartDirs(tmp).length === 0, 10000);
    assert.match(await readFile(path.join(root, 'data', 'plainhand', 'server.log'), 'utf8'), /See .*server\.log/);
    assert.equal(statSync(path.join(root, 'data', 'plainhand', 'server.log')).mode & 0o777, 0o600);
  });
});

test('the restart helper is staged in a private 0700 folder and refuses symlinked logs', { skip: process.platform === 'win32', timeout: 20000 }, async () => {
  await withPrivateTmp(async tmp => {
    const root = await mkdtemp(path.join(tmp, 'data-'));
    // Record what the helper sees about its own staging, then exit.
    const report = path.join(root, 'staging.json');
    const probe = `
      import { statSync, writeFileSync } from 'node:fs';
      import path from 'node:path';
      import { fileURLToPath } from 'node:url';
      const self = fileURLToPath(import.meta.url);
      writeFileSync(${JSON.stringify(report)}, JSON.stringify({ dir: path.dirname(self), dirMode: statSync(path.dirname(self)).mode & 0o777, fileMode: statSync(self).mode & 0o777 }));
    `;
    await spawnRestartHelper({ appRoot: root, dataRoot: root, port: 4567, pid: 0, source: probe });
    const staged = await waitFor('helper staging report', async () => {
      try { return JSON.parse(await readFile(report, 'utf8')); } catch { return null; }
    });
    assert.equal(path.basename(path.dirname(staged.dir)), path.basename(tmp));
    assert.match(path.basename(staged.dir), /^plainhand-restart-/);
    assert.equal(staged.dirMode, 0o700);
    assert.equal(staged.fileMode, 0o600);

    // cleanupHelper removes the private folder, and only a plainhand-restart-* temp folder.
    cleanupHelper(path.join(staged.dir, 'plainhand-restart.mjs'));
    assert.equal(existsSync(staged.dir), false);
    const outside = path.join(root, 'keep', 'script.mjs');
    await mkdir(path.dirname(outside), { recursive: true });
    await writeFile(outside, '');
    cleanupHelper(outside);
    assert.equal(existsSync(path.dirname(outside)), true, 'a folder outside the temp dir is never removed');

    // A symlinked server.log is refused, its target is untouched, and nothing is left in tmp.
    const victim = path.join(root, 'victim.txt');
    await writeFile(victim, 'keep me\n');
    const logDir = path.join(root, 'data', 'plainhand');
    await mkdir(logDir, { recursive: true });
    await rm(path.join(logDir, 'server.log'), { force: true });
    await symlink(victim, path.join(logDir, 'server.log'));
    assert.throws(() => openPrivateLog(path.join(logDir, 'server.log')), /symbolic link/);
    for (const name of restartDirs(tmp)) await rm(path.join(tmp, name), { recursive: true, force: true });
    await assert.rejects(spawnRestartHelper({ appRoot: root, dataRoot: root, port: 4567, pid: 0 }), /symbolic link/);
    assert.equal(await readFile(victim, 'utf8'), 'keep me\n');
    assert.deepEqual(restartDirs(tmp), [], 'a failed staging removes its temp folder');
  });
});

// A stand-in installed app: app_starts imports its plainhand-server.mjs, which must load
// (with everything it imports) and export createPlainhand.
async function makeInstalledApp(dir, version, { modules = true, server = 'export function createPlainhand() {}\n' } = {}) {
  await mkdir(path.join(dir, 'bin'), { recursive: true });
  await writeFile(path.join(dir, 'VERSION'), `${version}\n`);
  await writeFile(path.join(dir, 'plainhand-server.mjs'), server);
  await writeFile(path.join(dir, 'bin', 'plainhand.mjs'), '');
  if (modules) await mkdir(path.join(dir, 'node_modules'), { recursive: true });
}

// Literal scripts (paths come from the environment), loaded with PLAINHAND_INSTALL_LIB=1.
const LOCK_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; HOME_DIR="$PLAINHAND_HOME"; acquire_install_lock || exit 1; echo locked; release_install_lock';

// install.sh replaces the app folder through swap_app (loaded with PLAINHAND_INSTALL_LIB=1).
test('install.sh swaps the app folder atomically and restores the previous app on failure', { skip: process.platform === 'win32' }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-swap-'));
  const app = path.join(home, 'app');
  const makeApp = (dir, version, options) => makeInstalledApp(dir, version, options);
  const SWAP_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; swap_app';
  const SWAP_FAIL_MV_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; mv() { case "$1" in *app.new) return 1 ;; esac; command mv "$@"; }; swap_app';
  const SWAP_FAIL_PREV_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; mv() { case "$1" in *app.prev) return 1 ;; esac; command mv "$@"; }; swap_app';
  const SWAP_STAGE_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; swap_app "$STAGED_APP"';
  const swap = ({ failMove = false } = {}) => spawnSync('sh', ['-c', failMove ? SWAP_FAIL_MV_SCRIPT : SWAP_SCRIPT], {
    cwd: ROOT,
    encoding: 'utf8', env: { ...process.env, PLAINHAND_HOME: home, HOME: home },
  });
  const version = async dir => (await readFile(path.join(dir, 'VERSION'), 'utf8')).trim();
  try {
    await makeApp(app, '1.4.0');
    await makeApp(`${app}.new`, '1.4.1');
    let result = swap();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await version(app), '1.4.1');
    assert.equal(existsSync(`${app}.prev`), false);
    assert.equal(existsSync(`${app}.new`), false);

    // An incomplete staged tree never replaces a working app.
    await makeApp(`${app}.new`, '1.4.2', { modules: false });
    result = swap();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /incomplete/);
    assert.equal(await version(app), '1.4.1');
    assert.equal(existsSync(`${app}.new`), false);

    // Moving the new tree in fails: the previous app is put back.
    await makeApp(`${app}.new`, '1.4.2');
    result = swap({ failMove: true });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Restoring the previous version/);
    assert.equal(await version(app), '1.4.1');
    assert.equal(existsSync(`${app}.prev`), false);

    // A swap interrupted after moving the app aside is recovered on the next run.
    await rm(app, { recursive: true, force: true });
    await makeApp(`${app}.prev`, '1.4.1');
    await makeApp(`${app}.new`, '1.4.2', { modules: false });
    result = swap();
    assert.equal(result.status, 1);
    assert.equal(await version(app), '1.4.1', 'the interrupted swap was undone');

    // A stranded $APP.prev that cannot be moved back stops the install at once, and is
    // never deleted: it may be the only working copy.
    await rm(app, { recursive: true, force: true });
    await makeApp(`${app}.prev`, '1.4.1');
    await makeApp(`${app}.new`, '1.4.2');
    result = spawnSync('sh', ['-c', SWAP_FAIL_PREV_SCRIPT], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PLAINHAND_HOME: home, HOME: home } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /could not restore the previous app/);
    assert.equal(await version(`${app}.prev`), '1.4.1', 'the only good copy is kept');
    assert.equal(existsSync(app), false, 'the new version was not installed over a failed recovery');
    await rm(`${app}.new`, { recursive: true, force: true });
    result = swap();
    assert.equal(result.status, 1, 'nothing staged to install');
    assert.equal(await version(app), '1.4.1', 'the next run recovers it');

    // A new app that does not start (its server does not parse) is rolled back, and
    // $APP.prev is only removed once a new app passes its checks.
    await makeApp(`${app}.new`, '1.4.2');
    await writeFile(path.join(`${app}.new`, 'plainhand-server.mjs'), 'this is not javascript (\n');
    result = swap();
    assert.equal(result.status, 1);
    assert.equal(await version(app), '1.4.1');
    assert.equal(existsSync(`${app}.prev`), false);

    // A staged folder elsewhere (the installer's private per-run folder) is swapped in too.
    const stage = path.join(home, '.app-stage.test', 'app');
    await makeApp(stage, '1.4.3');
    result = spawnSync('sh', ['-c', SWAP_STAGE_SCRIPT], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PLAINHAND_HOME: home, HOME: home, STAGED_APP: stage } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await version(app), '1.4.3');
    assert.equal(existsSync(stage), false);
  } finally { await rm(home, { recursive: true, force: true }); }
});

// Literal scripts; the app folder comes in through the environment.
const APP_STARTS_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; app_starts "$CHECK_APP"';
const RECOVER_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; recover_prev';

test('install.sh parses under both bash and sh', { skip: process.platform === 'win32' }, () => {
  for (const shell of ['bash', 'sh']) {
    const result = spawnSync(shell, ['-n', 'install.sh'], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(result.status, 0, `${shell} -n install.sh: ${result.stderr}`);
  }
});

test('install.sh app_starts loads the server with everything it imports, without starting it', { skip: process.platform === 'win32' }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-app-starts-'));
  const check = dir => spawnSync('sh', ['-c', APP_STARTS_SCRIPT], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PLAINHAND_HOME: home, HOME: home, CHECK_APP: dir } });
  try {
    const good = path.join(home, 'good');
    // If the check ran the server as the main program, it would leave this marker.
    await makeInstalledApp(good, '1.5.0', { server: "import { writeFileSync } from 'node:fs';\nimport path from 'node:path';\nimport { fileURLToPath } from 'node:url';\nif (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'STARTED'), 'yes');\nexport function createPlainhand() {}\n" });
    assert.equal(check(good).status, 0);
    assert.equal(existsSync(path.join(good, 'STARTED')), false, 'the server was imported, never started');

    const missingFile = path.join(home, 'missing-file');
    await makeInstalledApp(missingFile, '1.5.0', { server: "import './plainhand/gone.mjs';\nexport function createPlainhand() {}\n" });
    assert.equal(check(missingFile).status, 1, 'a server importing a missing module does not start');

    const missingPackage = path.join(home, 'missing-package');
    await makeInstalledApp(missingPackage, '1.5.0', { server: "import 'plainhand-no-such-package';\nexport function createPlainhand() {}\n" });
    assert.equal(check(missingPackage).status, 1, 'a broken node_modules does not start');

    const noExport = path.join(home, 'no-export');
    await makeInstalledApp(noExport, '1.5.0', { server: 'export const nothing = 1;\n' });
    assert.equal(check(noExport).status, 1);

    const noLauncher = path.join(home, 'no-launcher');
    await makeInstalledApp(noLauncher, '1.5.0');
    await rm(path.join(noLauncher, 'bin'), { recursive: true });
    assert.equal(check(noLauncher).status, 1, 'an app without bin/plainhand.mjs does not start');
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('install.sh recover_prev restores a working $APP.prev over a broken $APP, and never deletes the only working copy', { skip: process.platform === 'win32' }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-recover-'));
  const app = path.join(home, 'app');
  const recover = () => spawnSync('sh', ['-c', RECOVER_SCRIPT], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PLAINHAND_HOME: home, HOME: home } });
  const version = async dir => (await readFile(path.join(dir, 'VERSION'), 'utf8')).trim();
  const broken = "import './plainhand/gone.mjs';\nexport function createPlainhand() {}\n";
  const leftovers = () => readdirSync(home).filter(name => name.includes('.broken.') || name.endsWith('.failed'));
  try {
    // $APP has all its files but does not start; $APP.prev starts: $APP.prev comes back.
    await makeInstalledApp(app, '1.5.0', { server: broken });
    await makeInstalledApp(`${app}.prev`, '1.4.2');
    let result = recover();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await version(app), '1.4.2', 'the working copy was restored');
    assert.equal(existsSync(`${app}.prev`), false);
    assert.deepEqual(leftovers(), [], 'the broken folder was removed once the working copy was back');

    // $APP starts: the swap had finished, so the leftover $APP.prev is removed.
    await makeInstalledApp(`${app}.prev`, '1.4.1');
    result = recover();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await version(app), '1.4.2');
    assert.equal(existsSync(`${app}.prev`), false);

    // Neither starts: nothing is deleted; $APP.prev is moved out of the swap's path.
    await rm(app, { recursive: true });
    await makeInstalledApp(app, '1.5.0', { server: broken });
    await makeInstalledApp(`${app}.prev`, '1.4.2', { server: broken });
    result = recover();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Neither .* starts/);
    assert.equal(await version(app), '1.5.0');
    assert.equal(await version(`${app}.old`), '1.4.2', 'the earlier copy was kept');

    // Restoring fails half-way: $APP.prev is kept and the broken app is put back.
    await rm(`${app}.old`, { recursive: true });
    await makeInstalledApp(`${app}.prev`, '1.4.2');
    result = spawnSync('sh', ['-c', 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; mv() { case "$1" in *app.prev) return 1 ;; esac; command mv "$@"; }; recover_prev'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PLAINHAND_HOME: home, HOME: home } });
    assert.equal(result.status, 1);
    assert.equal(await version(`${app}.prev`), '1.4.2', 'the only working copy is kept');
    assert.equal(await version(app), '1.5.0', 'the broken app was moved back, not lost');
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('install.sh takes an install lock: a second install fails cleanly while one is running', { skip: process.platform === 'win32' }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-install-lock-'));
  const env = { ...process.env, PLAINHAND_HOME: home, HOME: home };
  try {
    // Held by a live process: refused.
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      await new Promise(resolve => holder.once('spawn', resolve));
      await mkdir(path.join(home, '.install.lock'), { recursive: true });
      await writeFile(path.join(home, '.install.lock', 'pid'), `${holder.pid}\n`);
      const refused = spawnSync('sh', ['-c', LOCK_SCRIPT], { cwd: ROOT, encoding: 'utf8', env });
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /Another Plainhand install or update is already running/);
      assert.equal(await readFile(path.join(home, '.install.lock', 'pid'), 'utf8'), `${holder.pid}\n`, 'the live owner keeps its lock');
    } finally { holder.kill('SIGKILL'); }
    await waitFor('holder exit', async () => { try { process.kill(holder.pid, 0); return false; } catch { return true; } });
    // Left by a process that is gone: taken over, and released again.
    const taken = spawnSync('sh', ['-c', LOCK_SCRIPT], { cwd: ROOT, encoding: 'utf8', env });
    assert.equal(taken.status, 0, taken.stderr);
    assert.match(taken.stdout, /locked/);
    assert.equal(existsSync(path.join(home, '.install.lock')), false);
    assert.deepEqual(readdirSync(home).filter(name => name.includes('.stale.')), [], 'the abandoned lock was renamed aside, then removed');
  } finally { await rm(home, { recursive: true, force: true }); }
});

// ── round 4 audit ────────────────────────────────────────────────

// Installer A judges a lock abandoned, then pauses (install_lock_pause) before clearing
// it. Meanwhile installer B clears it and takes the lock. When A resumes, it must look
// again under $lock.recover and leave B's live lock alone. Paths come in through env.
const PAUSED_LOCK_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; HOME_DIR="$PLAINHAND_HOME"; install_lock_pause() { : > "$A_PAUSED"; while [ ! -f "$A_GO" ]; do sleep 0.05; done; }; acquire_install_lock || exit 1; echo locked; release_install_lock';
const HOLDING_LOCK_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; HOME_DIR="$PLAINHAND_HOME"; acquire_install_lock || exit 1; echo locked; while [ ! -f "$B_GO" ]; do sleep 0.05; done; release_install_lock';
test('install.sh: an installer that paused after judging the lock stale never displaces the lock another installer took meanwhile', { skip: process.platform === 'win32', timeout: 60000 }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-install-race-'));
  const lock = path.join(home, '.install.lock');
  const flags = { A_PAUSED: path.join(home, 'a.paused'), A_GO: path.join(home, 'a.go'), B_GO: path.join(home, 'b.go') };
  const env = { ...process.env, PLAINHAND_HOME: home, HOME: home, ...flags };
  const started = [];
  const run = script => {
    const child = spawn('sh', ['-c', script], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = { stdout: '', stderr: '', status: undefined };
    child.stdout.on('data', chunk => { out.stdout += chunk; });
    child.stderr.on('data', chunk => { out.stderr += chunk; });
    out.done = new Promise(resolve => child.once('close', status => { out.status = status; resolve(out); }));
    out.child = child;
    started.push(child);
    return out;
  };
  try {
    // A lock left by a process that is gone.
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    await mkdir(lock);
    await writeFile(path.join(lock, 'pid'), `${dead.stdout}\n`);

    const a = run(PAUSED_LOCK_SCRIPT);
    await waitFor('A to judge the lock stale and pause', async () => existsSync(flags.A_PAUSED));
    const b = run(HOLDING_LOCK_SCRIPT);
    await waitFor('B to clear the stale lock and take it', async () => /locked/.test(b.stdout));
    const ownerOf = async () => (/^pid=(\d+)$/m.exec(await readFile(lock, 'utf8')) || [])[1];
    assert.equal(await ownerOf(), String(b.child.pid), "B's lock file names B");

    await writeFile(flags.A_GO, '');
    const resultA = await a.done;
    assert.equal(resultA.status, 1, 'A does not get the lock while B holds it');
    assert.match(resultA.stderr, new RegExp(`Another Plainhand install or update is already running \\(process ${b.child.pid}\\)`));
    assert.doesNotMatch(resultA.stdout, /locked/);
    assert.equal(await ownerOf(), String(b.child.pid), "B's live lock was not moved aside");
    assert.equal(existsSync(`${lock}.recover`), false, 'A released the recovery lock');

    await writeFile(flags.B_GO, '');
    const resultB = await b.done;
    assert.equal(resultB.status, 0, resultB.stderr);
    assert.equal(existsSync(lock), false, 'B released its lock');
    assert.deepEqual(readdirSync(home).filter(name => name.includes('.stale.') || name.endsWith('.recover') || name.includes('.claim.')), []);
  } finally {
    for (const child of started) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
    await rm(home, { recursive: true, force: true });
  }
});

test('install.sh app_starts gives up on a server import that hangs instead of hanging the installer', { skip: process.platform === 'win32', timeout: 30000 }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-app-hang-'));
  try {
    const hang = path.join(home, 'hang');
    await makeInstalledApp(hang, '1.5.0', { server: 'await new Promise(resolve => setInterval(() => {}, 1000));\nexport function createPlainhand() {}\n' });
    const started = Date.now();
    const result = spawnSync('sh', ['-c', APP_STARTS_SCRIPT], { cwd: ROOT, encoding: 'utf8', timeout: 20000, env: { ...process.env, PLAINHAND_HOME: home, HOME: home, CHECK_APP: hang, PLAINHAND_CHECK_TIMEOUT_MS: '500' } });
    assert.equal(result.status, 1, 'a hanging import fails the check');
    assert.ok(Date.now() - started < 15000, 'the check was bounded');
    const installer = await readFile(path.join(ROOT, 'install.sh'), 'utf8');
    const windows = await readFile(path.join(ROOT, 'install.ps1'), 'utf8');
    for (const text of [installer, windows]) assert.match(text, /setTimeout\(\(\) => process\.exit\(124\), [^;]*30000\)/, 'both installers bound the import check at 30 seconds');
    assert.match(windows, /\[System\.IO\.File\]::Open\(\$installLock, \[System\.IO\.FileMode\]::OpenOrCreate, \[System\.IO\.FileAccess\]::ReadWrite, \[System\.IO\.FileShare\]::None\)/, 'install.ps1 holds an operating-system lock, which needs no stale-lock recovery');
  } finally { await rm(home, { recursive: true, force: true }); }
});

// ── round 5 audit ────────────────────────────────────────────────

// Codex P1 #4: an installer that pauses right after its lock appears (here: right after
// the hard link that publishes it) already owns a lock naming it. A second installer is
// refused, naming the first, and never sees an owner-less lock it could take over.
const LINK_PAUSE_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; HOME_DIR="$PLAINHAND_HOME"; ln() { command ln "$@" || return 1; : > "$A_LINKED"; while [ ! -f "$A_GO" ]; do sleep 0.05; done; }; acquire_install_lock || exit 1; echo locked; release_install_lock';
test('install.sh: the install lock appears with its owner already in it, so it is never taken over mid-creation', { skip: process.platform === 'win32', timeout: 60000 }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-install-atomic-'));
  const lock = path.join(home, '.install.lock');
  const flags = { A_LINKED: path.join(home, 'a.linked'), A_GO: path.join(home, 'a.go') };
  const env = { ...process.env, PLAINHAND_HOME: home, HOME: home, ...flags };
  const a = spawn('sh', ['-c', LINK_PAUSE_SCRIPT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let aOut = '';
  a.stdout.on('data', chunk => { aOut += chunk; });
  const aDone = new Promise(resolve => a.once('close', resolve));
  try {
    await waitFor('A to publish its lock', async () => existsSync(flags.A_LINKED));
    // Paused right after the lock appeared: it already names A, with a token.
    const text = await readFile(lock, 'utf8');
    assert.match(text, new RegExp(`^pid=${a.pid}$`, 'm'), 'the lock names its owner from the moment it exists');
    assert.match(text, /^token=[0-9a-z-]{8,}$/m);
    assert.equal(statSync(lock).mode & 0o077, 0, 'the lock is private');
    for (const shell of ['sh', 'bash']) {
      const b = spawnSync(shell, ['-c', LOCK_SCRIPT], { cwd: ROOT, encoding: 'utf8', env: { ...env, A_LINKED: '', A_GO: '' }, timeout: 30000 });
      assert.equal(b.status, 1, `${shell}: ${b.stdout}${b.stderr}`);
      assert.match(b.stderr, new RegExp(`Another Plainhand install or update is already running \\(process ${a.pid}\\)`), shell);
      assert.doesNotMatch(b.stdout, /locked/);
      assert.equal(await readFile(lock, 'utf8'), text, `${shell}: A's lock is untouched`);
    }
    await writeFile(flags.A_GO, '');
    assert.equal(await aDone, 0);
    assert.match(aOut, /locked/);
    assert.equal(existsSync(lock), false, 'A released its lock');
    assert.deepEqual(readdirSync(home).filter(name => name.includes('.claim.') || name.includes('.stale.') || name.includes('.recover')), [], 'no claim file is left behind');
  } finally {
    try { a.kill('SIGKILL'); } catch { /* gone */ }
    await rm(home, { recursive: true, force: true });
  }
});

// Many installers at once: at most one holds the lock at any moment, and nobody ever
// reads an empty lock.
const CONTEND_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; HOME_DIR="$PLAINHAND_HOME"; acquire_install_lock 2>/dev/null || exit 1; echo "in $$" >> "$LOCK_LOG"; sleep 0.2; echo "out $$" >> "$LOCK_LOG"; release_install_lock';
test('install.sh: concurrent installers never hold the lock together and never see it empty', { skip: process.platform === 'win32', timeout: 60000 }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-install-contend-'));
  const log = path.join(home, 'lock.log');
  const lock = path.join(home, '.install.lock');
  await writeFile(log, '');
  const env = { ...process.env, PLAINHAND_HOME: home, HOME: home, LOCK_LOG: log };
  try {
    let empty = 0;
    let watching = true;
    const watcher = (async () => {
      while (watching) {
        try { if ((await readFile(lock, 'utf8')) === '') empty++; } catch { /* not held */ }
        await new Promise(resolve => setImmediate(resolve));
      }
    })();
    for (let round = 0; round < 3; round++) {
      const runs = Array.from({ length: 6 }, () => new Promise(resolve => {
        const child = spawn('sh', ['-c', CONTEND_SCRIPT], { cwd: ROOT, env, stdio: 'ignore' });
        child.once('close', resolve);
      }));
      const codes = await Promise.all(runs);
      assert.ok(codes.filter(code => code === 0).length >= 1, `round ${round}: someone got the lock`);
    }
    watching = false;
    await watcher;
    assert.equal(empty, 0, 'the lock was never seen empty');
    let holder = null;
    for (const line of (await readFile(log, 'utf8')).split('\n').filter(Boolean)) {
      const [what, pid] = line.split(' ');
      if (what === 'in') { assert.equal(holder, null, `${pid} took the lock while ${holder} held it`); holder = pid; }
      else { assert.equal(holder, pid); holder = null; }
    }
    assert.equal(existsSync(lock), false);
  } finally { await rm(home, { recursive: true, force: true }); }
});

// Codex P2: Node's own timer cannot end an import that blocks its event loop; the shell
// ends it. PLAINHAND_APP_START_TIMEOUT takes fractions of a second for this test.
test('install.sh app_starts kills a server import stuck in a synchronous loop', { skip: process.platform === 'win32', timeout: 30000 }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-app-spin-'));
  try {
    const spin = path.join(home, 'spin');
    await makeInstalledApp(spin, '1.5.0', { server: "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.SPIN_PID, String(process.pid));\nwhile (true) {}\nexport function createPlainhand() {}\n" });
    const pidFile = path.join(home, 'spin.pid');
    for (const shell of ['sh', 'bash']) {
      const started = Date.now();
      const result = spawnSync(shell, ['-c', APP_STARTS_SCRIPT], { cwd: ROOT, encoding: 'utf8', timeout: 20000, env: { ...process.env, PLAINHAND_HOME: home, HOME: home, CHECK_APP: spin, SPIN_PID: pidFile, PLAINHAND_APP_START_TIMEOUT: '0.3', PLAINHAND_CHECK_TIMEOUT_MS: '60000' } });
      const took = Date.now() - started;
      assert.equal(result.status, 1, `${shell}: a spinning import fails the check`);
      assert.ok(took < 5000, `${shell}: ended by the shell after about 0.3 s, not by Node (${took} ms)`);
      const pid = Number(await readFile(pidFile, 'utf8'));
      assert.ok(pid > 0);
      await waitFor(`${shell}: the spinning node to be gone`, async () => { try { process.kill(pid, 0); return false; } catch { return true; } }, 5000);
    }
    // A healthy app still passes (default 30-second limit).
    const good = path.join(home, 'good');
    await makeInstalledApp(good, '1.5.0');
    assert.equal(spawnSync('sh', ['-c', APP_STARTS_SCRIPT], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PLAINHAND_HOME: home, HOME: home, CHECK_APP: good } }).status, 0);
  } finally { await rm(home, { recursive: true, force: true }); }
});

// install.ps1 under PowerShell 7 (pwsh), when this computer has it. Its lock section and
// its app check are cut from the real script by their markers and run on their own.
const PWSH = (() => {
  const names = process.platform === 'win32' ? ['pwsh.exe', 'powershell.exe'] : ['pwsh'];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    for (const name of names) if (dir && existsSync(path.join(dir, name))) return path.join(dir, name);
  }
  return null;
})();
async function ps1Section(from, to) {
  const text = await readFile(path.join(ROOT, 'install.ps1'), 'utf8');
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `install.ps1 still has ${from}`);
  return text.slice(start, end);
}
if (PWSH) {
  test('install.ps1 (pwsh): two installers never hold the lock together; a spinning import is ended', { timeout: 120000 }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-ps1-'));
  try {
    const lockPart = await ps1Section('$installLock = Join-Path $HomeDir ".install.lock"', '$temp = Join-Path');
    const holder = path.join(home, 'hold.ps1');
    await writeFile(holder, `$ErrorActionPreference = "Stop"\n$HomeDir = $env:PLAINHAND_HOME\nfunction Fail($message) { [Console]::Error.WriteLine($message); exit 1 }\n${lockPart}\n[Console]::Out.WriteLine("locked")\n[Console]::Out.Flush()\nwhile (-not (Test-Path -LiteralPath $env:HOLD_GO)) { Start-Sleep -Milliseconds 50 }\n$LockStream.Dispose()\n`);
    const go = path.join(home, 'go');
    const env = { ...process.env, PLAINHAND_HOME: home, HOLD_GO: go };
    const a = spawn(PWSH, ['-NoProfile', '-NonInteractive', '-File', holder], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let aOut = '';
    a.stdout.on('data', chunk => { aOut += chunk; });
    const aDone = new Promise(resolve => a.once('close', resolve));
    try {
      await waitFor('the first installer to hold the lock', async () => /locked/.test(aOut), 60000);
      const b = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', holder], { env, encoding: 'utf8', timeout: 60000 });
      assert.equal(b.status, 1, b.stdout + b.stderr);
      assert.match(b.stderr, /Another Plainhand install or update is already running/);
      assert.doesNotMatch(b.stdout, /locked/);
    } finally {
      await writeFile(go, '');
      assert.equal(await aDone, 0);
    }
    // Released with the handle: the next installer gets it at once.
    const c = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', holder], { env, encoding: 'utf8', timeout: 60000 });
    assert.equal(c.status, 0, c.stdout + c.stderr);
    assert.match(c.stdout, /locked/);

    // The app check ends a spinning import from outside Node.
    const checkPart = await ps1Section('  function Test-PlainhandApp([string]$Dir) {', '  $prevApp = "$App.prev"');
    const spin = path.join(home, 'spin');
    await makeInstalledApp(spin, '1.5.0', { server: 'while (true) {}\nexport function createPlainhand() {}\n' });
    const good = path.join(home, 'good');
    await makeInstalledApp(good, '1.5.0');
    const checker = path.join(home, 'check.ps1');
    await writeFile(checker, `${checkPart}\nif (Test-PlainhandStarts $env:CHECK_APP) { exit 0 } else { exit 1 }\n`);
    for (const [dir, expected] of [[spin, 1], [good, 0]]) {
      const started = Date.now();
      const limit = expected === 1 ? { PLAINHAND_APP_START_TIMEOUT: '0.3', PLAINHAND_CHECK_TIMEOUT_MS: '60000' } : {};
      const result = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', checker], { env: { ...process.env, CHECK_APP: dir, ...limit }, encoding: 'utf8', timeout: 60000 });
      assert.equal(result.status, expected, `${path.basename(dir)}: ${result.stdout}${result.stderr}`);
      if (expected === 1) assert.ok(Date.now() - started < 20000, 'the spinning import was ended by the installer');
    }
  } finally { await rm(home, { recursive: true, force: true }); }
  });
}

// ── round 6 audit ────────────────────────────────────────────────

// Codex P2 #1: where ln cannot make hard links, install.sh used to fall back to a
// non-atomic create that could be seen empty, letting two installers both take the lock.
// Now it refuses: no lock (and no .recover lock) is ever made without a hard link. The
// stub ln fails without creating anything; paths come in through the environment.
const NO_LINK_LOCK_SCRIPT = 'PLAINHAND_INSTALL_LIB=1 . ./install.sh; HOME_DIR="$PLAINHAND_HOME"; ln() { return 1; }; acquire_install_lock || exit 1; echo locked; sleep 0.3; release_install_lock';
test('install.sh fails closed when hard links are unavailable instead of admitting two installers', { skip: process.platform === 'win32', timeout: 60000 }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-install-nolink-'));
  const env = { ...process.env, PLAINHAND_HOME: home, HOME: home };
  try {
    for (const shell of ['sh', 'bash']) {
      const runs = await Promise.all([0, 1].map(() => new Promise(resolve => {
        const child = spawn(shell, ['-c', NO_LINK_LOCK_SCRIPT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', chunk => { out += chunk; });
        child.stderr.on('data', chunk => { err += chunk; });
        child.once('close', status => resolve({ status, out, err }));
      })));
      for (const run of runs) {
        assert.equal(run.status, 1, `${shell}: ${run.out}${run.err}`);
        assert.doesNotMatch(run.out, /locked/, `${shell}: no installer believed it held the lock`);
        assert.match(run.err, /does not support hard links/);
      }
      assert.equal(existsSync(path.join(home, '.install.lock')), false, `${shell}: no lock file was left behind`);
    }
    // An abandoned lock (its owner is gone) is cleared under .install.lock.recover, which
    // is taken the same way: without hard links that fails closed too, and the abandoned
    // lock is left as it was rather than replaced without one.
    const abandoned = 'pid=999999999\ntoken=gone\n';
    await writeFile(path.join(home, '.install.lock'), abandoned);
    const result = spawnSync('sh', ['-c', NO_LINK_LOCK_SCRIPT], { cwd: ROOT, env, encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.doesNotMatch(result.stdout, /locked/);
    assert.match(result.stderr, /does not support hard links/);
    assert.equal(existsSync(path.join(home, '.install.lock.recover')), false, 'no .recover lock was made without a hard link');
    assert.equal(await readFile(path.join(home, '.install.lock'), 'utf8'), abandoned);
  } finally { await rm(home, { recursive: true, force: true }); }
});
