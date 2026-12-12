#!/usr/bin/env node
// plainhand update / rollback — move a candidate's install to another release without
// touching what they wrote.
//
// Two install kinds, because Plainhand has two documented installs:
// - checkout: a git clone with the workspace inside it (data/, config/, cv.md are
//   gitignored). The update fetches a release tag, checks it out, runs `npm ci` when the
//   lockfile changed, migrates the workspace state and asks for a restart.
// - installer: ~/.plainhand/app (code) with ~/.plainhand/workspace (data). The update
//   re-runs the same installer the candidate used, which replaces only the code folder,
//   then migrates the separate workspace.
//
// Neither path copies user files, asks for setup again, or touches the provider CLI
// sign-ins in ~/.codex and ~/.claude: Plainhand only runs those programs.
//
// Every update writes data/plainhand/backups/update-<stamp>/UPDATE.json so `rollback`
// knows which code to return to; the workspace state itself is restored from the
// migration backup described in plainhand/migrations.mjs.
//
// The record is a journal: it is written (status "switching"/"installing") before the code
// changes, so an update cut off half-way (power loss, killed process) is found and undone
// by the next apply or rollback. A rollback switches and checks the code first and only
// then restores the workspace state, so a failed code switch never leaves newer code
// running on older state. A rollback is journaled too ("rolling-back"): one cut off
// half-way is undone by the next apply or rollback.
//
// Before anything is changed, a running Plainhand server for this workspace is asked to
// pause its writes and finish the ones in progress (POST /api/internal/freeze-drain), and
// the install lock (lib/update-lock.mjs installLockPath) keeps two workspaces that share
// one app folder from switching its code at the same time.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { npmInvocation } from './npm-command.mjs';
// Loaded now, from the release this process started as: after a checkout or an installer
// run switches the files on disk (possibly to an older release whose copy lacks it), the
// stop path must never load code from the new tree.
import { stopProcessTree, TASKKILL_TIMEOUT_MS } from './process-tree.mjs';
import { acquireInstallLock, acquireUpdateLock, armDurableLock, disarmDurableLock, holdsUpdateLock, installLockPath, isLockStale, LOCK_TOKEN_ENV, markLockStuck, releaseInstallLock, releaseUpdateLock, setLockRewriteHook, updateLockPath } from './update-lock.mjs';

// PLAINHAND_APP_ROOT points the updater at another install (tests use a throwaway
// checkout or installer folder); by default it is the folder this file lives in.
const APP_ROOT = process.env.PLAINHAND_APP_ROOT
  ? path.resolve(process.env.PLAINHAND_APP_ROOT)
  : path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DEFAULT_REMOTE = 'https://github.com/akhan157/Plainhand.git';
const GITHUB_LATEST = 'https://api.github.com/repos/akhan157/Plainhand/releases/latest';
const UPDATE_ROOT = 'data/plainhand/backups';
const GIT_TIMEOUT = 120000;
// npm ci gets its own limit; the in-app updater's overall limit fits a failed npm ci plus
// the one that restores the previous version (plainhand/local-update.mjs passes
// PLAINHAND_NPM_CI_TIMEOUT_MS).
const NPM_CI_TIMEOUT_MS = Number(process.env.PLAINHAND_NPM_CI_TIMEOUT_MS) > 0 ? Number(process.env.PLAINHAND_NPM_CI_TIMEOUT_MS) : 7 * 60_000;
const NPM_KILL_GRACE_MS = Number(process.env.PLAINHAND_NPM_KILL_GRACE_MS) > 0 ? Number(process.env.PLAINHAND_NPM_KILL_GRACE_MS) : 5_000;
// After SIGKILL, how long the npm group gets to be confirmed gone before the update says
// it could not stop it.
const NPM_CLOSE_WAIT_MS = Number(process.env.PLAINHAND_NPM_CLOSE_WAIT_MS) > 0 ? Number(process.env.PLAINHAND_NPM_CLOSE_WAIT_MS) : 15_000;
// The installer (install.sh / install.ps1, which runs its own npm ci) gets the same kind of
// limit, inside the in-app updater's overall one.
const INSTALLER_TIMEOUT_MS = Number(process.env.PLAINHAND_INSTALLER_TIMEOUT_MS) > 0 ? Number(process.env.PLAINHAND_INSTALLER_TIMEOUT_MS) : 15 * 60_000;
// After the installer exits, how long its output pipes get to close before what it left
// running is stopped.
const INSTALLER_STDIO_WAIT_MS = 2_000;
// How long a running server gets to pause and finish the writes it already started.
const FREEZE_DRAIN_TIMEOUT_MS = Number(process.env.PLAINHAND_FREEZE_DRAIN_TIMEOUT_MS) > 0 ? Number(process.env.PLAINHAND_FREEZE_DRAIN_TIMEOUT_MS) : 60_000;
const LOCAL_API_FILE = 'data/plainhand/local-api.json';
// Records a finished update leaves behind; "switching"/"installing"/"rolling-back" are
// in-progress journal entries and "reverted"/"recovered"/"abandoned"/"rolled back" never
// name a code to return to.
const ROLLBACK_STATUSES = new Set(['complete', 'migrating', 'migration failed', undefined]);
// Tests only: PLAINHAND_TEST_FAIL_STUCK_WRITES=journal,lock,arm makes recording a stuck run
// fail as a full disk would (the journal rewrite, the lock rewrite as stuck, the lock
// rewrite that arms it before npm ci).
const FAIL_STUCK_WRITES = new Set(String(process.env.PLAINHAND_TEST_FAIL_STUCK_WRITES || '').split(',').map(item => item.trim()).filter(Boolean));
if (FAIL_STUCK_WRITES.has('lock') || FAIL_STUCK_WRITES.has('arm')) {
  setLockRewriteHook((from, to) => {
    let next = null;
    try { next = JSON.parse(readFileSync(from, 'utf8')); } catch { /* checked below */ }
    if ((FAIL_STUCK_WRITES.has('lock') && next?.stuck === true) || (FAIL_STUCK_WRITES.has('arm') && next?.durable === true && next?.stuck !== true)) throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' });
    renameSync(from, to);
  });
}

// ── arguments ───────────────────────────────────────────────────

const argv = process.argv.slice(2);
const command = ['check', 'apply', 'rollback', 'migrate', 'status'].includes(argv[0]) ? argv[0] : 'check';
const rest = command === argv[0] ? argv.slice(1) : argv;
const flags = { _: [] };
for (let index = 0; index < rest.length; index++) {
  const item = rest[index];
  if (!item.startsWith('--')) { flags._.push(item); continue; }
  const [name, inline] = item.slice(2).split('=');
  if (inline !== undefined) flags[name] = inline;
  else if (rest[index + 1] && !rest[index + 1].startsWith('--')) flags[name] = rest[++index];
  else flags[name] = true;
}
const heading = text => `\n${text}\n${'─'.repeat(Math.min(60, text.length))}`;
const say = message => console.log(message);
// When --json is requested, keep stdout strictly JSON and send progress lines to stderr.
const note = message => (flags.json ? process.stderr.write(`${message}\n`) : say(message));
const childStdio = () => (flags.json ? ['ignore', 2, 2] : 'inherit');

// ── install shape ───────────────────────────────────────────────

const checkout = () => existsSync(path.join(APP_ROOT, '.git'));
const dataRoot = flags['data-root'] ? path.resolve(flags['data-root']) : checkout() ? APP_ROOT : path.join(os.homedir(), '.plainhand', 'workspace');
const readVersion = (root = APP_ROOT) => {
  try { return readFileSync(path.join(root, 'VERSION'), 'utf8').trim().split(/\s+/)[0] || null; }
  catch { return null; }
};
export function compareVersions(a, b) {
  const parse = value => String(value || '').replace(/^v/, '').split(/[.+-]/).map(number => Number(number) || 0);
  const left = parse(a), right = parse(b);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    if ((left[index] || 0) !== (right[index] || 0)) return (left[index] || 0) - (right[index] || 0);
  }
  return 0;
}

