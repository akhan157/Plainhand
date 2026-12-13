#!/usr/bin/env node
// Release-readiness benchmark: one verdict per shipped user journey (pass / fail /
// unverified), with the evidence, version, how real each check was, and the exact command
// that reproduces it. Journeys and their checks live in benchmarks/lib/release-journeys.mjs.
//
//   node benchmarks/release-readiness.mjs [--baseline v1.4.2|latest] [--journeys J02,J05]
//       [--only suites|installed] [--list] [--json] [--keep] [--port-base 3500]
//
// What runs:
//   suites     every tests/<file>.mjs a journey names, each alone under node --test, plus
//              the offline benchmarks it names; on this checkout (the candidate source)
//   installed  the candidate, archived from this checkout (tracked files, uncommitted edits
//              included, exactly as `git archive` of a `git stash create` commit), installed
//              by the README installer into isolated fake users under the OS temp folder,
//              then driven through the launcher, the API and the web page. With --baseline
//              the same installed checks also run on that public release, for comparison,
//              and the update check goes from it to the candidate.
//
// Never: a paid service, a real AI account, a real employer site, an application sent,
// a message sent, a push, a release. CI-only and live checks are listed, never run, and
// keep their journeys unverified. Exit code 1 when any journey fails, 0 otherwise
// (unverified journeys are reported, not hidden: read the README in the evidence folder).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseTap, skipCountMatches } from './lib/suite-tools.mjs';
import { archiveCommit, createFakeUser, installWithReadmeLine, runAs, showFile } from './lib/fake-user.mjs';
import { SCENARIOS } from './lib/installed-scenarios.mjs';
import { BENCHMARKS, CI_CHECKS, INSTALLED, JOURNEYS, LIVE_CHECKS, NOT_SHIPPED, OWNERS } from './lib/release-journeys.mjs';
import { cleanMachinePath } from '../tests/helpers/clean-machine-path.mjs';
import { startSiteFixtures } from '../plainhand/test-site-fixtures.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const { values: options } = parseArgs({
  options: {
    baseline: { type: 'string' },
    journeys: { type: 'string' },
    only: { type: 'string' },
    list: { type: 'boolean' },
    json: { type: 'boolean' },
    keep: { type: 'boolean' },
    'require-automated': { type: 'boolean' },
    'port-base': { type: 'string', default: '3500' },
    out: { type: 'string' },
  },
});
if (options['require-automated'] && (options.only || options.journeys || options.list || !options.baseline)) {
  throw new Error('--require-automated needs a full run with --baseline.');
}
if (options.only && !['suites', 'installed'].includes(options.only)) throw new Error('Use --only suites or --only installed.');
const MINUTE = 60_000;
const say = text => { if (!options.json) console.log(text); };
const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();

// ── Selection and validation ─────────────────────────────────────────────────
const wanted = options.journeys ? new Set(options.journeys.split(',').map(s => s.trim().toUpperCase())) : null;
const journeys = JOURNEYS.filter(j => !wanted || wanted.has(j.id));
if (wanted) for (const id of wanted) if (!JOURNEYS.some(j => j.id === id)) throw new Error(`Unknown journey ${id}.`);
const checkIds = [...new Set(journeys.flatMap(j => j.requirements.flatMap(r => r.checks)))];
// A registry entry that points at nothing fails the run instead of passing silently.
const registryProblems = [];
for (const id of checkIds) {
  const [kind, name] = id.split(':');
  if (kind === 'node' && !existsSync(path.join(ROOT, 'tests', `${name}.mjs`))) registryProblems.push(`${id}: tests/${name}.mjs does not exist`);
  else if (kind === 'bench' && !BENCHMARKS[name]) registryProblems.push(`${id}: no such benchmark`);
  else if (kind === 'installed' && !INSTALLED[name]) registryProblems.push(`${id}: no such installed check`);
  else if (kind === 'ci' && !CI_CHECKS[id]) registryProblems.push(`${id}: no such CI check`);
  else if (kind === 'live' && !LIVE_CHECKS[id]) registryProblems.push(`${id}: no such live check`);
  else if (!['node', 'bench', 'installed', 'ci', 'live'].includes(kind)) registryProblems.push(`${id}: unknown check kind`);
}
for (const journey of journeys) for (const requirement of journey.requirements) if (!requirement.checks.length) registryProblems.push(`${journey.id}: "${requirement.text}" has no check`);
if (registryProblems.length) { console.error(registryProblems.join('\n')); process.exit(2); }

