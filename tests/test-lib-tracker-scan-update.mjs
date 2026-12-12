// Coverage for the tracker, scan, liveness and update scripts in lib/.
//
// Every script runs against a synthetic workspace in a temporary folder
// (CAREER_OPS_ROOT, --data-root or cwd), never the checkout's own data. Nothing
// reaches the network: HTTP goes to an in-process fake `fetch`, Playwright is
// replaced by a fake module through a module-resolution hook, and curl, git
// fetch, npm and notify-send are fake executables on PATH.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installLockPath, isLockStale, isUpdateLockActive } from '../lib/update-lock.mjs';

import { normalizeReportLink } from '../lib/tracker-links.mjs';
import { classifyLiveness, stripHtmlToText } from '../lib/liveness-core.mjs';
import {
  LIVENESS_CONTEXT_OPTIONS, checkUrlLiveness, checkUrlLivenessWithFallback, createHeadedPageProvider,
  isChallengeResult, jitteredDelayMs, newLivenessPage, rejectPrivateOrInvalid, sleep,
} from '../lib/liveness-browser.mjs';
import { buildLocationFilter } from '../lib/scan.mjs';
import {
  addDays, computeNextFollowupDate, computeUrgency, daysBetween, normalizeStatus, parseDate,
} from '../lib/followup-cadence.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LIB = path.join(ROOT, 'lib');
const TMP = mkdtempSync(path.join(tmpdir(), 'plainhand-lib-tracker-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

let counter = 0;
function workspace(label = 'ws') {
  const dir = path.join(TMP, `${label}-${++counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}
function write(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}
const read = file => readFileSync(file, 'utf8');
const isoDaysAgo = days => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

// ── fakes: module hooks, fetch, playwright, executables ──────────────────────

const FAKES = path.join(TMP, 'fakes');
const FAKEBIN = path.join(TMP, 'fakebin');
mkdirSync(FAKES, { recursive: true });
mkdirSync(FAKEBIN, { recursive: true });

write(path.join(FAKES, 'hooks.mjs'), `
let map = {};
export async function initialize(data) { map = data || {}; }
export async function resolve(specifier, context, next) {
  if (Object.hasOwn(map, specifier)) return { url: map[specifier], shortCircuit: true };
  return next(specifier, context);
}
`);
write(path.join(FAKES, 'preload.mjs'), `
import { register } from 'node:module';
import { appendFileSync } from 'node:fs';
const modules = JSON.parse(process.env.FAKE_MODULES || '{}');
register(new URL('./hooks.mjs', import.meta.url), { data: modules });
if (process.env.FAKE_FETCH_ROUTES) {
  const routes = JSON.parse(process.env.FAKE_FETCH_ROUTES);
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, 'fetch ' + target + '\\n');
    const key = Object.keys(routes).find(k => target.includes(k));
    if (!key) throw new TypeError('fetch failed: no fake route for ' + target);
    const route = routes[key];
    if (route.throw) throw new Error(route.throw);
    const body = typeof route.body === 'string' ? route.body : JSON.stringify(route.body ?? {});
    const response = new Response(body, { status: route.status || 200, headers: { 'content-type': route.type || 'application/json' } });
    Object.defineProperty(response, 'url', { value: route.finalUrl || target });
    return response;
  };
  globalThis[Symbol.for('plainhand.test.discoveryFetch')] = globalThis.fetch;
}
`);
// A fake 'playwright': pages answer from FAKE_PW_ROUTES by URL substring. Headed
// browsers read the "headed" variant of a route, and FAKE_PW_HEADED_FAIL makes the
// headed launch throw (no display).
write(path.join(FAKES, 'playwright.mjs'), `
import { appendFileSync } from 'node:fs';
const routes = JSON.parse(process.env.FAKE_PW_ROUTES || '{}');
const log = line => { if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, line + '\\n'); };
function makePage(headed) {
  let current = null; let currentUrl = 'about:blank';
  return {
    async goto(url) {
      log('goto ' + (headed ? 'headed ' : '') + url);
      const key = Object.keys(routes).find(k => url.includes(k));
      const base = key ? routes[key] : { throw: 'net::ERR_NAME_NOT_RESOLVED' };
      current = headed && base.headed ? { ...base, ...base.headed } : base;
      if (current.throw) throw new Error(current.throw + '\\nCall log: ...');
      currentUrl = current.finalUrl || url;
      return { status: () => current.status ?? 200 };
    },
    async waitForTimeout() {},
    url: () => currentUrl,
    async evaluate(fn) { return String(fn).includes('querySelectorAll') ? (current.controls || []) : (current.body || ''); },
  };
}
function makeBrowser(headed) {
  return {
    async newContext() { return { async newPage() { return makePage(headed); } }; },
    async newPage() { return makePage(headed); },
    async close() { log('close ' + (headed ? 'headed' : 'headless')); },
  };
}
export const chromium = {
  async launch({ headless = true } = {}) {
    if (!headless && process.env.FAKE_PW_HEADED_FAIL) throw new Error('no display');
    if (headless && process.env.FAKE_PW_LAUNCH_FAIL) throw new Error('chromium missing');
    log('launch ' + (headless ? 'headless' : 'headed'));
    return makeBrowser(!headless);
  },
  executablePath() { return process.execPath; },
};
export default { chromium };
`);

function fakeBin(name, body) {
  const file = path.join(FAKEBIN, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}
const REAL_GIT = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
// curl: answers from FAKE_CURL_<n> env vars keyed by URL fragment; exits 22 otherwise.
fakeBin('curl', `
for last; do :; done
case "$last" in
  *raw.githubusercontent.com*) [ -n "$FAKE_CURL_VERSION" ] && { printf '%s' "$FAKE_CURL_VERSION"; exit 0; } ;;
  *api.github.com*) [ -n "$FAKE_CURL_RELEASE" ] && { printf '%s' "$FAKE_CURL_RELEASE"; exit 0; } ;;
  */releases/latest) [ -n "$FAKE_CURL_LATEST_TAG" ] && { printf 'https://github.com/akhan157/Plainhand/releases/tag/%s' "$FAKE_CURL_LATEST_TAG"; exit 0; } ;;
esac
exit 22`);
// git: every call is the real git, except fetches from the canonical upstream URL,
// which are redirected to a local repository (FAKE_UPSTREAM).
fakeBin('git', `
if [ "$1" = "fetch" ] && [ -n "$FAKE_UPSTREAM" ]; then
  case "$2" in https://*) shift 2; exec ${REAL_GIT} fetch "$FAKE_UPSTREAM" "$@";; esac
fi
exec ${REAL_GIT} "$@"`);
fakeBin('npm', `[ -n "$FAKE_LOG" ] && echo "npm $*" >> "$FAKE_LOG"; exit \${FAKE_NPM_STATUS:-0}`);
fakeBin('notify-send', `[ -n "$FAKE_LOG" ] && echo "notify $*" >> "$FAKE_LOG"; exit 0`);

const MODULES = { playwright: pathToFileURL(path.join(FAKES, 'playwright.mjs')).href };

function run(script, args = [], { env = {}, cwd = TMP, fakes = false, input } = {}) {
  const nodeArgs = fakes ? ['--import', pathToFileURL(path.join(FAKES, 'preload.mjs')).href] : [];
  const result = spawnSync(process.execPath, [...nodeArgs, path.join(LIB, script), ...args], {
    cwd,
    encoding: 'utf8',
    input,
    timeout: 120000,
    env: {
      ...process.env,
      PATH: `${FAKEBIN}${path.delimiter}${process.env.PATH}`,
      FAKE_MODULES: JSON.stringify(MODULES),
      CAREER_OPS_TRACKER: '',
      CAREER_OPS_ADDITIONS: '',
      CAREER_OPS_ROOT: '',
      ...env,
    },
  });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '', out: `${result.stdout}${result.stderr}` };
}

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n';
const row = (num, date, company, role, score, status, report = '', notes = '') =>
  `| ${num} | ${date} | ${company} | ${role} | ${score} | ${status} | ❌ | ${report} | ${notes} |`;

// ── tracker-links ─────────────────────────────────────────────────────────────

test('normalizeReportLink rewrites report links relative to the tracker and is idempotent', () => {
  const root = '/ws';
  const dataDir = '/ws/data';
  const once = normalizeReportLink('[001](reports/001-acme.md) and [x](https://example.test/a)', dataDir, root);
  assert.equal(once, '[001](../reports/001-acme.md) and [x](https://example.test/a)');
  assert.equal(normalizeReportLink(once, dataDir, root), once);
  assert.equal(normalizeReportLink('[001](../reports/001-acme.md)', root, root), '[001](reports/001-acme.md)');
  assert.equal(normalizeReportLink('no links here', dataDir, root), 'no links here');
});

// ── merge-tracker ─────────────────────────────────────────────────────────────

test('merge-tracker exits cleanly without a tracker or without pending additions', () => {
  const ws = workspace('merge-empty');
  let result = run('merge-tracker.mjs', [], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /No applications\.md found/);
  assert.ok(existsSync(path.join(ws, 'batch/tracker-additions')), 'additions folder is created');

  write(path.join(ws, 'data/applications.md'), `# Applications\n\n${HEADER}`);
  result = run('merge-tracker.mjs', [], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /No pending additions/);
});

test('merge-tracker merges every TSV shape, dedups, updates higher scores and keeps Apply', () => {
  const ws = workspace('merge');
  const tracker = write(path.join(ws, 'data/applications.md'), `# Applications\n\n${HEADER}${[
    row(1, '2026-01-01', 'Acme Robotics', 'Controls Engineer', '3.5/5', 'Evaluated', '[001](../reports/001-acme.md)'),
    row(2, '2026-01-02', 'Beta Labs', 'Test Engineer, Validation Systems', '4.0/5', 'Applied', '[002](../reports/002-beta.md)'),
    row(3, '2026-01-03', 'Gamma Works', 'Field Engineer', '3.0/5', 'Evaluated'),
  ].join('\n')}\n`);
  const add = (name, content) => write(path.join(ws, 'batch/tracker-additions', name), content);
  // Same report number as #1 with a higher score: updated in place.
  add('001-acme.tsv', '1\t2026-02-01\tAcme Robotics\tControls Engineer\tEvaluated\t4.5/5\t❌\t[001](reports/001-acme.md)\tre-run');
  // Report #2 again but lower score: skipped.
  add('002-beta.tsv', '2\t2026-02-02\tBeta Labs\tTest Engineer, Validation Systems\t3.0/5\tEvaluated\t❌\t[002](reports/002-beta.md)\tlower');
  // Same number + company as #3, higher score: updated.
  add('003-gamma.tsv', '3\t2026-02-03\tGamma Works\tField Engineer\tEvaluated\t3.9/5\t❌\t[003](reports/003-gamma.md)\t');
  // Score before status (swapped columns), new company, canonical Apply status.
  add('010-delta.tsv', '10\t2026-02-04\tDelta Motion\tMechanical Design Engineer\t4.2/5\tApply\t❌\t[010](reports/010-delta.md)\tswapped');
  // Pipe-delimited row with a Spanish alias.
  add('005-eps.tsv', '| 5 | 2026-02-05 | Epsilon Aero | Propulsion Analyst | 3.8/5 | aplicado | ❌ | [005](reports/005-eps.md) | pipe |');
  // Fuzzy role duplicate of Beta Labs (same discriminating tokens) with a higher score.
  add('011-beta.tsv', '11\t2026-02-06\tBeta Labs\tSenior Test Engineer Validation Systems\tEvaluated\t4.6/5\t❌\t[011](reports/011-beta.md)\tfuzzy');
  // Unknown status falls back to Evaluated; status-like col5 with non-score col4.
  add('012-zeta.tsv', '12\t2026-02-07\tZeta Corp\tQuality Lead\tsomething odd\tN/A\t❌\t[012](reports/012-zeta.md)\t');
  add('013-eta.tsv', '13\t2026-02-08\tEta Inc\tCAD Technician\tDUP\tduplicado\t❌\t[013](reports/013-eta.md)\t');
  add('014-theta.tsv', '14\t2026-02-09\tTheta\tTech\tweird\tother\t❌\t[014](reports/014-theta.md)\t');
  // Malformed inputs are skipped.
  add('020-bad.tsv', 'only\tthree\tfields');
  add('021-badpipe.tsv', '| 1 | 2 | 3 |');
  add('022-nonum.tsv', 'x\t2026-02-10\tIota\tRole\tEvaluated\t3.0/5\t❌\t[022](reports/022.md)\t');
  add('023-empty.tsv', '   ');

  const dry = run('merge-tracker.mjs', ['--dry-run'], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(dry.status, 0, dry.out);
  assert.match(dry.stdout, /dry-run — no changes written/);
  assert.ok(existsSync(path.join(ws, 'batch/tracker-additions/001-acme.tsv')), 'dry run moves nothing');

  const result = run('merge-tracker.mjs', [], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0, result.out);
  const text = read(tracker);
  assert.match(text, /\| 1 \| 2026-02-01 \| Acme Robotics \| Controls Engineer \| 4\.5\/5 \| Evaluated \|.*\[001\]\(\.\.\/reports\/001-acme\.md\) \| Re-eval 2026-02-01 \(3\.5→4\.5\)/);
  assert.match(text, /\| 3 \| 2026-02-03 \| Gamma Works \| Field Engineer \| 3\.9\/5 \|/);
  assert.match(text, /\| 10 \| 2026-02-04 \| Delta Motion \| Mechanical Design Engineer \| 4\.2\/5 \| Apply \|/, 'Apply stays Apply');
  assert.match(text, /\| 5 \| 2026-02-05 \| Epsilon Aero \| Propulsion Analyst \| 3\.8\/5 \| Applied \|/);
  assert.match(text, /\| 2 \| 2026-02-06 \| Beta Labs \| Senior Test Engineer Validation Systems \| 4\.6\/5 \|/, 'fuzzy duplicate updated #2');
  assert.match(text, /Zeta Corp \| Quality Lead \| N\/A \| Evaluated/);
  assert.match(text, /Eta Inc \| CAD Technician \| DUP \| Discarded/);
  assert.match(result.stderr, /Non-canonical status "something odd"/);
  assert.doesNotMatch(result.stderr, /Non-canonical status "Apply"/);
  assert.match(result.stdout, /Skip: Beta Labs/);
  assert.match(result.stderr, /Skipping malformed TSV 020-bad\.tsv/);
  assert.match(result.stderr, /Skipping malformed pipe-delimited 021-badpipe\.tsv/);
  assert.match(result.stderr, /Skipping 022-nonum\.tsv: invalid entry number/);
  const merged = readdirSync(path.join(ws, 'batch/tracker-additions/merged'));
  assert.equal(merged.length, 13);
  assert.deepEqual(readdirSync(path.join(ws, 'batch/tracker-additions')), ['merged']);
});

test('merge-tracker --verify runs lib/verify-pipeline.mjs and reports its result', () => {
  const ws = workspace('merge-verify');
  write(path.join(ws, 'data/applications.md'), `${HEADER}${row(1, '2026-01-01', 'Acme', 'Engineer', '3.5/5', 'Evaluated')}\n`);
  write(path.join(ws, 'batch/tracker-additions/002-beta.tsv'), '2\t2026-02-02\tBeta\tAnalyst\tEvaluated\t4.0/5\t❌\t[002](reports/002-beta.md)\t');
  write(path.join(ws, 'reports/002-beta.md'), '# Beta');
  const result = run('merge-tracker.mjs', ['--verify'], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Running verification/);
  assert.match(result.stdout, /Pipeline is clean/, 'verify-pipeline actually ran');

  write(path.join(ws, 'batch/tracker-additions/003-bad.tsv'), '3\t2026-02-03\tGamma\tTech\tEvaluated\tbad-score\t❌\t[003](reports/missing.md)\t');
  const failing = run('merge-tracker.mjs', ['--verify'], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(failing.status, 1);
  assert.match(failing.stdout, /Report not found/);
});

test('merge-tracker --migrate rewrites legacy report links (and previews them with --dry-run)', () => {
  const ws = workspace('merge-migrate');
  const tracker = write(path.join(ws, 'data/applications.md'), `${HEADER}${row(1, '2026-01-01', 'Acme', 'Engineer', '3.5/5', 'Evaluated', '[001](reports/001.md)')}\n`);
  let result = run('merge-tracker.mjs', ['--migrate', '--dry-run'], { env: { CAREER_OPS_ROOT: ws } });
  assert.match(result.stdout, /1 row\(s\) would be rewritten/);
  assert.match(read(tracker), /\]\(reports\/001\.md\)/);
  result = run('merge-tracker.mjs', ['--migrate'], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /relative to data\//);
  assert.match(read(tracker), /\]\(\.\.\/reports\/001\.md\)/);

  // Root layout via CAREER_OPS_TRACKER: links stay root-relative.
  const rootWs = workspace('merge-migrate-root');
  const rootTracker = write(path.join(rootWs, 'applications.md'), `${HEADER}${row(1, '2026-01-01', 'Acme', 'Engineer', '3.5/5', 'Evaluated', '[001](../reports/001.md)')}\n`);
  result = run('merge-tracker.mjs', ['--migrate'], { env: { CAREER_OPS_ROOT: rootWs, CAREER_OPS_TRACKER: rootTracker, CAREER_OPS_ADDITIONS: path.join(rootWs, 'adds') } });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /relative to repo root/);
  assert.match(read(rootTracker), /\]\(reports\/001\.md\)/);
});