// Does the app in `root` actually load? Its server module and every module it imports
// (including node_modules) are imported in a separate Node process, without starting the
// server: the path is passed in the environment, never as argv[1], so the server's
// "run as main" check stays false. Catches a missing file or a broken install in well
// under a second, without a port or the workspace.
const IMPORT_CHECK = "import { pathToFileURL } from 'node:url'; const m = await import(pathToFileURL(process.env.PLAINHAND_CHECK_ENTRY).href); if (typeof m.createPlainhand !== 'function') { console.error('plainhand-server.mjs does not export createPlainhand'); process.exit(1); } process.exit(0);";
export function appLoads(root = APP_ROOT) {
  const entry = path.join(root, 'plainhand-server.mjs');
  if (!readVersion(root) || !existsSync(entry) || !existsSync(path.join(root, 'bin', 'plainhand.mjs'))) {
    return { ok: false, detail: 'the app folder is incomplete (VERSION, plainhand-server.mjs or bin/plainhand.mjs is missing)' };
  }
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', IMPORT_CHECK], {
    cwd: os.tmpdir(), encoding: 'utf8', timeout: 60_000, windowsHide: true,
    env: { ...process.env, PLAINHAND_CHECK_ENTRY: entry },
  });
  if (result.status === 0) return { ok: true };
  const detail = String(result.stderr || result.error?.message || '').trim().split(/\r?\n/).filter(line => line && !/^\s+at\s/.test(line)).slice(-2).join(' ');
  return { ok: false, detail: detail || `the check exited with status ${result.status}` };
}

function git(args, { allowFailure = false, cwd = APP_ROOT } = {}) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: GIT_TIMEOUT }).trim(); }
  catch (error) {
    if (allowFailure) return null;
    throw new Error(`git ${args.join(' ')} failed: ${String(error.stderr || error.stdout || error.message).trim()}`);
  }
}

const resolveRemote = () => flags.remote || git(['remote', 'get-url', 'origin'], { allowFailure: true }) || DEFAULT_REMOTE;

function remoteTags(remote) {
  const output = git(['ls-remote', '--tags', '--refs', remote, 'v*'], { allowFailure: true });
  if (output === null) return null;
  return output.split('\n').map(line => line.split('\t')[1]).filter(Boolean)
    .map(ref => ref.replace(/^refs\/tags\//, '')).filter(tag => /^v\d/.test(tag))
    .sort((left, right) => compareVersions(right, left));
}
const localTags = () => git(['tag', '--list', 'v*'], { allowFailure: true })?.split('\n').filter(tag => /^v\d/.test(tag)).sort((left, right) => compareVersions(right, left)) || [];

// A release is a tag. Without one, the newest tag on the remote is the release.
function newestRelease() {
  const tags = remoteTags(resolveRemote());
  if (tags?.length) return tags[0];
  if (tags === null) {
    const local = localTags();
    if (local.length) return local[0];
    throw new Error(`Could not reach ${resolveRemote()}. Pass --version vX.Y.Z, or connect and try again.`);
  }
  throw new Error('No release tag (vX.Y.Z) was found. Pass --version vX.Y.Z, or set --version main for the development version.');
}

// ── workspace state ─────────────────────────────────────────────

async function workspaceFor(root = dataRoot) {
  const { Workspace } = await import(pathToFileURL(path.join(APP_ROOT, 'plainhand', 'store.mjs')).href);
  return new Workspace(root);
}
// The migrations module is imported from the files on disk with a cache-busting query:
// after a checkout or an installer swap, the running process holds the previous code.
async function migrations(entry) {
  return import(pathToFileURL(path.join(entry, 'plainhand', 'migrations.mjs')).href + `?update=${Date.now()}`);
}

// Runs in a child process: after a checkout or an installer swap the files on disk are the
// new release, and the child loads them instead of the code this process started with.
function runMigrate(entry = APP_ROOT) {
  const result = spawnSync(process.execPath, [path.join(entry, 'lib', 'plainhand-update.mjs'), 'migrate', '--data-root', dataRoot, '--json'], { cwd: entry, encoding: 'utf8', env: process.env });
  if (result.status !== 0) throw new Error(`${String(result.stderr || '').trim()}\nThe workspace migration did not finish. The previous state is backed up in data/plainhand/backups; running Plainhand will retry, and plainhand rollback restores it.`);
  const line = String(result.stdout || '').trim().split('\n').filter(Boolean).pop();
  let parsed;
  try { parsed = JSON.parse(line); } catch { parsed = { status: 'unreadable' }; }
  if (!flags.json) {
    if (parsed.status === 'migrated') say(`→ workspace state ${parsed.from} → ${parsed.to} (backup ${parsed.backup})`);
    else if (parsed.status === 'current') say('→ workspace state already current');
    else say('→ no workspace yet');
  }
  return parsed;
}

function updateDirectories() {
  const root = path.join(dataRoot, UPDATE_ROOT);
  try { return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name.startsWith('update-')).map(entry => entry.name).sort().reverse(); }
  catch { return []; }
}
function readRecords() {
  const records = [];
  for (const name of updateDirectories()) {
    try { records.push({ ...JSON.parse(readFileSync(path.join(dataRoot, UPDATE_ROOT, name, 'UPDATE.json'), 'utf8')), directory: path.join(dataRoot, UPDATE_ROOT, name) }); }
    catch { /* keep looking */ }
  }
  return records;
}
// The newest finished update: the one a rollback returns from.
function latestUpdate() {
  return readRecords().find(record => ROLLBACK_STATUSES.has(record.status)) || null;
}
function recordUpdate(record) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let directory = path.join(dataRoot, UPDATE_ROOT, `update-${stamp}`);
  for (let n = 1; existsSync(directory); n++) directory = path.join(dataRoot, UPDATE_ROOT, `update-${stamp}-${n}`);
  mkdirSync(directory, { recursive: true });
  writeRecord(directory, record);
  return directory;
}
// Written to a temp file and renamed, so a crash never leaves a half-written journal.
function writeRecord(directory, record) {
  const { directory: _ignored, ...plain } = record;
  const file = path.join(directory, 'UPDATE.json');
  const temp = `${file}.${process.pid}.tmp`;
  if (plain.stuck === true && FAIL_STUCK_WRITES.has('journal')) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  writeFileSync(temp, JSON.stringify(plain, null, 2) + '\n');
  renameSync(temp, file);
}
// Records a stuck run in the journal. A failure here (a full disk) is reported but never
// replaces the stuck error: the journal entry from before the switch is already on disk,
// and the run must still end as stuck, keeping both locks.
function writeStuckRecord(directory, record) {
  if (!directory) return;
  try { writeRecord(directory, { ...record, stuck: true }); }
  catch (error) { process.stderr.write(`Warning: could not mark the update record as stuck (${error.code || error.message}); the locks still keep updates paused.\n`); }
}

// An update cut off before it finished (the process was killed, the computer lost power)
// left a journal entry in "switching", "installing" or "rolling-back". Runs under the
// update lock, so the run that wrote it is gone. A checkout is put back on the commit it
// was on before the switch; an installer run is either finished (the new version is in
// place) or not. An interrupted rollback is undone: the code goes back to the version
// the rollback started from and, if the workspace state had started to be stepped down,
// the copy taken just before is put back, so code and state match again.
async function recoverInterruptedUpdate() {
  const pending = readRecords().find(record => ['switching', 'installing', 'rolling-back'].includes(record.status));
  if (!pending) return null;
  const { directory, ...record } = pending;
  if (record.status === 'rolling-back') return recoverInterruptedRollback(directory, record);
  if (record.status === 'switching' && checkout()) {
    const head = git(['rev-parse', 'HEAD'], { allowFailure: true });
    if (head && record.previousRef && head !== record.previousRef) {
      note(`An earlier update to ${record.version || record.ref} did not finish. Returning the code to ${record.previousVersion || record.previousRef.slice(0, 7)} first.`);
      const message = await restorePreviousCheckout(record.previousRef, record.previousVersion || record.previousRef.slice(0, 7), { offline: Boolean(flags.offline) });
      const restored = git(['rev-parse', 'HEAD'], { allowFailure: true }) === record.previousRef;
      writeRecord(directory, { ...record, status: restored ? 'recovered' : 'switching', recoveredAt: new Date().toISOString(), recovery: message });
      if (!restored) throw new Error(`An earlier update did not finish and ${message}`);
      return { status: 'recovered', record: path.relative(dataRoot, directory), message };
    }
    writeRecord(directory, { ...record, status: 'abandoned', recoveredAt: new Date().toISOString() });
    return { status: 'abandoned', record: path.relative(dataRoot, directory) };
  }
  if (record.status === 'installing') {
    const current = readVersion();
    const finished = current && record.previousVersion && compareVersions(current, record.previousVersion) !== 0
      && existsSync(path.join(APP_ROOT, 'plainhand-server.mjs'));
    // A finished install still needs its migration (the server runs it on start) and
    // remains something to roll back from.
    writeRecord(directory, { ...record, ...(finished ? { version: current, status: 'migrating' } : { status: 'abandoned' }), recoveredAt: new Date().toISOString() });
    return { status: finished ? 'finished' : 'abandoned', record: path.relative(dataRoot, directory) };
  }
  writeRecord(directory, { ...record, status: 'abandoned', recoveredAt: new Date().toISOString() });
  return { status: 'abandoned', record: path.relative(dataRoot, directory) };
}

