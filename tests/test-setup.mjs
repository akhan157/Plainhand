import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { onPath, runChecks } from '../plainhand-setup.mjs';

const SETUP = fileURLToPath(new URL('../plainhand-setup.mjs', import.meta.url));

async function fakeRoot({ deps = true } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-setup-'));
  if (deps) for (const name of ['playwright', 'js-yaml']) await mkdir(path.join(root, 'node_modules', name), { recursive: true });
  return root;
}
const level = (results, prefix) => results.find(r => r.label.startsWith(prefix))?.level;

test('a complete machine is ready, and optional extras only warn', async () => {
  const root = await fakeRoot();
  const browser = path.join(root, 'chrome'); await writeFile(browser, '');
  try {
    const results = await runChecks({ root, nodeVersion: '22.4.0', has: command => command === 'claude', chromium: { executablePath: () => browser } });
    assert.ok(results.every(r => r.level !== 'fail'), JSON.stringify(results));
    assert.equal(level(results, 'PDF resume import'), 'warn', 'pdftotext is optional');
    assert.match(results.find(r => r.label.startsWith('AI connector already available')).label, /Claude/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('missing requirements fail with the exact fix to run', async () => {
  const root = await fakeRoot({ deps: false });
  try {
    const results = await runChecks({ root, nodeVersion: '20.11.0', has: () => false });
    assert.equal(level(results, 'Node.js'), 'fail');
    assert.match(results.find(r => r.label.startsWith('Node.js')).fix, /Node\.js 22/);
    assert.equal(results.find(r => r.label === 'Dependencies missing').fix, 'npm ci');
    assert.equal(results.find(r => r.label === 'Chromium not installed').fix, 'npx playwright install chromium');
    assert.equal(level(results, 'AI account: connect inside Plainhand'), 'ok', 'Plainhand starts without an AI connector; Connections sets it up');
    assert.match(results.find(r => r.label.startsWith('AI account')).fix, /Connections/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('onPath probes with `where` on Windows and `command -v` elsewhere', () => {
  const calls = [];
  const run = (command, args) => { calls.push([command, ...args]); return { status: 0, stdout: command === 'where' ? 'C:\\tools\\claude.exe\r\n' : '/usr/bin/claude\n' }; };
  assert.equal(onPath('claude', { platform: 'win32', run }), true);
  assert.equal(onPath('claude', { platform: 'linux', run }), true);
  assert.deepEqual(calls, [['where', 'claude'], ['sh', '-c', 'command -v claude']]);
  assert.equal(onPath('claude', { platform: 'linux', run: () => ({ status: 0, stdout: '  ' }) }), false, 'a zero exit with no path is not found');
  assert.equal(onPath('claude', { platform: 'linux', run: () => ({ status: 1, stdout: null }) }), false);
  assert.equal(onPath('plainhand-definitely-missing-command-0x9'), false, 'the real probe reports a missing command');
});

// `npm run setup -- --check` only reports: it never installs, prints one line per
// check, and its exit code says whether Plainhand can start.
test('setup --check reports every check and installs nothing', () => {
  const run = spawnSync(process.execPath, [SETUP, '--check'], { encoding: 'utf8' });
  assert.equal(run.stderr, '');
  assert.match(run.stdout, /Plainhand setup/);
  for (const label of [/Node\.js \d+/, /Dependencies installed/, /(Chromium for PDFs|Chromium not installed)/, /(PDF resume import|PDF resume import unavailable)/, /AI (connector|account)/]) assert.match(run.stdout, label);
  assert.doesNotMatch(run.stdout, /→ Install/, '--check never runs an installer');
  const ready = /\nReady\./.test(run.stdout);
  assert.equal(run.status, ready ? 0 : 1, run.stdout);
  if (ready) assert.match(run.stdout, /npm start/);
  else assert.match(run.stdout, /required items? missing\. Run npm run setup to install them\./);
});

test('setup --check on a checkout without dependencies fails with the fix and installs nothing', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-setup-bare-'));
  try {
    const copy = path.join(root, 'plainhand-setup.mjs');
    await copyFile(SETUP, copy);
    const run = spawnSync(process.execPath, [copy, '--check'], { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /✗ Dependencies missing\n {4}npm ci/);
    assert.match(run.stdout, /✗ Chromium not installed/);
    assert.match(run.stdout, /2 required items missing\. Run npm run setup to install them\./);
    assert.doesNotMatch(run.stdout, /→ Install|Ready\./);
  } finally { await rm(root, { recursive: true, force: true }); }
});
