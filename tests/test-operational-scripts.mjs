// scripts/: release, packaging, cloud build checks, proofs and reports.
//
// Every run writes into a temporary directory (the scripts' --out/--root/
// --manifest options) and never into the checkout. Network-shaped steps use
// local stand-ins: a fake `npm` on PATH, a loopback HTTPS server with a
// throwaway self-signed certificate, and temporary git repositories. Model
// calls use the deterministic fixture agents the scripts already ship.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync, crc32 } from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = name => path.join(ROOT, 'scripts', name);
const scratch = await mkdtemp(path.join(tmpdir(), 'plainhand-scripts-'));
const cleanups = [];
test.after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {});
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
function runNode(args, { cwd = ROOT, env = {}, timeout = 300_000 } = {}) {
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
const git = (cwd, args) => execFileSync('git', ['-c', 'user.name=Synthetic Tester', '-c', 'user.email=tester@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// A directory with an executable named `npm` that answers from a scripted table.
// Each entry maps the joined argv to [exit code, stdout]; anything else exits 1.
async function fakeNpm(table, { log = null } = {}) {
  const bin = await dir('fake-npm');
  const file = path.join(bin, 'npm');
  await writeFile(file, `#!/usr/bin/env node
const table = ${JSON.stringify(table)};
const key = process.argv.slice(2).join(' ');
${log ? `require('node:fs').appendFileSync(${JSON.stringify(log)}, key + '\\n');` : ''}
const entry = table[key];
if (!entry) { console.error('unexpected npm ' + key); process.exit(1); }
if (entry[2] === 'link-node-modules') {
  const fs = require('node:fs');
  const source = ${JSON.stringify(path.join(ROOT, 'node_modules'))};
  try {
    fs.symlinkSync(source, 'node_modules', process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) throw error;
    fs.cpSync(source, 'node_modules', { recursive: true, dereference: true });
  }
}
console.log(entry[1]);
process.exit(entry[0]);
`);
  await chmod(file, 0o755);
  // The fake is CommonJS; give it a package.json so a "type": "module" never leaks in.
  await writeFile(path.join(bin, 'package.json'), '{"type":"commonjs"}');
  return { bin, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
}

function pngSize(buffer) {
  assert.equal(buffer.subarray(1, 4).toString(), 'PNG');
  return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
}

// ── release-check ─────────────────────────────────────────────────────────────

async function releaseRepo({ version = '1.2.3', notes = '# v1.2.3\n\n## Upgrading\n\nRun plainhand update.\n', tagNotes = 'v1.2.3' } = {}) {
  const repo = await dir('release-repo');
  git(repo, ['init', '--quiet']);
  await write(repo, { VERSION: `${version} # x-release-please-version\n`, ...(notes === null ? {} : { [`docs/releases/${tagNotes}.md`]: notes }) });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '--quiet', '-m', 'synthetic release']);
  return repo;
}

test('an app release can keep the installed extension version', async () => {
  const { preflight } = await import('../scripts/release-check.mjs');
  const repo = await releaseRepo();
  await write(repo, { 'extension/manifest.json': JSON.stringify({ version: '1.0.0' }) });
  git(repo, ['add', 'extension']);
  git(repo, ['commit', '-m', 'independent extension']);
  const check = () => preflight({ root: repo, tag: 'v1.2.3', version: '1.2.3' });
  assert.deepEqual(check().problems, []);
  await write(repo, { 'extension/manifest.json': JSON.stringify({ version: 'bad' }) });
  assert.match(check().problems.join(' '), /Invalid version/);
});

test('release-check preflight names every refusal', async () => {
  const { preflight, GATES } = await import('../scripts/release-check.mjs');
  assert.deepEqual(GATES.map(gate => gate.key), ['unit', 'ui', 'evaluation', 'simulation']);

  const repo = await releaseRepo();
  const ok = preflight({ root: repo, tag: 'v1.2.3', version: '1.2.3' });
  assert.equal(ok.ok, true, ok.problems.join('\n'));
  assert.equal(ok.notes, path.join(repo, 'docs', 'releases', 'v1.2.3.md'));

  assert.match(preflight({ root: repo, tag: 'v1.2.4', version: '1.2.3' }).problems.join('\n'), /VERSION is 1\.2\.3 but the tag is v1\.2\.4/);
  assert.match(preflight({ root: repo, tag: 'release-1', version: '1.2.3' }).problems.join('\n'), /must look like vX\.Y\.Z \(got release-1\)/);
  assert.match(preflight({ root: repo, tag: null, version: null }).problems.join('\n'), /VERSION is missing[\s\S]*got none/);
  assert.match(preflight({ root: repo, tag: 'v9.9.9', version: '9.9.9' }).problems.join('\n'), /Release notes are missing: docs\/releases\/v9\.9\.9\.md/);

  await writeFile(path.join(repo, 'dirty.txt'), 'uncommitted');
  assert.match(preflight({ root: repo, tag: 'v1.2.3', version: '1.2.3' }).problems.join('\n'), /uncommitted changes:\n\?\? dirty\.txt/);

  const plain = await dir('not-git');
  await write(plain, { 'docs/releases/v1.0.0.md': 'Upgrading' });
  assert.match(preflight({ root: plain, tag: 'v1.0.0', version: '1.0.0' }).problems.join('\n'), /not a git checkout/);
});

test('release-check CLI: dry run, gate failure and a full pass with a stand-in npm', async () => {
  const repo = await releaseRepo();
  const log = path.join(await dir('npm-log'), 'calls.txt');
  const passing = await fakeNpm({ 'run test:plainhand': [0, 'unit ok'], 'run test:plainhand-ui': [0, 'ui ok'], 'run benchmark:eval': [0, 'eval ok'], 'run benchmark:simulation': [0, 'sim ok'] }, { log });

  const dry = await runNode([script('release-check.mjs'), '--root', repo, '--dry-run', '--json'], { env: { PATH: passing.PATH } });
  assert.equal(dry.code, 0, dry.stderr);
  const summary = JSON.parse(dry.stdout.split('\n')[0]);
  assert.equal(summary.ok, true);
  assert.deepEqual(summary.gates, ['unit', 'ui', 'evaluation', 'simulation']);
  assert.match(dry.stdout, /Release v1\.2\.3 \(Plainhand 1\.2\.3\)/);
  assert.match(dry.stdout, /Dry run: preflight passed and no gate was run/);
  assert.doesNotMatch(dry.stdout, /no "Upgrading" section/);
  assert.ok(!existsSync(log), 'a dry run runs no gate');

  const full = await runNode([script('release-check.mjs'), '--root', repo, '--tag=v1.2.3'], { env: { PATH: passing.PATH } });
  assert.equal(full.code, 0, full.stderr);
  assert.match(full.stdout, /All 4 gates passed/);
  assert.match(full.stdout, /git tag -a v1\.2\.3 -m "Plainhand v1\.2\.3"/);
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), ['run test:plainhand', 'run test:plainhand-ui', 'run benchmark:eval', 'run benchmark:simulation']);

  const failing = await fakeNpm({ 'run test:plainhand': [0, 'unit ok'], 'run test:plainhand-ui': [0, 'ui ok'], 'run benchmark:eval': [3, 'eval failed'] });
  const stopped = await runNode([script('release-check.mjs'), '--root', repo, 'positional'], { env: { PATH: failing.PATH } });
  assert.equal(stopped.code, 1);
  assert.match(stopped.stderr, /stopped at the controlled evaluation gate\. Nothing was tagged or published/);
  assert.doesNotMatch(stopped.stdout, /simulation benchmark \(/, 'later gates are not run');

  const noUpgrade = await releaseRepo({ notes: '# v1.2.3\n\nChanges only.\n' });
  const warned = await runNode([script('release-check.mjs'), '--root', noUpgrade, '--dry-run'], { env: { PATH: passing.PATH } });
  assert.match(warned.stdout, /no "Upgrading" section/);

  const refused = await runNode([script('release-check.mjs'), '--root', repo, '--tag', 'v2.0.0', '--json']);
  assert.equal(refused.code, 1);
  assert.equal(JSON.parse(refused.stdout).ok, false);
  assert.match(refused.stderr, /Release check refused:[\s\S]*VERSION is 1\.2\.3 but the tag is v2\.0\.0/);

  const missingVersion = await dir('no-version');
  const noVersion = await runNode([script('release-check.mjs'), '--root', missingVersion]);
  assert.equal(noVersion.code, 1);
  assert.match(noVersion.stderr, /VERSION is missing or empty/);
});

// ── baseline-manifest ────────────────────────────────────────────────────────

test('baseline-manifest writes, verifies and detects changed hashes and scenario ids', async () => {
  const work = await dir('baseline');
  const manifest = path.join(work, 'nested', 'BASELINE-MANIFEST.json');
  const written = await runNode([script('baseline-manifest.mjs'), '--write', '--manifest', manifest]);
  assert.equal(written.code, 0, written.stderr);
  assert.match(written.stdout, /scenarios, 24 hashed files\./);
  const frozen = JSON.parse(await readFile(manifest, 'utf8'));
  assert.equal(frozen.version, 4);
  assert.equal(Object.keys(frozen.files).length, 24);
  assert.equal(frozen.scenarios.count, frozen.scenarios.ids.length);
  assert.match(frozen.judge.promptSha256.RUBRIC, /^[a-f0-9]{64}$/);

  const clean = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim() === '';
  const check = await runNode([script('baseline-manifest.mjs'), '--check', '--manifest', manifest]);
  if (clean) {
    assert.equal(check.code, 0, check.stderr);
    assert.match(check.stdout, /matches the tree; working tree clean/);
  } else {
    assert.equal(check.code, 1);
    assert.equal(check.stderr.trim(), 'Baseline invalid:  working tree dirty');
  }

  frozen.files['plainhand/store.mjs'] = '0'.repeat(64);
  frozen.scenarios.idsSha256 = 'changed';
  await writeFile(manifest, JSON.stringify(frozen));
  const changed = await runNode([script('baseline-manifest.mjs'), '--check', '--manifest', manifest]);
  assert.equal(changed.code, 1);
  assert.match(changed.stderr, /changed plainhand\/store\.mjs scenario ids changed/);

  const usage = await runNode([script('baseline-manifest.mjs')]);
  assert.equal(usage.code, 0);
  assert.match(usage.stdout, /Usage: node scripts\/baseline-manifest\.mjs --write \| --check/);
});

// ── extension build and packaging ─────────────────────────────────────────────

test('build-extension wraps the shared helpers into a classic script', async () => {
  const { buildVendor, VENDOR_FILE } = await import('../scripts/build-extension.mjs');
  assert.equal(VENDOR_FILE, path.join(ROOT, 'extension', 'vendor', 'plainhand-vendor.js'));
  const vendor = await buildVendor();
  assert.doesNotMatch(vendor, /^\s*(?:import|export)\s/m, 'no module syntax survives');
  // The copy runs as a classic script and exposes exactly the helpers the content script uses.
  const sandbox = {};
  new Function('globalThis', vendor)(sandbox);
  assert.deepEqual(Object.keys(sandbox.__plainhandVendor).sort(), ['extractForm', 'factsOf', 'isResumeLabel', 'isSensitiveLabel', 'isSubmitControl', 'pickComboboxOption']);
  assert.equal(sandbox.__plainhandVendor.isSensitiveLabel('Are you authorized to work in the US?'), true);
  assert.equal(Object.isFrozen(sandbox.__plainhandVendor), true);
  new Function('globalThis', vendor)(sandbox); // a second injection is a no-op

  const out = path.join(await dir('vendor'), 'deep', 'vendor.js');
  const wrote = await runNode([script('build-extension.mjs'), '--out', out]);
  assert.equal(wrote.code, 0, wrote.stderr);
  assert.equal(await readFile(out, 'utf8'), vendor);
  const upToDate = await runNode([script('build-extension.mjs'), '--check', '--out', out]);
  assert.equal(upToDate.code, 0);
  assert.match(upToDate.stdout, /up to date/);
  // A CRLF checkout (Windows core.autocrlf) of an up-to-date copy still passes.
  await writeFile(out, vendor.replace(/\n/g, '\r\n'));
  const crlf = await runNode([script('build-extension.mjs'), '--check', '--out', out]);
  assert.equal(crlf.code, 0, crlf.stderr);
  assert.match(crlf.stdout, /up to date/);
  await writeFile(out, vendor + '\n// edited');
  const stale = await runNode([script('build-extension.mjs'), '--check', '--out', out]);
  assert.equal(stale.code, 1);
  assert.match(stale.stderr, /is out of date/);
  const missing = await runNode([script('build-extension.mjs'), '--check', '--out', path.join(path.dirname(out), 'none.js')]);
  assert.equal(missing.code, 1);
});

// Minimal ZIP reader: walks the central directory and inflates every entry.
function readZip(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'end of central directory');
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const entries = {};
  for (let i = 0; i < count; i++) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
    const crc = buffer.readUInt32LE(offset + 16), packed = buffer.readUInt32LE(offset + 20), size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28), local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    assert.equal(buffer.readUInt32LE(local), 0x04034b50, name);
    const dataStart = local + 30 + buffer.readUInt16LE(local + 26);
    const data = inflateRawSync(buffer.subarray(dataStart, dataStart + packed));
    assert.equal(data.length, size, name);
    assert.equal(crc32(data), crc, name);
    entries[name] = data;
    offset += 46 + nameLength;
  }
  return entries;
}