// ── verify-pipeline ───────────────────────────────────────────────────────────

test('verify-pipeline passes a clean tracker and handles a fresh setup', () => {
  const fresh = workspace('verify-fresh');
  let result = run('verify-pipeline.mjs', [], { env: { CAREER_OPS_ROOT: fresh } });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /No applications\.md found/);

  const ws = workspace('verify-clean');
  write(path.join(ws, 'reports/001-acme.md'), '# Acme');
  write(path.join(ws, 'reports/002-beta.md'), '# Beta');
  write(path.join(ws, 'data/applications.md'), `${HEADER}${[
    row(1, '2026-01-01', 'Acme', 'Engineer', '3.5/5', 'Evaluated', '[001](../reports/001-acme.md)'),
    row(2, '2026-01-02', 'Beta', 'Analyst', 'N/A', 'aplicado', '[002](reports/002-beta.md)'),
    row(3, '2026-01-03', 'Gamma', 'Tech', 'DUP', 'hold'),
  ].join('\n')}\n`);
  result = run('verify-pipeline.mjs', [], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Pipeline is clean/);
});

test('verify-pipeline reports errors and warnings for a dirty tracker', () => {
  const ws = workspace('verify-dirty');
  write(path.join(ws, 'data/applications.md'), `${HEADER}${[
    row(1, '2026-01-01', 'Acme', 'Engineer', '**4.0/5**', '**Applied**'),
    row(2, '2026-01-02', 'Acme', 'Engineer', '3.0', 'Applied 2026-01-05'),
    row(3, '2026-01-03', 'Beta', 'Analyst', '3.0/5', 'Mystery', '[003](../reports/missing.md)'),
    '| 4 | short | row |',
  ].join('\n')}\n`);
  const additions = workspace('verify-additions');
  write(path.join(additions, '009.tsv'), 'pending');
  const result = run('verify-pipeline.mjs', [], { env: { CAREER_OPS_ROOT: ws, CAREER_OPS_ADDITIONS: additions } });
  assert.equal(result.status, 1);
  for (const pattern of [/Status contains markdown bold/, /Status contains date/, /Non-canonical status "Mystery"/,
    /Report not found: \.\.\/reports\/missing\.md/, /Invalid score format: "3\.0"/, /Row with <9 columns/,
    /1 pending TSVs/, /Score has markdown bold/, /Possible duplicates: #1, #2/, /Pipeline has errors/]) {
    assert.match(result.stdout, pattern);
  }

  const warnOnly = workspace('verify-warn');
  write(path.join(warnOnly, 'data/applications.md'), `${HEADER}${[
    row(1, '2026-01-01', 'Acme', 'Engineer', '3.0/5', 'Evaluated'),
    row(2, '2026-01-02', 'Acme', 'Engineer', '3.0/5', 'Evaluated'),
  ].join('\n')}\n`);
  const warned = run('verify-pipeline.mjs', [], { env: { CAREER_OPS_ROOT: warnOnly } });
  assert.equal(warned.status, 0);
  assert.match(warned.stdout, /Pipeline OK with warnings/);
});

// ── normalize-statuses ────────────────────────────────────────────────────────

test('normalize-statuses maps legacy statuses to states.yml labels', () => {
  const fresh = workspace('normalize-fresh');
  let result = run('normalize-statuses.mjs', [], { env: { CAREER_OPS_ROOT: fresh } });
  assert.match(result.stdout, /No applications\.md found/);

  const ws = workspace('normalize');
  const statuses = ['**Evaluada**', 'DUPLICADO de #1', 'Cerrada', 'Cancelada hoy', 'descartada', 'Descartado', 'Rechazada', 'Rechazado 2026-01-02',
    'Aplicado 2026-01-03', 'HOLD', 'Monitor', 'Geo Blocker', 'Repost #12', '—', 'applied', 'aplicar', 'enviada', 'respondido', 'Entrevista',
    'oferta', 'no aplicar', 'Interview', 'Totally Unknown'];
  const body = statuses.map((status, index) => row(index + 1, '2026-01-01', `Co${index}`, 'Role', '**3.0/5**', status, '', index === 1 ? 'old note' : '')).join('\n');
  const tracker = write(path.join(ws, 'data/applications.md'), `${HEADER}${body}\n${row(99, '2026-01-01', 'Dup', 'Role', '3/5', 'dup', '', '')}\n`);
  result = run('normalize-statuses.mjs', ['--dry-run'], { env: { CAREER_OPS_ROOT: ws } });
  assert.match(result.stdout, /dry-run/);
  assert.equal(existsSync(`${tracker}.bak`), false);

  result = run('normalize-statuses.mjs', [], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /1 unknown statuses/);
  assert.match(result.stdout, /"Totally Unknown"/);
  const text = read(tracker);
  assert.ok(existsSync(`${tracker}.bak`));
  for (const [company, status] of [['Co0', 'Evaluated'], ['Co1', 'Discarded'], ['Co7', 'Rejected'], ['Co8', 'Applied'], ['Co9', 'Evaluated'],
    ['Co10', 'SKIP'], ['Co11', 'SKIP'], ['Co12', 'Discarded'], ['Co13', 'Discarded'], ['Co15', 'Apply'], ['Co16', 'Applied'],
    ['Co18', 'Interview'], ['Co20', 'SKIP']]) {
    assert.match(text, new RegExp(`\\| ${company} \\| Role \\| 3\\.0/5 \\| ${status} \\|`), `${company} → ${status}`);
  }
  assert.match(text, /\| Co1 \| Role \| 3\.0\/5 \| Discarded \| ❌ \|  \| DUPLICADO de #1\. old note \|/);
  assert.match(text, /\| Dup \| Role \| 3\/5 \| Discarded \| ❌ \|  \| dup \|/);

  result = run('normalize-statuses.mjs', [], { env: { CAREER_OPS_ROOT: workspaceWith(`${HEADER}${row(1, '2026-01-01', 'A', 'R', '3/5', 'Evaluated')}\n`) } });
  assert.match(result.stdout, /No changes needed/);
});

function workspaceWith(trackerText, label = 'tracker') {
  const ws = workspace(label);
  write(path.join(ws, 'data/applications.md'), trackerText);
  return ws;
}

// ── dedup-tracker ─────────────────────────────────────────────────────────────

test('dedup-tracker keeps the best-scored duplicate and the most advanced status', () => {
  let result = run('dedup-tracker.mjs', [], { env: { CAREER_OPS_ROOT: workspace('dedup-fresh') } });
  assert.match(result.stdout, /Nothing to dedup/);

  const ws = workspaceWith(`${HEADER}${[
    row(1, '2026-01-01', 'Acme (US)', 'Senior Controls Systems Engineer', '4.5/5', 'Evaluated'),
    row(2, '2026-01-02', 'acme us', 'Controls Systems Engineer Remote', '3.0/5', 'Interview'),
    row(3, '2026-01-03', 'Beta', 'Product Design Analyst', '4.0/5', 'Apply'),
    row(4, '2026-01-04', 'Beta', 'Product Design Analyst London', '**4.2/5**', 'Evaluated'),
    row(5, '2026-01-05', 'Gamma', 'Engineer', '3.0/5', 'Evaluated'),
    row(6, '2026-01-06', 'Gamma', 'Senior Engineer', '3.0/5', 'Evaluated'),
    row(7, '2026-01-07', 'Delta', 'Thermal Analyst', '3.0/5', 'Evaluated'),
  ].join('\n')}\n`, 'dedup');
  const tracker = path.join(ws, 'data/applications.md');
  result = run('dedup-tracker.mjs', ['--dry-run'], { env: { CAREER_OPS_ROOT: ws } });
  assert.match(result.stdout, /2 duplicates removed/);
  assert.match(result.stdout, /dry-run/);
  assert.equal(existsSync(`${tracker}.bak`), false);

  result = run('dedup-tracker.mjs', [], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0);
  const text = read(tracker);
  assert.match(text, /\| 1 \| 2026-01-01 \| Acme \(US\) \| Senior Controls Systems Engineer \| 4\.5\/5 \| Interview \|/, 'status promoted');
  assert.doesNotMatch(text, /\| 2 \| 2026-01-02/);
  // Apply outranks Evaluated: the kept #4 inherits Apply instead of #3 losing it.
  assert.match(text, /\| 4 \| 2026-01-04 \| Beta \| Product Design Analyst London \| \*\*4\.2\/5\*\* \| Apply \|/);
  assert.doesNotMatch(text, /\| 3 \| 2026-01-03/);
  assert.match(text, /\| 5 \|.*\n.*\| 6 \|/, 'single generic word overlaps are not duplicates');
  assert.ok(existsSync(`${tracker}.bak`));

  result = run('dedup-tracker.mjs', [], { env: { CAREER_OPS_ROOT: ws } });
  assert.match(result.stdout, /No duplicates found/);
});

// ── analyze-patterns ──────────────────────────────────────────────────────────

function reportWithSummary({ company, archetype, remote, team, gaps = [], score = 4.0, softGaps = [], hardStops = [] }) {
  return `# Evaluation: ${company} | Engineer

## Machine Summary

\`\`\`yaml
company: "${company}"
role: "Engineer"
score: ${score}
archetype: "${archetype}"
legitimacy_tier: "High Confidence"
final_decision: "Apply"
hard_stops: ${JSON.stringify(hardStops)}
soft_gaps: ${JSON.stringify(softGaps)}
top_strengths: ["Fixtures"]
risk_level: "Low"
confidence: "High"
next_action: "Follow up #1"
domain: "Hardware"
seniority: "Mid"
remote: "${remote}"
team_size: "${team}"
ignored_field: true
\`\`\`

| Comp | $90k |
| CV Match | 4.0/5 |
| North Star | 3.5/5 |
| Comp | 3.0/5 |
| Cultural signals | 4.0/5 |
| Red flags | -0.5 |
| Global | ${score}/5 |

| Gap | Severity | Mitigation |
|-----|----------|------------|
${gaps.map(gap => `| ${gap[0]} | ${gap[1]} | ${gap[2] || ''} |`).join('\n')}

## Next
`;
}

test('analyze-patterns self-test and the not-enough-data path', () => {
  let result = run('analyze-patterns.mjs', ['--self-test']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /self-test OK/);

  result = run('analyze-patterns.mjs', [], { env: { CAREER_OPS_ROOT: workspace('patterns-empty') } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /No applications found/);

  const ws = workspaceWith(`${HEADER}${row(1, '2026-01-01', 'A', 'R', '3.0/5', 'Applied')}\n`, 'patterns-thin');
  result = run('analyze-patterns.mjs', ['--summary', '--min-threshold', 'abc'], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Not enough data: 1\/5/);
  result = run('analyze-patterns.mjs', ['--min-threshold', '1', '--summary'], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /CONVERSION FUNNEL/);
});

test('analyze-patterns reads tracker-relative reports and produces recommendations', () => {
  const ws = workspace('patterns');
  const reports = [
    ['001-a.md', reportWithSummary({ company: 'A', archetype: 'Test Engineer', remote: 'Fully remote, Americas', team: '20 people', score: 4.5, gaps: [['Python services', 'hard'], ['US only residency', 'blocker']] })],
    ['002-b.md', reportWithSummary({ company: 'B', archetype: 'Test Engineer', remote: 'Hybrid, Columbus office', team: '300', score: 4.0, hardStops: ['US-only location'], softGaps: ['Nice to have: Rust'] })],
    ['003-c.md', reportWithSummary({ company: 'C', archetype: 'Design Engineer', remote: 'Work from anywhere', team: '5,000 employees', score: 3.2, gaps: [['Senior staff level', 'high'], ['On-site relocation', 'medium'], ['Kubernetes and React', 'high']] })],
    ['004-d.md', '# D\n\n**Archetype:** Design Engineer\n\n| Seniority | Senior |\n| Remote | US residents only |\n| Team size | small founding team |\n| Domain | Robotics |\n| Global | 3.0/5 |\n'],
    ['005-e.md', '# E\n\n| Arquetipo | Analyst |\n| Location | Remote LATAM |\n| Equipo | large enterprise |\n'],
    ['006-f.md', '# F\n\n| Archetype | Analyst |\n| Team | elite squad |\n'],
  ];
  for (const [name, text] of reports) write(path.join(ws, 'reports', name), text);
  write(path.join(ws, 'data/applications.md'), `${HEADER}${[
    row(1, '2026-01-01', 'A', 'Engineer', '**4.5/5**', 'Interview', '[001](../reports/001-a.md)'),
    row(2, '2026-01-02', 'B', 'Engineer', '4.0/5', 'Rejected', '[002](../reports/002-b.md)'),
    row(3, '2026-01-03', 'C', 'Engineer', 'N/A', 'Discarded', '[003](reports/003-c.md)'),
    row(4, '2026-01-04', 'D', 'Engineer', '3.1/5', 'SKIP', '[004](../reports/004-d.md)'),
    row(5, '2026-01-05', 'E', 'Engineer', '3.6/5', 'Applied', '[005](../reports/005-e.md)'),
    row(6, '2026-01-06', 'F', 'Engineer', '3.4/5', 'Rejected', '[006](../reports/006-f.md)', 'Remote, global'),
    row(7, '2026-01-07', 'G', 'Engineer', '3.0/5', 'Evaluated', '', 'Onsite only'),
    row(8, '2026-01-08', 'H', 'Engineer', '3.0/5', 'Responded', '[008](../reports/missing.md)'),
  ].join('\n')}\n`);
  // The old code joined report links to the repo root, so ../reports/ links never resolved.
  write(path.join(ws, 'reports', '003-c.md'), reports[2][1]);

  const result = run('analyze-patterns.mjs', ['--min-threshold', '3'], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0, result.out);
  const json = JSON.parse(result.stdout);
  assert.equal(json.metadata.total, 8);
  assert.equal(json.metadata.byOutcome.positive, 3);
  assert.equal(json.metadata.byOutcome.negative, 3);
  assert.ok(json.archetypeBreakdown.some(item => item.archetype === 'Test Engineer' && item.total === 2), 'reports behind ../reports/ were parsed');
  assert.ok(json.archetypeBreakdown.some(item => item.archetype === 'Analyst'));
  assert.ok(json.blockerAnalysis.some(item => item.blocker === 'geo-restriction'));
  assert.ok(json.blockerAnalysis.some(item => item.blocker === 'stack-mismatch'));
  assert.ok(json.blockerAnalysis.some(item => item.blocker === 'seniority-mismatch'));
  assert.ok(json.blockerAnalysis.some(item => item.blocker === 'onsite-requirement'));
  assert.ok(json.techStackGaps.some(item => item.skill === 'Kubernetes'));
  assert.equal(json.scoreComparison.positive.max, 4.5, 'bold tracker score is read');
  for (const bucket of ['geo-restricted', 'hybrid/onsite', 'global remote', 'regional remote']) {
    assert.ok(json.remotePolicy.some(item => item.policy === bucket), bucket);
  }
  for (const size of ['startup', 'scaleup', 'enterprise']) assert.ok(json.companySizeBreakdown.some(item => item.size === size), size);
  assert.ok(json.recommendations.length >= 3);
  assert.ok(json.recommendations.some(item => /geo-restriction/.test(item.action)));

  const summary = run('analyze-patterns.mjs', ['--summary', '--min-threshold', '3'], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(summary.status, 0);
  for (const heading of ['SCORE BY OUTCOME', 'TOP BLOCKERS', 'REMOTE POLICY', 'TOP TECH STACK GAPS', 'SCORE THRESHOLD', 'RECOMMENDATIONS']) {
    assert.match(summary.stdout, new RegExp(heading));
  }
});

// ── followup-cadence ──────────────────────────────────────────────────────────

test('followup-cadence exported helpers compute dates and urgency', () => {
  assert.equal(normalizeStatus('**Aplicado 2026-01-02**'), 'applied');
  assert.equal(normalizeStatus('Interview'), 'interview');
  assert.equal(parseDate('nope'), null);
  assert.equal(parseDate(''), null);
  assert.equal(parseDate(' 2026-01-05 ').toISOString().slice(0, 10), '2026-01-05');
  assert.equal(daysBetween(parseDate('2026-01-01'), parseDate('2026-01-11')), 10);
  assert.equal(addDays(parseDate('2026-01-30'), 3), '2026-02-02');
  assert.equal(computeUrgency('applied', 10, null, 2), 'cold');
  assert.equal(computeUrgency('applied', 10, null, 0), 'overdue');
  assert.equal(computeUrgency('applied', 20, 8, 1), 'overdue');
  assert.equal(computeUrgency('applied', 2, null, 0), 'waiting');
  assert.equal(computeUrgency('responded', 0, null, 0), 'urgent');
  assert.equal(computeUrgency('responded', 5, null, 0), 'overdue');
  assert.equal(computeUrgency('responded', 2, null, 0), 'waiting');
  assert.equal(computeUrgency('interview', 2, null, 0), 'overdue');
  assert.equal(computeUrgency('interview', 0, null, 0), 'waiting');
  assert.equal(computeUrgency('offer', 0, null, 0), 'waiting');
  assert.equal(computeNextFollowupDate('applied', '2026-01-01', null, 2), null);
  assert.equal(computeNextFollowupDate('applied', '2026-01-01', null, 0), '2026-01-08');
  assert.equal(computeNextFollowupDate('applied', '2026-01-01', '2026-01-10', 1), '2026-01-17');
  assert.equal(computeNextFollowupDate('applied', '2026-01-01', null, 1), '2026-01-08');
  assert.equal(computeNextFollowupDate('responded', '2026-01-01', '2026-01-04', 1), '2026-01-07');
  assert.equal(computeNextFollowupDate('responded', '2026-01-01', null, 0), '2026-01-04');
  assert.equal(computeNextFollowupDate('interview', '2026-01-01', null, 0), '2026-01-02');
  assert.equal(computeNextFollowupDate('offer', '2026-01-01', null, 0), null);
});

test('followup-cadence CLI builds the dashboard from the tracker and follow-ups', () => {
  let result = run('followup-cadence.mjs', ['--summary'], { env: { CAREER_OPS_ROOT: workspace('followup-empty') } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /No applications found/);

  const quiet = workspaceWith(`${HEADER}${row(1, '2026-01-01', 'A', 'R', '3/5', 'Evaluated')}\n`, 'followup-quiet');
  result = run('followup-cadence.mjs', ['--summary'], { env: { CAREER_OPS_ROOT: quiet } });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /No active applications to track/);

  const ws = workspace('followup');
  write(path.join(ws, 'reports/001-a.md'), '# A');
  write(path.join(ws, 'data/applications.md'), `${HEADER}${[
    row(1, isoDaysAgo(10), 'Acme', 'Engineer', '4/5', 'Applied', '[001](../reports/001-a.md)', 'Emailed Jane Doe at jane@acme.example'),
    row(2, isoDaysAgo(30), 'Beta', 'Analyst', '4/5', 'Aplicado', '[002](reports/none.md)', 'contact: bob@beta.example'),
    row(3, isoDaysAgo(0), 'Gamma', 'Tech', '4/5', 'Responded'),
    row(4, isoDaysAgo(3), 'Delta', 'Designer', '4/5', 'Interview'),
    row(5, 'not-a-date', 'Eps', 'Role', '4/5', 'Applied'),
    row(6, isoDaysAgo(1), 'Zeta', 'Role', '4/5', 'Applied'),
  ].join('\n')}\n`);
  write(path.join(ws, 'data/follow-ups.md'), `| # | App | Date | Company | Role | Channel | Contact | Notes |\n|---|---|---|---|---|---|---|---|\n${[
    `| 1 | 2 | ${isoDaysAgo(20)} | Beta | Analyst | email | bob | first |`,
    `| 2 | 2 | ${isoDaysAgo(12)} | Beta | Analyst | email | bob | second |`,
    '| x | 2 | bad | Beta | Analyst | email | bob | ignored |',
  ].join('\n')}\n`);
  result = run('followup-cadence.mjs', [], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0, result.out);
  const json = JSON.parse(result.stdout);
  assert.equal(json.metadata.actionable, 5);
  const byCompany = Object.fromEntries(json.entries.map(entry => [entry.company, entry]));
  assert.equal(byCompany.Acme.urgency, 'overdue');
  assert.equal(byCompany.Acme.reportPath, '../reports/001-a.md', 'tracker-relative report path resolves');
  assert.deepEqual(byCompany.Acme.contacts, [{ email: 'jane@acme.example', name: 'Jane Doe' }]);
  assert.equal(byCompany.Beta.urgency, 'cold');
  assert.equal(byCompany.Beta.followupCount, 2);
  assert.equal(byCompany.Beta.reportPath, null);
  assert.equal(byCompany.Gamma.urgency, 'urgent');
  assert.equal(byCompany.Delta.urgency, 'overdue');
  assert.equal(byCompany.Zeta.urgency, 'waiting');
  assert.equal(json.entries[0].urgency, 'urgent', 'sorted by urgency');

  result = run('followup-cadence.mjs', ['--overdue-only', '--applied-days', '20'], { env: { CAREER_OPS_ROOT: ws } });
  const overdue = JSON.parse(result.stdout);
  assert.equal(overdue.cadenceConfig.applied_first, 20);
  assert.ok(overdue.entries.every(entry => ['urgent', 'overdue'].includes(entry.urgency)));
  assert.ok(!overdue.entries.some(entry => entry.company === 'Acme'), 'Acme is not overdue with a 20-day first follow-up');

  result = run('followup-cadence.mjs', ['--summary'], { env: { CAREER_OPS_ROOT: ws } });
  assert.match(result.stdout, /Follow-up Cadence Dashboard/);
  assert.match(result.stdout, /jane@acme\.example/);
  assert.match(result.stdout, /URGENT/);
});

// ── liveness-core ─────────────────────────────────────────────────────────────

test('classifyLiveness covers every verdict and stripHtmlToText drops scripts and styles', () => {
  const long = 'Role description. '.repeat(30);
  assert.equal(classifyLiveness({ status: 404 }).code, 'http_gone');
  assert.equal(classifyLiveness({ status: 410 }).result, 'expired');
  assert.equal(classifyLiveness({ status: 200, bodyText: 'Just a moment...' }).code, 'bot_challenge');
  assert.equal(classifyLiveness({ status: 403 }).code, 'access_blocked');
  assert.equal(classifyLiveness({ status: 503 }).code, 'access_blocked');
  assert.equal(classifyLiveness({ status: 200, finalUrl: 'https://x.test/jobs?error=true' }).code, 'expired_url');
  assert.equal(classifyLiveness({ status: 200, bodyText: 'Sorry, this job has expired.' }).code, 'expired_body');
  assert.equal(classifyLiveness({ status: 200, bodyText: long, applyControls: ['Aplikuj teraz'] }).code, 'apply_control_visible');
  assert.equal(classifyLiveness({ status: 200, bodyText: '42 jobs found' }).code, 'listing_page');
  assert.equal(classifyLiveness({ status: 200, bodyText: 'tiny' }).code, 'insufficient_content');
  assert.equal(classifyLiveness({ status: 200, bodyText: long, applyControls: ['Share'] }).code, 'no_apply_control');
  assert.equal(classifyLiveness().code, 'insufficient_content');
  assert.equal(stripHtmlToText('<style>p{}</style ><script>x()</script\t>A&nbsp;<b>B</b>'), 'A B');
});

// ── liveness-browser (fake pages) ─────────────────────────────────────────────

function fakePage(sequence) {
  const calls = [];
  let current = null;
  return {
    calls,
    async goto(url) {
      calls.push(url);
      current = typeof sequence === 'function' ? sequence(url) : sequence;
      if (current.throw) throw new Error(`${current.throw}\nmore`);
      return current.status === null ? null : { status: () => current.status ?? 200 };
    },
    async waitForTimeout(ms) { calls.push(`wait ${ms}`); },
    url: () => current.finalUrl || calls[0],
    // Run the page callbacks against a tiny DOM so their filtering logic executes.
    async evaluate(fn) {
      const previous = { document: globalThis.document, window: globalThis.window };
      const element = (props) => ({
        innerText: props.text, value: props.value, getAttribute: name => props[name] ?? null,
        closest: selector => (props.inNav && selector.includes('nav')) || (props.hidden && selector.includes('aria-hidden')) ? {} : null,
        getClientRects: () => props.rects ?? [{ width: 10, height: 10 }],
        style: { display: props.display || 'block', visibility: props.visibility || 'visible' },
      });
      const elements = (current.elements || []).map(element);
      globalThis.document = { body: current.body === undefined ? undefined : { innerText: current.body }, querySelectorAll: () => elements };
      globalThis.window = { getComputedStyle: el => el.style };
      try { return fn(); } finally { Object.assign(globalThis, previous); }
    },
  };
}

test('checkUrlLiveness guards URLs, classifies pages and keeps navigation errors uncertain', async () => {
  assert.deepEqual(rejectPrivateOrInvalid('not a url'), { code: 'invalid_url', reason: 'invalid URL' });
  assert.equal(rejectPrivateOrInvalid('ftp://jobs.example.test/1').code, 'unsupported_protocol');
  for (const host of ['localhost', '127.0.0.1', '10.0.0.1', '192.168.1.1', '172.20.0.1', '169.254.1.1', '[::1]', '[fc00::1]', '[fe80::1]']) {
    const verdict = rejectPrivateOrInvalid(`http://${host}/job`);
    if (host.startsWith('[')) assert.ok(verdict === null || verdict.code === 'blocked_host');
    else assert.equal(verdict?.code, 'blocked_host', host);
  }
  assert.equal(rejectPrivateOrInvalid('https://jobs.example.test/1'), null);

  const blocked = await checkUrlLiveness(fakePage({}), 'http://localhost/job');
  assert.equal(blocked.code, 'blocked_host');

  const page = fakePage({
    status: 200,
    body: 'A real posting. '.repeat(30),
    elements: [
      { text: 'Apply now', rects: [{ width: 20, height: 10 }] },
      { text: 'Apply (nav)', inNav: true },
      { text: 'Apply (hidden)', hidden: true },
      { text: 'Apply (display none)', display: 'none' },
      { text: 'Apply (no rects)', rects: [] },
      { text: '', value: '', 'aria-label': null },
    ],
  });
  const active = await checkUrlLiveness(page, 'https://jobs.example.test/1', { extraSettleMs: 5 });
  assert.equal(active.result, 'active');
  assert.ok(page.calls.includes('wait 2005'));

  const noBody = await checkUrlLiveness(fakePage({ status: null, body: undefined }), 'https://jobs.example.test/2');
  assert.equal(noBody.code, 'insufficient_content');

  const navError = await checkUrlLiveness(fakePage({ throw: 'Timeout 15000ms exceeded' }), 'https://jobs.example.test/3');
  assert.equal(navError.code, 'navigation_error');
  assert.equal(navError.reason, 'navigation error: Timeout 15000ms exceeded');
});

test('checkUrlLivenessWithFallback retries anti-bot walls in a lazily launched headed browser', async () => {
  assert.equal(isChallengeResult({ result: 'uncertain', code: 'bot_challenge' }), true);
  assert.equal(isChallengeResult({ result: 'expired', code: 'bot_challenge' }), false);
  assert.equal(isChallengeResult(null), false);
  assert.equal(jitteredDelayMs(0), 0);
  assert.equal(jitteredDelayMs(-5), 0);
  const delay = jitteredDelayMs(10);
  assert.ok(delay >= 10 && delay < 20);
  const started = Date.now();
  await sleep(5);
  assert.ok(Date.now() - started >= 4);

  const challenge = { status: 403, body: 'Attention Required! Cloudflare' };
  const live = { status: 200, body: 'Posting. '.repeat(50), elements: [{ text: 'Apply' }] };

  // No headed provider: the first verdict stands.
  assert.equal((await checkUrlLivenessWithFallback(fakePage(challenge), 'https://jobs.example.test/1')).code, 'bot_challenge');
  // Not a challenge: no retry.
  assert.equal((await checkUrlLivenessWithFallback(fakePage(live), 'https://jobs.example.test/1', { getHeadedPage: () => assert.fail('no retry') })).result, 'active');
  // Headed page unavailable.
  assert.equal((await checkUrlLivenessWithFallback(fakePage(challenge), 'https://jobs.example.test/1', { getHeadedPage: async () => null })).code, 'bot_challenge');
  // Headed retry clears the wall.
  assert.equal((await checkUrlLivenessWithFallback(fakePage(challenge), 'https://jobs.example.test/1', { getHeadedPage: async () => fakePage(live) })).result, 'active');
  // Headed retry still blocked.
  const still = await checkUrlLivenessWithFallback(fakePage(challenge), 'https://jobs.example.test/1', { getHeadedPage: async () => fakePage(challenge) });
  assert.match(still.reason, /headed retry also blocked/);

  // The provider launches once, reuses the page, and degrades to null without a display.
  let launches = 0; let closed = 0;
  const chromium = { async launch({ headless }) { launches++; assert.equal(headless, false); return { async newContext(options) { assert.deepEqual(options, LIVENESS_CONTEXT_OPTIONS); return { async newPage() { return { id: 'headed' }; } }; }, async close() { closed++; throw new Error('already closed'); } }; } };
  const provider = createHeadedPageProvider(chromium);
  const first = await provider.get();
  assert.equal(first, await provider.get());
  assert.equal(launches, 1);
  await provider.close();
  assert.equal(closed, 1);
  await provider.close();
  const failing = createHeadedPageProvider({ async launch() { launches++; throw new Error('no display'); } });
  assert.equal(await failing.get(), null);
  assert.equal(await failing.get(), null);
  assert.equal(launches, 2, 'a failed launch is not retried');

  const page = await newLivenessPage({ async newContext(options) { return { async newPage() { return { options }; } }; } });
  assert.deepEqual(page.options, LIVENESS_CONTEXT_OPTIONS);
});

// ── check-liveness CLI ────────────────────────────────────────────────────────

test('check-liveness rejects bad usage', () => {
  let result = run('check-liveness.mjs');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage:/);
  result = run('check-liveness.mjs', ['--bogus', 'https://x.test']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown flag\(s\): --bogus/);
  result = run('check-liveness.mjs', ['--no-playwright', '--file', path.join(TMP, 'missing.txt')]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Fatal:/);
});

test('check-liveness --no-playwright classifies fetched pages without a browser', () => {
  const urls = write(path.join(TMP, 'urls.txt'), [
    '# comment',
    'https://jobs.example.test/live',
    'https://jobs.example.test/gone',
    'https://jobs.example.test/spa',
    'https://jobs.example.test/offline',
    'http://127.0.0.1/admin',
    '',
  ].join('\n'));
  const routes = {
    '/live': { type: 'text/html', body: `<html><body><p>${'Great job. '.repeat(40)}</p><a href="/apply"><span>Apply</span> now</a><input type="submit" value="Go"></body></html>` },
    '/gone': { status: 404, type: 'text/html', body: 'Not found' },
    '/spa': { type: 'text/html', body: '<div id="root"></div><script>render()</script>' },
    '/offline': { throw: 'getaddrinfo ENOTFOUND jobs.example.test\nstack' },
  };
  const result = run('check-liveness.mjs', ['--no-playwright', '--throttle=1', '--file', urls], { fakes: true, env: { FAKE_FETCH_ROUTES: JSON.stringify(routes) } });
  assert.equal(result.status, 1, result.out);
  assert.match(result.stdout, /Checking 5 URL\(s\)\.\.\. \(http-only, no browser, throttle ~0\.001-0\.002s\)/);
  assert.match(result.stdout, /✅ active\s+https:\/\/jobs\.example\.test\/live/);
  assert.match(result.stdout, /❌ expired\s+https:\/\/jobs\.example\.test\/gone/);
  assert.match(result.stdout, /thin HTML without JS rendering/);
  assert.match(result.stdout, /fetch error: getaddrinfo ENOTFOUND/);
  assert.match(result.stdout, /blocked host 127\.0\.0\.1/);
  assert.match(result.stdout, /Results: 1 active {2}1 expired {2}3 uncertain/);

  const allActive = run('check-liveness.mjs', ['--no-playwright', 'https://jobs.example.test/live'], { fakes: true, env: { FAKE_FETCH_ROUTES: JSON.stringify(routes) } });
  assert.equal(allActive.status, 0, allActive.out);
});

test('check-liveness drives Playwright with a headed fallback for anti-bot walls', () => {
  const log = path.join(TMP, 'pw-check.log');
  const routes = {
    '/live': { status: 200, body: 'Posting. '.repeat(50), controls: ['Apply now'] },
    '/walled': { status: 403, body: 'Just a moment...', headed: { status: 200, body: 'Posting. '.repeat(50), controls: ['Easy Apply'] } },
  };
  const env = { FAKE_PW_ROUTES: JSON.stringify(routes), FAKE_LOG: log };
  let result = run('check-liveness.mjs', ['https://jobs.example.test/live', 'https://jobs.example.test/walled'], { fakes: true, env });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /headed fallback on challenge/);
  const lines = read(log);
  assert.match(lines, /launch headless/);
  assert.match(lines, /goto headed https:\/\/jobs\.example\.test\/walled/);
  assert.match(lines, /close headed/);

  result = run('check-liveness.mjs', ['--no-fallback', 'https://jobs.example.test/walled'], { fakes: true, env });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /anti-bot challenge/);
});

// ── scan ──────────────────────────────────────────────────────────────────────

test('buildLocationFilter applies always_allow, block and allow tiers', () => {
  const pass = buildLocationFilter(null);
  assert.equal(pass('Anywhere'), true);
  const filter = buildLocationFilter({ always_allow: 'Remote', allow: ['USA', 42, '  '], block: ['france'] });
  assert.equal(filter(''), true);
  assert.equal(filter(undefined), true);
  assert.equal(filter('Remote, France'), true);
  assert.equal(filter('Paris, France'), false);
  assert.equal(filter('Austin, USA'), true);
  assert.equal(filter('Berlin, Germany'), false);
  const blockOnly = buildLocationFilter({ block: ['mars'] });
  assert.equal(blockOnly('Earth'), true);
});

function scanWorkspace({ pipeline = true } = {}) {
  const ws = workspace('scan');
  write(path.join(ws, 'portals.yml'), `
title_filter:
  positive: [engineer, analyst]
  negative: [intern]
location_filter:
  block: [mars]
tracked_companies:
  - name: Acme
    careers_url: https://job-boards.greenhouse.io/acme
  - name: Beta
    provider: greenhouse
    api: https://boards-api.greenhouse.io/v1/boards/beta/jobs
  - name: Broken
    provider: greenhouse
    api: https://boards-api.greenhouse.io/v1/boards/broken/jobs
  - name: Ghost
    provider: nonexistent
  - name: Searchy
    scan_method: websearch
    scan_query: "searchy careers engineer"
  - name: Off
    enabled: false
  - name: ""
  - just a string
`);
  if (pipeline) write(path.join(ws, 'data/pipeline.md'), '# Pipeline\n\n## Pendientes\n\n- [ ] https://jobs.example.test/seen | Old | Old\n\n## Procesadas\n');
  write(path.join(ws, 'data/scan-history.tsv'), 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\nhttps://jobs.example.test/history\t2026-01-01\tx\tx\tx\tadded\t\n');
  write(path.join(ws, 'data/applications.md'), `${HEADER}${row(1, '2026-01-01', 'Acme', 'Tracked Engineer', '3/5', 'Applied', '', 'https://jobs.example.test/tracked')}\n`);
  return ws;
}

const SCAN_ROUTES = {
  'boards/acme/jobs': { body: { jobs: [
    { title: 'Controls Engineer', absolute_url: 'https://jobs.example.test/acme-1', location: { name: 'Austin' } },
    { title: 'Engineering Intern', absolute_url: 'https://jobs.example.test/acme-2', location: { name: 'Austin' } },
    { title: 'Mars Engineer', absolute_url: 'https://jobs.example.test/acme-3', location: { name: 'Mars Base' } },
    { title: 'Tracked Engineer', absolute_url: 'https://jobs.example.test/acme-4', location: { name: 'Austin' } },
    { title: 'Seen Engineer', absolute_url: 'https://jobs.example.test/seen', location: { name: 'Austin' } },
    { title: 'History Engineer', absolute_url: 'https://jobs.example.test/history', location: { name: 'Austin' } },
    { title: 'Dup Engineer', absolute_url: 'https://jobs.example.test/acme-5', location: { name: '' } },
    { title: 'Dup Engineer', absolute_url: 'https://jobs.example.test/acme-5', location: { name: '' } },
    { title: 'Loopback Analyst', absolute_url: 'http://127.0.0.1/job', location: { name: 'Austin' } },
  ] } },
  'boards/beta/jobs': { body: { jobs: [
    { title: 'Data Analyst', absolute_url: 'https://jobs.example.test/beta-1', location: { name: 'Remote' } },
    { title: 'Expired Analyst', absolute_url: 'https://jobs.example.test/beta-gone', location: { name: 'Remote' } },
    { title: 'Quiet Analyst', absolute_url: 'https://jobs.example.test/beta-quiet', location: { name: 'Remote' } },
    { title: 'Flaky Analyst', absolute_url: 'https://jobs.example.test/beta-flaky', location: { name: 'Remote' } },
  ] } },
  'boards/broken/jobs': { status: 500, body: 'upstream down' },
};

test('scan writes new offers to the pipeline and scan history, deduping known roles', () => {
  const ws = scanWorkspace();
  const dry = run('scan.mjs', ['--dry-run'], { cwd: ws, fakes: true, env: { FAKE_FETCH_ROUTES: JSON.stringify(SCAN_ROUTES) } });
  assert.equal(dry.status, 0, dry.out);
  assert.match(dry.stdout, /dry run — no files will be written/);
  assert.match(dry.stdout, /dry run — run without --dry-run to save results/);
  assert.doesNotMatch(read(path.join(ws, 'data/pipeline.md')), /acme-1/);

  const result = run('scan.mjs', [], { cwd: ws, fakes: true, env: { FAKE_FETCH_ROUTES: JSON.stringify(SCAN_ROUTES) } });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Scanning 3 companies via providers \(0 local parser; 1 skipped/);
  assert.match(result.stdout, /Filtered by title:\s+1 removed/);
  assert.match(result.stdout, /Filtered by location:\s+1 removed/);
  assert.match(result.stdout, /Duplicates:\s+4 skipped/);
  assert.match(result.stdout, /New offers added:\s+7/);
  assert.match(result.stdout, /Agent\/WebSearch handoff: 1 company/);
  assert.match(result.stdout, /Ghost: unknown provider: nonexistent/);
  assert.match(result.stdout, /Broken: HTTP 500: upstream down/);
  assert.match(result.stderr, /missing or non-string 'name'/);
  const pipeline = read(path.join(ws, 'data/pipeline.md'));
  assert.match(pipeline, /## Pendientes\n\n- \[ \] https:\/\/jobs\.example\.test\/seen \| Old \| Old\n- \[ \] https:\/\/jobs\.example\.test\/acme-1 \| Acme \| Controls Engineer/);
  assert.ok(pipeline.indexOf('acme-1') < pipeline.indexOf('## Procesadas'));
  assert.match(read(path.join(ws, 'data/scan-history.tsv')), /https:\/\/jobs\.example\.test\/beta-1\t\d{4}-\d{2}-\d{2}\tgreenhouse-api\tData Analyst\tBeta\tadded\tRemote/);

  // A second scan finds nothing new.
  const again = run('scan.mjs', ['--company', 'acme'], { cwd: ws, fakes: true, env: { FAKE_FETCH_ROUTES: JSON.stringify(SCAN_ROUTES) } });
  assert.match(again.stdout, /New offers added:\s+0/);
});

test('scan works in a fresh workspace with no pipeline.md and with no Pendientes section', () => {
  const fresh = scanWorkspace({ pipeline: false });
  rmSync(path.join(fresh, 'data/scan-history.tsv'));
  const result = run('scan.mjs', ['--company', 'beta'], { cwd: fresh, fakes: true, env: { FAKE_FETCH_ROUTES: JSON.stringify(SCAN_ROUTES) } });
  assert.equal(result.status, 0, result.out);
  const pipeline = read(path.join(fresh, 'data/pipeline.md'));
  assert.match(pipeline, /## Pendientes\n\n- \[ \] https:\/\/jobs\.example\.test\/beta-1 \| Beta \| Data Analyst/);
  assert.match(read(path.join(fresh, 'data/scan-history.tsv')), /^url\tfirst_seen/);

  const noSection = scanWorkspace();
  write(path.join(noSection, 'data/pipeline.md'), '# Pipeline\n\n## Procesadas\n- [x] done\n');
  run('scan.mjs', ['--company', 'beta'], { cwd: noSection, fakes: true, env: { FAKE_FETCH_ROUTES: JSON.stringify(SCAN_ROUTES) } });
  const text = read(path.join(noSection, 'data/pipeline.md'));
  assert.ok(text.indexOf('## Pendientes') < text.indexOf('## Procesadas'));
});

test('scan --verify routes offers by liveness verdict', () => {
  const ws = scanWorkspace();
  const log = path.join(TMP, 'scan-verify.log');
  const pwRoutes = {
    'acme-1': { status: 200, body: 'Posting. '.repeat(50), controls: ['Apply'] },
    'acme-5': { status: 403, body: 'Just a moment', headed: { status: 200, body: 'Posting. '.repeat(50), controls: ['Apply'] } },
    'beta-1': { status: 200, body: 'Posting. '.repeat(50), controls: ['Apply'] },
    'beta-gone': { status: 404 },
    'beta-quiet': { status: 200, body: 'Posting without a button. '.repeat(30), controls: ['Share'] },
    'beta-flaky': { throw: 'Timeout' },
  };
  const result = run('scan.mjs', ['--verify', '--headed-fallback', '--throttle=1'], { cwd: ws, fakes: true, env: { FAKE_FETCH_ROUTES: JSON.stringify(SCAN_ROUTES), FAKE_PW_ROUTES: JSON.stringify(pwRoutes), FAKE_LOG: log } });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Expired \(verified\):\s+1 dropped/);
  assert.match(result.stdout, /No apply control:\s+1 dropped/);
  assert.match(result.stdout, /Invalid \(guarded\):\s+1 dropped/);
  assert.match(result.stdout, /New offers added:\s+4/, 'a navigation error stays in the pipeline for the next scan');
  const history = read(path.join(ws, 'data/scan-history.tsv'));
  assert.match(history, /beta-gone.*\tskipped_expired\t/);
  assert.match(history, /beta-quiet.*\tskipped_no_apply_control\t/);
  assert.match(history, /127\.0\.0\.1.*\tskipped_blocked_host\t/);
  assert.match(read(log), /goto headed https:\/\/jobs\.example\.test\/acme-5/);
  assert.doesNotMatch(read(path.join(ws, 'data/pipeline.md')), /beta-gone|beta-quiet/);

  const noLaunch = run('scan.mjs', ['--verify', '--company', 'beta'], { cwd: scanWorkspace(), fakes: true, env: { FAKE_FETCH_ROUTES: JSON.stringify(SCAN_ROUTES), FAKE_PW_LAUNCH_FAIL: '1' } });
  assert.equal(noLaunch.status, 1);
  assert.match(noLaunch.stderr, /--verify could not launch Chromium/);
});

test('scan fails clearly without portals.yml', () => {
  const ws = workspace('scan-none');
  const result = run('scan.mjs', [], { cwd: ws });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /portals\.yml not found/);
});

// ── scan-campaign ─────────────────────────────────────────────────────────────

test('scan-campaign reports new roles, remembers them and notifies on request', () => {
  const empty = workspace('campaign-empty');
  let result = run('scan-campaign.mjs', ['--data-root', empty], { cwd: empty });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /No sources configured/);

  const ws = workspace('campaign');
  write(path.join(ws, 'data/plainhand/workspace.json'), JSON.stringify({
    version: 1, revision: 0, profile: {}, provider: null, tasks: [], conversation: [], understanding: null, events: [],
    jobs: [{ company: 'Acme', title: 'Saved Engineer', url: 'https://jobs.example.test/saved' }],
    sources: [{ name: 'Acme', url: 'https://boards.greenhouse.io/acme' }, { name: 'Down', url: 'https://boards.greenhouse.io/down' }],
  }));
  write(path.join(ws, 'config/campaign.json'), JSON.stringify({ name: 'Spring', terms: ['ignored'] }));
  const routes = {
    'boards/acme/jobs': { body: { jobs: [
      { title: 'Controls Engineer', absolute_url: 'https://jobs.example.test/c1', location: { name: 'Austin, TX' } },
      { title: 'Saved Engineer', absolute_url: 'https://jobs.example.test/saved', location: { name: 'Austin, TX' } },
      { title: 'Accountant', absolute_url: 'https://jobs.example.test/c2', location: { name: 'Austin, TX' } },
    ] } },
    'boards/down/jobs': { status: 503, body: 'nope' },
  };
  const log = path.join(TMP, 'campaign.log');
  result = run('scan-campaign.mjs', ['--data-root', ws, '--terms', 'engineer, ', '--locations', 'Austin', '--name', 'Autumn', '--notify'], {
    cwd: ws, fakes: true, env: { FAKE_FETCH_ROUTES: JSON.stringify(routes), FAKE_LOG: log },
  });
  assert.equal(result.status, 1, 'a source error sets a failing exit code');
  assert.match(result.stdout, /1 new, 1 duplicates/);
  assert.match(result.stdout, /\+ Acme — Controls Engineer \(Austin, TX\)/);
  assert.match(result.stdout, /! Down: /);
  assert.match(result.stdout, /Notifications: \d+ delivered/);
  const history = JSON.parse(read(path.join(ws, 'data/plainhand/scan-history.json')));
  assert.ok(history.some(entry => entry.url === 'https://jobs.example.test/c1'));
  const reportDir = readdirSync(path.join(ws, 'output')).find(name => name.startsWith('scan-'));
  assert.ok(existsSync(path.join(ws, 'output', reportDir, 'report.json')));
  assert.match(read(log), /notify --app-name=Plainhand/);

  // The remembered role is not reported again.
  result = run('scan-campaign.mjs', ['--data-root', ws, '--terms', 'engineer'], { cwd: ws, fakes: true, env: { FAKE_FETCH_ROUTES: JSON.stringify(routes) } });
  assert.match(result.stdout, /^0 new/m);
});

// ── setup-captcha ─────────────────────────────────────────────────────────────

test('setup-captcha installs the local solver into the workspace with a fake Python', () => {
  const ws = workspace('captcha');
  const python = path.join(FAKEBIN, 'fake-python');
  // `python -m venv <dir>` creates <dir>/bin/python, a stand-in that "installs" and
  // prints the transcribe receipt.
  writeFileSync(python, `#!/bin/sh
if [ "$1" = "-m" ] && [ "$2" = "venv" ]; then
  /usr/bin/mkdir -p "$3/bin"
  printf '#!/bin/sh\\nif [ "$1" = "-m" ]; then echo installed; exit 0; fi\\necho downloading\\necho "{\\\\"model\\\\": \\\\"small.en\\\\", \\\\"device\\\\": \\\\"cpu\\\\"}"\\n' > "$3/bin/python"
  /usr/bin/chmod +x "$3/bin/python"
  exit 0
fi
exit 3
`);
  chmodSync(python, 0o755);
  const result = run('setup-captcha.mjs', ['--data-root', ws], { env: { PLAINHAND_SETUP_PYTHON: python } });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Local audio solver installed/);
  const receipt = JSON.parse(read(path.join(ws, 'data/plainhand/solver/ready.json')));
  assert.equal(receipt.model, 'small.en');
  assert.equal(receipt.package, 'faster-whisper==1.2.1');
});

