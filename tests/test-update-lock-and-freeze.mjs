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
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPlainhand } from '../plainhand-server.mjs';
import { Workspace } from '../plainhand/store.mjs';
import { createLocalUpdater, friendlyUpdateError, runApplyProcess, spawnRestartHelper, stopProcessTree, UPDATE_STUCK_MESSAGE, UPDATE_STUCK_REBOOT_MESSAGE } from '../plainhand/local-update.mjs';
import { probeServer } from '../lib/plainhand-restart.mjs';
import { REMOTE_FILE, startAutoPublish } from '../plainhand/remote.mjs';
import { buildProblemReport } from '../plainhand/support-report.mjs';
import {
  acquireInstallLock, acquireLockFile, acquireUpdateLock, handoffUpdateLock, installLockPath, isUpdateLockActive, readLockFile, releaseLockFile, updateLockPath,
} from '../lib/update-lock.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { armDurableLock, assertSafeLockPath, disarmDurableLock, isLockStale, markLockStuck, processIdentity, processStartTime, currentBootId, setIdentityProbe } from '../lib/update-lock.mjs';
import { windowsTreeAlive } from '../plainhand/local-update.mjs';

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

// ── round 3 audit ────────────────────────────────────────────────

// A literal grandchild: ignores SIGTERM and appends a marker every 20 ms (paths from env).
const STUBBORN_GRANDCHILD = "const { appendFileSync, writeFileSync } = require('node:fs'); process.on('SIGTERM', () => {}); writeFileSync(process.env.GRANDCHILD_PID, String(process.pid)); setInterval(() => appendFileSync(process.env.MARKERS, 'x'), 20);";
// A literal updater: starts the grandchild in its own process group and exits at once.
const QUICK_EXIT_UPDATER = `
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
const stdio = process.env.GRANDCHILD_STDIO === 'inherit' ? 'inherit' : 'ignore';
spawn(process.execPath, ['-e', process.env.GRANDCHILD_SCRIPT], { stdio, env: process.env });
const deadline = Date.now() + 5000;
while (!existsSync(process.env.GRANDCHILD_PID) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
process.exit(0);
`;

for (const stdio of ['inherit', 'ignore']) {
  test(`a SIGTERM-ignoring grandchild is killed before the run settles, even after the updater exits (grandchild stdio ${stdio})`, { skip: process.platform === 'win32', timeout: 30000 }, async () => {
    const work = await mkdtemp(path.join(os.tmpdir(), 'plainhand-quiesce-'));
    try {
      const script = path.join(work, 'quick-exit.mjs');
      await writeFile(script, QUICK_EXIT_UPDATER);
      const markers = path.join(work, 'markers');
      const pidFile = path.join(work, 'grandchild.pid');
      await writeFile(markers, '');
      const env = { ...process.env, GRANDCHILD_SCRIPT: STUBBORN_GRANDCHILD, GRANDCHILD_PID: pidFile, MARKERS: markers, GRANDCHILD_STDIO: stdio };
      const started = Date.now();
      // inherit: the grandchild holds the output pipes, so only the timeout ends the run;
      // ignore: the updater "finishes", and the leftover grandchild is found and stopped.
      await assert.rejects(
        runApplyProcess({ appRoot: work, dataRoot: work, script, args: [], timeoutMs: stdio === 'inherit' ? 400 : 10_000, killGraceMs: 300, closeWaitMs: 5000, env }),
        stdio === 'inherit' ? /timed out/ : /without returning a status/,
      );
      const settledAfter = Date.now() - started;
      const grandchild = Number(readFileSync(pidFile, 'utf8'));
      assert.equal(alive(grandchild), false, 'the grandchild was gone before the run settled');
      assert.ok(settledAfter >= 300, 'the SIGTERM was ignored, so the run waited for the SIGKILL');
      const size = statSync(markers).size;
      assert.ok(size > 0, 'the grandchild did run');
      await sleep(200);
      assert.equal(statSync(markers).size, size, 'no marker was written after the run settled');
    } finally { await rm(work, { recursive: true, force: true }); }
  });
}

test('stopProcessTree reports a process group that will not die, and never gives up early because the direct child exited', async () => {
  const signals = [];
  let exited = false;
  const child = { pid: 424242, exitCode: null, signalCode: null, kill: () => { exited = true; } };
  const quiet = await stopProcessTree(child, {
    platform: 'linux', graceMs: 60, closeWaitMs: 120, pollMs: 10,
    childExited: () => exited,
    kill: (pid, signal) => { signals.push([pid, signal]); if (signal === 0) return true; },
  });
  assert.equal(quiet, false, 'a group still alive after SIGKILL is reported, not ignored');
  assert.ok(signals.some(([pid, signal]) => pid === -424242 && signal === 'SIGTERM'));
  assert.ok(signals.some(([pid, signal]) => pid === -424242 && signal === 'SIGKILL'), 'escalated to SIGKILL even though the direct child had exited');
});

test('a stuck update keeps the lock and the write freeze until Plainhand restarts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-stuck-'));
  try {
    const released = [];
    const updater = createLocalUpdater({
      appRoot: root, dataRoot: root,
      lock: { acquire: () => ({ token: 'held' }), release: token => released.push(token) },
      applyFn: async () => { throw Object.assign(new Error('The updater (pid 1) is still running after it was stopped.'), { code: 'UPDATE_STUCK' }); },
    });
    await updater.start();
    await updater.whenIdle();
    const status = updater.status();
    assert.equal(status.state, 'failed');
    assert.equal(status.stuck, true);
    assert.equal(status.error, UPDATE_STUCK_MESSAGE);
    assert.match(status.error, /restarted|open it again/);
    assert.deepEqual(released, [], 'the lock is not released');
    assert.equal(updater.isUpdating(), true, 'writes stay frozen');
    await assert.rejects(updater.start(), error => error.code === 'UPDATE_STUCK' && error.statusCode === 409);
  } finally { await rm(root, { recursive: true, force: true }); }
});

