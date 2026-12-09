// Entry points: the hosted Vercel handler (api/index.mjs), the launcher
// (bin/plainhand.mjs), the scaffolder (scaffolder/bin/cli.mjs) and the demo scripts.
//
// Everything is synthetic and local. CLIs run as child processes that inherit this
// process's environment (so coverage follows them); outbound fetch in a child is
// replaced through a --import preload that refuses any URL it does not expect; git,
// npm, xdg-open and the AI CLIs are stub programs on a temporary PATH. The database
// URL points at a closed loopback port and only routes that never query it are used.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(path.join(tmpdir(), 'plainhand-entrypoints-'));
after(() => rmSync(temp, { recursive: true, force: true }));

const BIN = path.join(ROOT, 'bin/plainhand.mjs');
const SCAFFOLDER = path.join(ROOT, 'scaffolder/bin/cli.mjs');
const SEED = path.join(ROOT, 'demo/seed-sample.mjs');
const RUN_SAMPLE = path.join(ROOT, 'demo/run-sample.mjs');

function run(script, args = [], { env = {}, cwd = temp, preload = null, timeout = 60_000 } = {}) {
  const result = spawnSync(process.execPath, [...(preload ? ['--import', pathToFileURL(preload).href] : []), script, ...args], {
    cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout,
  });
  return { code: result.status, signal: result.signal, stdout: result.stdout, stderr: result.stderr, output: result.stdout + result.stderr };
}

