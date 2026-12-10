// Update lock, write freeze and restart-report regressions (round 2 audit):
// - the install lock is published atomically and is strictly exclusive across processes,
//   including while several processes race to recover a stale lock;
// - a CLI update holding the disk lock freezes the running server's writes, the browser
//   extension gets a readable (CORS) 409, auto-publish pauses, and writes already admitted
//   finish (drain) before the updater starts;
// - a timed-out updater is waited for, not just signalled;
// - restart-error.json reaches the update status, the problem report and the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPlainhand } from '../plainhand-server.mjs';
import { Workspace } from '../plainhand/store.mjs';
import { createLocalUpdater, friendlyUpdateError, runApplyProcess, spawnRestartHelper } from '../plainhand/local-update.mjs';
import { REMOTE_FILE, startAutoPublish } from '../plainhand/remote.mjs';
import { buildProblemReport } from '../plainhand/support-report.mjs';
import {
  acquireLockFile, acquireUpdateLock, handoffUpdateLock, isUpdateLockActive, readLockFile, releaseLockFile, updateLockPath,
} from '../lib/update-lock.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; } };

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

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

// ── lock: multi-process contention ───────────────────────────────

// A literal child script; every path comes in through the environment.
const CONTENDER = `
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
const { acquireLockFile, releaseLockFile } = await import(process.env.LOCK_MODULE);
const lock = process.env.LOCK_FILE;
const marker = process.env.MARKER;
const log = process.env.LOG;
const rounds = Number(process.env.ROUNDS);
const crashAfter = Number(process.env.CRASH_AFTER || 0);
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, Math.round(ms)));
const deadline = Date.now() + 40000;
let wins = 0;
while (wins < rounds && Date.now() < deadline) {
  let held;
  try { held = acquireLockFile(lock, { source: 'test', attempts: 3 }); }
  catch (error) {
    if (error.code !== 'UPDATE_LOCKED') appendFileSync(log, 'error ' + error.message + '\\n');
    pause(1 + Math.random() * 3);
    continue;
  }
  try { writeFileSync(marker, String(process.pid), { flag: 'wx' }); }
  catch { appendFileSync(log, 'overlap ' + process.pid + '\\n'); }
  pause(1 + Math.random() * 4);
  let current = null;
  try { current = JSON.parse(readFileSync(lock, 'utf8')).token; } catch { current = null; }
  if (current !== held.token) appendFileSync(log, 'displaced ' + process.pid + '\\n');
  rmSync(marker, { force: true });
  wins += 1;
  if (crashAfter && wins >= crashAfter) {
    // Dies holding the lock: the others must recover it, exactly one at a time.
    appendFileSync(log, 'crashed ' + process.pid + ' ' + wins + '\\n');
    process.exit(0);
  }
  if (!releaseLockFile(lock, held.token)) appendFileSync(log, 'release-failed ' + process.pid + '\\n');
  pause(Math.random() * 2);
}
appendFileSync(log, 'done ' + process.pid + ' ' + wins + '\\n');
`;

