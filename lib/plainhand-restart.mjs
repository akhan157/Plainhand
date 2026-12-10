#!/usr/bin/env node
// Detached restart helper for local Plainhand.
// Waits for the previous server process to exit and release its port, starts the updated
// plainhand-server.mjs on the same port and workspace in the background, and waits until
// the new server actually answers (and says which version it is) before reporting success.
//
// This file is copied into a private temporary folder, together with update-lock.mjs, and
// run from there (the app folder may be replaced underneath it). Its only relative import
// is ./update-lock.mjs, which is staged beside it.
import { spawn } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseLockFile } from './update-lock.mjs';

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
const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;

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
// (on the log itself or on any folder between `root` and the log) could otherwise
// redirect Plainhand's output into another file. Owner-only (0600). Folders below `root`
// are created one at a time and checked, never through a link. Shared by the restart
// helper, the in-app updater and bin/plainhand.mjs.
export function openPrivateLog(file, { root = null } = {}) {
  const target = path.resolve(file);
  const dir = path.dirname(target);
  const base = root ? path.resolve(root) : dir;
  const relative = path.relative(base, dir);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`The Plainhand log must be inside ${base}: ${target}`);
  mkdirSync(base, { recursive: true });
  let current = base;
  for (const part of relative ? relative.split(path.sep) : []) {
    current = path.join(current, part);
    let info = null;
    try { info = lstatSync(current); } catch { /* not created yet */ }
    if (!info) {
      try { mkdirSync(current, { mode: 0o700 }); } catch (error) { if (error?.code !== 'EEXIST') throw error; }
      info = lstatSync(current);
    }
    if (info.isSymbolicLink()) throw new Error(`Refusing to write the Plainhand log through a symbolic link: ${current}`);
    if (!info.isDirectory()) throw new Error(`The Plainhand log folder is not a folder: ${current}`);
  }
  let existing = null;
  try { existing = lstatSync(target); } catch { /* no log yet */ }
  if (existing?.isSymbolicLink()) throw new Error(`Refusing to write the Plainhand log through a symbolic link: ${target}`);
  if (existing && !existing.isFile()) throw new Error(`The Plainhand log path is not a regular file: ${target}`);
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW || 0);
  const fd = openSync(target, flags, 0o600);
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) { closeSync(fd); throw new Error(`The Plainhand log path is not a regular file: ${target}`); }
    if (info.size > MAX_LOG_BYTES) ftruncateSync(fd, 0);
  } catch (error) {
    if (/not a regular file/.test(error?.message || '')) throw error;
    /* keep appending */
  }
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

// ── readiness ───────────────────────────────────────────────────

// One GET with a single deadline for everything: connecting, the headers and the whole
// body. A server that sends its headers and then stalls the body fails the probe when
// the deadline passes; it never counts as healthy.
const MAX_PROBE_BODY = 256 * 1024;
function getWithDeadline(port, route, deadline) {
  return new Promise(resolve => {
    let res = null;
    let settled = false;
    const done = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { req.destroy(); } catch { /* ignore */ }
      try { res?.destroy(); } catch { /* ignore */ }
      resolve(value);
    };
    const req = http.get({ host: '127.0.0.1', port, path: route, headers: { Host: `127.0.0.1:${port}`, 'Cache-Control': 'no-store' }, agent: false }, response => {
      res = response;
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        body += chunk;
        if (body.length > MAX_PROBE_BODY) done({ error: 'response too large' });
      });
      response.once('end', () => done({ status: response.statusCode, body }));
      response.once('error', error => done({ error: error?.message || String(error) }));
      response.once('aborted', () => done({ error: 'response aborted' }));
    });
    req.once('error', error => done({ error: error?.message || String(error) }));
    const timer = setTimeout(() => done({ error: 'timed out', timedOut: true }), Math.max(0, deadline - Date.now()));
  });
}

// Asks the new server who it is. /api/extension/health answers without a session and
// reports the running version; an older server without it still serves the page at /,
// but then its version is unknown. Only a real Plainhand health answer ({ ok: true,
// version: "…" }) counts. Accepts probeServer(port, { timeoutMs }) or
// probeServer({ port, timeoutMs }); timeoutMs bounds the whole probe.
export async function probeServer(portOrOptions, { timeoutMs = 1500 } = {}) {
  const options = portOrOptions && typeof portOrOptions === 'object' ? portOrOptions : { port: portOrOptions, timeoutMs };
  const port = Number(options.port);
  const deadline = Date.now() + (Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : timeoutMs);
  const health = await getWithDeadline(port, '/api/extension/health', deadline);
  if (health.timedOut) return { ok: false, error: health.error, timedOut: true };
  if (health.status >= 200 && health.status < 300) {
    let parsed = null;
    try { parsed = JSON.parse(health.body); } catch { parsed = null; }
    if (parsed && parsed.ok === true && typeof parsed.version === 'string') {
      const version = cleanVersion(parsed.version);
      if (RELEASE_VERSION.test(version)) return { ok: true, version };
      // A Plainhand built without a VERSION file says so explicitly; nothing else that
      // is blank or not a release version counts.
      if (parsed.version === 'unknown' && parsed.app === 'plainhand') return { ok: true, version: null };
    }
    return { ok: false, error: 'the health answer is not from Plainhand' };
  }
  // Only an older Plainhand without the health route (404) is checked through its page.
  if (health.status !== 404) return health.error ? { ok: false, error: health.error } : { ok: false, status: health.status };
  if (Date.now() >= deadline) return { ok: false, error: 'timed out', timedOut: true };
  const page = await getWithDeadline(port, '/', deadline);
  if (page.timedOut) return { ok: false, error: page.error, timedOut: true };
  if (page.status >= 200 && page.status < 300 && /plainhand-session/.test(page.body || '')) return { ok: true, version: null };
  return page.error ? { ok: false, error: page.error } : { ok: false, status: page.status };
}

