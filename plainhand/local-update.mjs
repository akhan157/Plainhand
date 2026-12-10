// Local in-app Update & Restart coordinator.
// Runs lib/plainhand-update.mjs while the current server stays responsive (so errors
// never strand the user), streams plain progress messages, then hands off to a
// detached restart helper that starts the updated server on the same port and workspace.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProcess } from './agents.mjs';
import { openPrivateLog } from '../lib/plainhand-restart.mjs';
import { acquireUpdateLock, handoffUpdateLock, LOCK_TOKEN_ENV, releaseUpdateLock, updateLockPath } from '../lib/update-lock.mjs';

const DEFAULT_APP_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RESTART_SCRIPT_PATH = path.join(DEFAULT_APP_ROOT, 'lib', 'plainhand-restart.mjs');
// Read once at startup so the restart handoff still works after APP_ROOT is replaced on disk.
const RESTART_SCRIPT_SOURCE = readFileSync(RESTART_SCRIPT_PATH, 'utf8');
// The helper imports ./update-lock.mjs; a copy is staged beside it.
const UPDATE_LOCK_SOURCE = readFileSync(path.join(DEFAULT_APP_ROOT, 'lib', 'update-lock.mjs'), 'utf8');

const CHECK_CACHE_MS = 60_000;
// The updater child gives each `npm ci` NPM_CI_TIMEOUT_MS (lib/plainhand-update.mjs). A
// failed npm ci is followed by a second one that puts the previous version's components
// back, so the whole run gets room for two of them plus git and the migration: the
// child's own, clearer timeout always fires first.
export const NPM_CI_TIMEOUT_MS = 7 * 60_000;
export const APPLY_TIMEOUT_MS = 18 * 60_000;
// After a timeout: SIGTERM to the updater's whole process group, then SIGKILL after
// KILL_GRACE_MS if anything in it is still alive, then up to CLOSE_WAIT_MS more for it to
// go. If something still runs after that, the update is "stuck": the lock and the write
// freeze stay on until Plainhand is restarted.
const KILL_GRACE_MS = 5_000;
const CLOSE_WAIT_MS = 15_000;
const QUIESCE_POLL_MS = 50;
// After the updater exits with 0, how long its output pipes get to close. Something it
// started may still hold them open; the run then settles from what it already printed
// (after stopping that leftover) instead of waiting for the overall timeout.
const EXIT_STDIO_WAIT_MS = 2_000;
export const UPDATE_STUCK_MESSAGE = 'The update was stopped, but part of it is still running and could not be ended. To keep your saved work safe, Plainhand will not save changes or start another update until it is restarted. Quit Plainhand (type plainhand stop in Terminal, or restart your computer), then open it again.';
// The CLI updater reported itself stuck (its "stuck: UPDATE_STUCK" marker): it kept both
// update locks on disk, marked for this boot, so quitting Plainhand does not lift the pause.
export const UPDATE_STUCK_REBOOT_MESSAGE = 'The update was stopped, but part of it may still be running and could not be confirmed stopped. To keep your saved work safe, Plainhand will not save changes or start another update until your computer restarts. Restart your computer, then open Plainhand and run the update again.';
const MAX_CAPTURE_BYTES = 32 * 1024;

export const isCheckoutRoot = appRoot => existsSync(path.join(appRoot, '.git'));
export const fallbackCommandForKind = kind => (kind === 'checkout' ? 'npm run update' : 'plainhand update');

export function parseUpdateStep(line) {
  const text = String(line || '').trim();
  if (!text) return null;
  if (/step:\s*check for local changes/i.test(text)) return 'Checking your local copy…';
  if (/step:\s*fetch releases|Downloading Plainhand/i.test(text)) return 'Downloading the new release…';
  if (/step:\s*resolve release/i.test(text)) return 'Checking the release…';
  if (/step:\s*switch code/i.test(text)) return 'Installing the new release…';
  if (/step:\s*download and install code/i.test(text)) return 'Downloading and installing the new release…';
  if (/→\s*npm\s+ci|Setting Plainhand up/i.test(text)) return 'Updating required components…';
  if (/Getting the browser/i.test(text)) return 'Checking PDF and browser support…';
  if (/step:\s*migrate workspace state|→\s*workspace state/i.test(text)) return 'Updating your saved data…';
  return null;
}

