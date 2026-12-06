// dashboard/node: the read-only dashboard's server, auth middleware, static
// build, data export, publishing and link audit.
//
// Every workspace is a synthetic fixture in a temporary directory. Vercel is a
// local stand-in (VERCEL_CLI) that "deploys" to a loopback server running the
// real auth middleware, and every link-audit URL points at a loopback fixture
// server, so nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_DIR = path.join(ROOT, 'dashboard', 'node');
const script = name => path.join(NODE_DIR, name);
const scratch = await mkdtemp(path.join(tmpdir(), 'plainhand-dashboard-node-'));
const cleanups = [];
// Environment variables this file overrides, each restored in teardown exactly as it
// was (a variable that was unset is deleted again, never set to "undefined").
const savedEnv = new Map();
function setEnv(key, value) {
  if (!savedEnv.has(key)) savedEnv.set(key, Object.hasOwn(process.env, key) ? process.env[key] : undefined);
  if (value === undefined) delete process.env[key]; else process.env[key] = value;
}

test.after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {});
  for (const [key, value] of savedEnv) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  await rm(scratch, { recursive: true, force: true });
});

let counter = 0;
async function dir(name = 'dir') {
  const target = path.join(scratch, `${name}-${++counter}`);
  await mkdir(target, { recursive: true });
  return target;
}

async function write(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(root, name);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

// Runs a Node script to completion. cwd defaults to a scratch directory so
// `dotenv/config` can never pick up the checkout's .env.
function runNode(args, { cwd = scratch, env = {}, timeout = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`timed out: ${args.join(' ')}\n${stdout}\n${stderr}`)); }, timeout);
    child.on('error', reject);
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

async function optionalSymlink(t, target, link, type = 'file') {
  try {
    await symlink(target, link, type);
    return true;
  } catch (error) {
    if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) throw error;
    t.diagnostic(`Could not create symlink ${path.basename(link)} on Windows`);
    return false;
  }
}

const STATES = await readFile(path.join(ROOT, 'templates', 'states.yml'), 'utf8');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c10000000049454e44ae426082', 'hex');

const TRACKER = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-05-01 | Fictional Labs | Platform Engineer | 4.6/5 | Applied | ✅ | [001](../reports/001-fictional-labs.md) | Remote US |
| 2 | 2026-05-02 | Example Corp | Data Analyst | 4.1/5 | Evaluated | ❌ | [002](../reports/002-example-corp.md) | Austin TX (Hybrid) |
| 3 | 2026-05-03 | Sample Co | Designer | 3.2/5 | Interview | ❌ | [003](../reports/003-sample-co.md) | |
| 4 | 2026-05-04 | Skipped Inc | Analyst | 2.0/5 | SKIP | ❌ | [004](../reports/004-skipped.md) | |
| 5 | 2026-05-05 | Hosted Only | Engineer | 4.0/5 | Apply | ❌ | [005](../reports/005-hosted.md) | report published elsewhere |
| 6 | 2026-05-06 | No Report Ltd | Engineer | 3.0/5 | Applied | ❌ | | |
`;

function report(company, url) {
  return `# ${company}\n\n**URL:** ${url}\n**Arquetipo:** Platform\n**TL;DR:** Synthetic ${company} summary\n\n## Verdict\nSynthetic verdict for ${company}\n\n## Details\nBody text.\n`;
}

// A synthetic candidate workspace: tracker, reports, rendered output and the
// dashboard shell the local server serves.
async function makeWorkspace(base = null, { auditBase = 'https://jobs.example.test' } = {}) {
  const root = base || await dir('workspace');
  await write(root, {
    'templates/states.yml': STATES,
    'data/applications.md': TRACKER,
    'reports/001-fictional-labs.md': report('Fictional Labs', `${auditBase}/active`),
    'reports/002-example-corp.md': report('Example Corp', `${auditBase}/gone`),
    'reports/003-sample-co.md': report('Sample Co', `${auditBase}/thin`),
    'reports/004-skipped.md': report('Skipped Inc', `${auditBase}/skip`),
    'output/Fictional Labs Platform Engineer CV.pdf': '%PDF-1.4 synthetic',
    'output/unrelated-test-evidence.txt': 'not linked from any application',
    'cv.md': '# Synthetic Candidate\n',
    '.env': 'SECRET_TOKEN=do-not-serve\n',
    'config/.hidden.yml': 'hidden: true\n',
    'dashboard-web/terminal.html': '<!doctype html><meta name="dashboard-data-url" content="/api/apps"><title>Terminal</title>',
    'dashboard-web/favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    'dashboard-web/manifest.webmanifest': '{"name":"Synthetic"}',
    'dashboard-web/sw.js': 'self.addEventListener("fetch", () => {});',
    'dashboard-web/offline.html': '<!doctype html><title>Offline</title>',
    'dashboard-web/app.js': 'console.log("app");',
    'dashboard-web/blob.bin': 'raw',
    'dashboard-web/icons/icon-192.png': PNG,
  });
  return root;
}

// A synthetic code root for the static build: the dashboard shell, the
// middleware and the state definitions.
async function makeCodeRoot({ fonts = false } = {}) {
  const root = await dir('code');
  const css = '@font-face { font-family: "Iosevka"; src: url("/file/fonts/iosevka.woff2"); }\nbody { font-family: "Iosevka", monospace; }\n';
  await write(root, {
    'templates/states.yml': STATES,
    'dashboard-web/terminal.html': '<!doctype html><meta name="dashboard-data-url" content="/api/apps"><title>Terminal</title>',
    'dashboard-web/login.html': '<!doctype html><title>Login</title>',
    'dashboard-web/app.js': 'console.log("app");',
    'dashboard-web/favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    'dashboard-web/manifest.webmanifest': '{"name":"Synthetic"}',
    'dashboard-web/sw.js': 'self.addEventListener("fetch", () => {});',
    'dashboard-web/offline.html': '<!doctype html><title>Offline</title>',
    'dashboard-web/apple-touch-icon.png': PNG,
    'dashboard-web/icons/icon-192.png': PNG,
    'dashboard-web/icons/icon-512.png': PNG,
    'dashboard-web/icons/icon-maskable-192.png': PNG,
    'dashboard-web/icons/icon-maskable-512.png': PNG,
    'dashboard-web/styles.css': css,
    'dashboard-web/terminal.css': css,
    'dashboard-web/login.css': css,
    ...(fonts ? { 'fonts/iosevka.woff2': 'font-bytes' } : {}),
  });
  await mkdir(path.join(root, 'dashboard', 'node'), { recursive: true });
  await copyFile(script('dashboard-auth-middleware.js'), path.join(root, 'dashboard', 'node', 'dashboard-auth-middleware.js'));
  return root;
}

// ── Auth middleware ───────────────────────────────────────────────────────────

const PASSWORD = 'synthetic-dashboard-password';
const SECRET = 'synthetic-signing-secret-0123456789';
setEnv('DASHBOARD_PASSWORD', PASSWORD);
setEnv('DASHBOARD_SECRET', SECRET);
const { default: middleware, config: middlewareConfig } = await import('../dashboard/node/dashboard-auth-middleware.js');
const BASE = 'https://dash.example.test';

// Every top-level await must finish before the first test() registers: node:test
// runs a root test.after as soon as its queue drains, which happens during any
// later top-level await (and immediately when --test-name-pattern skips the
// earlier tests). That used to delete `scratch` and stop servers mid-run.
const { buildStaticDashboard } = await import('../dashboard/node/build-dashboard-static.mjs');
const { autoPublishDashboard, shouldPublishForReport, shouldPublishForOutput } = await import('../dashboard/node/dashboard-auto-publish.mjs');