async function extensionCopy() {
  const source = path.join(await dir('extension'), 'extension');
  await cp(path.join(ROOT, 'extension'), source, { recursive: true });
  // Regenerate the vendor copy in the scratch folder so packaging sees a fresh one.
  const built = await runNode([script('build-extension.mjs'), '--out', path.join(source, 'vendor', 'plainhand-vendor.js')]);
  assert.equal(built.code, 0, built.stderr);
  await writeFile(path.join(source, '.DS_Store'), 'hidden');
  return source;
}

test('package-extension writes a reproducible store zip from a fresh vendor copy', async () => {
  const source = await extensionCopy();
  const manifest = JSON.parse(await readFile(path.join(source, 'manifest.json'), 'utf8'));
  const outDir = await dir('dist');
  const packed = await runNode([script('package-extension.mjs'), '--source', source, '--out', outDir]);
  assert.equal(packed.code, 0, packed.stderr);
  const zipPath = path.join(outDir, `plainhand-extension-${manifest.version}.zip`);
  const zip = await readFile(zipPath);
  const entries = readZip(zip);
  assert.ok(entries['manifest.json'], 'manifest.json sits at the zip root');
  assert.deepEqual(JSON.parse(entries['manifest.json']), manifest);
  assert.ok(entries['vendor/plainhand-vendor.js']);
  for (const skipped of ['README.md', 'icon.svg', '.DS_Store']) assert.ok(!Object.keys(entries).some(name => name.endsWith(skipped)), skipped);
  assert.match(packed.stdout, new RegExp(`\\(${Object.keys(entries).length} files\\)`));

  const again = await runNode([script('package-extension.mjs'), '--source', source, '--out', outDir]);
  assert.equal(again.code, 0);
  assert.ok((await readFile(zipPath)).equals(zip), 'fixed timestamps make the zip reproducible');
});

