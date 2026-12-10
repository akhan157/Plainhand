#!/usr/bin/env node
// Detached restart helper for local Plainhand.
// Waits for the previous server process to exit and release its port, starts the updated
// plainhand-server.mjs on the same port and workspace in the background, and waits until
// the new server actually answers before reporting success.
//
// This file is copied into a private temporary folder and run from there (the app folder
// may be replaced underneath it), so it must stay self-contained: no relative imports.
import { spawn } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_LOG_BYTES = 1_000_000;
export const READY_TIMEOUT_MS = 20_000;

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (!item.startsWith('--')) continue;
    const eq = item.indexOf('=');
    if (eq >= 0) {
      options[item.slice(2, eq)] = item.slice(eq + 1);
    } else if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
      options[item.slice(2)] = argv[++i];
    } else {
      options[item.slice(2)] = true;
    }
  }
  return options;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const cleanVersion = value => String(value || '').trim().replace(/^v/, '');

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function isPortFree(port) {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

export async function waitForExit(pid, { graceMs = 15000, forceMs = 5000, pollMs = 100 } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  const softDeadline = Date.now() + graceMs;
  while (isProcessAlive(pid) && Date.now() < softDeadline) await sleep(pollMs);
  if (!isProcessAlive(pid)) return true;
  try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  const hardDeadline = Date.now() + forceMs;
  while (isProcessAlive(pid) && Date.now() < hardDeadline) await sleep(pollMs);
  return !isProcessAlive(pid);
}

export async function waitForPortFree(port, { timeoutMs = 10000, pollMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortFree(port)) return true;
    await sleep(pollMs);
  }
  return isPortFree(port);
}

// Opens the server log for appending without ever following a symlink: a planted link
// could otherwise redirect Plainhand's output into another file. Owner-only (0600).
export function openPrivateLog(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  let existing = null;
  try { existing = lstatSync(file); } catch { /* no log yet */ }
  if (existing?.isSymbolicLink()) throw new Error(`Refusing to write the Plainhand log through a symbolic link: ${file}`);
  if (existing && !existing.isFile()) throw new Error(`The Plainhand log path is not a regular file: ${file}`);
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW || 0);
  const fd = openSync(file, flags, 0o600);
  try {
    if (fstatSync(fd).size > MAX_LOG_BYTES) ftruncateSync(fd, 0);
  } catch { /* keep appending */ }
  return fd;
}

function writePrivateFile(file, contents) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    try { if (lstatSync(file).isSymbolicLink()) unlinkSync(file); } catch { /* none yet */ }
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temp, contents, { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  } catch { /* best effort */ }
}

// ── update lock handoff (mirrors lib/update-lock.mjs; this file must stay self-contained) ──

