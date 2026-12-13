import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../scripts/prepare-release.mjs', import.meta.url));
const read = file => readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));

function fixture(t) {
  const folder = mkdtempSync(path.join(tmpdir(), 'release-plan-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const cwd = path.join(folder, 'repo');
  const out = path.join(folder, 'artifact');
  const options = { cwd, encoding: 'utf8', stdio: 'pipe' };
  const git = (...args) => execFileSync('git', args, options).trim();
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], options);
  const write = (name, body) => {
    const file = path.join(cwd, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
  };
  const commit = message => {
    git('add', '.');
    git('-c', 'user.email=qa@example.invalid', '-c', 'user.name=Tester', 'commit', '--no-gpg-sign', '-m', message);
  };
  mkdirSync(cwd);
  git('init', '-q');
  const version = '1.2.3';
  write('VERSION', version + ' # keep this\n');
  for (const prefix of ['', 'desktop/']) {
    write(prefix + 'package.json', JSON.stringify({ version }));
    write(prefix + 'package-lock.json', JSON.stringify({ version, packages: { '': { version }, dep: { version: '0.8.0' } } }));
  }
  write('extension/manifest.json', '{"version":"1.0.0"}');
  write('CHANGELOG.md', '# Changelog\n\n## 1.2.3\n\nOld release\n');
  commit('Initial');
  git('tag', 'v1.2.3');
  return { cwd, out, run, git, write, commit };
}

test('offline plan skips beta tags and produces review files without modifying the checkout', t => {
  const { run, git, out, write, commit } = fixture(t);
  write('extension/popup.js', '/* feature */');
  commit('feat(extension): Add plain language');
  git('tag', 'v2.0.0-beta.1');
  assert.match(run(), /Proposed v1\.3\.0/);
  run('--baseline', 'v1.2.3', '--out', out);
  const plan = json(path.join(out, 'plan.json'));
  assert.equal(plan.head, git('rev-parse', 'HEAD'));
  assert.equal(plan.tag, 'v1.3.0');
  assert.equal(plan.prepared, false);
  assert.equal(plan.extensionChanged, true);
  assert.deepEqual(plan.files, ['extension/popup.js']);
  assert.match(read(path.join(out, 'RELEASE-PLAN.md')), /Extension files changed/);
  assert.match(read(path.join(out, 'docs/releases/v1.3.0.md')), /Add plain language[\s\S]*## Upgrading[\s\S]*rollback --version v1.2.3/);
  assert.equal(git('status', '--porcelain'), '');
  assert.throws(() => run('--out', out), /empty output directory/);
});

test('explicit write updates both package trees, preserves curated notes and leaves browser version alone', t => {
  const { cwd, run, write, commit, git } = fixture(t);
  write('CHANGELOG.md', '# Changelog\n\n## Unreleased\n\n- Better recovery.\n\n## 1.2.3\n\nOld release\n');
  commit('fix: Handle interrupted writes');
  run('--write');
  assert.equal(read(path.join(cwd, 'VERSION')), '1.2.4 # keep this\n');
  for (const prefix of ['', 'desktop']) {
    const lock = json(path.join(cwd, prefix, 'package-lock.json'));
    assert.equal(lock.version, '1.2.4');
    assert.equal(lock.packages[''].version, '1.2.4');
    assert.equal(lock.packages.dep.version, '0.8.0');
    assert.equal(json(path.join(cwd, prefix, 'package.json')).version, '1.2.4');
  }
  assert.equal(json(path.join(cwd, 'extension/manifest.json')).version, '1.0.0');
  assert.match(read(path.join(cwd, 'docs/releases/v1.2.4.md')), /Better recovery/);
  const changelog = read(path.join(cwd, 'CHANGELOG.md'));
  assert.match(changelog, /## 1\.2\.4[\s\S]*Better recovery[\s\S]*Old release/);
  assert.doesNotMatch(changelog, /Unreleased/);
  commit('Prepare 1.2.4');
  const plan = JSON.parse(run('--write', '--json'));
  assert.equal(plan.prepared, true);
  assert.equal(plan.tag, 'v1.2.4');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('tag'), 'v1.2.3');
});

test('handles no changes, breaking changes and manual bump decisions', t => {
  const { run, git, write, commit } = fixture(t);
  assert.equal(JSON.parse(run('--write', '--json')).changed, false);
  assert.equal(git('status', '--porcelain'), '');
  write('api.js', '/* change */');
  commit('feat!: Remove old API');
  assert.equal(JSON.parse(run('--json')).tag, 'v2.0.0');
  assert.equal(JSON.parse(run('--bump', 'minor', '--json')).tag, 'v1.3.0');
});

test('refuses unsafe inputs, dirty writes, existing notes and incompatible desktop versions', t => {
  const { run, write, commit, out } = fixture(t);
  assert.throws(() => run('--baseline', '../main'), /stable --baseline/);
  assert.throws(() => run('--bump', 'beta'), /Use --bump/);
  assert.throws(() => run('--write', '--out', out), /either/);
  write('docs/releases/v1.2.4.md', 'hand-written');
  assert.throws(() => run('--write'), /Commit or stash/);
  commit('Update notes');
  assert.throws(() => run('--write'), /already exist/);
  write('desktop/package.json', '{"version":"0.0.1"}');
  commit('Drift');
  assert.throws(() => run(), /must agree/);
});
