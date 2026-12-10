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
// running on older state.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runNpm } from './npm-command.mjs';
import { acquireUpdateLock, holdsUpdateLock, LOCK_TOKEN_ENV, releaseUpdateLock } from './update-lock.mjs';

// PLAINHAND_APP_ROOT points the updater at another install (tests use a throwaway
// checkout or installer folder); by default it is the folder this file lives in.
const APP_ROOT = process.env.PLAINHAND_APP_ROOT
  ? path.resolve(process.env.PLAINHAND_APP_ROOT)
  : path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DEFAULT_REMOTE = 'https://github.com/akhan157/Plainhand.git';
const GITHUB_LATEST = 'https://api.github.com/repos/akhan157/Plainhand/releases/latest';
const UPDATE_ROOT = 'data/plainhand/backups';
const GIT_TIMEOUT = 120000;
// npm ci gets its own limit; the in-app updater's overall limit is longer
// (plainhand/local-update.mjs passes PLAINHAND_NPM_CI_TIMEOUT_MS).
const NPM_CI_TIMEOUT_MS = Number(process.env.PLAINHAND_NPM_CI_TIMEOUT_MS) > 0 ? Number(process.env.PLAINHAND_NPM_CI_TIMEOUT_MS) : 10 * 60_000;
// Records a finished update leaves behind; "switching"/"installing" are in-progress
// journal entries and "reverted"/"recovered"/"abandoned" never name a code to return to.
const ROLLBACK_STATUSES = new Set(['complete', 'migrating', 'migration failed', undefined]);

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
  writeFileSync(temp, JSON.stringify(plain, null, 2) + '\n');
  renameSync(temp, file);
}