// ── update-system ─────────────────────────────────────────────────────────────

function git(cwd, ...args) {
  return execFileSync(REAL_GIT, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.test' } }).trim();
}
function gitRepo(label, files) {
  const dir = workspace(label);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.test');
  git(dir, 'config', 'user.name', 'T');
  git(dir, 'config', 'commit.gpgsign', 'false');
  for (const [name, content] of Object.entries(files)) write(path.join(dir, name), content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

test('update-system stays out of the way on the Plainhand fork', () => {
  const ws = gitRepo('update-fork', { 'package.json': JSON.stringify({ name: 'plainhand' }), VERSION: '1.1.2 # x-release-please-version\n' });
  let result = run('update-system.mjs', ['check'], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout).status, 'fork');
  assert.equal(JSON.parse(result.stdout).local, '1.1.2');
  result = run('update-system.mjs', ['apply'], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Not applying upstream career-ops files/);
});

test('update-system check reads both version sources, and dismiss silences it', () => {
  const ws = gitRepo('update-check', { 'package.json': JSON.stringify({ name: 'career-ops' }), VERSION: '1.2.0\n' });
  const check = env => JSON.parse(run('update-system.mjs', [], { env: { CAREER_OPS_ROOT: ws, ...env } }).stdout);
  assert.deepEqual(check({}), { status: 'offline', local: '1.2.0' });
  assert.equal(check({ FAKE_CURL_VERSION: 'garbage' }).status, 'no-remote-version');
  assert.equal(check({ FAKE_CURL_RELEASE: '{not json' }).status, 'no-remote-version');
  assert.deepEqual(check({ FAKE_CURL_VERSION: '1.2.0' }), { status: 'up-to-date', local: '1.2.0', remote: '1.2.0' });
  const available = check({ FAKE_CURL_VERSION: '1.3.0', FAKE_CURL_RELEASE: JSON.stringify({ tag_name: 'v1.4.0', body: 'Changes' }) });
  assert.deepEqual(available, { status: 'update-available', local: '1.2.0', remote: '1.4.0', changelog: 'Changes' });
  assert.equal(check({ FAKE_CURL_RELEASE: JSON.stringify({ tag_name: 'v1.5.0' }) }).remote, '1.5.0');
  assert.equal(check({ FAKE_CURL_VERSION: '2.0.0', FAKE_CURL_RELEASE: JSON.stringify({ tag_name: 'v1.0.0' }) }).remote, '2.0.0');

  const dismissed = run('update-system.mjs', ['dismiss'], { env: { CAREER_OPS_ROOT: ws } });
  assert.match(dismissed.stdout, /Update check dismissed/);
  assert.deepEqual(check({}), { status: 'dismissed' });

  const usage = run('update-system.mjs', ['bogus'], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(usage.status, 1);
  assert.match(usage.stdout, /Usage:/);
  const versionless = workspace('update-noversion');
  write(path.join(versionless, 'package.json'), '{');
  assert.equal(JSON.parse(run('update-system.mjs', ['check'], { env: { CAREER_OPS_ROOT: versionless } }).stdout).local, '0.0.0');
});

test('update-system apply updates only system files, and rollback restores them', () => {
  const files = {
    'package.json': JSON.stringify({ name: 'career-ops' }),
    VERSION: '1.0.0\n',
    'modes/oferta.md': 'old mode\n',
    'cv.md': 'my cv\n',
    'modes/_profile.md': 'mine\n',
  };
  const ws = gitRepo('update-apply', files);
  const upstream = gitRepo('update-upstream', { ...files, VERSION: '1.1.0\n', 'modes/oferta.md': 'new mode\n', 'providers/new.mjs': 'export default {}\n' });
  const log = path.join(TMP, 'update.log');
  const env = { CAREER_OPS_ROOT: ws, FAKE_UPSTREAM: upstream, FAKE_LOG: log, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.test' };
  write(path.join(ws, '.update-dismissed'), 'x');
  git(ws, 'add', '.update-dismissed');
  git(ws, 'commit', '-q', '-m', 'dismissed');

  write(path.join(ws, '.update-lock'), 'busy');
  let result = run('update-system.mjs', ['apply', '--upstream'], { env });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Update already in progress/);
  rmSync(path.join(ws, '.update-lock'));

  result = run('update-system.mjs', ['apply'], { env });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Update complete: v1\.0\.0 → v1\.1\.0/);
  assert.equal(read(path.join(ws, 'modes/oferta.md')), 'new mode\n');
  assert.equal(read(path.join(ws, 'cv.md')), 'my cv\n');
  assert.ok(existsSync(path.join(ws, 'providers/new.mjs')));
  assert.equal(existsSync(path.join(ws, '.update-lock')), false);
  assert.equal(existsSync(path.join(ws, '.update-dismissed')), false);
  assert.match(read(log), /npm install --silent/);
  assert.match(git(ws, 'log', '-1', '--format=%s'), /auto-update system files to v1\.1\.0/);

  result = run('update-system.mjs', ['rollback'], { env });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Rollback complete/);
  assert.equal(read(path.join(ws, 'modes/oferta.md')), 'old mode\n');
  assert.equal(existsSync(path.join(ws, 'providers/new.mjs')), false, 'paths added after the backup are removed');
  assert.equal(read(path.join(ws, 'VERSION')), '1.0.0\n');

  const noBackups = gitRepo('update-nobackup', { 'package.json': JSON.stringify({ name: 'career-ops' }) });
  result = run('update-system.mjs', ['rollback'], { env: { CAREER_OPS_ROOT: noBackups } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No backup branches found/);
});

test('update-system apply leaves untracked user files alone and survives a failed npm install', () => {
  const files = { 'package.json': JSON.stringify({ name: 'career-ops' }), VERSION: '1.0.0\n', 'modes/oferta.md': 'old\n' };
  const ws = gitRepo('update-userfiles', files);
  const upstream = gitRepo('update-userfiles-up', { ...files, VERSION: '1.1.0\n', 'modes/oferta.md': 'new\n', 'writing-samples/README.md': 'docs\n', 'docs/x.md': 'doc\n' });
  write(path.join(ws, 'data/notes.md'), 'untracked before the update\n');
  const result = run('update-system.mjs', ['apply', '--upstream'], { env: { CAREER_OPS_ROOT: ws, FAKE_UPSTREAM: upstream, FAKE_NPM_STATUS: '1' } });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /npm install skipped/);
  assert.doesNotMatch(result.stderr, /SAFETY VIOLATION/, 'a system-owned README inside writing-samples/ is not a violation');
  assert.equal(read(path.join(ws, 'writing-samples/README.md')), 'docs\n');
  assert.equal(read(path.join(ws, 'data/notes.md')), 'untracked before the update\n');
  assert.equal(read(path.join(ws, 'modes/oferta.md')), 'new\n');
});

// ── plainhand-update ──────────────────────────────────────────────────────────

test('plainhand-update check compares the checkout VERSION with the newest remote tag', () => {
  const remote = gitRepo('ph-remote', { VERSION: '9.9.9\n' });
  git(remote, 'tag', 'v9.9.9');
  git(remote, 'tag', 'v1.0.0');
  let result = run('plainhand-update.mjs', ['check', '--remote', remote, '--json']);
  assert.equal(result.status, 0, result.out);
  const json = JSON.parse(result.stdout);
  assert.equal(json.kind, 'checkout');
  assert.equal(json.latest, 'v9.9.9');
  assert.equal(json.updateAvailable, true);
  result = run('plainhand-update.mjs', ['--remote', remote]);
  assert.match(result.stdout, /Version v9\.9\.9 is available/);

  const old = gitRepo('ph-old', { VERSION: '0.0.1\n' });
  git(old, 'tag', 'v0.0.1');
  result = run('plainhand-update.mjs', ['check', `--remote=${old}`]);
  assert.match(result.stdout, /This is the newest release/);

  const untagged = gitRepo('ph-untagged', { VERSION: '0.0.1\n' });
  result = run('plainhand-update.mjs', ['check', '--remote', untagged]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No release tag \(vX\.Y\.Z\) was found/);

  const offline = run('plainhand-update.mjs', ['check', '--remote', path.join(remote, 'missing'), '--json']);
  assert.equal(offline.status, 0, offline.out);
  assert.equal(JSON.parse(offline.stdout).latest, null, 'a failed remote check must not report the latest release');

});

test('plainhand-update status, migrate and rollback guards work on a synthetic workspace', () => {
  const ws = workspace('ph-data');
  let result = run('plainhand-update.mjs', ['status', '--data-root', ws, '--json']);
  assert.equal(result.status, 0, result.out);
  const status = JSON.parse(result.stdout);
  assert.equal(status.workspace, ws);
  assert.equal(status.lastUpdate, null);
  result = run('plainhand-update.mjs', ['status', '--data-root', ws]);
  assert.match(result.stdout, /Workspace /);
  assert.match(result.stdout, /State version/);

  result = run('plainhand-update.mjs', ['migrate', '--data-root', ws]);
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /nothing to migrate/i);
  result = run('plainhand-update.mjs', ['migrate', '--data-root', ws, '--json']);
  assert.ok(JSON.parse(result.stdout).status);

  // A recorded update shows in status; rollback refuses an unknown ref offline.
  write(path.join(ws, 'data/plainhand/backups/update-2026-01-01/UPDATE.json'), JSON.stringify({ at: '2026-01-01T00:00:00Z', version: '1.1.2', previousVersion: '1.1.1', previousRef: 'v0.0.0-missing' }));
  write(path.join(ws, 'data/plainhand/backups/update-2026-02-01/UPDATE.json'), '{broken');
  result = run('plainhand-update.mjs', ['status', '--data-root', ws]);
  assert.match(result.stdout, /Last update 2026-01-01T00:00:00Z: 1\.1\.1 → 1\.1\.2/);
  result = run('plainhand-update.mjs', ['rollback', '--data-root', ws, '--offline']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /v0\.0\.0-missing is not in this checkout and --offline was given/);

  const blank = workspace('ph-blank');
  result = run('plainhand-update.mjs', ['rollback', '--data-root', blank]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No update record names the previous version/);
});

