#!/usr/bin/env node
// The Plainhand QA scorecard: runs the selected layers and writes one report.
//
//   node qa/run-qa.mjs                         Layers 1, 3, 4, deterministic (npm run qa:all)
//   node qa/run-qa.mjs --layers 1,4            any subset
//   node qa/run-qa.mjs --live [--provider claude|codex]
//                                              Layers 1–4: live read-only canaries and real AI personas
//   node qa/run-qa.mjs --vision                adds the LLM visual review to Layer 4
//                                              (rejected when --layers leaves out Layer 4)
//   options: --strict (Layer 2 strict), --personas 1,2,3, --timeout <s>, --out <dir>
//
// Writes output/qa-report.{md,json}. Exit code 1 when any layer has a P0 or P1 finding.
import path from 'node:path';
import { parseArgs, layerMarkdown, writeJsonAndMarkdown, printSummary, countSeverities, isMain, OUTPUT, enforceMinChecks, LAYER_MIN_CHECKS } from './lib/common.mjs';

const LAYERS = {
  1: () => import('./layer1-corpus.mjs'),
  2: () => import('./layer2-live-canaries.mjs'),
  3: () => import('./layer3-e2e-personas.mjs'),
  4: () => import('./layer4-ux-critic.mjs'),
};

// "--layers 1,4" → [1, 4]. Any token that is not a known layer is an error, never a silent
// filter: "--layers 99" must not run nothing and then report PASS.
export function parseLayers(value, { live = false } = {}) {
  const raw = value === undefined || value === null ? (live ? '1,2,3,4' : '1,3,4') : value;
  if (raw === true || !String(raw).trim()) throw new Error(`--layers needs a comma-separated list of layers (${Object.keys(LAYERS).join(', ')}).`);
  const tokens = String(raw).split(',').map(token => token.trim());
  const bad = tokens.filter(token => !/^\d+$/.test(token) || !LAYERS[Number(token)]);
  if (bad.length) throw new Error(`Unknown layer${bad.length > 1 ? 's' : ''} ${bad.map(t => JSON.stringify(t)).join(', ')} in --layers. Choose from ${Object.keys(LAYERS).join(', ')}.`);
  return [...new Set(tokens.map(Number))];
}

// --vision (or --vision-cmd) is a Layer 4 option. Asked for without Layer 4, the visual review
// would never run, yet the report would say "vision: true" and the gate could pass: reject it.
export function wantsVision(args = {}) {
  return Boolean(args.vision || args['vision-cmd']);
}
export function validateRunArgs(args = {}) {
  const layers = parseLayers(args.layers, { live: Boolean(args.live) });
  if (wantsVision(args) && !layers.includes(4)) {
    throw new Error(`--vision${args['vision-cmd'] && !args.vision ? '-cmd' : ''} reviews Layer 4 screenshots, but --layers ${layers.join(',')} does not run Layer 4. Add 4 to --layers or drop --vision.`);
  }
  return layers;
}

// The check floor for one executed layer: Layer 3 scales with the personas it ran.
export function layerMinChecks(n, { personas = '1,2,3' } = {}) {
  const base = LAYER_MIN_CHECKS[n] ?? 1;
  if (n !== 3) return base;
  const count = String(personas).split(',').map(token => token.trim()).filter(Boolean).length || 1;
  return base * count;
}

export function scorecard(results, { options = {} } = {}) {
  // Every executed layer must have run checks: a 0-check layer never counts as a pass,
  // even when it filed no findings.
  results = results.map(r => enforceMinChecks(r, r.minChecks ?? 1));
  const findings = results.flatMap(r => r.findings);
  const counts = countSeverities(findings);
  const passed = counts.P0 === 0 && counts.P1 === 0;
  const json = { generatedAt: new Date().toISOString(), options, passed, counts, layers: results.map(({ findings: f, checks, ...rest }) => ({ ...rest, checks: checks.length, failed: checks.filter(c => !c.ok).length })), findings };
  const lines = [
    '# Plainhand QA scorecard', '',
    `**Gate: ${passed ? 'PASS' : 'FAIL'}** · P0 ${counts.P0} · P1 ${counts.P1} · P2 ${counts.P2} · ${new Date().toISOString()}`, '',
    'P0 and P1 fail the gate; P2 is reported for follow-up.', '',
    '| Layer | Result | Checks | Failed | P0 | P1 | P2 | Time |', '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...results.map(r => `| ${r.layer}. ${r.name} (${r.mode}) | ${r.passed ? 'PASS' : 'FAIL'} | ${r.checks.length} | ${r.checks.filter(c => !c.ok).length} | ${r.counts.P0} | ${r.counts.P1} | ${r.counts.P2} | ${(r.durationMs / 1000).toFixed(0)}s |`),
    '', ...results.map(layerMarkdown),
  ];
  return { json, markdown: lines.join('\n') };
}

export async function runQa(args = {}) {
  const live = Boolean(args.live);
  const layers = validateRunArgs(args);
  const vision = wantsVision(args);
  const out = args.out ? path.resolve(args.out) : OUTPUT;
  const results = [];
  for (const n of layers) {
    const started = Date.now();
    console.log(`\n▶ Layer ${n}…`);
    const mod = await LAYERS[n]();
    const options = n === 2 ? { strict: Boolean(args.strict) }
      : n === 3 ? { mode: live ? 'live' : 'deterministic', provider: args.provider || 'claude', personas: args.personas || '1,2,3', timeout: args.timeout, out }
      : n === 4 ? { vision, 'vision-cmd': args['vision-cmd'], out }
      : { out };
    let result;
    try { result = await mod.run(options); } catch (error) {
      result = { layer: n, name: `Layer ${n}`, mode: 'crashed', passed: false, durationMs: Date.now() - started, counts: { P0: 1, P1: 0, P2: 0 }, checks: [{ id: 'run', ok: false, detail: error.message }], findings: [{ id: `${n}.crash`, layer: n, severity: 'P0', title: `Layer ${n} crashed`, detail: String(error.stack || error).slice(0, 1200) }] };
    }
    result = enforceMinChecks(result, layerMinChecks(n, { personas: args.personas || '1,2,3' }));
    if (n === 2) { const { canaryMarkdown } = await import('./layer2-live-canaries.mjs'); await writeJsonAndMarkdown(path.join(out, 'qa-layer2-canaries'), result, canaryMarkdown(result)); }
    printSummary(result);
    results.push(result);
  }
  const { json, markdown } = scorecard(results, { options: { layers, live, vision, provider: live ? args.provider || 'claude' : null } });
  await writeJsonAndMarkdown(path.join(out, 'qa-report'), json, markdown);
  console.log(`\nQA gate: ${json.passed ? 'PASS' : 'FAIL'} — P0 ${json.counts.P0} · P1 ${json.counts.P1} · P2 ${json.counts.P2}. Report: ${path.join(out, 'qa-report.md')}`);
  return json;
}

if (isMain(import.meta.url)) {
  const args = parseArgs();
  try { validateRunArgs(args); } catch (error) { console.error(`qa: ${error.message}`); process.exit(1); }
  const report = await runQa(args);
  process.exit(report.passed ? 0 : 1);
}
