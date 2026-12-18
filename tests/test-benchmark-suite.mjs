// Unit checks for the benchmark-suite helpers. Runs one tiny `node --test` fixture to
// read real TAP output; it never starts a suite lane.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import {
  coverageArea, coverageProblems, isRuntimeSource, mergeLcov, npmCommand, parseGoCoverProfile, parseLcov, parseMinLineCoverage, parseTap, playwrightReportEnv, skipCountMatches, skipProblem, summarizeCoverage,
} from '../benchmarks/lib/suite-tools.mjs';
import { contentFallbackAllowed, entriesToLcov, lcovRecord, resolveSource, urlCandidates, v8ToLineCounts } from './helpers/browser-coverage.mjs';

const FIXTURE = `import { test, describe, it } from 'node:test';
test('a', { skip: 'reason a' }, () => {});
describe('suite', { skip: 'suite reason' }, () => { it('child', () => {}); it('child two', () => {}); });
test('b', { todo: 'reason b' }, () => {});
test('parent', async t => { await t.test('nested child', { skip: 'nested reason' }, () => {}); await t.test('runs', () => {}); });
describe('outer', () => { it.skip('inner skipped', () => {}); it('inner ok', () => {}); });
test('no reason', { skip: true }, () => {});
`;

test('TAP parsing lists skipped tests, TODOs and whole skipped suites without a false count mismatch', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-tap-'));
  try {
    const file = path.join(dir, 'fixture.test.mjs');
    await writeFile(file, FIXTURE);
    // Without NODE_TEST_CONTEXT the child prints plain TAP instead of reporting to this runner.
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const { stdout } = await promisify(execFile)(process.execPath, ['--test', '--test-reporter=tap', file], { env, timeout: 30_000 });
    const { counts, skips } = parseTap(stdout);
    assert.equal(counts.skipped, 4);
    assert.equal(counts.todo, 1);
    assert.deepEqual(skips, [
      { test: 'a', kind: 'skip', reason: 'reason a' },
      { test: 'suite', kind: 'skip', reason: 'suite reason', suite: true },
      { test: 'b', kind: 'todo', reason: 'reason b' },
      { test: 'nested child', kind: 'skip', reason: 'nested reason' },
      { test: 'inner skipped', kind: 'skip', reason: '(no reason given)' },
      { test: 'no reason', kind: 'skip', reason: '(no reason given)' },
    ]);
    assert.equal(skipCountMatches(counts, skips), true);
    assert.equal(skipProblem(counts, skips, false), null);
    assert.match(skipProblem(counts, skips, true), /required suite/);
    assert.match(skipProblem({}, skips.filter(s => s.suite), true), /required suite/);
    assert.match(skipProblem({ todo: 1 }, [{ kind: 'todo' }], true), /required suite/);
    assert.equal(skipProblem({ pass: 1 }, [], true), null);
    // A skip the counts report but the list misses is still a mismatch.
    assert.equal(skipCountMatches(counts, skips.filter(skip => skip.test !== 'a')), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a skip whose diagnostic block says type: test is not marked as a suite', () => {
  const tap = [
    'ok 1 - lone # SKIP why',
    '  ---',
    '  duration_ms: 1',
    "  type: 'test'",
    '  ...',
    '1..1',
    '# tests 1', '# skipped 1', '# todo 0',
  ].join('\n');
  const { counts, skips } = parseTap(tap);
  assert.deepEqual(skips, [{ test: 'lone', kind: 'skip', reason: 'why' }]);
  assert.equal(skipCountMatches(counts, skips), true);
});

test('npm runs without a shell string on Windows', () => {
  const execPath = 'C:\\Program Files\\nodejs\\node.exe';
  const bundled = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js';
  const args = ['audit', '--audit-level=high'];

  assert.deepEqual(npmCommand(args, { platform: 'linux' }), { command: 'npm', args });

  const fromEnv = 'C:\\Users\\x\\npm\\bin\\npm-cli.js';
  assert.deepEqual(npmCommand(args, { platform: 'win32', execPath, env: { npm_execpath: fromEnv }, exists: file => file === fromEnv }),
    { command: execPath, args: [fromEnv, ...args] });

  // A non-JS npm_execpath (for example a .cmd shim) is ignored in favour of the bundled CLI.
  assert.deepEqual(npmCommand(args, { platform: 'win32', execPath, env: { npm_execpath: 'C:\\npm.cmd' }, exists: file => file === bundled }),
    { command: execPath, args: [bundled, ...args] });

  // With no npm-cli.js on disk, plain arguments fall back to cmd.exe; anything cmd.exe could interpret is refused.
  assert.deepEqual(npmCommand(args, { platform: 'win32', execPath, env: { ComSpec: 'C:\\Windows\\cmd.exe' }, exists: () => false }),
    { command: 'C:\\Windows\\cmd.exe', args: ['/d', '/s', '/c', 'npm audit --audit-level=high'] });
  for (const unsafe of ['a&calc', 'a b', '"x"', '%PATH%', 'a|b', 'a>b', 'a^b', '!x!'])
    assert.throws(() => npmCommand(['run', unsafe], { platform: 'win32', execPath, env: {}, exists: () => false }), /unsafe for cmd\.exe/);
});


// ── Coverage ─────────────────────────────────────────────────────────────────

test('V8 ranges become line counts: nested blocks override their function, blank lines follow their block', () => {
  const source = [
    'function used() {',       // 1
    '  return 1;',             // 2
    '}',                       // 3
    'function unused() {',     // 4
    '',                        // 5
    '  return 2;',             // 6
    '}',                       // 7
    'if (used()) { ok(); } else { never(); }', // 8: partly run, so hit
    'if (false) {',            // 9
    '  never();',              // 10
    '}',                       // 11
  ].join('\n') + '\n';
  const at = text => source.indexOf(text);
  const functions = [
    { ranges: [{ startOffset: 0, endOffset: source.length, count: 1 }] },
    { ranges: [{ startOffset: 0, endOffset: at('function unused'), count: 1 }] },
    { ranges: [{ startOffset: at('function unused'), endOffset: at('if (used())'), count: 0 }] },
    { ranges: [{ startOffset: at('else {'), endOffset: at('if (false)'), count: 0 }, { startOffset: at('{\n  never'), endOffset: source.length - 1, count: 0 }] },
  ];
  assert.deepEqual(v8ToLineCounts(source, functions), [1, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0]);
  // No trailing newline: the last line still counts once.
  assert.deepEqual(v8ToLineCounts('a();\nb();', [{ ranges: [{ startOffset: 0, endOffset: 9, count: 3 }] }]), [3, 3]);
  assert.equal(lcovRecord('x.js', [2, 0]), 'SF:x.js\nDA:1,2\nDA:2,0\nLF:2\nLH:1\nend_of_record\n');
});

test('browser coverage maps served and inline scripts to repo files by URL and content only', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-bcov-'));
  try {
    await mkdir(path.join(root, 'plainhand/web/ui'), { recursive: true });
    await mkdir(path.join(root, 'plainhand/web/vendor'), { recursive: true });
    await mkdir(path.join(root, 'dashboard-web'), { recursive: true });
    await mkdir(path.join(root, 'extension/content'), { recursive: true });
    const files = {
      'plainhand/web/ui/core.mjs': 'export const a = 1;\n',
      'plainhand/web/sw.js': 'self.web = 1;\n',
      'dashboard-web/sw.js': 'self.dashboard = 1;\n',
      'dashboard-web/app.js': 'window.dash = 1;\n',
      'extension/content/fill.js': 'window.fill = 1;\n',
      'plainhand/web/vendor/lib.js': 'window.vendor = 1;\n',
    };
    for (const [file, text] of Object.entries(files)) await writeFile(path.join(root, file), text);
    const entry = (url, source) => ({ url, source, functions: [{ ranges: [{ startOffset: 0, endOffset: source.length, count: 1 }] }] });
    assert.equal(resolveSource(entry('http://127.0.0.1:4100/ui/core.mjs?v=2', files['plainhand/web/ui/core.mjs']), root), 'plainhand/web/ui/core.mjs');
    // Both servers have an sw.js; the content decides.
    assert.equal(resolveSource(entry('http://localhost:5000/sw.js', files['dashboard-web/sw.js']), root), 'dashboard-web/sw.js');
    assert.equal(resolveSource(entry('http://localhost:5000/sw.js', files['plainhand/web/sw.js']), root), 'plainhand/web/sw.js');
    assert.equal(resolveSource(entry('http://127.0.0.1:9/assets/app.js', files['dashboard-web/app.js']), root), 'dashboard-web/app.js');
    assert.equal(resolveSource(entry('chrome-extension://abcdefghijklmnopabcdefghijklmnop/content/fill.js', files['extension/content/fill.js']), root), 'extension/content/fill.js');
    // Inline content (addScriptTag, injected content scripts) matches by content alone,
    // but a script fetched from an external origin never does, even when it is
    // byte-identical to a repo file.
    assert.equal(resolveSource(entry('', files['extension/content/fill.js']), root), 'extension/content/fill.js');
    assert.equal(resolveSource(entry(undefined, files['extension/content/fill.js']), root), 'extension/content/fill.js');
    assert.equal(resolveSource(entry('about:blank', files['extension/content/fill.js']), root), 'extension/content/fill.js');
    assert.equal(resolveSource(entry('http://localhost:5000/inline-page.html', files['extension/content/fill.js']), root), 'extension/content/fill.js');
    assert.equal(resolveSource(entry('https://employer.example/page.html', files['extension/content/fill.js']), root), null);
    assert.equal(resolveSource(entry('https://cdn.example/sw.js', files['plainhand/web/sw.js']), root), null);
    assert.equal(contentFallbackAllowed('chrome-extension://abcdefghijklmnopabcdefghijklmnop/x.js'), true);
    assert.equal(contentFallbackAllowed('http://127.0.0.1:9/x.js'), true);
    assert.equal(contentFallbackAllowed('https://localhost.evil.example/x.js'), false);
    assert.equal(contentFallbackAllowed('not a url'), false);
    // A malformed percent-escape names no file and never throws.
    assert.deepEqual(urlCandidates('http://127.0.0.1:4100/ui/%E0%A4%A.js'), []);
    // Vendored, edited or foreign scripts are never attributed.
    assert.equal(resolveSource(entry('http://127.0.0.1:4100/vendor/lib.js', files['plainhand/web/vendor/lib.js']), root), null);
    assert.equal(resolveSource(entry('http://127.0.0.1:4100/ui/core.mjs', 'export const a = 2;\n'), root), null);
    assert.deepEqual(urlCandidates('https://example.com/app.js'), []);
    // An encoded ../ only appears after decoding; it is refused, never resolved.
    assert.deepEqual(urlCandidates('http://127.0.0.1/ui/%2E%2E%2F..%2Fsecret.js'), []);
    const lcov = entriesToLcov([
      entry('http://127.0.0.1:4100/ui/core.mjs', files['plainhand/web/ui/core.mjs']),
      entry('http://127.0.0.1:4100/ui/core.mjs', files['plainhand/web/ui/core.mjs']),
      entry('http://127.0.0.1:4100/other.js', 'unknown();\n'),
    ], root);
    assert.equal(lcov, 'SF:plainhand/web/ui/core.mjs\nDA:1,2\nLF:1\nLH:1\nend_of_record\n');
    // One malformed URL in a flush never discards the valid entries beside it.
    const mixed = entriesToLcov([
      entry('http://127.0.0.1:4100/ui/%E0%A4%A.js', 'broken();\n'),
      { url: 'http://127.0.0.1:4100/ui/core.mjs', source: files['plainhand/web/ui/core.mjs'], functions: {} },
      entry('http://127.0.0.1:4100/ui/core.mjs', files['plainhand/web/ui/core.mjs']),
      entry('chrome-extension://abcdefghijklmnopabcdefghijklmnop/content/fill.js', files['extension/content/fill.js']),
    ], root);
    assert.match(mixed, /SF:plainhand\/web\/ui\/core\.mjs\nDA:1,1\n/);
    assert.match(mixed, /SF:extension\/content\/fill\.js\n/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('LCOV from Node lanes and browser pages merges per line against the runtime inventory', () => {
  const root = path.resolve('/repo');
  const node = ['SF:lib/a.mjs', 'DA:1,1', 'DA:2,0', 'DA:3,0', 'end_of_record', 'SF:tests/test-x.mjs', 'DA:1,1', 'end_of_record',
    `SF:${path.join(root, 'plainhand/web/ui/core.mjs')}`, 'DA:1,0', 'DA:2,0', 'end_of_record', 'SF:/elsewhere/x.mjs', 'DA:1,1', 'end_of_record'].join('\n');
  const browser = ['SF:plainhand/web/ui/core.mjs', 'DA:1,4', 'DA:2,0', 'LF:2', 'LH:1', 'end_of_record', 'SF:lib/a.mjs', 'DA:2,2', 'end_of_record'].join('\n');
  assert.deepEqual([...parseLcov(node, root).keys()], ['lib/a.mjs', 'tests/test-x.mjs', 'plainhand/web/ui/core.mjs']);
  const merged = mergeLcov([node, browser], root);
  assert.deepEqual([...merged.get('lib/a.mjs')], [[1, 1], [2, 2], [3, 0]]);
  assert.deepEqual([...merged.get('plainhand/web/ui/core.mjs')], [[1, 4], [2, 0]]);
  const runtime = ['lib/a.mjs', 'plainhand/web/ui/core.mjs', 'providers/p.mjs', 'tests/test-x.mjs', 'plainhand/test-fixtures.mjs', 'extension/vendor/v.js', 'plainhand-server.mjs'];
  const summary = summarizeCoverage(merged, runtime);
  assert.equal(summary.filesTotal, 4); // tests, fixtures and vendored files are not runtime
  assert.equal(summary.filesMeasured, 2);
  assert.equal(summary.linesFound, 5);
  assert.equal(summary.linesHit, 3);
  assert.equal(summary.linePct, 60);
  assert.deepEqual(summary.untouchedFiles, ['plainhand-server.mjs', 'providers/p.mjs']);
  assert.deepEqual(summary.lowCoverageFiles.map(row => [row.file, row.linePct]), [['plainhand/web/ui/core.mjs', 50], ['lib/a.mjs', 66.67]]);
  assert.deepEqual(Object.keys(summary.areas), ['plainhand/web', 'lib', 'providers', 'root']);
  assert.equal(summary.ignoredSources, 1);
  assert.equal(coverageArea('plainhand/web/app.mjs'), 'plainhand/web');
  assert.equal(coverageArea('plainhand/store.mjs'), 'plainhand');
  assert.equal(coverageArea('dashboard/node/x.mjs'), 'dashboard/node');
  assert.equal(coverageArea('desktop/src/main.cjs'), 'desktop');
  assert.equal(isRuntimeSource('desktop/build/out.js'), false);
  assert.equal(isRuntimeSource('benchmarks/benchmark-suite.mjs'), false);
  assert.equal(isRuntimeSource('scripts/cloud/trace-build.mjs'), true);
});

test('Go coverprofile parses per package; a block seen twice counts once and is covered if any run hit it', () => {
  const profile = [
    'mode: set',
    'example.com/dash/main.go:10.2,12.3 2 0',
    'example.com/dash/internal/data/load.go:5.1,7.2 3 1',
    'example.com/dash/internal/data/load.go:9.1,9.20 1 0',
    'example.com/dash/internal/data/load.go:5.1,7.2 3 0',
    'example.com/dash/internal/data/load.go:9.1,9.20 1 1',
    'not a block line',
  ].join('\n');
  const go = parseGoCoverProfile(profile);
  assert.equal(go.statements, 6);
  assert.equal(go.covered, 4);
  assert.equal(go.pct, 66.67);
  assert.deepEqual(go.packages, {
    'example.com/dash': { statements: 2, covered: 0, pct: 0 },
    'example.com/dash/internal/data': { statements: 4, covered: 4, pct: 100 },
  });
  assert.deepEqual(parseGoCoverProfile('mode: set\n'), { statements: 0, covered: 0, pct: 0, packages: {} });
});

test('--min-line-coverage must be a non-empty finite percentage in (0, 100]', () => {
  assert.equal(parseMinLineCoverage(undefined), null);
  assert.equal(parseMinLineCoverage('80'), 80);
  assert.equal(parseMinLineCoverage(' 99.5 '), 99.5);
  assert.equal(parseMinLineCoverage('100'), 100);
  for (const bad of ['', '   ', 'abc', 'NaN', '0', '-1', '100.01', '1e3', 'Infinity']) {
    assert.throws(() => parseMinLineCoverage(bad), /greater than 0 and at most 100/, `accepted ${JSON.stringify(bad)}`);
  }
});

test('coverage gates use the exact line ratio and require Go and browser measurements', () => {
  const js = { filesMeasured: 1, linesFound: 20001, linesHit: 20000, linePct: 100 };
  // 20000/20001 rounds to 100.00 but is below 100.
  assert.match(coverageProblems({ js, minLineCoverage: 100 }).join(' '), /below --min-line-coverage 100%/);
  assert.deepEqual(coverageProblems({ js, minLineCoverage: 99.99 }), []);
  assert.deepEqual(coverageProblems({ js: { ...js, linesHit: 20001 }, minLineCoverage: 100 }), []);
  assert.match(coverageProblems({ js: { filesMeasured: 0, linesFound: 0, linesHit: 0 } }).join(' '), /No runtime source/);
  // Go ran: go.cover must exist and measure statements.
  assert.match(coverageProblems({ js, expectGo: true }).join(' '), /go\.cover is missing/);
  assert.match(coverageProblems({ js, expectGo: true, go: { statements: 0, covered: 0, pct: 0 } }).join(' '), /measured no statements/);
  assert.deepEqual(coverageProblems({ js, expectGo: true, go: { statements: 10, covered: 5, pct: 50 } }), []);
  // A browser lane: Chromium must have measured lines.
  assert.match(coverageProblems({ js, expectBrowser: true, browser: { linesFound: 0 } }).join(' '), /measured no browser source lines/);
  assert.match(coverageProblems({ js, expectBrowser: true }).join(' '), /measured no browser source lines/);
  assert.deepEqual(coverageProblems({ js, expectBrowser: true, browser: { linesFound: 12 } }), []);
});

test('benchmark-suite --list includes desktop runtime dependency audits in desktop and all lanes', async () => {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const list = async lane => {
    const { stdout } = await promisify(execFile)(process.execPath, ['benchmarks/benchmark-suite.mjs', '--list', '--lane', lane], { env, timeout: 30_000 });
    return JSON.parse(stdout);
  };
  const desktop = await list('desktop');
  assert.ok(desktop.jobs.some(job => job.id === 'dependencies-desktop' && job.lane === 'desktop'));
  assert.ok(desktop.jobs.some(job => job.id === 'dependencies-desktop-runtime' && job.lane === 'desktop'));
  const all = await list('all');
  assert.ok(all.jobs.some(job => job.id === 'dependencies' && job.lane === 'all'));
  assert.ok(all.jobs.some(job => job.id === 'dependencies-desktop' && job.lane === 'desktop'));
  assert.ok(all.jobs.some(job => job.id === 'dependencies-desktop-runtime' && job.lane === 'desktop'));
});

test('Playwright JSON stays readable when configuration prints a Git warning', async t => {
  const dir = await mkdtemp(path.resolve('tests', 'report-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'playwright.config.mjs'), "console.log('GitCommitInfo: timeout'); export default { captureGitInfo: { commit: false, diff: false } };");
  await writeFile(path.join(dir, 'tiny.spec.mjs'), "import { test } from '@playwright/test'; test('tiny', () => {});");
  const report = playwrightReportEnv(dir, 'cloud-onboarding');
  const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(import.meta.resolve('@playwright/test/cli')), 'test', '--reporter=json', '--output', path.join(dir, 'results')], {
    cwd: dir, env: { ...process.env, ...report }, timeout: 30000,
  });
  assert.match(stdout, /GitCommitInfo: timeout/);
  assert.equal(JSON.parse(await readFile(report.PLAYWRIGHT_JSON_OUTPUT_FILE, 'utf8')).stats.expected, 1);
});
