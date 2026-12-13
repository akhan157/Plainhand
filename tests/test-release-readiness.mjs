// The release-readiness benchmark (benchmarks/release-readiness.mjs) must never report a
// journey green that it did not check, and its fake users must never reach the developer's
// own Plainhand, accounts or shell files. Fast, offline checks of that machinery, plus the
// product messages the benchmark's installed scenarios found wrong.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CI_CHECKS, INSTALLED, JOURNEYS, LIVE_CHECKS, BENCHMARKS } from '../benchmarks/lib/release-journeys.mjs';
import { SCENARIOS } from '../benchmarks/lib/installed-scenarios.mjs';
import { createFakeUser, installWithReadmeLine, runAs, tarballName } from '../benchmarks/lib/fake-user.mjs';
import { assertPacketFresh } from '../plainhand/workflow.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('a release gate cannot succeed with only a selected subset or no update baseline', () => {
  for (const args of [[], ['--baseline', 'latest', '--only', 'installed'], ['--baseline', 'latest', '--journeys', 'J02']]) {
    const run = spawnSync(process.execPath, ['benchmarks/release-readiness.mjs', '--require-automated', ...args], { cwd: ROOT, encoding: 'utf8', timeout: 10000 });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /needs a full run with --baseline/);
  }
});

test('every journey requirement names checks that exist', () => {
  const ids = new Set();
  for (const journey of JOURNEYS) {
    assert.match(journey.id, /^J\d{2}$/);
    assert.ok(!ids.has(journey.id), `duplicate ${journey.id}`);
    ids.add(journey.id);
    assert.ok(['backend', 'web'].includes(journey.owner), journey.id);
    assert.ok(journey.requirements.length, `${journey.id} has no requirements`);
    for (const requirement of journey.requirements) {
      assert.ok(requirement.checks.length, `${journey.id}: "${requirement.text}" has no check`);
      for (const id of requirement.checks) {
        const [kind, name] = id.split(':');
        if (kind === 'node') assert.ok(existsSync(path.join(ROOT, 'tests', `${name}.mjs`)), `${id}: missing test file`);
        else if (kind === 'bench') assert.ok(BENCHMARKS[name] && existsSync(path.join(ROOT, 'benchmarks', BENCHMARKS[name].script)), `${id}: missing benchmark`);
        else if (kind === 'installed') assert.ok(INSTALLED[name] && (SCENARIOS[name] || ['install', 'journey', 'firstVisit', 'reinstall', 'update'].includes(name)), `${id}: nothing runs it`);
        else if (kind === 'ci') assert.ok(CI_CHECKS[id] && existsSync(path.join(ROOT, CI_CHECKS[id].workflow)), `${id}: missing workflow`);
        else if (kind === 'live') assert.ok(LIVE_CHECKS[id], `${id}: undocumented live check`);
        else assert.fail(`${id}: unknown kind`);
      }
    }
  }
});

test('a journey whose checks did not run is reported unverified, never pass', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'plainhand-rr-'));
  try {
    // J18 has only in-process suites; --only installed runs none of them.
    const run = spawnSync(process.execPath, ['benchmarks/release-readiness.mjs', '--journeys', 'J18', '--only', 'installed', '--out', out, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(await readFile(path.join(out, 'results.json'), 'utf8'));
    assert.match(await readFile(path.join(out, 'REVIEW.md'), 'utf8'), /Release blocker.*J18.*node:test-workspace-import/);
    assert.equal(report.journeys.length, 1);
    assert.equal(report.journeys[0].status, 'unverified');
    assert.equal(report.status, 'unverified');
    for (const requirement of report.journeys[0].requirements) for (const check of requirement.checks) assert.equal(check.status, 'unverified', check.id);
    assert.match(await readFile(path.join(out, 'README.md'), 'utf8'), /Status: \*\*UNVERIFIED\*\*/);
  } finally { await rm(out, { recursive: true, force: true }); }
});

test('CI-only and live requirements keep a journey unverified', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'plainhand-rr-'));
  try {
    const run = spawnSync(process.execPath, ['benchmarks/release-readiness.mjs', '--journeys', 'J14,J23,J28', '--only', 'installed', '--out', out, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(await readFile(path.join(out, 'results.json'), 'utf8'));
    const review = await readFile(path.join(out, 'REVIEW.md'), 'utf8');
    assert.match(review, /Live verification.*J14.*live:chrome-web-store/);
    assert.match(review, /Separate CI evidence.*J23.*ci:test:cloud/);
    assert.match(review, /Live verification.*J28.*live:mobile-return/);
    assert.doesNotMatch(review, /Release blocker.*live:/);
    const live = report.journeys[0].requirements.flatMap(r => r.checks).find(c => c.id.startsWith('live:'));
    assert.equal(live.status, 'unverified');
    assert.match(live.reproduce, /not automated/);
  } finally { await rm(out, { recursive: true, force: true }); }
});