const runSuites = options.only !== 'installed';
const runInstalled = options.only !== 'suites';
const nodeChecks = checkIds.filter(id => id.startsWith('node:'));
const benchChecks = checkIds.filter(id => id.startsWith('bench:'));
const installedChecks = checkIds.filter(id => id.startsWith('installed:'));

// ── Versions ─────────────────────────────────────────────────────────────────
const headSha = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain', '--untracked-files=no') !== '';
// A commit holding the working tree's tracked files (uncommitted edits included), made
// without touching the stash list, the index or the branch.
const candidateCommit = dirty ? (git('stash', 'create') || headSha) : headSha;
const candidateVersion = (await readFile(path.join(ROOT, 'VERSION'), 'utf8')).trim().split(/\s+/)[0];
// --baseline latest: the newest release tag in this clone (fetch tags first).
const baseline = options.baseline === 'latest'
  ? (git('tag', '--list', 'v*', '--sort=-v:refname').split('\n').find(tag => /^v\d+\.\d+\.\d+$/.test(tag)) || null)
  : options.baseline || null;
if (options.baseline === 'latest' && !baseline) throw new Error('No release tag in this clone. Fetch tags first (git fetch --tags).');
let baselineSha = null;
if (baseline) {
  if (!/^v\d+\.\d+\.\d+$/.test(baseline)) throw new Error('--baseline must be a release tag such as v1.4.2.');
  try { baselineSha = git('rev-parse', `${baseline}^{commit}`); } catch { throw new Error(`No local tag ${baseline}. Fetch tags first (git fetch --tags).`); }
}
const versions = {
  candidate: { label: 'candidate', version: candidateVersion, head: headSha, archived: candidateCommit, dirty, note: dirty ? 'working tree with uncommitted tracked edits (archived via git stash create)' : 'HEAD' },
  ...(baseline ? { baseline: { label: baseline, version: baseline.slice(1), head: baselineSha, archived: baselineSha, dirty: false, note: 'public release tag, byte-identical to the GitHub release tarball when the tag matches the remote' } } : {}),
};

if (options.list) {
  const listing = { versions, journeys: journeys.map(j => ({ id: j.id, title: j.title, owner: j.owner, requirements: j.requirements })), checks: { node: nodeChecks, bench: benchChecks, installed: installedChecks.map(id => ({ id, what: INSTALLED[id.split(':')[1]] })), ci: checkIds.filter(id => id.startsWith('ci:')), live: checkIds.filter(id => id.startsWith('live:')) } };
  console.log(options.json ? JSON.stringify(listing, null, 2) : [
    ...journeys.map(j => `${j.id} ${j.title} [${j.owner}]\n${j.requirements.map(r => `   - ${r.text}\n       ${r.checks.join(', ')}`).join('\n')}`),
    '', `node tests: ${nodeChecks.length}; benchmarks: ${benchChecks.length}; installed: ${installedChecks.length}; CI-only: ${listing.checks.ci.length}; live: ${listing.checks.live.length}`,
  ].join('\n'));
  process.exit(0);
}

// ── Evidence folder ──────────────────────────────────────────────────────────
await mkdir(path.join(ROOT, 'output'), { recursive: true });
const evidence = options.out ? path.resolve(options.out) : await mkdtemp(path.join(ROOT, 'output', `release-readiness-${new Date().toISOString().slice(0, 10)}-`));
await mkdir(evidence, { recursive: true });
const rel = file => path.relative(evidence, file).split(path.sep).join('/');
const results = {}; // check id (optionally @version) → { status, reality, detail, evidence, reproduce, ms }
const startedAt = new Date();
say(`Release readiness → ${path.relative(ROOT, evidence)}`);
say(`candidate ${candidateVersion} @ ${candidateCommit.slice(0, 12)}${dirty ? ' (uncommitted edits)' : ''}${baseline ? `; baseline ${baseline} @ ${baselineSha.slice(0, 12)}` : ''}`);

function runProcess(command, args, { cwd = ROOT, env = process.env, timeout = 15 * MINUTE, logFile } = {}) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let output = '', timedOut = false;
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }, timeout);
    child.on('close', async code => {
      clearTimeout(timer);
      if (logFile) await writeFile(logFile, output);
      resolve({ code: timedOut ? 124 : code, timedOut, output, ms: Date.now() - started });
    });
  });
}