test('package-extension refuses a stale vendor copy', async () => {
  const source = await extensionCopy();
  await writeFile(path.join(source, 'vendor', 'plainhand-vendor.js'), '// stale\n');
  const outDir = await dir('dist-stale');
  const refused = await runNode([script('package-extension.mjs'), '--source', source, '--out', outDir]);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /out of date/);
  assert.deepEqual(await readdir(outDir), []);
});

test('extension-store-assets renders the listing images from the real popup', async () => {
  const out = path.join(await dir('store'), 'store');
  const rendered = await runNode([script('extension-store-assets.mjs'), '--out', out], { timeout: 180_000 });
  assert.equal(rendered.code, 0, rendered.stderr);
  assert.deepEqual(pngSize(await readFile(path.join(out, 'screenshot-1.png'))), [1280, 800]);
  assert.deepEqual(pngSize(await readFile(path.join(out, 'promo-small.png'))), [440, 280]);
});

test('generate-pwa-icons renders every icon at its size', async () => {
  const outRoot = await dir('icons');
  const rendered = await runNode([script('generate-pwa-icons.mjs'), '--out-root', outRoot], { timeout: 180_000 });
  assert.equal(rendered.code, 0, rendered.stderr);
  const sizes = {
    'plainhand/web/icons/icon-192.png': 192, 'plainhand/web/icons/icon-512.png': 512,
    'plainhand/web/icons/icon-maskable-192.png': 192, 'plainhand/web/icons/icon-maskable-512.png': 512, 'plainhand/web/apple-touch-icon.png': 180,
    'dashboard-web/icons/icon-192.png': 192, 'dashboard-web/icons/icon-512.png': 512,
    'dashboard-web/icons/icon-maskable-192.png': 192, 'dashboard-web/icons/icon-maskable-512.png': 512, 'dashboard-web/apple-touch-icon.png': 180,
  };
  for (const [rel, size] of Object.entries(sizes)) assert.deepEqual(pngSize(await readFile(path.join(outRoot, rel))), [size, size], rel);
  assert.equal(rendered.stdout.trim().split('\n').length, 10);
});

// ── cloud build checks ────────────────────────────────────────────────────────

test('cloud/render-smoke renders both synthetic PDFs with cold and warm Chromium', async () => {
  const tmp = await dir('cloud-chromium');
  const result = await runNode([script('cloud/render-smoke.mjs')], {
    env: { VERCEL: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp },
  });
  assert.equal(result.code, 0, result.stderr);
  const runs = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(runs.map(run => run.phase), ['cold', 'warm']);
  for (const run of runs) {
    assert.equal(run.pdfBytes.length, 2);
    for (const bytes of run.pdfBytes) assert.ok(bytes > 5, `${run.phase}: ${bytes} bytes`);
  }
});

test('cloud/check-build-output compares the bundle with plainhand/web byte for byte', async () => {
  const root = await dir('vercel-build');
  const bundle = '.vercel/output/functions/api/index.func';
  await write(root, {
    'plainhand/web/index.html': '<html>app</html>',
    'plainhand/web/ui/app.mjs': 'export const app = 1;',
    'plainhand/web/mapped.css': 'body{}',
    [`${bundle}/plainhand/web/index.html`]: '<html>app</html>',
    [`${bundle}/plainhand/web/ui/app.mjs`]: 'export const app = 1;',
    [`${bundle}/.vc-config.json`]: JSON.stringify({ filePathMap: { 'plainhand/web/mapped.css': 'plainhand/web/mapped.css' } }),
  });
  const check = () => runNode([script('cloud/check-build-output.mjs')], { cwd: root });
  const ok = await check();
  assert.equal(ok.code, 0, ok.stderr);
  assert.match(ok.stdout, /web files reach the bundle unchanged/);

  await write(root, {
    [`${bundle}/plainhand/web/ui/app.mjs`]: '"use strict"; exports.app = 1;',
    'plainhand/web/new.js': 'new',
    [`${bundle}/data/applications.md`]: 'leaked',
    [`${bundle}/output/x.pdf`]: 'leaked',
  });
  const bad = await check();
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /local-only files in the bundle: data\/ \(1\)/);
  assert.match(bad.stderr, /local-only files in the bundle: output\/ \(1\)/);
  assert.match(bad.stderr, /changed by the build: plainhand\/web\/ui\/app\.mjs/);
  assert.match(bad.stderr, /missing: plainhand\/web\/new\.js/);
  assert.doesNotMatch(bad.stderr, /mapped\.css/, 'files shipped verbatim via filePathMap are not missing');

  await rm(path.join(root, bundle, '.vc-config.json'));
  assert.notEqual((await check()).code, 0, 'a build without .vc-config.json fails');
});