// A stub program: a Node script that records its argv and cwd, then acts by name.
function stubBin(dir, name, body = '') {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ name: ${JSON.stringify(name)}, args, cwd: process.cwd() }) + '\\n');
${body}
`);
  chmodSync(file, 0o755);
  return file;
}
const lines = (output) => output.trim().split(/\r?\n/);
const readLog = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);

async function listenOnLoopback(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  return server.address().port;
}

function closeListener(server) {
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

function startLauncher(args, overrides = {}) {
  const env = { ...process.env, ...overrides };
  for (const key of Object.keys(env)) {
    if (/^(?:(?:npm_config_|npm_package_config_)?playwright_(?:chromium_)?download_host|(?:http|https|all|no)_proxy)$/i.test(key)) {
      delete env[key];
    }
  }
  // Playwright installs in a subprocess, so stubbing global fetch is insufficient.
  env.PLAYWRIGHT_DOWNLOAD_HOST = 'http://127.0.0.1:9';
  env.PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT = '1000';
  env.NO_PROXY = '*';

  const child = spawn(process.execPath, [BIN, ...args], {
    cwd: temp, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const state = { stdout: '', stderr: '', result: null };
  child.stdout.on('data', (chunk) => { state.stdout += chunk; });
  child.stderr.on('data', (chunk) => { state.stderr += chunk; });
  child.on('error', (error) => { state.stderr += error.message; });
  const exited = new Promise((resolve) => child.once('close', (code, signal) => {
    state.result = { code, signal };
    resolve(state.result);
  }));
  const exitWithin = async (ms) => {
    const timer = new AbortController();
    try {
      return await Promise.race([exited, delay(ms, null, { signal: timer.signal })]);
    } finally {
      timer.abort();
    }
  };

  return {
    state,
    exitWithin,
    async stop() {
      if (state.result) return state.result;
      if (process.platform === 'win32') {
        // Windows terminates the launcher on SIGTERM without invoking its signal handler.
        spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { timeout: 5000, windowsHide: true });
      } else {
        child.kill('SIGTERM');
        const stopped = await exitWithin(5000);
        if (stopped) return stopped;
        try { process.kill(-child.pid, 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
      const stopped = await exitWithin(5000);
      assert.ok(stopped, 'the launcher process must exit during cleanup');
      return stopped;
    },
  };
}

// ── api/index.mjs ────────────────────────────────────────────────────────────
const CLOUD_ENV = Object.freeze({
  SITE_URL: 'https://plainhand.example.test',
  DATABASE_URL: 'postgres://synthetic:synthetic@127.0.0.1:9/synthetic',
  SUPABASE_URL: 'https://synthetic.supabase.example.test',
  SUPABASE_PUBLISHABLE_KEY: 'synthetic-publishable',
  SUPABASE_SECRET_KEY: 'synthetic-secret',
  SESSION_SECRET: 's'.repeat(32),
  CRON_SECRET: 'c'.repeat(32),
});

async function serve(handler) {
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

test('api: buildHandler validates the environment before connecting anything', async () => {
  const { buildHandler } = await import('../api/index.mjs');
  const invalid = [
    [{ SITE_URL: 'http://plainhand.example.test' }, /canonical HTTPS origin/],
    [{ SITE_URL: 'https://plainhand.example.test/' }, /without a trailing slash/],
    [{ SITE_URL: 'not a url' }, /canonical HTTPS origin/],
    [{ DATABASE_URL: '' }, /DATABASE_URL is required/],
    [{ SESSION_SECRET: 'short' }, /at least 32 characters/],
    [{ PLAINHAND_EXTENSION_IDS: 'good-id, BAD ID' }, /invalid ID/],
    [{ SUPPORT_URL: 'http://support.example.test' }, /SUPPORT_URL must use HTTPS/],
  ];
  for (const [override, message] of invalid) {
    await assert.rejects(buildHandler({ ...CLOUD_ENV, ...override }), message, JSON.stringify(override));
  }
});

test('api: a built handler serves public routes and guards cron without touching the database', async () => {
  const { buildHandler } = await import('../api/index.mjs');
  const app = await buildHandler({ ...CLOUD_ENV, PLAINHAND_EXTENSION_IDS: ' abcdefghijklmnop , ', PLAINHAND_CIMD_HOSTS: 'chatgpt.com, ,claude.ai', SUPPORT_URL: 'https://support.example.test/help' });
  assert.equal(typeof app, 'function');
  const server = await serve(app);
  try {
    const css = await fetch(`${server.base}/auth.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /^text\/css/);
    const privacy = await fetch(`${server.base}/privacy`);
    assert.equal(privacy.status, 200);
    assert.match(privacy.headers.get('content-type'), /^text\/html/);
    const support = await (await fetch(`${server.base}/support`)).text();
    assert.match(support, /https:\/\/support\.example\.test\/help/);
    assert.equal((await fetch(`${server.base}/api/cron/daily`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${server.base}/api/cron/daily`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
    assert.equal((await fetch(`${server.base}/api/cron/daily`)).status, 401);
  } finally { await server.close(); }
});

test('api: the default export answers 503 with an error id until the environment is valid, then recovers', async () => {
  const saved = {};
  for (const key of Object.keys(CLOUD_ENV)) { saved[key] = process.env[key]; delete process.env[key]; }
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args);
  const { default: plainhand } = await import('../api/index.mjs');
  const server = await serve(plainhand);
  try {
    const failed = await fetch(`${server.base}/auth.css`, { method: 'POST' });
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get('cache-control'), 'no-store');
    const body = await failed.json();
    assert.equal(body.error, 'Plainhand is starting up. Try again in a minute.');
    assert.match(body.errorId, /^[0-9a-f-]{36}$/);
    assert.equal(failed.headers.get('x-request-id'), body.errorId);
    // Diagnostics are scrubbed to the allowlisted fields.
    assert.deepEqual(logged.at(-1), ['plainhand-cloud', { errorId: body.errorId, status: 503, method: 'POST' }]);
    // A second failure retries the build (the failed promise is not cached).
    assert.equal((await fetch(`${server.base}/auth.css`)).status, 503);
    assert.equal(logged.length, 2);

    Object.assign(process.env, CLOUD_ENV);
    const recovered = await fetch(`${server.base}/auth.css`);
    assert.equal(recovered.status, 200);
    // The built app is cached: a broken environment now does not matter.
    delete process.env.SITE_URL;
    assert.equal((await fetch(`${server.base}/privacy`)).status, 200);
  } finally {
    console.error = originalError;
    await server.close();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

// ── bin/plainhand.mjs ────────────────────────────────────────────────────────
test('launcher: help, port validation and exit codes', () => {
  for (const flag of ['--help', '-h']) {
    const help = run(BIN, [flag]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /^Plainhand — your job applications/);
    assert.match(help.stdout, /--data-root <dir>/);
  }
  for (const args of [['--port', '0'], ['--port', '70000'], ['--port', 'abc'], ['--port', '3.5'], ['--port'], ['--port', '--check']]) {
    const bad = run(BIN, [...args, '--data-root', temp]);
    assert.equal(bad.code, 1, args.join(' '));
    assert.equal(bad.stderr.trim(), 'Choose a port between 1 and 65535.', args.join(' '));
  }
  assert.equal(run(BIN, ['--check', '--data-root', temp], { env: { PLAINHAND_PORT: '99999' } }).code, 1);
  for (const args of [['--data-root'], ['--data-root', '--no-open']]) {
    // Prevent a parsing regression from starting the launcher in the default workspace.
    const bad = run(BIN, args, { env: { PLAINHAND_PORT: '0' } });
    assert.equal(bad.code, 1);
    assert.equal(bad.stderr.trim(), 'Pass a folder after --data-root.');
  }
});

test('launcher: --check reports Node, the workspace state version and Chromium', async () => {
  const { STATE_VERSION } = await import('../plainhand/migrations.mjs');
  const workspace = path.join(temp, 'check-workspace');
  const fresh = run(BIN, ['--check', '--data-root', workspace]);
  assert.equal(fresh.code, 0, fresh.output);
  const output = lines(fresh.stdout);
  assert.equal(output[0], `Node.js ${process.versions.node}`);
  assert.equal(output[1], `Workspace ${workspace} (new workspace)`);
  assert.ok(output[2].startsWith('Chromium ') && path.isAbsolute(output[2].slice('Chromium '.length)));
  assert.equal(output[3], `Plainhand ${path.join(ROOT, 'plainhand-server.mjs')}`);
  assert.ok(existsSync(workspace), 'the workspace folder is created');

  const stateFile = path.join(workspace, 'data/plainhand/workspace.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  const cases = [
    [JSON.stringify({ version: 1 }), `state version 1 (migrates to ${STATE_VERSION} on the next start)`],
    [JSON.stringify({ version: STATE_VERSION }), `state version ${STATE_VERSION}`],
    [JSON.stringify({ version: 'two' }), `state version 1 (migrates to ${STATE_VERSION} on the next start)`],
    ['{not json', 'state version unreadable'],
  ];
  for (const [content, expected] of cases) {
    writeFileSync(stateFile, content);
    const result = run(BIN, ['--check', '--data-root', workspace]);
    assert.ok(result.stdout.includes(`(${expected})`), `${content}: ${result.stdout}`);
  }

  const browsers = path.join(temp, 'no-browsers');
  mkdirSync(browsers, { recursive: true });
  const missing = run(BIN, ['--check', '--data-root', workspace], { env: { PLAYWRIGHT_BROWSERS_PATH: browsers } });
  assert.match(missing.stdout, /^Chromium not installed$/m);
});

test('launcher: update commands go to the updater; option values are never commands', () => {
  // Bug fixed: the command was any argument equal to a command name, so a workspace
  // folder named "status" (or "update") ran the updater instead of the app.
  const workspace = path.join(temp, 'status');
  const asFolder = run(BIN, ['--data-root', 'status', '--check'], { cwd: temp });
  assert.equal(asFolder.code, 0, asFolder.output);
  assert.ok(lines(asFolder.stdout).includes(`Workspace ${workspace} (new workspace)`));

  const status = run(BIN, ['--data-root', 'status', 'status'], { cwd: temp });
  assert.equal(status.code, 0, status.output);
  assert.match(status.stdout, /^Plainhand \S+ \((checkout|installer)\) at /m);
  assert.ok(lines(status.stdout).includes(`Workspace ${workspace}`));
  const json = run(BIN, ['--data-root=status', 'status', '--json'], { cwd: temp });
  assert.equal(json.code, 0, json.output);
  assert.equal(JSON.parse(json.stdout.trim()).workspace, workspace);
});

test('launcher: starts the server, opens the browser once on Linux and shuts down', async () => {
  const canStubOpener = process.platform === 'linux';
  const fakeBin = path.join(temp, 'open-bin');
  const opened = path.join(temp, 'opened.log');
  if (canStubOpener) stubBin(fakeBin, 'xdg-open');
  const workspace = path.join(temp, 'served-workspace');
  const openerArgs = canStubOpener ? [] : ['--no-open'];
  const env = canStubOpener ? { PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, STUB_LOG: opened } : {};

  for (let attempt = 0; attempt < 3; attempt++) {
    const reservation = net.createServer();
    const port = await listenOnLoopback(reservation);
    await closeListener(reservation);
    const launcher = startLauncher([...openerArgs, '--port', String(port), '--data-root', workspace], env);
    const { state } = launcher;
    const url = `http://127.0.0.1:${port}`;
    let stopped;
    try {
      const ready = () => state.stdout.includes(`Plainhand is ready → ${url}`);
      const deadline = Date.now() + 30_000;
      while (!state.result && Date.now() < deadline && (!ready() || (canStubOpener && !existsSync(opened)))) {
        await delay(50);
      }
      if (state.result && state.stderr.includes('EADDRINUSE') && attempt < 2) continue;

      assert.ok(ready(), state.stdout + state.stderr);
      assert.equal((await fetch(url, { signal: AbortSignal.timeout(5000) })).ok, true, 'the local app answers');
    } finally {
      stopped = await launcher.stop();
    }
    if (process.platform !== 'win32') assert.deepEqual(stopped, { code: 0, signal: null });
    if (canStubOpener) assert.deepEqual(readLog(opened).map((entry) => entry.args), [[url]]);
    return;
  }
});

