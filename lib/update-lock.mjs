// Install-level update lock shared by the in-app Update & Restart
// (plainhand/local-update.mjs) and the CLI updater (lib/plainhand-update.mjs apply and
// rollback). Exactly one update or rollback may touch an install at a time.
//
// The lock is data/plainhand/update.lock in the workspace, created atomically with
// open(..., 'wx'). It records { pid, startedAt, source, token }. A lock whose process is
// gone, or that is older than STALE_LOCK_MS, is stale and may be taken over.
//
// The in-app updater holds the lock and passes its token to the updater child through
// PLAINHAND_UPDATE_LOCK_TOKEN, so the child knows the lock is already its own. Before a
// restart the lock is handed to the restart helper, which releases it once the new
// server answers (or the restart fails).
import { randomUUID } from 'node:crypto';
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';

export const STALE_LOCK_MS = 30 * 60_000;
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
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}

export function readUpdateLock(dataRoot) {
  const raw = readRaw(updateLockPath(dataRoot));
  return raw === null ? null : parse(raw);
}

export function isLockStale(holder, { now = Date.now(), staleMs = STALE_LOCK_MS, alive = isProcessAlive } = {}) {
  if (!holder || typeof holder !== 'object') return true;
  const started = Date.parse(holder.startedAt);
  if (!Number.isFinite(started) || now - started > staleMs) return true;
  return !alive(Number(holder.pid));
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

// Moves a stale lock out of the way without ever deleting a fresh lock someone else just
// created: the file is renamed to a private name first, then checked. If the renamed file
// is not the stale lock that was judged, it is linked back (link fails if a newer lock
// already exists, which is equally fine: someone else holds it).
function clearStale(file, staleRaw) {
  const aside = `${file}.stale-${randomUUID()}`;
  try { renameSync(file, aside); } catch { return false; }
  const moved = readRaw(aside);
  if (moved !== staleRaw) {
    try { linkSync(aside, file); } catch { /* a newer lock already exists */ }
    try { unlinkSync(aside); } catch { /* ignore */ }
    return false;
  }
  try { unlinkSync(aside); } catch { /* ignore */ }
  return true;
}

export function acquireUpdateLock(dataRoot, { source = 'cli', pid = process.pid, now = () => Date.now(), staleMs = STALE_LOCK_MS, alive = isProcessAlive } = {}) {
  const file = updateLockPath(dataRoot);
  mkdirSync(path.dirname(file), { recursive: true });
  const token = randomUUID();
  for (let attempt = 0; attempt < 3; attempt++) {
    const record = { pid, startedAt: new Date(now()).toISOString(), source, token };
    let fd;
    try {
      fd = openSync(file, 'wx', 0o600);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const raw = readRaw(file);
      if (raw === null) continue; // released between open and read
      const holder = parse(raw);
      if (!isLockStale(holder, { now: now(), staleMs, alive })) throw new UpdateLockedError(holder);
      clearStale(file, raw);
      continue;
    }
    try { writeSync(fd, JSON.stringify(record) + '\n'); } finally { closeSync(fd); }
    return { file, token, record, release: () => releaseUpdateLock(dataRoot, token) };
  }
  throw new UpdateLockedError(readUpdateLock(dataRoot));
}

export function holdsUpdateLock(dataRoot, token) {
  if (!token) return false;
  return readUpdateLock(dataRoot)?.token === token;
}

export function releaseUpdateLock(dataRoot, token) {
  const file = updateLockPath(dataRoot);
  if (!holdsUpdateLock(dataRoot, token)) return false;
  try { unlinkSync(file); return true; } catch { return false; }
}

// Records a new owner pid (the restart helper) while keeping the token, so the lock stays
// valid after the server that took it exits.
export function handoffUpdateLock(dataRoot, token, pid) {
  const file = updateLockPath(dataRoot);
  const holder = readUpdateLock(dataRoot);
  if (!holder || holder.token !== token) return false;
  const next = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(next, JSON.stringify({ ...holder, pid, handedOffAt: new Date().toISOString() }) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(next, file);
    return true;
  } catch {
    try { unlinkSync(next); } catch { /* ignore */ }
    return false;
  }
}
