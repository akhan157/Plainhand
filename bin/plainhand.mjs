#!/usr/bin/env node
// One command for a normal user: the curl installer on the README.
// It keeps the code separate from the workspace (the home folder unless this is
// a git checkout), installs Chromium once when needed, starts the local server
// and opens the browser. No clone, no npm setup, no terminal beyond this.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, linkSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
// Update commands run in a separate process so they can replace the launcher.
const COMMANDS = { update: 'apply', rollback: 'rollback', 'update-check': 'check', migrate: 'migrate', status: 'status' };
// Handled here: stop a copy that was started with --background.
const LOCAL_COMMANDS = new Set(['stop']);
const VALUE_OPTIONS = new Set(['--port', '--data-root', '--version']);
const flags = new Set();
const updaterArgs = [];
let portValue = process.env.PLAINHAND_PORT || '3210';
let explicitRoot;
let command;
let localCommand;

for (let index = 0; index < argv.length; index++) {
  const item = argv[index];
  const equals = item.indexOf('=');
  const option = equals < 0 ? item : item.slice(0, equals);
  if (VALUE_OPTIONS.has(option)) {
    // Consume option values before looking for a command such as "status".
    const next = argv[index + 1];
    const separateValue = equals < 0 && next && !next.startsWith('-');
    const value = equals >= 0 ? item.slice(equals + 1) : separateValue ? next : '';
    if (separateValue) index++;
    if (option === '--data-root') {
      if (!value || value.startsWith('-')) {
        console.error('Pass a folder after --data-root.');
        process.exit(1);
      }
      explicitRoot = value;
      continue;
    }
    if (option === '--port') portValue = value;
    updaterArgs.push(item);
    if (separateValue) updaterArgs.push(value);
  } else if (item === '--background' || item === '--foreground') {
    flags.add(item);
  } else if (!command && !localCommand && Object.hasOwn(COMMANDS, item)) {
    command = COMMANDS[item];
  } else if (!command && !localCommand && LOCAL_COMMANDS.has(item)) {
    localCommand = item;
  } else {
    flags.add(item);
    updaterArgs.push(item);
  }
}

const port = Number(portValue);
const checkout = existsSync(path.join(APP_ROOT, '.git'));
const dataRoot = path.resolve(explicitRoot || (checkout ? APP_ROOT : path.join(os.homedir(), '.plainhand')));
// Downloaded AI programs live in the workspace, which an update never replaces.
const childEnv = { ...process.env, PLAINHAND_CONNECTORS: process.env.PLAINHAND_CONNECTORS || path.join(dataRoot, 'data', 'plainhand', 'connectors') };
const LOCAL_API = path.join(dataRoot, 'data', 'plainhand', 'local-api.json');
const LOG_FILE = path.join(dataRoot, 'data', 'plainhand', 'server.log');