test('cloud/trace-build copies the traced function bundle and refuses to trace over the checkout', async () => {
  const out = path.join(await dir('trace'), 'bundle');
  const traced = await runNode([script('cloud/trace-build.mjs'), '--out', out], { timeout: 300_000 });
  assert.equal(traced.code, 0, traced.stderr);
  const summary = JSON.parse(traced.stdout.trim().split('\n').pop());
  assert.ok(summary.files > 100 && summary.bytes > 0 && summary.bytes < 250 * 1024 * 1024);
  for (const file of ['api/index.mjs', 'plainhand/web/index.html', 'node_modules/@sparticuz/chromium/bin/chromium.br', 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs']) {
    assert.ok(existsSync(path.join(out, file)), file);
  }
  const manifest = JSON.parse(await readFile(`${out}-manifest.json`, 'utf8'));
  assert.equal(manifest.files, summary.files);
  assert.ok(Array.isArray(manifest.warnings));

  for (const target of ['.', '..', path.parse(ROOT).root]) {
    const refused = await runNode([script('cloud/trace-build.mjs'), '--out', target]);
    assert.notEqual(refused.code, 0, target);
    assert.match(refused.stderr, /Refusing to trace into .*it contains the checkout/, target);
  }
  const empty = await runNode([script('cloud/trace-build.mjs'), '--out', '  ']);
  assert.notEqual(empty.code, 0);
  assert.match(empty.stderr, /--out needs a directory/);
});

// A loopback HTTPS stand-in for the hosted site. The certificate is generated
// for this run and trusted only by the child process (NODE_EXTRA_CA_CERTS).
async function hostedSite({ frameOptions = 'DENY' } = {}) {
  const certs = await dir('tls');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', path.join(certs, 'key.pem'), '-out', path.join(certs, 'cert.pem')], { stdio: 'ignore' });
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2000, 32)]);
  let site;
  const server = https.createServer({ key: await readFile(path.join(certs, 'key.pem')), cert: await readFile(path.join(certs, 'cert.pem')) }, (req, res) => {
    const url = new URL(req.url, site);
    const send = (status, body = '', headers = {}) => { res.writeHead(status, headers); res.end(body); };
    const json = value => send(200, JSON.stringify(value), { 'content-type': 'application/json' });
    if (['/privacy', '/terms', '/support', '/signin'].includes(url.pathname)) return send(200, 'page', frameOptions ? { 'x-frame-options': frameOptions } : {});
    if (url.pathname === '/.well-known/oauth-authorization-server') return json({ issuer: site, code_challenge_methods_supported: ['S256'] });
    if (url.pathname === '/.well-known/oauth-protected-resource') return json({ resource: `${site}/mcp` });
    if (url.pathname === '/mcp') return send(401, '', { 'www-authenticate': `Bearer resource_metadata="${site}/.well-known/oauth-protected-resource"` });
    if (url.pathname === '/api/state') return send(req.headers.cookie ? 403 : 401);
    if (url.pathname === '/api/cron/daily') return send(401);
    if (url.pathname === '/api/artifact' && req.headers['x-plainhand-token'] === 'csrf-token' && url.searchParams.get('path') === 'output/packet.pdf') return send(200, pdf, { 'content-type': 'application/pdf' });
    send(404);
  });
  await new Promise(resolve => server.listen(0, 'localhost', resolve));
  site = `https://localhost:${server.address().port}`;
  cleanups.push(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return { site, env: { SITE_URL: site, NODE_EXTRA_CA_CERTS: path.join(certs, 'cert.pem') } };
}

test('cloud/http-smoke checks public pages, OAuth metadata, the MCP challenge and an authenticated PDF', async () => {
  const { env } = await hostedSite();
  const smoke = await runNode([script('cloud/http-smoke.mjs')], { env });
  assert.equal(smoke.code, 0, smoke.stderr);
  assert.match(smoke.stdout, /PASS: public pages, metadata, MCP challenge and signed-out protection/);

  const pdfEnv = { ...env, PLAINHAND_SMOKE_COOKIE: 'session=synthetic', PLAINHAND_SMOKE_CSRF: 'csrf-token', PLAINHAND_SMOKE_PDF_PATH: 'output/packet.pdf' };
  const authenticated = await runNode([script('cloud/http-smoke.mjs'), '--authenticated-pdf'], { env: pdfEnv });
  assert.equal(authenticated.code, 0, authenticated.stderr);
  assert.deepEqual(JSON.parse(authenticated.stdout.trim().split('\n').pop()), { authenticatedPdf: 'PASS', bytes: 2009 });

  const badPath = await runNode([script('cloud/http-smoke.mjs'), '--authenticated-pdf'], { env: { ...pdfEnv, PLAINHAND_SMOKE_PDF_PATH: '/fixture/non-workspace.pdf' } });
  assert.notEqual(badPath.code, 0);
  assert.match(badPath.stderr, /Set smoke session cookie, page CSRF token and an existing rendered PDF path/);

  const insecure = await runNode([script('cloud/http-smoke.mjs')], { env: { SITE_URL: 'http://localhost:1' } });
  assert.notEqual(insecure.code, 0);
  assert.match(insecure.stderr, /Set SITE_URL to the canonical test origin/);
});

test('cloud/http-smoke fails when a public page can be framed', async () => {
  const { env } = await hostedSite({ frameOptions: null });
  const smoke = await runNode([script('cloud/http-smoke.mjs')], { env });
  assert.notEqual(smoke.code, 0);
  assert.match(smoke.stderr, /DENY/);
});

// ── cost-breakdown ────────────────────────────────────────────────────────────

const UUID = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('cost-breakdown --results reports calls and input tokens per call by application path', async () => {
  const evidence = await dir('cost-results');
  await writeFile(path.join(evidence, 'results.json'), JSON.stringify({
    provider: 'codex', live: true, date: '2026-11-20',
    results: [
      { scenario: { id: 'journey-a', family: 'journey' }, usage: { calls: 10, promptChars: 20000, inputTokens: 1000 }, durationMs: 1000 },
      { scenario: { id: 'journey-b', family: 'journey' }, usage: { calls: 30, promptChars: 40000, inputTokens: 1000 }, durationMs: 2000 },
      { scenario: { id: 'prof', family: 'profile' }, usage: { calls: 4 } },
      { scenario: { id: 'res', family: 'resume' }, usage: { calls: 2, inputTokens: 50 } },
      { scenario: { id: 'eval', family: 'evaluation' }, usage: { calls: 1 } },
      { scenario: { id: 'app-min', family: 'application', profileMode: 'minimal' }, usage: { calls: 6 } },
      { scenario: { id: 'app-seed', family: 'submission' }, profileMode: 'seeded', usage: {} },
      { scenario: { family: 'application' }, usage: { calls: 0 } },
      { scenario: { id: 'no-usage', family: 'journey' } },
    ],
  }));
  for (const target of [evidence, path.join(evidence, 'results.json')]) {
    const report = await runNode([script('cost-breakdown.mjs'), '--results', target]);
    assert.equal(report.code, 0, report.stderr);
    assert.match(report.stdout, /provider: codex \(live\), 2026-11-20/);
    // Regression: two journeys with 1000 input tokens each over 10 and 30 calls
    // are 2000 / 40 = 50 tokens per call, not the per-scenario mean of 1000.
    const row = report.stdout.split('\n').find(line => line.startsWith('conversation-built'));
    assert.deepEqual(row.trim().split(/\s+/), ['conversation-built', '2', '20', '1500', '50']);
    for (const pathName of ['profile conversation', 'master resume', 'evaluation only', 'minimal profile', 'seeded profile']) assert.match(report.stdout, new RegExp(pathName));
    assert.match(report.stdout, /journey-a\s+conversation-built\s+10\s+—\s+100\s*\n/);
    assert.match(report.stdout, /journey-b\s+conversation-built\s+30\s+—\s+33\s*\n/);
    assert.match(report.stdout, /\?\s+seeded profile\s+0/);
  }
  const missing = await runNode([script('cost-breakdown.mjs'), '--results', path.join(evidence, 'nope')]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /No results\.json at/);
});

