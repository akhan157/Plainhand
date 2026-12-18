// Pure helpers for benchmarks/benchmark-suite.mjs, kept apart so they can be unit
// tested without starting any lane (tests/test-benchmark-suite.mjs).
import { existsSync } from 'node:fs';
import path from 'node:path';

// Playwright can print GitCommitInfo warnings to stdout before the JSON.
export function playwrightReportEnv(evidence, id) {
  return { PLAYWRIGHT_JSON_OUTPUT_FILE: path.join(evidence, id + '.json') };
}

// Reads Node's TAP reporter output. Only the final summary block counts toward
// `counts`; nested files print their own subtotals first.
//
// `skips` lists every test and every suite that did not run. Node reports a skipped
// `describe` as one `# SKIP` line whose YAML block says `type: 'suite'`; its children
// are neither listed nor included in `# tests`/`# skipped`. Those rows are marked
// `suite: true` and kept out of the count check, so a skipped suite is reported
// without causing a false count mismatch.
export function parseTap(stdout) {
  const counts = {};
  for (const [, key, value] of stdout.matchAll(/^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/gm)) counts[key] = Number(value);
  const lines = stdout.split(/\r?\n/);
  const skips = [];
  for (let i = 0; i < lines.length; i++) {
    const match = /^(\s*)(?:not )?ok \d+ - (.*?) # (SKIP|TODO)\b *(.*)$/.exec(lines[i]);
    if (!match) continue;
    const [, indent, test, kind, reason] = match;
    // The diagnostic block follows at indent + 2, between `---` and `...`.
    let type = null;
    if (lines[i + 1]?.trim() === '---') {
      for (let j = i + 2; j < lines.length && lines[j].trim() !== '...'; j++) {
        const field = /^\s*type: '?(\w+)'?\s*$/.exec(lines[j]);
        if (field && lines[j].startsWith(indent + '  ')) { type = field[1]; break; }
      }
    }
    skips.push({ test, kind: kind.toLowerCase(), reason: reason || '(no reason given)', ...(type === 'suite' ? { suite: true } : {}) });
  }
  return { counts, skips };
}

// Skipped and TODO tests (not suites) must match the summary counts exactly.
export function skipCountMatches(counts, skips) {
  return (counts.skipped || 0) + (counts.todo || 0) === skips.filter(skip => !skip.suite).length;
}

export function skipProblem(counts, skips, requireComplete) {
  if (!skipCountMatches(counts, skips)) return 'Skip and TODO counts do not match the listed skipped tests.';
  if (requireComplete && skips.length) return `${skips.length} skipped or TODO entries in a required suite.`;
  return null;
}

const CMD_SAFE = /^[\w@./:=+,-]+$/;