export function friendlyUpdateError(rawMessage, kind = 'installer') {
  const text = String(rawMessage || '').trim();
  if (/^stuck: UPDATE_STUCK\s*$/m.test(text)) return UPDATE_STUCK_REBOOT_MESSAGE;
  if (/still running after it was stopped|UPDATE_STUCK/i.test(text)) return UPDATE_STUCK_MESSAGE;
  // Our own timeout: never mistaken for a connection problem, and never promises that
  // nothing changed (the update may have got part-way).
  if (/^The update timed out/i.test(text)) {
    const step = /\(last step: ([^)]+)\)/i.exec(text)?.[1]?.trim();
    return `The update took too long, so Plainhand stopped waiting for it${step ? ` (it was at: ${step.replace(/[.…]+$/, '')})` : ''} and stopped everything it had started. If it got part-way, the next update finishes or undoes it cleanly. Try Update again, or restart Plainhand.`;
  }
  if (/changes to versioned files/i.test(text)) {
    return 'This Plainhand folder has uncommitted changes, so the update stopped before touching anything. Commit or stash your changes, then try again.';
  }
  // Specific, actionable installer and updater messages are kept, never replaced by the
  // generic "check your connection" text below (their output often also mentions a
  // connection or a timeout somewhere earlier).
  const lines = text.split(/\r?\n/).map(item => item.trim()).filter(Boolean);
  const specific = pattern => [...lines].reverse().find(item => pattern.test(item) && item.length <= 300);
  const stillRunning = specific(/still running\?|another Plainhand (update|install)|already running/i);
  if (stillRunning) return stillRunning;
  if (/ENOSPC|no space left|disk (is )?full|not enough (disk )?space/i.test(text)) {
    return 'Your computer ran out of disk space during the update. Nothing was switched and your saved work was not changed. Free up some space, then try again.';
  }
  if (/EACCES|EPERM|permission denied|operation not permitted|access (to the path .* )?is denied/i.test(text)) {
    const line = specific(/permission|not permitted|denied|EACCES|EPERM/i);
    return `Plainhand does not have permission to change its own folder, so the update stopped.${line && !/\bat\s/.test(line) ? ` (${line})` : ''} Your saved work was not changed.`;
  }
  const integrity = specific(/checksum|signature|did not match|integrity|EINTEGRITY/i);
  if (integrity) return `${integrity}${/not changed|nothing was/i.test(integrity) ? '' : ' Nothing was switched, and your saved work was not changed.'}`;
  if (/could not be switched back|kept in .*\.prev|Rename it to|backup .*rollback|plainhand rollback|Run git checkout/i.test(text)) {
    const recovery = specific(/could not be switched back|kept in|Rename it to|Run git checkout|rollback|backup/i);
    if (recovery) return recovery;
  }
  if (/Could not reach|Could not find the latest|Could not download|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|Could not resolve host|connection|timed out|offline/i.test(text)) {
    return 'Plainhand could not reach the internet to download the update. Your saved work was not changed. Check your connection and try again.';
  }
  if (/predates the Plainhand updater/i.test(text)) {
    return 'That version cannot be installed automatically. Nothing was changed.';
  }
  if (/npm ci failed/i.test(text)) {
    return 'Plainhand could not finish installing the update’s components. Nothing was switched, and your saved work was not changed. Try again in a moment.';
  }
  if (/workspace migration did not finish/i.test(text)) {
    return 'The new version was installed, but updating your saved data did not finish. A backup of your previous data was saved; try restarting Plainhand.';
  }
  if (/The installer did not finish/i.test(text)) {
    return 'The update could not finish downloading or installing. Your saved work was not changed. Check your connection and try again.';
  }
  const useful = [...lines].reverse().find(item => !/^at\s+/.test(item) && !/^step:\s*/i.test(item));
  if (useful && useful.length <= 240 && !/ENOENT|EACCES|spawn|stack/i.test(useful)) {
    return useful;
  }
  return `The update did not finish. Your saved work was not changed. Try again, or run ${fallbackCommandForKind(kind)} in Terminal.`;
}

function defaultCheck(appRoot) {
  return runProcess(process.execPath, [path.join(appRoot, 'lib', 'plainhand-update.mjs'), 'check', '--json'], {
    cwd: isCheckoutRoot(appRoot) ? appRoot : os.tmpdir(),
    timeout: 20_000,
    maxOutput: 4096,
    env: { ...process.env, PLAINHAND_APP_ROOT: appRoot },
  }).then(({ stdout }) => JSON.parse(stdout)).catch(() => ({ latest: null }));
}

