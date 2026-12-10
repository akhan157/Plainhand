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
// A lock whose process is gone, or that is older than STALE_LOCK_MS, is stale. Taking
// over a stale lock happens under a short-lived `.recover` lock: the contender re-reads
// the lock and removes it only if it is still the very file (same device, inode, mtime
// and content) it judged stale, so a live owner's newly published lock is never displaced.
import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const STALE_LOCK_MS = 30 * 60_000;
// How long an empty or unreadable lock file is given to become readable before it is
// treated as abandoned (covers the non-atomic fallback publish).
export const EMPTY_GRACE_MS = 10_000;
// A .recover lock is held for a few milliseconds; one older than this was abandoned.
export const RECOVER_STALE_MS = 15_000;
export const LOCK_TOKEN_ENV = 'PLAINHAND_UPDATE_LOCK_TOKEN';

export const updateLockPath = dataRoot => path.join(path.resolve(dataRoot), 'data', 'plainhand', 'update.lock');

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function readRaw(file) {
  try { return readFileSync(file, 'utf8'); } catch { return null; }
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

export function isLockStale(holder, { now = Date.now(), staleMs = STALE_LOCK_MS, alive = isProcessAlive } = {}) {
  if (!holder || typeof holder !== 'object') return true;
  const started = Date.parse(holder.startedAt);
  if (!Number.isFinite(started) || now - started > staleMs) return true;
  return !alive(Number(holder.pid));
}

// The live holder of the lock at `file`, or null when there is none (missing, stale).
export function activeUpdateLock(file, { now = Date.now(), staleMs = STALE_LOCK_MS, alive = isProcessAlive } = {}) {
  const holder = readLockFile(file);
  if (!holder || isLockStale(holder, { now, staleMs, alive })) return null;
  return holder;
}

// Cheap cross-process check: is an update, rollback or restart holding this install now?
// `ignoreRestart` skips a lock that was handed to the restart helper (the server starting
// up under that helper is the update's own result and must be able to write).
export function isUpdateLockActive(file, { ignoreRestart = false, ...options } = {}) {
  const holder = activeUpdateLock(file, options);
  if (!holder) return false;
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
  if (!sameFile(moved, expected.stat) || readRaw(aside) !== expected.raw) {
    try { linkSync(aside, file); } catch { /* a newer lock already exists */ }
    try { unlinkSync(aside); } catch { /* ignore */ }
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

function judgedStale(snap, { now, staleMs, alive }) {
  if (!snap?.stat) return false;
  // An empty or unreadable lock may still be in the middle of the fallback write; it
  // is abandoned only once it has sat unreadable for a grace period.
  if (!snap.holder) return now - snap.stat.mtimeMs > EMPTY_GRACE_MS;
  return isLockStale(snap.holder, { now, staleMs, alive });
}

// Takes the short .recover lock, removes the stale lock if it is unchanged, releases
// .recover. Returns true when the stale lock was removed.
function recoverStale(file, snap, { now, alive }) {
  const recover = `${file}.recover`;
  const mine = JSON.stringify({ pid: process.pid, startedAt: new Date(now).toISOString(), token: randomUUID() }) + '\n';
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
    return removeIfUnchanged(file, snap);
  } finally {
    if (readRaw(recover) === mine) { try { unlinkSync(recover); } catch { /* ignore */ } }
  }
}

const pause = ms => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* no wait available */ } };

export function acquireLockFile(file, { source = 'cli', pid = process.pid, now = () => Date.now(), staleMs = STALE_LOCK_MS, alive = isProcessAlive, attempts = 8 } = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  const token = randomUUID();
  for (let attempt = 0; attempt < attempts; attempt++) {
    const record = { pid, startedAt: new Date(now()).toISOString(), source, token };
    if (publishExclusive(file, JSON.stringify(record) + '\n')) {
      return { file, token, record, release: () => releaseLockFile(file, token) };
    }
    const snap = snapshot(file);
    if (!snap || snap.changed) { pause(2 + attempt * 3); continue; } // released or replaced meanwhile
    if (!judgedStale(snap, { now: now(), staleMs, alive })) {
      if (snap.holder) throw new UpdateLockedError(snap.holder);
      pause(5 + attempt * 5); // a fresh, still-unreadable lock: give its writer a moment
      continue;
    }
    if (!recoverStale(file, snap, { now: now(), alive })) pause(2 + attempt * 3);
  }
  throw new UpdateLockedError(readLockFile(file));
}

export function acquireUpdateLock(dataRoot, options = {}) {
  return acquireLockFile(updateLockPath(dataRoot), options);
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