function readLock(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

export function handoffLock(file, token, pid = process.pid) {
  if (!file || !token) return false;
  const holder = readLock(file);
  if (!holder || holder.token !== token) return false;
  writePrivateFile(file, JSON.stringify({ ...holder, pid, source: holder.source || 'app', handedOffAt: new Date().toISOString() }) + '\n');
  return readLock(file)?.pid === pid;
}

export function releaseLock(file, token) {
  if (!file || !token) return false;
  if (readLock(file)?.token !== token) return false;
  try { unlinkSync(file); return true; } catch { return false; }
}

// ── readiness ───────────────────────────────────────────────────

// Asks the new server who it is. /api/extension/health answers without a session and
// reports the running version; older servers without it still serve the page at /.
export async function probeServer(port, { timeoutMs = 1500 } = {}) {
  const base = `http://127.0.0.1:${port}`;
  const get = async route => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try { return await fetch(base + route, { signal: controller.signal, cache: 'no-store' }); }
    finally { clearTimeout(timer); }
  };
  try {
    const health = await get('/api/extension/health');
    if (health.ok) {
      const info = await health.json().catch(() => ({}));
      return { ok: true, version: info?.version ? cleanVersion(info.version) : null };
    }
    const page = await get('/');
    if (page.ok && /plainhand-session/.test(await page.text())) return { ok: true, version: null };
    return { ok: false, status: page.status };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

export async function waitForReady({ port, child = null, expectedVersion = null, timeoutMs = READY_TIMEOUT_MS, pollMs = 200, probe = probeServer } = {}) {
  let exited = null;
  const onExit = (code, signal) => { exited = { code, signal }; };
  child?.once?.('exit', onExit);
  const want = expectedVersion ? cleanVersion(expectedVersion) : null;
  const deadline = Date.now() + timeoutMs;
  let last = null;
  try {
    while (Date.now() < deadline) {
      if (exited) throw new Error(`The restarted Plainhand server stopped right after starting (exit ${exited.code ?? exited.signal}).`);
      last = await probe(port);
      if (exited) throw new Error(`The restarted Plainhand server stopped right after starting (exit ${exited.code ?? exited.signal}).`);
      if (last?.ok) {
        if (want && last.version && last.version !== want) {
          throw new Error(`The restarted Plainhand server is running ${last.version}, not ${want}.`);
        }
        return last;
      }
      await sleep(pollMs);
    }
    throw new Error(`The restarted Plainhand server did not answer on port ${port} within ${Math.round(timeoutMs / 1000)} seconds.`);
  } finally {
    child?.off?.('exit', onExit);
  }
}

export async function restartServer({
  pid,
  port,
  appRoot,
  dataRoot,
  env = process.env,
  logFile,
  expectedVersion = null,
  readyTimeoutMs = READY_TIMEOUT_MS,
  exitOptions = {},
  portOptions = {},
  serverEntry: entryOverride = null,
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid restart port.');
  if (!appRoot || !dataRoot) throw new Error('Restart requires appRoot and dataRoot.');
  const resolvedApp = path.resolve(appRoot);
  const resolvedData = path.resolve(dataRoot);
  const serverEntry = entryOverride || path.join(resolvedApp, 'plainhand-server.mjs');
  const resolvedLog = logFile || path.join(resolvedData, 'data', 'plainhand', 'server.log');

  if (!(await waitForExit(pid, exitOptions))) {
    throw new Error(`The previous Plainhand process (pid ${pid}) did not stop, so the update could not restart it.`);
  }
  if (!(await waitForPortFree(port, portOptions))) {
    throw new Error(`Port ${port} is still in use by another program, so Plainhand could not restart on it.`);
  }
  if (!existsSync(serverEntry)) throw new Error(`The updated Plainhand server is missing: ${serverEntry}`);

  let logFd = null;
  try { logFd = openPrivateLog(resolvedLog); }
  catch (error) { console.error(`[plainhand-restart] ${error.message}; the restarted server's output is not logged.`); }
  const isCheckout = existsSync(path.join(resolvedApp, '.git'));
  const childEnv = {
    ...env,
    PLAINHAND_CONNECTORS: env.PLAINHAND_CONNECTORS || path.join(resolvedData, 'data', 'plainhand', 'connectors'),
  };
  let child;
  try {
    child = spawn(process.execPath, [serverEntry, '--port', String(port), '--data-root', resolvedData], {
      cwd: isCheckout ? resolvedApp : resolvedData,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd ?? 'ignore', logFd ?? 'ignore'],
      env: childEnv,
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
  } finally {
    if (logFd !== null) closeSync(logFd);
  }
  try {
    await waitForReady({ port, child, expectedVersion, timeoutMs: readyTimeoutMs });
  } catch (error) {
    // A server that never became ready must not linger holding the port.
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
    }
    throw error;
  }
  child.unref();
  return child.pid;
}

export function writeRestartError(dataRoot, { message, logFile }) {
  if (!dataRoot) return;
  const file = path.join(path.resolve(dataRoot), 'data', 'plainhand', 'restart-error.json');
  writePrivateFile(file, JSON.stringify({ at: new Date().toISOString(), error: message, log: logFile || null }, null, 2) + '\n');
}

// Removes this helper's private temporary folder (plainhand-restart-XXXX) or, for an
// older handoff, just the script itself. Never removes anything outside the temp dir.
export function cleanupHelper(selfPath) {
  const dir = path.dirname(selfPath);
  const real = value => { try { return realpathSync(value); } catch { return path.resolve(value); } };
  if (real(path.dirname(dir)) === real(os.tmpdir()) && path.basename(dir).startsWith('plainhand-restart-')) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch { /* fall through */ }
  }
  try { unlinkSync(selfPath); } catch { /* ignore cleanup failure */ }
}

// Node resolves the main module through symlinks (macOS /var → /private/var), so compare
// real paths; otherwise the helper copied into the temp folder would never run.
const isMain = () => {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  try { return realpathSync(process.argv[1]) === realpathSync(self); }
  catch { return path.resolve(process.argv[1]) === self; }
};

if (isMain()) {
  const opts = parseArgs(process.argv.slice(2));
  const selfPath = fileURLToPath(import.meta.url);
  const dataRoot = opts['data-root'] ? path.resolve(opts['data-root']) : null;
  const logFile = dataRoot ? path.join(dataRoot, 'data', 'plainhand', 'server.log') : null;
  const lockFile = typeof opts['lock-file'] === 'string' ? opts['lock-file'] : null;
  const lockToken = typeof opts['lock-token'] === 'string' ? opts['lock-token'] : null;
  if (lockFile && lockToken) handoffLock(lockFile, lockToken, process.pid);
  try {
    await restartServer({
      pid: opts.pid ? Number(opts.pid) : 0,
      port: Number(opts.port),
      appRoot: opts['app-root'],
      dataRoot,
      logFile,
      expectedVersion: typeof opts['expected-version'] === 'string' ? opts['expected-version'] : null,
    });
    if (dataRoot) { try { rmSync(path.join(dataRoot, 'data', 'plainhand', 'restart-error.json'), { force: true }); } catch { /* ignore */ } }
  } catch (error) {
    console.error(`[plainhand-restart] ${error.message}${logFile ? ` See ${logFile} for details.` : ''}`);
    writeRestartError(dataRoot, { message: error.message, logFile });
    process.exitCode = 1;
  } finally {
    if (lockFile && lockToken) releaseLock(lockFile, lockToken);
    if (opts['cleanup-self']) cleanupHelper(selfPath);
  }
}