// A throwaway Plainhand checkout: the updater and plainhand/ are symlinks to this
// checkout's code, so PLAINHAND_APP_ROOT can point the real updater at it.
function linkCode(dir) {
  mkdirSync(path.join(dir, 'lib'), { recursive: true });
  for (const file of ['plainhand-update.mjs', 'update-lock.mjs', 'npm-command.mjs', 'process-tree.mjs']) {
    symlinkSync(path.join(ROOT, 'lib', file), path.join(dir, 'lib', file));
  }
  symlinkSync(path.join(ROOT, 'plainhand'), path.join(dir, 'plainhand'));
}
function plainhandCheckout() {
  const app = gitRepo('ph-app', { VERSION: '0.9.0\n', 'package-lock.json': '{"v":0}\n' });
  git(app, 'tag', 'v0.9.0');
  linkCode(app);
  write(path.join(app, 'VERSION'), '1.0.0\n');
  git(app, 'add', '-A');
  git(app, 'commit', '-q', '-m', 'updater');
  git(app, 'tag', 'v1.0.0');
  write(path.join(app, 'VERSION'), '1.1.0 # release\n');
  write(path.join(app, 'package-lock.json'), '{"v":1}\n');
  git(app, 'commit', '-q', '-am', 'release');
  git(app, 'tag', 'v1.1.0');
  git(app, 'checkout', '-q', 'v1.0.0');
  return app;
}

