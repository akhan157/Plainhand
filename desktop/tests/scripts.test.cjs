// The scripts that stage, stamp and sign a release, run for real against made-up folders.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const desktop = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'plainhand-scripts-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
let counter = 0;
const tempDir = name => fs.mkdtempSync(path.join(scratch, `${name}-${++counter}-`));

const runScript = (file, args = [], options = {}) => spawnSync(process.execPath, [path.join(desktop, 'scripts', file), ...args], { encoding: 'utf8', ...options, env: { ...process.env, ...options.env } });
const { version } = require('../package.json');

test('check-version requires a release tag that matches desktop/package.json exactly', () => {
  assert.equal(runScript('check-version.cjs', [], { env: { DESKTOP_RELEASE_TAG: `v${version}` } }).status, 0);
  for (const tag of ['', `${version}`, `v${version}-beta`, 'v0.0.1', `v${version} `, 'latest']) {
    const result = runScript('check-version.cjs', [], { env: { DESKTOP_RELEASE_TAG: tag } });
    assert.notEqual(result.status, 0, JSON.stringify(tag));
    assert.match(result.stderr, /Release tag must match desktop\/package\.json exactly/, JSON.stringify(tag));
  }
});

test('signed-metadata hashes the signed installer and writes latest.yml', () => {
  const folder = tempDir('signed');
  const installer = Buffer.from('MZ synthetic signed installer bytes');
  fs.writeFileSync(path.join(folder, `Plainhand-${version}-win-x64.exe`), installer);
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'ignored');
  const result = runScript('signed-metadata.cjs', [folder]);
  assert.equal(result.status, 0, result.stderr);
  const latest = JSON.parse(fs.readFileSync(path.join(folder, 'latest.yml'), 'utf8'));
  const sha512 = createHash('sha512').update(installer).digest('base64');
  assert.equal(latest.version, version);
  assert.deepEqual(latest.files, [{ url: `Plainhand-${version}-win-x64.exe`, sha512, size: installer.length }]);
  assert.equal(latest.path, `Plainhand-${version}-win-x64.exe`);
  assert.equal(latest.sha512, sha512);
  assert.ok(!Number.isNaN(Date.parse(latest.releaseDate)));

  fs.writeFileSync(path.join(folder, 'second.exe'), 'another');
  const two = runScript('signed-metadata.cjs', [folder]);
  assert.notEqual(two.status, 0);
  assert.match(two.stderr, /Expected exactly one signed Windows installer/);
  const none = runScript('signed-metadata.cjs', [tempDir('unsigned')]);
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /Expected exactly one signed Windows installer/);
});