// ── Suites (candidate source) ───────────────────────────────────────────────
const NODE_REALITY = 'in-process product code; AI = deterministic fixture; sites = local fixtures';
if (runSuites) {
  await mkdir(path.join(evidence, 'suites'), { recursive: true });
  for (const id of nodeChecks) {
    const name = id.slice('node:'.length);
    const logFile = path.join(evidence, 'suites', `${name}.tap`);
    const args = ['--test', '--test-reporter=tap', '--test-concurrency=1', `tests/${name}.mjs`];
    say(`RUN  ${id}`);
    const run = await runProcess(process.execPath, args, { logFile, env: { ...process.env, ...(options['require-automated'] ? { PLAINHAND_CROSS_BROWSER: '1', PLAINHAND_TEST_STORE_BASELINE: '1' } : {}), FORCE_COLOR: '0', PLAINHAND_UI_OUTPUT: path.join(evidence, 'browser', name) } });
    const { counts, skips } = parseTap(run.output);
    const passed = counts.pass || 0, failed = (counts.fail || 0) + (counts.cancelled || 0);
    let status = run.code === 0 && failed === 0 && passed > 0 ? 'pass' : 'fail';
    let detail = `${passed}/${counts.tests || 0} passed${failed ? `, ${failed} failed` : ''}${run.timedOut ? ', timed out' : ''}`;
    // A skipped test is coverage that did not run: never green.
    if (!skipCountMatches(counts, skips)) {
      status = 'fail';
      detail += '; TAP summary and individual skips disagree';
    }
    if (status === 'pass' && skips.length) { status = 'unverified'; detail += `; ${skips.length} skipped: ${skips.map(s => `${s.test} (${s.reason})`).join('; ').slice(0, 400)}`; }
    results[id] = { status, reality: NODE_REALITY, detail, evidence: rel(logFile), reproduce: `node ${args.join(' ')}`, ms: run.ms, version: 'candidate' };
    say(`${status.toUpperCase().padEnd(4)} ${id} (${detail}, ${(run.ms / 1000).toFixed(1)}s)`);
  }
  for (const id of benchChecks) {
    const name = id.slice('bench:'.length);
    const out = path.join(evidence, 'benchmarks', name);
    await mkdir(out, { recursive: true });
    const args = [`benchmarks/${BENCHMARKS[name].script}`, '--out', out];
    say(`RUN  ${id}`);
    const run = await runProcess(process.execPath, args, { logFile: path.join(out, 'run.log'), timeout: 20 * MINUTE });
    const status = run.code === 0 ? 'pass' : 'fail';
    const last = run.output.trim().split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300);
    results[id] = { status, reality: BENCHMARKS[name].reality, detail: `exit ${run.code}${run.timedOut ? ' (timed out)' : ''}: ${last}`, evidence: rel(out), reproduce: `node benchmarks/${BENCHMARKS[name].script} --out <dir>`, ms: run.ms, version: 'candidate' };
    say(`${status.toUpperCase().padEnd(4)} ${id} (${(run.ms / 1000).toFixed(1)}s)`);
  }
}