async function recoverInterruptedRollback(directory, record) {
  const stamp = () => new Date().toISOString();
  const fromLabel = record.fromVersion || record.fromRef?.slice(0, 7) || 'the version it started from';
  let codeBack;
  if (checkout()) {
    const head = git(['rev-parse', 'HEAD'], { allowFailure: true });
    codeBack = Boolean(record.fromRef) && head === record.fromRef;
    if (!codeBack && record.fromRef) {
      note(`An earlier rollback to ${record.targetVersion || record.targetRef?.slice(0, 7) || 'an older version'} did not finish. Returning the code to ${fromLabel} first.`);
      await restorePreviousCheckout(record.fromRef, fromLabel, { offline: Boolean(flags.offline) });
      codeBack = git(['rev-parse', 'HEAD'], { allowFailure: true }) === record.fromRef;
    }
  } else {
    codeBack = Boolean(record.fromVersion) && compareVersions(readVersion(), record.fromVersion) === 0;
    if (!codeBack && record.fromVersion) {
      note(`An earlier rollback did not finish. Reinstalling Plainhand ${record.fromVersion} first.`);
      const result = await runInstallerScript(`v${String(record.fromVersion).replace(/^v/, '')}`);
      codeBack = result.status === 0 && compareVersions(readVersion(), record.fromVersion) === 0;
    }
  }
  if (!codeBack) {
    throw new Error(`An earlier rollback did not finish, and Plainhand could not put ${fromLabel} back yet. Your workspace state was left as it is. Connect to the internet and run plainhand rollback or plainhand update again.`);
  }
  // The state was being stepped down: put back the copy of the state the newer code wrote.
  const snapshot = record.snapshot ? path.join(dataRoot, record.snapshot) : null;
  const stateFile = path.join(dataRoot, 'data', 'plainhand', 'workspace.json');
  let stateRestored = false;
  if (record.stage === 'restoring' && snapshot && existsSync(snapshot)) {
    const temp = `${stateFile}.${process.pid}.recover.tmp`;
    copyFileSync(snapshot, temp);
    renameSync(temp, stateFile);
    stateRestored = true;
  }
  const message = `An earlier rollback did not finish; Plainhand ${fromLabel} and its saved data were put back as they were before it${stateRestored ? '' : ' (the saved data had not been changed yet)'}.`;
  note(message);
  writeRecord(directory, { ...record, status: 'recovered', recoveredAt: stamp(), recovery: message });
  return { status: 'recovered', record: path.relative(dataRoot, directory), message };
}

// ── npm ─────────────────────────────────────────────────────────

// npm runs in its own process group (POSIX) so a timeout ends npm and every script it
// started, not just npm itself. If this updater is stopped (Ctrl+C, or the in-app
// updater's SIGTERM to its own group, which no longer contains npm), the npm group is
// stopped with it.
const activeGroups = new Map();
const killGroup = (pid, signal) => {
  if (process.platform === 'win32') {
    try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: TASKKILL_TIMEOUT_MS }); } catch { /* already gone */ }
    return;
  }
  try { process.kill(-pid, signal); } catch { try { process.kill(pid, signal); } catch { /* already gone */ } }
};
// Only ESRCH proves the group empty; EPERM or any other error (EIO, ...) counts as alive.
const groupAlive = pid => {
  if (process.platform === 'win32') return false;
  try { process.kill(-pid, 0); return true; } catch (error) { return error?.code !== 'ESRCH'; }
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function groupGone(pid, ms) {
  const deadline = Date.now() + ms;
  while (groupAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await delay(50);
  }
  return true;
}
// Stops npm's whole process group and resolves true only once the group is confirmed
// empty (kill(-pgid, 0) fails with ESRCH): SIGTERM, a grace period, SIGKILL, then a
// bounded wait. `immediate` skips the SIGTERM (leftovers after npm already exited).
// Windows has no process groups: taskkill /T /F ends the live tree, and its exit code alone
// proves nothing (128 when npm already exited; never the orphan of an exited cmd or node
// in between). The stop counts only once npm is gone and a process snapshot shows nothing
// it started still running (plainhand/local-update.mjs stopProcessTree). After a timeout,
// anything started since npm launched whose parent is gone also counts as possibly npm's.
// Any failure inside a stop (a helper that throws) counts as "not confirmed stopped": the
// run then ends stuck, keeping both locks, instead of escaping before it says so.
async function stopWindowsTree(child, { since = null } = {}) {
  if (!child?.pid) return true;
  try { return (await stopProcessTree(child, { platform: 'win32', graceMs: NPM_KILL_GRACE_MS, closeWaitMs: NPM_CLOSE_WAIT_MS, since })) === true; }
  catch { return false; }
}
async function stopGroup(pid, { immediate = false, child = null, since = null } = {}) {
  try {
    if (!pid) return true;
    if (process.platform === 'win32') return await stopWindowsTree(child || { pid, exitCode: null }, { since });
    if (!groupAlive(pid)) return true;
    if (!immediate) {
      killGroup(pid, 'SIGTERM');
      if (await groupGone(pid, NPM_KILL_GRACE_MS)) return true;
    }
    killGroup(pid, 'SIGKILL');
    return await groupGone(pid, NPM_CLOSE_WAIT_MS);
  } catch { return false; }
}
// Synchronous version for the exit path, where nothing asynchronous runs any more.
const pauseSync = ms => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* no wait available */ } };
// Groups a run already tried to stop (SIGTERM, then SIGKILL) and could not confirm gone:
// the run recorded itself stuck. On exit they get one more SIGKILL, but exiting never
// waits for them again.
const stuckGroups = new Set();
function killGroupsNow() {
  for (const [pid, child] of activeGroups) {
    // On Windows an exited npm's pid may already belong to another program: never
    // taskkill it. (A POSIX process group id cannot be reused while the group exists.)
    if (process.platform === 'win32' && (child?.exitCode !== null || child?.signalCode !== null)) continue;
    killGroup(pid, 'SIGKILL');
  }
  if (process.platform !== 'win32') for (const pid of stuckGroups) killGroup(pid, 'SIGKILL');
  const deadline = Date.now() + 5_000;
  while ([...activeGroups.keys()].some(groupAlive) && Date.now() < deadline) pauseSync(50);
}
process.on('exit', killGroupsNow);
// Ctrl+C or SIGTERM while npm ci or the installer runs (or while its stop is still being
// confirmed) does not exit at once: it stops it the same way a timeout does (stopGroup
// and, on Windows, the process snapshot), lets the run record the outcome (locks kept and
// marked stuck if it could not be confirmed stopped), and only then exits with the
// signal's code. Once that stop has begun, further signals are ignored until the run has
// written its locks and journal (the run itself exits with the first signal's code). With
// nothing running, it exits at once as before.
const activeRuns = new Map();
let pendingSignal = null;
const SIGNAL_CODES = { SIGINT: 130, SIGTERM: 143 };
for (const signal of Object.keys(SIGNAL_CODES)) {
  process.on(signal, () => {
    if (pendingSignal) return; // already stopping: the run exits once it has recorded the outcome
    if (!activeRuns.size) {
      killGroupsNow();
      process.exit(SIGNAL_CODES[signal]);
    }
    pendingSignal = signal;
    const what = [...new Set(activeRuns.values())].join(' and ');
    process.stderr.write(`\nStopping ${what} before exiting (${signal}); this can take a few seconds.\n`);
    for (const cancel of activeRuns.keys()) cancel();
  });
}
const exitForSignal = () => { if (pendingSignal) process.exit(SIGNAL_CODES[pendingSignal]); };

