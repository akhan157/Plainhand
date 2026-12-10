// Install-level update lock shared by the in-app Update & Restart
// (plainhand/local-update.mjs), the CLI updater (lib/plainhand-update.mjs apply and
// rollback) and the detached restart helper (lib/plainhand-restart.mjs, which runs a
// private copy of this file next to its own copy). Exactly one update or rollback may
// touch an install at a time.
//
// The lock is data/plainhand/update.lock in the workspace. It records
// { pid, startedAt, source, token } and, once handed to the restart helper, phase:
// 'restart'.
//
// Publishing is atomic: the whole record is written to a private temp file in the same
// folder and hard-linked into place (link fails if the lock exists), so nobody can ever
// read a half-written or empty lock. Where hard links are not supported, a single
// exclusive write is used instead; an empty or unreadable lock is then only judged stale
// after EMPTY_GRACE_MS, never the moment it appears.
//
// A lock is stale only when its owner process is gone, or when the record is corrupt
// (no usable pid). A lock whose owner is still alive is never taken over, however old it
// is: a long npm ci or a slow disk must not let a second updater in. Taking over a stale
// lock happens under a short-lived `.recover` lock: the contender re-reads the lock and
// removes it only if it is still the very file (same device, inode, mtime and content) it
// judged stale, so a live owner's newly published lock is never displaced.
//
// The lock is never read or written through a symbolic link: neither the lock file, nor
// its root (the workspace), nor any folder between the root and the lock may be a link.
//
// A crashed owner's pid can be reused by an unrelated process (after a reboot, or on a
// busy machine). The record therefore also carries the machine's boot id and the owner's
// process start time where the platform reports them (bootId, pidStart); when the record
// and the live process both have one and they disagree, the pid now belongs to someone
// else and the lock is stale.
//
// Besides the workspace lock there is an install lock (installLockPath): two workspaces
// sharing one app folder (or one checkout) can never switch or reinstall its code at the
// same time.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Kept for callers that pass it; age alone no longer makes a live owner's lock stale.
export const STALE_LOCK_MS = 30 * 60_000;
// How long an empty or unreadable lock file is given to become readable before it is
// treated as abandoned (covers the non-atomic fallback publish).
export const EMPTY_GRACE_MS = 10_000;
// A .recover lock is held for a few milliseconds; one older than this was abandoned.
export const RECOVER_STALE_MS = 15_000;
export const LOCK_TOKEN_ENV = 'PLAINHAND_UPDATE_LOCK_TOKEN';

export const updateLockPath = dataRoot => path.join(path.resolve(dataRoot), 'data', 'plainhand', 'update.lock');

// The install lock for the code folder at `appRoot`. It must survive the installer moving
// the app folder aside (<app> -> <app>.prev), so it never lives inside a folder that is
// replaced: a git checkout keeps it in its .git folder, an installer app keeps it beside
// the app folder (~/.plainhand/.app.update.lock).
export function installLockPath(appRoot) {
  const app = path.resolve(appRoot);
  let gitDir = false;
  try { gitDir = lstatSync(path.join(app, '.git')).isDirectory(); } catch { /* not a checkout */ }
  return gitDir ? path.join(app, '.git', 'plainhand-install.lock') : path.join(path.dirname(app), `.${path.basename(app)}.update.lock`);
}
const installLockRoot = appRoot => path.dirname(installLockPath(appRoot));

export class UnsafeLockPathError extends Error {
  constructor(where) {
    super(`Plainhand will not use the update lock through a symbolic link (${where}). Remove that link, then try again.`);
    this.code = 'UNSAFE_LOCK_PATH';
  }
}

