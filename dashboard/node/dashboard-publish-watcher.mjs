#!/usr/bin/env node
// Debounced dashboard publish trigger.
//
// Hashes everything the dashboard payload is built from; if the hash differs
// from the last successful publish, runs the auto-publish and records the new
// hash. Designed to run on a schedule (Windows scheduled task, every 15 min)
// so a publish happens no matter which agent or editor changed the data —
// Claude Code, Codex, Antigravity, or a manual edit.
//
// State marker: .dashboard-last-publish.json (gitignored), in the workspace root.
// Manual run:   node dashboard/node/dashboard-publish-watcher.mjs [--force] [--dry-run] [--root <dir>]

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, mkdtempSync, renameSync, rmdirSync } from 'node:fs';
import path, { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { autoPublishDashboard } from './dashboard-auto-publish.mjs';

const CODE_ROOT = path.resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// Files whose CONTENT feeds the dashboard payload — the workspace data and the
// builder code itself, so a toolchain change also triggers a republish.
const DATA_INPUTS = [
  'data/applications.md',
  'data/pipeline.md',
  'data/follow-ups.md',
];
const CODE_INPUTS = [
  'templates/states.yml',
  'dashboard/node/dashboard-auth-middleware.js',
  'dashboard/node/build-dashboard-static.mjs',
  'dashboard/node/dashboard-data.mjs',
  'plainhand/remote.mjs',
];

// Directories where a file list + mtime change means the payload changes.
// (output/ is indexed for artifact links; dashboard-web/ is the UI itself.)
const DIR_INPUTS = ['output', 'reports', 'dashboard-web', 'fonts'];

function computeStateHash() {
  const hash = createHash('sha256');

  for (const [base, rel] of [...DATA_INPUTS.map(rel => [ROOT, rel]), ...CODE_INPUTS.map(rel => [CODE_ROOT, rel])]) {
    const file = join(base, rel);
    hash.update(rel);
    try {
      hash.update(readFileSync(file));
    } catch {
      hash.update('<missing>');
    }
  }

  for (const rel of DIR_INPUTS) {
    // dashboard-web/ and fonts/ are part of the code; output/ and reports/ are workspace data.
    const dir = join(['dashboard-web', 'fonts'].includes(rel) ? CODE_ROOT : ROOT, rel);
    hash.update(rel);
    if (!existsSync(dir)) {
      hash.update('<missing>');
      continue;
    }
    for (const name of readdirSync(dir, { recursive: true }).sort()) {
      try {
        const st = statSync(join(dir, String(name)));
        if (st.isFile()) {
          hash.update(`${name}:${st.size}:${st.mtimeMs}`);
        }
      } catch {
        // file vanished mid-scan — ignore, next run picks it up
      }
    }
  }

  return hash.digest('hex');
}

function readMarker() {
  try {
    return JSON.parse(readFileSync(MARKER, 'utf8'));
  } catch {
    return null;
  }
}

const args = process.argv.slice(2);
let force = false, dryRun = false, rootArg = null;
const unknown = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--force') force = true;
  else if (args[i] === '--dry-run') dryRun = true;
  else if (args[i] === '--root' && args[i + 1]) rootArg = args[++i];
  else unknown.push(args[i]);
}
if (unknown.length > 0) {
  console.error(`Unknown arg(s): ${unknown.join(', ')}`);
  console.error('Usage: node dashboard/node/dashboard-publish-watcher.mjs [--force] [--dry-run] [--root <dir>]');
  process.exit(2);
}
// The workspace whose data is published. It defaults to this checkout; the
// lock, the marker and the publish itself all follow it.
const ROOT = path.resolve(rootArg || CODE_ROOT);
const MARKER = join(ROOT, '.dashboard-last-publish.json');