test('cost-breakdown --ledger groups saved usage records by purpose', async () => {
  const a = await dir('ledger-a'), b = await dir('ledger-b'), empty = await dir('ledger-empty');
  await write(a, {
    [`data/plainhand/usage/${UUID(1)}.json`]: JSON.stringify({ purpose: 'prepare', status: 'ok', attempt: 1, promptChars: 1000, inputTokens: 400 }),
    [`data/plainhand/usage/${UUID(2)}.json`]: JSON.stringify({ purpose: 'prepare', status: 'failed', attempt: 2, promptChars: 3000 }),
    [`data/plainhand/usage/${UUID(3)}.json`]: JSON.stringify({ purpose: 'review', status: 'ok', attempt: 1 }),
    [`data/plainhand/usage/${UUID(4)}.json`]: 'not json',
    'data/plainhand/usage/notes.json': JSON.stringify({ purpose: 'ignored' }),
  });
  await write(b, { [`data/plainhand/usage/${UUID(5)}.json`]: JSON.stringify({ purpose: 'evaluate', status: 'ok', attempt: 1, inputTokens: 100 }) });
  const report = await runNode([script('cost-breakdown.mjs'), '--ledger', a, '--ledger', b, '--ledger', empty, '--ledger']);
  assert.equal(report.code, 0, report.stderr);
  assert.match(report.stdout, /prepare\s+2\s+1\s+1\s+2000\s+400/);
  assert.match(report.stdout, /review\s+1\s+0\s+0\s+—\s+—/);
  assert.match(report.stdout, /evaluate\s+1\s+0\s+0\s+—\s+100/);
  assert.ok(!report.stdout.includes('ignored'));
  assert.ok(!report.stdout.includes(`## ${empty}`), 'a root without records gets no section');

  const none = await runNode([script('cost-breakdown.mjs'), '--ledger', empty]);
  assert.match(none.stdout, /No usage records found\./);
  for (const args of [[], ['--help']]) {
    const help = await runNode([script('cost-breakdown.mjs'), ...args]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /--reproduce \[--scenarios id,id\] \[--keep\]/);
  }
});