// Checks that no folder between `root` and the lock (and not the lock itself) is a
// symbolic link. `create` makes missing folders one at a time (0700), checking each.
// The root itself must not be a link either. Folders above the root are not checked
// (macOS keeps /tmp and /var behind system links).
export function assertSafeLockPath(file, { root = path.dirname(file), create = false } = {}) {
  const target = path.resolve(file);
  const base = path.resolve(root);
  const relative = path.relative(base, path.dirname(target));
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new UnsafeLockPathError(target);
  let rootInfo = null;
  try { rootInfo = lstatSync(base); } catch { /* missing */ }
  if (rootInfo && (rootInfo.isSymbolicLink() || !rootInfo.isDirectory())) throw new UnsafeLockPathError(base);
  if (create && !rootInfo) mkdirSync(base, { recursive: true });
  let current = base;
  for (const part of relative ? relative.split(path.sep) : []) {
    current = path.join(current, part);
    let info = null;
    try { info = lstatSync(current); } catch { /* missing */ }
    if (!info && create) {
      try { mkdirSync(current, { mode: 0o700 }); } catch (error) { if (error?.code !== 'EEXIST') throw error; }
      info = lstatSync(current);
    }
    if (!info) return; // nothing further down exists yet, so nothing can be a link
    if (info.isSymbolicLink() || !info.isDirectory()) throw new UnsafeLockPathError(current);
  }
  let own = null;
  try { own = lstatSync(target); } catch { /* no lock yet */ }
  if (own && !own.isFile()) throw new UnsafeLockPathError(target);
}
export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Only ESRCH proves the process gone; EPERM or any other error counts as alive.
    return error?.code !== 'ESRCH';
  }
}

// Best-effort identity of this boot and of a process start, used to tell a reused pid
// from the lock's real owner. null whenever the platform does not say.
// Linux reads /proc; macOS and the BSDs ask sysctl and ps; Windows asks CIM through
// PowerShell (creation times in UTC ISO form), with a short timeout. Every lookup is
// best effort: a failure gives null, and null never makes a lock stale on its own.
// `setIdentityProbe` lets tests pretend to be another platform and answer the Windows
// queries themselves.
const WINDOWS_QUERY_TIMEOUT_MS = 5_000;
function defaultWindowsQuery(kind, pid) {
  const script = kind === 'boot'
    ? "(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')"
    : `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}"; if ($p) { $p.CreationDate.ToUniversalTime().ToString('o') }`;
  for (const shell of ['powershell.exe', 'pwsh']) {
    try {
      const out = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: WINDOWS_QUERY_TIMEOUT_MS, windowsHide: true }).trim();
      return out || null;
    } catch (error) {
      // Only a missing shell is worth trying the next one for.
      if (error?.code !== 'ENOENT') return null;
    }
  }
  return null;
}
const probe = { platform: () => process.platform, windowsQuery: defaultWindowsQuery };
let bootIdCache;
const startCache = new Map();
export function setIdentityProbe({ platform = null, windowsQuery = null } = {}) {
  probe.platform = platform ? () => platform : () => process.platform;
  probe.windowsQuery = windowsQuery || defaultWindowsQuery;
  bootIdCache = undefined;
  startCache.clear();
}
export function currentBootId() {
  if (bootIdCache !== undefined) return bootIdCache;
  bootIdCache = null;
  const platform = probe.platform();
  if (platform === 'linux') {
    try { bootIdCache = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null; } catch { /* not available */ }
  } else if (platform === 'darwin' || platform === 'freebsd' || platform === 'openbsd') {
    try {
      const out = execFileSync('sysctl', ['-n', 'kern.boottime'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 });
      const sec = /sec\s*=\s*(\d+)/.exec(out)?.[1];
      bootIdCache = sec ? `boottime-${sec}` : null;
    } catch { /* not available */ }
  } else if (platform === 'win32') {
    try {
      const value = probe.windowsQuery('boot', null);
      bootIdCache = value ? `boottime-${value}` : null;
    } catch { /* not available */ }
  }
  return bootIdCache;
}
// Another process's answer is kept for 5 seconds (its pid may be reused); this process's
// own start time never changes, so once known it is kept.
function cachedStart(pid, lookup) {
  const cached = startCache.get(pid);
  if (cached && (Date.now() - cached.at < 5000 || (pid === process.pid && cached.value))) return cached.value;
  let value = null;
  try { value = lookup() || null; } catch { value = null; }
  startCache.set(pid, { at: Date.now(), value });
  if (startCache.size > 64) startCache.delete(startCache.keys().next().value);
  return value;
}
export function processStartTime(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const platform = probe.platform();
  if (platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      // Fields after the command name (which may hold spaces or parens): state is
      // field 3, starttime is field 22.
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return fields[19] || null;
    } catch { return null; }
  }
  if (platform === 'darwin' || platform === 'freebsd' || platform === 'openbsd') {
    return cachedStart(pid, () => execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim().replace(/\s+/g, ' '));
  }
  if (platform === 'win32') {
    return cachedStart(pid, () => {
      const value = String(probe.windowsQuery('process', pid) || '').trim();
      return /^\d{4}-\d{2}-\d{2}T/.test(value) ? value : null;
    });
  }
  return null;
}
export const processIdentity = pid => {
  const identity = {};
  const bootId = currentBootId();
  const pidStart = processStartTime(pid);
  if (bootId) identity.bootId = bootId;
  if (pidStart) identity.pidStart = pidStart;
  return identity;
};