// ── Installed checks (isolated fake users) ──────────────────────────────────
const INSTALLED_REALITY = 'real installer, launcher, server and Chromium in an isolated fake HOME; AI = stand-in program; employer pages = local fixtures on real hostnames; downloads (Node.js, npm packages) are real';
const tarballs = path.join(evidence, 'tarballs');
// Created only when installed checks run; removed at the end unless --keep.
let workBase = null;
let portBase = Number(options['port-base']);
const nextPort = () => { const port = portBase; portBase += 10; return port; };
const fakeUsers = [];
// Speeds up repeated installs without changing what is installed: npm's download cache
// and Playwright's Chromium folder are shared with the developer's. Recorded in the report.
const sharedCaches = { npm_config_cache: path.join(os.homedir(), '.npm'), PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache', 'ms-playwright') };

async function freshUser(name, latest) {
  const user = await createFakeUser({ name, tarballs, latest, base: workBase });
  fakeUsers.push(user);
  return user;
}
// Hide system Node.js before installing as well as when launching the app.
let withoutNode;
function cleanPathEnv(user) {
  return { PATH: withoutNode(user.env().PATH), ...sharedCaches };
}
function installerOf(versionKey) {
  // The report directory can contain scripts from an earlier run.
  return showFile(ROOT, versions[versionKey].archived, 'install.sh');
}
const versionArg = key => key === 'candidate' ? 'main' : versions[key].label;

function record(id, versionKey, status, detail, extra = {}) {
  results[`${id}@${versionKey}`] = { status, reality: INSTALLED_REALITY, detail, version: versionKey, ...extra };
  say(`${status.toUpperCase().padEnd(4)} ${id}@${versionKey} (${String(detail).slice(0, 160)})`);
}

async function installFresh(versionKey, name) {
  const user = await freshUser(`${name}-${versionKey.replace(/\W/g, '')}`, baseline || null);
  const run = await installWithReadmeLine(user, { version: versionArg(versionKey), installer: installerOf(versionKey), env: cleanPathEnv(user) });
  return { user, run };
}

async function journeyDriver(user, phase, out, port) {
  const args = ['tests/clean-machine-journey.mjs', phase];
  const env = { ...user.env(cleanPathEnv(user)), JOURNEY_OUT: out, JOURNEY_PORT: String(port) };
  // The driver itself runs on the developer's Node.js; the app it starts never sees it.
  const run = await runProcess(process.execPath, args, { env, timeout: 30 * MINUTE, logFile: path.join(out, `driver-${phase}.log`) });
  let summary = null;
  try { summary = JSON.parse(await readFile(path.join(out, `summary-${phase}.json`), 'utf8')); } catch {}
  return { run, summary, reproduce: `HOME=<fake home> JOURNEY_OUT=<dir> JOURNEY_PORT=${port} node ${args.join(' ')}` };
}

const lastLine = text => String(text || '').trim().split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 400);