test('plainhand-update apply and rollback move a checkout between release tags', () => {
  const app = plainhandCheckout();
  const ws = workspace('ph-apply-data');
  const log = path.join(TMP, 'ph-apply.log');
  const env = { PLAINHAND_APP_ROOT: app, FAKE_LOG: log };
  const update = (...args) => run('plainhand-update.mjs', [...args, '--data-root', ws], { env });

  let result = update('apply', '--remote', app, '--json');
  assert.equal(result.status, 0, result.out);
  const applied = JSON.parse(result.stdout.trim().split('\n').pop());
  assert.equal(applied.status, 'updated');
  assert.equal(applied.version, '1.1.0');
  assert.equal(applied.previousVersion, '1.0.0');
  assert.ok(applied.steps.some(step => step.step === 'install dependencies'));
  assert.match(read(log), /npm ci --no-audit --no-fund/);
  const record = JSON.parse(read(path.join(ws, applied.record, 'UPDATE.json')));
  assert.equal(record.status, 'complete');

  result = update('apply', '--remote', app);
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Already at v1\.1\.0/);
  assert.match(result.stdout, /no workspace yet/);
  assert.match(result.stdout, /Plainhand 1\.1\.0 is already installed/);
  assert.doesNotMatch(result.stdout, /Update record: /, 'a no-op apply records nothing for rollback');

  result = update('status');
  assert.match(result.stdout, /Last update .*: 1\.0\.0 → 1\.1\.0/);

  result = update('rollback', '--json');
  assert.equal(result.status, 0, result.out);
  assert.equal(JSON.parse(result.stdout.trim().split('\n').pop()).status, 'rolled back');
  assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.0.0'));
  // The rollback was journaled before the code changed, and closed when it finished.
  const journals = readdirSync(path.join(ws, 'data/plainhand/backups'))
    .map(name => { try { return JSON.parse(read(path.join(ws, 'data/plainhand/backups', name, 'UPDATE.json'))); } catch { return null; } })
    .filter(entry => entry?.kind === 'rollback');
  assert.equal(journals.length, 1);
  assert.equal(journals[0].status, 'rolled back');
  assert.equal(journals[0].fromVersion, '1.1.0');
  assert.equal(journals[0].targetVersion, '1.0.0');

  result = update('rollback', '--version', 'v1.1.0', '--no-install');
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Rolled back to Plainhand 1\.1\.0/);
  assert.match(result.stdout, /workspace state/);
});

test('plainhand-update rollback switches the code first and never downgrades the workspace when the code switch fails', () => {
  const app = plainhandCheckout();
  const ws = workspace('ph-rollback-order');
  const update = (args, extra = {}) => run('plainhand-update.mjs', [...args, '--data-root', ws], { env: { PLAINHAND_APP_ROOT: app, ...extra } });
  let result = update(['apply', '--version', 'v1.1.0', '--no-migrate']);
  assert.equal(result.status, 0, result.out);
  // A workspace at state version 2 (what 1.2.0+ writes); release 1.0.0 understands 1.
  const stateFile = path.join(ws, 'data/plainhand/workspace.json');
  const state = JSON.stringify({ version: 2, revision: 3, profile: {}, jobs: [], sources: [], tasks: [], conversation: [], events: [] }, null, 2) + '\n';
  write(stateFile, state);

  // npm ci fails for the previous release: the code is put back on 1.1.0 and the state is untouched.
  result = update(['rollback', '--version', 'v1.0.0'], { FAKE_NPM_STATUS: '1' });
  assert.equal(result.status, 1, result.out);
  assert.match(result.stderr, /npm ci failed/);
  assert.match(result.stderr, /stopped before changing your workspace state/);
  assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.1.0'), 'the newer code is back in place');
  assert.equal(read(stateFile), state, 'the workspace state was not downgraded');
});

test('plainhand-update undoes a checkout switch that was cut off before it finished', () => {
  const app = plainhandCheckout();
  const ws = workspace('ph-interrupted');
  const previousRef = git(app, 'rev-parse', 'v1.0.0');
  const ref = git(app, 'rev-parse', 'v1.1.0');
  // The journal entry an update writes before switching, then the switch, then nothing:
  // the process was killed before npm ci or the migration.
  write(path.join(ws, 'data/plainhand/backups/update-2026-03-01T00-00-00-000Z/UPDATE.json'), JSON.stringify({ kind: 'update', install: 'checkout', previousRef, previousVersion: '1.0.0', ref, version: '1.1.0', status: 'switching' }));
  git(app, 'checkout', '-q', '--detach', ref);

  const result = run('plainhand-update.mjs', ['apply', '--version', 'v1.0.0', '--no-migrate', '--data-root', ws], { env: { PLAINHAND_APP_ROOT: app } });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /did not finish\. Returning the code to 1\.0\.0/);
  assert.equal(git(app, 'rev-parse', 'HEAD'), previousRef);
  const record = JSON.parse(read(path.join(ws, 'data/plainhand/backups/update-2026-03-01T00-00-00-000Z/UPDATE.json')));
  assert.equal(record.status, 'recovered');
  // A recovered (never finished) update is not something to roll back from.
  const status = run('plainhand-update.mjs', ['status', '--data-root', ws], { env: { PLAINHAND_APP_ROOT: app } });
  assert.doesNotMatch(status.stdout, /Last update/);
});