test('cost-breakdown --reproduce runs the fixture harness and removes its scratch directory', async () => {
  const tmp = await dir('reproduce-tmp');
  const reproduced = await runNode([script('cost-breakdown.mjs'), '--reproduce', '--scenarios', 'profile-effect-fin-seeded'], { env: { TMPDIR: tmp } });
  assert.equal(reproduced.code, 0, reproduced.stderr);
  assert.match(reproduced.stdout, /# Reproduced call sequence \(controlled fixture agent\)/);
  assert.match(reproduced.stdout, /## .+ — \d+ calls/);
  assert.match(reproduced.stdout, /prepare\s+1/);
  // Regression: the plainhand-u14-cost-* scratch directory was left behind.
  assert.deepEqual((await readdir(tmp)).filter(name => name.startsWith('plainhand-u14-cost-')), []);

  const kept = await runNode([script('cost-breakdown.mjs'), '--reproduce', '--scenarios', 'profile-effect-fin-seeded', '--keep'], { env: { TMPDIR: tmp } });
  assert.equal(kept.code, 0, kept.stderr);
  const scratchDir = kept.stdout.match(/scratch: (\S+)/)[1];
  assert.ok(existsSync(scratchDir) && existsSync(kept.stdout.match(/evidence: (\S+)/)[1]), '--keep keeps the evidence');
  await rm(scratchDir, { recursive: true, force: true });
});

// ── onboarding report and proof ───────────────────────────────────────────────

test('onboarding-report summarises conversation, journey and application work', async () => {
  const live = await dir('onboarding-live');
  await write(live, {
    'results.json': JSON.stringify({
      provider: 'codex', live: true, date: '2026-11-21', evidenceTier: 'live',
      results: [{ scenario: { id: 'conv-1' } }, { scenario: { id: 'journey-1' } }, { scenario: { id: 'app-1' } }, { scenario: { id: 'missing-file' }, pass: false, error: 'timeout' }, { pass: true }],
    }),
    'conv-1.json': JSON.stringify({
      scenario: { id: 'conv-1', profileMode: 'conversation', persona: 'p1' }, pass: true,
      profile: { turns: 3, turnsAsking: 2, seconds: 12.5, calls: 4, transcript: [{ assistant: 'What is your role? Where do you live?' }, { assistant: 'What is your role?' }, { assistant: 'Thanks.' }] },
      usage: { calls: 9, inputTokens: 900, outputTokens: 100, promptChars: 5000 }, durationMs: 61000, standardApproved: true, packet: { ok: true }, understandingApproved: true,
    }),
    'journey-1.json': JSON.stringify({
      scenario: { id: 'journey-1', family: 'journey' }, pass: true,
      profileStrength: { conflictReview: { questionChecks: [{ digest: 'a' }, { digest: 'a' }, { digest: 'b' }, {}] } },
      profile: { turns: 2, transcript: [] },
      application: { appOwedRescued: ['salary'], candidateAnswered: ['salary', 'start date', 'notice'], appFilledRate: 0.5, appOwedFields: 6 },
      usage: { calls: 20 }, durationMs: 120000, standardApproved: false,
    }),
    'app-1.json': JSON.stringify({
      scenario: { id: 'app-1', family: 'application', withStandard: true }, pass: false, blocked: { stage: 'prepare' },
      profileStrength: { questions: { repeated: 2 } }, profile: { turns: 0 },
      application: { appOwedFields: 4, appOwedRescued: [] },
    }),
  });
  const controlled = await dir('onboarding-controlled');
  await write(controlled, { 'results.json': JSON.stringify({ results: [{ scenario: { id: 'c1', profileMode: 'conversation' }, pass: true, profile: { turns: 1, transcript: [{ assistant: 'Ok?' }] }, profileStrength: { questions: { repeated: 1 } } }] }) });
  const unreadable = await dir('onboarding-empty');

  const markdown = await runNode([script('onboarding-report.mjs'), live, controlled, unreadable]);
  assert.equal(markdown.code, 0, markdown.stderr);
  assert.match(markdown.stderr, /Skipped .*onboarding-empty/);
  assert.match(markdown.stdout, /Evidence: 2 directories, 6 scenario runs \(4 passed\)/);
  assert.match(markdown.stdout, /codex \(live\), 2026-11-21, 5 runs/);
  assert.match(markdown.stdout, /controlled, no date, 1 runs/);
  assert.match(markdown.stdout, /### Conversation-built runs \(mode = conversation\)/);
  assert.match(markdown.stdout, /\| conversation \(2\) \| conversation \| 2 ± 1.4 \|/);
  assert.match(markdown.stdout, /### Journey runs/);

  const json = await runNode([script('onboarding-report.mjs'), '--json', live]);
  assert.equal(json.code, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  const byId = Object.fromEntries(report.runs.map(run => [run.id, run]));
  assert.equal(byId['conv-1'].assistantQuestions, 3);
  assert.equal(byId['conv-1'].repeatedKnownFactQuestions, 1, 'the repeated question in the transcript');
  assert.equal(byId['conv-1'].repeatedBasis, 'transcript');
  assert.equal(byId['conv-1'].tokens, 1000);
  assert.equal(byId['conv-1'].masterStage.lowerBound.wallMs, 12500);
  assert.equal(byId['journey-1'].repeatedKnownFactQuestions, 1, 'the ledger digest asked twice');
  assert.equal(byId['journey-1'].repeatedBasis, 'ledger');
  assert.equal(byId['journey-1'].manualEdits, 2);
  assert.equal(byId['journey-1'].appFilledFields, 3);
  assert.equal(byId['journey-1'].masterApplicable, true);
  assert.equal(byId['app-1'].error, 'prepare');
  assert.equal(byId['app-1'].appFilledFields, 4);
  assert.equal(byId['app-1'].userTurns, null, 'not a conversation run');
  assert.equal(byId['missing-file'].error, 'timeout');
  assert.equal(byId['(unknown)'].passed, true);
  assert.equal(report.aggregate.conversation.runs, 1);
  assert.equal(report.directories[0].tier, 'live');

  const none = await runNode([script('onboarding-report.mjs'), '--json']);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /Usage: node scripts\/onboarding-report\.mjs/);
  const allBad = await runNode([script('onboarding-report.mjs'), unreadable]);
  assert.equal(allBad.code, 1);
  assert.match(allBad.stderr, /No evidence directories could be read/);
});

test('onboarding-proof clones, installs offline and drives the fixture journey to an approved packet', async () => {
  const npm = await fakeNpm({ 'ci --no-audit --no-fund': [0, 'added 0 packages', 'link-node-modules'], 'run setup': [0, 'setup complete'] });
  const out = path.join(await dir('onboarding-proof'), 'evidence');
  const proof = await runNode([script('onboarding-proof.mjs'), '--out', out], { env: { PATH: npm.PATH } });
  assert.equal(proof.code, 0, proof.stdout + proof.stderr);
  assert.match(proof.stdout, /Fresh-install onboarding proof: master [\d.]+s, packet [\d.]+s, \d+ interventions\./);
  const report = JSON.parse(await readFile(path.join(out, 'report.json'), 'utf8'));
  assert.equal(report.installation.providerContacted, false);
  assert.equal(report.installation.commit, execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim());
  for (const [name, passed] of Object.entries(report.checks)) assert.equal(passed, true, name);
  assert.ok(report.interventions.total > 0);
  assert.ok(!existsSync(report.installation.clone), 'the temporary clone is removed without --keep');
  for (const file of ['REPORT.md', 'transcript.json', 'install.log', 'setup.log']) assert.ok(existsSync(path.join(out, file)), file);
  assert.match(await readFile(path.join(out, 'REPORT.md'), 'utf8'), /## Checks\n\n- PASS profileConversationBuilt/);
});

test('onboarding-proof records a failed install and exits 1', async () => {
  const npm = await fakeNpm({ 'ci --no-audit --no-fund': [1, 'npm ERR! synthetic failure'] });
  const out = path.join(await dir('onboarding-fail'), 'evidence');
  const proof = await runNode([script('onboarding-proof.mjs'), '--out', out, '--keep'], { env: { PATH: npm.PATH } });
  assert.equal(proof.code, 1);
  assert.match(await readFile(path.join(out, 'ERROR.md'), 'utf8'), /npm ci failed: npm ERR! synthetic failure/);
  assert.match(proof.stderr, /Logs: /);
});

// ── queue-vs-single ───────────────────────────────────────────────────────────

test('queue-vs-single --self-test produces byte-identical packets and writes evidence', async () => {
  const out = path.join(await dir('queue'), 'evidence');
  const run = await runNode([script('queue-vs-single.mjs'), '--self-test', '--jobs', '3', '--repeat', '2', '--out', out, '--keep']);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal((run.stdout.match(/byte-identical packets/g) || []).length, 2);
  assert.match(run.stdout, /5 roles per run, 2 pair\(s\); no quality regression/);
  const result = JSON.parse(await readFile(path.join(out, 'result.json'), 'utf8'));
  assert.equal(result.identical, true);
  assert.equal(result.selfTest, true);
  assert.deepEqual(result.regressions, []);
  assert.equal(result.options.provider, 'fixture');
  const kept = run.stdout.match(/kept workspaces: (\S+) and (\S+)/);
  assert.ok(kept, '--keep reports the workspaces');
  for (const keptDir of kept.slice(1)) { assert.ok(existsSync(keptDir)); await rm(keptDir, { recursive: true, force: true }); }
});

test('queue-vs-single validates its options before doing any work', async () => {
  const cases = [
    [[], /Pass --provider <id>, or --self-test/],
    [['--self-test', '--jobs', '9'], /--jobs must be 2 to 5/],
    [['--self-test', '--repeat', '0'], /--repeat must be 1 to 5/],
    [['--self-test', '--timeout', '5'], /--timeout must be at least 30 seconds/],
    [['--self-test', '--bogus'], /Unknown option: --bogus/],
    [['--provider', 'chatgpt'], /Sign in with ChatGPT runs in-process/],
    [['--provider', 'no-such-provider'], /Unknown provider "no-such-provider"/],
  ];
  for (const [args, pattern] of cases) {
    const run = await runNode([script('queue-vs-single.mjs'), ...args]);
    assert.equal(run.code, 2, args.join(' '));
    assert.match(run.stderr, pattern, args.join(' '));
  }
  const help = await runNode([script('queue-vs-single.mjs'), '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Queue versus single packet comparison/);

  const { runComparison } = await import('../scripts/queue-vs-single.mjs');
  await assert.rejects(runComparison({}), /needs a scenario and an agent/);
  await assert.rejects(runComparison({ scenario: { jobs: [{}] }, agent: () => {} }), /needs at least 2 jobs/);
  await assert.rejects(runComparison({ scenario: { jobs: [{}, {}] }, agent: () => {}, repeat: 0 }), /repeat must be a positive integer/);
});

test('queue-vs-single flags a regression when the queued packet is worse', async () => {
  const { runComparison } = await import('../scripts/queue-vs-single.mjs');
  const evidence = [{ sourceId: 'cv', quote: 'Designed and tested a lightweight chassis for a Formula SAE team.' }];
  let prepares = 0;
  // The first prepare (the single run) asks nothing; every later one (the
  // queued run) leaves the candidate an open question, so the queued packet
  // regresses on a dimension the script checks without asking a model.
  const agent = async (id, instruction, data) => {
    if (instruction.includes('Prepare a')) {
      prepares += 1;
      return {
        headline: 'Graduate',
        resume: [{ section: 'Projects', text: 'Designed and tested a lightweight chassis for a Formula SAE team.', evidence }],
        coverLetter: 'I would like to bring my design and testing experience to this role.',
        answers: [],
        questions: prepares === 1 ? [] : ['What is your earliest start date?'],
      };
    }
    if (instruction.includes('Apply the humanizer rules')) return { items: data.items.map(item => ({ id: item.id, text: item.text })), remaining: [] };
    if (instruction.includes('Review this')) return { passed: true, issues: [] };
    throw new Error('unexpected call');
  };
  const { emptyProfile } = await import('../plainhand/store.mjs');
  const scenario = {
    persona: {
      id: 'regression-persona',
      profile: { ...emptyProfile(), name: 'Test Graduate', email: 'graduate@example.invalid', location: 'Boston, US', roles: 'Engineer', resume: 'Designed and tested a lightweight chassis for a Formula SAE team.' },
      facts: [{ id: 'fsae', section: 'Projects', text: 'Designed and tested a lightweight chassis for a Formula SAE team.' }],
      educationEvidence: '', voice: { banned: [] }, absent: [],
    },
    jobs: [1, 2].map(n => ({ id: `regression-${n}`, company: 'Test Company', title: `Engineer ${n}`, location: 'Boston, US', description: 'Hardware design and testing role. '.repeat(10), requiredFactIds: ['fsae'], atsTerms: ['design'] })),
  };
  const original = console.log;
  console.log = () => {};
  let result;
  try { result = await runComparison({ scenario, agent, provider: 'live-stand-in', jobs: 2 }); } finally { console.log = original; }
  assert.equal(result.identical, false);
  assert.equal(result.selfTest, false);
  assert.ok(result.regressions.length > 0, JSON.stringify(result.pairs[0]));
  assert.deepEqual(result.regressions, ['open questions 0 -> 1']);
});

// ── update-proof ──────────────────────────────────────────────────────────────

test('update-proof updates a populated install, migrates, and rolls back across the migration', async () => {
  const work = path.join(await dir('u15'), 'work');
  const out = await dir('u15-out');
  const proof = await runNode([script('update-proof.mjs'), '--work', work, '--out', out, '--json'], { timeout: 600_000 });
  assert.equal(proof.code, 0, proof.stdout.slice(-3000) + proof.stderr);
  assert.match(proof.stdout, /\d+ checks passed in [\d.]+ s\./);
  const summary = JSON.parse(await readFile(path.join(out, 'proof.json'), 'utf8'));
  assert.equal(summary.from, 'v1.1.2');
  assert.equal(summary.to, 'HEAD');
  assert.equal(summary.mode, 'migration');
  assert.ok(summary.checks > 100);
  assert.equal(summary.counts.jobs, 2);
  assert.ok(!existsSync(work), 'the work directory is removed after a pass');
});

const hasTags = (...tags) => tags.every(tag => { try { execFileSync('git', ['-C', ROOT, 'rev-parse', '--verify', '--quiet', `${tag}^{commit}`], { stdio: 'ignore' }); return true; } catch { return false; } });

test('update-proof updates and rolls back a populated install between real same-schema releases', { skip: !hasTags('v1.4.2', 'v1.4.3') && 'release tags v1.4.2 and v1.4.3 are not in this clone' }, async () => {
  const work = path.join(await dir('u15-same'), 'work');
  const out = await dir('u15-same-out');
  const proof = await runNode([script('update-proof.mjs'), '--from', 'v1.4.2', '--to', 'v1.4.3', '--work', work, '--out', out], { timeout: 600_000 });
  assert.equal(proof.code, 0, proof.stdout.slice(-3000) + proof.stderr);
  assert.match(proof.stdout, /Same workspace state \(version 2\)/);
  assert.doesNotMatch(proof.stdout, /-proof/, 'no synthetic releases');
  const summary = JSON.parse(await readFile(path.join(out, 'proof.json'), 'utf8'));
  assert.equal(summary.mode, 'same-schema');
  assert.deepEqual([summary.from, summary.to], ['v1.4.2', 'v1.4.3']);
  assert.ok(summary.checks > 100);
  assert.deepEqual(summary.candidateSteps.map(item => item.step), [
    'install v1.4.2 dependencies (npm ci --offline)',
    "bring the fixture to v1.4.2's state (npm run migrate)",
    'npm run update -- --version v1.4.3 --offline',
    'npm run rollback -- --offline',
  ]);
  assert.equal(summary.counts.jobs, 2);
  assert.equal(summary.counts.contacts, 1);
  assert.equal(summary.counts.stories, 4);
  assert.equal(summary.counts.trackerRows, 2);
  assert.deepEqual(summary.counts.settings.autonomy, { enabled: true, perDay: 2, minScore: 4 });
  assert.ok(!existsSync(work), 'the work directory is removed after a pass');
});

test('update-proof keeps the work directory and exits 1 when a release does not exist', async () => {
  const work = path.join(await dir('u15-fail'), 'work');
  const proof = await runNode([script('update-proof.mjs'), '--work', work, '--from=v0.0.0-missing'], { timeout: 120_000 });
  assert.equal(proof.code, 1);
  assert.match(proof.stderr, /The work directory was kept for inspection/);
  assert.ok(existsSync(work));
});

// ── u12-reachability ──────────────────────────────────────────────────────────

test('u12-reachability writes the matrix and its CLI lists every action', async () => {
  const { writeMatrix, problems, MATRIX_PATH } = await import('../scripts/u12-reachability.mjs');
  const out = path.join(await dir('u12'), 'REACHABILITY.md');
  const { matrix, file } = await writeMatrix({ out });
  assert.equal(file, out);
  const text = await readFile(out, 'utf8');
  assert.match(text, /^# Reachability matrix \(U12\)/);
  assert.match(text, new RegExp(`Registry actions: \\*\\*${matrix.actions.length}\\*\\*`));
  assert.match(text, /## Documented unsupported interfaces/);
  assert.equal(MATRIX_PATH, 'docs/internal/lanes/u12-release/REACHABILITY.md');

  // problems() flags every unbacked claim.
  const base = { name: 'x.y', tier: 'read', conversation: 'read', mcp: 'tool', screen: { reach: 'direct' }, note: null, internal: null };
  assert.deepEqual(problems({ actions: matrix.actions }), []);
  const found = problems({ actions: [{ ...base, screen: { reach: 'none' } }, { ...base, name: 'a.b', screen: { reach: 'note' } }, { ...base, name: 'c.d', screen: { reach: 'none' }, internal: 'reason' }] });
  assert.ok(found.includes('x.y: no screen control and no documented reason'));
  assert.ok(found.includes('a.b: marked as reached another way with no explanation'));
  assert.ok(!found.some(problem => problem.startsWith('c.d')));
  assert.ok(found.some(problem => /UI_AGGREGATE names .*, which the registry does not define/.test(problem)));

  const listed = await runNode([script('u12-reachability.mjs')]);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, new RegExp(`^${matrix.actions.length} actions`));
  assert.doesNotMatch(listed.stderr, /PROBLEM/);
  const cliOut = path.join(path.dirname(out), 'cli.md');
  const written = await runNode([script('u12-reachability.mjs'), '--write', '--out', cliOut]);
  assert.equal(written.code, 0, written.stderr);
  assert.match(written.stdout, /Wrote /);
  assert.equal(await readFile(cliOut, 'utf8'), text);
});

test('real-sites-issue opens an issue only after 2 consecutive nightly failures, updates without duplicates, and closes on recovery', async () => {
  const { runRealSitesIssue, ISSUE_MARKER, ISSUE_TITLE } = await import('../scripts/real-sites-issue.mjs');
  const root = await dir('real-sites');
  const summaryPath = path.join(root, 'qa-layer2-canaries.md');
  await writeFile(summaryPath, '# Canary summary\n\n- Workday parser failed\n');

  const mkFetch = ({ runs = [], issues = [] }) => {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      const method = init.method || 'GET';
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ method, url, body });
      if (method === 'GET' && url.includes('/actions/workflows/')) {
        return new Response(JSON.stringify({ workflow_runs: runs }), { status: 200 });
      }
      if (method === 'GET' && url.includes('/issues?state=open')) {
        return new Response(JSON.stringify(issues), { status: 200 });
      }
      if (method === 'POST' && /\/issues$/.test(url)) {
        return new Response(JSON.stringify({ number: 42, html_url: 'https://github.com/o/r/issues/42' }), { status: 201 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    return { fetchImpl, calls };
  };

  // 1) First failure after a passing run → noop (no spam on 1-day blips).
  {
    const { fetchImpl, calls } = mkFetch({
      runs: [
        { id: 100, status: 'in_progress', conclusion: null, created_at: '2026-12-11T09:00:00Z' },
        { id: 99, status: 'completed', conclusion: 'success', created_at: '2026-12-10T09:00:00Z' },
      ],
    });
    const res = await runRealSitesIssue({
      token: 't', repo: 'o/r', runId: 100, runUrl: 'https://github.com/o/r/actions/runs/100',
      outcome: 'failure', summaryPath, fetchImpl,
    });
    assert.equal(res.action, 'noop');
    assert.equal(res.reason, 'first-failure');
    assert.equal(calls.filter(c => c.method !== 'GET').length, 0);
  }

  // 2) Two consecutive failures, no open issue → creates one issue with marker + summary.
  {
    const { fetchImpl, calls } = mkFetch({
      runs: [
        { id: 101, status: 'in_progress', conclusion: null, created_at: '2026-12-12T09:00:00Z' },
        { id: 100, status: 'completed', conclusion: 'failure', created_at: '2026-12-11T09:00:00Z', html_url: 'https://github.com/o/r/actions/runs/100' },
      ],
    });
    const res = await runRealSitesIssue({
      token: 't', repo: 'o/r', runId: 101, runUrl: 'https://github.com/o/r/actions/runs/101',
      outcome: 'failure', summaryPath, fetchImpl,
    });
    assert.equal(res.action, 'create');
    assert.equal(res.issueNumber, 42);
    const post = calls.find(c => c.method === 'POST');
    assert.equal(post.body.title, ISSUE_TITLE);
    assert.ok(post.body.body.includes(ISSUE_MARKER));
    assert.ok(post.body.body.includes('Workday parser failed'));
    assert.ok(post.body.body.split('\n').includes('- **Previous failing run:** https://github.com/o/r/actions/runs/100'));
  }

  // 3) Third consecutive failure with existing open issue → comments instead of duplicating.
  {
    const { fetchImpl, calls } = mkFetch({
      runs: [{ id: 101, status: 'completed', conclusion: 'failure', created_at: '2026-12-12T09:00:00Z' }],
      issues: [{ number: 42, title: ISSUE_TITLE, body: `${ISSUE_MARKER}\nprev` }],
    });
    const res = await runRealSitesIssue({
      token: 't', repo: 'o/r', runId: 102, runUrl: 'https://github.com/o/r/actions/runs/102',
      outcome: 'failure', summaryPath, fetchImpl,
    });
    assert.equal(res.action, 'comment');
    assert.equal(res.issueNumber, 42);
    assert.ok(calls.some(c => c.method === 'POST' && c.url.endsWith('/issues/42/comments')));
    assert.ok(!calls.some(c => c.method === 'POST' && c.url.endsWith('/issues')));
  }

  // 4) Recovery with open issue → posts recovery comment and closes it.
  {
    const { fetchImpl, calls } = mkFetch({
      issues: [{ number: 42, title: ISSUE_TITLE, body: `${ISSUE_MARKER}\nprev` }],
    });
    const res = await runRealSitesIssue({
      token: 't', repo: 'o/r', runId: 103, runUrl: 'https://github.com/o/r/actions/runs/103',
      outcome: 'success', fetchImpl,
    });
    assert.equal(res.action, 'close');
    assert.equal(res.issueNumber, 42);
    assert.ok(calls.some(c => c.method === 'POST' && c.url.endsWith('/issues/42/comments')));
    const patch = calls.find(c => c.method === 'PATCH' && c.url.endsWith('/issues/42'));
    assert.equal(patch.body.state, 'closed');
  }

  // 5) Healthy run with no open issue → noop.
  {
    const { fetchImpl, calls } = mkFetch({ issues: [] });
    const res = await runRealSitesIssue({
      token: 't', repo: 'o/r', runId: 104, runUrl: 'https://github.com/o/r/actions/runs/104',
      outcome: 'success', fetchImpl,
    });
    assert.equal(res.action, 'noop');
    assert.equal(res.reason, 'healthy');
    assert.equal(calls.filter(c => c.method !== 'GET').length, 0);
  }
});
