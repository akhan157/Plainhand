#!/usr/bin/env node
// One command for a normal user: the curl installer on the README.
// It keeps the code separate from the workspace (the home folder unless this is
// a git checkout), installs Chromium once when needed, starts the local server
// and opens the browser. No clone, no npm setup, no terminal beyond this.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
// Update commands run in a separate process so they can replace the launcher.
const COMMANDS = { update: 'apply', rollback: 'rollback', 'update-check': 'check', migrate: 'migrate', status: 'status' };
const VALUE_OPTIONS = new Set(['--port', '--data-root', '--version']);
const flags = new Set();
const updaterArgs = [];
let portValue = process.env.PLAINHAND_PORT || '3210';
let explicitRoot;
let command;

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
  } else if (!command && Object.hasOwn(COMMANDS, item)) {
    command = COMMANDS[item];
  } else {
    flags.add(item);
    updaterArgs.push(item);
  }
}

const port = Number(portValue);
const checkout = existsSync(path.join(APP_ROOT, '.git'));
const dataRoot = path.resolve(explicitRoot || (checkout ? APP_ROOT : path.join(os.homedir(), '.plainhand')));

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
  plainhand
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
  ], { cwd: APP_ROOT, stdio: 'inherit' });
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

const child = spawn(process.execPath, [
  path.join(APP_ROOT, 'plainhand-server.mjs'),
  '--port', String(port),
  '--data-root', dataRoot,
], { cwd: APP_ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

let opened = false;
const openBrowser = url => {
  if (flags.has('--no-open') || opened) return;
  opened = true;
  try {
    if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* the printed URL is enough */ }
};

child.stdout.on('data', chunk => {
  process.stdout.write(chunk);
  const match = String(chunk).match(/Plainhand is ready → (http:\/\/127\.0\.0\.1:\d+)/);
  if (match) openBrowser(match[1]);
});
child.stderr.on('data', chunk => {
  process.stderr.write(chunk);
  if (/EADDRINUSE/.test(String(chunk))) console.error(`Port ${port} is already in use. Try --port ${port + 1}.`);
});
child.on('error', error => {
  console.error(`Plainhand could not start: ${error.message}`);
  process.exit(1);
});
child.on('exit', code => process.exit(code ?? 1));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { try { child.kill(signal); } catch {} });
}