const validPid = holder => {
  const pid = Number(holder?.pid);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
};

// Reads without following a symbolic link (O_NOFOLLOW where the platform has it).
function readRaw(file) {
  let fd = null;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    if (!fstatSync(fd).isFile()) return null;
    return readFileSync(fd, 'utf8');
  } catch { return null; }
  finally { if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } } }
}

function parse(raw) {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

function statOf(file) {
  try { return lstatSync(file); } catch { return null; }
}

const sameFile = (a, b) => Boolean(a && b && a.dev === b.dev && a.ino === b.ino && a.mtimeMs === b.mtimeMs && a.size === b.size);

export function readLockFile(file) {
  const raw = readRaw(file);
  return raw === null ? null : parse(raw);
}

export function readUpdateLock(dataRoot) {
  return readLockFile(updateLockPath(dataRoot));
}

// Stale means: corrupt (no usable pid) or its owner is gone. A live owner is never stale,
// however long it has held the lock.
// A live pid whose boot id or start time disagrees with the record's is a reused pid:
// the real owner is gone (`identity` is injectable for tests).
//
// A lock marked stuck (markLockStuck: an update whose processes could not be confirmed
// stopped) outlives its owner on purpose: whatever that update started may still be
// writing. A lock armed durable (armDurableLock: written before npm ci starts, cleared
// only once npm ci is confirmed stopped) does the same once its owner is gone, so a run
// that dies, or cannot record "stuck" (disk full), still keeps the install paused. Either
// is stale only once the computer has restarted (another boot id). Where the boot id
// cannot be told (not recorded, or not readable now), it is stale only after
// STUCK_LOCK_FALLBACK_MS since it was marked, so nobody is paused forever.
export const STUCK_LOCK_FALLBACK_MS = Number(process.env.PLAINHAND_STUCK_LOCK_MAX_AGE_MS) > 0 ? Number(process.env.PLAINHAND_STUCK_LOCK_MAX_AGE_MS) : 24 * 60 * 60_000;
function bootScopedStale(holder, { bootId, now, maxAgeMs }) {
  const recorded = holder.stuck === true ? holder.stuckBootId : holder.durableBootId;
  const current = bootId();
  if (recorded && current) return String(recorded) !== String(current);
  const since = Date.parse(holder.stuck === true ? holder.stuckAt : holder.durableAt);
  // No usable time either: held (fail closed) until the boot id can be told.
  if (!Number.isFinite(since)) return false;
  return now - since > maxAgeMs;
}
function ownerGone(holder, { alive, identity }) {
  const pid = validPid(holder);
  if (!pid) return true;
  if (!alive(pid)) return true;
  if (holder.bootId || holder.pidStart) {
    const now = identity(pid) || {};
    if (holder.bootId && now.bootId && String(holder.bootId) !== String(now.bootId)) return true;
    if (holder.pidStart && now.pidStart && String(holder.pidStart) !== String(now.pidStart)) return true;
  }
  return false;
}
export function isLockStale(holder, { alive = isProcessAlive, identity = processIdentity, bootId = currentBootId, now = Date.now(), stuckMaxAgeMs = STUCK_LOCK_FALLBACK_MS } = {}) {
  if (!holder || typeof holder !== 'object') return true;
  if (holder.stuck === true) return bootScopedStale(holder, { bootId, now, maxAgeMs: stuckMaxAgeMs });
  // Durable: held while its owner runs; once the owner is gone, held like a stuck lock.
  if (holder.durable === true) return ownerGone(holder, { alive, identity }) && bootScopedStale(holder, { bootId, now, maxAgeMs: stuckMaxAgeMs });
  return ownerGone(holder, { alive, identity });
}

// The live holder of the lock at `file`, or null when there is none (missing, stale).
export function activeUpdateLock(file, { alive = isProcessAlive, identity = processIdentity, bootId = currentBootId, now = Date.now(), stuckMaxAgeMs = STUCK_LOCK_FALLBACK_MS } = {}) {
  const holder = readLockFile(file);
  if (!holder || isLockStale(holder, { alive, identity, bootId, now, stuckMaxAgeMs })) return null;
  return holder;
}

// Cheap cross-process check: is an update, rollback or restart holding this install now?
// `ignoreRestart` skips a lock that was handed to the restart helper (the server starting
// up under that helper is the update's own result and must be able to write).
// Fails closed: a lock file that exists but cannot be read because of a filesystem error
// (such as EIO) always counts as active, regardless of age. An empty or unparseable lock
// file (mid-write) counts as active until it has sat that way past EMPTY_GRACE_MS, and a
// lock path that is a symbolic link always counts as active. A record that parses but has
// no usable pid (such as `{}`) is treated the same as an empty one.
export function isUpdateLockActive(file, { ignoreRestart = false, now = Date.now(), alive = isProcessAlive, identity = processIdentity, bootId = currentBootId, stuckMaxAgeMs = STUCK_LOCK_FALLBACK_MS } = {}) {
  let info = null;
  try { info = lstatSync(file); } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    return true; // cannot even look: do not let writes through
  }
  if (!info.isFile()) return true;
  let fd = null;
  let raw;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    if (!fstatSync(fd).isFile()) return true;
    raw = readFileSync(fd, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    return true; // EIO or read failure on an existing lock: fail closed
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
  }
  const holder = parse(raw);
  if (!holder || !validPid(holder)) return now - info.mtimeMs <= EMPTY_GRACE_MS;
  if (isLockStale(holder, { alive, identity, bootId, now, stuckMaxAgeMs })) return false;
  if (ignoreRestart && holder.phase === 'restart') return false;
  return true;
}

