#!/usr/bin/env node
// One offline verification and benchmark gate for Plainhand. Discovers every test
// file, runs each lane as argument-array child processes (never a shell string),
// and writes one evidence directory under output/verification-*.
//
//   node benchmarks/benchmark-suite.mjs [--lane all|core|cloud|desktop|benchmarks]
//     [--list] [--json] [--coverage [--min-line-coverage <pct>]] [--require-database] [--require-complete]
//     [--desktop-smoke] [--baseline <results.json|dir>] [--live <provider>]
//
// See docs/internal/BENCHMARKING.md.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  coverageProblems, isRuntimeSource, mergeLcov, npmCommand, parseGoCoverProfile, parseMinLineCoverage, parseTap, playwrightReportEnv, skipProblem, summarizeCoverage,
} from './lib/suite-tools.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values: options } = parseArgs({
  options: {
    lane: { type: 'string', default: 'all' },
    list: { type: 'boolean' },
    json: { type: 'boolean' },
    live: { type: 'string' },
    baseline: { type: 'string' },
    coverage: { type: 'boolean' },
    'min-line-coverage': { type: 'string' },
    'require-complete': { type: 'boolean' },
    'require-database': { type: 'boolean' },
    'desktop-smoke': { type: 'boolean' },
  },
});
const LANES = ['all', 'core', 'cloud', 'desktop', 'benchmarks'];
const { lane } = options;
if (!LANES.includes(lane)) throw new Error(`Use --lane ${LANES.join(', ')}.`);
if (options.live && lane !== 'all') throw new Error('Use --live <provider> with the full suite.');
if (options.baseline && !['all', 'benchmarks'].includes(lane)) throw new Error('Use --baseline with the all or benchmarks lane.');
if (options['require-database'] && !['all', 'cloud'].includes(lane)) throw new Error('Use --require-database with the all or cloud lane.');
if (options['desktop-smoke'] && !['all', 'desktop'].includes(lane)) throw new Error('Use --desktop-smoke with the all or desktop lane.');
const minLineCoverage = parseMinLineCoverage(options['min-line-coverage']);
if (minLineCoverage !== null && !options.coverage) throw new Error('Use --min-line-coverage with --coverage.');
const selected = area => lane === 'all' || lane === area;
// Launching Electron requires an installed Electron binary and a display; opt in with --desktop-smoke.
const desktopSmoke = Boolean(options['desktop-smoke']);

// ── Inventory ────────────────────────────────────────────────────────────────
// Every test and benchmark file must be classified here; an unclassified file
// stops the run instead of being silently left out.
const testsDir = path.join(root, 'tests');
const entries = await readdir(testsDir, { withFileTypes: true });
const files = entries.filter(entry => entry.isFile()).map(entry => entry.name).sort();
for (const entry of entries.filter(entry => entry.isDirectory())) {
  const nested = (await readdir(path.join(testsDir, entry.name), { recursive: true })).filter(name => /(^|[\\/])test-[^\\/]*\.mjs$|\.(test|spec)\.[cm]?js$/.test(name));
  if (nested.length) throw new Error(`Move tests out of tests/${entry.name} or register them in benchmark-suite.mjs: ${nested.join(', ')}`);
}
const optIn = files.filter(name => /^test-.*-live\.mjs$/.test(name) || name === 'test-plainhand-ats-observe.mjs' || name === 'test-cloud-backup-restore.mjs');
const nodeFiles = files.filter(name => /^test-(?!all\.mjs$).*\.mjs$/.test(name) && !name.endsWith('.spec.mjs') && !optIn.includes(name));
const cloudFiles = nodeFiles.filter(name => /^test-(cloud-|extension-|mobile-pwa\.mjs)/.test(name));
const coreFiles = nodeFiles.filter(name => !cloudFiles.includes(name));
const configs = {
  'playwright-onboarding.config.mjs': 'test-cloud-onboarding.spec.mjs',
  'playwright-claude-handoff.config.mjs': 'test-cloud-claude-handoff.spec.mjs',
  'playwright-workspace-transfer.config.mjs': 'test-cloud-workspace-transfer.spec.mjs',
};
const specs = files.filter(name => name.endsWith('.spec.mjs'));
if (specs.join() !== Object.values(configs).sort().join()) {
  throw new Error('Register each Playwright spec and its config in benchmark-suite.mjs.');
}
// Run by .github/workflows/clean-machine-journey.yml against an installed copy, never in-process.
// hosted-novice-journey.mjs is its own step in the cloud job of .github/workflows/test.yml.
const support = ['clean-machine-journey.mjs', 'hosted-novice-journey.mjs', 'cloud-test-db.mjs', 'extension-fixture.mjs', 'run-test-suite.mjs', 'test-all.mjs', ...Object.keys(configs)];
const unclassified = files.filter(name => /\.[cm]?js$/.test(name) && ![...nodeFiles, ...specs, ...optIn, ...support].includes(name));
if (unclassified.length) throw new Error(`Classify these tests/ files in benchmark-suite.mjs: ${unclassified.join(', ')}`);
const desktopFiles = (await readdir(path.join(root, 'desktop/tests'))).filter(name => name.endsWith('.test.cjs')).sort();