test('launcher: a busy port moves to a free one, and a failed Chromium setup is explained', async () => {
  // The launcher now asks whatever holds the port whether it is Plainhand; close those
  // probe connections at once so the blocker can shut down afterwards.
  const blocker = net.createServer(socket => socket.destroy());
  const port = await listenOnLoopback(blocker);
  try {
    const browsers = path.join(temp, 'empty-browsers');
    mkdirSync(browsers, { recursive: true });
    const launcher = startLauncher(['--no-open', '--port', String(port), '--data-root', path.join(temp, 'busy-workspace')], {
      PLAYWRIGHT_BROWSERS_PATH: browsers,
    });
    try {
      // Another program holds the port: the launcher explains it and moves to a free one
      // instead of stopping (a novice cannot be expected to pick a port).
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && !/Plainhand will use \d+ instead/.test(launcher.state.stdout) && launcher.state.result === null) await delay(100);
      const { stdout, stderr } = launcher.state;
      assert.equal(launcher.state.result, null, stdout + stderr);
      assert.match(stdout, /Setting up Chromium once for PDFs and form assistance/);
      assert.match(stderr, /Chromium did not install\. Plainhand can still run/);
      assert.match(stderr, /npx playwright install chromium/);
      const moved = /Another program is using port (\d+), so Plainhand will use (\d+) instead\./.exec(stdout);
      assert.ok(moved, stdout);
      assert.equal(Number(moved[1]), port);
      assert.notEqual(Number(moved[2]), port);
      assert.deepEqual(readdirSync(browsers).filter((name) => name.startsWith('chromium')), [], 'nothing was downloaded');
    } finally {
      await launcher.stop();
    }
  } finally {
    await closeListener(blocker);
  }
});