// Round 7 audit (Claude P2 #2): when the CLI updater itself reported stuck (its locks are
// kept on disk for this boot), quitting Plainhand does not lift the pause: the advice is to
// restart the computer.
test('a stuck CLI updater (boot-scoped locks) advises a computer restart', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-stuck-cli-'));
  try {
    const updater = createLocalUpdater({
      appRoot: root, dataRoot: root,
      lock: { acquire: () => ({ token: 'held' }), release: () => {} },
      applyFn: async () => { throw Object.assign(new Error('npm ci could not be confirmed stopped\nstuck: UPDATE_STUCK'), { code: 'UPDATE_STUCK', bootScoped: true }); },
    });
    await updater.start();
    await updater.whenIdle();
    const status = updater.status();
    assert.equal(status.stuck, true);
    assert.equal(status.error, UPDATE_STUCK_REBOOT_MESSAGE);
    assert.match(status.error, /Restart your computer/);
    assert.doesNotMatch(status.error, /Quit Plainhand/);
    await assert.rejects(updater.start(), error => error.code === 'UPDATE_STUCK' && /Restart your computer/.test(error.message));
    assert.equal(friendlyUpdateError('npm ci could not be confirmed stopped\nstuck: UPDATE_STUCK'), UPDATE_STUCK_REBOOT_MESSAGE);
    // The marker is what runApplyProcess turns into a boot-scoped stuck error.
    assert.match(await readFile(new URL('../plainhand/local-update.mjs', import.meta.url), 'utf8'), /code: 'UPDATE_STUCK', bootScoped: true/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

// Round 7 audit (Codex P1 #1): before npm ci starts, both locks are armed durable. Such a
// lock is held while its owner runs and, once the owner is gone, until the computer
// restarts, exactly like a stuck one, so a run that cannot write "stuck" (disk full) still
// keeps everything paused. Disarming makes it an ordinary lock again.
test('a lock armed durable outlives its owner until the computer restarts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-durable-lock-'));
  try {
    const held = acquireUpdateLock(root, { source: 'cli:apply' });
    const file = updateLockPath(root);
    assert.equal(armDurableLock(file, 'not-the-token'), false, 'only the holder can arm it');
    assert.equal(armDurableLock(file, held.token), true);
    const record = readLockFile(file);
    assert.equal(record.durable, true);
    assert.equal(record.token, held.token);
    assert.ok(Date.parse(record.durableAt) > 0);
    const dead = { alive: () => false, identity: () => ({}) };
    const boot = record.durableBootId || 'same';
    assert.equal(isLockStale(record, { alive: () => true, identity: () => ({}), bootId: () => boot }), false, 'owner running: held');
    assert.equal(isLockStale(record, { ...dead, bootId: () => boot }), false, 'owner gone, same boot: still held');
    assert.equal(isLockStale({ ...record, durableBootId: 'b1' }, { ...dead, bootId: () => 'b2' }), true, 'after a restart: stale');
    assert.equal(isLockStale({ ...record, durableBootId: undefined }, { ...dead, bootId: () => null }), false, 'boot unknown, recent: held');
    assert.equal(isLockStale({ ...record, durableBootId: undefined, durableAt: new Date(Date.now() - 25 * 60 * 60_000).toISOString() }, { ...dead, bootId: () => null }), true, 'boot unknown, over 24 hours: stale');
    // The lock file itself, with a dead owner: still active and refused to others.
    writeFileSync(file, JSON.stringify({ ...record, pid: 999_999_999 }) + '\n');
    assert.equal(isUpdateLockActive(file), true, 'a durable lock whose owner died is still active');
    assert.throws(() => acquireUpdateLock(root, { attempts: 2 }), error => error.code === 'UPDATE_LOCKED' && /Restart your computer/.test(error.message));
    writeFileSync(file, JSON.stringify(record) + '\n');
    assert.equal(disarmDurableLock(file, held.token), true);
    const plain = readLockFile(file);
    assert.equal(plain.durable, undefined);
    assert.equal(plain.durableAt, undefined);
    assert.equal(plain.token, held.token);
    writeFileSync(file, JSON.stringify({ ...plain, pid: 999_999_999 }) + '\n');
    assert.equal(isUpdateLockActive(file), false, 'disarmed, owner gone: stale as usual');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('friendlyUpdateError says honestly that the update timed out, and at which step', () => {
  const timedOut = friendlyUpdateError('The update timed out (last step: Updating required components…). Plainhand stopped waiting for it.');
  assert.doesNotMatch(timedOut, /internet|connection|was not changed/i);
  assert.match(timedOut, /took too long/);
  assert.match(timedOut, /Updating required components/);
  assert.match(timedOut, /next update finishes or undoes it/);
  assert.match(friendlyUpdateError('The update timed out. Plainhand stopped waiting for it.'), /took too long, so Plainhand stopped waiting for it and stopped/);
  assert.equal(friendlyUpdateError('The updater (pid 9) is still running after it was stopped.'), UPDATE_STUCK_MESSAGE);
  // A real connection failure still reads as one.
  assert.match(friendlyUpdateError('git fetch failed: Could not resolve host: github.com'), /could not reach the internet/);
});

test('the lock check fails closed: an unreadable fresh lock or a symlinked lock counts as active', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-lock-closed-'));
  try {
    const file = updateLockPath(root);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '');
    assert.equal(isUpdateLockActive(file, { ignoreRestart: true }), true, 'a fresh empty lock may be mid-write');
    const old = new Date(Date.now() - 60_000);
    await utimes(file, old, old);
    assert.equal(isUpdateLockActive(file), false, 'an empty lock past the grace period is abandoned');
    await rm(file);

    // A lock file that is a symbolic link is never read or written through.
    const elsewhere = path.join(root, 'elsewhere.lock');
    await writeFile(elsewhere, JSON.stringify({ pid: 999999, startedAt: new Date().toISOString(), token: 'x' }));
    await symlink(elsewhere, file);
    assert.equal(isUpdateLockActive(file), true);
    assert.throws(() => acquireUpdateLock(root), error => error.code === 'UNSAFE_LOCK_PATH');
    await rm(file);

    // Nor through a symbolically linked folder between the workspace and the lock.
    const other = await mkdtemp(path.join(os.tmpdir(), 'plainhand-lock-target-'));
    try {
      await rm(path.join(root, 'data'), { recursive: true, force: true });
      await symlink(other, path.join(root, 'data'));
      assert.throws(() => acquireUpdateLock(root), error => error.code === 'UNSAFE_LOCK_PATH');
      assert.equal(existsSync(path.join(other, 'plainhand', 'update.lock')), false, 'nothing was written through the link');
    } finally { await rm(other, { recursive: true, force: true }); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the install lock is shared by every workspace using the same app folder, and survives the app folder being swapped', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'plainhand-install-lock-'));
  try {
    const app = path.join(home, 'app');
    await mkdir(app, { recursive: true });
    assert.equal(installLockPath(app), path.join(home, '.app.update.lock'), 'beside the app folder, not inside it');
    const checkout = path.join(home, 'checkout');
    await mkdir(path.join(checkout, '.git'), { recursive: true });
    assert.equal(installLockPath(checkout), path.join(checkout, '.git', 'plainhand-install.lock'));

    // Two workspaces, one app: the second code switch waits for the first.
    const first = acquireInstallLock(app, { source: 'cli:apply' });
    acquireUpdateLock(path.join(home, 'workspace-a')).release();
    assert.throws(() => acquireInstallLock(app, { source: 'cli:apply' }), error => error.code === 'UPDATE_LOCKED');
    first.release();
    acquireInstallLock(app).release();
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('probeServer bounds the whole request, body included, and accepts only a real Plainhand health answer', async () => {
  let mode = 'slow-body';
  const server = http.createServer((req, res) => {
    if (mode === 'slow-body') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.flushHeaders();
      setTimeout(() => res.end(JSON.stringify({ ok: true, version: '9.9.9' })), 500);
    } else if (mode === 'impostor') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'fine' }));
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, app: 'plainhand', version: 'v1.4.2' }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const started = Date.now();
    const slow = await probeServer({ port, timeoutMs: 100 });
    const took = Date.now() - started;
    assert.equal(slow.ok, false, 'headers alone are not a healthy answer');
    assert.ok(took < 400, `the deadline covers the body too (took ${took} ms)`);
    mode = 'impostor';
    assert.equal((await probeServer({ port, timeoutMs: 1000 })).ok, false, 'a 200 that is not Plainhand is not healthy');
    mode = 'real';
    assert.deepEqual(await probeServer({ port, timeoutMs: 1000 }), { ok: true, version: '1.4.2' });
    assert.deepEqual(await probeServer(port, { timeoutMs: 1000 }), { ok: true, version: '1.4.2' }, 'the older call shape still works');
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
});

test('a CLI update freezes the running server at once and waits for its admitted writes (freeze-drain)', { timeout: 60000 }, async () => {
  const s = await startTestServer();
  try {
    await waitFor('local-api.json', async () => existsSync(path.join(s.root, 'data', 'plainhand', 'local-api.json')));
    const info = JSON.parse(await readFile(path.join(s.root, 'data', 'plainhand', 'local-api.json'), 'utf8'));
    const freeze = token => fetch(`${s.base}/api/internal/freeze-drain`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { 'x-plainhand-mcp-token': token } : {}) }, body: '{}' });
    assert.equal((await freeze(null)).status, 403);
    assert.equal((await freeze(s.app.token)).status, 403, 'the page session token is not enough');

    // The real CLI: it takes the locks, asks the server to freeze and drain, and only then
    // goes on (here it stops at once: an installer update needs the network).
    const appDir = await mkdtemp(path.join(os.tmpdir(), 'plainhand-drain-app-'));
    const gate = deferred();
    s.app.workspace.track(gate.promise);
    const cli = spawn(process.execPath, [path.join(ROOT, 'lib', 'plainhand-update.mjs'), 'apply', '--data-root', s.root, '--offline', '--json'], {
      env: { ...process.env, PLAINHAND_APP_ROOT: appDir, PLAINHAND_UPDATE_LOCK_TOKEN: '' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    cli.stderr.on('data', chunk => { stderr += chunk; });
    const exited = new Promise(resolve => cli.once('close', resolve));
    try {
      await waitFor('the CLI to take the lock', async () => isUpdateLockActive(updateLockPath(s.root)));
      await sleep(400);
      assert.equal(cli.exitCode, null, 'the CLI waits while an admitted write is still running');
      const before = await s.call('state');
      assert.equal((await s.call('profile', { profile: { ...before.body.profile, ...candidate }, revision: before.body.revision })).status, 409, 'new writes are refused at once');
      gate.resolve();
      assert.equal(await exited, 1);
      assert.match(stderr, /needs the network/);
    } finally {
      gate.resolve();
      if (cli.exitCode === null) cli.kill('SIGKILL');
      await rm(appDir, { recursive: true, force: true });
    }
    assert.equal(existsSync(updateLockPath(s.root)), false);
    const after = await s.call('state');
    assert.equal((await s.call('profile', { profile: { ...after.body.profile, ...candidate }, revision: after.body.revision })).status, 200, 'the freeze lifts with the lock');
    assert.equal(info.mcpToken.length > 0, true);
  } finally { await s.stop(); }
});

test('automatic publishing can be drained, and re-checks the freeze right before it publishes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-autopub-drain-'));
  try {
    const workspace = new Workspace(root);
    await workspace.write(REMOTE_FILE, JSON.stringify({ enabled: true, url: 'https://example.invalid' }));
    let frozen = false;
    let reads = 0;
    const gate = deferred();
    const entered = deferred();
    const read = workspace.read.bind(workspace);
    workspace.read = async (file, fallback) => {
      if (file === REMOTE_FILE && ++reads === 2) { entered.resolve(); await gate.promise; }
      return read(file, fallback);
    };
    const logs = [];
    const stop = await startAutoPublish({ workspace, intervalMs: 60_000, firstDelayMs: 5, isUpdateFrozen: () => frozen, log: line => logs.push(line) });
    try {
      assert.equal(typeof stop, 'function', 'still a stop function for existing callers');
      assert.equal(typeof stop.drain, 'function');
      await entered.promise; // a tick is running
      frozen = true; // an update starts mid-tick
      const drained = stop.drain().then(() => 'drained');
      assert.equal(await Promise.race([drained, sleep(80).then(() => 'waiting')]), 'waiting', 'drain waits for the running tick');
      gate.resolve();
      assert.equal(await drained, 'drained');
      assert.deepEqual(logs.filter(line => /Remote publish failed/.test(line)), [], 'the tick saw the freeze and did not publish');
      assert.equal(JSON.parse(await read(REMOTE_FILE)).lastError, undefined, 'nothing was saved during the freeze');
    } finally { stop(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

// ── round 4 audit ────────────────────────────────────────────────

test('assertSafeLockPath refuses a lock whose root itself is a symbolic link', { skip: process.platform === 'win32' }, async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'plainhand-root-link-'));
  try {
    const real = path.join(base, 'real');
    await mkdir(path.join(real, 'data', 'plainhand'), { recursive: true });
    const link = path.join(base, 'link');
    await symlink(real, link);
    assert.throws(() => assertSafeLockPath(updateLockPath(link), { root: link }), error => error.code === 'UNSAFE_LOCK_PATH');
    assert.throws(() => acquireUpdateLock(link), error => error.code === 'UNSAFE_LOCK_PATH', 'the update lock is not taken through a linked workspace');
    assert.equal(existsSync(updateLockPath(real)), false, 'nothing was written through the link');
    // The real folder (even under a system link such as macOS /var -> /private/var) is fine.
    assert.doesNotThrow(() => assertSafeLockPath(updateLockPath(real), { root: real }));
    const held = acquireUpdateLock(real);
    held.release();
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('a lock record without a usable pid ({}) is fail-closed for the grace period, then stale', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-empty-record-'));
  try {
    const file = updateLockPath(root);
    await mkdir(path.dirname(file), { recursive: true });
    for (const record of ['{}\n', '{"pid":"abc"}\n', '{"pid":-4}\n', '{"source":"cli"}\n']) {
      await writeFile(file, record);
      assert.equal(isUpdateLockActive(file), true, `a fresh ${record.trim()} counts as active`);
      assert.throws(() => acquireUpdateLock(root, { attempts: 2 }), error => error.code === 'UPDATE_LOCKED', `a fresh ${record.trim()} is not taken over`);
      const old = new Date(Date.now() - 60_000);
      await utimes(file, old, old);
      assert.equal(isUpdateLockActive(file), false, `an old ${record.trim()} is stale`);
      const lock = acquireUpdateLock(root);
      assert.equal(readLockFile(file).token, lock.token, 'an abandoned malformed lock is recovered');
      lock.release();
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a lock whose pid was reused (boot id or start time disagrees) is stale; the real owner keeps it however old', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-pid-reuse-'));
  try {
    const file = updateLockPath(root);
    await mkdir(path.dirname(file), { recursive: true });
    const old = new Date(Date.now() - 24 * 3600_000).toISOString();
    const identity = () => ({ bootId: 'boot-now', pidStart: '555' });
    const write = record => writeFileSync(file, JSON.stringify({ startedAt: old, source: 'cli', token: 't', ...record }) + '\n');
    // Injected identity: deterministic on every platform.
    write({ pid: 1, bootId: 'boot-before-reboot', pidStart: '555' });
    assert.equal(isUpdateLockActive(file, { identity }), false, 'another boot: the pid was reused');
    write({ pid: 1, bootId: 'boot-now', pidStart: '111' });
    assert.equal(isUpdateLockActive(file, { identity }), false, 'another start time: the pid was reused');
    const taken = acquireUpdateLock(root, { identity });
    assert.equal(readLockFile(file).token, taken.token, 'the reused-pid lock was recovered');
    taken.release();
    write({ pid: 1, bootId: 'boot-now', pidStart: '555' });
    assert.equal(isUpdateLockActive(file, { identity }), true, 'the matching owner keeps its old lock');
    assert.throws(() => acquireUpdateLock(root, { identity, attempts: 2 }), error => error.code === 'UPDATE_LOCKED');
    write({ pid: 1 });
    assert.equal(isUpdateLockActive(file, { identity }), true, 'a record without identity (older Plainhand) relies on the pid alone');
    write({ pid: 1, bootId: 'boot-before-reboot' });
    assert.equal(isUpdateLockActive(file, { identity: () => ({}) }), true, 'nothing to compare on this platform: the pid alone decides');

    // The real identity of this process, where the platform reports one.
    if (processStartTime(process.pid) || currentBootId()) {
      const mine = processIdentity(process.pid);
      write({ pid: process.pid, ...mine });
      assert.equal(isUpdateLockActive(file), true, 'this live process with its own identity holds the lock');
      write({ pid: process.pid, ...(mine.bootId ? { bootId: `${mine.bootId}-old` } : {}), ...(mine.pidStart ? { pidStart: `${mine.pidStart}9` } : {}) });
      assert.equal(isUpdateLockActive(file), false, 'the same pid with another identity is a reused pid');
      rmSync(file);
      const lock = acquireUpdateLock(root);
      const record = readLockFile(file);
      if (mine.bootId) assert.equal(record.bootId, mine.bootId, 'the record carries the boot id');
      if (mine.pidStart) assert.equal(record.pidStart, mine.pidStart, 'the record carries the owner start time');
      lock.release();
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('probeServer accepts only a release version, and falls back to the page only when the health route is missing', async () => {
  let mode = 'blank';
  const server = http.createServer((req, res) => {
    const send = (status, body, type = 'application/json') => { res.writeHead(status, { 'Content-Type': type }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    if (req.url === '/api/extension/health') {
      if (mode === 'blank') return send(200, { ok: true, version: '' });
      if (mode === 'unrelated') return send(200, { ok: true, version: 'unrelated' });
      if (mode === 'prerelease') return send(200, { ok: true, app: 'plainhand', version: 'v1.5.0-rc.1' });
      if (mode === 'unknown') return send(200, { ok: true, app: 'plainhand', version: 'unknown' });
      if (mode === 'server-error') return send(500, { error: 'x' });
      return send(404, { error: 'Not found.' });
    }
    return send(200, '<html><meta name="plainhand-session" content="x"></html>', 'text/html');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const probe = () => probeServer({ port, timeoutMs: 1000 });
    mode = 'blank';
    assert.equal((await probe()).ok, false, '{ ok: true, version: "" } is not a Plainhand answer');
    mode = 'unrelated';
    assert.equal((await probe()).ok, false, '{ ok: true, version: "unrelated" } is not a Plainhand answer');
    mode = 'prerelease';
    assert.deepEqual(await probe(), { ok: true, version: '1.5.0-rc.1' });
    mode = 'unknown';
    assert.deepEqual(await probe(), { ok: true, version: null }, 'a Plainhand without a VERSION file says so explicitly');
    mode = 'server-error';
    assert.equal((await probe()).ok, false, 'a failing health route is not replaced by the page check');
    mode = 'legacy';
    assert.deepEqual(await probe(), { ok: true, version: null }, 'an older Plainhand without the health route is recognised by its page');
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
});

test('stopProcessTree on Windows trusts only a confirmed stop: taskkill 128 needs the tree checked', async () => {
  const child = { pid: 4242, exitCode: 0, signalCode: null, kill: () => {} };
  const base = { platform: 'win32', graceMs: 40, closeWaitMs: 80, pollMs: 10, childExited: () => true };
  const calls = [];
  const taskkill = status => args => { calls.push(args); return { status }; };
  assert.equal(await stopProcessTree(child, { ...base, taskkill: taskkill(0), treeAlive: () => false }), true, 'taskkill /T /F succeeded, the child is gone and nothing is left');
  assert.equal(await stopProcessTree(child, { ...base, taskkill: taskkill(0), treeAlive: () => null }), false, 'even after taskkill 0, a tree that cannot be checked is not called stopped');
  assert.equal(await stopProcessTree(child, { ...base, taskkill: taskkill(0), treeAlive: () => [7171] }), false, 'taskkill 0 never reaches an orphan whose parent exited first');
  assert.equal(await stopProcessTree(child, { ...base, taskkill: taskkill(128), treeAlive: () => [5151] }), false, 'a descendant that stays alive keeps the update stuck');
  assert.ok(calls.some(args => args[1] === '5151'), 'the descendant found was killed too');
  assert.equal(await stopProcessTree(child, { ...base, taskkill: taskkill(128), treeAlive: () => null }), false, 'a tree that cannot be checked is not called stopped');
  assert.equal(await stopProcessTree(child, { ...base, taskkill: taskkill(1), treeAlive: () => null }), false, 'a failed taskkill without a check is not called stopped');
  let checks = 0;
  assert.equal(await stopProcessTree(child, { ...base, taskkill: taskkill(128), treeAlive: () => (++checks < 3 ? [5151] : false) }), true, 'stopped once the descendants are confirmed gone');
  assert.equal(await stopProcessTree({ ...child, exitCode: null }, { ...base, childExited: () => false, taskkill: taskkill(0), treeAlive: () => false }), false, 'a direct child still running is not stopped');

  // The tree lookup itself: descendants of the root, started after it.
  const rows = [
    { ProcessId: 10, ParentProcessId: 1, Created: 100 },
    { ProcessId: 20, ParentProcessId: 4242, Created: 300 },
    { ProcessId: 30, ParentProcessId: 20, Created: 400 },
    { ProcessId: 40, ParentProcessId: 4242, Created: 50 },
  ];
  assert.deepEqual(windowsTreeAlive(4242, { exec: () => JSON.stringify([...rows, { ProcessId: 4242, ParentProcessId: 1, Created: 200 }]) }), [4242, 20, 30], 'a process older than the root, merely naming a parent with the same pid, is not part of the tree');
  // With the root gone its start time is unknown: everything naming it counts (fail closed),
  // but only as possibly the updater's: waited for, never killed.
  const orphans = windowsTreeAlive(4242, { exec: () => JSON.stringify(rows) });
  assert.deepEqual([...orphans], [20, 30, 40], 'orphans still naming the exited root as parent are found');
  assert.deepEqual([...orphans.unowned], [20, 30, 40], 'and none of them is proven to be the updater\'s');
  assert.equal(windowsTreeAlive(4242, { exec: () => JSON.stringify([rows[0]]) }), false);
  assert.equal(windowsTreeAlive(4242, { exec: () => null }), null, 'no answer: unknown');
  assert.equal(windowsTreeAlive(4242, { exec: () => 'not json' }), null);
});

// Round 5 audit (Codex P1 #5): the updater (4242) and an intermediate npm (5000) both
// exited; their descendant (6000) still runs and names the dead 5000 as its parent. No
// walk from the root reaches it, so a process started since the launch whose parent is
// gone counts as possibly the updater's: the stop is not confirmed, and the update stays
// stuck with the lock and the write freeze.
test('Windows: an orphan whose intermediate parent exited keeps the updater stuck, and is never killed blindly', async () => {
  const { epochMsToFileTime } = await import('../plainhand/local-update.mjs');
  const launchedAt = Date.parse('2026-12-10T10:00:00Z');
  const at = ms => epochMsToFileTime(launchedAt + ms);
  const system = [
    { ProcessId: 0, ParentProcessId: 0, Created: null },
    { ProcessId: 4, ParentProcessId: 0, Created: at(-86_400_000) },
    { ProcessId: 700, ParentProcessId: 600, Created: at(-86_400_000) }, // an old orphan: explorer whose launcher is gone
    { ProcessId: 900, ParentProcessId: 700, Created: at(-60_000) },
    { ProcessId: 1234, ParentProcessId: 900, Created: at(-30_000) }, // the Plainhand server asking
  ];
  const survivor = { ProcessId: 6000, ParentProcessId: 5000, Created: at(4_000) };
  const grandchild = { ProcessId: 6100, ParentProcessId: 6000, Created: at(5_000) };
  const snapshot = rows => () => JSON.stringify(rows);

  const found = windowsTreeAlive(4242, { exec: snapshot([...system, survivor, grandchild]), since: launchedAt, self: 1234 });
  assert.deepEqual([...found], [6000, 6100], 'the orphan and what it started are found');
  assert.deepEqual(found.unowned, [6000, 6100], 'and marked as not proven to be ours');
  assert.equal(windowsTreeAlive(4242, { exec: snapshot(system), since: launchedAt, self: 1234 }), false, 'orphans older than the launch are not counted');
  assert.deepEqual([...windowsTreeAlive(4242, { exec: snapshot([...system, { ...survivor, Created: null }]), since: launchedAt, self: 1234 })], [6000], 'no creation time: counted (fail closed)');
  assert.deepEqual([...windowsTreeAlive(4242, { exec: snapshot([...system, { ProcessId: 4242, ParentProcessId: 1234, Created: at(0) }, survivor]), since: launchedAt, self: 1234 })], [4242, 6000], 'the root alive is found with the orphan');

  // stopProcessTree with that snapshot: taskkill 128 (the updater had exited), and the
  // child is gone, yet the stop is not confirmed.
  const child = { pid: 4242, exitCode: 1, signalCode: null, kill: () => {} };
  const calls = [];
  const taskkill = status => args => { calls.push(args); return { status }; };
  const treeAlive = (pid, options) => windowsTreeAlive(pid, { ...options, exec: snapshot([...system, survivor, grandchild]), self: 1234 });
  const base = { platform: 'win32', graceMs: 40, closeWaitMs: 80, pollMs: 10, childExited: () => true, since: launchedAt, treeAlive };
  for (const status of [128, 0, 1]) {
    calls.length = 0;
    assert.equal(await stopProcessTree(child, { ...base, taskkill: taskkill(status) }), false, `taskkill ${status}: the surviving orphan keeps the update stuck`);
    assert.deepEqual(calls.map(args => args[1]), [], `taskkill ${status}: neither the exited updater's pid nor a process that may not be the updater's is ever killed`);
  }
  // Once it is gone, the stop is confirmed.
  assert.equal(await stopProcessTree(child, { ...base, taskkill: taskkill(128), treeAlive: (pid, options) => windowsTreeAlive(pid, { ...options, exec: snapshot(system), self: 1234 }) }), true);

  // The in-app updater gives the check its launch time, so its orphans are looked for.
  assert.match(await readFile(new URL('../plainhand/local-update.mjs', import.meta.url), 'utf8'), /stopProcessTree\(child, \{ platform, graceMs: killGraceMs, closeWaitMs, childExited, since: launchedAt, treeAlive, taskkill \}\)/, 'runApplyProcess passes its launch time');
});

// A literal updater: prints its status, starts a grandchild that keeps stdout/stderr open,
// and exits 0.
const FINISHED_UPDATER = `
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
spawn(process.execPath, ['-e', process.env.GRANDCHILD_SCRIPT], { stdio: 'inherit', env: process.env });
const deadline = Date.now() + 5000;
while (!existsSync(process.env.GRANDCHILD_PID) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
process.stdout.write(JSON.stringify({ status: 'updated', version: '9.9.9' }) + '\\n');
process.exit(0);
`;
test('an update that exits 0 while something it started holds its output open finishes as a success, after that leftover is stopped', { skip: process.platform === 'win32', timeout: 30000 }, async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), 'plainhand-exit0-'));
  try {
    const script = path.join(work, 'finished.mjs');
    await writeFile(script, FINISHED_UPDATER);
    const markers = path.join(work, 'markers');
    const pidFile = path.join(work, 'grandchild.pid');
    await writeFile(markers, '');
    const env = { ...process.env, GRANDCHILD_SCRIPT: STUBBORN_GRANDCHILD, GRANDCHILD_PID: pidFile, MARKERS: markers };
    const started = Date.now();
    const result = await runApplyProcess({ appRoot: work, dataRoot: work, script, args: [], timeoutMs: 20_000, killGraceMs: 300, closeWaitMs: 5000, exitStdioWaitMs: 300, env });
    assert.deepEqual(result, { status: 'updated', version: '9.9.9' }, 'a completed update is not reported as a timeout');
    assert.ok(Date.now() - started < 15_000, 'it did not wait for the overall timeout');
    const grandchild = Number(readFileSync(pidFile, 'utf8'));
    assert.equal(alive(grandchild), false, 'the leftover was stopped before the run settled');
    const size = statSync(markers).size;
    await sleep(200);
    assert.equal(statSync(markers).size, size, 'no marker was written after the run settled');
  } finally { await rm(work, { recursive: true, force: true }); }
});

test('the in-app updater waits for an automatic publish already under way before it starts', { timeout: 30000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-inapp-autopub-'));
  const order = [];
  let app = null;
  // The publish timers are unref'd; keep the test's event loop alive while it waits.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await new Workspace(root).write(REMOTE_FILE, JSON.stringify({ enabled: true, url: 'https://example.invalid' }));
    app = await createPlainhand({
      root, providers: fixtureProviders, workflowOptions: { agent: fixtureAgent },
      startFeatures: true, features: [], autoPublishOptions: { firstDelayMs: 300, intervalMs: 60_000, log: () => {} },
      localUpdateOptions: { lock: null, applyFn: async () => { order.push('apply'); return { status: 'current' }; } },
    });
    const gate = deferred();
    const entered = deferred();
    const read = app.workspace.read.bind(app.workspace);
    app.workspace.read = async (file, fallback) => {
      if (file === REMOTE_FILE && !order.includes('tick')) { order.push('tick'); entered.resolve(); await gate.promise; order.push('tick:end'); }
      return read(file, fallback);
    };
    await entered.promise; // an automatic publish tick is running
    await app.localUpdater.start();
    await sleep(100);
    assert.deepEqual(order, ['tick'], 'the updater has not started while the publish runs');
    gate.resolve();
    await app.localUpdater.whenIdle();
    assert.deepEqual(order, ['tick', 'tick:end', 'apply']);
  } finally {
    clearInterval(keepAlive);
    await app?.close?.();
    await rm(root, { recursive: true, force: true });
  }
});

// ── round 5 audit (Claude P2-2) ──────────────────────────────────

// local-api.json names the server's boot id and start time, so a note whose pid was
// reused (after a restart, or by another program) is never taken for a live server.
test('local-api.json records the server boot id and start time', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-local-api-id-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const file = path.join(root, 'data', 'plainhand', 'local-api.json');
    let info = null;
    for (let i = 0; i < 100 && !info; i++) {
      try { info = JSON.parse(readFileSync(file, 'utf8')); } catch { await new Promise(resolve => setTimeout(resolve, 20)); }
    }
    assert.ok(info, 'the note was written');
    assert.equal(info.pid, process.pid);
    assert.equal(info.port, app.server.address().port);
    const identity = processIdentity(process.pid);
    assert.equal(info.bootId, identity.bootId, 'boot id, where the platform reports one');
    assert.equal(info.pidStart, identity.pidStart, 'process start time, where the platform reports one');
    if (process.platform === 'linux') assert.ok(info.bootId && info.pidStart, 'Linux reports both');
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

// plainhand stop with a note left by a server that is gone: the pid is now another
// program's (pid 1 here, with a different boot id or start time), or nothing listens on
// its port. The note is removed, nothing is signalled, and the person is told plainly.
const LAUNCHER = fileURLToPath(new URL('../bin/plainhand.mjs', import.meta.url));
test('plainhand stop removes a stale local-api.json (reused pid, other boot, nothing listening) and signals nothing', { skip: process.platform === 'win32', timeout: 60000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-stop-stale-'));
  const file = path.join(root, 'data', 'plainhand', 'local-api.json');
  await mkdir(path.dirname(file), { recursive: true });
  // A port with nothing listening on it.
  const closedPort = await new Promise(resolve => { const probe = net.createServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
  const own = processIdentity(process.pid);
  const stop = () => spawnSync(process.execPath, [LAUNCHER, 'stop', '--data-root', root], { encoding: 'utf8', timeout: 30000, env: { ...process.env, PLAINHAND_DEFAULT_BACKGROUND: '' } });
  try {
    const cases = [
      ['a pid reused after a restart', { pid: 1, bootId: 'an-earlier-boot', pidStart: '1', port: closedPort, mcpToken: 't' }],
      ['a pid reused by another program', { pid: 1, ...(own.bootId ? { bootId: own.bootId } : {}), pidStart: 'not-its-start', port: closedPort, mcpToken: 't' }],
      ['a dead pid', { pid: 2 ** 22 + 7, port: closedPort, mcpToken: 't' }],
      ['this live pid, but nothing on its port', { pid: process.pid, ...own, port: closedPort, mcpToken: 't' }],
      ['an unreadable note', null],
    ];
    for (const [label, info] of cases) {
      writeFileSync(file, info ? JSON.stringify(info) : '{not json');
      const result = stop();
      assert.equal(result.status, 0, `${label}: ${result.stdout}${result.stderr}`);
      assert.match(result.stdout, /Plainhand is not running in the background/, label);
      assert.equal(existsSync(file), false, `${label}: the stale note was removed`);
    }
    // A live pid with its own identity, on a port something still listens on, cannot be
    // proven stale (a slow server looks the same): its note is kept.
    const other = http.createServer((req, res) => res.end('hello'));
    await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, ...own, port: other.address().port, mcpToken: 't' }));
      const result = stop();
      assert.equal(result.status, 0);
      assert.equal(existsSync(file), true, 'a note whose process and port are both alive is not removed');
    } finally { other.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

// ── round 6 audit ────────────────────────────────────────────────

// Codex P1 #3 + Claude P2-1: the updater (1000) started npm (1100), which started node
// (1200); 1000 and 1100 exited, and an unrelated program started later was given pid 1100.
// 1200 still names 1100 as its parent, but that process is newer than 1200, so it cannot
// be its parent: 1200 is an orphan of the update and keeps the stop unconfirmed.
test('Windows: a dead intermediate parent whose pid was reused does not hide a surviving grandchild', async () => {
  const { epochMsToFileTime } = await import('../plainhand/local-update.mjs');
  const launchedAt = Date.parse('2026-12-10T10:00:00Z');
  const at = ms => epochMsToFileTime(launchedAt + ms);
  const system = [
    { ProcessId: 4, ParentProcessId: 0, Created: at(-86_400_000) },
    { ProcessId: 600, ParentProcessId: 4, Created: at(-86_400_000) },
    { ProcessId: 1234, ParentProcessId: 600, Created: at(-30_000) }, // the server asking
  ];
  const reusedParent = { ProcessId: 1100, ParentProcessId: 600, Created: at(9_000) };
  const grandchild = { ProcessId: 1200, ParentProcessId: 1100, Created: at(2_000) };
  const snapshot = rows => () => JSON.stringify(rows);
  for (const childExited of [true, false]) {
    const found = windowsTreeAlive(1000, { exec: snapshot([...system, reusedParent, grandchild]), since: launchedAt, self: 1234, childExited });
    assert.ok(Array.isArray(found) && found.includes(1200), `childExited ${childExited}: the orphaned grandchild is found`);
    assert.ok(!found.includes(1100), 'the newer process that took the dead parent\'s pid is not counted');
    assert.ok(found.unowned.includes(1200), 'and the orphan is waited for, never killed blindly');
  }
  // A parent that really is older than its child is still its parent.
  assert.equal(windowsTreeAlive(1000, { exec: snapshot([...system, { ...reusedParent, Created: at(1_000) }, grandchild]), since: launchedAt, self: 1234, childExited: true }), false);

  const child = { pid: 1000, exitCode: 0, signalCode: null, kill: () => {} };
  const calls = [];
  const treeAlive = (pid, options) => windowsTreeAlive(pid, { ...options, exec: snapshot([...system, reusedParent, grandchild]), self: 1234 });
  assert.equal(await stopProcessTree(child, { platform: 'win32', graceMs: 40, closeWaitMs: 80, pollMs: 10, childExited: () => true, since: launchedAt, treeAlive, taskkill: args => { calls.push(args); return { status: 128 }; } }), false, 'the stop is not confirmed while the grandchild runs');
  assert.deepEqual(calls, [], 'nothing was killed: not the exited updater\'s pid, not the possible orphan');
});

// Claude P2-4: once the updater exited, its pid may already belong to another program.
// taskkill is never run on it or on its children. Round 7 audit (Codex P1 #3, Claude
// nit): once the updater exited, a process naming its pid is never killed either, since
// that pid may have been reused in between; the updater's own child (created before the
// newcomer) is waited for as possibly the updater's, and the newcomer's children (created
// after it) have a running parent and are not counted at all.
test('Windows: after the updater exits, a process that reused its pid is never killed', async () => {
  const { epochMsToFileTime } = await import('../plainhand/local-update.mjs');
  const launchedAt = Date.parse('2026-12-10T10:00:00Z');
  const at = ms => epochMsToFileTime(launchedAt + ms);
  const system = [{ ProcessId: 4, ParentProcessId: 0, Created: at(-86_400_000) }, { ProcessId: 1234, ParentProcessId: 4, Created: at(-30_000) }];
  const reuser = { ProcessId: 4242, ParentProcessId: 1234, Created: at(20_000) };
  const reusersChild = { ProcessId: 4300, ParentProcessId: 4242, Created: at(21_000) };
  const ours = { ProcessId: 5000, ParentProcessId: 4242, Created: at(3_000) };
  let rows = [...system, reuser, reusersChild, ours];
  const exec = () => JSON.stringify(rows);
  const found = windowsTreeAlive(4242, { exec, since: launchedAt, self: 1234, childExited: true });
  assert.ok(!found.includes(4242), 'the reused root pid is never reported');
  assert.ok(!found.includes(4300), 'the newcomer\'s own child has a running parent: not an orphan of the updater');
  assert.ok(found.includes(5000), 'the updater\'s own child, created before the newcomer, is found');
  assert.ok(found.unowned.includes(5000), 'but only waited for: its parent pid may have been reused in between');

  const calls = [];
  const child = { pid: 4242, exitCode: 0, signalCode: null, kill: () => { throw new Error('the exited child is never signalled'); } };
  const stopped = stopProcessTree(child, {
    platform: 'win32', graceMs: 200, closeWaitMs: 400, pollMs: 10, childExited: () => true, since: launchedAt,
    treeAlive: (pid, options) => windowsTreeAlive(pid, { ...options, exec, self: 1234 }),
    taskkill: args => { calls.push(args[1]); return { status: 0 }; },
  });
  assert.equal(await stopped, false, 'the possible orphan keeps the stop unconfirmed');
  assert.deepEqual(calls, [], 'taskkill was never run: not on the reused root pid, its child, or the possible orphan');
  // Once it is gone, the stop is confirmed without killing anything.
  rows = [...system, reuser, reusersChild];
  assert.equal(await stopProcessTree(child, { platform: 'win32', graceMs: 40, closeWaitMs: 80, pollMs: 10, childExited: () => true, since: launchedAt, treeAlive: (pid, options) => windowsTreeAlive(pid, { ...options, exec, self: 1234 }), taskkill: args => { calls.push(args[1]); return { status: 0 }; } }), true);
  assert.deepEqual(calls, []);
});

// Round 7 audit (Codex P1 #3, repro A): a process born 500 ms before the updater was
// launched that names the updater's numeric pid as its parent is the child of an earlier
// holder of that pid. It is never owned and never killed, and is not counted as an orphan.
test('Windows: a process born before the updater launched is never treated as its child', async () => {
  const { epochMsToFileTime } = await import('../plainhand/local-update.mjs');
  const launchedAt = Date.parse('2026-12-10T10:00:00Z');
  const at = ms => epochMsToFileTime(launchedAt + ms);
  const system = [{ ProcessId: 4, ParentProcessId: 0, Created: at(-86_400_000) }, { ProcessId: 1234, ParentProcessId: 4, Created: at(-30_000) }];
  const older = { ProcessId: 7000, ParentProcessId: 4242, Created: at(-500) };
  const olderChild = { ProcessId: 7100, ParentProcessId: 7000, Created: at(-400) };
  const root = { ProcessId: 4242, ParentProcessId: 1234, Created: at(5) };
  const exec = rows => () => JSON.stringify(rows);
  for (const childExited of [true, false]) {
    const rows = childExited ? [...system, older, olderChild] : [...system, root, older, olderChild];
    const found = windowsTreeAlive(4242, { exec: exec(rows), since: launchedAt, self: 1234, childExited });
    const listed = found === false ? [] : [...found];
    assert.ok(!listed.includes(7000) && !listed.includes(7100), `childExited ${childExited}: the older process is not part of the tree (${listed})`);
  }
  const calls = [];
  const child = { pid: 4242, exitCode: 0, signalCode: null, kill: () => {} };
  assert.equal(await stopProcessTree(child, {
    platform: 'win32', graceMs: 40, closeWaitMs: 80, pollMs: 10, childExited: () => true, since: launchedAt,
    treeAlive: (pid, options) => windowsTreeAlive(pid, { ...options, exec: exec([...system, older, olderChild]), self: 1234 }),
    taskkill: args => { calls.push(args[1]); return { status: 128 }; },
  }), true, 'nothing of the updater\'s is left');
  assert.deepEqual(calls, [], 'taskkill was never run on the older process');
});

// Round 7 audit (Codex P1 #3, repro B): a process born after the updater exited names its
// pid as parent, and the newcomer that reused that pid has exited too. It cannot be proven
// either way: it keeps the update stuck, and taskkill is never run on it.
test('Windows: a child of an exited newcomer under the updater\'s pid is waited for, never killed', async () => {
  const { epochMsToFileTime } = await import('../plainhand/local-update.mjs');
  const launchedAt = Date.parse('2026-12-10T10:00:00Z');
  const exitedAt = 10_000;
  const at = ms => epochMsToFileTime(launchedAt + ms);
  const system = [{ ProcessId: 4, ParentProcessId: 0, Created: at(-86_400_000) }, { ProcessId: 1234, ParentProcessId: 4, Created: at(-30_000) }];
  const late = { ProcessId: 8000, ParentProcessId: 4242, Created: at(exitedAt + 500) };
  const exec = () => JSON.stringify([...system, late]);
  const found = windowsTreeAlive(4242, { exec, since: launchedAt, self: 1234, childExited: true });
  assert.deepEqual([...found], [8000]);
  assert.deepEqual([...found.unowned], [8000], 'not proven to be the updater\'s');
  const calls = [];
  const child = { pid: 4242, exitCode: 0, signalCode: null, kill: () => {} };
  assert.equal(await stopProcessTree(child, {
    platform: 'win32', graceMs: 40, closeWaitMs: 80, pollMs: 10, childExited: () => true, since: launchedAt,
    treeAlive: (pid, options) => windowsTreeAlive(pid, { ...options, exec, self: 1234 }),
    taskkill: args => { calls.push(args[1]); return { status: 128 }; },
  }), false, 'the update stays stuck');
  assert.deepEqual(calls, [], 'taskkill was never run on it');
});

// While the updater runs, only what it started (through running parents, created after
// the launch) may be killed.
test('Windows: with the updater still running, its live descendants are owned', () => {
  const launchedAt = Date.parse('2026-12-10T10:00:00Z');
  const at = ms => (launchedAt + ms + 11_644_473_600_000) * 10_000;
  const rows = [
    { ProcessId: 1234, ParentProcessId: 4, Created: at(-30_000) },
    { ProcessId: 4242, ParentProcessId: 1234, Created: at(5) },
    { ProcessId: 5000, ParentProcessId: 4242, Created: at(100) },
    { ProcessId: 5100, ParentProcessId: 5000, Created: at(200) },
    { ProcessId: 5200, ParentProcessId: 4242, Created: null },
  ];
  const found = windowsTreeAlive(4242, { exec: () => JSON.stringify(rows), since: launchedAt, self: 1234 });
  assert.deepEqual([...found], [4242, 5000, 5200, 5100]);
  assert.deepEqual([...found.unowned], [5200], 'one without a creation time is not proven: waited for, not killed');
});

// Codex P1 #3: on Windows a descendant with its own output handles does not hold the
// updater's pipes open, so a clean exit 0 used to be reported as success at once. Every
// Windows exit is now checked with a snapshot; a survivor that does not go makes the run
// stuck, keeping the lock and the write freeze.
const EXIT0_WITH_DESCENDANT = `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const survivor = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });
writeFileSync(process.env.SURVIVOR_PID, String(survivor.pid));
survivor.unref();
process.stdout.write(JSON.stringify({ status: 'updated', version: '9.9.9' }) + '\\n');
process.exit(0);
`;
test('Windows: an updater that exits 0 while a descendant with its own output survives makes the update stuck', { skip: process.platform === 'win32', timeout: 30000 }, async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), 'plainhand-win-exit0-'));
  let survivor = 0;
  try {
    const script = path.join(work, 'updater.mjs');
    await writeFile(script, EXIT0_WITH_DESCENDANT);
    const pidFile = path.join(work, 'survivor.pid');
    const snapshots = [];
    const kills = [];
    let unreadable = 0;
    // A snapshot that lists the survivor (parent gone, started after the launch) while
    // it is alive. Its pid comes from the file the updater wrote.
    const treeAlive = (pid, options) => {
      snapshots.push(options);
      try { survivor = Number(readFileSync(pidFile, 'utf8')); } catch { unreadable++; return null; }
      if (!alive(survivor)) return false;
      const found = [survivor];
      Object.defineProperty(found, 'unowned', { value: [survivor] });
      return found;
    };
    const runner = options => runApplyProcess({ ...options, script, args: [], env: { ...process.env, SURVIVOR_PID: pidFile }, platform: 'win32', killGraceMs: 100, closeWaitMs: 300, exitStdioWaitMs: 200, treeAlive, taskkill: args => { kills.push(args); return { status: 0 }; } });
    const released = [];
    const updater = createLocalUpdater({
      appRoot: work, dataRoot: work, applyFn: runner, restartFn: async () => {}, restartDelayMs: 0,
      lock: { acquire: () => ({ token: 'tok' }), release: token => released.push(token) },
    });
    await updater.start();
    await updater.whenIdle();
    const status = updater.status();
    assert.equal(status.state, 'failed', JSON.stringify(status));
    assert.equal(status.stuck, true, 'the update is stuck, not a success');
    assert.equal(unreadable, 0, 'the survivor itself kept it stuck, not an unreadable snapshot');
    assert.equal(updater.isUpdating(), true, 'writes stay frozen');
    assert.deepEqual(released, [], 'the lock is kept');
    assert.ok(snapshots.length >= 1 && snapshots.every(options => options.childExited === true && Number(options.since) > 0), 'the exit was checked with the launch time, as an exited child');
    assert.deepEqual(kills, [], 'neither the exited updater\'s pid nor the possible orphan was killed');

    // Once the survivor is gone, a clean exit is a success again.
    assert.ok(survivor > 0, 'the survivor started');
    process.kill(survivor, 'SIGKILL');
    await waitFor('the survivor to go', async () => !alive(survivor));
    snapshots.length = 0;
    const ok = await runApplyProcess({ appRoot: work, dataRoot: work, script: path.join(work, 'quiet.mjs'), args: [], platform: 'win32', killGraceMs: 100, closeWaitMs: 300, treeAlive: () => false, taskkill: () => ({ status: 0 }) })
      .catch(error => error);
    assert.ok(ok instanceof Error, 'a missing script is an error, not stuck');
    assert.notEqual(ok.code, 'UPDATE_STUCK');
  } finally {
    if (survivor > 0 && alive(survivor)) process.kill(survivor, 'SIGKILL');
    await rm(work, { recursive: true, force: true });
  }
});

// Codex P2 #2: Windows locks and local-api.json now carry the owner's creation time; a
// live pid whose creation time differs is someone else (stale). A stuck lock outlives its
// owner until the boot changes.
test('Windows: lock pidStart comes from the process creation time, and a mismatch is stale', () => {
  const answers = { boot: '2026-12-10T08:00:00.0000000Z', process: '2026-12-10T09:00:00.0000000Z' };
  const queries = [];
  setIdentityProbe({ platform: 'win32', windowsQuery: (kind, pid) => { queries.push([kind, pid]); return answers[kind]; } });
  try {
    const identity = processIdentity(4321);
    assert.deepEqual(identity, { bootId: `boottime-${answers.boot}`, pidStart: answers.process });
    assert.ok(queries.some(([kind, pid]) => kind === 'process' && pid === 4321));
    const holder = { pid: 4321, token: 't', ...identity };
    assert.equal(isLockStale(holder, { alive: () => true }), false, 'same creation time: the owner');
    answers.process = '2026-12-10T09:30:00.0000000Z';
    setIdentityProbe({ platform: 'win32', windowsQuery: kind => answers[kind] });
    assert.equal(isLockStale(holder, { alive: () => true }), true, 'another creation time: a reused pid, stale');
    setIdentityProbe({ platform: 'win32', windowsQuery: () => null });
    assert.equal(isLockStale(holder, { alive: () => true }), false, 'no answer: never stale on that alone');
    setIdentityProbe({ platform: 'win32', windowsQuery: () => 'garbage' });
    assert.equal(processStartTime(4321), null, 'an unreadable answer is ignored');
  } finally { setIdentityProbe(); }
});

test('a lock marked stuck outlives its owner until the computer restarts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-stuck-lock-'));
  try {
    const held = acquireUpdateLock(root, { source: 'cli:apply' });
    const file = updateLockPath(root);
    assert.equal(markLockStuck(file, 'not-the-token'), false, 'only the holder can mark it');
    assert.equal(markLockStuck(file, held.token, { reason: 'npm ci could not be confirmed stopped' }), true);
    const record = readLockFile(file);
    assert.equal(record.stuck, true);
    assert.equal(record.token, held.token);
    const dead = { alive: () => false };
    assert.equal(isLockStale(record, { ...dead, bootId: () => record.stuckBootId || 'same' }), false, 'owner gone, same boot: still held');
    assert.equal(isLockStale({ ...record, stuckBootId: 'b1' }, { ...dead, bootId: () => 'b2' }), true, 'after a restart: stale');
    assert.equal(isLockStale({ ...record, stuckBootId: undefined }, { ...dead, bootId: () => null }), false, 'boot unknown: held (fail closed)');
    // Round 7 audit (Claude P2 #1): without a boot id, the pause is not forever.
    const longAgo = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
    assert.equal(isLockStale({ ...record, stuckBootId: undefined, stuckAt: longAgo }, { ...dead, bootId: () => null }), true, 'boot unknown, marked over 24 hours ago: stale');
    assert.equal(isLockStale({ ...record, stuckBootId: undefined, stuckAt: longAgo }, { ...dead, bootId: () => 'b1' }), true, 'no recorded boot id: the age decides');
    assert.equal(isLockStale({ ...record, stuckBootId: 'b1', stuckAt: longAgo }, { ...dead, bootId: () => null }), true, 'boot unreadable now: the age decides');
    assert.equal(isLockStale({ ...record, stuckBootId: undefined, stuckAt: new Date(Date.now() - 2000).toISOString() }, { ...dead, bootId: () => null, stuckMaxAgeMs: 1000 }), true, 'the age limit is configurable');
    assert.equal(isLockStale({ ...record, stuckBootId: 'b1', stuckAt: longAgo }, { ...dead, bootId: () => 'b1' }), false, 'same boot: held however old');
    if (currentBootId()) {
      assert.equal(isUpdateLockActive(file), true, 'the running server stays frozen');
      assert.throws(() => acquireUpdateLock(root, { source: 'cli:apply', alive: () => false }), /could not stop everything it started.*Restart your computer/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

// Codex P2 #2 / Claude P2-3: plainhand stop re-reads local-api.json before removing it or
// signalling its pid. A server that started meanwhile wrote a new note: that note stays
// and its process is never signalled.
test('plainhand stop leaves a local-api.json that was replaced while it checked the old one', { skip: process.platform === 'win32', timeout: 60000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-stop-replaced-'));
  const file = path.join(root, 'data', 'plainhand', 'local-api.json');
  await mkdir(path.dirname(file), { recursive: true });
  const spawnIdle = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const original = spawnIdle();
  const replacement = spawnIdle();
  const own = pid => processIdentity(pid);
  const runStop = () => new Promise(resolve => {
    const child = spawn(process.execPath, [LAUNCHER, 'stop', '--data-root', root], { env: { ...process.env, PLAINHAND_DEFAULT_BACKGROUND: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { out += chunk; });
    child.once('close', status => resolve({ status, out }));
  });
  try {
    await Promise.all([original, replacement].map(child => new Promise(resolve => child.once('spawn', resolve))));
    for (const mode of ['answers as Plainhand', 'goes away']) {
      let replacementNote = '';
      const server = http.createServer((req, res) => {
        // While stop probes the old port, a new server writes its own note.
        replacementNote = JSON.stringify({ pid: replacement.pid, ...own(replacement.pid), port: 1, mcpToken: 'new' }) + '\n';
        writeFileSync(file, replacementNote);
        if (mode === 'answers as Plainhand') { res.end('<meta name="plainhand-session" content="x">'); return; }
        req.socket.destroy();
        server.close();
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      writeFileSync(file, JSON.stringify({ pid: original.pid, ...own(original.pid), port: server.address().port, mcpToken: 'old' }) + '\n');
      const result = await runStop();
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(() => resolve()));
      assert.equal(result.status, 0, `${mode}: ${result.out}`);
      assert.ok(replacementNote, `${mode}: the replacement was written during the probe`);
      assert.equal(readFileSync(file, 'utf8'), replacementNote, `${mode}: the replacement note is untouched`);
      assert.ok(alive(original.pid), `${mode}: the old pid was not signalled on a note that changed`);
      assert.ok(alive(replacement.pid), `${mode}: the replacement server was not signalled`);
    }
  } finally {
    original.kill('SIGKILL');
    replacement.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
  }
});

// Round 8 audit (Codex P1 #2): the CLI marks the workspace lock stuck, prints its
// "stuck: UPDATE_STUCK" marker and exits nonzero, while something it started (detached,
// in another process group) keeps its stderr open. The in-app updater's own timeout then
// fires before 'close'. The marker is latched as it arrives, so the run still ends stuck
// with the restart-your-computer advice, and the workspace lock is never released. A lock
// the CLI left armed durable (no marker at all) is kept the same way.
const STUCK_CLI_WITH_HOLDER = `
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
const file = process.env.LOCK_FILE;
const holder = JSON.parse(readFileSync(file, 'utf8'));
writeFileSync(file, JSON.stringify({ ...holder, [process.env.LOCK_MARK]: true, stuckAt: new Date().toISOString(), durableAt: new Date().toISOString() }) + '\\n');
const keeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], { detached: true, stdio: ['ignore', 'ignore', 'inherit'] });
writeFileSync(process.env.HOLDER_PID, String(keeper.pid));
keeper.unref();
process.stderr.write('npm ci could not be confirmed stopped\\n' + (process.env.LOCK_MARK === 'stuck' ? 'stuck: UPDATE_STUCK\\n' : ''));
process.exit(1);
`;
test('the in-app updater keeps the workspace lock once the CLI reported stuck, even when its own timeout fires first', { skip: process.platform === 'win32', timeout: 40000 }, async () => {
  for (const mark of ['stuck', 'durable']) {
    const work = await mkdtemp(path.join(os.tmpdir(), `plainhand-stuck-latch-${mark}-`));
    const holderPid = path.join(work, 'holder.pid');
    try {
      const script = path.join(work, 'stuck-cli.mjs');
      await writeFile(script, STUCK_CLI_WITH_HOLDER);
      const file = updateLockPath(work);
      const runner = options => runApplyProcess({ ...options, script, args: [], timeoutMs: 1500, killGraceMs: 100, closeWaitMs: 300, env: { ...process.env, LOCK_FILE: file, LOCK_MARK: mark, HOLDER_PID: holderPid } });
      const updater = createLocalUpdater({ appRoot: work, dataRoot: work, applyFn: runner, restartFn: async () => {}, restartDelayMs: 0 });
      await updater.start();
      await updater.whenIdle();
      const status = updater.status();
      assert.equal(status.state, 'failed', `${mark}: ${JSON.stringify(status)}`);
      assert.equal(status.stuck, true, `${mark}: the run is stuck, not an ordinary timeout`);
      assert.equal(status.error, UPDATE_STUCK_REBOOT_MESSAGE, `${mark}: boot-scoped advice`);
      assert.doesNotMatch(status.error, /Quit Plainhand/);
      assert.equal(updater.isUpdating(), true, `${mark}: writes stay frozen`);
      const holder = readLockFile(file);
      assert.ok(holder, `${mark}: the workspace lock is still on disk`);
      assert.equal(holder[mark], true, `${mark}: still marked`);
      assert.equal(isUpdateLockActive(file), true, `${mark}: and still active`);
      await assert.rejects(updater.start(), error => error.code === 'UPDATE_STUCK');
    } finally {
      try { process.kill(Number(readFileSync(holderPid, 'utf8')), 'SIGKILL'); } catch { /* gone */ }
      await rm(work, { recursive: true, force: true });
    }
  }
});

// Round 8 audit (Codex P1 #2, Windows variant): the CLI reported stuck and a process it
// started survives the tree check. The run stays boot-scoped: the advice is to restart the
// computer, never "Quit Plainhand", which would not lift the CLI's locks.
test('Windows: a CLI that reported stuck stays boot-scoped when a survivor keeps the tree check from passing', { skip: process.platform === 'win32', timeout: 30000 }, async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), 'plainhand-win-stuck-boot-'));
  try {
    const script = path.join(work, 'stuck.mjs');
    await writeFile(script, "process.stderr.write('npm ci could not be confirmed stopped\\nstuck: UPDATE_STUCK\\n'); process.exit(1);\n");
    const survivor = () => { const found = [999990]; Object.defineProperty(found, 'unowned', { value: [999990] }); return found; };
    let caught = null;
    await runApplyProcess({ appRoot: work, dataRoot: work, script, args: [], platform: 'win32', killGraceMs: 100, closeWaitMs: 300, treeAlive: survivor, taskkill: () => ({ status: 0 }) }).catch(error => { caught = error; });
    assert.equal(caught?.code, 'UPDATE_STUCK');
    assert.equal(caught?.bootScoped, true, 'the CLI\'s stuck report is kept through the tree check');
    const released = [];
    const updater = createLocalUpdater({
      appRoot: work, dataRoot: work, restartFn: async () => {}, restartDelayMs: 0,
      applyFn: options => runApplyProcess({ ...options, script, args: [], platform: 'win32', killGraceMs: 100, closeWaitMs: 300, treeAlive: survivor, taskkill: () => ({ status: 0 }) }),
      lock: { acquire: () => ({ token: 'tok' }), release: token => released.push(token) },
    });
    await updater.start();
    await updater.whenIdle();
    const status = updater.status();
    assert.equal(status.stuck, true);
    assert.equal(status.error, UPDATE_STUCK_REBOOT_MESSAGE);
    assert.doesNotMatch(status.error, /Quit Plainhand/);
    assert.deepEqual(released, [], 'the lock is kept');
  } finally { await rm(work, { recursive: true, force: true }); }
});

// Round 8 audit (Claude nit): a durable lock whose pid now belongs to another program (same
// pid, another start time) is a dead owner's lock: the refusal says to restart the
// computer, not that another update is running.
test('a durable lock whose pid was reused gives the restart advice, not "another update is running"', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-durable-reused-'));
  try {
    const held = acquireUpdateLock(root, { source: 'cli:apply' });
    const file = updateLockPath(root);
    assert.equal(armDurableLock(file, held.token), true);
    const record = readLockFile(file);
    // This (live) process's pid, with a start time that is not its own.
    writeFileSync(file, JSON.stringify({ ...record, pid: process.pid, pidStart: 'not-its-start' }) + '\n');
    if (processStartTime(process.pid)) {
      assert.throws(() => acquireUpdateLock(root, { attempts: 2 }), error => error.code === 'UPDATE_LOCKED' && /Restart your computer/.test(error.message) && !/already running/.test(error.message));
    }
    // The real owner, still running: another update is running.
    writeFileSync(file, JSON.stringify({ ...record, pid: process.pid, pidStart: processStartTime(process.pid) || undefined }) + '\n');
    assert.throws(() => acquireUpdateLock(root, { attempts: 2 }), error => error.code === 'UPDATE_LOCKED' && /already running/.test(error.message));
  } finally { await rm(root, { recursive: true, force: true }); }
});

// ── Round 9 audit ──────────────────────────────────────────────
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { isProcessAlive, releaseLockFileDetailed, releaseUpdateLock, releaseUpdateLockIfUnprotected } from '../lib/update-lock.mjs';
import { processGroupAlive, TASKKILL_TIMEOUT_MS } from '../lib/process-tree.mjs';
import { APPLY_TIMEOUT_MS, childStopBudgets } from '../plainhand/local-update.mjs';

// Makes the next `times` opens of `file` fail with EIO (a failing disk), as the lock code
// sees them through its own named imports of node:fs.
function failOpens(file, times = 1) {
  const original = fs.openSync;
  let left = times;
  fs.openSync = (target, ...rest) => {
    if (left > 0 && path.resolve(String(target)) === path.resolve(file)) {
      left -= 1;
      throw Object.assign(new Error(`EIO: i/o error, open '${target}'`), { code: 'EIO' });
    }
    return original(target, ...rest);
  };
  syncBuiltinESMExports();
  return () => { fs.openSync = original; syncBuiltinESMExports(); };
}

// Codex P1-2: the release decides from one read, and never removes a stuck or durable lock.
test('releasing a lock never removes one marked stuck or armed durable, unless allowProtected', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-release-protected-'));
  try {
    const file = updateLockPath(root);
    for (const protect of ['stuck', 'durable']) {
      const held = acquireUpdateLock(root, { source: 'app' });
      assert.equal(protect === 'stuck' ? markLockStuck(file, held.token) : armDurableLock(file, held.token), true);
      assert.equal(releaseLockFile(file, held.token), false, `${protect}: releaseLockFile refuses`);
      assert.equal(releaseUpdateLock(root, held.token), false, `${protect}: releaseUpdateLock refuses`);
      assert.equal(readLockFile(file)?.token, held.token, `${protect}: the lock is still on disk`);
      const detail = releaseUpdateLockIfUnprotected(root, held.token);
      assert.equal(detail.released, false);
      assert.equal(detail.kept, true);
      assert.equal(detail.reason, protect);
      assert.equal(detail.holder?.token, held.token);
      // The CLI, once it has itself confirmed everything stopped, may release its own.
      assert.equal(releaseUpdateLock(root, held.token, { allowProtected: true }), true, `${protect}: allowProtected releases`);
      assert.equal(existsSync(file), false);
    }
    assert.deepEqual(releaseLockFileDetailed(file, 'any'), { released: false, kept: false, reason: 'missing' });
    const other = acquireUpdateLock(root, { source: 'app' });
    assert.deepEqual(releaseLockFileDetailed(file, 'not-the-token'), { released: false, kept: false, reason: 'not-owner' });
    assert.deepEqual(releaseLockFileDetailed(file, other.token), { released: true, kept: false });
    assert.equal(existsSync(file), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('an EIO while reading the lock for a release fails closed: the lock stays and counts as kept', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-release-eio-'));
  try {
    const file = updateLockPath(root);
    const held = acquireUpdateLock(root, { source: 'app' });
    const restore = failOpens(file);
    let detail;
    try { detail = releaseUpdateLockIfUnprotected(root, held.token); } finally { restore(); }
    assert.deepEqual(detail, { released: false, kept: true, reason: 'unreadable' });
    assert.equal(readLockFile(file)?.token, held.token, 'the lock was not removed');
    const restoreAgain = failOpens(file);
    try { assert.equal(releaseUpdateLock(root, held.token), false, 'releaseUpdateLock does not remove an unreadable lock'); } finally { restoreAgain(); }
    assert.equal(readLockFile(file)?.token, held.token);
  } finally { await rm(root, { recursive: true, force: true }); }
});

// The original failure: the updater's first read of its stuck/durable lock hit a one-time
// EIO, so it called the lock unprotected and released it with a second read that worked.
test('the in-app updater keeps a stuck or durable lock (and the freeze) when the release read hits a one-time EIO', async () => {
  for (const [label, protect] of [['stuck', 'stuck'], ['durable', 'durable'], ['unprotected but unreadable', null]]) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-updater-eio-'));
    const file = updateLockPath(root);
    let restore = () => {};
    try {
      const updater = createLocalUpdater({
        appRoot: root, dataRoot: root, getPort: () => 0, restartDelayMs: 0,
        applyFn: async ({ lockToken }) => {
          if (protect === 'stuck') assert.equal(markLockStuck(file, lockToken), true);
          if (protect === 'durable') assert.equal(armDurableLock(file, lockToken), true);
          restore = failOpens(file);
          throw new Error('npm ci failed. The app was not switched; fix the install and run the update again.');
        },
      });
      await updater.start();
      await updater.whenIdle();
      restore();
      const status = updater.status();
      assert.equal(status.state, 'failed', label);
      assert.equal(status.stuck, true, `${label}: writes stay frozen`);
      assert.equal(status.error, UPDATE_STUCK_REBOOT_MESSAGE, label);
      assert.equal(updater.isUpdating(), true, `${label}: the workspace stays frozen`);
      assert.ok(readLockFile(file)?.token, `${label}: the lock is still on disk`);
      if (protect) assert.equal(readLockFile(file)[protect], true, `${label}: still marked ${protect}`);
    } finally { restore(); await rm(root, { recursive: true, force: true }); }
  }
  // Without the EIO, an ordinary failure still releases an unprotected lock.
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-updater-release-'));
  try {
    const updater = createLocalUpdater({ appRoot: root, dataRoot: root, getPort: () => 0, restartDelayMs: 0, applyFn: async () => { throw new Error('npm ci failed.'); } });
    await updater.start();
    await updater.whenIdle();
    assert.equal(updater.status().state, 'failed');
    assert.notEqual(updater.status().stuck, true);
    assert.equal(existsSync(updateLockPath(root)), false, 'the lock was released');
  } finally { await rm(root, { recursive: true, force: true }); }
});

// Codex P2: only ESRCH proves a process or group gone.
test('only ESRCH counts as gone: an EIO from kill keeps a process or group alive and a stop unconfirmed', async () => {
  const fail = code => () => { throw Object.assign(new Error(`kill ${code}`), { code }); };
  assert.equal(processGroupAlive(4242, { kill: fail('EIO') }), true, 'EIO: the group counts as alive');
  assert.equal(processGroupAlive(4242, { kill: fail('EPERM') }), true);
  assert.equal(processGroupAlive(4242, { kill: fail('ESRCH') }), false);
  // A child that has exited, whose group cannot be probed (EIO): never confirmed stopped.
  const exited = { pid: 4242, exitCode: 0, signalCode: null };
  assert.equal(await stopProcessTree(exited, { platform: 'linux', graceMs: 40, closeWaitMs: 60, pollMs: 10, kill: fail('EIO') }), false);
  assert.equal(await stopProcessTree(exited, { platform: 'linux', graceMs: 40, closeWaitMs: 60, pollMs: 10, kill: fail('ESRCH') }), true);
  const original = process.kill;
  try {
    process.kill = fail('EIO');
    assert.equal(isProcessAlive(4242), true, 'EIO: the lock owner counts as alive');
    process.kill = fail('ESRCH');
    assert.equal(isProcessAlive(4242), false);
  } finally { process.kill = original; }
  const cli = await readFile(new URL('../lib/plainhand-update.mjs', import.meta.url), 'utf8');
  assert.match(cli, /const groupAlive = pid => \{[\s\S]{0,300}?catch \(error\) \{ return error\?\.code !== 'ESRCH'; \}/, 'the CLI group probe treats only ESRCH as gone');
});

// Claude P2-2 + Round 10 P2-2: every taskkill call is bounded and shares one overall
// deadline with the Windows stop budget; a hung taskkill leaves the stop unconfirmed.
test('Windows: taskkill gets a bounded timeout, and a hung taskkill leaves the stop unconfirmed', async () => {
  const seen = [];
  let exited = false;
  const child = { pid: 5150, exitCode: null, signalCode: null, kill: () => {} };
  const quiet = await stopProcessTree(child, {
    platform: 'win32', graceMs: 12_000, closeWaitMs: 12_000, pollMs: 5,
    childExited: () => exited,
    taskkill: (args, options) => { seen.push(options); exited = true; return { status: 0 }; },
    treeAlive: () => false,
  });
  assert.equal(quiet, true);
  assert.equal(seen[0]?.timeout, TASKKILL_TIMEOUT_MS);
  assert.equal(TASKKILL_TIMEOUT_MS, 10_000);
  seen.length = 0;
  const hung = { pid: 5151, exitCode: null, signalCode: null, kill: () => {} };
  const unconfirmed = await stopProcessTree(hung, {
    platform: 'win32', graceMs: 30, closeWaitMs: 30, pollMs: 5, taskkillTimeoutMs: 1234,
    childExited: () => false,
    taskkill: (args, options) => { seen.push(options); return { status: null, error: Object.assign(new Error('spawnSync taskkill ETIMEDOUT'), { code: 'ETIMEDOUT' }) }; },
    treeAlive: () => false,
  });
  assert.equal(unconfirmed, false, 'a timed-out taskkill with the child still running is not a stop');
  assert.ok(seen[0]?.timeout > 0 && seen[0]?.timeout <= 60, `taskkill timeout clamped to remaining stop budget (got ${seen[0]?.timeout})`);
  const tree = await readFile(new URL('../lib/process-tree.mjs', import.meta.url), 'utf8');
  assert.match(tree, /spawnSync\('taskkill', args, \{[^}]*timeout \}\)/);
  const cli = await readFile(new URL('../lib/plainhand-update.mjs', import.meta.url), 'utf8');
  assert.match(cli, /spawnSync\('taskkill', \['\/PID', String\(pid\), '\/T', '\/F'\], \{[^}]*timeout: TASKKILL_TIMEOUT_MS \}\)/);
});

// Round 10 P2-2 (Codex + Claude): Windows stop shares one overall deadline across
// taskkill calls and snapshot checks instead of granting each PID a fresh timeout.
test('Windows: stopProcessTree enforces one overall deadline across descendant taskkill calls and snapshots', async () => {
  const child = { pid: 6100, exitCode: 0, signalCode: null, kill: () => {} };
  const calls = [];
  const snapshotTimeouts = [];
  const spin = ms => { const end = Date.now() + ms; while (Date.now() < end) { /* busy wait to simulate blocking spawnSync */ } };
  const started = Date.now();
  const quiet = await stopProcessTree(child, {
    platform: 'win32', graceMs: 15, closeWaitMs: 15, pollMs: 5, taskkillTimeoutMs: 500,
    childExited: () => true,
    treeAlive: (_pid, options) => {
      snapshotTimeouts.push(options?.timeoutMs);
      return [6101, 6102, 6103];
    },
    taskkill: (args, options) => {
      calls.push({ pid: args[1], timeout: options.timeout });
      spin(35); // exceeds the 30 ms total budget on the very first descendant
      return { status: 0 };
    },
  });
  const elapsed = Date.now() - started;
  assert.equal(quiet, false, 'stop stays unconfirmed once the shared budget is exhausted');
  assert.equal(calls.length, 1, 'remaining descendants do not get fresh timeouts after the budget expires');
  assert.ok(calls[0].timeout > 0 && calls[0].timeout <= 30, `first taskkill clamped to remaining budget (${calls[0].timeout})`);
  assert.ok(snapshotTimeouts[0] > 0 && snapshotTimeouts[0] <= 30, `snapshot timeout clamped to remaining budget (${snapshotTimeouts[0]})`);
  assert.ok(elapsed < 150, `settled promptly after budget expired (${elapsed} ms)`);
});

// Round 10 P1 (Codex): an EIO reading an aged lock file must keep the server's write
// freeze active, never treating a read failure like an abandoned empty file.
test('isUpdateLockActive keeps the write freeze active when reading an aged lock file hits EIO', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-active-eio-'));
  const file = updateLockPath(root);
  let restore = () => {};
  try {
    const held = acquireUpdateLock(root, { source: 'cli' });
    assert.equal(armDurableLock(file, held.token), true);
    assert.equal(markLockStuck(file, held.token), true);
    // Age the lock past EMPTY_GRACE_MS (10 s).
    const past = new Date(Date.now() - 20_000);
    await utimes(file, past, past);
    assert.equal(isUpdateLockActive(file), true, 'active before EIO');
    restore = failOpens(file, 1);
    assert.equal(isUpdateLockActive(file), true, 'stays active during EIO even when mtime > EMPTY_GRACE_MS');
    restore();
    assert.equal(isUpdateLockActive(file), true, 'still active after EIO clears');

    // End-to-end check through the real Workspace write guard on createPlainhand.
    const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
    try {
      restore = failOpens(file, 1);
      await assert.rejects(
        () => app.workspace.write('data/plainhand/sentinel.txt', 'should be blocked'),
        error => error?.code === 'UPDATE_IN_PROGRESS',
        'server write guard refuses writes during EIO on an aged stuck lock',
      );
      restore();
    } finally {
      await app.close();
    }
  } finally {
    restore();
    await rm(root, { recursive: true, force: true });
  }
});

// Round 10 P2-1 (Codex + Claude): a successful in-app update or restart handoff does not
// strand a durable lock if clearing durable failed, while stuck locks are still never released.
test('successful in-app update and restart handoff release a leftover durable lock, never a stuck lock', async () => {
  // 1. In-app "current" success path releases a durable (non-stuck) lock.
  const rootCurrent = await mkdtemp(path.join(os.tmpdir(), 'plainhand-current-durable-'));
  try {
    const file = updateLockPath(rootCurrent);
    const updater = createLocalUpdater({
      appRoot: rootCurrent, dataRoot: rootCurrent, getPort: () => 0, restartDelayMs: 0,
      applyFn: async ({ lockToken }) => {
        assert.equal(armDurableLock(file, lockToken), true);
        return { status: 'current', version: '1.4.1' };
      },
    });
    await updater.start();
    await updater.whenIdle();
    assert.equal(updater.status().state, 'current');
    assert.equal(existsSync(file), false, 'durable lock released after clean current result');
    const next = acquireUpdateLock(rootCurrent, { source: 'app' });
    next.release();
  } finally { await rm(rootCurrent, { recursive: true, force: true }); }

  // 2. handoffUpdateLock clears durable on handoff, refuses stuck locks, and allowDurable
  //    releases durable locks while still refusing stuck locks.
  const rootHandoff = await mkdtemp(path.join(os.tmpdir(), 'plainhand-handoff-durable-'));
  try {
    const file = updateLockPath(rootHandoff);
    const held = acquireUpdateLock(rootHandoff, { source: 'app' });
    assert.equal(armDurableLock(file, held.token), true);
    assert.equal(handoffUpdateLock(file, { token: held.token, pid: process.pid, phase: 'restart' }), true);
    const handed = readLockFile(file);
    assert.equal(handed?.phase, 'restart');
    assert.equal(handed?.durable, undefined, 'handoff clears stale durable flag');
    assert.equal(releaseLockFile(file, held.token, { allowDurable: true }), true);
    assert.equal(existsSync(file), false);

    // If handoff failed (or durable remained on disk), allowDurable still lets the restart
    // helper clean it up, while stuck: true is refused by both handoff and allowDurable.
    const held2 = acquireUpdateLock(rootHandoff, { source: 'app' });
    assert.equal(armDurableLock(file, held2.token), true);
    assert.equal(releaseLockFile(file, held2.token), false, 'default release keeps durable');
    assert.equal(releaseLockFile(file, held2.token, { allowDurable: true }), true, 'allowDurable releases durable');

    const held3 = acquireUpdateLock(rootHandoff, { source: 'app' });
    assert.equal(markLockStuck(file, held3.token), true);
    assert.equal(handoffUpdateLock(file, { token: held3.token, pid: process.pid, phase: 'restart' }), false, 'handoff refuses a stuck lock');
    assert.equal(releaseLockFile(file, held3.token, { allowDurable: true }), false, 'allowDurable never releases a stuck lock');
    assert.equal(existsSync(file), true);
  } finally { await rm(rootHandoff, { recursive: true, force: true }); }
});

// Claude P2-1: the CLI's installer timeout fits inside the overall one, and its own stop
// of npm ci or the installer fits inside the grace this run gives it before SIGKILL.
test('runApplyProcess passes the CLI an installer timeout and stop budgets inside its own limits', async () => {
  const defaults = childStopBudgets();
  assert.ok(defaults.installer < APPLY_TIMEOUT_MS);
  assert.equal(defaults.killGrace, 5_000);
  assert.equal(defaults.closeWait, 15_000);
  assert.ok(defaults.killGrace + defaults.closeWait < 25_000, 'the default outer grace outlasts the CLI stop');
  for (const timeoutMs of [2, 100, 1000, 60_000, 60_001, 90_000, APPLY_TIMEOUT_MS]) {
    assert.ok(childStopBudgets({ timeoutMs }).installer < timeoutMs, `installer budget under ${timeoutMs}`);
  }
  for (const killGraceMs of [3, 100, 400, 5_000, 25_000]) {
    const { killGrace, closeWait } = childStopBudgets({ killGraceMs });
    assert.ok(killGrace > 0 && closeWait > 0 && killGrace + closeWait < killGraceMs, `stop budget under ${killGraceMs}`);
  }
  const explicit = childStopBudgets({ env: { PLAINHAND_INSTALLER_TIMEOUT_MS: '500', PLAINHAND_NPM_KILL_GRACE_MS: '7', PLAINHAND_NPM_CLOSE_WAIT_MS: '9' } });
  assert.deepEqual(explicit, { installer: 500, killGrace: 7, closeWait: 9 }, 'smaller explicit values are kept');

  const work = await mkdtemp(path.join(os.tmpdir(), 'plainhand-apply-budgets-'));
  try {
    const script = path.join(work, 'dump-env.mjs');
    const out = path.join(work, 'env.json');
    await writeFile(script, "import { writeFileSync } from 'node:fs'; const pick = name => process.env[name]; writeFileSync(process.env.ENV_OUT, JSON.stringify({ installer: pick('PLAINHAND_INSTALLER_TIMEOUT_MS'), kill: pick('PLAINHAND_NPM_KILL_GRACE_MS'), close: pick('PLAINHAND_NPM_CLOSE_WAIT_MS') })); console.log(JSON.stringify({ status: 'current' }));\n");
    const timeoutMs = 30_000;
    const killGraceMs = 400;
    const env = { ...process.env, ENV_OUT: out };
    delete env.PLAINHAND_INSTALLER_TIMEOUT_MS; delete env.PLAINHAND_NPM_KILL_GRACE_MS; delete env.PLAINHAND_NPM_CLOSE_WAIT_MS;
    const result = await runApplyProcess({ appRoot: work, dataRoot: work, script, args: [], timeoutMs, killGraceMs, closeWaitMs: 1000, env });
    assert.equal(result.status, 'current');
    const seen = JSON.parse(readFileSync(out, 'utf8'));
    assert.ok(Number(seen.installer) > 0 && Number(seen.installer) < timeoutMs, `installer timeout ${seen.installer} < ${timeoutMs}`);
    assert.ok(Number(seen.kill) > 0 && Number(seen.close) > 0 && Number(seen.kill) + Number(seen.close) < killGraceMs, `CLI stop ${seen.kill} + ${seen.close} < ${killGraceMs}`);
  } finally { await rm(work, { recursive: true, force: true }); }
});