// Offline benchmarks run in the benchmarks lane; the rest need an account, the
// network or a previous evidence directory and are listed, never run implicitly.
const benchmarkRuns = {
  invariants: 'benchmark-workflow-invariants.mjs',
  simulation: 'benchmark-simulation.mjs',
  evaluation: 'benchmark-eval.mjs',
  calibration: 'benchmark-calibration.mjs',
  profile: 'benchmark-profile.mjs',
  implementations: 'benchmark-implementations.mjs',
  tailoring: 'benchmark-tailoring.mjs',
  portals: 'benchmark-portals.mjs',
};
const benchmarkOptIn = {
  'benchmark-real-sites.mjs': 'Inspects live employer postings over the network (nothing is filled or submitted).',
  'benchmark-review-quality.mjs': 'Needs --provider <id> and makes real model calls.',
  'benchmark-judge.mjs': 'Needs --judge <provider> and an evaluation evidence directory; makes real model calls.',
  'benchmark-status.mjs': 'Read-only report over output/; it runs nothing.',
  'benchmark-suite.mjs': 'This runner.',
  'release-readiness.mjs': 'Per-journey release verdicts: installs Plainhand into isolated fake users with the real installer (downloads Node.js and npm packages) and reruns journey suites; run on demand (npm run benchmark:release).',
};
const benchmarkFiles = (await readdir(path.join(root, 'benchmarks'))).filter(name => name.endsWith('.mjs')).sort();
const unregistered = benchmarkFiles.filter(name => !Object.values(benchmarkRuns).includes(name) && !benchmarkOptIn[name]);
if (unregistered.length) throw new Error(`Register these benchmarks in benchmark-suite.mjs: ${unregistered.join(', ')}`);

const inventory = {
  core: ['test-all.mjs', ...coreFiles],
  cloud: [...cloudFiles, ...specs],
  desktop: desktopFiles.map(name => 'desktop/tests/' + name),
  benchmarks: Object.values(benchmarkRuns),
  optIn: {
    tests: optIn,
    benchmarks: benchmarkOptIn,
    external: {
      ...(desktopSmoke ? {} : { 'desktop smoke': 'Launches the Electron app and needs the Electron binary plus a display: pass --desktop-smoke with the desktop or all lane (use xvfb-run -a when headless); CI desktop-check.yml runs it with xvfb.' }),
      'hosted Docker render smoke': 'Docker-based check in the CI cloud job: render-smoke inside node:22-bookworm-slim. The cloud lane runs the same trace and render smoke without Docker (cloud-trace).',
      'hosted backup → restore proof': 'tests/test-cloud-backup-restore.mjs needs Postgres, age, pg_dump 17 and an S3-compatible store (moto); CI job backup-restore runs it (npm run test:cloud:backup).',
    },
  },
};
// ── Jobs ─────────────────────────────────────────────────────────────────────
// --list defines the same jobs (so it can print them) but creates no evidence
// directory and runs nothing.
const listing = Boolean(options.list);
if (!listing) await mkdir(path.join(root, 'output'), { recursive: true });
const evidence = listing
  ? path.join(root, 'output', 'verification-list')
  : await mkdtemp(path.join(root, 'output', 'verification-' + new Date().toISOString().slice(0, 10) + '-'));