// ── scaffolder/bin/cli.mjs ───────────────────────────────────────────────────
const fetchPreload = path.join(temp, 'scaffolder-fetch.mjs');
writeFileSync(fetchPreload, `
const mode = process.env.SCAFFOLD_FETCH || 'tag';
globalThis.fetch = async (url, init = {}) => {
  if (String(url) !== 'https://api.github.com/repos/santifer/career-ops/releases/latest') throw new Error('unexpected network request: ' + url);
  if (init.headers?.['User-Agent'] !== 'career-ops-cli') throw new Error('missing user agent');
  if (mode === 'throw') throw new TypeError('fetch failed');
  if (mode === 'notok') return new Response('{}', { status: 403 });
  if (mode === 'notag') return Response.json({});
  return Response.json({ tag_name: 'v9.9.9' });
};
`);

function scaffoldBins(name, { cli = [], gitFails = false, npmFails = false } = {}) {
  const dir = path.join(temp, `bins-${name}`);
  stubBin(dir, 'git', `if (args[0] === 'clone') {
    ${gitFails ? 'process.exit(128);' : ''}
    const target = args.at(-1);
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(require('node:path').join(target, 'AGENTS.md'), 'synthetic');
  }`);
  stubBin(dir, 'npm', npmFails ? 'process.exit(1);' : '');
  for (const program of cli) stubBin(dir, program);
  return dir;
}