test('the registry refuses a journey list that names an unknown journey', () => {
  const run = spawnSync(process.execPath, ['benchmarks/release-readiness.mjs', '--journeys', 'J99', '--list'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /Unknown journey J99/);
});

test('a fake user is isolated: its own HOME, no developer Plainhand settings, GitHub served from local tarballs', { skip: process.platform === 'win32' && 'the curl stand-in is a POSIX shell script' }, async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'plainhand-rr-user-'));
  const tarballs = path.join(base, 'tarballs');
  execFileSync('mkdir', ['-p', tarballs]);
  await writeFile(path.join(tarballs, tarballName('refs/heads/main')), 'candidate-bytes');
  const saved = { PLAINHAND_HOME: process.env.PLAINHAND_HOME, PLAINHAND_PORT: process.env.PLAINHAND_PORT, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
  process.env.PLAINHAND_HOME = '/should/not/leak';
  process.env.PLAINHAND_PORT = '9999';
  process.env.ANTHROPIC_API_KEY = 'sk-should-not-leak';
  process.env.CLAUDE_CONFIG_DIR = '/should/not/leak';
  process.env.OPENAI_API_KEY = 'sk-should-not-leak';
  const user = await createFakeUser({ name: 't', tarballs, latest: 'v9.9.9', base });
  try {
    const env = user.env();
    assert.equal(env.HOME, user.home);
    assert.equal(env.PLAINHAND_HOME, undefined);
    assert.equal(env.PLAINHAND_PORT, undefined);
    for (const key of ['ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'OPENAI_API_KEY']) assert.equal(env[key], undefined, `${key} reached the fake user`);
    assert.ok(!env.PATH.split(path.delimiter).some(dir => dir.startsWith(path.join(os.homedir(), '.local', 'bin'))), 'the developer launcher folder is on the fake PATH');
    const install = await installWithReadmeLine(user, {
      version: 'main',
      installer: 'echo "$PLAINHAND_VERSION:$1:$2"\n',
      args: ['--no-start', '$HOME with spaces'],
    });
    assert.equal(install.code, 0, install.output);
    assert.equal(install.output.trim(), 'main:--no-start:$HOME with spaces');
    const target = path.join(user.home, 'got $HOME "archive".tgz');
    const got = await runAs(user, 'curl', ['-fsSL', 'https://codeload.github.com/akhan157/Plainhand/tar.gz/refs/heads/main', '-o', target]);
    assert.equal(got.code, 0, got.output);
    assert.equal(await readFile(target, 'utf8'), 'candidate-bytes');
    const missing = await runAs(user, 'curl', ['-fsSL', 'https://codeload.github.com/akhan157/Plainhand/tar.gz/refs/tags/v0.0.1', '-o', '/dev/null']);
    assert.equal(missing.code, 22, 'an unknown ref is a 404, never a real download');
    const latest = await runAs(user, 'curl', ['-fsSLI', '-o', '/dev/null', '-w', '%{url_effective}', 'https://github.com/akhan157/Plainhand/releases/latest']);
    const passthrough = await runAs(user, 'curl', ['--version']);
    assert.equal(passthrough.code, 0, passthrough.output);
    assert.match(passthrough.output, /^curl /);
    assert.equal(latest.output, 'https://github.com/akhan157/Plainhand/releases/tag/v9.9.9');
    const offline = await runAs(user, 'curl', ['https://github.com/akhan157/Plainhand/releases/latest'], { env: { PLAINHAND_FAKE_OFFLINE: '1' } });
    assert.equal(offline.code, 6);
    assert.match(await readFile(user.curlLog, 'utf8'), /codeload refs\/heads\/main/);
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(base, { recursive: true, force: true });
  }
});

test('approving or opening a role that never had a packet says to prepare one, not to "regenerate" it', () => {
  const context = { hash: 'h' };
  assert.throws(() => assertPacketFresh({ id: 'j' }, context), /no application packet yet\. Choose the role, then press Prepare application\./);
  const stale = { packet: { answers: [] }, contextHash: 'old', url: 'https://example.com/j', company: 'A', title: 'B', description: '' };
  assert.throws(() => assertPacketFresh(stale, context), /needs to be regenerated/);
});

test('a damaged workspace file: Plainhand changes nothing and points to the copy from its last clean start', async () => {
  const { createPlainhand } = await import('../plainhand-server.mjs');
  const { fixtureProviders } = await import('../plainhand/test-fixtures.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-damaged-'));
  try {
    const start = () => createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
    let app = await start();
    await app.workspace.mutate(state => { state.profile.name = 'Riley Example'; });
    await app.close();
    app = await start(); // a clean start with a state file keeps a copy of it
    await app.close();
    const copy = path.join(root, 'data', 'plainhand', 'backups', 'workspace-last-start.json');
    assert.equal(JSON.parse(await readFile(copy, 'utf8')).profile.name, 'Riley Example');
    const damaged = '{"version":2,"jobs":[';
    await writeFile(path.join(root, 'data', 'plainhand', 'workspace.json'), damaged);
    await assert.rejects(start(), error => {
      assert.equal(error.name, 'MigrationError');
      assert.match(error.message, /workspace file could not be read, so nothing was changed/);
      assert.ok(error.message.includes(copy), error.message);
      assert.match(error.message, /Replace the damaged file with that copy, then start Plainhand again/);
      return true;
    });
    assert.equal(await readFile(path.join(root, 'data', 'plainhand', 'workspace.json'), 'utf8'), damaged, 'the damaged file was left as it was');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the installed launcher says why Plainhand did not start in the background, not only where the log is', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plainhand-nostart-'));
  try {
    await mkdir(path.join(root, 'data', 'plainhand'), { recursive: true });
    await writeFile(path.join(root, 'data', 'plainhand', 'workspace.json'), '');
    const probe = net.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = String(probe.address().port);
    await new Promise(resolve => probe.close(resolve));
    const run = spawnSync(process.execPath, ['bin/plainhand.mjs', '--data-root', root, '--no-open', '--port', port], {
      cwd: ROOT, encoding: 'utf8', timeout: 60000, env: { ...process.env, PLAINHAND_DEFAULT_BACKGROUND: '1' },
    });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /^Plainhand could not start: your workspace file could not be read, so nothing was changed/m);
    assert.match(run.stderr, /Plainhand did not start\. Its notes are in this file/);
    assert.doesNotMatch(run.stderr, /\bat migrateWorkspace\b|MigrationError:/, 'no stack trace on the screen');
  } finally { await rm(root, { recursive: true, force: true }); }
});
