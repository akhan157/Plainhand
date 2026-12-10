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
// The lock is never read or written through a symbolic link: neither the lock file nor
// any folder between its root (the workspace) and the lock may be a link.
//
// Besides the workspace lock there is an install lock (installLockPath): two workspaces
// sharing one app folder (or one checkout) can never switch or reinstall its code at the
// same time.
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
export function assertSafeLockPath(file, { root = path.dirname(file), create = false } = {}) {
  const target = path.resolve(file);
  const base = path.resolve(root);
  const relative = path.relative(base, path.dirname(target));
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new UnsafeLockPathError(target);
  if (create) mkdirSync(base, { recursive: true });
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
    return error?.code === 'EPERM';
  }
}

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
// however long it has held the lock (`now` and `staleMs` are accepted but not used for it).
export function isLockStale(holder, { alive = isProcessAlive } = {}) {
  if (!holder || typeof holder !== 'object') return true;
  const pid = Number(holder.pid);
  if (!Number.isInteger(pid) || pid <= 0) return true;
  return !alive(pid);
}

// The live holder of the lock at `file`, or null when there is none (missing, stale).
export function activeUpdateLock(file, { alive = isProcessAlive } = {}) {
  const holder = readLockFile(file);
  if (!holder || isLockStale(holder, { alive })) return null;
  return holder;
}

// Cheap cross-process check: is an update, rollback or restart holding this install now?
// `ignoreRestart` skips a lock that was handed to the restart helper (the server starting
// up under that helper is the update's own result and must be able to write).
// Fails closed: a lock file that exists but cannot be read yet (empty, mid-write,
// unreadable) counts as active until it has sat that way past EMPTY_GRACE_MS, and a lock
// path that is a symbolic link always counts as active.
export function isUpdateLockActive(file, { ignoreRestart = false, now = Date.now(), alive = isProcessAlive } = {}) {
  let info = null;
  try { info = lstatSync(file); } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    return true; // cannot even look: do not let writes through
  }
  if (!info.isFile()) return true;
  const holder = parse(readRaw(file) ?? '');
  if (!holder) return now - info.mtimeMs <= EMPTY_GRACE_MS;
  if (isLockStale(holder, { alive })) return false;
  if (ignoreRestart && holder.phase === 'restart') return false;
  return true;
}

export class UpdateLockedError extends Error {
  constructor(holder) {
    const when = holder?.startedAt ? ` (started ${holder.startedAt})` : '';
    super(`Another Plainhand update is already running${when}. Wait for it to finish, then try again.`);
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

function judgedStale(snap, { now, alive }) {
  if (!snap?.stat) return false;
  // An empty or unreadable lock may still be in the middle of the fallback write; it
  // is abandoned only once it has sat unreadable for a grace period.
  if (!snap.holder) return now - snap.stat.mtimeMs > EMPTY_GRACE_MS;
  return isLockStale(snap.holder, { alive });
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

export function acquireLockFile(file, { source = 'cli', pid = process.pid, now = () => Date.now(), alive = isProcessAlive, attempts = 8, root = path.dirname(file) } = {}) {
  assertSafeLockPath(file, { root, create: true });
  const token = randomUUID();
  for (let attempt = 0; attempt < attempts; attempt++) {
    const record = { pid, startedAt: new Date(now()).toISOString(), source, token };
    if (publishExclusive(file, JSON.stringify(record) + '\n')) {
      return { file, token, record, release: () => releaseLockFile(file, token) };
    }
    const snap = snapshot(file);
    if (!snap || snap.changed) { pause(2 + attempt * 3); continue; } // released or replaced meanwhile
    if (!judgedStale(snap, { now: now(), alive })) {
      if (snap.holder) throw new UpdateLockedError(snap.holder);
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

export function releaseInstallLock(appRoot, token) {
  return releaseLockFile(installLockPath(appRoot), token);
}

export function holdsLockFile(file, token) {
  if (!token) return false;
  return readLockFile(file)?.token === token;
}

export function holdsUpdateLock(dataRoot, token) {
  return holdsLockFile(updateLockPath(dataRoot), token);
}

// Removes the lock only while it still carries `token`, through the same rename-and-check
// step, so a release can never remove a lock someone else has just published.
export function releaseLockFile(file, token) {
  if (!token) return false;
  const snap = snapshot(file);
  if (!snap?.stat || snap.holder?.token !== token) return false;
  return removeIfUnchanged(file, snap);
}

export function releaseUpdateLock(dataRoot, token) {
  return releaseLockFile(updateLockPath(dataRoot), token);
}

// Hands the lock to another process (the restart helper) while keeping its token: the
// record is rewritten atomically (temp file + rename) with the next owner's pid, so the
// lock never goes missing and never looks stale while the previous owner exits.
// `lockPath` is the lock file; `nextOwner` is { token, pid, phase? }.
export function handoffUpdateLock(lockPath, { token, pid, phase = 'restart' } = {}) {
  if (!lockPath || !token || !Number.isInteger(pid) || pid <= 0) return false;
  try { assertSafeLockPath(lockPath); } catch { return false; }
  const holder = readLockFile(lockPath);
  if (!holder || holder.token !== token) return false;
  const next = path.join(path.dirname(lockPath), `.${path.basename(lockPath)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(next, JSON.stringify({ ...holder, pid, source: holder.source || 'app', ...(phase ? { phase } : {}), handedOffAt: new Date().toISOString() }) + '\n', { mode: 0o600, flag: 'wx' });
    // Re-check just before the swap: only the token holder may replace the record.
    if (readLockFile(lockPath)?.token !== token) throw new Error('lock changed hands');
    renameSync(next, lockPath);
    return readLockFile(lockPath)?.pid === pid;
  } catch {
    try { unlinkSync(next); } catch { /* ignore */ }
    return false;
  }
}