// Resolves once the new server answers. With an expected version, the answer must name
// it: a server that answers on another version (or never says which) is still a working
// Plainhand, so it is returned with a `warning` instead of being treated as a failure.
// Only a server that never answers (or exits) is an error.
export async function waitForReady({ port, child = null, expectedVersion = null, timeoutMs = READY_TIMEOUT_MS, pollMs = 200, probe = probeServer } = {}) {
  let exited = null;
  const onExit = (code, signal) => { exited = { code, signal }; };
  child?.once?.('exit', onExit);
  const want = expectedVersion ? cleanVersion(expectedVersion) : null;
  const deadline = Date.now() + timeoutMs;
  let unversioned = null;
  const stopped = () => new Error(`The restarted Plainhand server stopped right after starting (exit ${exited.code ?? exited.signal}).`);
  try {
    while (Date.now() < deadline) {
      if (exited) throw stopped();
      const last = await probe(port);
      if (exited) throw stopped();
      if (last?.ok) {
        if (!want || last.version === want) return last;
        if (last.version) {
          return { ...last, warning: `Plainhand restarted, but it is running ${last.version}, not ${want}. It was left running so Plainhand stays usable; try the update again, or run plainhand update in Terminal.` };
        }
        unversioned = last;
      }
      await sleep(pollMs);
    }
    if (unversioned) {
      return { ...unversioned, warning: `Plainhand restarted, but it did not say which version it is running (expected ${want}). It was left running; check Settings → About, or run plainhand update in Terminal.` };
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
  try { logFd = openPrivateLog(resolvedLog, { root: resolvedData }); }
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
  let ready;
  try {
    ready = await waitForReady({ port, child, expectedVersion, timeoutMs: readyTimeoutMs });
  } catch (error) {
    // A server that never became ready must not linger holding the port.
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
    }
    throw error;
  }
  child.unref();
  // A healthy server on an unexpected (or unknown) version keeps running: the caller
  // records the warning instead of leaving the person with nothing running.
  return { pid: child.pid, version: ready?.version ?? null, warning: ready?.warning || null };
}

export const restartErrorPath = dataRoot => path.join(path.resolve(dataRoot), 'data', 'plainhand', 'restart-error.json');

// What the restart left behind for the app to show: an error (nothing restarted) or a
// warning (Plainhand restarted, but not on the version the update installed).
export function writeRestartError(dataRoot, { message, logFile, warning = false, version = null, expectedVersion = null }) {
  if (!dataRoot) return;
  const record = { at: new Date().toISOString(), kind: warning ? 'warning' : 'error', error: message, log: logFile || null };
  if (version) record.version = version;
  if (expectedVersion) record.expectedVersion = expectedVersion;
  writePrivateFile(restartErrorPath(dataRoot), JSON.stringify(record, null, 2) + '\n');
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
  // The server that spawned this helper handed the update lock to this pid before it
  // exited (handoffUpdateLock); the helper only releases it, by token, when it is done.
  const lockFile = typeof opts['lock-file'] === 'string' ? opts['lock-file'] : null;
  const lockToken = typeof opts['lock-token'] === 'string' ? opts['lock-token'] : null;
  const expectedVersion = typeof opts['expected-version'] === 'string' ? opts['expected-version'] : null;
  try {
    const result = await restartServer({
      pid: opts.pid ? Number(opts.pid) : 0,
      port: Number(opts.port),
      appRoot: opts['app-root'],
      dataRoot,
      logFile,
      expectedVersion,
    });
    if (result?.warning) {
      console.error(`[plainhand-restart] ${result.warning}`);
      writeRestartError(dataRoot, { message: result.warning, logFile, warning: true, version: result.version, expectedVersion });
    } else if (dataRoot) {
      try { rmSync(restartErrorPath(dataRoot), { force: true }); } catch { /* ignore */ }
    }
  } catch (error) {
    console.error(`[plainhand-restart] ${error.message}${logFile ? ` See ${logFile} for details.` : ''}`);
    writeRestartError(dataRoot, { message: error.message, logFile, expectedVersion });
    process.exitCode = 1;
  } finally {
    if (lockFile && lockToken) releaseLockFile(lockFile, lockToken, { allowDurable: true });
    if (opts['cleanup-self']) cleanupHelper(selfPath);
  }
}