function runNpmGroup(args, { timeoutMs }) {
  const { command: npmCommand, args: npmArgs, windowsVerbatimArguments } = npmInvocation(args);
  return runGroup('npm ci', () => spawn(npmCommand, npmArgs, {
    cwd: APP_ROOT, env: process.env, stdio: childStdio(), windowsHide: true,
    detached: process.platform !== 'win32',
    ...(windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  }), { timeoutMs });
}

// Runs a child in its own process group (POSIX) and settles only once that whole group
// (on Windows: the process tree, by snapshot) is confirmed gone, or reports that it could
// not be stopped (stuck). A timeout, Ctrl+C and SIGTERM all stop it the same way.
// `onChild` attaches output handlers. With `stdioWaitMs`, an exit whose output pipes stay
// open (something it started still holds them) settles that long after the exit, once
// what is left has been stopped.
function runGroup(label, launch, { timeoutMs, onChild = null, stdioWaitMs = 0 }) {
  return new Promise(resolve => {
    let child;
    // Taken before spawn(): on Windows anything created after this whose parent is gone
    // may be the child's, including a process it started before spawn() returned.
    const launchedAt = Date.now();
    try { child = launch(); }
    catch (error) { resolve({ status: 1, error }); return; }
    const pid = child.pid;
    if (pid) activeGroups.set(pid, child);
    onChild?.(child);
    let timedOut = false;
    let interrupted = null;
    let stopping = null;
    let finished = false;
    // A timeout and a signal stop npm the same way: one stop, confirmed before settling.
    // A stop that cannot be confirmed settles the run as stuck at once: the child may
    // never exit (a signal that fails), so waiting for its close would hang forever.
    const stop = () => {
      if (stopping) return;
      stopping = stopGroup(pid, { child, since: launchedAt });
      stopping.then(quiet => { if (!quiet) done({ status: null, timedOut }); });
    };
    const cancel = () => { interrupted = interrupted || pendingSignal || 'SIGTERM'; stop(); };
    activeRuns.set(cancel, label);
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    let exitWait = null;
    // Settles only once npm's whole group is gone (or reports that it could not be
    // stopped): nothing it started may still be writing files during the next step.
    const done = async result => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(exitWait);
      // Anything npm left running in its group is stopped before the next step. On
      // Windows that is a process snapshot: any descendant, or anything started since npm
      // launched whose parent is gone, keeps the run from going on (npm's own pid, which
      // may now be someone else's, is never killed).
      const quiet = await (stopping || stopGroup(pid, { immediate: true, child, since: launchedAt }));
      activeRuns.delete(cancel);
      // A stuck Windows tree stays listed: on exit it is taskkilled once more if npm itself
      // is still running (groupAlive never waits there).
      if (quiet || process.platform !== 'win32') activeGroups.delete(pid);
      if (!quiet) {
        // Already told to stop (SIGTERM, then SIGKILL) without success: the run ends stuck,
        // and this process must be free to exit with it, never held open by the child's
        // pipes or handle.
        if (pid && process.platform !== 'win32') stuckGroups.add(pid);
        for (const stream of [child.stdin, child.stdout, child.stderr]) { try { stream?.destroy(); } catch { /* ignore */ } }
        try { child.unref?.(); } catch { /* ignore */ }
      }
      const settled = { ...result, ...(interrupted ? { interrupted } : {}) };
      resolve(quiet ? settled : { ...settled, status: null, stuck: true, pid });
    };
    if (pendingSignal) cancel();
    child.once('error', error => done({ status: 1, error }));
    child.once('close', status => done({ status: timedOut || interrupted ? null : status ?? 1, timedOut }));
    if (stdioWaitMs > 0) {
      child.once('exit', status => {
        exitWait = setTimeout(() => done({ status: timedOut || interrupted ? null : status ?? 1, timedOut }), stdioWaitMs);
      });
    }
  });
}

// The locks this run holds ({ file, token }), armed durable around every npm ci and
// installer run.
const heldLocks = [];
// True from just before npm ci (or the installer) starts until it is confirmed stopped:
// any error in that window ends the run as stuck, never with the locks released.
let npmUnconfirmed = false;

// Both locks are armed before something that may outlive this process starts (npm ci, the
// installer), so they keep everything paused until the computer restarts even if this
// process dies or cannot record "stuck" later. If they cannot be armed (a full disk),
// nothing starts.
function armLocks(what) {
  const armed = [];
  for (const lock of heldLocks) {
    if (armDurableLock(lock.file, lock.token)) { armed.push(lock); continue; }
    for (const done of armed) disarmDurableLock(done.file, done.token);
    throw Object.assign(new Error(`${what} was not started: Plainhand could not record the update in its lock file (${lock.file}); the disk may be full. Free some space, then run the update again.`), { code: 'UPDATE_ARM_FAILED' });
  }
  return armed;
}
// Runs `start` (npm ci or the installer) with both locks armed, and returns its result
// only once it is confirmed stopped; otherwise the run ends stuck.
async function runGuarded(what, start) {
  if (pendingSignal) throw interruptedError(pendingSignal, what);
  const armed = armLocks(what);
  npmUnconfirmed = true;
  const result = await start();
  if (result.stuck) throw stuckError(`${what} could not be confirmed stopped: something it started (process ${result.pid}) was still running after it was told to stop.`);
  // Confirmed stopped: the locks go back to ordinary ones, released when this run ends.
  npmUnconfirmed = false;
  for (const lock of armed) {
    if (!disarmDurableLock(lock.file, lock.token)) process.stderr.write(`Warning: could not clear the update pause in ${lock.file}; it is released when this run finishes.\n`);
  }
  if (result.interrupted) throw interruptedError(result.interrupted, what);
  return result;
}

async function installDependencies({ offline = false } = {}) {
  const args = ['ci', '--no-audit', '--no-fund', ...(offline ? ['--offline'] : [])];
  const result = await runGuarded('npm ci', () => {
    note(`→ npm ${args.join(' ')}`);
    return runNpmGroup(args, { timeoutMs: NPM_CI_TIMEOUT_MS });
  });
  if (result.timedOut) throw new Error(`npm ci failed: it did not finish within ${Math.max(1, Math.round(NPM_CI_TIMEOUT_MS / 60_000))} minutes. The app was not switched; check your connection and run the update again.`);
  if (result.status !== 0) throw new Error(`npm ci failed${offline ? ' (offline: the npm cache may not have this release)' : ''}. The app was not switched; fix the install and run the update again.`);
}

// Something an update started could not be confirmed stopped, so it may still be writing
// to the code folder. Nothing more is changed: no checkout is switched back and no second
// npm ci runs, the journal stays on disk, and both locks stay held (marked stuck, so they
// outlive this process) until the computer restarts. Then the next run finds the journal
// and finishes or undoes the update.
const STUCK_ADVICE = 'Plainhand changed nothing more and keeps updates paused so nothing is overwritten while it may still be running. Restart your computer, then run the update again: it will pick up where this one stopped.';
function stuckError(message) {
  return Object.assign(new Error(`${message}\n${STUCK_ADVICE}`), { code: 'UPDATE_STUCK', stuck: true });
}
const isStuck = error => error?.code === 'UPDATE_STUCK';
// Stopped by Ctrl+C or SIGTERM while npm ci ran; npm was confirmed stopped. Nothing more is
// changed (no switch back, no second npm ci): the journal stays unfinished, so the next run
// finishes or undoes the update.
function interruptedError(signal, what = 'npm ci') {
  return Object.assign(new Error(`The update was stopped (${signal}) while ${what} ran; ${what} was stopped. Run the update again: it will pick up where this one stopped.`), { code: 'UPDATE_INTERRUPTED', signal });
}
const isHalt = error => isStuck(error) || error?.code === 'UPDATE_INTERRUPTED';

// After a failed install on the new code, put the previous code back and make its
// dependencies match it again, so the install is never left half-switched.
async function restorePreviousCheckout(previousRef, previousVersion, { offline = false, install = true } = {}) {
  const switched = git(['checkout', '--quiet', '--detach', previousRef], { allowFailure: true }) !== null;
  if (!switched) return `The code could not be switched back automatically. Run git checkout ${previousRef} and npm ci in ${APP_ROOT}.`;
  if (!install) return `The code is still on ${previousVersion}. Your workspace files were not touched.`;
  try {
    await installDependencies({ offline });
    return `The code was switched back to ${previousVersion} and its components were reinstalled. Your workspace files were not touched.`;
  } catch (error) {
    if (isHalt(error)) throw error;
    return `The code was switched back to ${previousVersion}, but its components could not be reinstalled. Run npm ci in ${APP_ROOT} before starting Plainhand. Your workspace files were not touched.`;
  }
}