// "plainhand --version" (or -v) prints the installed version. With update or rollback,
// --version names the release to move to instead, so it only prints without a command.
const versionAsked = flags.has('-v') || argv.some(item => item === '--version' || item.startsWith('--version='));
if (versionAsked && !command && !flags.has('--help') && !flags.has('-h')) {
  let version = null;
  try { version = readFileSync(path.join(APP_ROOT, 'VERSION'), 'utf8').trim().split(/\s+/)[0] || null; } catch { /* fall back to package.json */ }
  if (!version) try { version = JSON.parse(readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version || null; } catch { /* unknown */ }
  console.log(version || 'unknown');
  process.exit(version ? 0 : 1);
}

if (flags.has('--help') || flags.has('-h')) {
  console.log(`Plainhand — your job applications, in your own words

Install:
  curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh

Usage:
  plainhand                 Start Plainhand and open it in your browser
  plainhand --background    Start it without keeping this window busy; you can close the window
  plainhand stop            Stop a copy that is running in the background
  plainhand --port 3211
  plainhand --data-root /path/to/workspace
  plainhand --check
  plainhand --version
  plainhand update          Install the newest release; your workspace is kept
  plainhand rollback        Return to the version before the last update
  plainhand status          Show versions and any pending workspace migration

Options:
  --port <number>     Port to use (default 3210)
  --data-root <dir>   Workspace folder (default: this checkout, or ~/.plainhand)
  --no-open           Do not open the browser
  --background        Run in the background (closing the window does not stop Plainhand)
  --foreground        Keep Plainhand in this window instead (the installed command runs in the background)
  --check             Check Node, Chromium and the workspace, then exit
  --version, -v       Print the installed version and exit
  --version <tag>     For update and rollback: the release tag or ref to use
  --help              Show this help

Node.js 22 or newer is required. The first run downloads Chromium once.`);
  process.exit(0);
}

const major = Number(String(process.versions.node).split('.')[0]);
if (major < 22) {
  console.error(`Plainhand needs Node.js 22 or newer (this is ${process.versions.node}). Install it from https://nodejs.org and run the command again.`);
  process.exit(1);
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Choose a port between 1 and 65535.');
  process.exit(1);
}

if (command) {
  const result = spawnSync(process.execPath, [
    path.join(APP_ROOT, 'lib', 'plainhand-update.mjs'), command, '--data-root', dataRoot, ...updaterArgs,
  ], { cwd: APP_ROOT, stdio: 'inherit', env: childEnv });
  process.exit(result.status ?? 1);
}

await mkdir(dataRoot, { recursive: true });
const { chromium } = await import('playwright');
const chromiumPath = chromium.executablePath();
const hasChromium = existsSync(chromiumPath);

if (flags.has('--check')) {
  console.log(`Node.js ${process.versions.node}`);
  // The state version tells a candidate (and support) whether a start will migrate.
  const stateFile = path.join(dataRoot, 'data', 'plainhand', 'workspace.json');
  let state = existsSync(stateFile) ? 'state version unreadable' : 'new workspace';
  if (existsSync(stateFile)) {
    try {
      const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
      const version = Number.isInteger(parsed.version) ? parsed.version : 1;
      let current = null;
      try { current = (await import(pathToFileURL(path.join(APP_ROOT, 'plainhand', 'migrations.mjs')).href)).STATE_VERSION; } catch { /* deps may be missing; the version alone is useful */ }
      state = current && version < current ? `state version ${version} (migrates to ${current} on the next start)` : `state version ${version}`;
    } catch { /* keep the unreadable message */ }
  }
  console.log(`Workspace ${dataRoot} (${state})`);
  console.log(`Chromium ${hasChromium ? chromiumPath : 'not installed'}`);
  console.log(`Plainhand ${path.join(APP_ROOT, 'plainhand-server.mjs')}`);
  process.exit(0);
}

if (!hasChromium) {
  console.log('Setting up Chromium once for PDFs and form assistance…');
  const cli = path.join(APP_ROOT, 'node_modules', 'playwright', 'cli.js');
  const result = spawnSync(process.execPath, [cli, 'install', 'chromium'], { cwd: APP_ROOT, stdio: 'inherit', timeout: 10 * 60 * 1000 });
  if (result.error || result.status !== 0) {
    console.warn('Chromium did not install. Plainhand can still run; PDFs and form assistance need it.');
    console.warn('If needed, run: npx playwright install chromium');
  }
}

// ── Is something already on this port? ─────────────────────────────────────────
// Plainhand itself (open it instead of starting a second copy), another program (pick
// the next free port), or nothing.
async function isPlainhand(portNumber) {
  try {
    const response = await fetch(`http://127.0.0.1:${portNumber}/`, { signal: AbortSignal.timeout(1500) });
    return /plainhand-session/.test(await response.text());
  } catch { return false; }
}
function isFree(portNumber) {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(portNumber, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}
const openBrowser = url => {
  if (flags.has('--no-open')) return;
  try {
    if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* the printed address is enough */ }
};

if (localCommand === 'stop') {
  let info = null;
  // The exact note this run judges. A server starting meanwhile writes a new one; that
  // replacement is never removed or signalled on the strength of the old one.
  let raw = null;
  try { raw = readFileSync(LOCAL_API, 'utf8'); } catch { /* not running */ }
  try { info = JSON.parse(raw); } catch { /* not running */ }
  const sameNote = () => { try { return raw !== null && readFileSync(LOCAL_API, 'utf8') === raw; } catch { return false; } };
  // Removes the note only if it is still the one read above: it is moved aside first (one
  // step), checked there, and put back with link() (which never replaces a newer note)
  // if it turns out to be a replacement.
  const removeNote = () => {
    if (!sameNote()) return;
    const aside = `${LOCAL_API}.stop-${process.pid}`;
    try { renameSync(LOCAL_API, aside); } catch { return; }
    let moved = null;
    try { moved = readFileSync(aside, 'utf8'); } catch { /* checked below */ }
    if (moved !== raw) {
      try { linkSync(aside, LOCAL_API); } catch (error) {
        // No hard links on this disk: rename it back unless a newer note stands.
        if (error?.code !== 'EEXIST' && !existsSync(LOCAL_API)) { try { renameSync(aside, LOCAL_API); return; } catch { /* keep the copy below */ } }
      }
    }
    try { unlinkSync(aside); } catch { /* already gone */ }
  };
  const replaced = () => {
    console.log('Plainhand was started again while it was being stopped. Its new copy was left running; type plainhand stop again to stop it.');
    process.exit(0);
  };
  // The note a server leaves names its pid, boot id and start time. A dead pid, a reused
  // one (another boot, another start time), or nothing Plainhand answering on its port
  // means the note outlived its server: remove it, so an update or the next stop is never
  // held up by it, and never signal the program that now has that pid.
  const { isLockStale } = await import(pathToFileURL(path.join(APP_ROOT, 'lib', 'update-lock.mjs')).href);
  const portNumber = Number(info?.port);
  const validPort = Number.isInteger(portNumber) && portNumber > 0 && portNumber < 65536;
  const stale = !info?.pid || isLockStale(info) || !validPort;
  if (stale || !(await isPlainhand(portNumber))) {
    // A live server that was only slow to answer keeps its note: the MCP bridge and the
    // updater's pause handshake depend on it. The note goes only when its process is gone
    // or nothing at all listens on its port.
    if (existsSync(LOCAL_API) && (stale || await isFree(portNumber))) {
      if (raw !== null && !sameNote()) replaced();
      removeNote();
    }
    console.log('Plainhand is not running in the background.');
    process.exit(0);
  }
  if (!sameNote()) replaced();
  try { process.kill(info.pid, 'SIGTERM'); console.log('Plainhand stopped. Your work is saved.'); }
  catch { console.log('Plainhand is not running in the background.'); }
  process.exit(0);
}

let chosenPort = port;
if (await isPlainhand(port)) {
  const url = `http://127.0.0.1:${port}`;
  console.log(`Plainhand is already running. Opening it: ${url}`);
  openBrowser(url);
  process.exit(0);
}
if (!(await isFree(port))) {
  chosenPort = 0;
  for (let next = port + 1; next <= Math.min(port + 20, 65535); next++) {
    if (await isFree(next)) { chosenPort = next; break; }
  }
  if (!chosenPort) {
    console.error(`Another program is using Plainhand's address (port ${port}) and no nearby one is free. Close other programs, or start Plainhand with: plainhand --port 4000`);
    process.exit(1);
  }
  console.log(`Another program is using port ${port}, so Plainhand will use ${chosenPort} instead.`);
}

const serverArgs = [path.join(APP_ROOT, 'plainhand-server.mjs'), '--port', String(chosenPort), '--data-root', dataRoot];
const serverCwd = checkout ? APP_ROOT : dataRoot;

// The installed command sets PLAINHAND_DEFAULT_BACKGROUND, so typing plainhand leaves it
// running when the window closes; --foreground keeps it in the window.
if ((flags.has('--background') || process.env.PLAINHAND_DEFAULT_BACKGROUND === '1') && !flags.has('--foreground')) {
  // Detached from this window: closing the Terminal does not stop Plainhand. Its output
  // goes to a log file; the address is opened once the server answers.
  // The same hardened opener the restart helper uses: never through a symlink (on the
  // log or any folder under the workspace), owner-only, trimmed past 1 MB.
  const { openPrivateLog } = await import(pathToFileURL(path.join(APP_ROOT, 'lib', 'plainhand-restart.mjs')).href);
  let log;
  try { log = openPrivateLog(LOG_FILE, { root: dataRoot }); }
  catch (error) { console.error(`Plainhand could not open its log: ${error.message}`); process.exit(1); }
  // Where this start's notes begin in the log, so a failure can quote its own reason.
  let logStart = 0;
  try { logStart = statSync(LOG_FILE).size; } catch { /* a new log */ }
  const background = spawn(process.execPath, serverArgs, { cwd: serverCwd, stdio: ['ignore', log, log], detached: true, windowsHide: true, env: childEnv });
  closeSync(log);
  let exited = null;
  background.on('exit', code => { exited = code ?? 1; });
  background.on('error', error => { exited = 1; console.error(`Plainhand could not start: ${error.message}`); });
  for (let waited = 0; waited < 45000 && exited === null; waited += 250) {
    if (await isPlainhand(chosenPort)) break;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (exited !== null || !(await isPlainhand(chosenPort))) {
    // The server's own one-line reason ("Plainhand could not start: ..."), when it wrote one.
    let reason = null;
    try {
      const notes = readFileSync(LOG_FILE).subarray(logStart).toString('utf8');
      reason = notes.split(/\r?\n/).filter(line => /^Plainhand could not start\b/.test(line)).at(-1) || null;
    } catch { /* no log to read */ }
    if (reason) console.error(reason);
    console.error('Plainhand did not start. Its notes are in this file, which you can send when asking for help:');
    console.error(`  ${LOG_FILE}`);
    process.exit(1);
  }
  background.unref();
  const url = `http://127.0.0.1:${chosenPort}`;
  console.log(`Plainhand is running in the background: ${url}`);
  console.log('You can close this window. To stop Plainhand later, type: plainhand stop');
  openBrowser(url);
  process.exit(0);
}

const child = spawn(process.execPath, serverArgs, { cwd: serverCwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: childEnv });

let opened = false;
child.stdout.on('data', chunk => {
  process.stdout.write(chunk);
  const match = String(chunk).match(/Plainhand is ready → (http:\/\/127\.0\.0\.1:\d+)/);
  if (match && !opened) {
    opened = true;
    console.log('Keep this window open while you use Plainhand: closing it stops Plainhand. (Your work is saved.)');
    console.log('To use Plainhand without this window, press Ctrl+C and run: plainhand --background');
    openBrowser(match[1]);
  }
});
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('error', error => {
  console.error(`Plainhand could not start: ${error.message}`);
  process.exit(1);
});
child.on('exit', code => process.exit(code ?? 1));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { try { child.kill(signal); } catch {} });
}