// Fake Vercel: `whoami` answers, `deploy <dir>` starts a loopback server that
// runs the deployed middleware.js (the real one, copied by the static build)
// with the --env credentials, then prints the deployment URL.
const fakeDir = await dir('fake-vercel');
const fakeCli = path.join(fakeDir, 'vercel');
const fakeServer = path.join(fakeDir, 'server.mjs');
await writeFile(fakeCli, `#!/usr/bin/env node
import { appendFileSync, readFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_VERCEL_LOG, JSON.stringify(args) + '\\n');
if (process.env.FAKE_VERCEL_MODE === 'logged-out') { console.error('Not logged in'); process.exit(1); }
if (args[0] === 'whoami') { console.log('synthetic-user'); process.exit(0); }
if (args[0] === 'deploy') {
  const env = {};
  for (let i = 0; i < args.length; i++) if (args[i] === '--env') { const [k, ...v] = args[++i].split('='); env[k] = v.join('='); }
  const portFile = args[1] + '.port';
  const child = spawn(process.execPath, [${JSON.stringify(fakeServer)}, args[1], portFile], { env: { ...process.env, ...env }, detached: true, stdio: 'ignore' });
  // Recorded at spawn, before it can listen, so teardown finds a server that never started.
  appendFileSync(process.env.FAKE_VERCEL_PIDS, child.pid + '\\n');
  const tries = Number(process.env.FAKE_VERCEL_START_TRIES) || 200;
  for (let i = 0; i < tries; i++) {
    // The server creates the file before writing the port, so wait for a number, not just the file.
    const port = existsSync(portFile) ? readFileSync(portFile, 'utf8').trim() : '';
    if (/^\\d+$/.test(port)) { child.unref(); console.log('Production: http://127.0.0.1:' + port); process.exit(0); }
    await new Promise(r => setTimeout(r, 25));
  }
  // Startup timed out: kill the server's process group and reap it before failing.
  const exited = new Promise(r => { if (child.exitCode !== null || child.signalCode) r(); else child.once('exit', r); });
  try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  await Promise.race([exited, new Promise(r => setTimeout(r, 5000))]);
  console.error('fake deployment did not start'); process.exit(1);
}
console.error('unsupported: ' + args.join(' ')); process.exit(1);
`);
await chmod(fakeCli, 0o755);
await writeFile(fakeServer, `import http from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [dir, portFile] = process.argv.slice(2);
if (process.env.FAKE_VERCEL_MODE === 'stall') setInterval(() => {}, 1000); // never listens
const { default: middleware } = await import(pathToFileURL(path.join(dir, 'middleware.js')).href);
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const request = new Request('http://127.0.0.1' + req.url, { method: req.method, headers: req.headers, body: req.method === 'POST' ? body : undefined });
  const answer = await middleware(request);
  if (answer) { res.writeHead(answer.status, Object.fromEntries(answer.headers)); res.end(Buffer.from(await answer.arrayBuffer())); return; }
  const url = new URL(req.url, 'http://127.0.0.1');
  const file = path.join(dir, url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname);
  try { const data = await readFile(file); res.writeHead(200); res.end(data); } catch { res.writeHead(404); res.end(); }
});
if (process.env.FAKE_VERCEL_MODE !== 'stall') server.listen(0, '127.0.0.1', async () => {
  await writeFile(portFile, String(server.address().port));
});
`);
const fakeLog = path.join(fakeDir, 'calls.jsonl');
const fakePids = path.join(fakeDir, 'pids.txt');
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const fakeServerPids = async () => (await readFile(fakePids, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number);
cleanups.push(async () => {
  const pids = await fakeServerPids();
  for (const pid of pids) { try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } } }
  // Reap: wait until every deployment server is gone, then force any that is not.
  for (let i = 0; i < 100 && pids.some(alive); i++) await new Promise(r => setTimeout(r, 20));
  for (const pid of pids.filter(alive)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
});
const b64url = value => Buffer.from(value).toString('base64url');
const forge = (payload, secret = SECRET) => `${b64url(payload)}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
const withCookie = (pathname, token, extra = '') => new Request(BASE + pathname, { headers: { cookie: `${extra}career_ops_auth=${token}` } });
const login = (fields) => new Request(`${BASE}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });

test('middleware gates the PII routes and leaves the login assets open', () => {
  for (const route of ['/', '/dashboard-data.json', '/reports/:path*', '/output/:path*', '/terminal/:path*', '/auth/login', '/auth/logout']) {
    assert.ok(middlewareConfig.matcher.includes(route), route);
  }
  assert.ok(!middlewareConfig.matcher.some(route => route.startsWith('/assets')), 'assets stay public so the login page renders');
});

test('middleware redirects anonymous visitors to the login page with the requested path', async () => {
  const response = await middleware(new Request(`${BASE}/reports/001.md?x=1`));
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location'));
  assert.equal(location.pathname, '/login/');
  assert.equal(location.searchParams.get('next'), '/reports/001.md?x=1');
  assert.equal(await middleware(new Request(`${BASE}/login`)), null, 'the login page itself renders');
  assert.equal(await middleware(new Request(`${BASE}/login/`)), null);
});

test('middleware login issues an HttpOnly, Secure, SameSite cookie and honours safe next paths', async () => {
  const remembered = await middleware(login({ password: PASSWORD, remember: 'on', next: '/reports/001.md' }));
  assert.equal(remembered.status, 302);
  assert.equal(remembered.headers.get('location'), `${BASE}/reports/001.md`);
  assert.equal(remembered.headers.get('cache-control'), 'no-store');
  const cookie = remembered.headers.get('set-cookie');
  for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', `Max-Age=${60 * 60 * 24 * 90}`]) assert.ok(cookie.includes(part), part);
  const token = cookie.split(';')[0].split('=')[1];
  assert.equal(await middleware(withCookie('/', token)), null, 'the issued token authenticates');
  assert.equal(await middleware(withCookie('/dashboard-data.json', token, 'other=1; =bad; novalue; ')), null, 'other cookies are ignored');

  const session = await middleware(login({ password: PASSWORD }));
  assert.equal(session.headers.get('location'), `${BASE}/`);
  assert.ok(!session.headers.get('set-cookie').includes('Max-Age'), 'a session login has no persistent Max-Age');

  // Signed-in visitors on the login page go to their next path.
  const back = await middleware(withCookie('/login/?next=/terminal/', token));
  assert.equal(back.status, 302);
  assert.equal(back.headers.get('location'), `${BASE}/terminal/`);
});

// Regression: the URL parser strips tabs and newlines, so "/\t/evil.test" passed
// the "//" check and redirected to https://evil.test after a successful login.
test('middleware never redirects off-site after login', async () => {
  for (const next of ['//evil.test', '/\\evil.test', 'https://evil.test/', '/\t/evil.test/x', '/\n/evil.test', '/\r/evil.test', 'relative']) {
    const response = await middleware(login({ password: PASSWORD, next }));
    assert.equal(new URL(response.headers.get('location')).origin, BASE, JSON.stringify(next));
    assert.equal(response.headers.get('location'), `${BASE}/`, JSON.stringify(next));
  }
  const token = (await middleware(login({ password: PASSWORD }))).headers.get('set-cookie').split(';')[0].split('=')[1];
  const loginPage = await middleware(withCookie('/login/?next=' + encodeURIComponent('/\t/evil.test'), token));
  assert.equal(loginPage.headers.get('location'), `${BASE}/`);
});

test('middleware rejects a wrong password after a delay and sets no cookie', async () => {
  const started = Date.now();
  const response = await middleware(login({ password: 'wrong-password', next: '/terminal/' }));
  assert.ok(Date.now() - started >= 1400, 'failed logins are slowed down');
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location'));
  assert.equal(location.pathname, '/login/');
  assert.equal(location.searchParams.get('error'), '1');
  assert.equal(location.searchParams.get('next'), '/terminal/');
  assert.equal(response.headers.get('set-cookie'), null);
});

test('middleware rejects forged, tampered, malformed and expired tokens', async () => {
  const now = Date.now();
  const valid = forge(`session.${now - 60 * 60 * 1000}`);
  assert.equal(await middleware(withCookie('/', valid)), null, 'a one-hour-old session token is valid');
  assert.equal(await middleware(withCookie('/', forge(`remember.${now - 30 * 24 * 60 * 60 * 1000}`))), null, 'a 30-day remember token is valid');

  const rejected = [
    ['expired session', forge(`session.${now - 25 * 60 * 60 * 1000}`)],
    ['expired remember', forge(`remember.${now - 91 * 24 * 60 * 60 * 1000}`)],
    ['wrong secret', forge(`session.${now}`, 'not-the-secret')],
    ['unknown mode', forge(`admin.${now}`)],
    ['no mode separator', forge(`session${now}`)],
    ['non-numeric time', forge('session.soon')],
    ['tampered signature', valid.slice(0, -2) + (valid.endsWith('AA') ? 'BB' : 'AA')],
    ['short signature', `${b64url(`session.${now}`)}.abc`],
    ['no dot', 'justgarbage'],
    ['leading dot', '.signature'],
    ['bad base64', `%%%.${createHmac('sha256', SECRET).update('x').digest('base64url')}`],
    ['empty', ''],
  ];
  for (const [label, token] of rejected) {
    const response = await middleware(withCookie('/dashboard-data.json', token));
    assert.ok(response, label);
    assert.equal(response.status, 302, label);
    assert.match(response.headers.get('location'), /\/login\/\?next=%2Fdashboard-data\.json/, label);
  }
});

test('middleware logout clears the cookie', async () => {
  const response = await middleware(new Request(`${BASE}/auth/logout`));
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), `${BASE}/login/`);
  assert.match(response.headers.get('set-cookie'), /^career_ops_auth=; .*Max-Age=0/);
});

test('middleware fails closed when its credentials are not configured', async () => {
  const probe = `const { default: middleware } = await import(${JSON.stringify(script('dashboard-auth-middleware.js'))});
    const response = await middleware(new Request('https://dash.example.test/'));
    console.log(JSON.stringify({ status: response.status, cache: response.headers.get('cache-control'), body: await response.text() }));`;
  for (const env of [{ DASHBOARD_PASSWORD: '', DASHBOARD_SECRET: '' }, { DASHBOARD_PASSWORD: 'x', DASHBOARD_SECRET: '' }]) {
    const result = await runNode(['--input-type=module', '-e', probe], { env });
    assert.equal(result.code, 0, result.stderr);
    const out = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.equal(out.status, 503);
    assert.equal(out.cache, 'no-store');
    assert.match(out.body, /not configured/);
  }
});