// Is anything in process group `pgid` still alive? (POSIX.) EPERM means a member exists
// that we may not signal, which still counts as alive.
export function processGroupAlive(pgid, { kill = process.kill.bind(process) } = {}) {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try { kill(-pgid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

// Stops a process and everything it started, and resolves only once all of it is gone
// (true) or the time is up with something still running (false). The updater runs npm,
// git and the installer (which runs npm and Playwright); a timeout must not leave any of
// them writing files after the lock is released.
// POSIX: the child leads its own process group (spawned detached), so the group is
// signalled and polled until it is empty, even after the direct child has exited (a
// grandchild that ignores SIGTERM keeps the group alive). Windows: taskkill /T /F ends
// the live tree, but /T only follows live parent links: it finds nothing when the child
// already exited (128), and never reaches a process whose own parent (an intermediate
// npm or cmd) exited first. So after taskkill, whatever its exit code, the child must be
// gone and a process snapshot (windowsTreeAlive) must show nothing left: no descendant of
// the child, and no process started since the child was launched (`since`, epoch ms)
// whose parent is no longer running, since that may be one of the child's orphans.
// Confirmed descendants are killed and re-checked; an orphan that may be unrelated is
// never killed, it only keeps the answer false until it is gone. If the snapshot cannot
// be taken, the answer is false: the update stays "stuck" and keeps the lock and the
// write freeze rather than guess.
export async function stopProcessTree(child, { platform = process.platform, graceMs = KILL_GRACE_MS, closeWaitMs = CLOSE_WAIT_MS, pollMs = QUIESCE_POLL_MS, kill = process.kill.bind(process), taskkill = null, treeAlive = windowsTreeAlive, since = null, childExited = () => child?.exitCode !== null && child?.exitCode !== undefined || (child?.signalCode ?? null) !== null } = {}) {
  const pid = child?.pid;
  if (!Number.isInteger(pid) || pid <= 0) return true;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const waitUntil = async (done, ms) => {
    const deadline = Date.now() + ms;
    while (!done()) {
      if (Date.now() >= deadline) return false;
      await sleep(pollMs);
    }
    return true;
  };
  if (platform === 'win32') {
    const run = taskkill || (args => spawnSync('taskkill', args, { windowsHide: true, stdio: 'ignore' }));
    // Once the child has exited its pid may already belong to another program: it is
    // never passed to taskkill (or signalled) again.
    if (!childExited()) {
      try { run(['/PID', String(pid), '/T', '/F']); } catch { /* confirmed by the snapshot below */ }
      try { child.kill?.(); } catch { /* already gone */ }
    }
    if (!(await waitUntil(childExited, graceMs + closeWaitMs))) return false;
    // Neither a taskkill exit 0 nor 128 proves an orphaned descendant is gone: look, kill
    // the confirmed descendants, and wait until nothing is left.
    const left = () => { try { return treeAlive(pid, { since, childExited: true }); } catch { return null; } };
    const deadline = Date.now() + graceMs + closeWaitMs;
    for (;;) {
      const remaining = left();
      if (remaining === false) return true;
      if (remaining === null || Date.now() >= deadline) return false;
      if (Array.isArray(remaining)) {
        const unowned = new Set(remaining.unowned || []);
        for (const other of remaining) {
          if (unowned.has(other) || other === pid) continue;
          try { run(['/PID', String(other), '/T', '/F']); } catch { /* checked again below */ }
        }
      }
      await sleep(pollMs);
    }
  }
  const signalGroup = signal => {
    try { kill(-pid, signal); } catch { /* group already empty */ }
    if (!childExited()) { try { child.kill?.(signal); } catch { /* already gone */ } }
  };
  const quiet = () => childExited() && !processGroupAlive(pid, { kill });
  signalGroup('SIGTERM');
  if (await waitUntil(quiet, graceMs)) return true;
  signalGroup('SIGKILL');
  return waitUntil(quiet, closeWaitMs);
}

// Windows: the pids of processes descended from `rootPid` that are still running, false
// when there are none, or null when it cannot be told. Windows does not re-parent orphans,
// so a process whose parent exited still names that parent's (possibly reused) pid.
//
// Only a process proven to be the updater's may be killed: the root itself while it is
// still running (`childExited` false and present in the snapshot), and processes reached
// from it through parents that are all running, each created no earlier than its parent,
// and (when the launch time `since`, epoch ms, is known) no earlier than the launch. A pid
// is recycled, so a parent id alone proves nothing: a process created before the launch
// cannot have been started by this updater and is ignored altogether.
//
// Everything else that may be the updater's is listed in `.unowned`: the caller waits for
// it (the update stays stuck while it runs) but never kills it. That is any process
// started at or after the launch (or with no creation time) whose parent is not running,
// with everything under it. Once the root has exited (`childExited`), nothing is owned any
// more: its children still name its pid, which may now be another program's, so they are
// at most unowned. A process now running under the root's pid is someone else (it is never
// reported); its own children, created after it, have a running parent and are not
// orphans of the updater.
const FILETIME_EPOCH_OFFSET_MS = 11_644_473_600_000;
export const epochMsToFileTime = ms => (ms + FILETIME_EPOCH_OFFSET_MS) * 10_000;
export function windowsTreeAlive(rootPid, { exec = null, since = null, self = process.pid, childExited = false } = {}) {
  const query = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{n='Created';e={$_.CreationDate.ToFileTimeUtc()}} | ConvertTo-Json -Compress";
  const run = exec || (() => {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], { windowsHide: true, encoding: 'utf8', timeout: 15_000 });
    return result.status === 0 ? result.stdout : null;
  });
  let rows;
  try {
    const out = run();
    if (!out) return null;
    rows = JSON.parse(out);
  } catch { return null; }
  if (!Array.isArray(rows)) rows = rows ? [rows] : [];
  const children = new Map();
  const byPid = new Map();
  for (const row of rows) {
    const parent = Number(row?.ParentProcessId);
    byPid.set(Number(row?.ProcessId), row);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(row);
  }
  const createdOf = row => Number(row?.Created) || 0;
  const sinceMs = Number(since);
  // No backward slack: the launch time is taken before the updater is spawned.
  const launch = Number.isFinite(sinceMs) && sinceMs > 0 ? epochMsToFileTime(sinceMs) : null;
  const liveRoot = childExited ? null : byPid.get(rootPid) || null;
  const rootCreated = createdOf(liveRoot) || null;
  // Is `row`'s parent the process that is running under that pid now? For the root's pid
  // after it exited, that needs both creation times: the newcomer must be no newer than
  // the child.
  const parentLive = row => {
    const parentId = Number(row?.ParentProcessId);
    const parent = byPid.get(parentId);
    if (!parent) return false;
    const parentCreated = createdOf(parent);
    const created = createdOf(row);
    if (parentId === rootPid && !liveRoot) return Boolean(parentCreated && created && parentCreated <= created);
    return !(parentCreated && created && parentCreated > created);
  };
  const found = [];
  const unowned = [];
  const seen = new Set([rootPid]);
  // Unowned: everything under `start` (fail closed on a missing creation time).
  const walkUnowned = (start, startCreated) => {
    const queue = [[start, startCreated]];
    while (queue.length) {
      const [at, atCreated] = queue.shift();
      for (const row of children.get(at) || []) {
        const id = Number(row.ProcessId);
        if (!Number.isInteger(id) || seen.has(id)) continue;
        const created = createdOf(row);
        if (atCreated && created && created < atCreated) continue;
        seen.add(id);
        found.push(id);
        unowned.push(id);
        queue.push([id, created]);
      }
    }
  };
  // Owned: the live root and what it started, through running parents only.
  if (liveRoot) {
    found.push(rootPid);
    const queue = [[rootPid, rootCreated]];
    while (queue.length) {
      const [at, atCreated] = queue.shift();
      for (const row of children.get(at) || []) {
        const id = Number(row.ProcessId);
        if (!Number.isInteger(id) || seen.has(id)) continue;
        const created = createdOf(row);
        // No creation time: it may be ours, but that is not proven (waited for, not killed).
        if (!created) { seen.add(id); found.push(id); unowned.push(id); walkUnowned(id, 0); continue; }
        // Older than its supposed parent or the launch: the child of an earlier holder of
        // that pid, never killed (the orphan pass below decides whether it matters).
        if ((atCreated && created < atCreated) || (launch && created < launch)) continue;
        seen.add(id);
        found.push(id);
        queue.push([id, created]);
      }
    }
  }
  const cutoff = launch || rootCreated;
  for (const row of rows) {
    const id = Number(row?.ProcessId);
    // 0 and 4 are the idle and System processes; this process is the one asking.
    if (!Number.isInteger(id) || id <= 4 || id === self || seen.has(id) || parentLive(row)) continue;
    if (id === rootPid) continue; // a newcomer under the exited root's pid
    const created = createdOf(row);
    if (cutoff) {
      // Started before the launch: never this updater's.
      if (created && created < cutoff) continue;
    } else if (Number(row?.ParentProcessId) !== rootPid) {
      // Launch time unknown: only processes naming the root are suspects.
      continue;
    }
    seen.add(id);
    found.push(id);
    unowned.push(id);
    walkUnowned(id, created);
  }
  if (!found.length) return false;
  if (unowned.length) Object.defineProperty(found, 'unowned', { value: unowned });
  return found;
}

// Kept for older callers: starts stopping the tree and returns a no-op canceller. The
// stop itself always runs to the end (it is never cancelled by the child exiting).
export function killProcessTree(child, options = {}) {
  stopProcessTree(child, options).catch(() => {});
  return () => {};
}

// Runs the updater child. The promise settles only after the child and everything it
// started (on a timeout, or anything left behind after a normal exit) has exited, so the
// lock and the write freeze are never released while an updater process is still
// changing files. If something cannot be stopped, it rejects with code UPDATE_STUCK.
export function runApplyProcess({ appRoot, dataRoot, onStep, timeoutMs = APPLY_TIMEOUT_MS, npmTimeoutMs = NPM_CI_TIMEOUT_MS, killGraceMs = KILL_GRACE_MS, closeWaitMs = CLOSE_WAIT_MS, exitStdioWaitMs = EXIT_STDIO_WAIT_MS, signal = null, env = process.env, lockToken = null, script: scriptOverride = null, args: argsOverride = null, log = null, platform = process.platform, treeAlive = windowsTreeAlive, taskkill = null }) {
  return new Promise((resolve, reject) => {
    const script = scriptOverride || path.join(appRoot, 'lib', 'plainhand-update.mjs');
    const cwd = isCheckoutRoot(appRoot) ? appRoot : os.tmpdir();
    // Room for a failed npm ci plus the npm ci that puts the previous version back.
    const npmBudget = Math.min(npmTimeoutMs, Math.max(1000, Math.floor((timeoutMs - 60_000) / 2)));
    const childEnv = { ...env, PLAINHAND_APP_ROOT: appRoot, PLAINHAND_NPM_CI_TIMEOUT_MS: String(npmBudget) };
    if (lockToken) childEnv[LOCK_TOKEN_ENV] = lockToken;
    if (!childEnv.PLAINHAND_HOME && !isCheckoutRoot(appRoot) && path.basename(appRoot) === 'app') {
      childEnv.PLAINHAND_HOME = path.dirname(appRoot);
    }
    // Anything started from here on whose parent is gone may be the updater's orphan.
    const launchedAt = Date.now();
    const child = spawn(process.execPath, [script, ...(argsOverride || ['apply', '--data-root', dataRoot, '--json'])], {
      cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Its own process group on POSIX, so a timeout can stop npm/git/installer children too.
      detached: platform !== 'win32',
    });
    let stdout = '';
    let stderr = '';
    let stderrLine = '';
    let settled = false;
    let stopping = null;
    let lastStep = null;
    let exited = false;
    let concluded = false;
    let exitWait = null;
    const childExited = () => exited || child.exitCode !== null || child.signalCode !== null;
    const finish = fn => value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(exitWait);
      signal?.removeEventListener?.('abort', onAbort);
      fn(value);
    };
    const appendBounded = (current, chunk) => {
      const next = current + chunk;
      return next.length > MAX_CAPTURE_BYTES ? next.slice(-MAX_CAPTURE_BYTES) : next;
    };
    const stuckError = () => Object.assign(new Error(`The updater (pid ${child.pid}) is still running after it was stopped.`), { code: 'UPDATE_STUCK', pid: child.pid });
    // Stops the whole tree and settles only once it is gone. `outcome` is what the run
    // settles with when the tree is quiet: a rejection reason, or { value } to resolve.
    const stopTree = outcome => {
      if (stopping || settled) return stopping;
      stopping = stopProcessTree(child, { platform, graceMs: killGraceMs, closeWaitMs, childExited, since: launchedAt, treeAlive, taskkill })
        .catch(() => false)
        .then(quiet => {
          if (!quiet) {
            log?.(`The updater (pid ${child.pid}) or something it started was still running ${Math.round((killGraceMs + closeWaitMs) / 1000)} seconds after it was stopped. Writes stay paused until Plainhand restarts.`);
            finish(reject)(stuckError());
          } else if (outcome instanceof Error) finish(reject)(outcome);
          else finish(resolve)(outcome.value);
        });
      return stopping;
    };
    const timer = setTimeout(() => stopTree(new Error(`The update timed out${lastStep ? ` (last step: ${lastStep})` : ''}. Plainhand stopped waiting for it.`)), timeoutMs);
    const onAbort = () => stopTree(new Error('The update was stopped.'));
    if (signal?.aborted) queueMicrotask(onAbort);
    else signal?.addEventListener?.('abort', onAbort, { once: true });

    const reportStep = line => {
      const step = parseUpdateStep(line);
      if (step) { lastStep = step; onStep?.(step); }
    };
    child.stdout.on('data', chunk => {
      stdout = appendBounded(stdout, String(chunk));
    });
    child.stderr.on('data', chunk => {
      const text = String(chunk);
      stderr = appendBounded(stderr, text);
      stderrLine += text;
      const lines = stderrLine.split(/\r?\n/);
      stderrLine = lines.pop() ?? '';
      for (const line of lines) reportStep(line);
    });
    child.once('error', error => { if (!stopping) finish(reject)(error); });
    // Settles the run from the updater's exit status and what it printed. Called once:
    // from 'close' (all output read), or shortly after a clean exit whose output pipes a
    // leftover process still holds open (that leftover is then stopped first).
    const conclude = (code, { leftover = false } = {}) => {
      if (concluded || stopping || settled) return;
      concluded = true;
      clearTimeout(exitWait);
      if (stderrLine.trim()) reportStep(stderrLine);
      let outcome;
      // The CLI updater could not stop something it started (npm ci) and kept its locks:
      // the run is stuck, not merely failed.
      if (code !== 0 && /^stuck: UPDATE_STUCK\s*$/m.test(stderr)) outcome = Object.assign(new Error(stderr.trim()), { code: 'UPDATE_STUCK', bootScoped: true });
      else if (code !== 0) outcome = new Error(stderr.trim() || stdout.trim() || `Updater exited with status ${code}`);
      else {
        const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
        if (!line) outcome = new Error('The updater finished without returning a status.');
        else {
          try { outcome = { value: JSON.parse(line) }; }
          catch { outcome = new Error('The updater returned an unreadable status.'); }
        }
      }
      // Something the updater started may still be running in its process group (POSIX),
      // or holding its output open: stop it before the lock and the write freeze are
      // released.
      if (leftover || (platform !== 'win32' && processGroupAlive(child.pid))) {
        log?.(`The updater exited but left processes running in its group (pid ${child.pid}); stopping them.`);
        stopTree(outcome);
        return;
      }
      // Windows has no process group to look at, and a descendant with its own output
      // handles does not hold the pipes open: every exit, even a clean one, is checked with
      // a process snapshot (anything started since launch whose parent is gone counts)
      // before the lock and the freeze are released. stopTree never touches the exited
      // updater's own pid; if something is still running after the wait, the run is stuck.
      if (platform === 'win32') {
        stopTree(outcome);
        return;
      }
      if (outcome instanceof Error) finish(reject)(outcome);
      else finish(resolve)(outcome.value);
    };
    child.once('exit', code => {
      exited = true;
      if (code !== 0 || stopping || settled) return;
      exitWait = setTimeout(() => conclude(0, { leftover: true }), exitStdioWaitMs);
    });
    child.once('close', code => conclude(code));
  });
}