export const STUCK_LOCK_MESSAGE = 'An earlier Plainhand update could not stop everything it started, so updates stay paused to keep your files safe. Restart your computer, then run the update again.';
export class UpdateLockedError extends Error {
  constructor(holder) {
    const when = holder?.startedAt ? ` (started ${holder.startedAt})` : '';
    // A durable lock whose owner is gone (or whose pid now belongs to another program:
    // another boot id or start time) keeps updates paused until a restart.
    const pausedForGood = holder?.stuck === true || (holder?.durable === true && ownerGone(holder, { alive: isProcessAlive, identity: processIdentity }));
    super(pausedForGood ? STUCK_LOCK_MESSAGE : `Another Plainhand update is already running${when}. Wait for it to finish, then try again.`);
    this.code = 'UPDATE_LOCKED';
    this.statusCode = 409;
    this.holder = holder || null;
  }
}

const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK', 'EINVAL']);

// Creates `file` holding exactly `contents`, or returns false if it already exists.
// Never follows a symlink: the temp file is created exclusively (O_EXCL) and link() does
// not replace or traverse an existing path.
export function publishExclusive(file, contents) {
  const dir = path.dirname(file);
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  writeFileSync(temp, contents, { flag: 'wx', mode: 0o600 });
  try {
    linkSync(temp, file);
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    if (!LINK_UNSUPPORTED.has(error?.code)) throw error;
    // No hard links here (some network or FAT file systems): one exclusive write.
    try {
      writeFileSync(file, contents, { flag: 'wx', mode: 0o600 });
      return true;
    } catch (fallbackError) {
      if (fallbackError?.code === 'EEXIST') return false;
      throw fallbackError;
    }
  } finally {
    try { unlinkSync(temp); } catch { /* already gone */ }
  }
}