// ── Local web dashboard server ────────────────────────────────────────────────

async function startDashboardServer(workspace, extra = []) {
  const child = spawn(process.execPath, [script('web-dashboard-server.mjs'), '--path', workspace, '--host', '127.0.0.1', '--port', '0', ...extra], { cwd: scratch, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const exited = new Promise(resolve => child.on('exit', resolve));
  cleanups.push(async () => { child.kill('SIGTERM'); await exited; });
  for (let i = 0; i < 200 && !/listening on http:\/\/[^:]+:(\d+)/.test(stdout); i++) await new Promise(resolve => setTimeout(resolve, 25));
  const port = Number(stdout.match(/listening on http:\/\/[^:]+:(\d+)/)?.[1]);
  assert.ok(port > 0, `server did not report its port:\n${stdout}\n${stderr}`);
  return { port, base: `http://127.0.0.1:${port}`, stop: async () => { child.kill('SIGTERM'); await exited; }, logs: () => stdout + stderr };
}

// Raw request so the Host header and the path are sent exactly as given.
function rawGet(port, pathname, { host = `127.0.0.1:${port}`, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: pathname, method, headers: { host } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
    request.end();
  });
}

test('web dashboard serves the shell, PWA files and the live payload', async () => {
  const workspace = await makeWorkspace();
  const server = await startDashboardServer(workspace);
  const rootLine = new RegExp(`Root: ${workspace.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  // "Root:" is a second console.log and can arrive in a later chunk than the port line.
  for (let i = 0; i < 80 && !rootLine.test(server.logs()); i++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.match(server.logs(), rootLine);

  for (const pathname of ['/', '/index.html', '/terminal', '/terminal/', '/terminal.html']) {
    const response = await rawGet(server.port, pathname);
    assert.equal(response.status, 200, pathname);
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.match(response.body, /<title>Terminal<\/title>/);
  }
  const types = {
    '/favicon.ico': 'image/svg+xml',
    '/manifest.webmanifest': 'application/manifest+json; charset=utf-8',
    '/sw.js': 'application/javascript; charset=utf-8',
    '/offline.html': 'text/html; charset=utf-8',
    '/icons/icon-192.png': 'image/png',
    '/assets/app.js': 'application/javascript; charset=utf-8',
    '/assets/blob.bin': 'application/octet-stream',
  };
  for (const [pathname, type] of Object.entries(types)) {
    const response = await rawGet(server.port, pathname);
    assert.equal(response.status, 200, pathname);
    assert.equal(response.headers['content-type'], type, pathname);
  }
  assert.equal((await rawGet(server.port, '/apple-touch-icon.png')).status, 404, 'a missing PWA file is a 404');

  const apps = await rawGet(server.port, '/api/apps');
  assert.equal(apps.status, 200);
  const payload = JSON.parse(apps.body);
  assert.equal(payload.linkMode, 'local');
  assert.equal(payload.host, '127.0.0.1');
  assert.equal(payload.counts.all, 6);
  assert.equal(payload.apps.find(app => app.company === 'Fictional Labs').reportUrl, '/file/reports/001-fictional-labs.md');

  assert.equal((await rawGet(server.port, '/api/apps', { method: 'POST' })).status, 405);
  const logout = await rawGet(server.port, '/auth/logout');
  assert.equal(logout.status, 302);
  assert.equal(logout.headers.location, '/');
  assert.equal((await rawGet(server.port, '/nope')).status, 404);
});

// The dashboard ships without the optional Iosevka files. Served stylesheets drop
// @font-face blocks whose fonts are absent (no 404s on a local load) and keep the
// ones whose files exist, under /file/fonts or /assets/fonts.
test('web dashboard strips @font-face blocks only for font files that are absent', async () => {
  const face = (family, src) => `@font-face {\n  font-family: "${family}";\n  src: url("${src}") format("woff2");\n}\n`;
  const css = face('Iosevka', '/file/fonts/iosevka-400.woff2') + face('Iosevka', '/assets/fonts/iosevka-500.woff2')
    + face('Remote', 'https://fonts.example.test/remote.woff2') + 'body { font-family: "Iosevka", monospace; }\n';
  const workspace = await makeWorkspace();
  await write(workspace, { 'dashboard-web/terminal.css': css });

  const absent = await startDashboardServer(workspace);
  const stripped = await rawGet(absent.port, '/assets/terminal.css');
  assert.equal(stripped.status, 200);
  assert.equal(stripped.headers['content-type'], 'text/css; charset=utf-8');
  assert.equal(stripped.headers['cache-control'], 'no-store');
  assert.doesNotMatch(stripped.body, /iosevka-400|iosevka-500/, 'absent local fonts are dropped');
  assert.match(stripped.body, /remote\.woff2/, 'a remote font is left alone');
  assert.match(stripped.body, /body \{ font-family: "Iosevka", monospace; \}/, 'the rest of the stylesheet is untouched');
  assert.equal((await rawGet(absent.port, '/assets/fonts/iosevka-500.woff2')).status, 404);
  await absent.stop();

  await write(workspace, { 'fonts/iosevka-400.woff2': 'font-bytes-400', 'fonts/iosevka-500.woff2': 'font-bytes-500' });
  const present = await startDashboardServer(workspace);
  const kept = await rawGet(present.port, '/assets/terminal.css');
  assert.equal(kept.body, css, 'present fonts keep the stylesheet byte-for-byte');
  for (const pathname of ['/file/fonts/iosevka-400.woff2', '/assets/fonts/iosevka-500.woff2']) {
    const font = await rawGet(present.port, pathname);
    assert.equal(font.status, 200, pathname);
    assert.equal(font.headers['content-type'], 'font/woff2', pathname);
  }
  assert.equal((await rawGet(present.port, '/assets/fonts/..%2f.env')).status, 404, 'the font fallback keeps the traversal guard');
  await present.stop();
});

test('web dashboard /file serves workspace files, including percent-encoded names', async () => {
  const workspace = await makeWorkspace();
  const server = await startDashboardServer(workspace);
  const ok = {
    '/file/cv.md': 'text/markdown; charset=utf-8',
    '/file/reports/001-fictional-labs.md': 'text/markdown; charset=utf-8',
    '/file/data/applications.md': 'text/markdown; charset=utf-8',
    '/file/applications.md': 'text/markdown; charset=utf-8', // resolved under data/
    // Regression: encoded names were looked up literally and always 404'd.
    '/file/output/Fictional%20Labs%20Platform%20Engineer%20CV.pdf': 'application/pdf',
    '/file/Fictional%20Labs%20Platform%20Engineer%20CV.pdf': 'application/pdf', // resolved under output/
  };
  for (const [pathname, type] of Object.entries(ok)) {
    const response = await rawGet(server.port, pathname);
    assert.equal(response.status, 200, pathname);
    assert.equal(response.headers['content-type'], type, pathname);
  }
  assert.match((await rawGet(server.port, '/file/output/Fictional%20Labs%20Platform%20Engineer%20CV.pdf')).body, /^%PDF/);
});

test('web dashboard serves artifact routes with literal percent characters', async () => {
  const { toFileRoute } = await import('../dashboard/node/dashboard-data.mjs');
  const workspace = await makeWorkspace();
  const server = await startDashboardServer(workspace);
  const fixtures = [
    ['CV 100%.pdf', '/file/output/CV%20100%25.pdf', '%PDF-1.4 percentage'],
    ['CV %20.pdf', '/file/output/CV%20%2520.pdf', '%PDF-1.4 literal escape'],
  ];
  for (const [file, route, bytes] of fixtures) {
    await writeFile(path.join(workspace, 'output', file), bytes);
    const fileRoute = toFileRoute(path.join('output', file));
    assert.equal(fileRoute, route);
    const response = await rawGet(server.port, fileRoute);
    assert.equal(response.status, 200);
    assert.equal(response.body, bytes);
  }
});

// Regression: an encoded traversal threw inside safeResolve and came back as a
// 500; dotfiles, directories and traversal must all be plain 404s.
test('web dashboard blocks traversal, dotfiles, directories and malformed paths', async t => {
  const workspace = await makeWorkspace();
  await write(path.dirname(workspace), { 'outside-secret.txt': 'outside the workspace' });
  const linkRoutes = [];
  for (const [source, destination, route] of [
    [path.resolve(workspace, '../outside-secret.txt'), 'outside-link.txt', '/file/outside-link.txt'],
    [path.join(workspace, '.env'), 'hidden-link.txt', '/file/hidden-link.txt'],
    [path.resolve(workspace, '../outside-secret.txt'), 'dashboard-web/outside-link.txt', '/assets/outside-link.txt'],
  ]) {
    if (await optionalSymlink(t, source, path.join(workspace, destination))) linkRoutes.push(route);
  }
  const server = await startDashboardServer(workspace);
  for (const pathname of [
    '/file/.env', '/file/config/.hidden.yml', '/file/%2eenv', '/file/..%2foutside-secret.txt',
    ...linkRoutes,
    '/file/reports/..%2f..%2foutside-secret.txt', '/file/%E0%A4%A', '/file/output', '/file/cv.md%00.txt', '/file/does-not-exist.md',
    '/assets/..%2f..%2foutside-secret.txt', '/assets/%E0%A4%A', '/icons/..%2f..%2f..%2foutside-secret.txt', '/icons/missing.png',
  ]) {
    const response = await rawGet(server.port, pathname);
    assert.equal(response.status, 404, pathname);
    assert.doesNotMatch(response.body, /outside the workspace|SECRET_TOKEN|root:/, pathname);
  }
});

// DNS rebinding: a hostile page can resolve its own name to 127.0.0.1 and read
// the workspace through the browser. Only loopback Host headers are served.
test('web dashboard refuses non-loopback Host headers on a loopback bind', async () => {
  const workspace = await makeWorkspace();
  const server = await startDashboardServer(workspace);
  for (const host of ['evil.test', `evil.test:${server.port}`, `127.0.0.1.evil.test:${server.port}`, `localhost.evil.test`]) {
    const response = await rawGet(server.port, '/file/cv.md', { host });
    assert.equal(response.status, 421, JSON.stringify(host));
  }
  for (const host of [`localhost:${server.port}`, `[::1]:${server.port}`, '127.0.0.1', `LOCALHOST:${server.port}`]) {
    assert.equal((await rawGet(server.port, '/file/cv.md', { host })).status, 200, host);
  }
});

test('web dashboard hides internal errors and prints help', async () => {
  const broken = await dir('broken-workspace'); // no templates/states.yml: payload build throws
  await write(broken, { 'dashboard-web/terminal.html': '<title>t</title>' });
  const server = await startDashboardServer(broken);
  const response = await rawGet(server.port, '/api/apps');
  assert.equal(response.status, 500);
  const body = JSON.parse(response.body);
  assert.equal(body.error, 'Server error');
  assert.doesNotMatch(response.body, new RegExp(broken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'no workspace path in the response');
  await server.stop();
  assert.match(server.logs(), /Dashboard request failed/, 'the detail stays in the server log');

  const help = await runNode([script('web-dashboard-server.mjs'), '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: node dashboard\/node\/web-dashboard-server\.mjs/);
  // Positional words are ignored.
  const positional = await runNode([script('web-dashboard-server.mjs'), 'stray', '-h']);
  assert.equal(positional.code, 0);
});

// ── Export ────────────────────────────────────────────────────────────────────

test('export writes the payload in local mode, or hybrid with an artifact map', async () => {
  const workspace = await makeWorkspace();
  const out = path.join(await dir('export'), 'nested', 'data.json');
  const local = await runNode([script('export-dashboard-data.mjs'), '--path', workspace, '--out', out]);
  assert.equal(local.code, 0, local.stderr);
  assert.match(local.stdout, /Mode: local/);
  assert.match(local.stdout, /Apps: 6/);
  const payload = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(payload.linkMode, 'local');
  assert.equal(payload.apps.length, 6);

  const map = path.join(await dir('map'), 'artifact-map.json');
  await writeFile(map, JSON.stringify({ 'reports/001-fictional-labs.md': 'https://cdn.example.test/001.md', ignored: 42 }));
  const hybrid = await runNode([script('export-dashboard-data.mjs'), '--path', workspace, '--out', out, '--artifact-map', map]);
  assert.equal(hybrid.code, 0, hybrid.stderr);
  assert.match(hybrid.stdout, /Mode: hybrid/);
  const mapped = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(mapped.apps.find(app => app.company === 'Fictional Labs').reportUrl, 'https://cdn.example.test/001.md');
  assert.equal(mapped.apps.find(app => app.company === 'Example Corp').reportUrl, null, 'unmapped reports have no public link in hybrid mode');

  // Default output path, run from the workspace.
  const defaulted = await runNode([script('export-dashboard-data.mjs'), '--mode'], { cwd: workspace });
  assert.equal(defaulted.code, 0, defaulted.stderr);
  assert.ok(existsSync(path.join(workspace, 'dashboard-data', 'dashboard-data.json')));

  const help = await runNode([script('export-dashboard-data.mjs'), 'positional', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: node dashboard\/node\/export-dashboard-data\.mjs/);

  await writeFile(map, '[]');
  const invalid = await runNode([script('export-dashboard-data.mjs'), '--path', workspace, '--out', out, '--artifact-map', map]);
  assert.notEqual(invalid.code, 0);
  assert.match(invalid.stderr, /Artifact map must be an object/);
});

// ── Static build ──────────────────────────────────────────────────────────────


// Regression: a symlink in fonts/ exposed the file it pointed to (cv.md) under
// /assets/fonts/, and /assets/fonts/..%2f reached sibling files. Each src source is
// now judged on its own, past comments and quoted parens, with no 500s.
test('web dashboard confines /assets/fonts to real font files and filters each font source', async (t) => {
  const workspace = await makeWorkspace();
  const css = `/* @font-face { src: url("/assets/fonts/in-comment.woff2"); } */
@FONT-FACE /* note */ {
  font-family: "Partial";
  src: url("/assets/fonts/missing.woff2") format("woff2"), url('/assets/fonts/present.woff2') format("woff2"), local("Partial");
}
@font-face {
  font-family: "Fallback";
  src: url("fonts/also-missing.woff2") format("woff2"), url(//cdn.example.test/fallback.woff2) format("woff2");
}
@font-face {
  font-family: "Gone";
  src: url("/assets/fonts/gone (1).woff2"), url("/assets/fonts/leak.woff2");
}
@font-face { font-family: "Quoted"; src: url("/assets/fonts/odd\\")name.woff2") format("woff2"), url("data:font/woff2;base64,AAAA"); }
body { font-family: "Partial", monospace; }
`;
  await write(workspace, {
    'dashboard-web/terminal.css': css,
    'fonts/present.woff2': 'font-bytes',
    'secret/inside.txt': 'workspace file',
  });
  if (!await optionalSymlink(t, path.join(workspace, 'cv.md'), path.join(workspace, 'fonts', 'leak.woff2'))) return;
  await optionalSymlink(t, path.join(workspace, 'secret'), path.join(workspace, 'fonts', 'dirlink'), 'dir');

  const server = await startDashboardServer(workspace);
  try {
    const served = await rawGet(server.port, '/assets/terminal.css');
    assert.equal(served.status, 200, served.body);
    const body = served.body;
    assert.match(body, /^\/\* @font-face \{ src: url\("\/assets\/fonts\/in-comment\.woff2"\); \} \*\//, 'a commented-out block is left alone');
    assert.match(body, /src: url\('\/assets\/fonts\/present\.woff2'\) format\("woff2"\), local\("Partial"\);/, 'the missing source goes, the present one and local() stay');
    assert.doesNotMatch(body, /missing\.woff2|also-missing|gone \(1\)|leak\.woff2|odd/);
    assert.match(body, /src: url\(\/\/cdn\.example\.test\/fallback\.woff2\) format\("woff2"\);/, 'a protocol-relative fallback is kept');
    assert.doesNotMatch(body, /"Gone"/, 'a block with no usable source is dropped');
    assert.match(body, /"Quoted"; src: url\("data:font\/woff2;base64,AAAA"\); \}/, 'a quoted ")" does not end the url early');
    assert.match(body, /body \{ font-family: "Partial", monospace; \}/);

    assert.equal((await rawGet(server.port, '/assets/fonts/present.woff2')).status, 200);
    for (const pathname of ['/assets/fonts/leak.woff2', '/assets/fonts/dirlink/inside.txt', '/assets/fonts/..%2fcv.md', '/assets/fonts/..%2fterminal.css', '/assets/fonts/', '/assets/fonts/..%2f..%2fdata%2fapplications.md']) {
      assert.equal((await rawGet(server.port, pathname)).status, 404, pathname);
    }
    assert.doesNotMatch(server.logs(), /Dashboard request failed/);
  } finally { await server.stop(); }

  // A symlinked fonts directory is not trusted either.
  const linked = await makeWorkspace();
  await write(linked, { 'elsewhere/real.woff2': 'font-bytes' });
  await optionalSymlink(t, path.join(linked, 'elsewhere'), path.join(linked, 'fonts'), 'dir');
  const second = await startDashboardServer(linked);
  try {
    assert.equal((await rawGet(second.port, '/assets/fonts/real.woff2')).status, 404);
  } finally { await second.stop(); }
});

test('static build publishes the shell, the middleware and only linked artifacts', async () => {
  const workspace = await makeWorkspace();
  const codeRoot = await makeCodeRoot();
  const outDir = path.join(await dir('static'), 'site');
  await buildStaticDashboard({ rootPath: workspace, codeRoot, outDir, log: () => {} });
  await write(outDir, { 'stale.txt': 'from a previous build' });
  const logs = [];
  const result = await buildStaticDashboard({ rootPath: workspace, codeRoot, outDir, log: line => logs.push(line) });

  assert.equal(result.outDir, outDir);
  assert.equal(result.payload.linkMode, 'hybrid');
  assert.ok(!existsSync(path.join(outDir, 'stale.txt')), 'the previous build is removed first');
  for (const file of ['index.html', 'terminal/index.html', 'login/index.html', 'assets/app.js', 'assets/favicon.svg', 'manifest.webmanifest', 'sw.js', 'offline.html', 'apple-touch-icon.png', 'icons/icon-maskable-512.png', 'middleware.js', 'dashboard-data.json', 'vercel.json']) {
    assert.ok(existsSync(path.join(outDir, file)), file);
  }
  assert.match(await readFile(path.join(outDir, 'index.html'), 'utf8'), /content="\/dashboard-data\.json"/);
  // Without fonts, the @font-face blocks are dropped so the page requests no 404s.
  const css = await readFile(path.join(outDir, 'assets', 'styles.css'), 'utf8');
  assert.doesNotMatch(css, /@font-face/);
  assert.ok(!existsSync(path.join(outDir, 'assets', 'fonts')));
  // Linked reports and the matched CV are published; unrelated output is not.
  assert.ok(existsSync(path.join(outDir, 'reports', '001-fictional-labs.md')));
  assert.ok(existsSync(path.join(outDir, 'output', 'Fictional Labs Platform Engineer CV.pdf')));
  assert.ok(!existsSync(path.join(outDir, 'output', 'unrelated-test-evidence.txt')));
  assert.ok(result.artifactCount >= 5);
  const vercel = JSON.parse(await readFile(path.join(outDir, 'vercel.json'), 'utf8'));
  assert.equal(vercel.headers[0].headers[0].value, 'private, no-store');
  assert.deepEqual(logs.slice(1), [`Apps: 6`, `Artifacts copied: ${result.artifactCount}`]);
});

// Regression: the imported map was passed as `importedMap` but read as
// `imported`, so --artifact-map entries were silently dropped.
test('static build applies the imported artifact map and copies fonts when present', async () => {
  const workspace = await makeWorkspace();
  const codeRoot = await makeCodeRoot({ fonts: true });
  const outDir = path.join(await dir('static'), 'site');
  const mapPath = path.join(await dir('map'), 'map.json');
  await writeFile(mapPath, JSON.stringify({
    'reports/005-hosted.md': 'https://cdn.example.test/reports/005-hosted.md',
    'reports/001-fictional-labs.md': 'https://cdn.example.test/reports/001-fictional-labs.md',
    'reports/gone.md': '/reports/gone.md',
  }));
  const { payload } = await buildStaticDashboard({ rootPath: workspace, codeRoot, outDir, artifactMapPath: mapPath, log: () => {} });
  assert.equal(payload.apps.find(app => app.company === 'Hosted Only').reportUrl, 'https://cdn.example.test/reports/005-hosted.md');
  assert.equal(payload.apps.find(app => app.company === 'Fictional Labs').reportUrl, 'https://cdn.example.test/reports/001-fictional-labs.md');
  assert.ok(!existsSync(path.join(outDir, 'reports', '001-fictional-labs.md')), 'remote mapping overrides an existing local artifact');
  assert.ok(!existsSync(path.join(outDir, 'reports', 'gone.md')), 'unindexed local entries are never copied');
  assert.ok(existsSync(path.join(outDir, 'assets', 'fonts', 'iosevka.woff2')));
  const css = await readFile(path.join(outDir, 'assets', 'terminal.css'), 'utf8');
  assert.match(css, /@font-face/);
  assert.match(css, /\/assets\/fonts\/iosevka\.woff2/);
  assert.doesNotMatch(css, /\/file\/fonts\//);
});

// Regression: the static build copied every fonts/ entry with fs.copyFile, which
// follows symlinks into the public /assets/fonts/. Only real font files inside
// fonts/ are published, and each stylesheet keeps exactly the sources that were.
test('static build publishes only real font files and filters each source against them', async (t) => {
  const workspace = await makeWorkspace();
  const css = `@font-face { font-family: "Kept"; src: url("/file/fonts/kept.woff2") format("woff2"); }
@font-face { font-family: "Mixed"; src: url("/file/fonts/absent.woff2") format("woff2"), url("https://fonts.example.test/mixed.woff2") format("woff2"); }
@font-face { font-family: "Leak"; src: url("/file/fonts/leak.woff2") format("woff2"); }
@font-face { font-family: "Remote"; src: url("https://fonts.example.test/remote.woff2") format("woff2"); }
body { font-family: "Kept", monospace; }
`;
  const outside = path.join(await dir('outside'), 'secret.woff2');
  await writeFile(outside, 'not a published font');

  const codeRoot = await makeCodeRoot();
  await write(codeRoot, { 'dashboard-web/terminal.css': css, 'fonts/kept.woff2': 'font-bytes', 'fonts/notes.txt': 'not a font', 'fonts/nested/inner.woff2': 'nested' });
  if (!await optionalSymlink(t, outside, path.join(codeRoot, 'fonts', 'leak.woff2'))) return;
  const outDir = path.join(await dir('static'), 'site');
  await buildStaticDashboard({ rootPath: workspace, codeRoot, outDir, log: () => {} });
  assert.deepEqual(await readdir(path.join(outDir, 'assets', 'fonts')), ['kept.woff2']);
  const published = await readFile(path.join(outDir, 'assets', 'terminal.css'), 'utf8');
  assert.match(published, /"Kept"; src: url\("\/assets\/fonts\/kept\.woff2"\) format\("woff2"\);/);
  assert.match(published, /"Mixed"; src: url\("https:\/\/fonts\.example\.test\/mixed\.woff2"\) format\("woff2"\);/, 'the absent local source goes, the remote one stays');
  assert.doesNotMatch(published, /leak|absent/, 'a symlinked font is neither copied nor referenced');
  assert.match(published, /"Remote"; src: url\("https:\/\/fonts\.example\.test\/remote\.woff2"\)/);

  // An empty fonts/ directory publishes no fonts and keeps the remote-only faces.
  const empty = await makeCodeRoot();
  await write(empty, { 'dashboard-web/terminal.css': css });
  await mkdir(path.join(empty, 'fonts'));
  const emptyOut = path.join(await dir('static'), 'site');
  await buildStaticDashboard({ rootPath: workspace, codeRoot: empty, outDir: emptyOut, log: () => {} });
  assert.ok(!existsSync(path.join(emptyOut, 'assets', 'fonts')));
  const emptyCss = await readFile(path.join(emptyOut, 'assets', 'terminal.css'), 'utf8');
  assert.doesNotMatch(emptyCss, /font-family: "(?:Kept|Leak)";/);
  assert.match(emptyCss, /"Mixed"; src: url\("https:\/\/fonts\.example\.test\/mixed\.woff2"\)/);
  assert.match(emptyCss, /"Remote"/);

  // A symlinked fonts directory is skipped entirely.
  const linked = await makeCodeRoot();
  await write(linked, { 'dashboard-web/terminal.css': css });
  await optionalSymlink(t, path.dirname(outside), path.join(linked, 'fonts'), 'dir');
  const linkedOut = path.join(await dir('static'), 'site');
  await buildStaticDashboard({ rootPath: workspace, codeRoot: linked, outDir: linkedOut, log: () => {} });
  assert.ok(!existsSync(path.join(linkedOut, 'assets', 'fonts')));
});

test('static build refuses output directories that would delete the workspace or code', async () => {
  const workspace = await makeWorkspace(path.join(await dir('parent'), 'workspace'));
  const codeRoot = await makeCodeRoot();
  for (const outDir of [
    workspace, codeRoot, homedir(), path.parse(workspace).root, path.dirname(workspace), path.dirname(codeRoot),
    path.join(workspace, 'data'), path.join(workspace, 'output', 'nested'), path.join(codeRoot, 'dashboard-web'),
  ]) {
    await assert.rejects(buildStaticDashboard({ rootPath: workspace, codeRoot, outDir, log: () => {} }), /Refusing to use dangerous output dir/, outDir);
  }
  assert.ok(existsSync(path.join(workspace, 'data', 'applications.md')), 'the workspace survives');
});

test('static build rejects invalid artifact map keys and preserves previous output', async () => {
  const workspace = await makeWorkspace();
  const codeRoot = await makeCodeRoot();
  const folder = await dir('map-validation');
  const mapPath = path.join(folder, 'map.json');
  const outDir = path.join(folder, 'site');
  const options = { rootPath: workspace, codeRoot, outDir, log: () => {} };
  await buildStaticDashboard(options);
  const previous = await readFile(path.join(outDir, 'dashboard-data.json'), 'utf8');
  for (const key of ['reports/../cv.md', 'output/nested/../../cv.md', 'reports/./file.md',
    '/reports/001-fictional-labs.md', 'C:/reports/example.md', 'reports//file.md',
    'reports\\..\\cv.md', 'config/profile.yml']) {
    await writeFile(mapPath, JSON.stringify({ [key]: 'https://cdn.example.test/report.md' }));
    await assert.rejects(buildStaticDashboard({ ...options, artifactMapPath: mapPath }), /Invalid artifact map path/, key);
    assert.equal(await readFile(path.join(outDir, 'dashboard-data.json'), 'utf8'), previous);
  }
});

test('static build copies neither symlinked files nor files from a redirected artifact root', async t => {
  const workspace = await makeWorkspace();
  const codeRoot = await makeCodeRoot();
  const folder = await dir('artifact-symlinks');
  const outDir = path.join(folder, 'site');
  const mapPath = path.join(folder, 'map.json');
  await write(folder, {
    'outside.md': '**TL;DR:** private content',
    'outside-output/Fictional Labs Platform Engineer CV.pdf': '%PDF-1.4 private',
  });
  const linked = await optionalSymlink(t, path.join(folder, 'outside.md'), path.join(workspace, 'reports', '005-hosted.md'));
  await rm(path.join(workspace, 'output'), { recursive: true });
  await optionalSymlink(t, path.join(folder, 'outside-output'), path.join(workspace, 'output'), 'junction');
  await writeFile(mapPath, JSON.stringify({ 'reports/005-hosted.md': '/reports/005-hosted.md' }));
  const { payload } = await buildStaticDashboard({ rootPath: workspace, codeRoot, outDir, artifactMapPath: mapPath, log: () => {} });
  assert.equal(payload.apps.find(app => app.company === 'Hosted Only').reportUrl, null);
  assert.ok(!existsSync(path.join(outDir, 'reports', '005-hosted.md')));
  assert.ok(!existsSync(path.join(outDir, 'output', 'Fictional Labs Platform Engineer CV.pdf')));
  if (linked) assert.doesNotMatch(JSON.stringify(payload), /private content/);
});

test('static build preserves unrelated directories and keeps the previous build when inputs fail', async t => {
  const workspace = await makeWorkspace();
  const codeRoot = await makeCodeRoot();
  const folder = await dir('protected-output');
  const outDir = path.join(folder, 'site');
  const options = { rootPath: workspace, codeRoot, log: () => {} };
  const build = target => buildStaticDashboard({ ...options, outDir: target });
  const userDir = path.join(folder, 'user-files');
  const sourceDir = path.join(codeRoot, 'lib');
  await write(userDir, { 'keep.txt': 'user data' });
  await write(sourceDir, { 'index.html': 'source', 'dashboard-data.json': '{}', 'keep.txt': 'source' });
  await assert.rejects(build(userDir), /Refusing to replace a directory without generated output/);
  await assert.rejects(build(sourceDir), /Refusing to use dangerous output dir/);
  const alias = path.join(folder, 'checkout-alias');
  if (await optionalSymlink(t, codeRoot, alias, 'junction')) {
    await assert.rejects(build(path.join(alias, 'lib')), /Refusing to use dangerous output dir/);
    await assert.rejects(build(path.join(alias, 'tests', 'new-output')), /Refusing to use dangerous output dir/);
  }
  assert.equal(await readFile(path.join(userDir, 'keep.txt'), 'utf8'), 'user data');
  assert.equal(await readFile(path.join(sourceDir, 'keep.txt'), 'utf8'), 'source');
  await build(outDir);
  const previous = await readFile(path.join(outDir, 'dashboard-data.json'), 'utf8');
  await rm(path.join(codeRoot, 'dashboard-web', 'app.js'));
  await assert.rejects(build(outDir), /ENOENT/);
  assert.equal(await readFile(path.join(outDir, 'dashboard-data.json'), 'utf8'), previous);
  assert.ok(existsSync(path.join(outDir, 'assets', 'app.js')));
});

test('static build CLI builds, prints help and exits 2 on a refused directory', async () => {
  const workspace = await makeWorkspace();
  const codeRoot = await makeCodeRoot();
  const outDir = path.join(await dir('static-cli'), 'site');
  const mapPath = path.join(await dir('map'), 'map.json');
  await writeFile(mapPath, '{}');
  const built = await runNode([script('build-dashboard-static.mjs'), '--path', workspace, '--code-root', codeRoot, '--out', outDir, '--artifact-map', mapPath]);
  assert.equal(built.code, 0, built.stderr);
  assert.match(built.stdout, /Built static dashboard in/);
  assert.ok(existsSync(path.join(outDir, 'dashboard-data.json')));

  const defaulted = await runNode([script('build-dashboard-static.mjs'), '--code-root', codeRoot], { cwd: workspace });
  assert.equal(defaulted.code, 0, defaulted.stderr);
  assert.ok(existsSync(path.join(workspace, 'dashboard-static', 'index.html')));

  const refused = await runNode([script('build-dashboard-static.mjs'), '--path', workspace, '--code-root', codeRoot, '--out', workspace]);
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /Refusing to use dangerous output dir/);

  const help = await runNode([script('build-dashboard-static.mjs'), 'x', '--flag', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: node dashboard\/node\/build-dashboard-static\.mjs/);
});

// ── Publishing ────────────────────────────────────────────────────────────────

const fakeEnv = (mode = 'ok') => ({ VERCEL_CLI: fakeCli, FAKE_VERCEL_LOG: fakeLog, FAKE_VERCEL_PIDS: fakePids, FAKE_VERCEL_MODE: mode, PLAINHAND_AUTO_PUBLISH: '1', CAREER_OPS_AUTO_PUBLISH: '' });
for (const [key, value] of Object.entries(fakeEnv())) setEnv(key, value);
setEnv('VERCEL_SCOPE', undefined);
setEnv('VERCEL_PROJECT', undefined);


async function quietly(fn) {
  const original = { log: console.log, warn: console.warn };
  const lines = [];
  console.log = (...args) => lines.push(args.join(' '));
  console.warn = (...args) => lines.push(args.join(' '));
  try { return { value: await fn(), lines }; } finally { Object.assign(console, original); }
}

test('auto-publish skips on dry runs and when disabled, through either variable', async () => {
  const workspace = await makeWorkspace();
  assert.equal((await quietly(() => autoPublishDashboard({ dryRun: true, root: workspace }))).value, false);
  for (const [name, value] of [['PLAINHAND_AUTO_PUBLISH', '0'], ['PLAINHAND_AUTO_PUBLISH', ' Off '], ['CAREER_OPS_AUTO_PUBLISH', 'false']]) {
    const previous = { PLAINHAND_AUTO_PUBLISH: process.env.PLAINHAND_AUTO_PUBLISH, CAREER_OPS_AUTO_PUBLISH: process.env.CAREER_OPS_AUTO_PUBLISH };
    setEnv('PLAINHAND_AUTO_PUBLISH', undefined);
    setEnv('CAREER_OPS_AUTO_PUBLISH', undefined);
    setEnv(name, value);
    try {
      const { value: published, lines } = await quietly(() => autoPublishDashboard({ root: workspace }));
      assert.equal(published, false, `${name}=${value}`);
      assert.match(lines.join('\n'), /skipped \(PLAINHAND_AUTO_PUBLISH=0\)/);
    } finally {
      for (const [key, before] of Object.entries(previous)) setEnv(key, before);
    }
  }
});

test('auto-publish reports a failed publish, and throws in strict mode', async () => {
  const workspace = await makeWorkspace();
  setEnv('FAKE_VERCEL_MODE', 'logged-out');
  try {
    const { value, lines } = await quietly(() => autoPublishDashboard({ root: workspace, reason: 'test', changedPaths: ['data/applications.md'] }));
    assert.equal(value, false);
    assert.match(lines.join('\n'), /Publishing dashboard: test \[data\/applications\.md\]/);
    assert.match(lines.join('\n'), /Dashboard publish failed: Connect your Vercel account first/);
    await assert.rejects(quietly(() => autoPublishDashboard({ root: workspace, strict: true })), /Dashboard publish failed: Connect your Vercel account/);
  } finally {
    setEnv('FAKE_VERCEL_MODE', 'ok');
  }
});

test('a fake deployment that never starts is recorded at spawn, killed and reaped', async () => {
  const site = await dir('stalled-site');
  const before = (await fakeServerPids()).length;
  const run = await runNode([fakeCli, 'deploy', site], { env: { FAKE_VERCEL_MODE: 'stall', FAKE_VERCEL_START_TRIES: '8' } });
  assert.equal(run.code, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /fake deployment did not start/);
  const pids = await fakeServerPids();
  assert.equal(pids.length, before + 1, 'the server pid was recorded before it could listen');
  assert.equal(alive(pids.at(-1)), false, 'the stalled server was killed and reaped before the CLI failed');
});

test('auto-publish deploys through the real middleware and verifies signed-in data', async () => {
  const workspace = await makeWorkspace();
  const { value, lines } = await quietly(() => autoPublishDashboard({ root: workspace, reason: 'synthetic publish' }));
  assert.equal(value, true, lines.join('\n'));
  assert.match(lines.join('\n'), /Published http:\/\/127\.0\.0\.1:\d+ \(6 applications\)\./);
  const deploy = (await readFile(fakeLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(args => args[0] === 'deploy').at(-1);
  assert.equal(deploy[1], path.join(workspace, 'dashboard-static'));
  assert.ok(deploy.some(arg => arg.startsWith('DASHBOARD_PASSWORD=')));
});

test('shouldPublishForReport and shouldPublishForOutput follow the workspace tracker', async () => {
  const workspace = await makeWorkspace();
  await write(workspace, {
    'batch/tracker-additions/001.tsv': '7\t2026-05-07\tAddition Co\tRole\tApplied\t4/5\t-\t[7](reports/007-addition.md)\n',
    'batch/tracker-additions/notes.txt': 'reports/008-not-a-tsv.md',
    'batch/tracker-additions/002.tsv': 'plain mention of reports/009-plain.md\n',
  });
  // Regression: the tracker writes ../reports/... links, which never matched.
  assert.equal(shouldPublishForReport('reports/001-fictional-labs.md', { root: workspace }), true);
  assert.equal(shouldPublishForReport(path.join(workspace, 'reports', '002-example-corp.md'), { root: workspace }), true);
  assert.equal(shouldPublishForReport('reports/007-addition.md', { root: workspace }), true);
  assert.equal(shouldPublishForReport('reports/009-plain.md', { root: workspace }), true);
  assert.equal(shouldPublishForReport('reports/008-not-a-tsv.md', { root: workspace }), false);
  assert.equal(shouldPublishForReport('reports/999-unlinked.md', { root: workspace }), false);
  assert.equal(shouldPublishForReport('output/x.pdf', { root: workspace }), false);
  assert.equal(shouldPublishForReport('../reports/001-fictional-labs.md', { root: workspace }), false);
  assert.equal(shouldPublishForReport('', { root: workspace }), false);

  const bare = await dir('bare');
  await write(bare, { 'data/applications.md': '| 1 | [1](reports/001.md) |\n' });
  assert.equal(shouldPublishForReport('reports/001.md', { root: bare }), true, 'legacy root-relative links still match');
  assert.equal(shouldPublishForReport('reports/002.md', { root: bare }), false, 'no tracker-additions directory');
  assert.equal(shouldPublishForReport('reports/002.md', { root: await dir('empty') }), false, 'no tracker at all');

  assert.equal(shouldPublishForOutput('output/cv.pdf', { root: workspace }), true);
  assert.equal(shouldPublishForOutput(path.join(workspace, 'output', 'cv.pdf'), { root: workspace }), true);
  assert.equal(shouldPublishForOutput('reports/x.md', { root: workspace }), false);
  assert.equal(shouldPublishForOutput(null, { root: workspace }), false);
  // Defaults to the checkout root; a path outside it never publishes.
  assert.equal(shouldPublishForOutput(path.join(scratch, 'output', 'x.pdf')), false);
  assert.equal(shouldPublishForOutput('output/x.pdf'), true);
});

test('auto-publish CLI parses its flags and exits non-zero on a strict failure', async () => {
  const workspace = await makeWorkspace();
  const dry = await runNode([script('dashboard-auto-publish.mjs'), '--dry-run', '--reason', 'r', '--changed', 'a', '--root', workspace]);
  assert.equal(dry.code, 0, dry.stderr);
  assert.match(dry.stdout, /skipped \(dry-run\)/);

  const unknown = await runNode([script('dashboard-auto-publish.mjs'), '--bogus']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /Unknown arg: --bogus/);

  const strict = await runNode([script('dashboard-auto-publish.mjs'), '--strict', '--root', workspace], { env: { ...fakeEnv(), PLAINHAND_AUTO_PUBLISH: '0' } });
  assert.equal(strict.code, 1);

  const failing = await runNode([script('dashboard-auto-publish.mjs'), '--strict', '--root', workspace], { env: fakeEnv('logged-out') });
  assert.notEqual(failing.code, 0);
  assert.match(failing.stderr, /Dashboard publish failed/);

  const published = await runNode([script('dashboard-auto-publish.mjs'), '--root', workspace, '--reason', 'cli publish'], { env: fakeEnv() });
  assert.equal(published.code, 0, published.stderr);
  assert.match(published.stdout, /Published http:\/\/127\.0\.0\.1:\d+/);
});

test('publish watcher publishes once per change and records a marker in the workspace', async () => {
  const workspace = await makeWorkspace();
  const watcher = (args, env = fakeEnv()) => runNode([script('dashboard-publish-watcher.mjs'), '--root', workspace, ...args], { env });
  const marker = path.join(workspace, '.dashboard-last-publish.json');
  const lock = path.join(workspace, '.dashboard-publish.lock');

  const firstDry = await watcher(['--dry-run']);
  assert.equal(firstDry.code, 0, firstDry.stderr);
  assert.match(firstDry.stdout, /Would publish: no publish marker found \(first run\)/);
  assert.ok(!existsSync(lock), 'the lock is released on exit');
  assert.match((await watcher(['--dry-run', '--force'])).stdout, /Would publish: forced publish/);

  const disabled = await watcher([], { ...fakeEnv(), PLAINHAND_AUTO_PUBLISH: '0' });
  assert.equal(disabled.code, 1);
  assert.match(disabled.stderr, /will retry on next run/);
  assert.ok(!existsSync(marker), 'no marker without a publish');

  const published = await watcher([]);
  assert.equal(published.code, 0, published.stdout + published.stderr);
  assert.match(published.stdout, /Publish marker updated/);
  const saved = JSON.parse(await readFile(marker, 'utf8'));
  assert.match(saved.hash, /^[a-f0-9]{64}$/);
  assert.equal(saved.reason, 'no publish marker found (first run)');
  assert.ok(!existsSync(path.join(ROOT, '.dashboard-publish.lock')), 'nothing is written to the checkout');

  assert.match((await watcher([])).stdout, /Dashboard up to date/);
  await write(workspace, { 'reports/010-new.md': 'new report' });
  assert.match((await watcher(['--dry-run'])).stdout, /Would publish: data changed since last publish/);
  await writeFile(marker, 'not json');
  assert.match((await watcher(['--dry-run'])).stdout, /no publish marker found/);
});

test('publish watcher honours a fresh lock, takes over a stale one and rejects unknown flags', async () => {
  const workspace = await makeWorkspace();
  const lock = path.join(workspace, '.dashboard-publish.lock');
  await writeFile(lock, '99999 other run\n');
  const busy = await runNode([script('dashboard-publish-watcher.mjs'), '--root', workspace, '--dry-run'], { env: fakeEnv() });
  assert.equal(busy.code, 0);
  assert.match(busy.stdout, /Another publish is in progress/);
  assert.equal(await readFile(lock, 'utf8'), '99999 other run\n', 'another run\'s lock is left alone');

  const old = new Date(Date.now() - 31 * 60 * 1000);
  await utimes(lock, old, old);
  const deadProcess = await runNode(['-p', 'process.pid']);
  assert.equal(deadProcess.code, 0);
  const orphanedReaper = `${lock}.reap`;
  const deadToken = `${deadProcess.stdout.trim()}-3212a7aa-c27d-4be0-b2ef-24f210a0d650`;
  await write(orphanedReaper, { [deadToken]: '' });
  const takeover = await runNode([script('dashboard-publish-watcher.mjs'), '--root', workspace, '--dry-run'], { env: fakeEnv() });
  assert.equal(takeover.code, 0, takeover.stderr);
  assert.match(takeover.stdout, /Would publish/);
  assert.ok(!existsSync(lock), 'the stale lock is replaced and released');
  assert.ok(!existsSync(orphanedReaper), 'a guard left by a crashed reaper is also cleared');

  const unknown = await runNode([script('dashboard-publish-watcher.mjs'), '--root', workspace, '--bogus']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /Unknown arg\(s\): --bogus/);
});

test('publish watcher serializes stale-lock recovery and preserves a successor lock', async () => {
  const workspace = await makeWorkspace();
  const lock = path.join(workspace, '.dashboard-publish.lock');
  const fixture = await dir('lock-race');
  const preloader = path.join(fixture, 'hold.cjs');
  const ready = path.join(fixture, 'ready');
  const resume = path.join(fixture, 'resume');
  const successor = { pid: process.pid, owner: 'successor', startedAt: new Date().toISOString() };
  await writeFile(lock, '99999 stale publisher\n');
  const old = new Date(Date.now() - 31 * 60 * 1000);
  await utimes(lock, old, old);
  await writeFile(preloader, `
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = (source, target) => {
      if (source === ${JSON.stringify(lock)}) {
        fs.writeFileSync(${JSON.stringify(ready)}, '');
        const deadline = Date.now() + 8000;
        while (!fs.existsSync(${JSON.stringify(resume)})) {
          if (Date.now() >= deadline) throw new Error('test lock was never released');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
      }
      return rename(source, target);
    };
    require('node:module').syncBuiltinESMExports();
    process.on('exit', () => {
      const lock = ${JSON.stringify(lock)};
      const acquired = JSON.parse(fs.readFileSync(lock, 'utf8'));
      if (acquired.pid !== process.pid || !acquired.owner || !acquired.startedAt) throw new Error('missing ownership record');
      fs.writeFileSync(lock, ${JSON.stringify(JSON.stringify(successor))});
    });
  `);
  const args = [script('dashboard-publish-watcher.mjs'), '--root', workspace, '--dry-run'];
  const first = runNode(['--require', preloader, ...args], { env: fakeEnv() });
  // Keep both contenders alive at the stale-lock decision, without timing
  // assumptions about loading the watcher's dependencies.
  let contender;
  try {
    for (let i = 0; i < 250 && !existsSync(ready); i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(existsSync(ready), 'first watcher reached stale-lock rename');
    contender = await runNode(args, { env: fakeEnv() });
  } finally {
    await writeFile(resume, '');
    const result = await first;
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Would publish/);
  }
  assert.equal(contender.code, 0, contender.stderr);
  assert.match(contender.stdout, /Another publish is in progress/);
  assert.deepEqual(JSON.parse(await readFile(lock, 'utf8')), successor);
  assert.ok(!(await readdir(workspace)).some(name => name.startsWith('.dashboard-publish.lock.reap')));
});

// ── Link audit ───────────────────────────────────────────────────────────────

test('link audit preparation batches reportable rows by status priority', async () => {
  const workspace = await makeWorkspace();
  const outDir = path.join(await dir('audit'), 'link-audit');
  await write(outDir, { 'keep-me.txt': 'not generated by the audit', 'batch-09.json': '[]', 'batch-09.results.json': '{}', 'manifest.json': '{}' });
  const prepared = await runNode([script('prepare-dashboard-link-audit.mjs'), '--path', workspace, '--out', outDir, '--agents', '2']);
  assert.equal(prepared.code, 0, prepared.stderr);
  assert.match(prepared.stdout, /Prepared 3 dashboard link\(s\) across 2 batch\(es\)/);

  const manifest = JSON.parse(await readFile(path.join(outDir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.filters.statuses, ['apply', 'applied', 'interview', 'responded', 'evaluated']);
  assert.equal(manifest.filters.totalApps, 6);
  assert.equal(manifest.filters.selectedRows, 3);
  assert.equal(manifest.batches.length, 2);
  const first = JSON.parse(await readFile(path.join(outDir, 'batch-01.json'), 'utf8'));
  assert.deepEqual(first.map(row => row.company), ['Fictional Labs', 'Example Corp'], 'applied first, then interview goes to batch 2, evaluated wraps to batch 1');
  assert.equal(first[0].verdict, 'Synthetic verdict for Fictional Labs');
  assert.match(await readFile(path.join(outDir, 'batch-01.prompt.md'), 'utf8'), /Scope: 2 dashboard links/);
  assert.equal(await readFile(path.join(outDir, 'batch-02.urls.txt'), 'utf8'), 'https://jobs.example.test/thin\n');
  assert.deepEqual(manifest.batches[1].statuses, { interview: 1 });

  // Regression: --out was deleted recursively; unrelated files must survive.
  assert.equal(await readFile(path.join(outDir, 'keep-me.txt'), 'utf8'), 'not generated by the audit');
  assert.ok(!existsSync(path.join(outDir, 'batch-09.json')) && !existsSync(path.join(outDir, 'batch-09.results.json')), 'stale batches are cleared');

  const all = await runNode([script('prepare-dashboard-link-audit.mjs'), '--path', workspace, '--out', outDir, '--statuses', 'all', '--agents', '0']);
  assert.match(all.stdout, /Prepared 4 dashboard link\(s\) across 3 batch\(es\)/, 'all statuses, default of 3 agents');
  const custom = await runNode([script('prepare-dashboard-link-audit.mjs'), '--path', workspace, '--out', outDir, '--statuses', ' SKIP, ,interview']);
  assert.match(custom.stdout, /Prepared 2 dashboard link\(s\)/);
  const defaulted = await runNode([script('prepare-dashboard-link-audit.mjs'), '--statuses', 'default'], { cwd: workspace });
  assert.equal(defaulted.code, 0, defaulted.stderr);
  assert.ok(existsSync(path.join(workspace, 'tmp', 'link-audit', 'manifest.json')));
  // Pointing --out at the workspace itself no longer deletes it.
  const self = await runNode([script('prepare-dashboard-link-audit.mjs'), '--path', workspace, '--out', workspace]);
  assert.equal(self.code, 0, self.stderr);
  assert.ok(existsSync(path.join(workspace, 'data', 'applications.md')), 'the tracker survives --out <workspace>');

  const help = await runNode([script('prepare-dashboard-link-audit.mjs'), 'x', '--flag', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: node dashboard\/node\/prepare-dashboard-link-audit\.mjs/);
});

async function startJobFixture() {
  const longText = 'This synthetic posting describes responsibilities, requirements and benefits in detail. '.repeat(12);
  const server = http.createServer((req, res) => {
    const pages = {
      '/active': [200, `<html><body><h1>Platform Engineer</h1><p>${longText}</p><button>Apply for this job</button><a href="#">Apply now</a><input type="submit" value="Go"></body></html>`],
      '/gone': [404, '<html><body>Not found</body></html>'],
      '/thin': [200, '<html><body><div id="root"></div></body></html>'],
      '/no-apply': [200, `<html><body><p>${longText}</p><a href="/">Home</a><button></button></body></html>`],
    };
    const [status, body] = pages[new URL(req.url, 'http://x').pathname] || [500, 'error'];
    res.writeHead(status, { 'content-type': 'text/html' });
    res.end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('link audit batch classifies loopback postings over HTTP', async () => {
  const base = await startJobFixture();
  const closed = await new Promise(resolve => { const probe = http.createServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
  const work = await dir('audit-batch');
  const batch = path.join(work, 'batch-01.json');
  await writeFile(batch, JSON.stringify([
    { id: 1, company: 'Active', statusId: 'applied', url: `${base}/active` },
    { id: 2, company: 'Gone', statusId: 'evaluated', url: `${base}/gone` },
    { id: 3, company: 'Thin', statusId: 'interview', url: `${base}/thin` },
    { id: 4, company: 'NoApply', statusId: 'evaluated', url: `${base}/no-apply` },
    { id: 5, company: 'Down', statusId: 'apply', url: `http://127.0.0.1:${closed}/x` },
  ]));
  const out = path.join(work, 'results', 'out.json');
  const run = await runNode([script('run-dashboard-link-audit-batch.mjs'), '--batch', batch, '--out', out, '--mode', 'http', '--throttle', '0']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /Wrote 5 result\(s\)/);
  const summary = JSON.parse(await readFile(out, 'utf8'));
  const byId = Object.fromEntries(summary.results.map(row => [row.id, row]));
  assert.equal(byId[1].result, 'active');
  assert.equal(byId[2].result, 'expired');
  assert.equal(byId[2].code, 'http_gone');
  assert.equal(byId[3].code, 'spa_unrendered', 'thin HTML is escalated to a browser check, not marked dead');
  assert.equal(byId[3].result, 'uncertain');
  assert.equal(byId[4].code, 'no_apply_control');
  assert.equal(byId[5].code, 'fetch_error');
  assert.equal(byId[5].actionable, true);
  assert.deepEqual(summary.counts, { active: 1, expired: 1, uncertain: 3, actionableEscalations: 2 });
  assert.equal(summary.mode, 'http');

  // Default output path next to the batch, with a throttle between rows.
  const single = path.join(work, 'single.json');
  await writeFile(single, JSON.stringify([{ id: 1, statusId: 'applied', url: `${base}/gone` }, { id: 2, statusId: 'applied', url: `${base}/gone` }]));
  const defaulted = await runNode([script('run-dashboard-link-audit-batch.mjs'), '--batch', single, '--throttle', '5', '--mode', 'unknown']);
  assert.equal(defaulted.code, 0, defaulted.stderr);
  assert.ok(existsSync(`${single}.results.json`));
});

// Browser mode refuses private and loopback hosts before navigating (the
// liveness SSRF guard), so a loopback posting is escalated, never fetched.
test('link audit batch browser mode launches headless and applies the private-host guard', async () => {
  const base = await startJobFixture();
  const work = await dir('audit-browser');
  const batch = path.join(work, 'batch.json');
  await writeFile(batch, JSON.stringify([{ id: 1, statusId: 'applied', url: `${base}/active` }, { id: 2, statusId: 'applied', url: `${base}/gone` }]));
  const run = await runNode([script('run-dashboard-link-audit-batch.mjs'), '--batch', batch, '--mode', 'browser', '--throttle', '0'], { timeout: 180_000 });
  assert.equal(run.code, 0, run.stderr);
  const summary = JSON.parse(await readFile(`${batch}.results.json`, 'utf8'));
  assert.equal(summary.mode, 'browser');
  assert.deepEqual(summary.results.map(row => [row.result, row.code]), [['uncertain', 'blocked_host'], ['uncertain', 'blocked_host']]);
  assert.equal(summary.counts.actionableEscalations, 2);
});

test('link audit batch validates its input', async () => {
  const missing = await runNode([script('run-dashboard-link-audit-batch.mjs')]);
  assert.equal(missing.code, 1);
  assert.match(missing.stdout, /Usage: node dashboard\/node\/run-dashboard-link-audit-batch\.mjs/);
  const help = await runNode([script('run-dashboard-link-audit-batch.mjs'), 'x', '--help']);
  assert.equal(help.code, 0);
  const work = await dir('audit-invalid');
  const notArray = path.join(work, 'batch.json');
  await writeFile(notArray, '{"rows": []}');
  const invalid = await runNode([script('run-dashboard-link-audit-batch.mjs'), '--batch', notArray, '--flag']);
  assert.notEqual(invalid.code, 0);
  assert.match(invalid.stderr, /Batch file must be a JSON array/);
  assert.deepEqual(await readdir(work), ['batch.json'], 'no results are written for an invalid batch');
});