const browser = name => path.join(evidence, 'browser', name);
const browserCoverage = options.coverage ? path.join(evidence, 'browser-coverage') : null;
if (browserCoverage && !listing) await mkdir(browserCoverage, { recursive: true });
const env = {
  ...process.env,
  ...(browserCoverage ? { PLAINHAND_BROWSER_COVERAGE: browserCoverage } : {}),
  FORCE_COLOR: '0',
  PLAINHAND_UI_OUTPUT: browser('local'),
  PLAINHAND_U08_EVIDENCE: browser('portals'),
  PLAINHAND_U12_SHOTS: browser('review'),
  PLAINHAND_MOBILE_SHOTS: browser('mobile'),
};
const MINUTE = 60_000;
const jobs = [];
// The lane each job below belongs to, for --list.
let jobLane = 'all';
// Run once when the suite ends, even when a job or its setup failed.
const cleanups = [];
function nodeJob(id, args, extras = {}) {
  jobs.push({ id, lane: jobLane, command: process.execPath, args, ...extras });
}
function npmJob(id, args, extras = {}) {
  // On Windows this runs npm-cli.js with this Node, not the .cmd shim (see suite-tools.mjs).
  jobs.push({ id, lane: jobLane, ...npmCommand(args), ...extras });
}
// Runtime sources Node measures with --coverage. Browser files (web UI, dashboard,
// extension) are also measured in Chromium through tests/helpers/browser-coverage.mjs;
// tests, fixtures and vendored code never count.
const COVERAGE_INCLUDE = [
  'plainhand/**/*.mjs', 'lib/**/*.mjs', 'providers/**/*.{mjs,js}', 'portal-adapters/**/*.mjs', 'adapters/**/*.mjs',
  'api/**/*.mjs', 'bin/**/*.mjs', 'dashboard/node/**/*.{mjs,js}', 'dashboard-web/**/*.js', 'extension/**/*.js',
  'scripts/**/*.mjs', 'desktop/src/**/*.{cjs,mjs}', 'desktop/scripts/**/*.{cjs,mjs}', 'plainhand-*.mjs',
  'demo/**/*.mjs', 'scaffolder/**/*.mjs',
];
const COVERAGE_EXCLUDE = ['**/vendor/**', '**/node_modules/**', 'tests/**', 'desktop/tests/**', 'desktop/build/**', 'plainhand/test-*.mjs'];
function nodeTests(id, names, extras = {}) {
  const coverage = id + '.lcov';
  const args = ['--test', '--test-reporter=tap', '--test-concurrency=1'];
  if (options.coverage) {
    args.push(
      '--experimental-test-coverage',
      ...COVERAGE_INCLUDE.map(glob => '--test-coverage-include=' + glob),
      ...COVERAGE_EXCLUDE.map(glob => '--test-coverage-exclude=' + glob),
      '--test-reporter=lcov', '--test-reporter-destination=stdout',
      '--test-reporter-destination=' + path.join(evidence, coverage),
    );
  }
  nodeJob(id, [...args, ...names], { format: 'tap', coverage: options.coverage ? coverage : null, timeout: 30 * MINUTE, ...extras });
}