// Removes `file` only if it is still exactly the file described by `expected`
// ({ stat, raw }). The file is renamed to a private name first and checked there; if a
// different file was caught, it is linked back (which fails only if yet another lock was
// published meanwhile; that newer lock then stands).
function removeIfUnchanged(file, expected) {
  const current = statOf(file);
  if (!sameFile(current, expected.stat) || readRaw(file) !== expected.raw) return false;
  const aside = `${file}.stale-${process.pid}-${randomUUID()}`;
  try { renameSync(file, aside); } catch { return false; }
  const moved = statOf(aside);
  const movedRaw = readRaw(aside);
  if (!sameFile(moved, expected.stat) || movedRaw !== expected.raw) {
    // A different (live) lock was caught: put it back. link() never replaces a newer
    // lock; where hard links are unsupported, an exclusive create of the same content
    // does the same. The private copy is removed only once the lock is back (or a newer
    // lock stands in its place).
    let restored = false;
    try { linkSync(aside, file); restored = true; } catch (error) {
      if (error?.code === 'EEXIST') restored = true;
      else if (LINK_UNSUPPORTED.has(error?.code) && movedRaw !== null) {
        try { writeFileSync(file, movedRaw, { flag: 'wx', mode: 0o600 }); restored = true; }
        catch (fallbackError) { if (fallbackError?.code === 'EEXIST') restored = true; }
      }
    }
    if (restored) { try { unlinkSync(aside); } catch { /* ignore */ } }
    else { try { renameSync(aside, file); } catch { /* leave the private copy; never lose it */ } }
    return false;
  }
  try { unlinkSync(aside); } catch { /* ignore */ }
  return true;
}

function snapshot(file) {
  const stat = statOf(file);
  if (!stat) return null;
  const raw = readRaw(file);
  if (raw === null) return null;
  // Re-stat: the content must belong to the inode that was stat'ed.
  if (!sameFile(statOf(file), stat)) return { stat: null, raw: null, holder: null, changed: true };
  return { stat, raw, holder: parse(raw), changed: false };
}

function judgedStale(snap, { now, alive, identity }) {
  if (!snap?.stat) return false;
  // An empty, unreadable or pid-less lock may still be in the middle of the fallback
  // write; it is abandoned only once it has sat that way for a grace period.
  if (!snap.holder || !validPid(snap.holder)) return now - snap.stat.mtimeMs > EMPTY_GRACE_MS;
  return isLockStale(snap.holder, { alive, identity });
}

// Takes the short .recover lock, removes the stale lock if it is unchanged, releases
// .recover. Returns true when the stale lock was removed.
function recoverStale(file, snap, { now, alive }) {
  const recover = `${file}.recover`;
  const token = randomUUID();
  const mine = JSON.stringify({ pid: process.pid, startedAt: new Date(now).toISOString(), token }) + '\n';
  if (!publishExclusive(recover, mine)) {
    // Someone else is recovering. If they died holding .recover, clear it the same
    // careful way and let the next attempt retry.
    const other = snapshot(recover);
    if (other?.stat && !other.changed) {
      const abandoned = !other.holder
        ? now - other.stat.mtimeMs > EMPTY_GRACE_MS
        : (!alive(Number(other.holder.pid)) || now - other.stat.mtimeMs > RECOVER_STALE_MS);
      if (abandoned) removeIfUnchanged(recover, other);
    }
    return false;
  }
  try {
    // Still ours? Someone may have judged a slow .recover abandoned and replaced it.
    const guard = snapshot(recover);
    if (guard?.holder?.token !== token) return false;
    return removeIfUnchanged(file, snap);
  } finally {
    // Released through the same rename-and-check step, so another contender's .recover
    // is never removed by mistake.
    const guard = snapshot(recover);
    if (guard?.stat && guard.holder?.token === token) removeIfUnchanged(recover, guard);
  }
}

const pause = ms => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* no wait available */ } };

export function acquireLockFile(file, { source = 'cli', pid = process.pid, now = () => Date.now(), alive = isProcessAlive, identity = processIdentity, attempts = 8, root = path.dirname(file) } = {}) {
  assertSafeLockPath(file, { root, create: true });
  const token = randomUUID();
  const owner = identity(pid) || {};
  for (let attempt = 0; attempt < attempts; attempt++) {
    const record = { pid, startedAt: new Date(now()).toISOString(), source, token, ...owner };
    if (publishExclusive(file, JSON.stringify(record) + '\n')) {
      return { file, token, record, release: () => releaseLockFile(file, token) };
    }
    const snap = snapshot(file);
    if (!snap || snap.changed) { pause(2 + attempt * 3); continue; } // released or replaced meanwhile
    if (!judgedStale(snap, { now: now(), alive, identity })) {
      if (snap.holder && validPid(snap.holder)) throw new UpdateLockedError(snap.holder);
      pause(5 + attempt * 5); // a fresh, still-unreadable lock: give its writer a moment
      continue;
    }
    if (!recoverStale(file, snap, { now: now(), alive })) pause(2 + attempt * 3);
  }
  throw new UpdateLockedError(readLockFile(file));
}

