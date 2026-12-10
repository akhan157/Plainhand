// Shared pieces of the Plainhand QA system (qa/): the finding model, the
// plain-English copy gate, argument parsing and report writers. Every layer
// returns the same shape so qa/run-qa.mjs can build one scorecard:
//
//   { layer, name, mode, passed, durationMs, checks: [{ id, ok, detail }], findings: [Finding] }
//   Finding = { id, layer, severity: 'P0'|'P1'|'P2', title, detail, evidence? }
//
// P0: data loss, a submission, a privacy leak, a crash a person cannot get past.
// P1: a broken flow, a wrong result, jargon or a stack trace a person sees.
// P2: polish. P0 and P1 fail the gate; P2 is reported only.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const OUTPUT = path.join(ROOT, 'output');
export const SEVERITIES = ['P0', 'P1', 'P2'];

// Words and shapes a non-technical person should never see in the app or in an error.
// Each entry: [id, regex, severity]. Checked against visible text only.
export const JARGON_PATTERNS = [
  ['stack-trace', /\bat [\w$.<>]+ \(?(?:file:\/\/|node:|\/)[^)\s]*:\d+:\d+\)?/, 'P1'],
  ['exit-code', /\bexit(?:ed)? (?:with )?code \d+/i, 'P1'],
  ['js-error-name', /\b(?:TypeError|ReferenceError|SyntaxError|RangeError):/, 'P1'],
  ['node-errno', /\b(?:ENOENT|EACCES|ECONNREFUSED|EADDRINUSE|EPIPE|ERR_[A-Z_]{4,})\b/, 'P1'],
  ['object-object', /\[object Object\]/, 'P1'],
  ['undefined-literal', /(?:^|[\s:>(])undefined(?:$|[\s.,<)])/, 'P1'],
  ['nan-literal', /(?:^|[\s:>(])NaN(?:$|[\s.,%<)])/, 'P1'],
  ['null-literal', /(?:^|[\s:])null(?:$|[\s.,<)])/, 'P2'],
  ['raw-json', /\{\s*"[\w-]+"\s*:\s*(?:"|\d|\{|\[|true|false|null)[^}]{0,200}\}/, 'P1'],
  ['loopback-url', /https?:\/\/(?:127\.0\.0\.1|localhost):\d+/, 'P2'],
];

// Jargon that is a P1 only in messages meant for a novice (errors, import results).
export const NOVICE_ERROR_JARGON = /\b(?:agent|CLI|terminal|stderr|stdout|Poppler|pdftotext|spawn|stack)\b/i;

export function scanJargon(text, { allow = [] } = {}) {
  const hits = [];
  for (const [id, pattern, severity] of JARGON_PATTERNS) {
    if (allow.includes(id)) continue;
    const match = pattern.exec(String(text || ''));
    if (match) hits.push({ id, severity, sample: snippet(text, match.index) });
  }
  return hits;
}

export const snippet = (text, index, width = 80) => String(text).slice(Math.max(0, index - width / 2), index + width / 2).replace(/\s+/g, ' ').trim();

// The fewest checks a layer must execute before its result can count as a pass. A layer
// that ran nothing (a skipped loop, an empty persona list, a crashed setup that returned
// early) has verified nothing, so a green result would be a lie. The floors sit well under
// what each layer runs today (Layer 1 ~216, Layer 3 ~39 per persona, Layer 4 ~54) and catch
// a layer that silently stopped running most of its checks.
export const DEFAULT_MIN_CHECKS = 1;
export const LAYER_MIN_CHECKS = { 1: 150, 2: 20, 3: 20, 4: 40 };
export const minChecksFinding = (layer, executed, minChecks) => ({
  id: `${layer}.min-checks`, layer, severity: 'P1',
  title: `Layer ${layer} ran ${executed} check${executed === 1 ? '' : 's'}, below its floor of ${minChecks}`,
  detail: `A layer that executes fewer than ${minChecks} checks has not verified enough to pass; something stopped it from running its checks.`,
});

// Fails a finished layer result that ran fewer checks than its floor. Idempotent: a result
// that already carries the floor finding is returned as it is.
export function enforceMinChecks(result, minChecks = DEFAULT_MIN_CHECKS) {
  const floor = Math.max(DEFAULT_MIN_CHECKS, Number(minChecks) || 0);
  const executed = Array.isArray(result?.checks) ? result.checks.length : 0;
  const findings = Array.isArray(result?.findings) ? result.findings : [];
  if (executed >= floor || findings.some(f => f.id === `${result?.layer}.min-checks`)) return result;
  const all = [...findings, minChecksFinding(result?.layer, executed, floor)];
  const counts = countSeverities(all);
  return { ...result, findings: all, counts, passed: false, minChecks: floor };
}

// A layer's working result. check() records a pass/fail; a failure also files a finding.
// result() fails the layer when fewer than `minChecks` checks ran (at least one, always).
export function createRecorder(layer, name, mode = 'deterministic', { minChecks = DEFAULT_MIN_CHECKS } = {}) {
  const started = Date.now();
  const checks = [];
  const findings = [];
  const finding = (severity, id, title, detail = '', evidence) => {
    findings.push({ id: `${layer}.${id}`, layer, severity, title, detail: String(detail || '').slice(0, 1200), ...(evidence ? { evidence } : {}) });
  };
  const check = (id, ok, detail = '', { severity = 'P1', title } = {}) => {
    checks.push({ id, ok: Boolean(ok), detail: String(detail || '').slice(0, 400) });
    if (!ok) finding(severity, id, title || id, detail);
    return Boolean(ok);
  };
  // Runs one named step; an exception becomes a failed check, never a crashed layer.
  const step = async (id, fn, { severity = 'P1', title } = {}) => {
    try { return await fn(); } catch (error) { check(id, false, `${error?.message || error}`.slice(0, 600), { severity, title: title || `${id} threw` }); return undefined; }
  };
  const result = (extra = {}) => {
    const counts = countSeverities(findings);
    return enforceMinChecks({ layer, name, mode, passed: counts.P0 === 0 && counts.P1 === 0, durationMs: Date.now() - started, counts, checks, findings: [...findings], ...extra }, minChecks);
  };
  return { check, finding, step, result, checks, findings };
}

export function countSeverities(findings) {
  const counts = { P0: 0, P1: 0, P2: 0 };
  for (const f of findings) counts[f.severity] = (counts[f.severity] || 0) + 1;
  return counts;
}

export function parseArgs(argv = process.argv.slice(2)) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) { args._.push(token); continue; }
    const [key, inline] = token.slice(2).split('=');
    if (inline !== undefined) args[key] = inline;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) args[key] = argv[++i];
    else args[key] = true;
  }
  return args;
}