if (selected('core')) {
  jobLane = 'core';
  nodeJob('repository', ['tests/test-all.mjs', '--quick', '--contracts-only']);
  // A stale extension/vendor bundle fails this job and so the suite result (and CI);
  // the remaining jobs still run.
  nodeJob('extension-vendor', ['scripts/build-extension.mjs', '--check'], { timeout: 2 * MINUTE });
  // Instrumented browser tests share a serial runner and can exceed 30 minutes on CI.
  nodeTests('core', coreFiles.map(name => 'tests/' + name), { timeout: (options.coverage ? 50 : 30) * MINUTE });
  const goCover = options.coverage ? ['-coverprofile=' + path.join(evidence, 'go.cover')] : [];
  jobs.push({ id: 'go', lane: jobLane, command: 'go', args: ['test', ...goCover, './...'], cwd: path.join(root, 'dashboard') });
}
if (selected('cloud')) {
  jobLane = 'cloud';
  nodeTests('cloud', cloudFiles.map(name => 'tests/' + name), { database: true });
  const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'));
  for (const [config, spec] of Object.entries(configs)) {
    const id = spec.replace(/^test-|\.spec\.mjs$/g, '');
    nodeJob(id, [cli, 'test', '-c', 'tests/' + config, '--reporter=json', '--output', browser(spec)], {
      format: 'playwright', env: playwrightReportEnv(evidence, id),
    });
  }
  // The hosted function: trace api/index.mjs with @vercel/nft exactly as the CI cloud
  // job does, copy the bundle outside the repository (so nothing resolves from the
  // checkout's node_modules) and render a synthetic packet to PDF from inside it.
  // Both directories are private to this run: the trace is built straight into a
  // fresh directory outside the checkout (never the shared tmp/hosted-trace), and
  // the smoke gets its own empty TMPDIR so Sparticuz Chromium really extracts on the
  // cold render instead of reusing a previous run's binary. Both are removed when
  // the suite ends, whatever happened.
  const runId = path.basename(evidence);
  const traced = path.join(tmpdir(), 'plainhand-hosted-trace-' + runId);
  const smokeTmp = path.join(tmpdir(), 'plainhand-render-tmp-' + runId);
  cleanups.push(() => rm(traced, { recursive: true, force: true }), () => rm(smokeTmp, { recursive: true, force: true }));
  nodeJob('cloud-trace', ['scripts/cloud/trace-build.mjs', '--out', traced], { timeout: 5 * MINUTE });
  nodeJob('cloud-render-smoke', ['scripts/cloud/render-smoke.mjs'], {
    cwd: traced, env: { VERCEL: '1', TMPDIR: smokeTmp, TMP: smokeTmp, TEMP: smokeTmp }, timeout: 5 * MINUTE, needs: 'cloud-trace',
    before: async () => { await rm(smokeTmp, { recursive: true, force: true }); await mkdir(smokeTmp, { recursive: true }); },
    after: () => rm(smokeTmp, { recursive: true, force: true }),
  });
}
if (selected('desktop')) {
  jobLane = 'desktop';
  // Mirrors CI desktop-check.yml: install the pinned Electron toolchain, stage the
  // runtime and build the unpacked app so the package checks run instead of skipping.
  npmJob('desktop-install', ['ci', '--prefix', 'desktop', '--no-audit', '--no-fund']);
  if (process.platform === 'linux') npmJob('desktop-package', ['--prefix', 'desktop', 'run', 'pack:linux']);
  else npmJob('desktop-package', ['--prefix', 'desktop', 'run', 'stage']);
  nodeTests('desktop', inventory.desktop);
  if (desktopSmoke) npmJob('desktop-smoke', ['--prefix', 'desktop', 'run', 'smoke'], { timeout: 5 * MINUTE });
  npmJob('dependencies-desktop', ['audit', '--prefix', 'desktop', '--omit=dev', '--audit-level=high']);
  npmJob('dependencies-desktop-runtime', ['audit', '--prefix', 'desktop/runtime', '--omit=dev', '--audit-level=high']);
}
if (selected('benchmarks')) {
  jobLane = 'benchmarks';
  for (const [id, file] of Object.entries(benchmarkRuns)) {
    const comparison = id === 'evaluation' && options.baseline ? ['--baseline', path.resolve(options.baseline)] : [];
    nodeJob(id, ['benchmarks/' + file, '--out', path.join(evidence, id), ...comparison], { timeout: 20 * MINUTE });
  }
}
// Audit shipped runtime dependencies at high severity; dev-only build tools
// (e.g. @vercel/nft -> @mapbox/node-pre-gyp -> tar@7) are tracked separately.
jobLane = 'all';
if (lane === 'all') npmJob('dependencies', ['audit', '--omit=dev', '--audit-level=high']);
if (options.live) nodeJob('live', ['tests/test-plainhand-live.mjs', '--provider', options.live]);

