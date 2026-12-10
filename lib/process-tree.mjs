// Stopping a process tree and confirming it is gone, shared by the in-app updater
// (plainhand/local-update.mjs) and the CLI updater (lib/plainhand-update.mjs).
//
// It lives in lib/ beside the CLI updater, which imports it statically: the CLI loads it
// once, from the release it started as, before any checkout or installer run changes the
// files on disk. Loading it later (after switching to an older release, whose copy may not
// have it) would run whatever that release ships, or fail outright.
import { spawnSync } from 'node:child_process';

const KILL_GRACE_MS = 5_000;
const CLOSE_WAIT_MS = 15_000;
const QUIESCE_POLL_MS = 50;
// taskkill.exe can hang (a wedged WMI or a process stuck in the kernel): each call gets a
// bound, and a call that times out counts as nothing confirmed (the snapshot decides).
export const TASKKILL_TIMEOUT_MS = 10_000;

// Is anything in process group `pgid` still alive? (POSIX.) Only ESRCH proves the group
// empty: EPERM (a member we may not signal) or any other error (EIO, ...) counts as alive.
export function processGroupAlive(pgid, { kill = process.kill.bind(process) } = {}) {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try { kill(-pgid, 0); return true; } catch (error) { return error?.code !== 'ESRCH'; }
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
export async function stopProcessTree(child, { platform = process.platform, graceMs = KILL_GRACE_MS, closeWaitMs = CLOSE_WAIT_MS, pollMs = QUIESCE_POLL_MS, kill = process.kill.bind(process), taskkill = null, taskkillTimeoutMs = TASKKILL_TIMEOUT_MS, treeAlive = windowsTreeAlive, since = null, childExited = () => child?.exitCode !== null && child?.exitCode !== undefined || (child?.signalCode ?? null) !== null } = {}) {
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
    const totalDeadline = Date.now() + Math.max(0, graceMs + closeWaitMs);
    const remainingBudget = () => totalDeadline - Date.now();
    const runTaskkill = taskkill || ((args, { timeout }) => spawnSync('taskkill', args, { windowsHide: true, stdio: 'ignore', timeout }));
    const run = args => {
      const leftMs = remainingBudget();
      if (leftMs <= 0) return null;
      return runTaskkill(args, { timeout: Math.max(1, Math.min(taskkillTimeoutMs, leftMs)) });
    };
    const waitUntilDeadline = async done => {
      while (!done()) {
        const leftMs = remainingBudget();
        if (leftMs <= 0) return false;
        await sleep(Math.min(pollMs, leftMs));
      }
      return true;
    };
    // Once the child has exited its pid may already belong to another program: it is
    // never passed to taskkill (or signalled) again.
    if (!childExited()) {
      try { run(['/PID', String(pid), '/T', '/F']); } catch { /* confirmed by the snapshot below */ }
      try { child.kill?.(); } catch { /* already gone */ }
    }
    if (!(await waitUntilDeadline(childExited))) return false;
    // Neither a taskkill exit 0 nor 128 proves an orphaned descendant is gone: look, kill
    // the confirmed descendants, and wait until nothing is left, sharing one overall
    // deadline so taskkill and snapshot calls cannot overrun the stop budget.
    const left = () => {
      const leftMs = remainingBudget();
      if (leftMs <= 0) return null;
      try { return treeAlive(pid, { since, childExited: true, timeoutMs: Math.max(1, Math.min(15_000, leftMs)) }); }
      catch { return null; }
    };
    for (;;) {
      const remaining = left();
      if (remaining === false) return true;
      if (remaining === null || remainingBudget() <= 0) return false;
      if (Array.isArray(remaining)) {
        const unowned = new Set(remaining.unowned || []);
        for (const other of remaining) {
          if (remainingBudget() <= 0) return false;
          if (unowned.has(other) || other === pid) continue;
          try { run(['/PID', String(other), '/T', '/F']); } catch { /* checked again below */ }
        }
      }
      const leftMs = remainingBudget();
      if (leftMs <= 0) return false;
      await sleep(Math.min(pollMs, leftMs));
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
export function windowsTreeAlive(rootPid, { exec = null, since = null, self = process.pid, childExited = false, timeoutMs = 15_000 } = {}) {
  const query = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{n='Created';e={$_.CreationDate.ToFileTimeUtc()}} | ConvertTo-Json -Compress";
  const run = exec || (() => {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], { windowsHide: true, encoding: 'utf8', timeout: timeoutMs });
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