async function installedForVersion(versionKey) {
  const want = name => installedChecks.includes(`installed:${name}`);
  const out = path.join(evidence, 'installed', versionKey);
  await mkdir(out, { recursive: true });
  const archived = archiveCommit({ repo: ROOT, commit: versions[versionKey].archived, dir: tarballs, ref: versionKey === 'candidate' ? 'refs/heads/main' : `refs/tags/${versions[versionKey].label}` });
  versions[versionKey].tarball = rel(archived.file);

  // install → journey → reinstall share one fake user, as one person's computer.
  if (want('install') || want('journey') || want('reinstall')) {
    say(`RUN  installed:install@${versionKey}`);
    const { user, run } = await installFresh(versionKey, 'person');
    await writeFile(path.join(out, 'install.log'), run.output);
    const installed = run.code === 0 && existsSync(user.launcher);
    let detail = `exit ${run.code}: ${lastLine(run.output)}`;
    let status = installed ? 'pass' : 'fail';
    if (installed) {
      const version = await runAs(user, user.launcher, ['--version'], { env: cleanPathEnv(user) });
      const check = await runAs(user, user.launcher, ['--check'], { env: cleanPathEnv(user) });
      const shortcut = path.join(user.home, '.local', 'share', 'applications', 'plainhand.desktop');
      const profile = await readFile(path.join(user.home, '.bashrc'), 'utf8').catch(() => '');
      const ownNode = existsSync(path.join(user.plainhandHome, 'node', 'bin', 'node'));
      const problems = [];
      if (version.output.trim() !== versions[versionKey].version) problems.push(`--version printed ${JSON.stringify(version.output.trim())}, expected ${versions[versionKey].version}`);
      if (check.code !== 0 || /not installed/i.test(check.output)) problems.push(`--check: ${lastLine(check.output)}`);
      if (!existsSync(shortcut)) problems.push('no app-menu shortcut');
      if (!/Added by the Plainhand installer/.test(profile)) problems.push('no PATH line in ~/.bashrc');
      if (!ownNode) problems.push('the installer did not bring its own Node.js');
      await writeFile(path.join(out, 'install-checks.log'), `${version.output}\n---\n${check.output}\n`);
      if (problems.length) { status = 'fail'; detail = problems.join('; '); }
      else detail = `installed ${version.output.trim()} in ${(run.ms / 1000).toFixed(0)}s with its own Node.js; launcher, PATH line, shortcut, --check OK`;
    }
    if (want('install')) record('installed:install', versionKey, status, detail, { evidence: rel(path.join(out, 'install.log')), reproduce: `HOME=<empty dir> PLAINHAND_VERSION=${versionArg(versionKey)} sh install.sh --no-start   # served from ${rel(archived.file)} by the curl stand-in`, ms: run.ms });
    if (installed && (want('journey') || want('reinstall'))) {
      const port = nextPort();
      say(`RUN  installed:journey@${versionKey}`);
      const journeyOut = path.join(out, 'journey');
      const first = await journeyDriver(user, 'journey', journeyOut, port);
      const ok = first.run.code === 0 && first.summary?.result === 'passed';
      if (want('journey')) record('installed:journey', versionKey, ok ? 'pass' : 'fail', ok ? `${first.summary.steps.length} steps, ${first.summary.checks.length} checks passed` : lastLine(first.summary?.error || first.run.output), { evidence: rel(journeyOut), reproduce: first.reproduce, ms: first.run.ms });
      if (want('reinstall')) {
        if (!ok) record('installed:reinstall', versionKey, 'unverified', 'not run: the first-run journey did not finish, so there was no work to keep', {});
        else {
          say(`RUN  installed:reinstall@${versionKey}`);
          const again = await installWithReadmeLine(user, { version: versionArg(versionKey), installer: installerOf(versionKey), env: cleanPathEnv(user) });
          await writeFile(path.join(out, 'reinstall.log'), again.output);
          const after = again.code === 0 ? await journeyDriver(user, 'after-reinstall', journeyOut, port) : null;
          const passed = after && after.run.code === 0 && after.summary?.result === 'passed';
          record('installed:reinstall', versionKey, passed ? 'pass' : 'fail', passed ? after.summary.checks.map(c => c.name).join('; ') : again.code !== 0 ? `second install exit ${again.code}: ${lastLine(again.output)}` : lastLine(after.summary?.error || after.run.output), { evidence: rel(journeyOut), reproduce: 'run the installer again, then node tests/clean-machine-journey.mjs after-reinstall', ms: again.ms + (after?.run.ms || 0) });
        }
      }
    } else if (!installed) {
      for (const name of ['journey', 'reinstall']) if (want(name)) record(`installed:${name}`, versionKey, 'unverified', 'not run: the install failed', {});
    }
  }

  // The path a first-time person is offered, on its own install so it starts from nothing.
  if (want('firstVisit')) {
    say(`RUN  installed:firstVisit@${versionKey}`);
    const { user, run } = await installFresh(versionKey, 'firstvisit');
    const visitOut = path.join(out, 'first-visit');
    await mkdir(visitOut, { recursive: true });
    await writeFile(path.join(visitOut, 'install.log'), run.output);
    if (run.code !== 0) record('installed:firstVisit', versionKey, 'unverified', `not run: the install failed (${lastLine(run.output)})`, {});
    else {
      const visit = await journeyDriver(user, 'first-visit', visitOut, nextPort());
      const ok = visit.run.code === 0 && visit.summary?.result === 'passed';
      record('installed:firstVisit', versionKey, ok ? 'pass' : 'fail', ok ? `${visit.summary.steps.length} steps, ${visit.summary.checks.length} checks passed` : lastLine(visit.summary?.error || visit.run.output), { evidence: rel(visitOut), reproduce: visit.reproduce, ms: visit.run.ms });
    }
  }

  // The API scenarios share one fresh install; each starts from an empty workspace.
  const scenarioNames = Object.keys(SCENARIOS).filter(want);
  if (scenarioNames.length) {
    const { user, run } = await installFresh(versionKey, 'scenarios');
    await writeFile(path.join(out, 'scenarios-install.log'), run.output);
    const sites = await startSiteFixtures();
    try {
      for (const name of scenarioNames) {
        const id = `installed:${name}`;
        if (run.code !== 0) { record(id, versionKey, 'unverified', 'not run: the install failed', {}); continue; }
        say(`RUN  ${id}@${versionKey}`);
        await rm(user.workspace, { recursive: true, force: true });
        await mkdir(user.workspace, { recursive: true });
        const scenarioDir = path.join(out, name);
        await mkdir(scenarioDir, { recursive: true });
        const logLines = [];
        const started = Date.now();
        let outcome;
        try {
          outcome = await SCENARIOS[name](user, { port: nextPort(), scenarioDir, sites, log: text => logLines.push(text) });
        } catch (error) {
          outcome = { checks: [{ name: 'the scenario ran to the end', ok: false, detail: error.stack || String(error) }] };
        }
        await writeFile(path.join(scenarioDir, 'server.log'), logLines.join(''));
        await writeFile(path.join(scenarioDir, 'checks.json'), JSON.stringify(outcome.checks, null, 2));
        const failed = outcome.checks.filter(c => !c.ok);
        if (!outcome.checks.some(c => !c.observation) && !outcome.unverified) {
          failed.push({ name: 'Scenario coverage', detail: 'No assertions ran' });
        }
        if (outcome.unverified && !failed.length) { record(id, versionKey, 'unverified', `not run here: ${outcome.unverified}`, { evidence: rel(path.join(scenarioDir, 'checks.json')) }); continue; }
        record(id, versionKey, failed.length ? 'fail' : 'pass', failed.length ? failed.map(c => `${c.name}: ${c.detail}`).join(' || ') : `${outcome.checks.filter(c => !c.observation).length} checks passed${outcome.checks.some(c => c.observation) ? `; ${outcome.checks.filter(c => c.observation).map(c => `${c.name.replace(/^observation: /, '')}: ${c.detail}`).join('; ')}` : ''}`,
          { evidence: rel(path.join(scenarioDir, 'checks.json')), reproduce: `node benchmarks/release-readiness.mjs --only installed --journeys <journey with ${id}>`, ms: Date.now() - started, checks: outcome.checks });
      }
      const posts = sites.log.filter(entry => entry.method === 'POST');
      if (posts.length) record('installed:fixture-posts', versionKey, 'fail', `the fixture portals received ${posts.length} POST(s): ${JSON.stringify(posts).slice(0, 300)}`, {});
    } finally { await sites.close(); }
  }
}