if (listing) {
  // The inventory plus every job the selected lane runs, in order (a stale
  // extension vendor bundle fails the `extension-vendor` job; the rest still run).
  console.log(JSON.stringify({ ...inventory, jobs: jobs.map(job => ({ id: job.id, lane: job.lane })) }, null, 2));
  process.exit(0);
}

// ── Runner ───────────────────────────────────────────────────────────────────
async function run(job) {
  const started = performance.now();
  const blocked = job.needs && results.find(row => row.id === job.needs && !row.passed);
  if (blocked) return { id: job.id, passed: false, seconds: 0, problems: [`Not run because ${job.needs} failed.`] };
  try { await job.before?.(); }
  catch (error) {
    await job.after?.().catch(() => {});
    return { id: job.id, passed: false, seconds: 0, problems: [`Setup failed: ${error.message}`] };
  }
  const child = spawn(job.command, job.args, {
    cwd: job.cwd || root, env: job.env ? { ...env, ...job.env } : env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '', timedOut = false;
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => {
    timedOut = true;
    if (process.platform === 'win32') child.kill();
    else {
      try { process.kill(-child.pid, 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }, job.timeout || 10 * MINUTE);
  const result = await new Promise(resolve => {
    child.once('error', error => { stderr += error.message; });
    child.once('close', (exitCode, signal) => resolve({ exitCode, signal }));
  });
  clearTimeout(timer);
  await job.after?.().catch(() => {});
  const log = job.id + '.log';
  await writeFile(path.join(evidence, log), stdout + (stderr ? '\n' + stderr : ''));
  const row = { id: job.id, ...result, timedOut, seconds: Math.round((performance.now() - started) / 10) / 100, log, problems: [] };
  if (job.format === 'tap') {
    // Skipped suites are listed (suite: true) but not counted; see parseTap.
    Object.assign(row, parseTap(stdout));
  }
  if (job.format === 'playwright') {
    try {
      const reportJson = JSON.parse(await readFile(job.env.PLAYWRIGHT_JSON_OUTPUT_FILE, 'utf8'));
      const { expected, unexpected, flaky, skipped } = reportJson.stats;
      row.counts = { tests: expected + unexpected + flaky + skipped, pass: expected, fail: unexpected, flaky, skipped };
      const walk = suite => [...(suite.specs || []).flatMap(spec => spec.tests.filter(t => t.status === 'skipped').map(t => ({
        test: spec.title, kind: 'skip', reason: t.annotations?.map(a => a.description).filter(Boolean).join('; ') || '(no reason given)',
      }))), ...(suite.suites || []).flatMap(walk)];
      row.skips = (reportJson.suites || []).flatMap(walk);
    } catch {
      row.problems.push('Playwright did not produce a readable JSON report.');
    }
  }
  if (job.format && !(row.counts?.pass > 0)) row.problems.push('No passing tests were reported.');
  if (row.counts?.flaky) row.problems.push(`${row.counts.flaky} flaky test(s).`);
  if (row.counts && row.skips) {
    const problem = skipProblem(row.counts, row.skips, options['require-complete']);
    if (problem) row.problems.push(problem);
  }
  if (job.coverage) {
    const file = path.join(evidence, job.coverage);
    const bytes = existsSync(file) ? (await stat(file)).size : 0;
    const sources = bytes ? ((await readFile(file, 'utf8')).match(/^SF:/gm) || []).length : 0;
    row.coverage = { file: job.coverage, bytes, sources };
    if (!sources) row.problems.push('Coverage was requested but the LCOV file is missing or empty.');
  }
  if (job.database && options['require-database']) {
    const databaseSkips = (row.skips || []).filter(skip => /PLAINHAND_TEST_DATABASE_URL/.test(skip.reason));
    if (databaseSkips.length) row.problems.push(`${databaseSkips.length} Postgres-backed test(s) were skipped although --require-database was set.`);
  }
  if (result.exitCode !== 0) row.problems.unshift(`Exited with ${result.exitCode ?? 'signal ' + result.signal}.`);
  if (timedOut) row.problems.unshift(`Exceeded the ${Math.round((job.timeout || 10 * MINUTE) / MINUTE)}-minute limit.`);
  row.passed = !row.problems.length;
  return row;
}

const databaseConfigured = Boolean(process.env.PLAINHAND_TEST_DATABASE_URL);
const databaseRequired = Boolean(options['require-database']) && selected('cloud');
const results = [];
if (databaseRequired && !databaseConfigured) {
  results.push({ id: 'database', passed: false, seconds: 0, problems: ['--require-database was set but PLAINHAND_TEST_DATABASE_URL is not.'] });
  if (!options.json) console.log('FAIL database: --require-database was set but PLAINHAND_TEST_DATABASE_URL is not.');
}
try {
  for (const job of jobs) {
    if (!options.json) console.log(`RUN  ${job.id}`);
    let row;
    try { row = await run(job); }
    catch (error) { row = { id: job.id, passed: false, seconds: 0, problems: [`Runner error: ${error.message}`] }; }
    results.push(row);
    if (!options.json) console.log(`${row.passed ? 'PASS' : 'FAIL'} ${row.id} (${row.seconds}s)${row.problems.length ? ' · ' + row.problems.join(' ') : ''}`);
  }
} finally {
  for (const cleanup of cleanups) await cleanup().catch(() => {});
}

// ── Benchmark metrics ────────────────────────────────────────────────────────
const metrics = {};
for (const [id, file, pick] of [
  ['invariants', 'results.json', report => report.results],
  ['simulation', 'report.json', ({ results: _, ...summary }) => summary],
  ['evaluation', 'results.json', report => report.summary],
  ['calibration', 'results.json', report => ({ cases: report.cases, rules: report.rules })],
  ['profile', 'results.json', report => report.aggregate],
  ['implementations', 'summary.json', report => report.summaries],
  ['tailoring', 'results.json', report => report.summary],
  ['portals', 'results.json', report => report.summary],
]) {
  const target = path.join(evidence, id, file);
  if (!existsSync(target)) continue;
  const report = JSON.parse(await readFile(target, 'utf8'));
  metrics[id] = { evidence: path.relative(evidence, target), summary: pick(report) };
  if (report.comparison) metrics[id].comparison = report.comparison;
}
const evaluationRow = results.find(row => row.id === 'evaluation');
if (evaluationRow && options.baseline) {
  const comparison = metrics.evaluation?.comparison;
  if (!comparison) evaluationRow.problems.push('A baseline was given but no comparison was produced.');
  else if (comparison.comparable === false) evaluationRow.problems.push(`Baseline not comparable: ${comparison.reason}`);
  else if (comparison.regressions?.length) evaluationRow.problems.push(`Regressions against the baseline: ${comparison.regressions.join(', ')}.`);
  evaluationRow.passed = !evaluationRow.problems.length;
}

// ── Coverage ─────────────────────────────────────────────────────────────────
// Node LCOV from each lane, Chromium V8 coverage from the browser tests and Go
// statement coverage, measured against every runtime source in the repository.
function runtimeInventory() {
  try {
    return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\n').filter(Boolean).filter(file => existsSync(path.join(root, file)));
  } catch {
    // Not a git checkout: walk the tree, skipping hidden and installed directories.
    return readdirSync(root, { recursive: true }).map(file => String(file).split(path.sep).join('/'))
      .filter(file => !/(^|\/)(\.[^/]*|node_modules|output|tmp)\//.test(file));
  }
}
let coverageSummary = null;
if (options.coverage) {
  const lcovFiles = [
    ...results.filter(row => row.coverage?.sources).map(row => path.join(evidence, row.coverage.file)),
    ...(await readdir(browserCoverage)).filter(name => name.endsWith('.lcov')).sort().map(name => path.join(browserCoverage, name)),
  ];
  const browserFiles = lcovFiles.filter(file => file.startsWith(browserCoverage));
  const merged = mergeLcov(await Promise.all(lcovFiles.map(file => readFile(file, 'utf8'))), root);
  const browserMerged = mergeLcov(await Promise.all(browserFiles.map(file => readFile(file, 'utf8'))), root);
  const runtimeFiles = runtimeInventory().filter(isRuntimeSource);
  coverageSummary = {
    generatedAt: new Date().toISOString(), lane,
    sources: {
      node: results.filter(row => row.coverage?.sources).map(row => row.coverage.file),
      browser: { files: browserFiles.length, sourcesMeasured: browserMerged.size, directory: 'browser-coverage' },
    },
    js: summarizeCoverage(merged, runtimeFiles),
    browserOnly: summarizeCoverage(browserMerged, runtimeFiles.filter(file => /^(plainhand\/web|dashboard-web|extension)\//.test(file))),
    go: null,
    minLineCoverage,
  };
  // Keep the browser-only view short: its file lists repeat the merged ones.
  delete coverageSummary.browserOnly.lowCoverageFiles;
  const goProfile = path.join(evidence, 'go.cover');
  if (existsSync(goProfile)) coverageSummary.go = { profile: 'go.cover', ...parseGoCoverProfile(await readFile(goProfile, 'utf8')) };
  await writeFile(path.join(evidence, 'coverage-summary.json'), JSON.stringify(coverageSummary, null, 2) + '\n');
  const row = { id: 'coverage', seconds: 0, problems: [], coverage: { file: 'coverage-summary.json' } };
  // Lanes that run browser tests (core and cloud) must produce Chromium coverage;
  // the core lane runs `go test`, which must measure statements.
  const browserLane = selected('core') || selected('cloud');
  if (browserLane && !browserFiles.length) row.problems.push('No browser V8 coverage was written; check PLAINHAND_BROWSER_COVERAGE hooks in the browser tests.');
  row.problems.push(...coverageProblems({
    js: coverageSummary.js, go: coverageSummary.go, browser: coverageSummary.browserOnly, minLineCoverage,
    expectGo: selected('core'), expectBrowser: browserLane && browserFiles.length > 0,
  }));
  row.passed = !row.problems.length;
  results.push(row);
  if (!options.json) console.log(`${row.passed ? 'PASS' : 'FAIL'} coverage · ${coverageSummary.js.linePct}% of lines in ${coverageSummary.js.filesMeasured}/${coverageSummary.js.filesTotal} runtime files${coverageSummary.go ? ` · Go ${coverageSummary.go.pct}%` : ''}${row.problems.length ? ' · ' + row.problems.join(' ') : ''}`);
}

// ── Report ───────────────────────────────────────────────────────────────────
const skipped = results.flatMap(row => (row.skips || []).map(skip => ({ job: row.id, ...skip })));
// A skipped suite hides its tests from the counts, so it counts as one skip here.
const skipCount = results.reduce((total, row) => total + (row.counts?.skipped || 0) + (row.counts?.todo || 0)
  + (row.skips || []).filter(skip => skip.suite).length, 0);
const passed = results.every(row => row.passed);
const report = {
  generatedAt: new Date().toISOString(), lane, evidence, inventory, results, metrics, skipped,
  runtime: { node: process.version, platform: process.platform, arch: process.arch },
  coverage: Boolean(options.coverage), coverageSummary, baseline: options.baseline ? path.resolve(options.baseline) : null,
  databaseConfigured, databaseRequired, skipCount, status: !passed ? 'failed' : skipCount ? 'passed-with-skips' : 'passed',
};
await writeFile(path.join(evidence, 'results.json'), JSON.stringify(report, null, 2) + '\n');
const cell = value => String(value ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
function coverageSection(summary) {
  const { js, go } = summary;
  return ['## Coverage', '',
    `Node LCOV (${summary.sources.node.join(', ') || 'none'}) merged with ${summary.sources.browser.files} Chromium V8 coverage file(s) from the browser tests. `
      + `**${js.linePct}%** of ${js.linesFound} lines in ${js.filesMeasured} of ${js.filesTotal} runtime JS files; ${js.untouchedFiles.length} untouched, ${js.lowCoverageFiles.length} below ${js.lowCoverageThreshold}%. `
      + 'Only what this lane ran is measured. [Summary](coverage-summary.json)', '',
    '| Area | Files measured / total | Lines hit / found | Line % |', '| --- | --- | --- | --- |',
    ...Object.entries(js.areas).map(([area, a]) => `| ${area} | ${a.filesMeasured}/${a.filesTotal} | ${a.linesHit}/${a.linesFound} | ${a.linePct} |`), '',
    ...(go ? [`Go statement coverage (dashboard/, [go.cover](go.cover)): **${go.pct}%** of ${go.statements} statements.`, '',
      '| Go package | Statements covered / total | % |', '| --- | --- | --- |',
      ...Object.entries(go.packages).map(([name, p]) => `| ${cell(name)} | ${p.covered}/${p.statements} | ${p.pct} |`), ''] : []),
  ];
}
const optInRows = [
  ...inventory.optIn.tests.map(name => [`tests/${name}`, 'Opt-in live, account or installed-model check.']),
  ...Object.entries(inventory.optIn.benchmarks).map(([name, why]) => [`benchmarks/${name}`, why]),
  ...Object.entries(inventory.optIn.external),
];
await writeFile(path.join(evidence, 'README.md'), [
  '# Plainhand verification', '',
  `Ran the **${lane}** lane on ${report.generatedAt}. Result **${report.status}** with ${skipCount} skipped or todo.`,
  `Postgres: ${databaseConfigured ? 'configured' : 'not configured'}${databaseRequired ? ' (required)' : ''}. Coverage: ${options.coverage ? 'collected' : 'not requested'}.`, '',
  '| Check | Status | Passed / total | Skipped | Seconds | Evidence |',
  '| --- | --- | --- | --- | --- | --- |',
  ...results.map(row => `| ${row.id} | ${row.passed ? 'pass' : 'fail'} | ${row.counts ? `${row.counts.pass}/${row.counts.tests}` : ''} | ${row.counts ? (row.counts.skipped || 0) + (row.counts.todo || 0) + (row.skips || []).filter(skip => skip.suite).length : ''} | ${row.seconds} | ${row.log ? `[Log](${row.log})` : ''}${row.coverage?.sources ? ` · [LCOV](${row.coverage.file}) (${row.coverage.sources} files)` : ''} |`),
  '',
  ...(results.some(row => row.problems.length) ? ['## Failures', '', ...results.filter(row => row.problems.length).map(row => `- **${row.id}**: ${row.problems.map(cell).join(' ')}`), ''] : []),
  ...(skipped.length ? ['## Skipped and TODO tests', '', 'These did not run. A skipped check is a gap in this run, not a pass.', '',
    '| Check | Test | Kind | Reason |', '| --- | --- | --- | --- |',
    ...skipped.map(skip => `| ${skip.job} | ${cell(skip.test)} | ${skip.suite ? 'skip (whole suite)' : skip.kind} | ${cell(skip.reason)} |`), ''] : []),
  ...(coverageSummary ? coverageSection(coverageSummary) : []),
  ...(Object.keys(metrics).length ? ['## Benchmarks', '', ...Object.entries(metrics).map(([id, metric]) => `- **${id}**: [${metric.evidence}](${metric.evidence})${metric.comparison ? ' · compared with baseline' : ''}`), ''] : []),
  '## Not run by this gate', '',
  'Opt-in checks need an account, a network target, installed models or a display. A green offline run does not cover them.', '',
  '| Check | Why it is opt-in |', '| --- | --- |',
  ...optInRows.map(([name, why]) => `| ${cell(name)} | ${cell(why)} |`), '',
  '[Machine-readable results and test inventory](results.json)', '',
].join('\n'));
if (options.json) console.log(JSON.stringify(report, null, 2));
else {
  for (const skip of skipped) console.log(`SKIP ${skip.job}: ${skip.suite ? 'suite ' : ''}${skip.test} (${skip.reason})`);
  console.log(`\n${report.status} · ${skipCount} skipped or todo · ${evidence}`);
  if (selected('cloud') && !databaseConfigured) console.log('Postgres checks require PLAINHAND_TEST_DATABASE_URL.');
}
process.exitCode = passed ? 0 : 1;