// How to start npm without a shell string. On Windows, `npm` is a .cmd shim that
// spawn can't start without cmd.exe, so run npm-cli.js with this Node instead. Only
// when no npm-cli.js exists on disk does it fall back to cmd.exe, and then only for
// arguments made entirely of characters cmd.exe gives no special meaning.
export function npmCommand(args, {
  platform = process.platform, env = process.env, execPath = process.execPath, exists = existsSync,
} = {}) {
  if (platform !== 'win32') return { command: 'npm', args: [...args] };
  const candidates = [];
  if (env.npm_execpath && /\.(c|m)?js$/i.test(env.npm_execpath)) candidates.push(env.npm_execpath);
  candidates.push(path.win32.join(path.win32.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  const cli = candidates.find(file => exists(file));
  if (cli) return { command: execPath, args: [cli, ...args] };
  const unsafe = args.filter(arg => !CMD_SAFE.test(arg));
  if (unsafe.length) throw new Error(`npm-cli.js was not found and these npm arguments are unsafe for cmd.exe: ${unsafe.join(' ')}`);
  return { command: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', ['npm', ...args].join(' ')] };
}

// ── Coverage ─────────────────────────────────────────────────────────────────

// Runtime JS that coverage is measured against. Tests, benchmarks, build output,
// fixtures and vendored or installed code never count.
const NOT_RUNTIME = /^(tests|benchmarks|desktop\/tests|desktop\/build|output|tmp)\/|^plainhand\/test-[^/]*$|(^|\/)(vendor|node_modules)\//;
export const isRuntimeSource = file => /\.(m|c)?js$/.test(file) && !NOT_RUNTIME.test(file);

// Areas reported in coverage-summary.json, most specific first.
export const COVERAGE_AREAS = [
  'plainhand/web', 'plainhand', 'lib', 'providers', 'portal-adapters', 'adapters', 'api', 'bin',
  'dashboard/node', 'dashboard-web', 'desktop', 'extension', 'demo', 'scaffolder', 'scripts',
];
export function coverageArea(file) {
  return COVERAGE_AREAS.find(area => file.startsWith(area + '/')) || 'root';
}

const toPosix = file => file.split('\\').join('/');

// Reads LCOV line records into Map<repo-relative file, Map<line, count>>. SF paths may
// be absolute or relative to `root`; files outside the repository are dropped.
export function parseLcov(text, root) {
  const files = new Map();
  let lines = null;
  for (const raw of text.split(/\r?\n/)) {
    if (raw.startsWith('SF:')) {
      const source = raw.slice(3).trim();
      const relative = toPosix(path.isAbsolute(source) ? path.relative(root, source) : path.normalize(source));
      lines = relative.startsWith('../') || path.isAbsolute(relative) ? null : (files.get(relative) || new Map());
      if (lines) files.set(relative, lines);
    } else if (lines && raw.startsWith('DA:')) {
      const [line, count] = raw.slice(3).split(',');
      const n = Number(line), hits = Number(count);
      if (Number.isInteger(n) && Number.isFinite(hits)) lines.set(n, (lines.get(n) || 0) + hits);
    } else if (raw === 'end_of_record') lines = null;
  }
  return files;
}

// Sums line counts across LCOV documents (Node lanes and browser pages).
export function mergeLcov(documents, root) {
  const merged = new Map();
  for (const text of documents) {
    for (const [file, lines] of parseLcov(text, root)) {
      const target = merged.get(file) || new Map();
      for (const [line, count] of lines) target.set(line, (target.get(line) || 0) + count);
      merged.set(file, target);
    }
  }
  return merged;
}

const pct = (hit, found) => found ? Math.round((hit / found) * 10000) / 100 : 0;

// Line totals for every runtime file, by area. A runtime file no LCOV measured is
// listed as untouched; one measured below `threshold` percent is low coverage.
export function summarizeCoverage(merged, runtimeFiles, { threshold = 80 } = {}) {
  const runtime = [...new Set(runtimeFiles.map(toPosix))].filter(isRuntimeSource).sort();
  const totals = { filesTotal: 0, filesMeasured: 0, linesFound: 0, linesHit: 0 };
  const areas = {};
  const perFile = [];
  for (const file of runtime) {
    const lines = merged.get(file);
    const found = lines?.size || 0;
    const hit = lines ? [...lines.values()].filter(count => count > 0).length : 0;
    const area = areas[coverageArea(file)] ||= { filesTotal: 0, filesMeasured: 0, linesFound: 0, linesHit: 0 };
    for (const bucket of [totals, area]) {
      bucket.filesTotal++;
      if (found) bucket.filesMeasured++;
      bucket.linesFound += found;
      bucket.linesHit += hit;
    }
    perFile.push({ file, linesFound: found, linesHit: hit, linePct: pct(hit, found) });
  }
  for (const bucket of [totals, ...Object.values(areas)]) bucket.linePct = pct(bucket.linesHit, bucket.linesFound);
  const ordered = Object.fromEntries([...COVERAGE_AREAS, 'root'].filter(area => areas[area]).map(area => [area, areas[area]]));
  return {
    ...totals,
    areas: ordered,
    untouchedFiles: perFile.filter(row => !row.linesHit).map(row => row.file),
    lowCoverageFiles: perFile.filter(row => row.linesHit && row.linePct < threshold)
      .sort((a, b) => a.linePct - b.linePct || a.file.localeCompare(b.file)),
    lowCoverageThreshold: threshold,
    // Measured files that are not runtime sources (tests that imported each other) are ignored.
    ignoredSources: [...merged.keys()].filter(file => !runtime.includes(file)).length,
  };
}

// Go `-coverprofile` text → statement coverage per package and in total. A block that
// appears more than once (several test binaries) counts once, covered if any run hit it.
export function parseGoCoverProfile(text) {
  const blocks = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^(.+):(\d+\.\d+,\d+\.\d+) (\d+) (\d+)$/.exec(line.trim());
    if (!match) continue;
    const [, file, span, statements, count] = match;
    const key = file + ':' + span;
    const previous = blocks.get(key);
    blocks.set(key, { file, statements: Number(statements), covered: (previous?.covered || false) || Number(count) > 0 });
  }
  const packages = {};
  const total = { statements: 0, covered: 0 };
  for (const { file, statements, covered } of blocks.values()) {
    const name = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.';
    const bucket = packages[name] ||= { statements: 0, covered: 0 };
    for (const target of [bucket, total]) {
      target.statements += statements;
      if (covered) target.covered += statements;
    }
  }
  for (const bucket of [total, ...Object.values(packages)]) bucket.pct = pct(bucket.covered, bucket.statements);
  return { ...total, packages: Object.fromEntries(Object.entries(packages).sort(([a], [b]) => a.localeCompare(b))) };
}

// --min-line-coverage: a non-empty finite percentage in (0, 100], or null when the
// option was not given. "", "abc", NaN, 0, negatives and anything above 100 throw.
export function parseMinLineCoverage(raw) {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  const value = text === '' ? NaN : Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > 100) {
    throw new Error(`--min-line-coverage takes a percentage greater than 0 and at most 100 (got ${JSON.stringify(String(raw))}).`);
  }
  return value;
}

// Problems with a merged coverage summary. The minimum is compared with the exact
// ratio, never the rounded linePct, so 20000/20001 lines (99.995%, shown as 100)
// does not pass --min-line-coverage 100. When Go coverage ran it must have measured
// statements, and when the lane ran browser tests Chromium must have measured lines.
export function coverageProblems({ js, go = null, browser = null, minLineCoverage = null, expectGo = false, expectBrowser = false }) {
  const problems = [];
  if (!js?.filesMeasured) problems.push('No runtime source was measured.');
  if (minLineCoverage !== null) {
    const exact = js?.linesFound > 0 ? (js.linesHit / js.linesFound) * 100 : 0;
    if (!(exact >= minLineCoverage)) {
      problems.push(`Line coverage ${exact}% (${js?.linesHit ?? 0}/${js?.linesFound ?? 0} lines) is below --min-line-coverage ${minLineCoverage}%.`);
    }
  }
  if (expectGo) {
    if (!go) problems.push('Go coverage was requested but go.cover is missing.');
    else if (!(go.statements > 0)) problems.push('Go coverage measured no statements.');
  }
  if (expectBrowser && !(browser?.linesFound > 0)) {
    problems.push('Chromium coverage measured no browser source lines; check PLAINHAND_BROWSER_COVERAGE hooks in the browser tests.');
  }
  return problems;
}