function stagingSource() {
  const source = tempDir('stage-source');
  const files = {
    'core/app.mjs': 'export {};', 'core/tool.mjs': 'export {};', 'core/.env.local': 'SECRET=1', 'core/node_modules/vendored.js': 'tracked by mistake',
    'providers/p.mjs': 'export {};', 'app/index.html': '<html></html>', 'extension/manifest.json': '{}', 'tests/a.test.mjs': '',
    'LICENSE': 'MIT', 'VERSION': '2.0.0', 'README.md': 'docs',
    'cv.md': 'personal', 'data/applications.md': 'personal', 'config/profile.yml': 'personal', 'reports/1.md': 'personal',
  };
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(source, name)), { recursive: true });
    fs.writeFileSync(path.join(source, name), content);
  }
  const git = args => spawnSync('git', ['-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: source, encoding: 'utf8' });
  git(['init', '--quiet']);
  git(['add', '--force', ...Object.keys(files)]);
  git(['commit', '--quiet', '-m', 'synthetic']);
  fs.writeFileSync(path.join(source, 'core', 'untracked.mjs'), 'not tracked');
  return { source, git };
}

function fakeNpm(exitCode) {
  const bin = tempDir('npm-bin');
  const file = path.join(bin, process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const log = path.join(bin, 'args.txt');
  const script = process.platform === 'win32'
    ? `@echo off\r\n> "${log}" echo npm %*\r\n>> "${log}" cd\r\nexit /b ${exitCode}\r\n`
    : `#!/bin/sh\necho "npm $*" > "${path.join(bin, 'args.txt')}"\npwd >> "${path.join(bin, 'args.txt')}"\nexit ${exitCode}\n`;
  fs.writeFileSync(file, script);
  fs.chmodSync(file, 0o755);
  return { bin, PATH: `${bin}${path.delimiter}${process.env.PATH}`, args: () => fs.readFileSync(log, 'utf8').replaceAll('\r\n', '\n').replace(/ +\n/g, '\n') };
}

test('stage-runtime copies tracked system source only and installs production dependencies', () => {
  const { source } = stagingSource();
  const target = path.join(tempDir('stage-target'), 'runtime');
  fs.mkdirSync(target);
  const npm = fakeNpm(0);
  const stage = () => runScript('stage-runtime.mjs', ['--source', source, '--target', target], { env: { PATH: npm.PATH } });
  const first = stage();
  assert.equal(first.status, 0, first.stderr);
  fs.writeFileSync(path.join(target, 'stale.txt'), 'from an older stage');
  const result = stage();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Staged system runtime at /);
  for (const name of ['core/app.mjs', 'core/tool.mjs', 'providers/p.mjs', 'app/index.html', 'LICENSE', 'VERSION', 'package.json', 'package-lock.json', 'desktop/server-child.mjs']) assert.ok(fs.existsSync(path.join(target, name)), name);
  for (const name of ['stale.txt', 'core/.env.local', 'core/node_modules', 'core/untracked.mjs', 'extension', 'tests', 'cv.md', 'data', 'config', 'reports', 'README.md']) assert.ok(!fs.existsSync(path.join(target, name)), name);
  assert.equal(fs.readFileSync(path.join(target, 'package.json'), 'utf8'), fs.readFileSync(path.join(desktop, 'runtime', 'package.json'), 'utf8'));
  assert.match(npm.args(), /^npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund\n/);
  const staging = npm.args().split('\n')[1].trim();
  assert.equal(path.basename(staging), 'output');
  assert.equal(fs.realpathSync.native(path.dirname(path.dirname(staging))), fs.realpathSync.native(path.dirname(target)));
  assert.ok(!fs.existsSync(staging), 'the working directory was swapped into place');
});

test('stage-runtime refuses unsafe targets and preserves a previous runtime on input or install failure', t => {
  const { source, git } = stagingSource();
  const failingNpm = fakeNpm(1);
  const target = path.join(tempDir('stage-target'), 'runtime');
  const passingNpm = fakeNpm(0);
  const stage = (destination = target, npm = passingNpm) =>
    runScript('stage-runtime.mjs', ['--source', source, '--target', destination], { env: { PATH: npm.PATH } });
  const ready = stage();
  assert.equal(ready.status, 0, ready.stderr);
  const runtimeServer = path.join(target, 'core/app.mjs');
  fs.writeFileSync(runtimeServer, 'previous runtime');
  const failed = stage(target, failingNpm);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Runtime dependency installation failed/);
  assert.equal(fs.readFileSync(runtimeServer, 'utf8'), 'previous runtime');
  const userDir = tempDir('personal');
  fs.writeFileSync(path.join(userDir, 'server.mjs'), 'personal');
  const unrelated = stage(userDir);
  assert.notEqual(unrelated.status, 0);
  assert.match(unrelated.stderr, /Refusing to replace a directory without generated output/);
  assert.equal(fs.readFileSync(path.join(userDir, 'server.mjs'), 'utf8'), 'personal');

  for (const unsafe of [source, path.dirname(source), path.parse(source).root, path.join(source, 'data')]) {
    const refused = runScript('stage-runtime.mjs', ['--source', source, '--target', unsafe]);
    assert.notEqual(refused.status, 0, unsafe);
    assert.match(refused.stderr, /Refusing to stage into .*: it overlaps the source checkout/, unsafe);
  }
  assert.ok(fs.existsSync(path.join(source, 'core', 'app.mjs')), 'the checkout survives a refused target');

  const link = (source, destination, type) => {
    try {
      fs.symlinkSync(source, destination, type);
      return true;
    } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) throw error;
      t.diagnostic(`Could not create symlink ${path.basename(destination)} on Windows`);
      return false;
    }
  };
  const alias = path.join(tempDir('alias'), 'checkout');
  if (link(source, alias, 'junction')) {
    const refused = stage(path.join(alias, 'core', 'new-target'));
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /it overlaps the source checkout/);
    assert.ok(!fs.existsSync(path.join(source, 'core', 'new-target')));
  }
  const tool = path.join(source, 'core', 'tool.mjs');
  if (link(tool, path.join(source, 'core', 'link.mjs'), 'file')) {
    assert.equal(git(['add', 'core/link.mjs']).status, 0);
    const symlinked = stage();
    assert.notEqual(symlinked.status, 0);
    assert.match(symlinked.stderr, /Refusing non-file runtime source: core\/link\.mjs/);
    fs.unlinkSync(path.join(source, 'core', 'link.mjs'));
    assert.equal(git(['reset', '--quiet', 'HEAD', '--', 'core/link.mjs']).status, 0);
  }
  fs.unlinkSync(tool);
  const missing = stage();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /ENOENT/);
  assert.equal(fs.readFileSync(runtimeServer, 'utf8'), 'previous runtime');
});