test('scaffolder: usage, unknown commands, occupied targets and a missing git', () => {
  const none = run(SCAFFOLDER, [], { preload: fetchPreload });
  assert.equal(none.code, 1);
  assert.match(none.stdout, /npx career-ops init \[folder\]/);
  for (const flag of ['-h', '--help']) assert.equal(run(SCAFFOLDER, [flag], { preload: fetchPreload }).code, 0);
  const unknown = run(SCAFFOLDER, ['deploy'], { preload: fetchPreload });
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /✗ Unknown command "deploy"\./);

  mkdirSync(path.join(temp, 'occupied'), { recursive: true });
  writeFileSync(path.join(temp, 'occupied/file.txt'), 'x');
  writeFileSync(path.join(temp, 'a-file'), 'x');
  for (const target of ['occupied', 'a-file']) {
    // Bug fixed: an existing file crashed readdirSync with a raw ENOTDIR message.
    const taken = run(SCAFFOLDER, ['init', target], { preload: fetchPreload });
    assert.equal(taken.code, 1, target);
    assert.match(taken.stderr, new RegExp(`Target folder "${target}" already exists and is not empty`), target);
  }
  const noGit = run(SCAFFOLDER, ['init', 'fresh'], { preload: fetchPreload, env: { PATH: path.join(temp, 'empty-path') } });
  assert.equal(noGit.code, 1);
  assert.match(noGit.stderr, /git is required but was not found on PATH/);
});

test('scaffolder: init clones the latest release, installs, and names the detected AI CLI', () => {
  const log = path.join(temp, 'scaffold-one.log');
  const bins = scaffoldBins('one', { cli: ['claude'] });
  const result = run(SCAFFOLDER, ['init'], { preload: fetchPreload, env: { PATH: `${path.delimiter}${bins}`, STUB_LOG: log } });
  assert.equal(result.code, 0, result.output);
  assert.match(result.stdout, /→ Cloning career-ops @ v9\.9\.9 into \.\/career-ops \.\.\./);
  assert.match(result.stdout, /✓ career-ops is ready in \.\/career-ops/);
  assert.match(result.stdout, /2\. Open your workspace: {2}claude {3}\(Claude Code detected\)/);
  const calls = readLog(log);
  assert.deepEqual(calls.map((call) => [call.name, call.args]), [
    ['git', ['--version']],
    ['git', ['clone', '--depth=1', '--branch', 'v9.9.9', 'https://github.com/santifer/career-ops.git', 'career-ops']],
    ['npm', ['install']],
  ]);
  assert.equal(calls[2].cwd, path.join(temp, 'career-ops'));
  assert.equal(existsSync(path.join(temp, 'career-ops/cv.md')), false, 'onboarding files are never pre-created');
});

test('scaffolder: release lookup failures fall back to the default branch; several CLIs are listed', () => {
  for (const [mode, index] of [['notok', 1], ['throw', 2], ['notag', 3]]) {
    const log = path.join(temp, `scaffold-${mode}.log`);
    const target = path.join(temp, `absolute-${mode}`);
    const bins = scaffoldBins(mode, { cli: index === 1 ? ['codex', 'gemini'] : [] });
    const result = run(SCAFFOLDER, ['init', target], { preload: fetchPreload, env: { PATH: bins, STUB_LOG: log, SCAFFOLD_FETCH: mode } });
    assert.equal(result.code, 0, result.output);
    assert.ok(lines(result.stdout).includes(`→ Cloning career-ops into ${target} ...`), 'absolute targets are shown as given');
    assert.deepEqual(readLog(log)[1].args, ['clone', '--depth=1', 'https://github.com/santifer/career-ops.git', target]);
    if (index === 1) assert.match(result.stdout, /Open your workspace with any of: {2}gemini, codex {3}\(detected\)/);
    else assert.match(result.stdout, /Open your AI coding tool here, e\.g\.: {2}claude, gemini, codex, qwen, opencode, copilot/);
  }
});

test('scaffolder: a failed clone stops; a failed npm install only warns', () => {
  const cloneFails = run(SCAFFOLDER, ['init', 'clone-fails'], { preload: fetchPreload, env: { PATH: scaffoldBins('clonefail', { gitFails: true }) } });
  assert.equal(cloneFails.code, 1);
  assert.match(cloneFails.stderr, /git clone failed\. Check your network connection/);
  const npmFails = run(SCAFFOLDER, ['init', 'npm-fails'], { preload: fetchPreload, env: { PATH: scaffoldBins('npmfail', { npmFails: true }) } });
  assert.equal(npmFails.code, 0, npmFails.output);
  assert.match(npmFails.stderr, /npm install failed — you can re-run it manually later/);
  assert.match(npmFails.stdout, /✓ career-ops is ready in \.\/npm-fails/);
});