export async function spawnRestartHelper({ appRoot, dataRoot, port, pid = process.pid, env = process.env, lockToken = null, expectedVersion = null, source = RESTART_SCRIPT_SOURCE, lockSource = UPDATE_LOCK_SOURCE, log = null }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Could not determine the port Plainhand is running on.');
  }
  const resolvedApp = path.resolve(appRoot);
  const resolvedData = path.resolve(dataRoot);
  // A private folder (0700) for the helper script, written exclusively (0600): nobody else
  // can swap the script between writing and running it. The helper removes the folder.
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'plainhand-restart-'));
  let logFd = null;
  try {
    const tempScript = path.join(tempDir, 'plainhand-restart.mjs');
    writeFileSync(tempScript, source, { flag: 'wx', mode: 0o600 });
    writeFileSync(path.join(tempDir, 'update-lock.mjs'), lockSource, { flag: 'wx', mode: 0o600 });
    logFd = openPrivateLog(path.join(resolvedData, 'data', 'plainhand', 'server.log'), { root: resolvedData });
    const childEnv = {
      ...env,
      PLAINHAND_CONNECTORS: env.PLAINHAND_CONNECTORS || path.join(resolvedData, 'data', 'plainhand', 'connectors'),
    };
    delete childEnv[LOCK_TOKEN_ENV];
    const args = [
      tempScript,
      '--pid', String(pid),
      '--port', String(port),
      '--app-root', resolvedApp,
      '--data-root', resolvedData,
      '--cleanup-self',
    ];
    if (lockToken) args.push('--lock-file', updateLockPath(resolvedData), '--lock-token', lockToken);
    if (expectedVersion) args.push('--expected-version', String(expectedVersion));
    const child = spawn(process.execPath, args, {
      cwd: os.tmpdir(),
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
      env: childEnv,
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
    // The lock moves to the helper now, while this server is still alive, so it never
    // looks abandoned between this process exiting and the helper's release.
    if (lockToken && !handoffUpdateLock(updateLockPath(resolvedData), { token: lockToken, pid: child.pid, phase: 'restart' })) {
      log?.('Could not hand the update lock to the restart helper; it will be released when the restart finishes.');
    }
    return child.pid;
  } catch (error) {
    try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw error;
  } finally {
    if (logFd !== null) closeSync(logFd);
  }
}

export function createLocalUpdater({
  appRoot = DEFAULT_APP_ROOT,
  dataRoot = appRoot,
  getPort,
  isBusy = null,
  onRestart = null,
  emit = null,
  log = null,
  checkFn = null,
  applyFn = null,
  restartFn = null,
  restartDelayMs = 250,
  // Waits for workspace writes admitted before the freeze to finish (Workspace.drain).
  drain = null,
  now = () => new Date().toISOString(),
  // Install-level lock shared with the CLI updater. Tests may pass their own.
  lock = {
    acquire: () => acquireUpdateLock(dataRoot, { source: 'app' }),
    release: token => releaseUpdateLock(dataRoot, token),
  },
} = {}) {
  let reserving = false;
  let releaseCheck = null;
  let releaseCheckedAt = 0;
  let lastRelease = null;
  let activeRun = null;
  let job = { state: 'idle' };

  const snapshot = () => ({ ...job });
  const setJob = next => {
    job = next;
    emit?.('update.status', snapshot());
    return snapshot();
  };

  async function check({ force = false } = {}) {
    if (force || !releaseCheck || Date.now() - releaseCheckedAt >= CHECK_CACHE_MS) {
      releaseCheckedAt = Date.now();
      releaseCheck = Promise.resolve()
        .then(() => (checkFn ? checkFn({ appRoot, dataRoot, force }) : defaultCheck(appRoot)))
        .then(info => {
          lastRelease = info && typeof info === 'object' ? info : { latest: null };
          return lastRelease;
        })
        .catch(() => ({ latest: null }));
    }
    return releaseCheck;
  }

  function clearCheckCache() {
    releaseCheck = null;
    releaseCheckedAt = 0;
  }

  // A stuck update (something it started could not be stopped) keeps the freeze on and
  // the lock held until Plainhand restarts: nothing may write over a running updater.
  const isUpdating = () => reserving || job.state === 'updating' || job.state === 'restarting' || job.stuck === true;

  async function start() {
    if (job.stuck) {
      throw Object.assign(new Error(job.error || UPDATE_STUCK_MESSAGE), { statusCode: 409, code: 'UPDATE_STUCK' });
    }
    if (job.state === 'updating' || job.state === 'restarting') {
      return { started: false, status: snapshot() };
    }
    // The slot is reserved synchronously, before the first await, so two requests that
    // arrive together can never both pass the busy check and launch two updaters.
    if (reserving) {
      return { started: false, status: { ...snapshot(), state: 'updating', step: 'Getting ready to update…' } };
    }
    reserving = true;
    let lockToken = null;
    try {
      const busyReason = isBusy ? await isBusy() : null;
      if (busyReason) {
        throw Object.assign(new Error(busyReason), { statusCode: 409, code: 'UPDATE_BUSY' });
      }
      const held = lock ? lock.acquire() : null;
      lockToken = held?.token || null;
    } catch (error) {
      reserving = false;
      if (error?.code === 'UPDATE_LOCKED') error.statusCode = 409;
      throw error;
    }
    const releaseLock = () => {
      if (lockToken && lock) { try { lock.release(lockToken); } catch { /* ignore */ } }
      lockToken = null;
    };
    const kind = lastRelease?.kind || (isCheckoutRoot(appRoot) ? 'checkout' : 'installer');
    const startedAt = now();
    const initial = setJob({
      state: 'updating',
      kind,
      targetVersion: lastRelease?.latest || null,
      step: 'Downloading and installing the new release…',
      startedAt,
    });
    reserving = false;

    activeRun = (async () => {
      try {
        // The state is "updating" (writes are refused) from here on; anything already
        // writing finishes before the updater backs up and migrates the workspace.
        if (drain) await drain();
        const runner = applyFn || runApplyProcess;
        const result = await runner({
          appRoot,
          dataRoot,
          lockToken,
          log,
          onStep: step => {
            if (job.state === 'updating' && step && step !== job.step) {
              setJob({ ...job, step });
            }
          },
        });
        clearCheckCache();
        if (!result || result.status === 'current') {
          releaseLock();
          setJob({
            state: 'current',
            kind: result?.install || kind,
            version: result?.version || lastRelease?.version || null,
            message: 'You already have the latest local release.',
            finishedAt: now(),
          });
          return;
        }
        const version = result.version || lastRelease?.latest || null;
        const previousVersion = result.previousVersion || lastRelease?.version || null;
        setJob({
          state: 'restarting',
          kind: result.install || kind,
          previousVersion,
          version,
          step: 'Update installed. Restarting Plainhand…',
          startedAt,
          finishedAt: now(),
        });
        log?.(`Updated Plainhand ${previousVersion || 'previous'} → ${version || 'latest'}; restarting.`);
        if (restartDelayMs > 0) await new Promise(resolve => setTimeout(resolve, restartDelayMs));

        const effectiveRestart = restartFn ?? (onRestart ? spawnRestartHelper : null);
        if (effectiveRestart) {
          const port = getPort?.();
          await effectiveRestart({ appRoot, dataRoot, port, pid: process.pid, env: process.env, lockToken, expectedVersion: version, log });
        }
        // The real restart helper takes the lock over and releases it once the new server
        // answers; any other restart path releases it here.
        if (effectiveRestart === spawnRestartHelper) lockToken = null;
        else releaseLock();
        // Nothing here can restart this server: say so instead of staying "restarting"
        // (and refusing every change) forever.
        if (!effectiveRestart && !onRestart) throw new Error('No restart handler is configured.');
        if (onRestart) await onRestart(result);
      } catch (error) {
        clearCheckCache();
        if (error?.code === 'UPDATE_STUCK') {
          // The lock stays held (by this process) and writes stay frozen: the state is
          // shown as failed, with stuck: true, until Plainhand is restarted.
          lockToken = null;
          log?.(`Local update stuck: ${error.message}`);
          setJob({ state: 'failed', stuck: true, kind, error: error.bootScoped ? UPDATE_STUCK_REBOOT_MESSAGE : UPDATE_STUCK_MESSAGE, fallbackCommand: fallbackCommandForKind(kind), finishedAt: now() });
          return;
        }
        releaseLock();
        const alreadyInstalled = job.state === 'restarting';
        const message = alreadyInstalled
          ? 'The update was installed, but Plainhand could not restart automatically. Stop Plainhand and open it again to finish.'
          : friendlyUpdateError(error?.message, kind);
        log?.(`Local update failed: ${error?.message || message}`);
        setJob({
          state: 'failed',
          kind,
          error: message,
          fallbackCommand: fallbackCommandForKind(kind),
          finishedAt: now(),
        });
      } finally {
        activeRun = null;
      }
    })();

    return { started: true, status: initial };
  }

  return {
    check,
    status: snapshot,
    start,
    isUpdating,
    clearCheckCache,
    whenIdle: () => activeRun || Promise.resolve(),
  };
}