// From the public release to the candidate, the way an installed person updates.
async function updateCheck() {
  const id = 'installed:update';
  if (!installedChecks.includes(id)) return;
  if (!baseline) { results[`${id}@candidate`] = { status: 'unverified', reality: INSTALLED_REALITY, detail: 'not run: pass --baseline <public release tag> to update from it', version: 'candidate' }; return; }
  const out = path.join(evidence, 'installed', 'update');
  await mkdir(out, { recursive: true });
  say(`RUN  ${id} (${baseline} → candidate)`);
  const started = Date.now();
  const { user, run } = await installFresh('baseline', 'updater');
  await writeFile(path.join(out, 'install-baseline.log'), run.output);
  const fail = detail => record(id, 'candidate', 'fail', detail, { evidence: rel(out), reproduce: `node benchmarks/release-readiness.mjs --baseline ${baseline} --only installed --journeys J04`, ms: Date.now() - started });
  if (run.code !== 0) return fail(`installing ${baseline} failed: ${lastLine(run.output)}`);
  const port = nextPort();
  const journeyOut = path.join(out, 'journey');
  const first = await journeyDriver(user, 'journey', journeyOut, port);
  if (first.run.code !== 0) return record(id, 'candidate', 'unverified', `not run: the first-run journey on ${baseline} did not finish (${lastLine(first.summary?.error || first.run.output)})`, { evidence: rel(journeyOut) });
  // The journey wrote a marker into the app folder; an update must replace that folder.
  const update = await runAs(user, user.launcher, ['update', '--version', 'main'], { env: cleanPathEnv(user), timeout: 20 * MINUTE });
  await writeFile(path.join(out, 'update.log'), update.output);
  if (update.code !== 0) return fail(`plainhand update exit ${update.code}: ${lastLine(update.output)}`);
  const status = await runAs(user, user.launcher, ['status', '--json'], { env: cleanPathEnv(user) });
  await writeFile(path.join(out, 'status-after-update.log'), status.output);
  if (existsSync(path.join(user.appRoot, '.journey-marker'))) return fail('the update left the old app folder in place');
  const after = await journeyDriver(user, 'after-reinstall', journeyOut, port);
  if (after.run.code !== 0) return fail(`after the update: ${lastLine(after.summary?.error || after.run.output)}`);
  const rollback = await runAs(user, user.launcher, ['rollback'], { env: cleanPathEnv(user), timeout: 20 * MINUTE });
  await writeFile(path.join(out, 'rollback.log'), rollback.output);
  if (rollback.code !== 0) return fail(`plainhand rollback exit ${rollback.code}: ${lastLine(rollback.output)}`);
  const versionAfterRollback = (await runAs(user, user.launcher, ['--version'], { env: cleanPathEnv(user) })).output.trim();
  // The same before-update facts, in the folder the post-rollback check reads.
  const afterRollback = path.join(out, 'after-rollback');
  await mkdir(afterRollback, { recursive: true });
  await cp(path.join(journeyOut, 'workspace-before.json'), path.join(afterRollback, 'workspace-before.json'));
  const back = await journeyDriver(user, 'after-reinstall', afterRollback, port);
  if (back.run.code !== 0) return fail(`after rolling back to ${versionAfterRollback}: ${lastLine(back.summary?.error || back.run.output)}`);
  record(id, 'candidate', 'pass', `${baseline} → candidate (main) kept the profile, job and AI connection and started by typing plainhand; rollback to ${versionAfterRollback} kept them too`, { evidence: rel(out), reproduce: `node benchmarks/release-readiness.mjs --baseline ${baseline} --only installed --journeys J04`, ms: Date.now() - started });
}

