#!/usr/bin/env node
// Detached restart helper for local Plainhand.
// Waits for the previous server process to exit and release its port, then starts
// the updated plainhand-server.mjs on the same port and workspace in the background.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

export async function restartServer({ pid, port, appRoot, dataRoot, env = process.env, logFile }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid restart port.');
  if (!appRoot || !dataRoot) throw new Error('Restart requires appRoot and dataRoot.');
  const resolvedApp = path.resolve(appRoot);
  const resolvedData = path.resolve(dataRoot);
  const serverEntry = path.join(resolvedApp, 'plainhand-server.mjs');
  const resolvedLog = logFile || path.join(resolvedData, 'data', 'plainhand', 'server.log');

  await waitForExit(pid);
  await waitForPortFree(port);

  mkdirSync(path.dirname(resolvedLog), { recursive: true });
  try { if (statSync(resolvedLog).size > 1_000_000) writeFileSync(resolvedLog, ''); } catch { /* no log yet */ }
  const logFd = openSync(resolvedLog, 'a');
  const isCheckout = existsSync(path.join(resolvedApp, '.git'));
  const childEnv = {
    ...env,
    PLAINHAND_CONNECTORS: env.PLAINHAND_CONNECTORS || path.join(resolvedData, 'data', 'plainhand', 'connectors'),
  };
  try {
    const child = spawn(process.execPath, [serverEntry, '--port', String(port), '--data-root', resolvedData], {
      cwd: isCheckout ? resolvedApp : resolvedData,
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
  } finally {
    closeSync(logFd);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const selfPath = fileURLToPath(import.meta.url);
  try {
    await restartServer({
      pid: opts.pid ? Number(opts.pid) : 0,
      port: Number(opts.port),
      appRoot: opts['app-root'],
      dataRoot: opts['data-root'],
    });
  } catch (error) {
    console.error(`[plainhand-restart] ${error.message}`);
    process.exitCode = 1;
  } finally {
    if (opts['cleanup-self']) {
      try { unlinkSync(selfPath); } catch { /* ignore cleanup failure */ }
    }
  }
}