// Asks a Plainhand server running on this workspace to stop accepting changes and to
// finish the ones it already started, before this run changes anything. Its answer comes
// only once those writes (and any automatic publish) have finished. This runs before the
// update looks at (or repairs) any workspace state. No server: nothing to wait for. A
// server that is running but does not confirm with 200 { ok: true } (an older Plainhand
// without this handshake answers 404, or it does not answer at all) stops the update
// before anything is touched: changing the workspace under it is not safe.
async function freezeAndDrainServer() {
  const file = path.join(dataRoot, LOCAL_API_FILE);
  let info;
  try {
    if (!lstatSync(file).isFile()) return { status: 'none' };
    info = JSON.parse(readFileSync(file, 'utf8'));
  } catch { return { status: 'none' }; }
  const port = Number(info?.port);
  const pid = Number(info?.pid);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof info?.mcpToken !== 'string' || !info.mcpToken) return { status: 'none' };
  const hasPid = Number.isInteger(pid) && pid > 0;
  // A dead pid, or a live one whose boot id or start time disagrees with the record
  // (the computer restarted, or another program now has that pid), is a file left
  // behind by a server that is gone: it must never hold up an update.
  if (hasPid && isLockStale(info)) return { status: 'none' };
  const answer = await new Promise(resolve => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/api/internal/freeze-drain',
      headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', 'Content-Length': 2, 'x-plainhand-mcp-token': info.mcpToken },
    }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { if (body.length < 65536) body += chunk; });
      res.once('end', () => resolve({ code: res.statusCode, body }));
      res.once('error', error => resolve({ error }));
    });
    const deadline = setTimeout(() => { req.destroy(new Error('timeout')); }, FREEZE_DRAIN_TIMEOUT_MS);
    req.once('error', error => resolve({ error }));
    req.once('close', () => clearTimeout(deadline));
    req.end('{}');
  });
  if (answer.code === 200) {
    let parsed = null;
    try { parsed = JSON.parse(answer.body || ''); } catch { parsed = null; }
    if (parsed?.ok === true) return { status: 'drained' };
  }
  // Nothing listens and no live process claims the port: the server is gone.
  if (answer.error?.code === 'ECONNREFUSED' && !hasPid) return { status: 'none' };
  const what = answer.code === 404
    ? 'is an older version that cannot pause its work for an update'
    : `did not confirm it paused its work${answer.code ? ` (it answered ${answer.code})` : answer.error ? ` (${answer.error.code || answer.error.message})` : ''}`;
  throw new Error(`Plainhand is running${hasPid ? ` (process ${pid}, port ${port})` : ` (port ${port})`} and ${what}. Nothing was changed. Stop Plainhand first (type plainhand stop), then run the ${command === 'rollback' ? 'rollback' : 'update'} again.`);
}

// One update or rollback per install. The in-app updater already holds the lock and
// passes its token; a CLI run takes the lock itself and releases it when it finishes.
// Every run also holds the install lock for the code folder, so two workspaces sharing
// one app or checkout never switch it at the same time.
//
// A run that is not stuck has confirmed everything it started stopped, so it releases its
// own locks even if clearing the durable mark failed (allowProtected).
//
// A stuck run (UPDATE_STUCK: something it started could not be confirmed stopped) releases
// neither lock: both are marked stuck on disk so they outlive this process, the running
// server stays frozen, and no other update or rollback can start until the computer
// restarts. The in-app updater's own workspace lock stays with the server, which sees the
// stuck exit and keeps it.
async function withUpdateLock(run) {
  const inherited = process.env[LOCK_TOKEN_ENV];
  let stuck = false;
  // An error while npm ci is not confirmed stopped is a stuck run, whatever it says.
  const asStuck = error => (isStuck(error) || !npmUnconfirmed ? error : Object.assign(error instanceof Error ? error : new Error(String(error)), { code: 'UPDATE_STUCK', stuck: true }));
  const mark = (file, token, error) => {
    if (!markLockStuck(file, token, { reason: error.message })) process.stderr.write(`Warning: could not mark ${file} as stuck; it stays armed and keeps updates paused until the computer restarts.\n`);
  };
  const guarded = async ({ drain }) => {
    const installLock = acquireInstallLock(APP_ROOT, { source: `cli:${command}` });
    heldLocks.push({ file: installLockPath(APP_ROOT), token: installLock.token });
    try {
      // The in-app updater's own server has already paused and drained its writes.
      if (drain) await freezeAndDrainServer();
      const recovered = await recoverInterruptedUpdate();
      if (recovered?.status === 'recovered') note(recovered.message);
      return await run();
    } catch (raw) {
      const error = asStuck(raw);
      if (isStuck(error)) {
        stuck = true;
        mark(installLockPath(APP_ROOT), installLock.token, error);
      }
      throw error;
    } finally { if (!stuck) releaseInstallLock(APP_ROOT, installLock.token, { allowProtected: true }); }
  };
  if (inherited && holdsUpdateLock(dataRoot, inherited)) {
    heldLocks.push({ file: updateLockPath(dataRoot), token: inherited });
    try { return await guarded({ drain: false }); }
    catch (error) {
      // The in-app updater's server keeps its own lock; it is marked stuck as well, so it
      // also outlives that server.
      if (stuck) mark(updateLockPath(dataRoot), inherited, error);
      throw error;
    }
  }
  const lock = acquireUpdateLock(dataRoot, { source: `cli:${command}` });
  heldLocks.push({ file: updateLockPath(dataRoot), token: lock.token });
  try { return await guarded({ drain: true }); }
  catch (error) {
    if (stuck) mark(updateLockPath(dataRoot), lock.token, error);
    throw error;
  } finally { if (!stuck) releaseUpdateLock(dataRoot, lock.token, { allowProtected: true }); }
}

// Run the installer from a temporary copy outside APP_ROOT so replacing the app folder
// never collides with an open script handle or cwd lock (important on Windows). Its
// output streams through as before (the in-app updater reads progress from it), and its
// last lines are kept so a failure can say why ("is Plainhand still running?", disk full).
async function runInstallerScript(version) {
  const scriptName = process.platform === 'win32' ? 'install.ps1' : 'install.sh';
  const source = path.join(APP_ROOT, scriptName);
  const staging = mkdtempSync(path.join(os.tmpdir(), 'plainhand-installer-'));
  const copy = path.join(staging, scriptName);
  const environment = { ...process.env, PLAINHAND_VERSION: version };
  if (!environment.PLAINHAND_HOME && path.basename(APP_ROOT) === 'app') {
    environment.PLAINHAND_HOME = path.dirname(APP_ROOT);
  }
  // The installer replaces the code folder and runs its own npm ci, so it is guarded like
  // npm ci: both locks are armed before it starts, it runs in its own process group, and a
  // timeout, Ctrl+C or SIGTERM stops that whole group (or, on Windows, its process tree)
  // and confirms it gone before the locks go back to ordinary ones. If that cannot be
  // confirmed, the run ends stuck and keeps both locks.
  let stuck = false;
  try {
    copyFileSync(source, copy);
    const [command, args] = process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', copy, '--no-start']]
      : ['sh', [copy, '--no-start']];
    let tail = '';
    const forward = target => chunk => {
      const text = String(chunk);
      tail = (tail + text).slice(-8192);
      (flags.json ? process.stderr : target).write(text);
    };
    let result;
    try {
      result = await runGuarded('the installer', () => runGroup('the installer', () => spawn(command, args, {
        cwd: staging, env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
        detached: process.platform !== 'win32',
      }), {
        timeoutMs: INSTALLER_TIMEOUT_MS,
        stdioWaitMs: INSTALLER_STDIO_WAIT_MS,
        onChild: child => {
          child.stdout?.on('data', forward(process.stdout));
          child.stderr?.on('data', forward(process.stderr));
        },
      }));
    } catch (error) {
      if (isStuck(error)) stuck = true;
      throw error;
    }
    const lastLines = () => tail.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-6).join('\n');
    if (result.error) return { status: 1, detail: result.error.message };
    if (result.timedOut) return { status: 1, detail: `${lastLines() ? `${lastLines()}\n` : ''}The installer did not finish within ${Math.max(1, Math.round(INSTALLER_TIMEOUT_MS / 60_000))} minutes and was stopped.` };
    return { status: result.status ?? 1, detail: result.status === 0 ? '' : lastLines() };
  } finally {
    // Left in place while the installer may still be running from it.
    if (!stuck) { try { rmSync(staging, { recursive: true, force: true }); } catch { /* best-effort cleanup */ } }
  }
}

function lockfileChanged(fromRef, toRef) {
  if (!fromRef || !toRef) return true;
  const changed = git(['diff', '--name-only', fromRef, toRef, '--', 'package-lock.json'], { allowFailure: true });
  return changed === null || changed !== '';
}

// ── check ───────────────────────────────────────────────────────

function check() {
  const version = readVersion();
  const tags = checkout() ? remoteTags(resolveRemote()) : null;
  if (tags?.length === 0) throw new Error('No release tag (vX.Y.Z) was found.');
  const release = checkout() ? tags?.[0] || null : latestInstallerRelease();
  const newer = release && compareVersions(release, version) > 0;
  if (flags.json) { say(JSON.stringify({ kind: checkout() ? 'checkout' : 'installer', version, latest: release, updateAvailable: Boolean(newer) })); return; }
  say(`Plainhand ${version || 'unknown'} (${checkout() ? 'git checkout' : 'installed'} at ${APP_ROOT}).`);
  if (!release) say('No release tag found; check your connection.');
  else if (newer) say(`Version ${release} is available. Update with: ${checkout() ? 'npm run update' : 'plainhand update'}`);
  else say('This is the newest release.');
}