// ── demo scripts ─────────────────────────────────────────────────────────────
const leverPreload = path.join(temp, 'lever-fetch.mjs');
writeFileSync(leverPreload, `
globalThis.fetch = async (url) => {
  if (String(url) !== 'https://api.lever.co/v0/postings/zoox') throw new Error('unexpected network request: ' + url);
  if (process.env.SAMPLE_BOARD === 'empty') return Response.json([]);
  // A board-hosted URL: verifyJob answers without opening a browser.
  return Response.json([{ text: 'Synthetic Robotics Engineer', hostedUrl: 'https://www.linkedin.com/jobs/view/123', categories: { location: 'Foster City, CA' } }]);
};
globalThis[Symbol.for('plainhand.test.discoveryFetch')] = globalThis.fetch;
`);

test('demo: seed-sample copies the fictional candidate to --data-root or the temp folder', () => {
  const root = path.join(temp, 'sample');
  const seeded = run(SEED, ['--data-root', root]);
  assert.equal(seeded.code, 0, seeded.output);
  assert.ok(lines(seeded.stdout).includes(`Sample candidate seeded at ${root}`));
  assert.equal(readFileSync(path.join(root, 'config/profile.yml'), 'utf8'), readFileSync(path.join(ROOT, 'demo/sample-candidate/profile.yml'), 'utf8'));
  // Bug fixed: .gitignore's `cv.md` rule kept demo/sample-candidate/cv.md out of the
  // repository, so seeding crashed with ENOENT on every fresh clone. The CV is now
  // rendered from the committed profile.yml facts when no local sample cv.md exists.
  const cv = readFileSync(path.join(root, 'cv.md'), 'utf8');
  assert.match(cv, /^# Richard Hendriks\n\nSan Francisco, CA · richard\.hendriks@mail\.com · /);
  assert.match(cv, /## Summary\n\nProgrammer working on lossless compression\. Built a compression platform/);
  assert.match(cv, /## Strengths\n\n- Lossless compression algorithms\n- End-to-end product delivery/);
  assert.match(cv, /## Selected work\n\n- Pied Piper compression platform: Lossless compression/);

  const tmpRoot = path.join(temp, 'tmpdir');
  mkdirSync(tmpRoot, { recursive: true });
  assert.equal(run(SEED, [], { env: { TMPDIR: tmpRoot, TMP: tmpRoot, TEMP: tmpRoot } }).code, 0);
  assert.ok(existsSync(path.join(tmpRoot, 'plainhand-sample/cv.md')));
});

test('demo: run-sample assembles context, discovers and verifies against a synthetic board', () => {
  const root = path.join(temp, 'run-sample');
  assert.equal(run(SEED, ['--data-root', root]).code, 0);
  const result = run(RUN_SAMPLE, ['--data-root', root], { preload: leverPreload });
  assert.equal(result.code, 0, result.output);
  assert.match(result.stdout, /^Profile: .+ \| .+ \| .+$/m);
  assert.match(result.stdout, /^Context sources: .+ \(\d+ chars\)/m);
  assert.match(result.stdout, /^Context hash: [0-9a-f]{16}$/m);
  assert.match(result.stdout, /^Discovery: 1 roles, first = Synthetic Robotics Engineer \(Foster City, CA\)$/m);
  assert.match(result.stdout, /^Verification: unverified \| Saved from a job board/m);

  // Bug fixed: an empty board crashed on jobs[0].title.
  const empty = run(RUN_SAMPLE, ['--data-root', root], { preload: leverPreload, env: { SAMPLE_BOARD: 'empty' } });
  assert.equal(empty.code, 0, empty.output);
  assert.match(empty.stdout, /^Discovery: 0 roles; nothing to verify\.$/m);

  const tmpRoot = path.join(temp, 'run-tmpdir');
  mkdirSync(tmpRoot, { recursive: true });
  assert.equal(run(SEED, [], { env: { TMPDIR: tmpRoot, TMP: tmpRoot, TEMP: tmpRoot } }).code, 0);
  assert.equal(run(RUN_SAMPLE, [], { preload: leverPreload, env: { TMPDIR: tmpRoot, TMP: tmpRoot, TEMP: tmpRoot } }).code, 0);
});

test('demo: both scripts reject missing and flag-like --data-root values', () => {
  for (const script of [SEED, RUN_SAMPLE]) {
    for (const args of [['--data-root'], ['--data-root', '--no-open']]) {
      const bad = run(script, args, { preload: leverPreload });
      assert.equal(bad.code, 1);
      assert.equal(bad.stderr.trim(), 'Pass a folder after --data-root.');
    }
  }
});