export function acquireUpdateLock(dataRoot, options = {}) {
  return acquireLockFile(updateLockPath(dataRoot), { root: path.resolve(dataRoot), ...options });
}

export function acquireInstallLock(appRoot, options = {}) {
  return acquireLockFile(installLockPath(appRoot), { root: installLockRoot(appRoot), ...options });
}

export function releaseInstallLock(appRoot, token, options = {}) {
  return releaseLockFile(installLockPath(appRoot), token, options);
}

export function holdsLockFile(file, token) {
  if (!token) return false;
  return readLockFile(file)?.token === token;
}

export function holdsUpdateLock(dataRoot, token) {
  return holdsLockFile(updateLockPath(dataRoot), token);
}

// One look at the lock for a release: { snap } with the file's stat, raw text and parsed
// holder, or { missing: true } (ENOENT), or { unreadable: true } for anything else (an
// EIO, a non-file, a file that changed while it was read, text that does not parse).
function inspectForRelease(file) {
  let stat;
  try { stat = lstatSync(file); } catch (error) { return error?.code === 'ENOENT' ? { missing: true } : { unreadable: true }; }
  if (!stat.isFile()) return { unreadable: true };
  let fd = null;
  let raw;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    if (!fstatSync(fd).isFile()) return { unreadable: true };
    raw = readFileSync(fd, 'utf8');
  } catch (error) { return error?.code === 'ENOENT' ? { missing: true } : { unreadable: true }; }
  finally { if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } } }
  if (!sameFile(statOf(file), stat)) return { unreadable: true };
  const holder = parse(raw);
  if (!holder) return { unreadable: true };
  return { snap: { stat, raw, holder, changed: false } };
}

// Releases the lock at `file` held with `token`, deciding from ONE read of it, and says
// what happened: { released, kept, reason?, holder? }. `kept: true` means the lock stays
// on disk and must keep everything paused: it is marked stuck or armed durable (an update
// may still be running), or it could not be read (fail closed: an EIO is never taken as
// "not ours"). A lock marked stuck is never removed unless `allowProtected` (the CLI,
// once it has itself confirmed everything it started stopped); `allowDurable` permits
// removing a durable (non-stuck) lock on confirmed-stopped success paths (such as the
// in-app updater or restart helper after the CLI exited 0 when clearing durable failed).
// Removal goes through the rename-and-check step, so a lock someone else has just
// published is never removed.
export function releaseLockFileDetailed(file, token, { allowProtected = false, allowDurable = false } = {}) {
  if (!token) return { released: false, kept: false, reason: 'not-owner' };
  const judge = look => {
    if (look.missing) return { released: false, kept: false, reason: 'missing' };
    if (look.unreadable) return { released: false, kept: true, reason: 'unreadable' };
    const { holder } = look.snap;
    if (holder.token !== token) return { released: false, kept: false, reason: 'not-owner' };
    if (holder.stuck === true && !allowProtected) return { released: false, kept: true, reason: 'stuck', holder };
    if (holder.durable === true && !allowProtected && !allowDurable) return { released: false, kept: true, reason: 'durable', holder };
    return null;
  };
  const look = inspectForRelease(file);
  const verdict = judge(look);
  if (verdict) return verdict;
  if (removeIfUnchanged(file, look.snap)) return { released: true, kept: false };
  // It changed between the read and the removal: look once more, and fail closed unless
  // it is now gone or someone else's.
  const again = judge(inspectForRelease(file));
  if (again && !again.kept) return again;
  return { released: false, kept: true, reason: again?.reason || 'changed', ...(again?.holder ? { holder: again.holder } : {}) };
}

// Removes the lock only while it still carries `token` and is not marked stuck or armed
// durable (see releaseLockFileDetailed). True once it is removed.
export function releaseLockFile(file, token, options = {}) {
  return releaseLockFileDetailed(file, token, options).released;
}

export function releaseUpdateLock(dataRoot, token, options = {}) {
  return releaseLockFile(updateLockPath(dataRoot), token, options);
}