if (runInstalled && installedChecks.length) {
  await mkdir(tarballs, { recursive: true });
  workBase = await mkdtemp(path.join(os.tmpdir(), 'plainhand-release-readiness-'));
  try {
    withoutNode = cleanMachinePath(workBase);
    if (baseline) await installedForVersion('baseline');
    await installedForVersion('candidate');
    await updateCheck();
  } finally {
    if (!options.keep) for (const user of fakeUsers) await user.cleanup().catch(() => {});
    if (!options.keep) await rm(workBase, { recursive: true, force: true }).catch(() => {});
  }
}

// ── Verdicts ─────────────────────────────────────────────────────────────────
const RANK = { pass: 0, unverified: 1, fail: 2 };
const worst = statuses => statuses.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'pass');
function checkResult(id, versionKey = 'candidate') {
  const [kind] = id.split(':');
  if (kind === 'ci') return { status: 'unverified', reality: 'CI only (another OS)', detail: `runs in ${CI_CHECKS[id].workflow}; not run here. ${CI_CHECKS[id].note}`, reproduce: `gh workflow run ${path.basename(CI_CHECKS[id].workflow)} (maintainer; not run by this benchmark)` };
  if (kind === 'live') return { status: 'unverified', reality: 'live (real accounts or sites)', detail: LIVE_CHECKS[id], reproduce: 'not automated by this benchmark' };
  if (kind === 'installed') return results[`${id}@${versionKey}`] || { status: 'unverified', reality: INSTALLED_REALITY, detail: runInstalled ? 'not run' : 'not run (--only suites)' };
  if (versionKey !== 'candidate') return { status: 'unverified', reality: NODE_REALITY, detail: 'suites run on the candidate source only' };
  return results[id] || { status: 'unverified', reality: kind === 'bench' ? 'controlled benchmark' : NODE_REALITY, detail: runSuites ? 'not run' : 'not run (--only installed)' };
}
function verdicts(versionKey) {
  return journeys.map(journey => {
    const requirements = journey.requirements.map(requirement => {
      const checks = requirement.checks.map(id => ({ id, ...checkResult(id, versionKey) }));
      return { text: requirement.text, status: worst(checks.map(c => c.status)), checks };
    });
    return { id: journey.id, title: journey.title, owner: journey.owner, status: worst(requirements.map(r => r.status)), requirements };
  });
}
const report = {
  benchmark: 'release-readiness', schema: 1, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(),
  host: { platform: process.platform, arch: process.arch, release: os.release(), node: process.version },
  versions, sharedCaches, owners: OWNERS, notShipped: NOT_SHIPPED,
  journeys: verdicts('candidate'),
  ...(baseline ? { baselineJourneys: verdicts('baseline') } : {}),
  extraFailures: Object.entries(results).filter(([id]) => id.startsWith('installed:fixture-posts')).map(([id, r]) => ({ id, ...r })),
};
const count = list => Object.fromEntries(['pass', 'unverified', 'fail'].map(s => [s, list.filter(j => j.status === s).length]));
report.summary = { candidate: count(report.journeys), ...(baseline ? { baseline: count(report.baselineJourneys) } : {}) };
report.status = report.journeys.some(j => j.status === 'fail') || report.extraFailures.length ? 'fail' : report.journeys.some(j => j.status === 'unverified') ? 'unverified' : 'pass';
await writeFile(path.join(evidence, 'results.json'), JSON.stringify(report, null, 2));

// A green automated run can still have live-only and external CI gaps.
// Give release reviewers a short list without making them search the TAP logs.
const outstanding = report.journeys.flatMap(j => j.requirements.flatMap(r =>
  r.checks.filter(c => c.status !== 'pass').map(c => ({
    journey: j.id, id: c.id, status: c.status, text: r.text,
    scope: c.id.startsWith('live:') ? 'Live verification' : c.id.startsWith('ci:') ? 'Separate CI evidence' : 'Release blocker',
  }))));