test('plainhand-update undoes a rollback that was cut off half-way: code and saved state go back together', () => {
  const app = plainhandCheckout();
  const ws = workspace('ph-interrupted-rollback');
  const fromRef = git(app, 'rev-parse', 'v1.1.0');
  const targetRef = git(app, 'rev-parse', 'v1.0.0');
  const log = path.join(TMP, 'ph-interrupted-rollback.log');
  // The state the newer release wrote, copied aside by the rollback before it stepped the
  // state down; then the process died with the code on 1.0.0 and the state half-changed.
  const newer = JSON.stringify({ version: 2, revision: 7, profile: { name: 'Newer' }, jobs: [], sources: [], tasks: [], conversation: [], events: [] }, null, 2) + '\n';
  write(path.join(ws, 'data/plainhand/backups/rollback-2026-04-01/workspace.json'), newer);
  write(path.join(ws, 'data/plainhand/workspace.json'), '{"version":1,"half":true}\n');
  write(path.join(ws, 'data/plainhand/backups/update-2026-04-01T00-00-00-000Z/UPDATE.json'), JSON.stringify({ kind: 'rollback', install: 'checkout', fromRef, fromVersion: '1.1.0', targetRef, targetVersion: '1.0.0', stage: 'restoring', snapshot: 'data/plainhand/backups/rollback-2026-04-01/workspace.json', status: 'rolling-back' }));
  git(app, 'checkout', '-q', '--detach', targetRef);

  const result = run('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], { env: { PLAINHAND_APP_ROOT: app, FAKE_LOG: log } });
  assert.equal(result.status, 0, result.out);
  assert.match(result.out, /earlier rollback .*did not finish/);
  assert.equal(git(app, 'rev-parse', 'HEAD'), fromRef, 'the code is back on the version the rollback started from');
  assert.match(read(log), /npm ci/, 'its components were reinstalled');
  assert.equal(read(path.join(ws, 'data/plainhand/workspace.json')), newer, 'the saved state matches that code again');
  const record = JSON.parse(read(path.join(ws, 'data/plainhand/backups/update-2026-04-01T00-00-00-000Z/UPDATE.json')));
  assert.equal(record.status, 'recovered');
});

test('plainhand-update apply refuses unsafe moves and reverts a failed install', () => {
  const app = plainhandCheckout();
  const ws = workspace('ph-guard-data');
  const update = (args, extra = {}) => run('plainhand-update.mjs', [...args, '--data-root', ws], { env: { PLAINHAND_APP_ROOT: app, ...extra } });

  let result = update(['apply', '--version', 'v0.9.0']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /v0\.9\.0 predates the Plainhand updater/);

  result = update(['apply', '--version', 'v9.9.9', '--offline']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /v9\.9\.9 is not in this checkout and --offline was given/);

  result = update(['apply', '--version', 'v1.1.0'], { FAKE_NPM_STATUS: '1' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /npm ci failed/);
  assert.match(result.stderr, /switched back to 1\.0\.0/);
  assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.0.0'));

  result = update(['apply', '--version', 'v1.1.0', '--no-install', '--no-migrate', '--json']);
  assert.equal(result.status, 0, result.out);
  assert.ok(JSON.parse(result.stdout).steps.some(step => step.skipped));

  // A development commit ahead of the newest tag is never moved backwards.
  write(path.join(app, 'dev.txt'), 'dev\n');
  git(app, 'add', 'dev.txt');
  git(app, 'commit', '-q', '-m', 'dev');
  result = update(['apply', '--remote', app]);
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /already newer than the latest release v1\.1\.0/);

  write(path.join(app, 'VERSION'), 'edited\n');
  result = update(['apply', '--remote', app]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /This checkout has changes to versioned files/);
});

test('plainhand-update drives the installer for installs without git history', () => {
  const app = workspace('ph-installer');
  linkCode(app);
  write(path.join(app, 'VERSION'), '1.0.0\n');
  // The updater checks that the installed app loads: its server module must import cleanly
  // and export createPlainhand, and its launcher must be there.
  write(path.join(app, 'plainhand-server.mjs'), 'export function createPlainhand() {}\n');
  write(path.join(app, 'bin', 'plainhand.mjs'), '');
  mkdirSync(path.join(app, 'node_modules'), { recursive: true });
  // The stand-in installer "installs" the requested version by rewriting VERSION.
  write(path.join(app, 'install.sh'), `[ -n "$FAKE_INSTALL_STATUS" ] && exit "$FAKE_INSTALL_STATUS"
v="\${PLAINHAND_VERSION#v}"; [ "$v" = "latest" ] && v=2.0.0
printf '%s\\n' "$v" > "${app}/VERSION"
`);
  const ws = workspace('ph-installer-data');
  const update = (args, extra = {}) => run('plainhand-update.mjs', [...args, '--data-root', ws], { env: { PLAINHAND_APP_ROOT: app, ...extra } });

  let result = update(['check', '--json'], { FAKE_CURL_RELEASE: JSON.stringify({ tag_name: 'v2.0.0' }) });
  assert.deepEqual(JSON.parse(result.stdout), { kind: 'installer', version: '1.0.0', latest: 'v2.0.0', updateAvailable: true });
  result = update(['check']);
  assert.match(result.stdout, /No release tag found/);
  result = update(['check'], { FAKE_CURL_RELEASE: '{bad' });
  assert.match(result.stdout, /No release tag found/);

  assert.match(update(['apply', '--offline']).stderr, /Installing a release needs the network/);
  // Offline (GitHub unreachable): one plain sentence, the installer never runs, nothing changes.
  result = update(['apply'], { FAKE_INSTALL_STATUS: '4' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /could not reach GitHub to find the newest release\. Check your internet connection, then run plainhand update again\. Nothing was changed\./);
  assert.doesNotMatch(result.out, /PLAINHAND_VERSION|The installer did not finish/);
  assert.equal(read(path.join(app, 'VERSION')), '1.0.0\n');
  // The API rate-limited (it fails) but GitHub answers: the release page's redirect names it.
  result = update(['apply', '--json'], { FAKE_CURL_LATEST_TAG: 'v1.9.0' });
  assert.equal(result.status, 0, result.out);
  assert.equal(JSON.parse(result.stdout.trim().split('\n').pop()).version, '1.9.0');
  write(path.join(app, 'VERSION'), '1.0.0\n');
  const release = { FAKE_CURL_RELEASE: JSON.stringify({ tag_name: 'v2.0.0' }) };
  result = update(['apply'], { ...release, FAKE_INSTALL_STATUS: '4' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /The installer did not finish/);

  result = update(['apply', '--version', '1.5.0']);
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Plainhand 1\.5\.0 installed/);
  assert.equal(read(path.join(app, 'VERSION')), '1.5.0\n');

  result = update(['apply', '--json'], release);
  assert.equal(JSON.parse(result.stdout.trim().split('\n').pop()).version, '2.0.0');

  // An installed app whose server does not load (a module it imports is missing) is not
  // treated as a finished update.
  write(path.join(app, 'plainhand-server.mjs'), "import './plainhand/gone-module.mjs';\nexport function createPlainhand() {}\n");
  result = run('plainhand-update.mjs', ['apply', '--version', '2.0.1', '--data-root', workspace('ph-installer-broken')], { env: { PLAINHAND_APP_ROOT: app } });
  assert.equal(result.status, 1, result.out);
  assert.match(result.stderr, /does not start/);
  write(path.join(app, 'plainhand-server.mjs'), 'export function createPlainhand() {}\n');
  write(path.join(app, 'VERSION'), '2.0.0\n');

  result = update(['rollback']);
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /PLAINHAND_VERSION=v1\.5\.0/);
  assert.equal(read(path.join(app, 'VERSION')), '1.5.0\n');
  result = update(['rollback'], { FAKE_INSTALL_STATUS: '2' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /The previous version could not be installed/);

  const fresh = workspace('ph-installer-fresh');
  result = run('plainhand-update.mjs', ['rollback', '--data-root', fresh], { env: { PLAINHAND_APP_ROOT: app } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /This install has no previous version recorded/);
});

// ── score-calibration CLI ─────────────────────────────────────────────────────

test('score-calibration writes a calibration report for a workspace', () => {
  const ws = workspace('calibration');
  write(path.join(ws, 'data/plainhand/workspace.json'), JSON.stringify({
    version: 1, revision: 0, profile: {}, provider: null, sources: [], tasks: [], conversation: [], understanding: null, events: [],
    jobs: [
      { company: 'A', title: 'Engineer', status: 'Interview', evaluation: { score: 4.6 }, appliedAt: '2026-01-01' },
      { company: 'B', title: 'Analyst', status: 'Rejected', evaluation: { score: 3.2 }, appliedAt: '2026-01-02' },
    ],
  }));
  const result = run('score-calibration.mjs', ['--data-root', ws], { cwd: ws });
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Insufficient data|Calibration report written/);
  const dir = readdirSync(path.join(ws, 'output')).find(name => name.startsWith('calibration-'));
  assert.match(read(path.join(ws, 'output', dir, 'SUMMARY.md')), /\| Band \| Evaluated \|/);
  assert.ok(JSON.parse(read(path.join(ws, 'output', dir, 'report.json'))).bands.length > 0);
});

// ── round 4 audit: the CLI updater and a running server ──────────────────────

// Like run(), but asynchronous, so a loopback server in this process can answer it. An
// absolute `script` runs that file instead of this checkout's lib/ copy.
function runAsync(script, args = [], { env = {}, cwd = TMP, timeout = 120000 } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.isAbsolute(script) ? script : path.join(LIB, script), ...args], {
      cwd,
      env: { ...process.env, PATH: `${FAKEBIN}${path.delimiter}${process.env.PATH}`, CAREER_OPS_TRACKER: '', CAREER_OPS_ADDITIONS: '', CAREER_OPS_ROOT: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.once('close', status => { clearTimeout(timer); resolve({ status, stdout, stderr, out: stdout + stderr }); });
  });
}

test('plainhand-update refuses before touching the workspace when a running server does not confirm freeze-drain', async () => {
  let answer = { status: 404, body: { error: 'Not found.' } };
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.writeHead(answer.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(answer.body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    for (const [label, reply] of [['404 (a running v1.4.0 server)', { status: 404, body: { error: 'Not found.' } }], ['200 without ok', { status: 200, body: { frozen: true } }], ['500', { status: 500, body: { error: 'x' } }]]) {
      answer = reply;
      const app = plainhandCheckout();
      const ws = workspace('ph-freeze-refused');
      const fromRef = git(app, 'rev-parse', 'v1.1.0');
      const targetRef = git(app, 'rev-parse', 'v1.0.0');
      // A rollback cut off half-way: the next run would restore the snapshot and the code.
      const newer = JSON.stringify({ version: 2, revision: 7, profile: { name: 'Newer' }, jobs: [], sources: [], tasks: [], conversation: [], events: [] }, null, 2) + '\n';
      const half = '{"version":1,"half":true}\n';
      const journal = path.join(ws, 'data/plainhand/backups/update-2026-04-01T00-00-00-000Z/UPDATE.json');
      write(path.join(ws, 'data/plainhand/backups/rollback-2026-04-01/workspace.json'), newer);
      write(path.join(ws, 'data/plainhand/workspace.json'), half);
      const journalText = JSON.stringify({ kind: 'rollback', install: 'checkout', fromRef, fromVersion: '1.1.0', targetRef, targetVersion: '1.0.0', stage: 'restoring', snapshot: 'data/plainhand/backups/rollback-2026-04-01/workspace.json', status: 'rolling-back' });
      write(journal, journalText);
      git(app, 'checkout', '-q', '--detach', targetRef);
      // The live server this workspace names: this test process, on the loopback port.
      write(path.join(ws, 'data/plainhand/local-api.json'), JSON.stringify({ port: server.address().port, pid: process.pid, mcpToken: 'token' }));

      for (const args of [['apply', '--version', 'v1.1.0', '--no-migrate'], ['rollback', '--version', 'v1.0.0']]) {
        const before = requests.length;
        const result = await runAsync('plainhand-update.mjs', [...args, '--data-root', ws], { env: { PLAINHAND_APP_ROOT: app } });
        assert.equal(result.status, 1, `${label} ${args[0]}: ${result.out}`);
        assert.ok(requests.slice(before).includes('POST /api/internal/freeze-drain'), 'the server was asked first');
        assert.match(result.stderr, /Plainhand is running .*Nothing was changed\. Stop Plainhand first \(type plainhand stop\), then run the (update|rollback) again\./);
        if (reply.status === 404) assert.match(result.stderr, /older version/);
        assert.equal(read(path.join(ws, 'data/plainhand/workspace.json')), half, `${label} ${args[0]}: the workspace state was not restored or changed`);
        assert.equal(read(journal), journalText, `${label} ${args[0]}: the pending journal was left for a later run`);
        assert.equal(git(app, 'rev-parse', 'HEAD'), targetRef, `${label} ${args[0]}: the code was not switched`);
      }
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
});

// A fake npm whose `ci` starts a SIGTERM-ignoring grandchild in its process group, then
// ignores SIGTERM itself and never finishes. Paths come in through the environment.
const STUBBORN_NPM_GRANDCHILD = "const { appendFileSync } = require('node:fs'); process.on('SIGTERM', () => {}); appendFileSync(process.env.NPM_GRANDCHILDREN, process.pid + '\\n'); setInterval(() => appendFileSync(process.env.NPM_MARKERS, 'x'), 20);";
test('a timed-out npm ci is waited for until its whole process group is gone', { skip: process.platform === 'win32', timeout: 120000 }, async () => {
  const bin = path.join(TMP, 'stubborn-npm-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\nnode -e "$STUBBORN_NPM_SCRIPT" &\ntrap \'\' TERM\nwhile :; do sleep 1; done\n');
  chmodSync(path.join(bin, 'npm'), 0o755);
  const app = plainhandCheckout();
  const ws = workspace('ph-npm-group');
  const children = path.join(TMP, 'npm-grandchildren');
  const markers = path.join(TMP, 'npm-markers');
  writeFileSync(children, '');
  writeFileSync(markers, '');
  const result = await runAsync('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], {
    env: {
      PLAINHAND_APP_ROOT: app,
      PATH: `${bin}${path.delimiter}${FAKEBIN}${path.delimiter}${process.env.PATH}`,
      PLAINHAND_NPM_CI_TIMEOUT_MS: '1500', PLAINHAND_NPM_KILL_GRACE_MS: '300',
      STUBBORN_NPM_SCRIPT: STUBBORN_NPM_GRANDCHILD, NPM_GRANDCHILDREN: children, NPM_MARKERS: markers,
    },
  });
  assert.equal(result.status, 1, result.out);
  assert.match(result.stderr, /npm ci failed: it did not finish/);
  const pids = read(children).split('\n').filter(Boolean).map(Number);
  assert.ok(pids.length >= 1, 'the grandchild did start');
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), error => error.code === 'ESRCH', `grandchild ${pid} was gone before the update finished`);
  const size = readFileSync(markers).length;
  assert.ok(size > 0, 'the grandchild did run');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(readFileSync(markers).length, size, 'no marker was written after the update finished');
  assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.0.0'), 'the code is back on the previous version');
});

// Round 5 audit (Codex P1 #5, Claude P2-3): on Windows, the npm ci stop path used to call
// taskkill and report success without looking at anything. The updater runs here as if on
// Windows (a preload sets process.platform), with a taskkill that exits 128 without
// ending anything and a process snapshot that still lists a descendant whose parent (an
// intermediate npm process) is gone. The update must say npm ci could not be confirmed
// stopped, never carry on as if it were. Paths and the fake programs' code come in
// through the environment and files, never interpolated into a shell string.
const WIN32_PRELOAD = "Object.defineProperty(process, 'platform', { value: 'win32' });\n";
const HANGING_NPM_CLI = "require('node:fs').appendFileSync(process.env.NPM_RUNS, process.argv.slice(2).join(' ') + '\\n'); setInterval(() => {}, 1000);\n";
const FAKE_TASKKILL = "#!/bin/sh\necho \"$*\" >> \"$TASKKILL_LOG\"\nexit 128\n";
// The same fake PowerShell answers the lock's boot-time and process-start queries (a fixed
// boot, no start time) and the process snapshot.
const FAKE_SNAPSHOT = "#!/bin/sh\ncase \"$4\" in *Win32_OperatingSystem*) echo 2026-12-10T08:00:00.0000000Z; exit 0;; *ProcessId=*) exit 0;; esac\necho snapshot >> \"$TASKKILL_LOG\"\nexec node -e \"$SNAPSHOT_SCRIPT\"\n";
// A process started just now whose parent (999989) is no longer running.
const SNAPSHOT_SCRIPT = "const now = (Date.now() + 11644473600000) * 10000; process.stdout.write(JSON.stringify([{ ProcessId: 4, ParentProcessId: 0, Created: 1 }, { ProcessId: 999990, ParentProcessId: 999989, Created: now }]));";
test('on Windows a timed-out npm ci whose descendant survives is reported, not called stopped', { skip: process.platform === 'win32', timeout: 180000 }, async () => {
  const bin = path.join(TMP, 'win32-npm-bin');
  mkdirSync(bin, { recursive: true });
  const preload = path.join(bin, 'preload-win32.mjs');
  const npmCli = path.join(bin, 'npm-cli.js');
  writeFileSync(preload, WIN32_PRELOAD);
  writeFileSync(npmCli, HANGING_NPM_CLI);
  writeFileSync(path.join(bin, 'taskkill'), FAKE_TASKKILL);
  writeFileSync(path.join(bin, 'powershell.exe'), FAKE_SNAPSHOT);
  chmodSync(path.join(bin, 'taskkill'), 0o755);
  chmodSync(path.join(bin, 'powershell.exe'), 0o755);
  const taskkillLog = path.join(bin, 'taskkill.log');
  writeFileSync(taskkillLog, '');
  const app = plainhandCheckout();
  const ws = workspace('ph-win32-npm');
  const npmRuns = path.join(bin, 'npm-runs.log');
  writeFileSync(npmRuns, '');
  const started = Date.now();
  const env = {
    PLAINHAND_APP_ROOT: app,
    PATH: `${bin}${path.delimiter}${FAKEBIN}${path.delimiter}${process.env.PATH}`,
    NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
    npm_execpath: npmCli,
    PLAINHAND_NPM_CI_TIMEOUT_MS: '1000', PLAINHAND_NPM_KILL_GRACE_MS: '200',
    TASKKILL_LOG: taskkillLog, SNAPSHOT_SCRIPT, NPM_RUNS: npmRuns,
  };
  const result = await runAsync('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], { timeout: 170000, env });
  assert.equal(result.status, 1, result.out);
  assert.match(result.stderr, /npm ci could not be confirmed stopped/, result.out);
  // Round 6 audit (Codex P1 #4): a stuck npm ci is the end of the run. The error is typed
  // UPDATE_STUCK; the checkout is not switched back and no second npm ci runs while the
  // first one's processes may still be writing; the journal stays; both locks stay held.
  assert.match(result.stderr, /^stuck: UPDATE_STUCK$/m, 'the run reports itself stuck, not merely failed');
  assert.match(result.stderr, /Restart your computer, then run the update again/);
  assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.1.0'), 'the checkout was not switched back under a running npm');
  assert.equal(read(npmRuns).split('\n').filter(Boolean).length, 1, 'no second npm ci ran for the previous version');
  const journals = readdirSync(path.join(ws, 'data/plainhand/backups')).filter(name => name.startsWith('update-'));
  assert.equal(journals.length, 1, 'the update journal is still on disk');
  const journal = JSON.parse(read(path.join(ws, 'data/plainhand/backups', journals[0], 'UPDATE.json')));
  assert.equal(journal.status, 'switching', 'the journal still says the switch is unfinished, for the next run to undo');
  assert.equal(journal.stuck, true);
  const workspaceLock = JSON.parse(read(path.join(ws, 'data/plainhand/update.lock')));
  const installLock = JSON.parse(read(path.join(app, '.git', 'plainhand-install.lock')));
  assert.equal(workspaceLock.stuck, true, 'the workspace lock is still held, marked stuck');
  assert.equal(installLock.stuck, true, 'the install lock is still held, marked stuck');
  // The CLI has exited, but the locks outlive it: another update is refused at once.
  const again = await runAsync('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], { timeout: 60000, env });
  assert.equal(again.status, 1, again.out);
  assert.match(again.stderr, /could not stop everything it started.*Restart your computer/, again.out);
  assert.equal(read(npmRuns).split('\n').filter(Boolean).length, 1, 'the refused run started nothing');
  assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.1.0'));
  assert.doesNotMatch(result.out, /Plainhand is now on|"status":"updated"/, 'the update did not carry on');
  const calls = read(taskkillLog).split('\n').filter(Boolean);
  assert.ok(calls.includes('snapshot'), 'the process snapshot was taken');
  // A snapshot that could not be read fails at once; the orphan is waited for first.
  assert.ok(Date.now() - started >= 15_000, 'the updater waited for the orphan to go before giving up');
  const killed = calls.filter(line => line !== 'snapshot');
  assert.ok(killed.length >= 1 && killed.every(line => /^\/PID \d+ \/T \/F$/.test(line)), `taskkill was asked to end npm's tree: ${killed.join(' | ')}`);
  assert.ok(!killed.some(line => line.includes('999990')), 'the possible orphan was never killed blindly');
});

// Round 7 audit (Codex P1 #1, #2): the same Windows setup (taskkill exits 128, the snapshot
// keeps listing a possible orphan), used to check that a run which cannot be confirmed
// stopped always ends stuck with both locks still holding after the CLI exits: when the
// journal or the locks cannot be rewritten (a full disk), and when the run is stopped
// with Ctrl+C instead of timing out.
function windowsStuckSetup(label) {
  const bin = path.join(TMP, `win32-${label}-bin`);
  mkdirSync(bin, { recursive: true });
  const preload = path.join(bin, 'preload-win32.mjs');
  const npmCli = path.join(bin, 'npm-cli.js');
  writeFileSync(preload, WIN32_PRELOAD);
  writeFileSync(npmCli, HANGING_NPM_CLI);
  writeFileSync(path.join(bin, 'taskkill'), FAKE_TASKKILL);
  writeFileSync(path.join(bin, 'powershell.exe'), FAKE_SNAPSHOT);
  chmodSync(path.join(bin, 'taskkill'), 0o755);
  chmodSync(path.join(bin, 'powershell.exe'), 0o755);
  const taskkillLog = path.join(bin, 'taskkill.log');
  const npmRuns = path.join(bin, 'npm-runs.log');
  writeFileSync(taskkillLog, '');
  writeFileSync(npmRuns, '');
  const app = plainhandCheckout();
  const ws = workspace(`ph-win32-${label}`);
  const env = {
    PLAINHAND_APP_ROOT: app,
    PATH: `${bin}${path.delimiter}${FAKEBIN}${path.delimiter}${process.env.PATH}`,
    NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
    npm_execpath: npmCli,
    PLAINHAND_NPM_CI_TIMEOUT_MS: '1000', PLAINHAND_NPM_KILL_GRACE_MS: '200', PLAINHAND_NPM_CLOSE_WAIT_MS: '1000',
    TASKKILL_LOG: taskkillLog, SNAPSHOT_SCRIPT, NPM_RUNS: npmRuns,
  };
  const npmCount = () => read(npmRuns).split('\n').filter(Boolean).length;
  const locks = () => ({ workspace: path.join(ws, 'data/plainhand/update.lock'), install: path.join(app, '.git', 'plainhand-install.lock') });
  return { app, ws, env, npmCount, locks, taskkillLog };
}
// Round 9 audit (Codex P1-1, Codex P2): a timed-out npm ci whose stop cannot be confirmed
// (every SIGTERM/SIGKILL fails, so npm never exits and never closes) used to leave the CLI
// waiting for npm's close forever: no stuck journal, no stuck locks, no marker. And an
// unexpected error from kill(-pgid, 0) (EIO) used to count as "group gone". A preload
// makes every signal to npm fail (EPERM) and every group probe fail with EIO: the CLI must
// treat the group as alive, settle stuck promptly, and exit.
const FAILING_KILL_PRELOAD = `const real = process.kill.bind(process);
process.kill = (pid, signal) => {
  if (pid < 0) throw Object.assign(new Error('kill EIO'), { code: 'EIO', syscall: 'kill' });
  if (pid !== process.pid && signal !== 0) throw Object.assign(new Error('kill EPERM'), { code: 'EPERM', syscall: 'kill' });
  return real(pid, signal);
};
`;
// A fake npm that lets go of the CLI's output, records its pid (its own process group's
// id) and never finishes.
const UNKILLABLE_NPM = '#!/bin/sh\nexec >/dev/null 2>&1\necho $$ >> "$NPM_PIDS"\ntrap \'\' TERM\nwhile :; do sleep 1; done\n';
if (process.platform !== 'win32') {
  test('a timed-out npm ci that cannot be signalled ends the CLI stuck at once, never hanging', { timeout: 120000 }, async () => {
    const bin = path.join(TMP, 'unkillable-npm-bin');
    mkdirSync(bin, { recursive: true });
    const preload = path.join(bin, 'failing-kill.mjs');
    writeFileSync(preload, FAILING_KILL_PRELOAD);
    writeFileSync(path.join(bin, 'npm'), UNKILLABLE_NPM);
    chmodSync(path.join(bin, 'npm'), 0o755);
    const npmPids = path.join(bin, 'npm-pids');
    writeFileSync(npmPids, '');
    const app = plainhandCheckout();
    const ws = workspace('ph-unkillable-npm');
    try {
      const started = Date.now();
      const result = await runAsync('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], {
        timeout: 60000,
        env: {
          PLAINHAND_APP_ROOT: app,
          PATH: `${bin}${path.delimiter}${FAKEBIN}${path.delimiter}${process.env.PATH}`,
          NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
          PLAINHAND_NPM_CI_TIMEOUT_MS: '700', PLAINHAND_NPM_KILL_GRACE_MS: '200', PLAINHAND_NPM_CLOSE_WAIT_MS: '500', NPM_PIDS: npmPids,
        },
      });
      const took = Date.now() - started;
      assert.equal(result.status, 1, `the CLI exited nonzero on its own (it did not hang): ${result.out}`);
      assert.ok(took < 30_000, `the CLI settled promptly (${took} ms)`);
      assert.match(result.stderr, /npm ci could not be confirmed stopped/, result.out);
      assert.match(result.stderr, /^stuck: UPDATE_STUCK$/m, result.out);
      assert.equal(read(npmPids).split('\n').filter(Boolean).length, 1, 'npm ci ran once; no second npm ci was started');
      assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.1.0'), 'the checkout was not switched back under a running npm');
      const journals = readdirSync(path.join(ws, 'data/plainhand/backups')).filter(name => name.startsWith('update-'));
      assert.equal(journals.length, 1, 'the update journal is still on disk');
      const journal = JSON.parse(read(path.join(ws, 'data/plainhand/backups', journals[0], 'UPDATE.json')));
      assert.equal(journal.stuck, true, 'the journal says stuck');
      for (const file of [path.join(ws, 'data/plainhand/update.lock'), installLockPath(app)]) {
        const holder = JSON.parse(read(file));
        assert.equal(holder.stuck, true, `${file} is kept, marked stuck`);
        assert.equal(holder.durable, true, `${file} is still armed durable`);
      }
    } finally {
      for (const pid of read(npmPids).split('\n').filter(Boolean).map(Number)) {
        try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
      }
    }
  });
}

// The fake PowerShell reports this boot for the locks' boot id.
const FAKE_BOOT = 'boottime-2026-12-10T08:00:00.0000000Z';
function assertLocksHeldAfterExit(locks, what) {
  for (const [name, file] of Object.entries(locks)) {
    const holder = JSON.parse(read(file));
    assert.ok(holder.durable === true || holder.stuck === true, `${what}: the ${name} lock is durable or stuck: ${JSON.stringify(holder)}`);
    assert.throws(() => process.kill(holder.pid, 0), error => error.code === 'ESRCH', `${what}: the ${name} lock's owner (the CLI) has exited`);
    assert.equal(isLockStale(holder, { bootId: () => FAKE_BOOT }), false, `${what}: the ${name} lock is not stale in the same boot`);
    assert.equal(isUpdateLockActive(file, { bootId: () => FAKE_BOOT }), true, `${what}: the ${name} lock is active`);
    assert.equal(isLockStale(holder, { bootId: () => 'another-boot' }), true, `${what}: the ${name} lock is released by a restart`);
  }
}

test('on Windows a stuck npm ci stays stuck when the journal cannot be rewritten (disk full)', { skip: process.platform === 'win32', timeout: 180000 }, async () => {
  const { app, ws, env, npmCount, locks } = windowsStuckSetup('enospc-journal');
  const result = await runAsync('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], { timeout: 170000, env: { ...env, PLAINHAND_TEST_FAIL_STUCK_WRITES: 'journal' } });
  assert.equal(result.status, 1, result.out);
  assert.match(result.stderr, /npm ci could not be confirmed stopped/, result.out);
  assert.match(result.stderr, /^stuck: UPDATE_STUCK$/m, 'the ENOSPC on the journal did not mask the stuck run');
  assert.doesNotMatch(result.stderr, /^ENOSPC/m);
  assert.match(result.stderr, /could not mark the update record as stuck/);
  assert.equal(npmCount(), 1, 'no second npm ci ran');
  assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.1.0'), 'the checkout was not switched back');
  const journals = readdirSync(path.join(ws, 'data/plainhand/backups')).filter(name => name.startsWith('update-'));
  assert.equal(JSON.parse(read(path.join(ws, 'data/plainhand/backups', journals[0], 'UPDATE.json'))).status, 'switching', 'the journal from before the switch stays');
  assertLocksHeldAfterExit(locks(), 'journal ENOSPC');
  for (const file of Object.values(locks())) assert.equal(JSON.parse(read(file)).stuck, true, 'the locks could still be marked stuck');
});

test('on Windows a stuck npm ci keeps both locks held when they cannot be marked stuck (disk full), in apply and in rollback', { skip: process.platform === 'win32', timeout: 240000 }, async () => {
  const { app, ws, env, npmCount, locks } = windowsStuckSetup('enospc-lock');
  const failing = { ...env, PLAINHAND_TEST_FAIL_STUCK_WRITES: 'lock,journal' };
  const result = await runAsync('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], { timeout: 170000, env: failing });
  assert.equal(result.status, 1, result.out);
  assert.match(result.stderr, /^stuck: UPDATE_STUCK$/m, result.out);
  assert.match(result.stderr, /could not mark .* as stuck; it stays armed/);
  assert.equal(npmCount(), 1, 'no second npm ci ran');
  for (const file of Object.values(locks())) {
    const holder = JSON.parse(read(file));
    assert.notEqual(holder.stuck, true, 'the stuck rewrite did fail');
    assert.equal(holder.durable, true, 'the lock armed before npm ci still says durable');
    assert.equal(holder.durableBootId, FAKE_BOOT);
  }
  assertLocksHeldAfterExit(locks(), 'apply lock ENOSPC');
  const again = await runAsync('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], { timeout: 60000, env });
  assert.equal(again.status, 1, again.out);
  assert.match(again.stderr, /could not stop everything it started.*Restart your computer/, again.out);
  assert.equal(npmCount(), 1, 'the refused run started nothing');

  // Rollback: a finished update on another checkout, then a rollback whose npm ci hangs.
  const second = windowsStuckSetup('enospc-lock-rollback');
  const updated = await runAsync('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', second.ws], { timeout: 60000, env: { PLAINHAND_APP_ROOT: second.app } });
  assert.equal(updated.status, 0, updated.out);
  const rolled = await runAsync('plainhand-update.mjs', ['rollback', '--version', 'v1.0.0', '--data-root', second.ws], { timeout: 170000, env: { ...second.env, PLAINHAND_TEST_FAIL_STUCK_WRITES: 'lock,journal' } });
  assert.equal(rolled.status, 1, rolled.out);
  assert.match(rolled.stderr, /npm ci could not be confirmed stopped/, rolled.out);
  assert.match(rolled.stderr, /^stuck: UPDATE_STUCK$/m, rolled.out);
  assert.equal(second.npmCount(), 1, 'the rollback ran no second npm ci');
  assert.equal(git(second.app, 'rev-parse', 'HEAD'), git(second.app, 'rev-parse', 'v1.0.0'), 'the code was left where the rollback stopped');
  for (const file of Object.values(second.locks())) assert.equal(JSON.parse(read(file)).durable, true);
  assertLocksHeldAfterExit(second.locks(), 'rollback lock ENOSPC');
});

test('on Windows Ctrl+C during npm ci stops it the same way a timeout does, and keeps the locks when that cannot be confirmed', { skip: process.platform === 'win32', timeout: 180000 }, async () => {
  const { app, ws, env, npmCount, locks, taskkillLog } = windowsStuckSetup('sigint');
  // A long npm ci timeout: only the signal stops it.
  const child = spawn(process.execPath, [path.join(LIB, 'plainhand-update.mjs'), 'apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], {
    cwd: TMP, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CAREER_OPS_TRACKER: '', CAREER_OPS_ADDITIONS: '', CAREER_OPS_ROOT: '', ...env, PLAINHAND_NPM_CI_TIMEOUT_MS: '600000' },
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const deadline = Date.now() + 60_000;
  while (npmCount() < 1 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(npmCount(), 1, 'npm ci started');
  // Both locks were armed before npm ci started.
  for (const file of Object.values(locks())) assert.equal(JSON.parse(read(file)).durable, true, 'armed before npm ci');
  child.kill('SIGINT');
  const { code } = await closed;
  const out = stdout + stderr;
  assert.equal(code, 130, out);
  assert.match(stderr, /Stopping npm ci before exiting \(SIGINT\)/, out);
  assert.match(stderr, /npm ci could not be confirmed stopped/, out);
  assert.match(stderr, /^stuck: UPDATE_STUCK$/m, out);
  const calls = read(taskkillLog).split('\n').filter(Boolean);
  assert.ok(calls.includes('snapshot'), 'the process tree was checked before exiting');
  assert.ok(calls.some(line => /^\/PID \d+ \/T \/F$/.test(line)), 'taskkill was asked to end npm\'s tree');
  assert.ok(!calls.some(line => line.includes('999990')), 'the possible orphan was never killed blindly');
  assert.equal(npmCount(), 1, 'no second npm ci ran');
  assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.1.0'), 'the checkout was not switched back');
  for (const file of Object.values(locks())) assert.equal(JSON.parse(read(file)).stuck, true, 'marked stuck');
  assertLocksHeldAfterExit(locks(), 'SIGINT');
});

// Round 7 audit (Codex P1 #1): the locks are armed before npm ci starts. If that cannot be
// written (a full disk), npm ci never starts, the code goes back, and the locks are released.
test('plainhand-update does not start npm ci when the locks cannot be armed first', { timeout: 120000 }, async () => {
  const app = plainhandCheckout();
  const ws = workspace('ph-arm-fail');
  const log = path.join(TMP, 'ph-arm-fail.log');
  writeFileSync(log, '');
  const result = await runAsync('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], { env: { PLAINHAND_APP_ROOT: app, FAKE_LOG: log, PLAINHAND_TEST_FAIL_STUCK_WRITES: 'arm' } });
  assert.equal(result.status, 1, result.out);
  assert.match(result.stderr, /npm ci was not started: Plainhand could not record the update in its lock file/);
  assert.doesNotMatch(result.stderr, /stuck: UPDATE_STUCK/);
  assert.doesNotMatch(read(log), /npm ci/, 'npm ci never ran');
  assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.0.0'), 'the code went back');
  assert.equal(existsSync(path.join(ws, 'data/plainhand/update.lock')), false, 'the workspace lock was released');
  assert.equal(existsSync(path.join(app, '.git', 'plainhand-install.lock')), false, 'the install lock was released');
});

// Ctrl+C during npm ci that is confirmed stopped: the run ends with 130, the locks are
// released, the journal is left for the next run to undo, and no second npm ci runs.
test('Ctrl+C during npm ci exits only after npm is stopped, and leaves the update for the next run to undo', { skip: process.platform === 'win32', timeout: 120000 }, async () => {
  const bin = path.join(TMP, 'sigint-npm-bin');
  mkdirSync(bin, { recursive: true });
  const runs = path.join(bin, 'runs.log');
  writeFileSync(runs, '');
  writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\necho "$*" >> "$NPM_RUNS"\nexec sleep 600\n');
  chmodSync(path.join(bin, 'npm'), 0o755);
  const app = plainhandCheckout();
  const ws = workspace('ph-sigint-posix');
  const child = spawn(process.execPath, [path.join(LIB, 'plainhand-update.mjs'), 'apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], {
    cwd: TMP, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PLAINHAND_APP_ROOT: app, PATH: `${bin}${path.delimiter}${FAKEBIN}${path.delimiter}${process.env.PATH}`, NPM_RUNS: runs },
  });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { out += chunk; });
  const closed = new Promise(resolve => child.once('close', code => resolve(code)));
  const deadline = Date.now() + 60_000;
  while (!read(runs).trim() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  child.kill('SIGINT');
  assert.equal(await closed, 130, out);
  assert.match(out, /The update was stopped \(SIGINT\) while npm ci ran/);
  assert.doesNotMatch(out, /stuck: UPDATE_STUCK/);
  assert.equal(read(runs).split('\n').filter(Boolean).length, 1, 'no second npm ci ran');
  assert.equal(existsSync(path.join(ws, 'data/plainhand/update.lock')), false, 'the workspace lock was released');
  assert.equal(existsSync(path.join(app, '.git', 'plainhand-install.lock')), false, 'the install lock was released');
  const journals = readdirSync(path.join(ws, 'data/plainhand/backups')).filter(name => name.startsWith('update-'));
  assert.equal(JSON.parse(read(path.join(ws, 'data/plainhand/backups', journals[0], 'UPDATE.json'))).status, 'switching', 'left for the next run to undo');
});

// Round 5 audit (Claude P2-2): a local-api.json left behind by a server that is gone, whose
// pid now belongs to another live program (pid 1, with another boot id or start time),
// is not a running Plainhand: the update goes ahead instead of asking the person to stop
// a Plainhand that is not running (which they could never do).
test('plainhand-update treats a local-api.json with a reused pid as stale, not as a running server', { skip: process.platform === 'win32', timeout: 120000 }, async () => {
  const closedPort = await new Promise(resolve => { const probe = http.createServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
  for (const [label, identity] of [['another boot', { bootId: 'an-earlier-boot', pidStart: '1' }], ['another start time', { pidStart: 'not-its-start' }]]) {
    const app = plainhandCheckout();
    const ws = workspace(`ph-stale-api-${label.replace(/\W+/g, '-')}`);
    write(path.join(ws, 'data/plainhand/local-api.json'), JSON.stringify({ port: closedPort, pid: 1, mcpToken: 'token', ...identity }));
    const result = await runAsync('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], { env: { PLAINHAND_APP_ROOT: app } });
    assert.doesNotMatch(result.out, /Plainhand is running/, `${label}: ${result.out}`);
    assert.equal(result.status, 0, `${label}: ${result.out}`);
    assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.1.0'), `${label}: the update went ahead`);
  }
});

// ── round 8 audit ────────────────────────────────────────────────────────────

// Codex P1 #1: a rollback to v1.4.0, whose plainhand/local-update.mjs has no
// stopProcessTree, used to import the stop helper from the checked-out (older) tree once
// npm ci had to be stopped, and crashed with "stopProcessTree is not a function" before
// recording anything. The updater here is a real copy inside the checkout (not a link to
// this repository's code), so it resolves its helpers from the checkout's own files.
const OLD_LOCAL_UPDATE = '// Plainhand 1.4.0: this release has no stopProcessTree.\nexport const NPM_CI_TIMEOUT_MS = 420000;\n';
function copyUpdater(app, files) {
  mkdirSync(path.join(app, 'lib'), { recursive: true });
  for (const file of files) writeFileSync(path.join(app, 'lib', file), readFileSync(path.join(ROOT, 'lib', file)));
}
test('Windows: a rollback to v1.4.0 stops npm ci with the running release\'s code and ends stuck, keeping both locks', { skip: process.platform === 'win32', timeout: 180000 }, async () => {
  const { env, taskkillLog, npmCount } = windowsStuckSetup('v140-rollback');
  const app = gitRepo('ph-v140', { VERSION: '1.4.0\n', 'package-lock.json': '{"v":140}\n', 'plainhand/local-update.mjs': OLD_LOCAL_UPDATE });
  copyUpdater(app, ['plainhand-update.mjs', 'update-lock.mjs', 'npm-command.mjs']);
  git(app, 'add', '-A');
  git(app, 'commit', '-q', '-m', '1.4.0');
  git(app, 'tag', 'v1.4.0');
  // The current release: its own updater and helpers, and the real plainhand/ code, each
  // entry linked on its own. (A link for the whole folder would let Node's cached
  // resolution of it reach this repository's plainhand/ even after the checkout swaps it.)
  rmSync(path.join(app, 'plainhand'), { recursive: true, force: true });
  mkdirSync(path.join(app, 'plainhand'));
  for (const entry of readdirSync(path.join(ROOT, 'plainhand'))) symlinkSync(path.join(ROOT, 'plainhand', entry), path.join(app, 'plainhand', entry));
  copyUpdater(app, ['plainhand-update.mjs', 'update-lock.mjs', 'npm-command.mjs', 'process-tree.mjs']);
  write(path.join(app, 'VERSION'), '1.5.0\n');
  write(path.join(app, 'package-lock.json'), '{"v":150}\n');
  git(app, 'add', '-A');
  git(app, 'commit', '-q', '-m', '1.5.0');
  git(app, 'tag', 'v1.5.0');
  const ws = workspace('ph-v140-data');
  const result = await runAsync(path.join(app, 'lib', 'plainhand-update.mjs'), ['rollback', '--version', 'v1.4.0', '--data-root', ws], { timeout: 170000, env: { ...env, PLAINHAND_APP_ROOT: app } });
  assert.equal(result.status, 1, result.out);
  assert.doesNotMatch(result.out, /TypeError|is not a function/, 'the stop helper was not loaded from the older checkout');
  assert.match(result.stderr, /npm ci could not be confirmed stopped/, result.out);
  assert.match(result.stderr, /^stuck: UPDATE_STUCK$/m, result.out);
  assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.4.0'), 'the code was left where the rollback stopped');
  assert.equal(read(path.join(app, 'plainhand', 'local-update.mjs')), OLD_LOCAL_UPDATE, 'the checkout really is the older release now');
  assert.equal(npmCount(), 1, 'no second npm ci ran');
  const calls = read(taskkillLog).split('\n').filter(Boolean);
  assert.ok(calls.includes('snapshot'), 'the running release\'s stopProcessTree took the process snapshot');
  const journal = readdirSync(path.join(ws, 'data/plainhand/backups')).filter(name => name.startsWith('update-'))
    .map(name => JSON.parse(read(path.join(ws, 'data/plainhand/backups', name, 'UPDATE.json')))).find(entry => entry.kind === 'rollback');
  assert.equal(journal.status, 'rolling-back');
  assert.equal(journal.stuck, true);
  const locks = { workspace: path.join(ws, 'data/plainhand/update.lock'), install: path.join(app, '.git', 'plainhand-install.lock') };
  for (const file of Object.values(locks)) assert.equal(JSON.parse(read(file)).stuck, true, 'marked stuck');
  assertLocksHeldAfterExit(locks, 'rollback to v1.4.0');
});

// Codex P1 #4, Claude P2: the launch time is taken before spawn(), not after it returns.
// spawn() is slowed down here (a preload wraps it), and the process snapshot lists an
// orphan born after spawn() started but before it returned. Taken after spawn(), the
// launch time made that orphan look older than the launch, so it was ignored and the
// update carried on; now it keeps the run stuck.
const SPAWN_DELAY_PRELOAD = `Object.defineProperty(process, 'platform', { value: 'win32' });
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { writeFileSync } from 'node:fs';
const original = cp.spawn;
cp.spawn = function (...args) {
  const at = Date.now();
  const child = original.apply(this, args);
  if (process.env.SPAWN_AT_FILE) writeFileSync(process.env.SPAWN_AT_FILE, String(at));
  const until = Date.now() + 400;
  while (Date.now() < until) { /* spawn() returns late */ }
  return child;
};
syncBuiltinESMExports();
`;
const QUICK_NPM_CLI = "require('node:fs').appendFileSync(process.env.NPM_RUNS, process.argv.slice(2).join(' ') + '\\n');\n";
const SPAWN_GAP_SNAPSHOT = "const fs = require('node:fs'); const rows = [{ ProcessId: 4, ParentProcessId: 0, Created: 1 }]; try { const at = Number(fs.readFileSync(process.env.SPAWN_AT_FILE, 'utf8')); if (at > 0) rows.push({ ProcessId: 999990, ParentProcessId: 999989, Created: (at + 200 + 11644473600000) * 10000 }); } catch {} process.stdout.write(JSON.stringify(rows));";
test('Windows: a descendant born while spawn() was still returning is not excluded by the launch cutoff', { skip: process.platform === 'win32', timeout: 180000 }, async () => {
  const { app, ws, env, npmCount, locks, taskkillLog } = windowsStuckSetup('spawn-gap');
  const bin = path.dirname(taskkillLog);
  const preload = path.join(bin, 'preload-spawn-delay.mjs');
  // npm_execpath must name an npm-cli.js.
  mkdirSync(path.join(bin, 'quick'), { recursive: true });
  const npmCli = path.join(bin, 'quick', 'npm-cli.js');
  writeFileSync(preload, SPAWN_DELAY_PRELOAD);
  writeFileSync(npmCli, QUICK_NPM_CLI);
  const spawnAt = path.join(bin, 'spawn-at');
  const result = await runAsync('plainhand-update.mjs', ['apply', '--version', 'v1.1.0', '--no-migrate', '--data-root', ws], {
    timeout: 170000,
    env: { ...env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, npm_execpath: npmCli, SNAPSHOT_SCRIPT: SPAWN_GAP_SNAPSHOT, SPAWN_AT_FILE: spawnAt, PLAINHAND_NPM_CI_TIMEOUT_MS: '60000' },
  });
  assert.ok(Number(read(spawnAt)) > 0, 'the slowed spawn() ran');
  assert.equal(npmCount(), 1, `npm ci ran and finished: ${result.out}`);
  assert.equal(result.status, 1, result.out);
  assert.match(result.stderr, /npm ci could not be confirmed stopped/, result.out);
  assert.match(result.stderr, /^stuck: UPDATE_STUCK$/m, result.out);
  assert.doesNotMatch(result.out, /"status":"updated"|Plainhand 1\.1\.0 installed/, 'the update did not carry on');
  assert.equal(git(app, 'rev-parse', 'HEAD'), git(app, 'rev-parse', 'v1.1.0'), 'the checkout was not switched back under a possible orphan');
  assertLocksHeldAfterExit(locks(), 'spawn gap');
});

// Codex P1 #3: an installed copy's update and rollback run install.sh / install.ps1, which
// runs its own npm ci. Both locks are armed before the installer starts, it runs in its
// own process group, and SIGTERM (the in-app updater's stop) or Ctrl+C stops it the same
// way as npm ci before the CLI exits.
function installerApp(label, script) {
  const app = path.join(workspace(label), 'app');
  mkdirSync(app, { recursive: true });
  linkCode(app);
  write(path.join(app, 'VERSION'), '1.0.0\n');
  write(path.join(app, 'plainhand-server.mjs'), 'export function createPlainhand() {}\n');
  write(path.join(app, 'bin', 'plainhand.mjs'), '');
  write(path.join(app, 'install.sh'), script);
  write(path.join(app, 'install.ps1'), script);
  return app;
}
// The installer records both locks as it finds them, then runs until it is stopped.
const HANGING_INSTALLER = 'cat "$WS_LOCK" "$INSTALL_LOCK" >> "$ARM_LOG"\necho started >> "$INSTALLER_RUNS"\nexec sleep 600\n';
// The same, with a SIGTERM-ignoring helper in its group and SIGTERM ignored itself.
const STUBBORN_INSTALLER = 'cat "$WS_LOCK" "$INSTALL_LOCK" >> "$ARM_LOG"\nnode -e "$STUBBORN_NPM_SCRIPT" &\ntrap \'\' TERM\necho started >> "$INSTALLER_RUNS"\nwhile :; do sleep 1; done\n';
// A fake PowerShell that also runs `-File <script>` (the installer) with sh.
const FAKE_POWERSHELL_WITH_FILE = "#!/bin/sh\ncase \"$4\" in -File) exec sh \"$5\";; *Win32_OperatingSystem*) echo 2026-12-10T08:00:00.0000000Z; exit 0;; *ProcessId=*) exit 0;; esac\necho snapshot >> \"$TASKKILL_LOG\"\nexec node -e \"$SNAPSHOT_SCRIPT\"\n";
function startInstallerRun(app, ws, extraEnv, command = ['apply', '--version', 'v1.5.0']) {
  const logs = path.join(path.dirname(app), 'logs');
  mkdirSync(path.join(logs, 'tmp'), { recursive: true });
  const armLog = path.join(logs, 'arm.log');
  const runs = path.join(logs, 'runs.log');
  writeFileSync(armLog, '');
  writeFileSync(runs, '');
  const lockFiles = { workspace: path.join(ws, 'data/plainhand/update.lock'), install: installLockPath(app) };
  const child = spawn(process.execPath, [path.join(LIB, 'plainhand-update.mjs'), ...command, '--data-root', ws], {
    cwd: TMP, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, CAREER_OPS_TRACKER: '', CAREER_OPS_ADDITIONS: '', CAREER_OPS_ROOT: '',
      PATH: `${FAKEBIN}${path.delimiter}${process.env.PATH}`,
      PLAINHAND_APP_ROOT: app, TMPDIR: path.join(logs, 'tmp'), TEMP: path.join(logs, 'tmp'), TMP: path.join(logs, 'tmp'),
      WS_LOCK: lockFiles.workspace, INSTALL_LOCK: lockFiles.install, ARM_LOG: armLog, INSTALLER_RUNS: runs,
      ...extraEnv,
    },
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const closed = new Promise(resolve => child.once('close', code => resolve({ code, stdout, stderr, out: stdout + stderr })));
  const started = async () => {
    const deadline = Date.now() + 60_000;
    while (!read(runs).trim() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(read(runs).trim(), `the installer started: ${stdout}${stderr}`);
  };
  // Both locks as the installer found them when it started.
  const armedAtStart = () => read(armLog).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { child, closed, started, armedAtStart, lockFiles, runs };
}

test('an installed copy\'s update arms both locks before the installer and stops its whole group on SIGTERM before exiting', { skip: process.platform === 'win32', timeout: 120000 }, async () => {
  const app = installerApp('ph-installer-sigterm', STUBBORN_INSTALLER);
  const ws = workspace('ph-installer-sigterm-data');
  const children = path.join(path.dirname(app), 'grandchildren');
  const markers = path.join(path.dirname(app), 'markers');
  writeFileSync(children, '');
  writeFileSync(markers, '');
  const run = startInstallerRun(app, ws, { PLAINHAND_NPM_KILL_GRACE_MS: '300', STUBBORN_NPM_SCRIPT: STUBBORN_NPM_GRANDCHILD, NPM_GRANDCHILDREN: children, NPM_MARKERS: markers });
  await run.started();
  const armed = run.armedAtStart();
  assert.equal(armed.length, 2, 'both locks were there when the installer started');
  for (const holder of armed) assert.equal(holder.durable, true, `armed before the installer started: ${JSON.stringify(holder)}`);
  const deadline = Date.now() + 30_000;
  while (!read(children).trim() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  run.child.kill('SIGTERM');
  const { code, out } = await run.closed;
  assert.equal(code, 143, out);
  assert.match(out, /Stopping the installer before exiting \(SIGTERM\)/);
  assert.match(out, /The update was stopped \(SIGTERM\) while the installer ran; the installer was stopped/);
  assert.doesNotMatch(out, /stuck: UPDATE_STUCK/);
  const pids = read(children).split('\n').filter(Boolean).map(Number);
  assert.ok(pids.length >= 1, 'the installer\'s helper did start');
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), error => error.code === 'ESRCH', `the installer's helper ${pid} was stopped before the CLI exited`);
  const size = readFileSync(markers).length;
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(readFileSync(markers).length, size, 'nothing the installer started wrote after the CLI exited');
  // Confirmed stopped: the locks are released and the journal is left for the next run.
  assert.equal(existsSync(run.lockFiles.workspace), false, 'the workspace lock was released');
  assert.equal(existsSync(run.lockFiles.install), false, 'the install lock was released');
  const journals = readdirSync(path.join(ws, 'data/plainhand/backups')).filter(name => name.startsWith('update-'));
  assert.equal(JSON.parse(read(path.join(ws, 'data/plainhand/backups', journals[0], 'UPDATE.json'))).status, 'installing', 'left for the next run to settle');
});

test('Windows: an installer that cannot be confirmed stopped after SIGTERM keeps both locks stuck, in update and in rollback', { skip: process.platform === 'win32', timeout: 240000 }, async () => {
  for (const command of [['apply', '--version', 'v1.5.0'], ['rollback', '--version', 'v0.9.0']]) {
    const label = command[0];
    const { env, taskkillLog } = windowsStuckSetup(`installer-${label}`);
    writeFileSync(path.join(path.dirname(taskkillLog), 'powershell.exe'), FAKE_POWERSHELL_WITH_FILE);
    const app = installerApp(`ph-installer-win-${label}`, HANGING_INSTALLER);
    const ws = workspace(`ph-installer-win-${label}-data`);
    const run = startInstallerRun(app, ws, { ...env, PLAINHAND_APP_ROOT: app, PATH: `${env.PATH}` }, command);
    await run.started();
    for (const holder of run.armedAtStart()) assert.equal(holder.durable, true, `${label}: armed before the installer started`);
    assert.equal(run.armedAtStart().length, 2);
    run.child.kill('SIGTERM');
    const { code, out, stderr } = await run.closed;
    assert.equal(code, 143, `${label}: ${out}`);
    assert.match(stderr, /Stopping the installer before exiting \(SIGTERM\)/, out);
    assert.match(stderr, /the installer could not be confirmed stopped/, out);
    assert.match(stderr, /^stuck: UPDATE_STUCK$/m, out);
    const calls = read(taskkillLog).split('\n').filter(Boolean);
    assert.ok(calls.includes('snapshot'), `${label}: the installer's process tree was checked`);
    assert.ok(calls.some(line => /^\/PID \d+ \/T \/F$/.test(line)), `${label}: taskkill was asked to end the installer's tree`);
    assert.ok(!calls.some(line => line.includes('999990')), `${label}: the possible orphan was never killed blindly`);
    for (const file of Object.values(run.lockFiles)) assert.equal(JSON.parse(read(file)).stuck, true, `${label}: marked stuck`);
    assertLocksHeldAfterExit(run.lockFiles, `installer ${label}`);
    const journal = readdirSync(path.join(ws, 'data/plainhand/backups')).filter(name => name.startsWith('update-'))
      .map(name => JSON.parse(read(path.join(ws, 'data/plainhand/backups', name, 'UPDATE.json'))))[0];
    assert.equal(journal.status, label === 'apply' ? 'installing' : 'rolling-back', `${label}: the journal stays unfinished`);
    assert.equal(journal.stuck, true);
    assert.equal(read(run.runs).trim().split('\n').length, 1, `${label}: the installer ran once`);
  }
});