// The in-app updater's release after a run: one read decides, and `kept` says the
// workspace must stay frozen.
export function releaseUpdateLockIfUnprotected(dataRoot, token, options = {}) {
  return releaseLockFileDetailed(updateLockPath(dataRoot), token, options);
}

// Rewrites the lock at `file` (held with `token`) atomically (temp file + rename, token
// unchanged) as `change(holder)`. Returns the record now on disk, or null if the lock is not
// ours or could not be rewritten (a full disk, for example). `rename` is injectable so tests
// can make the rewrite fail.
let renameLock = renameSync;
export function setLockRewriteHook(hook = null) { renameLock = hook || renameSync; }
function rewriteLock(file, token, change) {
  if (!file || !token) return null;
  try { assertSafeLockPath(file); } catch { return null; }
  const holder = readLockFile(file);
  if (!holder || holder.token !== token) return null;
  const next = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(next, JSON.stringify(change(holder)) + '\n', { mode: 0o600, flag: 'wx' });
    if (readLockFile(file)?.token !== token) throw new Error('lock changed hands');
    renameLock(next, file);
    return readLockFile(file);
  } catch {
    try { unlinkSync(next); } catch { /* ignore */ }
    return null;
  }
}

// Keeps the lock at `file` (held with `token`) past this process's exit: the record is
// rewritten with stuck: true and this boot's id, so nobody takes it over until the
// computer restarts (isLockStale). Used when an update's processes could not be confirmed
// stopped. Returns true once the lock on disk says stuck.
export function markLockStuck(file, token, { reason = null } = {}) {
  const bootId = currentBootId();
  return rewriteLock(file, token, holder => ({ ...holder, stuck: true, stuckAt: new Date().toISOString(), ...(bootId ? { stuckBootId: bootId } : {}), ...(reason ? { stuckReason: String(reason).slice(0, 500) } : {}) }))?.stuck === true;
}

// Arms the lock before something that may outlive this process starts (npm ci): the
// record says durable: true with this boot's id, so if this process dies, or cannot write
// "stuck" later (disk full), the lock still holds until the computer restarts. Cleared with
// disarmDurableLock once what it guarded is confirmed stopped. Returns true once the lock
// on disk says durable; false means nothing guarded may start.
export function armDurableLock(file, token) {
  const bootId = currentBootId();
  return rewriteLock(file, token, holder => ({ ...holder, durable: true, durableAt: new Date().toISOString(), ...(bootId ? { durableBootId: bootId } : {}) }))?.durable === true;
}

export function disarmDurableLock(file, token) {
  const after = rewriteLock(file, token, ({ durable: _durable, durableAt: _at, durableBootId: _boot, ...rest }) => rest);
  return Boolean(after) && after.durable !== true;
}

// Hands the lock to another process (the restart helper) while keeping its token: the
// record is rewritten atomically (temp file + rename) with the next owner's pid, so the
// lock never goes missing and never looks stale while the previous owner exits.
// `lockPath` is the lock file; `nextOwner` is { token, pid, phase? }.
export function handoffUpdateLock(lockPath, { token, pid, phase = 'restart' } = {}) {
  if (!lockPath || !token || !Number.isInteger(pid) || pid <= 0) return false;
  try { assertSafeLockPath(lockPath); } catch { return false; }
  const holder = readLockFile(lockPath);
  if (!holder || holder.token !== token || holder.stuck === true) return false;
  const next = path.join(path.dirname(lockPath), `.${path.basename(lockPath)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    // The next owner's own start time replaces the previous owner's, and a stale durable
    // mark left by a failed disarm after a clean update is cleared on handoff.
    const { pidStart: _previousStart, durable: _durable, durableAt: _durableAt, durableBootId: _durableBootId, ...rest } = holder;
    writeFileSync(next, JSON.stringify({ ...rest, pid, ...processIdentity(pid), source: holder.source || 'app', ...(phase ? { phase } : {}), handedOffAt: new Date().toISOString() }) + '\n', { mode: 0o600, flag: 'wx' });
    // Re-check just before the swap: only the token holder may replace the record.
    const latest = readLockFile(lockPath);
    if (latest?.token !== token || latest.stuck === true) throw new Error('lock changed hands');
    renameSync(next, lockPath);
    return readLockFile(lockPath)?.pid === pid;
  } catch {
    try { unlinkSync(next); } catch { /* ignore */ }
    return false;
  }
}
