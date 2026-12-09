// Local in-app Update & Restart coordinator.
// Runs lib/plainhand-update.mjs while the current server stays responsive (so errors
// never strand the user), streams plain progress messages, then hands off to a
// detached restart helper that starts the updated server on the same port and workspace.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProcess } from './agents.mjs';

const DEFAULT_APP_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RESTART_SCRIPT_PATH = path.join(DEFAULT_APP_ROOT, 'lib', 'plainhand-restart.mjs');
// Read once at startup so the restart handoff still works after APP_ROOT is replaced on disk.
const RESTART_SCRIPT_SOURCE = readFileSync(RESTART_SCRIPT_PATH, 'utf8');

const CHECK_CACHE_MS = 60_000;
const APPLY_TIMEOUT_MS = 10 * 60_000;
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
  if (/changes to versioned files/i.test(text)) {
    return 'This Plainhand folder has uncommitted changes, so the update stopped before touching anything. Commit or stash your changes, then try again.';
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
  const lines = text.split(/\r?\n/).map(item => item.trim()).filter(Boolean);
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

export function runApplyProcess({ appRoot, dataRoot, onStep, timeoutMs = APPLY_TIMEOUT_MS, env = process.env }) {
  return new Promise((resolve, reject) => {
    const script = path.join(appRoot, 'lib', 'plainhand-update.mjs');
    const cwd = isCheckoutRoot(appRoot) ? appRoot : os.tmpdir();
    const childEnv = { ...env, PLAINHAND_APP_ROOT: appRoot };
    if (!childEnv.PLAINHAND_HOME && !isCheckoutRoot(appRoot) && path.basename(appRoot) === 'app') {
      childEnv.PLAINHAND_HOME = path.dirname(appRoot);
    }
    const child = spawn(process.execPath, [script, 'apply', '--data-root', dataRoot, '--json'], {
      cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let stderrLine = '';
    let settled = false;
    const finish = fn => value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const appendBounded = (current, chunk) => {
      const next = current + chunk;
      return next.length > MAX_CAPTURE_BYTES ? next.slice(-MAX_CAPTURE_BYTES) : next;
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      finish(reject)(new Error('The update timed out while downloading or installing.'));
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      stdout = appendBounded(stdout, String(chunk));
    });
    child.stderr.on('data', chunk => {
      const text = String(chunk);
      stderr = appendBounded(stderr, text);
      stderrLine += text;
      const lines = stderrLine.split(/\r?\n/);
      stderrLine = lines.pop() ?? '';
      for (const line of lines) {
        const step = parseUpdateStep(line);
        if (step) onStep?.(step);
      }
    });
    child.once('error', error => finish(reject)(error));
    child.once('close', code => {
      if (stderrLine.trim()) {
        const step = parseUpdateStep(stderrLine);
        if (step) onStep?.(step);
      }
      if (code !== 0) {
        finish(reject)(new Error(stderr.trim() || stdout.trim() || `Updater exited with status ${code}`));
        return;
      }
      const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
      if (!line) {
        finish(reject)(new Error('The updater finished without returning a status.'));
        return;
      }
      try {
        finish(resolve)(JSON.parse(line));
      } catch {
        finish(reject)(new Error('The updater returned an unreadable status.'));
      }
    });
  });
}

export async function spawnRestartHelper({ appRoot, dataRoot, port, pid = process.pid, env = process.env }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Could not determine the port Plainhand is running on.');
  }
  const resolvedApp = path.resolve(appRoot);
  const resolvedData = path.resolve(dataRoot);
  const tempScript = path.join(os.tmpdir(), `plainhand-restart-${randomUUID()}.mjs`);
  writeFileSync(tempScript, RESTART_SCRIPT_SOURCE, { mode: 0o600 });

  const logFile = path.join(resolvedData, 'data', 'plainhand', 'server.log');
  mkdirSync(path.dirname(logFile), { recursive: true });
  try { if (statSync(logFile).size > 1_000_000) writeFileSync(logFile, ''); } catch { /* no log yet */ }
  const logFd = openSync(logFile, 'a');
  const childEnv = {
    ...env,
    PLAINHAND_CONNECTORS: env.PLAINHAND_CONNECTORS || path.join(resolvedData, 'data', 'plainhand', 'connectors'),
  };
  try {
    const child = spawn(process.execPath, [
      tempScript,
      '--pid', String(pid),
      '--port', String(port),
      '--app-root', resolvedApp,
      '--data-root', resolvedData,
      '--cleanup-self',
    ], {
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
    return child.pid;
  } catch (error) {
    try { unlinkSync(tempScript); } catch { /* ignore */ }
    throw error;
  } finally {
    closeSync(logFd);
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
  now = () => new Date().toISOString(),
} = {}) {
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

  async function start() {
    if (job.state === 'updating' || job.state === 'restarting') {
      return { started: false, status: snapshot() };
    }
    const busyReason = isBusy ? await isBusy() : null;
    if (busyReason) {
      throw Object.assign(new Error(busyReason), { statusCode: 409, code: 'UPDATE_BUSY' });
    }
    const kind = lastRelease?.kind || (isCheckoutRoot(appRoot) ? 'checkout' : 'installer');
    const startedAt = now();
    const initial = setJob({
      state: 'updating',
      kind,
      targetVersion: lastRelease?.latest || null,
      step: 'Downloading and installing the new release…',
      startedAt,
    });

    activeRun = (async () => {
      try {
        const runner = applyFn || runApplyProcess;
        const result = await runner({
          appRoot,
          dataRoot,
          onStep: step => {
            if (job.state === 'updating' && step && step !== job.step) {
              setJob({ ...job, step });
            }
          },
        });
        clearCheckCache();
        if (!result || result.status === 'current') {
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
          await effectiveRestart({ appRoot, dataRoot, port, pid: process.pid, env: process.env });
        }
        if (onRestart) await onRestart(result);
      } catch (error) {
        clearCheckCache();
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
    clearCheckCache,
    whenIdle: () => activeRun || Promise.resolve(),
  };
}