async function contend({ children = 6, rounds = 12, crashers = 0, seed = null } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'plainhand-lock-race-'));
  try {
    const script = path.join(dir, 'contender.mjs');
    await writeFile(script, CONTENDER);
    const lock = path.join(dir, 'data', 'plainhand', 'update.lock');
    await mkdir(path.dirname(lock), { recursive: true });
    if (seed) await seed(lock);
    const log = path.join(dir, 'race.log');
    await writeFile(log, '');
    const env = {
      ...process.env,
      LOCK_MODULE: pathToFileURL(path.join(ROOT, 'lib', 'update-lock.mjs')).href,
      LOCK_FILE: lock,
      MARKER: path.join(dir, 'owner.marker'),
      LOG: log,
      ROUNDS: String(rounds),
    };
    const runs = [];
    for (let i = 0; i < children; i++) {
      const child = spawn(process.execPath, [script], { env: { ...env, CRASH_AFTER: i < crashers ? '2' : '' }, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk; });
      runs.push(new Promise(resolve => child.once('close', code => resolve({ code, stderr }))));
    }
    const results = await Promise.all(runs);
    for (const result of results) assert.equal(result.code, 0, result.stderr);
    const lines = (await readFile(log, 'utf8')).split('\n').filter(Boolean);
    const problems = lines.filter(line => /^(overlap|displaced|release-failed|error)/.test(line));
    assert.deepEqual(problems, [], 'never two owners at once, never a live owner displaced');
    const done = lines.filter(line => line.startsWith('done '));
    assert.equal(done.length, children - crashers);
    for (const line of done) assert.equal(Number(line.split(' ')[2]), rounds, line);
    return { lines, lock };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('the update lock is strictly exclusive across processes racing to take and release it', { timeout: 90000 }, async () => {
  await contend({ children: 6, rounds: 12 });
});

test('processes racing to recover a stale lock never displace each other', { timeout: 90000 }, async () => {
  // A lock left by a process that is gone, and owners that die holding the lock mid-run.
  const deadPid = await new Promise(resolve => {
    const child = spawn(process.execPath, ['-e', 'process.exit(0)']);
    child.once('exit', () => resolve(child.pid));
  });
  const { lines } = await contend({
    children: 7,
    rounds: 8,
    crashers: 2,
    seed: async lock => writeFile(lock, JSON.stringify({ pid: deadPid, startedAt: new Date().toISOString(), source: 'cli', token: 'dead' }) + '\n'),
  });
  assert.equal(lines.filter(line => line.startsWith('crashed ')).length, 2);
});

test('a lock is never half-written, and a fresh empty one is not taken over', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'plainhand-lock-atomic-'));
  try {
    const lock = path.join(dir, 'update.lock');
    const held = acquireLockFile(lock, { source: 'app' });
    const raw = readFileSync(lock, 'utf8');
    assert.equal(JSON.parse(raw).token, held.token, 'the published lock is the complete record');
    assert.equal(releaseLockFile(lock, held.token), true);

    // An empty lock may be mid-write (fallback publish): not stale while it is new...
    await writeFile(lock, '');
    assert.throws(() => acquireLockFile(lock, { attempts: 2 }), error => error.code === 'UPDATE_LOCKED');
    assert.equal(readFileSync(lock, 'utf8'), '', 'the fresh empty lock was left alone');
    // ...and abandoned once it has sat empty past the grace period.
    const old = new Date(Date.now() - 60_000);
    await utimes(lock, old, old);
    const taken = acquireLockFile(lock, { source: 'cli' });
    assert.equal(readLockFile(lock).token, taken.token);
    taken.release();
    assert.equal(existsSync(lock), false);
    // No temp or aside files are left behind.
    const { readdirSync } = await import('node:fs');
    assert.deepEqual(readdirSync(dir), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('isUpdateLockActive sees a live lock, not a stale one, and can ignore a restart handoff', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-lock-active-'));
  try {
    const file = updateLockPath(root);
    assert.equal(isUpdateLockActive(file), false);
    const held = acquireUpdateLock(root, { source: 'cli:apply' });
    assert.equal(isUpdateLockActive(file), true);
    assert.equal(isUpdateLockActive(file, { ignoreRestart: true }), true);
    const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      await new Promise(resolve => sleeper.once('spawn', resolve));
      assert.equal(handoffUpdateLock(file, { token: 'wrong', pid: sleeper.pid }), false);
      assert.equal(handoffUpdateLock(file, { token: held.token, pid: sleeper.pid }), true);
      const record = readLockFile(file);
      assert.equal(record.pid, sleeper.pid);
      assert.equal(record.token, held.token);
      assert.equal(record.phase, 'restart');
      assert.equal(isUpdateLockActive(file), true);
      assert.equal(isUpdateLockActive(file, { ignoreRestart: true }), false);
    } finally { sleeper.kill('SIGKILL'); }
    await waitFor('sleeper exit', async () => !alive(sleeper.pid));
    assert.equal(isUpdateLockActive(file), false, 'a lock whose owner is gone is not active');
    assert.equal(releaseLockFile(file, held.token), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

// ── workspace freeze and drain ───────────────────────────────────

test('a frozen workspace refuses new writes with UPDATE_IN_PROGRESS, and drain waits for admitted ones', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-freeze-'));
  try {
    const workspace = new Workspace(root);
    let frozen = false;
    workspace.writeGuard = () => (frozen ? 'Updating.' : null);
    await workspace.mutate(state => { state.provider = null; });

    // A mutation admitted before the freeze finishes even though the freeze starts mid-way.
    const gate = deferred();
    let committed = false;
    const running = workspace.mutate(async state => { await gate.promise; state.jobs.push({ id: 'kept' }); }).then(() => { committed = true; });
    await sleep(20);
    frozen = true;
    const drained = workspace.drain().then(() => 'drained');
    assert.equal(await Promise.race([drained, sleep(80).then(() => 'waiting')]), 'waiting', 'drain waits for the running write');
    gate.resolve();
    assert.equal(await drained, 'drained');
    await running;
    assert.equal(committed, true);
    assert.equal((await workspace.load()).jobs[0].id, 'kept');

    // New writes of every kind are refused while frozen.
    const refused = error => error.code === 'UPDATE_IN_PROGRESS' && error.status === 409 && error.statusCode === 409 && error.message === 'Updating.';
    await assert.rejects(workspace.mutate(() => {}), refused);
    await assert.rejects(workspace.write('data/x.txt', 'x'), refused);
    await assert.rejects(workspace.remove('data/x.txt'), refused);
    await assert.rejects(workspace.exclusive(async () => {}), refused);
    // Reads still work.
    assert.equal((await workspace.load()).jobs.length, 1);

    frozen = false;
    await workspace.write('data/x.txt', 'x');
    assert.equal(await workspace.read('data/x.txt'), 'x');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the in-app updater drains running writes before it starts the updater', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-drain-'));
  try {
    const order = [];
    const gate = deferred();
    const updater = createLocalUpdater({
      appRoot: root,
      dataRoot: root,
      drain: async () => { order.push('drain:start'); await gate.promise; order.push('drain:end'); },
      applyFn: async () => { order.push('apply'); return { status: 'current' }; },
      lock: null,
    });
    await updater.start();
    assert.equal(updater.isUpdating(), true, 'writes are frozen while draining');
    await sleep(30);
    assert.deepEqual(order, ['drain:start']);
    gate.resolve();
    await updater.whenIdle();
    assert.deepEqual(order, ['drain:start', 'drain:end', 'apply']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

// ── server ───────────────────────────────────────────────────────

async function startTestServer(options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-freeze-srv-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false, workflowOptions: { agent: fixtureAgent }, ...options });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (route, data) => {
    const response = await fetch(`${base}/api/${route}`, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { 'x-plainhand-token': app.token, ...(data === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    return { status: response.status, body: await response.json() };
  };
  return { app, root, base, call, stop: async () => { await app.close(); await rm(root, { recursive: true, force: true }); } };
}

test('a CLI update holding the disk lock freezes the running server, with a readable 409 for the extension', async () => {
  const s = await startTestServer();
  try {
    const before = await s.call('state');
    const cli = acquireUpdateLock(s.root, { source: 'cli:apply' });
    try {
      await sleep(300); // past the server's short lock-check cache
      const profile = await s.call('profile', { profile: { ...before.body.profile, ...candidate }, revision: before.body.revision });
      assert.equal(profile.status, 409);
      assert.equal(profile.body.code, 'UPDATE_IN_PROGRESS');
      assert.equal((await s.call('update/status')).body.lockedByOtherUpdate, true);
      // Writes that reach the workspace without an HTTP route are refused too.
      await assert.rejects(s.app.workspace.mutate(() => {}), error => error.code === 'UPDATE_IN_PROGRESS');

      // The extension's preflight is answered, and the 409 carries CORS headers so the
      // extension can say "Plainhand is updating" instead of "Plainhand is not running".
      const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
      const preflight = await fetch(`${s.base}/api/extension/pair/start`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } });
      assert.notEqual(preflight.status, 409);
      const frozen = await fetch(`${s.base}/api/extension/pair/start`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' });
      assert.equal(frozen.status, 409);
      assert.equal(frozen.headers.get('access-control-allow-origin'), origin);
      assert.match(frozen.headers.get('vary') || '', /Origin/);
      assert.equal((await frozen.json()).code, 'UPDATE_IN_PROGRESS');
      // A web page's origin gets no CORS grant.
      const page = await fetch(`${s.base}/api/extension/pair/start`, { method: 'POST', headers: { origin: 'https://example.com', 'content-type': 'application/json' }, body: '{}' });
      assert.equal(page.headers.get('access-control-allow-origin'), null);
    } finally { cli.release(); }
    await sleep(300);
    assert.equal((await s.call('profile', { profile: { ...before.body.profile, ...candidate }, revision: before.body.revision })).status, 200, 'writes resume once the CLI update ends');

    // A lock handed to the restart helper does not freeze the server it started.
    const app = acquireUpdateLock(s.root, { source: 'app' });
    const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      await new Promise(resolve => helper.once('spawn', resolve));
      assert.equal(handoffUpdateLock(updateLockPath(s.root), { token: app.token, pid: helper.pid }), true);
      await sleep(300);
      const after = await s.call('state');
      assert.equal((await s.call('profile', { profile: { ...after.body.profile, ...candidate }, revision: after.body.revision })).status, 200);
    } finally { helper.kill('SIGKILL'); app.release(); }
  } finally { await s.stop(); }
});

test('restart-error.json is shown in update status, can be dismissed, and is in the problem report', async () => {
  const s = await startTestServer();
  try {
    assert.equal((await s.call('update/status')).body.restartError, null);
    const file = path.join(s.root, 'data', 'plainhand', 'restart-error.json');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ at: '2026-12-10T10:00:00.000Z', kind: 'warning', error: 'Plainhand restarted, but it is running 1.4.0, not 1.4.1.', log: '/tmp/x/server.log', version: '1.4.0', expectedVersion: '1.4.1' }));
    const status = (await s.call('update/status')).body;
    assert.equal(status.restartError.kind, 'warning');
    assert.match(status.restartError.error, /running 1\.4\.0, not 1\.4\.1/);
    assert.equal(status.restartError.expectedVersion, '1.4.1');

    const report = (await s.call('support/report')).body.report;
    assert.match(report, /Last restart warning \(2026-12-10 10:00:00\): Plainhand restarted, but it is running 1\.4\.0, not 1\.4\.1\./);

    assert.equal((await s.call('update/restart-error/dismiss', {})).status, 200);
    assert.equal(existsSync(file), false);
    assert.equal((await s.call('update/status')).body.restartError, null);
  } finally { await s.stop(); }

  const plain = buildProblemReport({ restartError: { kind: 'error', at: '2026-12-10T10:00:00Z', error: 'The restarted Plainhand server stopped right after starting (exit 1).' }, log: [] });
  assert.match(plain, /Last restart error .*stopped right after starting/);
});

test('automatic publishing skips its ticks while Plainhand is updating', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-autopub-'));
  try {
    const workspace = new Workspace(root);
    await workspace.write(REMOTE_FILE, JSON.stringify({ enabled: true, url: 'https://example.invalid' }));
    let frozen = true;
    let remoteReads = 0;
    const read = workspace.read.bind(workspace);
    workspace.read = async (file, fallback) => { if (file === REMOTE_FILE) remoteReads += 1; return read(file, fallback); };
    const logs = [];
    const stop = await startAutoPublish({ workspace, intervalMs: 25, firstDelayMs: 5, isUpdateFrozen: () => frozen, log: line => logs.push(line) });
    try {
      const afterStart = remoteReads;
      await sleep(150);
      assert.equal(remoteReads, afterStart, 'no tick ran while frozen');
      frozen = false;
      await waitFor('a tick after the update', async () => remoteReads > afterStart, 3000);
    } finally { stop(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

// ── updater process ──────────────────────────────────────────────

test('a timed-out updater is waited for: the run settles only after the process has exited', { skip: process.platform === 'win32', timeout: 30000 }, async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), 'plainhand-stubborn-'));
  try {
    const script = path.join(work, 'stubborn.mjs');
    await writeFile(script, `
      import { writeFileSync } from 'node:fs';
      writeFileSync(process.env.PID_FILE, String(process.pid));
      process.on('SIGTERM', () => {}); // ignores the polite stop
      setInterval(() => {}, 1000);
    `);
    const pidFile = path.join(work, 'pid');
    const started = Date.now();
    await assert.rejects(
      runApplyProcess({ appRoot: work, dataRoot: work, script, args: [], timeoutMs: 400, killGraceMs: 600, closeWaitMs: 5000, env: { ...process.env, PID_FILE: pidFile } }),
      /timed out/,
    );
    const pid = Number(readFileSync(pidFile, 'utf8'));
    assert.equal(alive(pid), false, 'the updater had exited before the run settled');
    assert.ok(Date.now() - started >= 900, 'it waited for the SIGKILL escalation');
  } finally { await rm(work, { recursive: true, force: true }); }
});

test('friendlyUpdateError keeps specific, actionable installer messages', () => {
  const stillRunning = 'Downloading Plainhand v1.4.2…\nCould not resolve host? no\nPlainhand could not move the current app folder aside (is Plainhand still running?). Your current Plainhand was not changed.\nThe installer did not finish. Your workspace was not touched.';
  assert.equal(friendlyUpdateError(stillRunning), 'Plainhand could not move the current app folder aside (is Plainhand still running?). Your current Plainhand was not changed.');
  assert.match(friendlyUpdateError('npm ERR! code ENOSPC\nnpm ERR! no space left on device\nnpm ci failed.'), /out of disk space/);
  assert.match(friendlyUpdateError("Error: EACCES: permission denied, rename '/home/x/.plainhand/app'\nThe installer did not finish."), /does not have permission/);
  assert.equal(friendlyUpdateError('The Node.js download did not match its checksum. Nothing was installed.\nThe installer did not finish.'), 'The Node.js download did not match its checksum. Nothing was installed.');
  assert.match(friendlyUpdateError('Another Plainhand install or update is already running (process 42). Wait for it to finish, then try again.'), /already running \(process 42\)/);
  // The generic connection message still covers real network failures.
  assert.match(friendlyUpdateError('git fetch failed: Could not resolve host: github.com'), /could not reach the internet/);
});

test('the update lock moves to the restart helper before the old server exits', { skip: process.platform === 'win32', timeout: 40000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-handoff-'));
  const app = await mkdtemp(path.join(os.tmpdir(), 'plainhand-handoff-app-'));
  // Stands in for the old server: the helper waits for it to exit.
  const oldServer = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  try {
    await new Promise(resolve => oldServer.once('spawn', resolve));
    await writeFile(path.join(app, 'plainhand-server.mjs'), 'process.exit(5);\n');
    const lock = acquireUpdateLock(root, { source: 'app' });
    const helperPid = await spawnRestartHelper({ appRoot: app, dataRoot: root, port: await freePort(), pid: oldServer.pid, lockToken: lock.token, expectedVersion: '1.4.1' });
    const record = readLockFile(updateLockPath(root));
    assert.equal(record.pid, helperPid, 'the helper owns the lock while the old server is still running');
    assert.equal(record.token, lock.token);
    assert.equal(record.phase, 'restart');
    assert.equal(alive(oldServer.pid), true);
    oldServer.kill('SIGKILL');
    // The helper (running its staged copy of update-lock.mjs) releases it when done.
    await waitFor('lock released by the helper', async () => !existsSync(updateLockPath(root)), 25000);
    const report = JSON.parse(readFileSync(path.join(root, 'data', 'plainhand', 'restart-error.json'), 'utf8'));
    assert.equal(report.kind, 'error');
    assert.equal(report.expectedVersion, '1.4.1');
  } finally {
    oldServer.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
    await rm(app, { recursive: true, force: true });
  }
});

test('the hardened log opener refuses a symlinked folder between the workspace and the log', { skip: process.platform === 'win32' }, async () => {
  const { openPrivateLog } = await import('../lib/plainhand-restart.mjs');
  const { closeSync, statSync, symlinkSync } = await import('node:fs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-log-'));
  try {
    const elsewhere = path.join(root, 'elsewhere');
    await mkdir(elsewhere);
    const data = path.join(root, 'ws');
    await mkdir(data);
    symlinkSync(elsewhere, path.join(data, 'data'));
    assert.throws(() => openPrivateLog(path.join(data, 'data', 'plainhand', 'server.log'), { root: data }), /symbolic link/);
    assert.equal(existsSync(path.join(elsewhere, 'plainhand')), false, 'nothing was created through the link');

    const clean = path.join(root, 'clean');
    const fd = openPrivateLog(path.join(clean, 'data', 'plainhand', 'server.log'), { root: clean });
    closeSync(fd);
    assert.equal(statSync(path.join(clean, 'data', 'plainhand', 'server.log')).mode & 0o777, 0o600);
    writeFileSync(path.join(clean, 'data', 'plainhand', 'server.log'), 'x');
  } finally { await rm(root, { recursive: true, force: true }); }
});