// Single-flight lock: a publish takes 1-2 minutes; the scheduled task fires
// every 15. Without this, a manual run + scheduled run can deploy different
// snapshots concurrently and the OLDER one may win production.
const LOCK = join(ROOT, '.dashboard-publish.lock');
const LOCK_STALE_MS = 30 * 60 * 1000;
const lockOwner = { pid: process.pid, owner: randomUUID(), startedAt: new Date().toISOString() };
const REAP_DIR = `${LOCK}.reap`;

function takeLock() {
  try {
    writeFileSync(LOCK, `${JSON.stringify(lockOwner)}\n`, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return false;
  }
}

function readLockOwner() {
  let record;
  try {
    record = readFileSync(LOCK, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    return JSON.parse(record);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const legacy = /^(\d+) /.exec(record);
    return legacy ? { pid: Number(legacy[1]) } : null;
  }
}

function ownerIsRunning(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

function removeReaper(token) {
  if (token) {
    rmSync(join(REAP_DIR, `stale-${token}`), { force: true });
    rmSync(join(REAP_DIR, token), { force: true });
  }
  try {
    rmdirSync(REAP_DIR);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    if (error.code === 'ENOTEMPTY' || error.code === 'EEXIST') return false;
    throw error;
  }
}

function clearDeadReaper() {
  let entries;
  try {
    entries = readdirSync(REAP_DIR);
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
  if (!entries.length) return removeReaper();
  const token = entries.find(name => /^\d+-[0-9a-f-]{36}$/.test(name));
  if (!token || ownerIsRunning(Number(token.split('-')[0]))) return false;
  return removeReaper(token);
}

function staleLockExists() {
  try {
    return Date.now() - statSync(LOCK).mtimeMs >= LOCK_STALE_MS && !ownerIsRunning(readLockOwner()?.pid);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function recoverStaleLock() {
  if (!staleLockExists()) return takeLock();
  // Publish a nonempty guard directory atomically. An abandoned guard can be
  // retired by removing only its unique token before attempting rmdir.
  const token = `${lockOwner.pid}-${lockOwner.owner}`;
  const candidate = mkdtempSync(`${REAP_DIR}-`);
  try {
    writeFileSync(join(candidate, token), '');
    try {
      renameSync(candidate, REAP_DIR);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error;
      if (!clearDeadReaper()) return false;
      try {
        renameSync(candidate, REAP_DIR);
      } catch (retryError) {
        if (['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(retryError.code) && existsSync(REAP_DIR)) return false;
        throw retryError;
      }
    }
    try {
      // The stale observation must be repeated under the recovery guard.
      if (staleLockExists()) renameSync(LOCK, join(REAP_DIR, `stale-${token}`));
      return takeLock();
    } finally {
      removeReaper(token);
    }
  } finally {
    rmSync(candidate, { recursive: true, force: true });
  }
}

if (!takeLock() && !recoverStaleLock()) {
  console.log('ℹ️  Another publish is in progress — skipping this run');
  process.exit(0);
}
process.on('exit', () => {
  try {
    if (readLockOwner()?.owner === lockOwner.owner) rmSync(LOCK, { force: true });
  } catch { /* best effort */ }
});

const currentHash = computeStateHash();
const marker = readMarker();

if (!force && marker?.hash === currentHash) {
  console.log('ℹ️  Dashboard up to date — nothing to publish');
  process.exit(0);
}

const reason = force
  ? 'forced publish'
  : marker
    ? 'data changed since last publish'
    : 'no publish marker found (first run)';

if (dryRun) {
  console.log(`ℹ️  Would publish: ${reason}`);
  process.exit(0);
}

const ok = await autoPublishDashboard({ reason, root: ROOT });

if (ok) {
  writeFileSync(
    MARKER,
    `${JSON.stringify({ hash: currentHash, publishedAt: new Date().toISOString(), reason }, null, 2)}\n`,
    'utf8',
  );
  console.log('✅ Publish marker updated');
} else {
  // Marker NOT updated → hash still differs → next scheduled run retries.
  console.warn('⚠️  Publish did not complete; will retry on next run');
  process.exit(1);
}
