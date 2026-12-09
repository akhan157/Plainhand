// One-click in-app Update & Restart for local Plainhand:
// security & auth checks, busy guards, single-flight idempotency, failure recovery,
// SSE progress updates, and a real end-to-end child-process Update & Restart test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlainhand, LOCAL_API_FILE } from '../plainhand-server.mjs';
import { friendlyUpdateError, parseUpdateStep } from '../plainhand/local-update.mjs';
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
    for (const item of ['plainhand-server.mjs', 'package.json', 'package-lock.json', 'VERSION', 'plainhand', 'providers', 'adapters', 'lib', 'dashboard/node', 'dashboard-web']) {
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
  } finally {
    for (const pid of [restartedPid, childPid]) {
      if (pid) { try { process.kill(pid, 'SIGTERM'); } catch { /* already stopped */ } }
    }
    await sleep(300);
    await rm(work, { recursive: true, force: true });
  }
});
