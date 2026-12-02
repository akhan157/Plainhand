const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('../src/lifecycle.cjs');
const { exportFile, importFile, request } = require('../src/transfer.cjs');
const runtime = path.resolve(__dirname, '../build/runtime');
test('real desktop subprocess export/import backs up data, resets approvals and keeps credentials local', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ph-desktop-transfer-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const credentials = path.join(root, 'data/plainhand/secret.key'); await fs.mkdir(path.dirname(credentials), { recursive: true });
  await fs.writeFile(credentials, 'test-only-existing-machine-secret');
  const service = startServer({ executable: process.execPath, entry: path.resolve(__dirname, '../src/server-child.mjs'), cwd: runtime, env: { ...process.env, PLAINHAND_RUNTIME: runtime, PLAINHAND_WORKSPACE: root } });
  t.after(() => service.stop());
  const connection = await service.ready;
  await request(connection, 'state');
  const filename = path.join(root, 'transfer.json'); await exportFile(connection, filename);
  const data = JSON.parse(await fs.readFile(filename, 'utf8'));
  assert.equal(data.secret, undefined); assert.equal(JSON.stringify(data).includes('test-only-existing-machine-secret'), false);
  // An import needs a candidate (workspace-import.mjs refuses an export with no name or resume).
  data.profile = { ...data.profile, name: 'Test Candidate', resume: 'Fictional resume: Engineer at Example, 2020 to 2024.' };
  data.jobs = [{ id: 'test-job', company: 'Example', title: 'Engineer', approvedHash: 'old-hash', browserCheckpoint: { secret: true }, packet: { resume: [] }, stage: 'approved' }];
  data.secret = 'must-not-import'; data.tasks = [{ id: 'old-task', status: 'running' }];
  await fs.writeFile(filename, JSON.stringify(data));
  const result = await importFile(connection, filename, async summary => { assert.equal(summary.approvalsReset, 1); return true; });
  assert.equal(result.approvalsReset, 1);
  const state = await request(connection, 'state');
  assert.equal(state.jobs[0].approvedHash, null); assert.equal(state.jobs[0].browserCheckpoint, undefined); assert.equal(state.jobs[0].stage, 'needs-refresh');
  assert.equal(state.tasks[0].status, 'interrupted'); assert.equal(state.secret, undefined);
  assert.ok((await fs.readdir(path.join(root, 'data/plainhand/backups'))).some(name => name.endsWith('import-workspace.json')));
  assert.equal(await fs.readFile(credentials, 'utf8'), 'test-only-existing-machine-secret');
  await service.stop(); await assert.rejects(fs.access(path.join(root, 'data/plainhand/local-api.json')));
});

// The Electron main process runs these two subcommands before starting the server:
// `chromium-check` (is the full browser installed? 0, else 2) and `chromium-verify` (can
// it launch and print a PDF? 0, else 3). Each expectation runs against a cache the test
// builds itself, never whatever the machine happens to have: an empty cache is a machine
// with no browser, a headless-shell-only cache is not an installed Chromium, and a
// provisioned cache links the exact Chromium and headless-shell revisions the runtime pins.
test('server-child chromium-check and chromium-verify report the browser exit codes', async t => {
  const { spawnSync } = require('node:child_process');
  const { createRequire } = require('node:module');
  const { existsSync } = require('node:fs');
  const entry = path.resolve(__dirname, '../src/server-child.mjs');
  const run = (command, cache) => {
    const env = { ...process.env, PLAINHAND_RUNTIME: runtime, PLAYWRIGHT_BROWSERS_PATH: cache };
    return spawnSync(process.execPath, [entry, command], { cwd: runtime, encoding: 'utf8', timeout: 120_000, env }).status;
  };
  const cacheDir = async name => { const dir = await fs.mkdtemp(path.join(os.tmpdir(), `ph-desktop-${name}-`)); t.after(() => fs.rm(dir, { recursive: true, force: true })); return dir; };

  const empty = await cacheDir('no-browser');
  assert.equal(run('chromium-check', empty), 2, 'an empty cache has no Chromium');
  assert.equal(run('chromium-verify', empty), 3, 'an empty cache cannot launch or print');

  // Where the runtime's Playwright keeps its browsers, and which revisions it pins.
  const fullPath = createRequire(path.join(runtime, 'package.json'))('playwright').chromium.executablePath();
  const revision = fullPath.match(/[\\/](chromium-(\d+))[\\/]/);
  assert.ok(revision, `the pinned Chromium path names its revision: ${fullPath}`);
  const cacheRoot = fullPath.slice(0, fullPath.indexOf(revision[0]));
  const full = path.join(cacheRoot, revision[1]);
  const shell = path.join(cacheRoot, `chromium_headless_shell-${revision[2]}`);
  const link = (target, into) => fs.symlink(target, path.join(into, path.basename(target)), process.platform === 'win32' ? 'junction' : 'dir');

  if (existsSync(shell)) {
    const shellOnly = await cacheDir('shell-only');
    await link(shell, shellOnly);
    assert.equal(run('chromium-check', shellOnly), 2, 'a headless-shell-only cache is not an installed Chromium');
  }

  const provisioned = existsSync(full) && existsSync(shell);
  await t.test('a cache provisioned with the pinned Chromium and headless shell passes both checks', { skip: provisioned ? false : `run \`npx playwright install chromium\` (needs ${full} and ${shell})` }, async () => {
    const cache = await cacheDir('provisioned');
    await link(full, cache);
    await link(shell, cache);
    assert.equal(run('chromium-check', cache), 0);
    assert.equal(run('chromium-verify', cache), 0);
  });
});