export function layerMarkdown(result) {
  const lines = [`## Layer ${result.layer}: ${result.name} — ${result.passed ? 'PASS' : 'FAIL'}`, ''];
  lines.push(`Mode: ${result.mode} · ${result.checks.length} checks · ${result.checks.filter(c => !c.ok).length} failed · P0 ${result.counts.P0} · P1 ${result.counts.P1} · P2 ${result.counts.P2} · ${(result.durationMs / 1000).toFixed(1)}s`, '');
  if (result.notes?.length) { for (const note of result.notes) lines.push(`> ${note}`); lines.push(''); }
  if (result.findings.length) {
    lines.push('| Severity | Finding | Detail |', '| --- | --- | --- |');
    for (const f of [...result.findings].sort((a, b) => a.severity.localeCompare(b.severity))) lines.push(`| ${f.severity} | ${md(f.title)} (\`${f.id}\`) | ${md(f.detail).slice(0, 300)} |`);
    lines.push('');
  }
  return lines.join('\n');
}

const md = value => String(value ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n+/g, ' ');

export async function writeJsonAndMarkdown(base, json, markdown) {
  await mkdir(path.dirname(base), { recursive: true });
  await writeFile(base + '.json', JSON.stringify(json, null, 2));
  await writeFile(base + '.md', markdown.endsWith('\n') ? markdown : markdown + '\n');
}

// Standalone entry: print a summary, write output/qa-layerN.{json,md}, set the exit code.
export async function finishStandalone(result, { out = OUTPUT } = {}) {
  await writeJsonAndMarkdown(path.join(out, `qa-layer${result.layer}`), result, `# Plainhand QA — Layer ${result.layer}\n\n${layerMarkdown(result)}`);
  printSummary(result);
  if (!result.passed) process.exitCode = 1;
}

export function printSummary(result) {
  const failed = result.checks.filter(c => !c.ok);
  console.log(`Layer ${result.layer} (${result.name}): ${result.passed ? 'PASS' : 'FAIL'} — ${result.checks.length} checks, ${failed.length} failed, P0 ${result.counts.P0} / P1 ${result.counts.P1} / P2 ${result.counts.P2} (${(result.durationMs / 1000).toFixed(1)}s)`);
  for (const f of result.findings) console.log(`  ${f.severity} ${f.id}: ${f.title}${f.detail ? ' — ' + f.detail.slice(0, 220) : ''}`);
}

export const isMain = url => process.argv[1] && url === new URL(`file://${path.resolve(process.argv[1])}`).href;