// Installer copies have no git history, so the newest release comes from GitHub.
function latestInstallerRelease() {
  const result = spawnSync('curl', ['-fsSL', '-m', '15', GITHUB_LATEST], { encoding: 'utf8', timeout: 20000 });
  if (result.status !== 0) return null;
  try { return JSON.parse(result.stdout).tag_name || null; } catch { return null; }
}

// The way install.sh finds the newest release: the release page's redirect, which is not
// subject to the GitHub API's per-address rate limit (offices and shared connections hit it).
function latestReleaseFromRedirect() {
  const result = spawnSync('curl', ['-fsSLI', '-m', '15', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null', '-w', '%{url_effective}', 'https://github.com/akhan157/Plainhand/releases/latest'], { encoding: 'utf8', timeout: 20000 });
  if (result.status !== 0) return null;
  return /\/releases\/tag\/(v\d+\.\d+\.\d+)$/.exec(String(result.stdout).trim())?.[1] || null;
}

// ── apply: git checkout ─────────────────────────────────────────

async function applyCheckout() {
  const steps = [];
  const step = (label, run) => { if (flags.json) process.stderr.write(`step: ${label}\n`); const at = Date.now(); const value = run(); steps.push({ step: label, ms: Date.now() - at }); return value; };

  const dirty = step('check for local changes', () => git(['status', '--porcelain', '--untracked-files=no']));
  if (dirty && !flags.force) throw new Error(`This checkout has changes to versioned files:\n${dirty}\nCommit or stash them (or pass --force), then run the update again.`);
  const previousRef = step('read current version', () => git(['rev-parse', 'HEAD']));
  const previousVersion = readVersion();
  const remote = resolveRemote();
  const requested = typeof flags.version === 'string' ? flags.version : newestRelease();

  if (!git(['rev-parse', '--verify', '--quiet', `${requested}^{commit}`], { allowFailure: true })) {
    if (flags.offline) throw new Error(`${requested} is not in this checkout and --offline was given.`);
    step('fetch releases', () => git(['fetch', '--tags', '--force', remote]));
  }
  const targetRef = step('resolve release', () => git(['rev-parse', `${requested}^{commit}`]));
  const targetVersion = (git(['show', `${targetRef}:VERSION`], { allowFailure: true }) || '').trim().split(/\s+/)[0] || requested;

  // Never move a checkout backwards by accident: without --version the newest tag can be
  // behind a development checkout, and a release older than this updater cannot finish
  // the update (it has no lib/plainhand-update.mjs to migrate with).
  const behind = targetRef !== previousRef && git(['merge-base', '--is-ancestor', targetRef, previousRef], { allowFailure: true }) !== null;
  if (behind && typeof flags.version !== 'string') {
    note(`This checkout (${previousVersion}, ${previousRef.slice(0, 7)}) is already newer than the latest release ${requested}. Nothing to update.`);
    return { status: 'current', install: 'checkout', previousRef, previousVersion, ref: previousRef, version: previousVersion, record: null, steps };
  }
  if (targetRef !== previousRef && git(['cat-file', '-e', `${targetRef}:lib/plainhand-update.mjs`], { allowFailure: true }) === null && !flags.force) {
    throw new Error(`${requested} predates the Plainhand updater, so it cannot be installed with plainhand update. Nothing was changed. Pass --force to switch anyway, or run git checkout ${requested} yourself.`);
  }

  // The journal entry is written before the code changes, so an update cut off half-way
  // is found and undone by the next run (recoverInterruptedUpdate). It also stays as the
  // record a rollback reads. Re-applying the release already checked out records nothing:
  // its previousRef would be the current commit, and the next rollback would then
  // "return" to the same version instead of the real previous one.
  const record = { kind: 'update', install: 'checkout', at: new Date().toISOString(), previousRef, previousVersion, ref: targetRef, version: targetVersion, backup: { ref: previousRef, version: previousVersion }, migration: null, steps, status: 'switching' };
  const directory = targetRef === previousRef ? null : recordUpdate(record);
  if (targetRef === previousRef) {
    note(`Already at ${requested} (${targetVersion}). Checking the workspace.`);
  } else {
    try { step('switch code', () => git(['checkout', '--quiet', '--detach', targetRef])); }
    catch (error) {
      const restored = await restorePreviousCheckout(previousRef, previousVersion, { offline: Boolean(flags.offline), install: false });
      writeRecord(directory, { ...record, status: 'reverted', error: error.message });
      throw new Error(`${error.message}\n${restored}`);
    }
    const needsInstall = lockfileChanged(previousRef, targetRef) || !existsSync(path.join(APP_ROOT, 'node_modules', 'playwright'));
    const ranInstall = needsInstall && !flags['no-install'];
    if (ranInstall) {
      const at = Date.now();
      try { await installDependencies({ offline: Boolean(flags.offline) }); }
      catch (error) {
        // The journal stays "switching" (marked stuck): after a restart the next run
        // returns the code to the previous version.
        // Stopped by a signal: the journal stays "switching" too, and the next run undoes it.
        if (isStuck(error)) { writeStuckRecord(directory, { ...record, error: error.message }); throw error; }
        if (isHalt(error)) throw error;
        let restored;
        // npm ci never started when the locks could not be armed: the components still
        // match the previous version, so nothing is reinstalled.
        try { restored = await restorePreviousCheckout(previousRef, previousVersion, { offline: Boolean(flags.offline), install: error?.code !== 'UPDATE_ARM_FAILED' }); }
        catch (restoreError) { if (isStuck(restoreError)) writeStuckRecord(directory, { ...record, error: restoreError.message }); throw restoreError; }
        const back = git(['rev-parse', 'HEAD'], { allowFailure: true }) === previousRef;
        writeRecord(directory, { ...record, status: back ? 'reverted' : 'switching', error: error.message });
        throw new Error(`${error.message}\n${restored}`);
      }
      steps.push({ step: 'install dependencies', ms: Date.now() - at });
    }
    // The new code must load (every module it imports, with its installed components)
    // before the workspace is migrated for it.
    if (existsSync(path.join(APP_ROOT, 'plainhand-server.mjs')) && !flags['no-install']) {
      const loads = appLoads(APP_ROOT);
      if (!loads.ok) {
        // Components are reinstalled for the previous version only if this run changed them.
        let restored;
        try { restored = await restorePreviousCheckout(previousRef, previousVersion, { offline: Boolean(flags.offline), install: ranInstall }); }
        catch (restoreError) { if (isStuck(restoreError)) writeStuckRecord(directory, { ...record, error: restoreError.message }); throw restoreError; }
        const back = git(['rev-parse', 'HEAD'], { allowFailure: true }) === previousRef;
        writeRecord(directory, { ...record, status: back ? 'reverted' : 'switching', error: loads.detail });
        throw new Error(`The new version does not start: ${loads.detail}. The app was not switched.\n${restored}`);
      }
    }
    writeRecord(directory, { ...record, steps, status: 'migrating' });
  }
  record.status = 'migrating';
  let outcome = null;
  if (flags['no-migrate']) steps.push({ step: 'migrate workspace state', ms: 0, skipped: true });
  else {
    const at = Date.now();
    if (flags.json) process.stderr.write('step: migrate workspace state\n');
    try { outcome = runMigrate(APP_ROOT); }
    catch (error) { if (directory) writeRecord(directory, { ...record, status: 'migration failed', error: error.message }); throw error; }
    steps.push({ step: 'migrate workspace state', ms: Date.now() - at });
  }

  const migration = outcome?.status === 'migrated' ? { at: new Date().toISOString(), from: outcome.from, to: outcome.to, backup: outcome.backup } : null;
  if (directory) writeRecord(directory, { ...record, migration, steps, status: 'complete' });
  return { status: directory ? 'updated' : 'current', install: 'checkout', previousRef, previousVersion, ref: targetRef, version: targetVersion, record: directory ? path.relative(dataRoot, directory) : null, steps };
}

// ── apply: installer app ────────────────────────────────────────

async function applyInstaller() {
  const steps = [];
  const step = (label, run) => { if (flags.json) process.stderr.write(`step: ${label}\n`); const at = Date.now(); const value = run(); steps.push({ step: label, ms: Date.now() - at }); return value; };
  const previousVersion = readVersion();
  const requested = typeof flags.version === 'string' ? flags.version : 'latest';
  // install.sh expects latest, main or a vX.Y.Z tag.
  let version = requested !== 'latest' && requested !== 'main' && !/^v\d/.test(requested) ? `v${requested}` : requested;
  if (flags.offline) throw new Error('Installing a release needs the network; the installer downloads the release and its dependencies.');
  // The newest release is looked up here, before anything is recorded or replaced: offline,
  // the person gets one plain sentence instead of the installer's advice for developers
  // (which named PLAINHAND_VERSION=main, the unreleased development version). The installer
  // then gets that exact tag, so the installed version is checked against it below.
  if (version === 'latest') {
    const latest = latestInstallerRelease() || latestReleaseFromRedirect();
    if (!latest || !/^v\d+\.\d+\.\d+$/.test(latest)) throw new Error('Plainhand could not reach GitHub to find the newest release. Check your internet connection, then run plainhand update again. Nothing was changed.');
    version = latest;
  }
  // Journaled before the installer runs. The installer keeps the previous app in
  // <app>.prev until the new one is in place and checked.
  const record = { kind: 'update', install: 'installer', at: new Date().toISOString(), previousVersion, version: null, requested: version, backup: { app: `${APP_ROOT}.prev`, version: previousVersion }, migration: null, steps, status: 'installing' };
  const directory = recordUpdate(record);
  try {
    if (flags.json) process.stderr.write('step: download and install code\n');
    const at = Date.now();
    const result = await runInstallerScript(version);
    steps.push({ step: 'download and install code', ms: Date.now() - at });
    if (result.status !== 0) throw new Error(`${result.detail ? `${result.detail}\n` : ''}The installer did not finish. Your workspace was not touched.`);
    // The installer swaps the app folder only after its own checks pass; confirm the result
    // is a whole Plainhand install before treating the update as done.
    const installed = readVersion();
    if (!installed || !existsSync(path.join(APP_ROOT, 'plainhand-server.mjs')) || !existsSync(path.join(APP_ROOT, 'lib', 'plainhand-update.mjs'))) {
      throw new Error('The installer did not finish: the installed app is incomplete. Your workspace was not touched.');
    }
    const loads = appLoads(APP_ROOT);
    if (!loads.ok) throw new Error(`The installer did not finish: the installed app does not start (${loads.detail}). Your workspace was not touched.`);
    const pinned = /^v\d/.test(version) ? version.replace(/^v/, '') : null;
    if (pinned && compareVersions(installed, pinned) !== 0) {
      throw new Error(`The installer did not finish: ${installed} is installed instead of ${pinned}. Your workspace was not touched.`);
    }
  } catch (error) {
    // Stuck: the journal stays "installing" (marked stuck) for the next run after a
    // restart. Stopped by a signal: it stays "installing" too; the next run settles it.
    if (isStuck(error)) { writeStuckRecord(directory, { ...record, error: error.message }); throw error; }
    if (isHalt(error)) throw error;
    const now = readVersion();
    writeRecord(directory, { ...record, status: now && compareVersions(now, previousVersion) !== 0 ? 'migration failed' : 'reverted', version: now, error: error.message });
    throw error;
  }
  const currentVersion = readVersion();
  // Recorded before the migration, like a checkout update, so a failed migration still
  // leaves rollback the previous version to return to.
  record.version = currentVersion;
  record.status = 'migrating';
  writeRecord(directory, record);
  const at = Date.now();
  if (flags.json) process.stderr.write('step: migrate workspace state\n');
  let outcome;
  try { outcome = runMigrate(APP_ROOT); }
  catch (error) { writeRecord(directory, { ...record, status: 'migration failed', error: error.message }); throw error; }
  steps.push({ step: 'migrate workspace state', ms: Date.now() - at });
  const migration = outcome?.status === 'migrated' ? { at: new Date().toISOString(), from: outcome.from, to: outcome.to, backup: outcome.backup } : null;
  writeRecord(directory, { ...record, migration, steps, status: 'complete' });
  return { status: compareVersions(currentVersion, previousVersion) > 0 ? 'updated' : 'current', install: 'installer', previousVersion, version: currentVersion, record: path.relative(dataRoot, directory), steps };
}

// ── apply ───────────────────────────────────────────────────────

async function apply() {
  const started = Date.now();
  const result = checkout() ? await applyCheckout() : await applyInstaller();
  result.totalMs = Date.now() - started;
  if (flags.json) { say(JSON.stringify(result)); return result; }
  say(heading(result.status === 'updated' ? `Plainhand ${result.version} installed` : `Plainhand ${result.version} is already installed`));
  for (const item of result.steps) say(`  ${item.skipped ? 'skipped' : `${String(item.ms).padStart(6)} ms`}  ${item.step}`);
  if (!result.record) return result;
  say(`\nYour profile, stories, applications, settings and connections are in ${dataRoot}; this update did not rewrite them.`);
  say(`Update record: ${result.record}`);
  say(`\nRestart Plainhand to finish: type plainhand stop, then plainhand (if you kept it in a window with --foreground, press Ctrl+C in that window first)`);
  return result;
}

// ── rollback ────────────────────────────────────────────────────

async function rollback() {
  const record = latestUpdate();
  const requested = typeof flags.version === 'string' ? flags.version : null;
  const steps = [];
  const step = async (label, run) => { const at = Date.now(); const value = await run(); steps.push({ step: label, ms: Date.now() - at }); return value; };

  // Which code we return to, and which workspace state that release understands.
  let targetRef = null, targetVersion = null;
  if (checkout()) {
    targetRef = requested || record?.previousRef || null;
    if (!targetRef) throw new Error('No update record names the previous version. Pass --version vX.Y.Z to choose the release to return to.');
    if (!git(['rev-parse', '--verify', '--quiet', `${targetRef}^{commit}`], { allowFailure: true })) {
      if (flags.offline) throw new Error(`${targetRef} is not in this checkout and --offline was given.`);
      await step('fetch the previous release', async () => git(['fetch', '--tags', '--force', resolveRemote()]));
    }
    targetRef = git(['rev-parse', `${targetRef}^{commit}`]);
    targetVersion = (git(['show', `${targetRef}:VERSION`], { allowFailure: true }) || '').trim().split(/\s+/)[0] || null;
  } else {
    targetVersion = record?.previousVersion || (requested ? String(requested).replace(/^v/, '') : null);
    if (!targetVersion) throw new Error('This install has no previous version recorded. Pass --version vX.Y.Z to choose the release to return to.');
  }

  // The current code's migrations and workspace reader are loaded now, before the code
  // changes: they understand the newer state and can step it down, and modules already
  // in memory keep working after the files on disk are replaced.
  const migrationsModule = await migrations(APP_ROOT);
  const workspace = await workspaceFor();
  const releaseVersion = readVersion();
  const status = await migrationsModule.migrationStatus(workspace);
  const wanted = flags.to ? Number(flags.to) : targetVersion ? migrationsModule.stateVersionForRelease(targetVersion) : null;
  const needsRestore = status.version !== null && wanted !== null && status.version > wanted;

  // The rollback is journaled before the code changes ("rolling-back", with the version it
  // starts from), so one cut off half-way is undone by the next apply or rollback.
  const fromRef = checkout() ? git(['rev-parse', 'HEAD']) : null;
  const journal = { kind: 'rollback', install: checkout() ? 'checkout' : 'installer', at: new Date().toISOString(), fromRef, fromVersion: releaseVersion, targetRef, targetVersion, snapshot: null, stage: 'switching', steps, status: 'rolling-back' };
  const journalDir = recordUpdate(journal);
  const journalEnd = (status, extra = {}) => { try { writeRecord(journalDir, { ...journal, ...extra, steps, status, finishedAt: new Date().toISOString() }); } catch { /* the journal is best effort once the run is over */ } };

  // 1. The code goes back first, and is checked. If that fails, the workspace state has
  //    not been touched, so the current release keeps working on the state it wrote.
  if (checkout()) {
    const currentRef = fromRef;
    const currentVersion = readVersion();
    const ranInstall = lockfileChanged(targetRef, currentRef) && !flags['no-install'];
    try {
      await step('switch code back', async () => git(['checkout', '--quiet', '--detach', targetRef]));
      if (ranInstall) {
        const at = Date.now();
        await installDependencies({ offline: Boolean(flags.offline) });
        steps.push({ step: 'install dependencies', ms: Date.now() - at });
      }
      if (git(['rev-parse', 'HEAD'], { allowFailure: true }) !== targetRef || (targetVersion && readVersion() !== targetVersion)) {
        throw new Error(`The code could not be switched to ${targetVersion || targetRef.slice(0, 7)}.`);
      }
      if (existsSync(path.join(APP_ROOT, 'plainhand-server.mjs')) && !flags['no-install']) {
        const loads = appLoads(APP_ROOT);
        if (!loads.ok) throw new Error(`${targetVersion || targetRef.slice(0, 7)} does not start here: ${loads.detail}.`);
      }
    } catch (error) {
      // Stuck: the code is left where it is and the journal stays "rolling-back" (marked
      // stuck), so the next run after a restart finishes undoing it.
      if (isStuck(error)) { writeStuckRecord(journalDir, { ...journal, steps, error: error.message }); throw error; }
      // Stopped by a signal: the journal stays "rolling-back"; the next run undoes it.
      if (isHalt(error)) throw error;
      let back = '';
      try {
        back = currentRef ? await restorePreviousCheckout(currentRef, currentVersion || currentRef.slice(0, 7), { offline: Boolean(flags.offline), install: ranInstall && error?.code !== 'UPDATE_ARM_FAILED' }) : '';
      } catch (restoreError) {
        if (isStuck(restoreError)) writeStuckRecord(journalDir, { ...journal, steps, error: restoreError.message });
        throw restoreError;
      }
      const restoredCode = !currentRef || git(['rev-parse', 'HEAD'], { allowFailure: true }) === currentRef;
      // Left "rolling-back" when the code could not be put back: the next run finishes that.
      if (restoredCode) journalEnd('reverted', { error: error.message });
      throw new Error(`${error.message}\nThe rollback stopped before changing your workspace state. ${back}`);
    }
  } else {
    note(`\nRestoring the previous app: PLAINHAND_VERSION=v${targetVersion} (the installer replaces the code folder and keeps the workspace).`);
    const at = Date.now();
    let result;
    try { result = await runInstallerScript(`v${targetVersion}`); }
    catch (error) {
      // Stuck: the journal stays "rolling-back" (marked stuck); stopped by a signal or not
      // started (the locks could not be armed), it is settled by the next run as well.
      if (isStuck(error)) writeStuckRecord(journalDir, { ...journal, steps, error: error.message });
      else if (error?.code === 'UPDATE_ARM_FAILED') journalEnd('reverted', { error: error.message });
      throw error;
    }
    const stillFrom = () => compareVersions(readVersion(), releaseVersion) === 0;
    if (result.status !== 0) {
      if (stillFrom()) journalEnd('reverted', { error: result.detail || 'installer failed' });
      throw new Error(`${result.detail ? `${result.detail}\n` : ''}The previous version could not be installed. Your workspace state was not changed. Run the installer with PLAINHAND_VERSION=v${targetVersion} when you are online, then run plainhand rollback again.`);
    }
    const installed = readVersion();
    if (!installed || compareVersions(installed, targetVersion) !== 0 || !existsSync(path.join(APP_ROOT, 'plainhand-server.mjs'))) {
      if (stillFrom()) journalEnd('reverted', { error: `found ${installed || 'an incomplete app'}` });
      throw new Error(`The previous version could not be installed (found ${installed || 'an incomplete app'} instead of ${targetVersion}). Your workspace state was not changed.`);
    }
    const loads = appLoads(APP_ROOT);
    if (!loads.ok) throw new Error(`The previous version was installed but does not start (${loads.detail}). Your workspace state was not changed. Run plainhand update to return to the newer version.`);
    steps.push({ step: 'install previous version', ms: Date.now() - at });
  }

  // 2. Only now is the state stepped down to what that release understands. A copy of the
  //    current state file is kept first, so a failure here names the exact file to restore.
  let restored = { restoredTo: null, skipped: wanted === null ? `no recorded state version for ${targetVersion}; pass --to to choose one` : `workspace state ${status.version ?? 'not migrated'} is already what ${targetVersion} understands` };
  if (needsRestore) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const snapshotDir = path.join(dataRoot, UPDATE_ROOT, `rollback-${stamp}`);
    const stateFile = path.join(dataRoot, 'data', 'plainhand', 'workspace.json');
    mkdirSync(snapshotDir, { recursive: true });
    const hasState = existsSync(stateFile);
    if (hasState) copyFileSync(stateFile, path.join(snapshotDir, 'workspace.json'));
    // The journal names the copy before the state changes.
    journal.stage = 'restoring';
    journal.snapshot = hasState ? path.relative(dataRoot, path.join(snapshotDir, 'workspace.json')) : null;
    writeRecord(journalDir, { ...journal, steps });
    try {
      restored = await step('restore workspace state', async () => migrationsModule.rollbackWorkspace(workspace, { to: wanted, appVersion: releaseVersion }));
    } catch (error) {
      journalEnd('rollback failed', { error: error.message });
      throw new Error(`${error.message}\nThe code was switched back to ${targetVersion}, but its workspace state could not be restored. Your state before the rollback is saved in ${path.join(snapshotDir, 'workspace.json')}. Run plainhand rollback --to ${wanted} again, or copy that file back to ${stateFile} and update to ${releaseVersion || 'the newer release'} again.`);
    }
  }
  journalEnd('rolled back', { stage: 'done', restoredState: restored?.restoredTo ?? null });

  const result = { status: 'rolled back', restoredState: restored?.restoredTo ?? null, stateBackups: restored?.backups ?? [], version: readVersion(), steps, totalMs: steps.reduce((sum, item) => sum + item.ms, 0) };
  if (flags.json) { say(JSON.stringify(result)); return result; }
  say(heading(`Rolled back to Plainhand ${result.version}`));
  if (restored?.restoredTo === null || restored?.restoredTo === undefined) say(`  workspace state  ${restored?.skipped || 'unchanged'}`);
  else {
    say(`  workspace state  restored to version ${restored.restoredTo}`);
    for (const item of restored.backups || []) {
      // A workspace this release created has no pre-update file: it was stepped down explicitly.
      if (item.downgraded) say(`  stepped down to version ${item.stateVersion}; the newer state is backed up in ${item.backup}${item.approvalsReset ? ` (${item.approvalsReset} approval${item.approvalsReset === 1 ? '' : 's'} to review again)` : ''}`);
      else say(`  from ${item.backup}`);
    }
  }
  for (const item of steps) say(`  ${String(item.ms).padStart(6)} ms  ${item.step}`);
  say(`\nRestart Plainhand: type plainhand stop, then plainhand (if you kept it in a window with --foreground, press Ctrl+C in that window first)`);
  return result;
}

// ── migrate / status ────────────────────────────────────────────

async function migrate() {
  const { migrateWorkspace, migrationStatus } = await migrations(APP_ROOT);
  const workspace = await workspaceFor();
  const result = await migrateWorkspace(workspace);
  if (flags.json) { say(JSON.stringify(result)); return result; }
  if (result.status === 'empty') say('No workspace yet; nothing to migrate.');
  else if (result.status === 'current') say(`Workspace state is version ${result.version}; nothing to migrate.`);
  else {
    say(`Workspace state migrated ${result.from} → ${result.to}: ${result.steps.map(item => item.name).join(', ')}`);
    say(`Backup of the previous state: ${result.backup}`);
  }
  return result;
}

async function status() {
  const { migrationStatus, STATE_VERSION } = await migrations(APP_ROOT);
  const state = await migrationStatus(await workspaceFor());
  const record = latestUpdate();
  const summary = {
    app: { root: APP_ROOT, kind: checkout() ? 'checkout' : 'installer', version: readVersion() },
    workspace: dataRoot,
    state: { version: state.version, current: STATE_VERSION, pending: state.pending.map(item => `${item.from} → ${item.to} ${item.name}`), corrupt: state.corrupt },
    lastUpdate: record ? { at: record.at, version: record.version, previousVersion: record.previousVersion || null } : null,
  };
  if (flags.json) { say(JSON.stringify(summary)); return summary; }
  say(`Plainhand ${summary.app.version || 'unknown'} (${summary.app.kind}) at ${APP_ROOT}`);
  say(`Workspace ${dataRoot}`);
  say(`State version ${state.version ?? 'none'}${state.corrupt ? ' (unreadable)' : ''}${state.pending.length ? `; ${state.pending.length} migration(s) run on next start` : ''}`);
  if (record) say(`Last update ${record.at}: ${record.previousVersion || '?'} → ${record.version}`);
  return summary;
}

// ── main ────────────────────────────────────────────────────────

try {
  if (command === 'check') check();
  else if (command === 'apply') await withUpdateLock(apply);
  else if (command === 'rollback') await withUpdateLock(rollback);
  else if (command === 'migrate') await migrate();
  else await status();
  exitForSignal();
} catch (error) {
  console.error(`\n${error.message}`);
  // A marker the in-app updater reads: the run is stuck, not merely failed.
  if (isStuck(error)) console.error('stuck: UPDATE_STUCK');
  exitForSignal();
  process.exit(1);
}