// An update cut off before it finished (the process was killed, the computer lost power)
// left a journal entry in "switching" or "installing". Runs under the update lock, so the
// run that wrote it is gone. A checkout is put back on the commit it was on before the
// switch; an installer run is either finished (the new version is in place) or not.
function recoverInterruptedUpdate() {
  const pending = readRecords().find(record => record.status === 'switching' || record.status === 'installing');
  if (!pending) return null;
  const { directory, ...record } = pending;
  if (record.status === 'switching' && checkout()) {
    const head = git(['rev-parse', 'HEAD'], { allowFailure: true });
    if (head && record.previousRef && head !== record.previousRef) {
      note(`An earlier update to ${record.version || record.ref} did not finish. Returning the code to ${record.previousVersion || record.previousRef.slice(0, 7)} first.`);
      const message = restorePreviousCheckout(record.previousRef, record.previousVersion || record.previousRef.slice(0, 7), { offline: Boolean(flags.offline) });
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

// ── npm ─────────────────────────────────────────────────────────

function installDependencies({ offline = false } = {}) {
  const args = ['ci', '--no-audit', '--no-fund', ...(offline ? ['--offline'] : [])];
  note(`→ npm ${args.join(' ')}`);
  const result = runNpm(args, { cwd: APP_ROOT, stdio: childStdio(), env: process.env, timeout: NPM_CI_TIMEOUT_MS, killSignal: 'SIGKILL' });
  if (result.error?.code === 'ETIMEDOUT') throw new Error(`npm ci failed: it did not finish within ${Math.round(NPM_CI_TIMEOUT_MS / 60_000)} minutes. The app was not switched; check your connection and run the update again.`);
  if (result.status !== 0) throw new Error(`npm ci failed${offline ? ' (offline: the npm cache may not have this release)' : ''}. The app was not switched; fix the install and run the update again.`);
}

// After a failed install on the new code, put the previous code back and make its
// dependencies match it again, so the install is never left half-switched.
function restorePreviousCheckout(previousRef, previousVersion, { offline = false, install = true } = {}) {
  const switched = git(['checkout', '--quiet', '--detach', previousRef], { allowFailure: true }) !== null;
  if (!switched) return `The code could not be switched back automatically. Run git checkout ${previousRef} and npm ci in ${APP_ROOT}.`;
  if (!install) return `The code is still on ${previousVersion}. Your workspace files were not touched.`;
  try {
    installDependencies({ offline });
    return `The code was switched back to ${previousVersion} and its components were reinstalled. Your workspace files were not touched.`;
  } catch {
    return `The code was switched back to ${previousVersion}, but its components could not be reinstalled. Run npm ci in ${APP_ROOT} before starting Plainhand. Your workspace files were not touched.`;
  }
}

// One update or rollback per install. The in-app updater already holds the lock and
// passes its token; a CLI run takes the lock itself and releases it when it finishes.
async function withUpdateLock(run) {
  const inherited = process.env[LOCK_TOKEN_ENV];
  const guarded = async () => {
    const recovered = recoverInterruptedUpdate();
    if (recovered?.status === 'recovered') note(recovered.message);
    return run();
  };
  if (inherited && holdsUpdateLock(dataRoot, inherited)) return guarded();
  const lock = acquireUpdateLock(dataRoot, { source: `cli:${command}` });
  try { return await guarded(); }
  finally { releaseUpdateLock(dataRoot, lock.token); }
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
  try {
    copyFileSync(source, copy);
    const [command, args] = process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', copy, '--no-start']]
      : ['sh', [copy, '--no-start']];
    return await new Promise(resolve => {
      const child = spawn(command, args, { cwd: staging, env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let tail = '';
      const forward = target => chunk => {
        const text = String(chunk);
        tail = (tail + text).slice(-8192);
        (flags.json ? process.stderr : target).write(text);
      };
      child.stdout.on('data', forward(process.stdout));
      child.stderr.on('data', forward(process.stderr));
      child.once('error', error => resolve({ status: 1, detail: error.message }));
      child.once('close', status => resolve({
        status: status ?? 1,
        detail: status === 0 ? '' : tail.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-6).join('\n'),
      }));
    });
  } finally {
    try { rmSync(staging, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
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
      const restored = restorePreviousCheckout(previousRef, previousVersion, { offline: Boolean(flags.offline), install: false });
      writeRecord(directory, { ...record, status: 'reverted', error: error.message });
      throw new Error(`${error.message}\n${restored}`);
    }
    const needsInstall = lockfileChanged(previousRef, targetRef) || !existsSync(path.join(APP_ROOT, 'node_modules', 'playwright'));
    if (needsInstall && !flags['no-install']) {
      const at = Date.now();
      try { installDependencies({ offline: Boolean(flags.offline) }); }
      catch (error) {
        const restored = restorePreviousCheckout(previousRef, previousVersion, { offline: Boolean(flags.offline) });
        const back = git(['rev-parse', 'HEAD'], { allowFailure: true }) === previousRef;
        writeRecord(directory, { ...record, status: back ? 'reverted' : 'switching', error: error.message });
        throw new Error(`${error.message}\n${restored}`);
      }
      steps.push({ step: 'install dependencies', ms: Date.now() - at });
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
  const version = requested !== 'latest' && requested !== 'main' && !/^v\d/.test(requested) ? `v${requested}` : requested;
  if (flags.offline) throw new Error('Installing a release needs the network; the installer downloads the release and its dependencies.');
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
    const pinned = /^v\d/.test(version) ? version.replace(/^v/, '') : null;
    if (pinned && compareVersions(installed, pinned) !== 0) {
      throw new Error(`The installer did not finish: ${installed} is installed instead of ${pinned}. Your workspace was not touched.`);
    }
  } catch (error) {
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

  // 1. The code goes back first, and is checked. If that fails, the workspace state has
  //    not been touched, so the current release keeps working on the state it wrote.
  if (checkout()) {
    const currentRef = git(['rev-parse', 'HEAD']);
    const currentVersion = readVersion();
    try {
      await step('switch code back', async () => git(['checkout', '--quiet', '--detach', targetRef]));
      if (lockfileChanged(targetRef, currentRef) && !flags['no-install']) {
        const at = Date.now();
        installDependencies({ offline: Boolean(flags.offline) });
        steps.push({ step: 'install dependencies', ms: Date.now() - at });
      }
      if (git(['rev-parse', 'HEAD'], { allowFailure: true }) !== targetRef || (targetVersion && readVersion() !== targetVersion)) {
        throw new Error(`The code could not be switched to ${targetVersion || targetRef.slice(0, 7)}.`);
      }
    } catch (error) {
      const back = currentRef ? restorePreviousCheckout(currentRef, currentVersion || currentRef.slice(0, 7), { offline: Boolean(flags.offline) }) : '';
      throw new Error(`${error.message}\nThe rollback stopped before changing your workspace state. ${back}`);
    }
  } else {
    note(`\nRestoring the previous app: PLAINHAND_VERSION=v${targetVersion} (the installer replaces the code folder and keeps the workspace).`);
    const at = Date.now();
    const result = await runInstallerScript(`v${targetVersion}`);
    if (result.status !== 0) throw new Error(`${result.detail ? `${result.detail}\n` : ''}The previous version could not be installed. Your workspace state was not changed. Run the installer with PLAINHAND_VERSION=v${targetVersion} when you are online, then run plainhand rollback again.`);
    const installed = readVersion();
    if (!installed || compareVersions(installed, targetVersion) !== 0 || !existsSync(path.join(APP_ROOT, 'plainhand-server.mjs'))) {
      throw new Error(`The previous version could not be installed (found ${installed || 'an incomplete app'} instead of ${targetVersion}). Your workspace state was not changed.`);
    }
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
    if (existsSync(stateFile)) copyFileSync(stateFile, path.join(snapshotDir, 'workspace.json'));
    try {
      restored = await step('restore workspace state', async () => migrationsModule.rollbackWorkspace(workspace, { to: wanted, appVersion: releaseVersion }));
    } catch (error) {
      throw new Error(`${error.message}\nThe code was switched back to ${targetVersion}, but its workspace state could not be restored. Your state before the rollback is saved in ${path.join(snapshotDir, 'workspace.json')}. Run plainhand rollback --to ${wanted} again, or copy that file back to ${stateFile} and update to ${releaseVersion || 'the newer release'} again.`);
    }
  }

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
} catch (error) {
  console.error(`\n${error.message}`);
  process.exit(1);
}