const review = [
  '## Release evidence still needed', '',
  `Candidate \`${candidateCommit}\` · ${journeys.length} ${journeys.length === 1 ? 'journey' : 'journeys'} in this run`, '',
  'Check separate CI results on this commit. Limit support claims to verified environments. See docs/internal/RELEASE.md.', '',
  ...outstanding.map(c => `- **${c.scope}** · ${c.journey} · \`${c.id}\` (${c.status}) — ${c.text}`),
  ...report.extraFailures.map(f => `- **Release blocker** · \`${f.id}\``),
  ...(!outstanding.length && !report.extraFailures.length ? ['No outstanding checks in this run.'] : []), '',
];
await writeFile(path.join(evidence, 'REVIEW.md'), review.join('\n'));

// ── README ───────────────────────────────────────────────────────────────────
const icon = { pass: 'PASS', fail: 'FAIL', unverified: 'UNVERIFIED' };
const cell = text => String(text ?? '').replace(/[\\|]/g, '\\$&').replace(/[\r\n]+/g, ' ');
const lines = [
  '# Release readiness', '',
  `Status: **${icon[report.status]}** (${report.summary.candidate.pass} pass, ${report.summary.candidate.unverified} unverified, ${report.summary.candidate.fail} fail of ${report.journeys.length} journeys)`, '',
  'A journey passes only when every requirement ran here and passed. CI-only, live and skipped checks keep it unverified.', '',
  '## Versions', '',
  '| | Version | Commit archived | Note |', '| --- | --- | --- | --- |',
  ...Object.entries(versions).map(([key, v]) => `| ${key} | ${v.version} | \`${v.archived.slice(0, 12)}\`${v.archived !== v.head ? ` (HEAD \`${v.head.slice(0, 12)}\`)` : ''} | ${cell(v.note)} |`), '',
  `Host: ${report.host.platform} ${report.host.arch} ${report.host.release}, Node ${report.host.node}. Shared download caches: npm and Playwright browsers (${cell(Object.values(sharedCaches).join(', '))}).`, '',
  '## Journeys', '',
  `| Journey | Owner | Candidate${baseline ? ` | ${baseline}` : ''} |`, `| --- | --- | ---${baseline ? ' | ---' : ''} |`,
  ...report.journeys.map((j, i) => `| ${j.id} ${cell(j.title)} | ${j.owner} | ${icon[j.status]}${baseline ? ` | ${icon[report.baselineJourneys[i].status]}` : ''} |`), '',
];
for (const journey of report.journeys) {
  lines.push(`### ${journey.id} ${journey.title}: ${icon[journey.status]}`, '');
  for (const requirement of journey.requirements) {
    lines.push(`- **${icon[requirement.status]}** ${requirement.text}`);
    for (const c of requirement.checks) lines.push(`  - \`${c.id}\` ${icon[c.status]}: ${cell(c.detail)}${c.evidence ? ` ([evidence](${c.evidence}))` : ''}  \n    _${cell(c.reality)}_${c.reproduce ? `  \n    Reproduce: \`${cell(c.reproduce)}\`` : ''}`);
  }
  lines.push('');
}
lines.push('## Not shipped, not judged', '', ...Object.entries(NOT_SHIPPED).map(([what, why]) => `- ${what}: ${why}`), '');
if (report.extraFailures.length) lines.push('## Other failures', '', ...report.extraFailures.map(f => `- ${f.id}: ${cell(f.detail)}`), '');
lines.push('## Reproduce this run', '', '```sh', `node benchmarks/release-readiness.mjs${baseline ? ` --baseline ${baseline}` : ''}${options.journeys ? ` --journeys ${options.journeys}` : ''}${options.only ? ` --only ${options.only}` : ''}`, '```', '');
await writeFile(path.join(evidence, 'README.md'), lines.join('\n'));

if (options.json) console.log(JSON.stringify(report, null, 2));
else {
  say('');
  for (const journey of report.journeys) say(`${icon[journey.status].padEnd(10)} ${journey.id} ${journey.title}`);
  say(`\n${icon[report.status]}: ${JSON.stringify(report.summary)}\nEvidence: ${path.relative(ROOT, evidence)}/README.md`);
}
if (options['require-automated']) {
  const missing = [...nodeChecks, ...benchChecks, ...installedChecks]
    .filter(id => checkResult(id, 'candidate').status === 'unverified');
  if (missing.length) {
    console.error('Automated checks without a verdict:', missing.join(', '));
    process.exitCode = 1;
  }
}
if (report.status === 'fail') process.exitCode = 1;
