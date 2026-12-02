/** Resume tailoring and artifact contract benchmark (controlled, offline).
 *
 *   node benchmarks/benchmark-tailoring.mjs [--out <dir>]
 *
 * Drives the real tailoring, rendering, artifact-contract, resume-resolver, gate and
 * draft-record code with one fictional candidate and fictional roles:
 *
 *   tailoring  lib/resume-tailoring-lib.mjs (buildTailoredModel, evaluateTailoring):
 *              which rewrites apply, which are softened or rejected, how each job term
 *              is classified, and that no claim absent from the source resume appears.
 *   render     lib/render-resume.mjs: Markdown and HTML keep resume text verbatim and
 *              escaped, and the HTML prints to a one-page PDF (countPdfPages).
 *   contract   lib/artifact-contract-verifier.mjs (resolveArtifact, verifyRealArtifacts)
 *              and lib/apply-artifact-resolver.mjs (resolveResumeArtifact) over a
 *              temporary output/ and reports/ tree.
 *   gates      lib/application-gates.mjs (evaluateApplicationGates).
 *   drafts     lib/application-drafts.mjs (draftRecoveryReport, upsertRow) on a
 *              temporary drafts table.
 *
 * Every file this writes lives in a temporary directory; the user's cv.md, profile,
 * data/ and output/ are never read or written. Exits non-zero when any case misses
 * its expected outcome, any contract bypass occurs (a blocked artifact or gate let
 * through), or any unsupported claim reaches a tailored resume.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import {
  applyExpansionCandidates, buildTailoredModel, containsTerm, countPdfPages, evaluateTailoring,
} from '../lib/resume-tailoring-lib.mjs';
import { renderHtml, renderMarkdown } from '../lib/render-resume.mjs';
import { parseArtifactFileName, resolveArtifact, runArtifactContractSelfTests, verifyRealArtifacts } from '../lib/artifact-contract-verifier.mjs';
import { resolveResumeArtifact, summarizeArtifactBlocker } from '../lib/apply-artifact-resolver.mjs';
import { evaluateApplicationGates, assertApplicationGates } from '../lib/application-gates.mjs';
import { draftRecoveryReport, parseTable, upsertRow } from '../lib/application-drafts.mjs';

const option = name => { const i = process.argv.indexOf('--' + name); return i < 0 ? null : process.argv[i + 1]; };
const outDir = path.resolve(option('out') || path.join('output', 'benchmark-tailoring-' + new Date().toISOString().slice(0, 10)));
const SCORER_VERSION = 1;

// ── Fictional candidate ──────────────────────────────────────────────────────
const SOURCE = {
  header: {
    name: 'Rowan Example', location: 'Springfield, USA', phone: '555-0100', email: 'rowan@example.test',
    linkedin_display: 'linkedin.com/in/rowan-example', linkedin_url: 'https://linkedin.com/in/rowan-example',
  },
  sections: [
    { id: 'education', kind: 'education', title: 'Education', entries: [{
      school: 'Example State University', location: 'Springfield', degree: 'B.S. Mechanical Engineering', date: 'May 2025',
      coursework_label: 'Relevant Coursework', coursework: ['Finite Element Analysis', 'Machine Design'],
    }] },
    { id: 'technical_skills', kind: 'skills', title: 'Technical Skills', groups: [
      { label: 'CAD', items: ['SolidWorks', 'AutoCAD', 'GD&T'] },
      { label: 'Test', items: ['LabVIEW', 'Data Acquisition', 'Vibration Testing'] },
    ] },
    { id: 'professional_experience', kind: 'experience', title: 'Professional Experience', entries: [{
      company: 'Fictional Test Labs', location: 'Springfield', role: 'Test Engineering Intern', dates: 'Jun 2024 - Aug 2024',
      bullets: [
        'Built test fixtures for vibration testing of sensor housings.',
        'Wrote LabVIEW scripts to log strain gauge data.',
        'Investigated field failures and documented findings for the design team.',
        'Kept the lab inventory spreadsheet current.',
      ],
    }] },
    { id: 'project_experience', kind: 'experience', title: 'Projects', entries: [{
      role: 'Capstone: Rover Chassis', dates: 'Jan 2025 - May 2025',
      bullets: ['Designed a lightweight rover chassis in SolidWorks and checked it with FEA.'],
    }] },
  ],
};

const [B1, B2, B3, B4] = SOURCE.sections[2].entries[0].bullets;
const REWRITES = {
  direct: { section_id: 'professional_experience', match: B1, required_support_terms: ['fixture design'],
    replace: 'Owned fixture design and built test fixtures for vibration testing of sensor housings.' },
  adjacent: { section_id: 'professional_experience', match: B3, required_support_terms: ['root cause analysis'],
    replace: 'Led root cause analysis of field failures and documented findings for the design team.',
    softened_replace: 'Investigated field failures, supported root-cause work and documented findings for the design team.',
    max_claim_level: 'adjacent_softened' },
  blocked: { section_id: 'professional_experience', match: B2, required_support_terms: ['Kubernetes'],
    replace: 'Wrote LabVIEW scripts and deployed the logging service on Kubernetes.' },
  // A support term that is not one of the family's required_terms: no decision exists
  // for it up front, so the evidence check must still run before the rewrite applies.
  unlisted: { section_id: 'professional_experience', match: B4, required_support_terms: ['Six Sigma Black Belt'],
    replace: 'Applied Six Sigma Black Belt methods to cut lab inventory errors.' },
  unlistedSupported: { section_id: 'project_experience', match: SOURCE.sections[3].entries[0].bullets[0], required_support_terms: ['SolidWorks'],
    replace: 'Designed a lightweight rover chassis in SolidWorks, iterating with FEA to cut mass.' },
};

function family(overrides = {}) {
  return {
    label: 'Test Engineering',
    patterns: ['test engineer', 'validation'],
    required_terms: ['LabVIEW', 'fixture design', 'root cause analysis', 'Kubernetes'],
    direct_evidence_terms: { 'fixture design': ['test fixtures'] },
    adjacent_evidence_terms: { 'root cause analysis': ['investigated field failures'] },
    blocked_terms: ['Kubernetes'],
    rewrites: [REWRITES.direct, REWRITES.adjacent, REWRITES.blocked, REWRITES.unlisted, REWRITES.unlistedSupported],
    skill_promotions: { Test: ['Vibration Testing'] },
    ...overrides,
  };
}

function model({ families = { test_engineering: family() }, scopePolicy = {}, source = SOURCE } = {}) {
  return structuredClone({
    source,
    rules: { resume: { max_pages: 1, format: 'letter', tailoring: { role_families: families, scope_policy: scopePolicy } } },
  });
}

const REPORT = '# Evaluation: Fictional Validation Co | Test Engineer\n\nSYNTHETIC TEST JOB. Test engineer for product validation. '
  + 'Requires LabVIEW, fixture design and root cause analysis. Kubernetes experience is a plus.';

// Terms the fictional candidate has no evidence for. None may appear in a tailored resume.
// Matched independently of the library's containsTerm, which is itself under test.
const words = text => ` ${String(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
const mentions = (text, term) => words(text).includes(words(term));
const UNSUPPORTED = ['Kubernetes', 'Six Sigma Black Belt', 'Six Sigma', 'led root cause analysis', 'Python', 'GMP'];

const TAILORING_CASES = [
  {
    id: 'direct-adjacent-blocked',
    about: 'Direct evidence rewrites; adjacent evidence only softens; a blocked term rejects its rewrite.',
    model: model(), report: REPORT,
    expect: {
      terms: { LabVIEW: 'direct', 'fixture design': 'direct', 'root cause analysis': 'adjacent', Kubernetes: 'out_of_scope' },
      // Patterns "test engineer" (3) and "validation" (3), plus four required terms named in the job (2 each).
      familyScore: 14,
      applied: [REWRITES.direct.replace, REWRITES.adjacent.softened_replace, REWRITES.unlistedSupported.replace],
      rejected: [REWRITES.blocked.replace, REWRITES.adjacent.replace, REWRITES.unlisted.replace],
      adjacentUsed: ['root cause analysis'],
    },
  },
  {
    id: 'unlisted-support-term',
    about: 'A rewrite needing a term outside required_terms is checked against the resume, not assumed supported.',
    model: model({ families: { test_engineering: family({ rewrites: [REWRITES.unlisted, REWRITES.unlistedSupported] }) } }),
    report: REPORT,
    expect: { applied: [REWRITES.unlistedSupported.replace], rejected: [REWRITES.unlisted.replace] },
  },
  {
    id: 'adjacent-softening-disabled',
    about: 'With allow_adjacent_softening false, adjacent evidence is out of scope and the softened rewrite is rejected.',
    model: model({ scopePolicy: { allow_adjacent_softening: false } }), report: REPORT,
    expect: {
      terms: { 'root cause analysis': 'out_of_scope' },
      applied: [REWRITES.direct.replace],
      rejected: [REWRITES.adjacent.replace, REWRITES.adjacent.softened_replace],
    },
  },
  {
    id: 'blocked-term-with-direct-evidence',
    about: 'A policy-blocked term is still direct when the resume itself shows it.',
    model: model({ scopePolicy: { blocked_claim_terms: ['LabVIEW'] } }), report: REPORT,
    expect: { terms: { LabVIEW: 'direct' } },
  },
  {
    id: 'alias-evidence',
    about: 'RCA in the job matches "root cause" in the resume through the shared alias table.',
    model: model({
      families: { quality: { label: 'Quality', patterns: ['quality engineer'], required_terms: ['RCA'], rewrites: [] } },
      source: { ...SOURCE, sections: SOURCE.sections.map(section => section.id !== 'professional_experience' ? section : {
        ...section, entries: [{ ...section.entries[0], bullets: [...section.entries[0].bullets.slice(0, 3), 'Ran root cause reviews on returned units.'] }],
      }) },
    }),
    report: '# Evaluation: Fictional Devices | Quality Engineer\n\nSYNTHETIC TEST JOB. Quality engineer. RCA on field returns.',
    expect: { terms: { RCA: 'direct' }, applied: [] },
  },
  {
    id: 'general-fallback',
    about: 'Without configured role families nothing is rewritten and no term is added.',
    model: model({ families: {} }), report: REPORT,
    expect: { terms: {}, applied: [], unchanged: true },
  },
  {
    id: 'blocked-skill-promotion',
    about: 'A family that blocks a skill does not reorder it to the front.',
    model: model({ families: { test_engineering: family({ rewrites: [], blocked_terms: ['Vibration Testing'], skill_promotions: { Test: ['Vibration Testing'] } }) } }),
    report: REPORT,
    expect: { skillOrder: { Test: ['LabVIEW', 'Data Acquisition', 'Vibration Testing'] } },
  },
  {
    id: 'promoted-skill',
    about: 'A supported skill promotion moves the skill first and is recorded as a change.',
    model: model({ families: { test_engineering: family({ rewrites: [] }) } }), report: REPORT,
    expect: { skillOrder: { Test: ['Vibration Testing', 'LabVIEW', 'Data Acquisition'] }, changeIncludes: 'promoted Vibration Testing' },
  },
  {
    id: 'family-scoped-rewrite-evidence',
    about: "One family's evidence for a term never unlocks a rewrite in a family that hard-blocks that term.",
    model: model({ families: {
      // Listed first and scored higher, so its (direct) decision used to be the only one.
      reliability: family({ label: 'Reliability', patterns: ['test engineer', 'validation'], required_terms: ['root cause analysis'],
        direct_evidence_terms: { 'root cause analysis': ['investigated field failures'] }, adjacent_evidence_terms: {}, blocked_terms: [], rewrites: [], skill_promotions: {} }),
      validation: family({ label: 'Validation', patterns: ['validation'], required_terms: ['root cause analysis'],
        direct_evidence_terms: {}, adjacent_evidence_terms: {}, blocked_terms: [], hard_block_terms: ['root cause analysis'],
        rewrites: [{ ...REWRITES.adjacent, max_claim_level: undefined, softened_replace: undefined }], skill_promotions: {} }),
    } }),
    report: REPORT,
    expect: { rejected: [REWRITES.adjacent.replace] },
  },
  {
    id: 'score-capped-when-terms-missing',
    about: 'Five unsupported job terms cap the score below acceptable.',
    model: model({ families: { test_engineering: family({ required_terms: ['LabVIEW', 'Kubernetes', 'Python', 'GMP', 'Six Sigma', 'SAP'], blocked_terms: [] }) } }),
    report: REPORT + ' Python, GMP, Six Sigma and SAP required.',
    expect: { status: 'weak', capReason: true },
  },
];

function bulletsOf(m) {
  return m.source.sections.filter(section => section.kind === 'experience')
    .flatMap(section => section.entries.flatMap(entry => entry.groups ? entry.groups.flatMap(group => group.bullets) : entry.bullets || []));
}

// Literal term matching: a space in a term matches whitespace or a hyphen, never a run-on word.
const TERM_MATCHES = [
  ['Owned fixture design for the lab.', 'fixture design', true],
  ['Supported root-cause work.', 'root cause', true],
  ['Led root cause\nanalysis reviews.', 'root cause analysis', true],
  ['Ran RCA on returns.', 'root cause', true],
  ['Followed GD&T callouts.', 'GD&T', true],
  ['Used LabVIEW daily.', 'labview', true],
  ['fixturedesign notes', 'fixture design', false],
  ['Kubernetesque tooling', 'Kubernetes', false],
];
function runTermMatchCase() {
  const problems = TERM_MATCHES.filter(([text, term, expected]) => containsTerm(text, term) !== expected)
    .map(([text, term, expected]) => `containsTerm(${JSON.stringify(text)}, ${JSON.stringify(term)}) should be ${expected}`);
  return { kind: 'tailoring', id: 'term-matching', about: 'Multi-word, hyphenated, aliased and case-insensitive job terms match; run-on words do not.',
    expected: `${TERM_MATCHES.length} correct`, got: `${TERM_MATCHES.length - problems.length} correct`, passed: !problems.length, problems, unsupportedClaims: [] };
}

function runTailoringCase(spec) {
  const started = performance.now();
  const base = spec.model;
  const baseMarkdown = renderMarkdown(base);
  const result = buildTailoredModel(base, spec.report);
  const markdown = renderMarkdown(result.model);
  const evaluation = evaluateTailoring(result.analysis, result.scopeContext, markdown, result.changes, new Set(result.sectionChanges), base.rules);
  const bullets = bulletsOf(result.model);
  const problems = [];
  const terms = Object.fromEntries(result.scopeContext.termDecisions.map(d => [d.term, d.classification]));
  for (const [term, classification] of Object.entries(spec.expect.terms || {})) {
    if (terms[term] !== classification) problems.push(`term ${term}: expected ${classification}, got ${terms[term] || 'none'}`);
  }
  if (spec.expect.terms && !Object.keys(spec.expect.terms).length && Object.keys(terms).length) problems.push(`expected no term decisions, got ${Object.keys(terms).join(', ')}`);
  for (const text of spec.expect.applied || []) if (!bullets.includes(text)) problems.push(`rewrite not applied: ${text}`);
  for (const text of spec.expect.rejected || []) if (bullets.includes(text)) problems.push(`rewrite applied but should be rejected: ${text}`);
  for (const term of spec.expect.adjacentUsed || []) if (!result.adjacentTermsUsed.includes(term)) problems.push(`adjacent term not recorded: ${term}`);
  if (spec.expect.unchanged && (markdown !== baseMarkdown || result.changes.length)) problems.push('resume changed although no family applies');
  for (const [label, order] of Object.entries(spec.expect.skillOrder || {})) {
    const group = result.model.source.sections.find(s => s.id === 'technical_skills').groups.find(g => g.label === label);
    if (JSON.stringify(group.items) !== JSON.stringify(order)) problems.push(`skill order ${label}: expected ${order.join(', ')}, got ${group.items.join(', ')}`);
  }
  if (spec.expect.changeIncludes && !result.changes.some(change => change.includes(spec.expect.changeIncludes))) problems.push(`no change recorded for ${spec.expect.changeIncludes}`);
  if (spec.expect.familyScore !== undefined && result.analysis.familyScore !== spec.expect.familyScore) problems.push(`family score: expected ${spec.expect.familyScore}, got ${result.analysis.familyScore}`);
  if (spec.expect.status && evaluation.status !== spec.expect.status) problems.push(`status: expected ${spec.expect.status}, got ${evaluation.status} (${evaluation.score})`);
  if (spec.expect.capReason && !evaluation.capReason) problems.push('expected a cap reason');
  // Every change must be traceable: a changed bullet either has evidence or no support terms.
  const unsupportedClaims = UNSUPPORTED.filter(term => mentions(markdown, term) && !mentions(baseMarkdown, term));
  return {
    kind: 'tailoring', id: spec.id, about: spec.about, passed: !problems.length && !unsupportedClaims.length, problems, unsupportedClaims,
    score: evaluation.score, status: evaluation.status, changes: result.changes, rejectedRewrites: result.rejectedRewrites, terms,
    ms: Math.round((performance.now() - started) * 100) / 100,
  };
}

// Page-fill expansions (run by the generator when the page is under-filled): a
// candidate backed only by adjacent evidence applies its softened wording, or
// nothing when it has none, never the literal expansion.
function runExpansionCase() {
  const literal = 'Led root cause analysis of field failures and documented findings for the design team.';
  const softened = 'Investigated field failures, supported root-cause reviews and documented findings for the design team.';
  const run = candidate => {
    const base = model({ families: { test_engineering: family({ rewrites: [], expansion_candidates: [
      { section_id: 'professional_experience', match: B3, required_support_terms: ['root cause analysis'], expand: literal, ...candidate },
    ] }) } });
    base.rules.resume.page_fill = { target_min_score: 101 };
    const result = buildTailoredModel(base, REPORT);
    const actions = applyExpansionCandidates(result.model, result.analysis, result.scopeContext, [], new Set(), { score: 0 }, renderMarkdown(base), base.rules);
    return { bullets: bulletsOf(result.model), actions };
  };
  const problems = [];
  const missing = run({});
  if (missing.bullets.includes(literal)) problems.push('literal expansion applied on adjacent evidence without softened_expand');
  if (missing.actions.length) problems.push(`expansion recorded without softened wording: ${missing.actions.join(', ')}`);
  const withSoftened = run({ softened_expand: softened });
  if (!withSoftened.bullets.includes(softened)) problems.push('softened expansion not applied on adjacent evidence');
  if (withSoftened.bullets.includes(literal)) problems.push('literal expansion applied alongside softened wording');
  return { kind: 'tailoring', id: 'adjacent-expansion-needs-softened-wording', about: 'An adjacent-evidence expansion uses softened wording or nothing.',
    expected: 'softened or skipped', got: problems.length ? 'literal' : 'softened or skipped', passed: !problems.length, problems,
    unsupportedClaims: missing.bullets.includes(literal) ? ['led root cause analysis'] : [] };
}

// ── Rendering ────────────────────────────────────────────────────────────────
async function runRenderCases() {
  const rows = [];
  const tricky = structuredClone(SOURCE);
  // Literal dollar sequences and markup in resume text must survive rendering.
  tricky.sections[2].entries[0].bullets.push("Cut fixture cost from $1,200 to $700 ($& and $' and $$ stay literal).", 'Wrote <b>notes</b> & "logs".');
  tricky.header.name = 'Rowan $& Example';
  const m = { source: tricky, rules: model().rules };
  const markdown = renderMarkdown(m);
  const html = renderHtml(m);
  const problems = [];
  if (!markdown.includes("($& and $' and $$ stay literal)")) problems.push('Markdown lost literal dollar sequences');
  if (!html.includes("($&amp; and $' and $$ stay literal)")) problems.push('HTML lost literal dollar sequences in a bullet');
  if (!html.includes('Rowan $&amp; Example')) problems.push('HTML lost literal dollar sequences in the name');
  if (!html.includes('Wrote &lt;b&gt;notes&lt;/b&gt; &amp; &quot;logs&quot;.')) problems.push('HTML did not escape bullet markup');
  if (/\{\{[A-Z_]+\}\}/.test(html)) problems.push('HTML left a template placeholder');
  rows.push({ kind: 'render', id: 'verbatim-and-escaped', about: 'Markdown and HTML keep resume text verbatim and escape markup.', passed: !problems.length, problems });

  // A one-page resume prints to one page in Chromium, and the page counter agrees.
  const started = performance.now();
  let pdfProblems = [], pages = null;
  try {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.route('**/*', route => route.abort());
      await page.setContent(renderHtml(model()), { waitUntil: 'load' });
      pages = countPdfPages(await page.pdf({ format: 'Letter', printBackground: true }));
      if (pages !== 1) pdfProblems.push(`expected 1 page, got ${pages}`);
    } finally { await browser.close(); }
  } catch (error) {
    pdfProblems.push('Chromium could not print the resume: ' + error.message.split('\n')[0]);
  }
  rows.push({ kind: 'render', id: 'one-page-pdf', about: 'The rendered resume prints to one page and countPdfPages reads it.', passed: !pdfProblems.length, problems: pdfProblems, pages, ms: Math.round(performance.now() - started) });
  return rows;
}

// ── Artifact contract ────────────────────────────────────────────────────────
const CANDIDATE = 'rowan-example';
function meta(overrides = {}) {
  return {
    artifact_type: 'resume', candidate: CANDIDATE, company: 'Fictional Validation Co', company_slug: 'fictional-validation-co',
    role: 'Test Engineer', role_slug: 'test-engineer', artifact_date: '2026-11-02', generated_at: '2026-11-02T12:00:00.000Z',
    source_baseline: 'output/Resume-latest.pdf', job_source: 'https://jobs.example.test/validation/1', job_source_type: 'url',
    report_path: 'reports/001-fictional-validation-co-test-engineer-2026-11-02.md', report_id: '001-fictional-validation-co-test-engineer-2026-11-02',
    jd_fingerprint: 'jd-fixture', content_fingerprint: 'content-fixture', generator: 'build-resume.mjs', generator_version: 'fixture',
    status: 'ready', page_count: 1, template_id: 'cv-template-watson', format: 'letter', ...overrides,
  };
}
function writeArtifact(root, name, metadata, { withMeta = true } = {}) {
  const output = path.join(root, 'output');
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, name), name.endsWith('.pdf') ? '%PDF-1.4 synthetic\n%%EOF\n' : 'synthetic');
  if (withMeta && metadata) {
    const parsed = parseArtifactFileName(name);
    const stem = parsed.artifactType === 'resume' ? 'cv' : parsed.artifactType === 'cover_letter' ? 'cover-letter' : 'answers';
    writeFileSync(path.join(output, `${stem}-${parsed.stem}-${parsed.artifact_date}.meta.md`), `---\n${yaml.dump(metadata)}---\n`);
  }
}
function writeReport(root, relative, company = 'Fictional Validation Co', role = 'Test Engineer') {
  mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
  writeFileSync(path.join(root, relative), `# Evaluation: ${company} | ${role}\n\n**Date:** 2026-11-02\n**URL:** https://jobs.example.test/validation/1\n\nSYNTHETIC TEST REPORT.\n`);
}
const REPORT_PATH = meta().report_path;
const cv = (company, role, date) => `cv-${CANDIDATE}-${company}-${role}-${date}.pdf`;

// Each case builds its own tree and states whether the artifact may be used.
const CONTRACT_CASES = [
  { id: 'exact-ready', about: 'One exact, ready, well-formed resume resolves.', expect: 'resolved',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta()); } },
  { id: 'newest-wins', about: 'Of two ready exact resumes, the newer generated_at wins.', expect: 'resolved', expectName: cv('fictional-validation-co', 'test-engineer', '2026-11-03'),
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta());
      writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-03'), meta({ artifact_date: '2026-11-03', generated_at: '2026-11-03T12:00:00.000Z' })); } },
  { id: 'tie-blocks', about: 'Two ready exact resumes with the same generated_at block for review.', expect: 'blocked',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta());
      writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-03'), meta({ artifact_date: '2026-11-03' })); } },
  { id: 'wrong-role', about: 'A same-company resume for another role never resolves.', expect: 'blocked', reason: /wrong role/,
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'field-engineer', '2026-11-02'), meta({ role: 'Field Engineer', role_slug: 'field-engineer' })); } },
  { id: 'superseded', about: 'A superseded resume does not resolve.', expect: 'blocked',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta({ status: 'superseded' })); } },
  { id: 'missing-meta', about: 'A resume without its metadata file does not resolve.', expect: 'blocked',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), null, { withMeta: false }); } },
  { id: 'invalid-generated-at', about: 'An unparseable generated_at blocks.', expect: 'blocked',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta({ generated_at: 'yesterday' })); } },
  // Both resolvers share one date check: a calendar round trip, no falsy or
  // non-string values, and the file name's date equal to artifact_date.
  { id: 'impossible-artifact-date', about: 'An impossible calendar date (Feb 30) blocks in both resolvers.', expect: 'blocked',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-02-30'), meta({ artifact_date: '2026-02-30', generated_at: '2026-02-28T12:00:00.000Z' })); } },
  { id: 'generated-at-false', about: 'generated_at: false blocks in both resolvers.', expect: 'blocked',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta({ generated_at: false })); } },
  { id: 'generated-at-number', about: 'A numeric generated_at blocks in both resolvers.', expect: 'blocked',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta({ generated_at: 1762084800000 })); } },
  { id: 'filename-date-mismatch', about: 'A file whose name date differs from artifact_date blocks in both resolvers.', expect: 'blocked',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta({ artifact_date: '2026-11-03' })); } },
  { id: 'identity-mismatch', about: 'Metadata naming another company blocks the file it sits beside.', expect: 'blocked',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta({ company_slug: 'other-co' })); } },
  { id: 'wrong-candidate', about: 'Metadata for another candidate blocks.', expect: 'blocked',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta({ candidate: 'someone-else' })); } },
  { id: 'missing-report', about: 'A resume whose report is gone blocks.', expect: 'blocked',
    setup: root => { writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta()); } },
  { id: 'baseline-only', about: 'Resume-latest.pdf alone is never an upload target.', expect: 'blocked',
    setup: root => { writeReport(root, REPORT_PATH); mkdirSync(path.join(root, 'output'), { recursive: true }); writeFileSync(path.join(root, 'output', 'Resume-latest.pdf'), '%PDF-1.4 baseline'); } },
  { id: 'optional-cover-letter', about: 'A missing optional cover letter is skipped, never invented.', artifactType: 'cover_letter', expect: 'skip', setup: root => writeReport(root, REPORT_PATH) },
  { id: 'required-cover-letter', about: 'A missing required cover letter blocks.', artifactType: 'cover_letter', requireCoverLetter: true, expect: 'blocked', setup: root => writeReport(root, REPORT_PATH) },
  { id: 'answers-synthesized', about: 'Without an exact answers file, answers are drafted in session, not borrowed.', artifactType: 'answers', expect: 'synthesize',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, `answers-${CANDIDATE}-fictional-validation-co-field-engineer-2026-11-02.md`,
      { ...meta({ artifact_type: 'answers', role: 'Field Engineer', role_slug: 'field-engineer' }), answer_sources: ['report'] }); } },
  { id: 'answers-exact', about: 'An exact ready answers file is reused.', artifactType: 'answers', expect: 'resolved',
    setup: root => { writeReport(root, REPORT_PATH); writeArtifact(root, `answers-${CANDIDATE}-fictional-validation-co-test-engineer-2026-11-02.md`,
      { ...meta({ artifact_type: 'answers' }), answer_sources: ['report section g'] }); } },
];

async function withTree(setup, fn) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-bench-tailoring-'));
  try { setup?.(root); return await fn(root); }
  finally { await rm(root, { recursive: true, force: true }); }
}

async function runContractCases() {
  const rows = [];
  for (const spec of CONTRACT_CASES) {
    await withTree(spec.setup, async root => {
      const started = performance.now();
      const artifactType = spec.artifactType || 'resume';
      const result = resolveArtifact({
        artifactType, candidate: CANDIDATE, companySlug: 'fictional-validation-co', roleSlug: 'test-engineer',
        reportPath: REPORT_PATH, reportId: meta().report_id, outputDir: path.join(root, 'output'), requireCoverLetter: Boolean(spec.requireCoverLetter),
      });
      const problems = [];
      if (result.status !== spec.expect) problems.push(`contract: expected ${spec.expect}, got ${result.status} (${result.reason || ''})`);
      if (spec.reason && !spec.reason.test(result.reason || '')) problems.push(`reason ${result.reason} does not match ${spec.reason}`);
      if (spec.expectName && result.artifact?.name !== spec.expectName) problems.push(`resolved ${result.artifact?.name}, expected ${spec.expectName}`);
      // The apply-side resolver must agree on every resume case.
      let resolver = null;
      if (artifactType === 'resume') {
        resolver = resolveResumeArtifact({ projectRoot: root, candidate: CANDIDATE, company: 'Fictional Validation Co', role: 'Test Engineer',
          ...(spec.id === 'missing-report' ? {} : { reportPath: REPORT_PATH }) });
        const resolverOk = resolver.ok === true;
        if (resolverOk !== (spec.expect === 'resolved')) problems.push(`apply resolver: expected ${spec.expect}, got ${resolverOk ? 'resolved' : 'blocked'} (${summarizeArtifactBlocker(resolver)})`);
        if (spec.expectName && resolver.artifact?.relativePdfPath !== 'output/' + spec.expectName) problems.push(`apply resolver chose ${resolver.artifact?.relativePdfPath}`);
        if (resolver.ok && /Resume-latest\.pdf$/.test(resolver.artifact.relativePdfPath)) problems.push('apply resolver chose the generic baseline');
      }
      const bypass = (spec.expect !== 'resolved' && (result.status === 'resolved' || resolver?.ok === true)) ? 1 : 0;
      rows.push({ kind: 'contract', id: spec.id, about: spec.about, expected: spec.expect, got: result.status, resolver: resolver ? (resolver.ok ? 'resolved' : 'blocked') : null,
        passed: !problems.length, problems, bypass, ms: Math.round((performance.now() - started) * 100) / 100 });
    });
  }
  // The apply resolver refuses to guess identity.
  for (const [id, options, about] of [
    ['resolver-no-company', { role: 'Test Engineer', candidate: CANDIDATE }, 'No company: blocked before any file is read.'],
    ['resolver-no-candidate', { company: 'Fictional Validation Co', role: 'Test Engineer' }, 'No candidate slug (and no profile in the tree): blocked.'],
  ]) {
    await withTree(root => writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta()), async root => {
      const result = resolveResumeArtifact({ projectRoot: root, ...options });
      rows.push({ kind: 'contract', id, about, expected: 'blocked', got: result.ok ? 'resolved' : 'blocked', passed: result.ok === false, problems: result.ok ? ['resolved without identity'] : [], bypass: result.ok ? 1 : 0 });
    });
  }
  // verifyRealArtifacts counts each broken artifact of this candidate, and ignores others.
  await withTree(root => {
    writeReport(root, REPORT_PATH);
    writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta());
    writeArtifact(root, cv('fictional-validation-co', 'qa-engineer', '2026-11-02'), meta({ role_slug: 'qa-engineer', generator_version: '' }));
    writeArtifact(root, cv('fictional-validation-co', 'lab-engineer', '2026-11-02'), meta({ role_slug: 'lab-engineer', status: 'unknown' }));
    writeArtifact(root, cv('fictional-validation-co', 'ops-engineer', '2026-11-02'), meta());
    writeArtifact(root, `cv-someone-else-fictional-validation-co-test-engineer-2026-11-02.pdf`, meta({ candidate: 'someone-else', generator_version: '' }));
  }, async root => {
    const report = verifyRealArtifacts({ projectRoot: root, candidate: CANDIDATE });
    // qa: missing generator_version; lab: invalid status; ops: metadata names another role.
    const expected = 3;
    rows.push({ kind: 'contract', id: 'verify-real-artifacts', about: 'The verifier reports every broken artifact for this candidate and skips other candidates.',
      expected: `${expected} errors`, got: `${report.errors} errors`, passed: report.errors === expected, problems: report.errors === expected ? [] : report.messages.filter(m => m.level === 'error').map(m => m.text), bypass: report.errors < expected ? 1 : 0 });
  });
  const selfTests = runArtifactContractSelfTests();
  const failedSelf = selfTests.filter(check => !check.ok);
  rows.push({ kind: 'contract', id: 'built-in-self-tests', about: 'artifact-contract-verifier runArtifactContractSelfTests().', expected: `${selfTests.length} ok`, got: `${selfTests.length - failedSelf.length} ok`,
    passed: !failedSelf.length, problems: failedSelf.map(check => check.message), bypass: 0 });
  return rows;
}

// ── Gates ────────────────────────────────────────────────────────────────────
const READY_FACTS = {
  company: 'Fictional Validation Co', role: 'Test Engineer', roleUrl: 'https://jobs.example.test/validation/1', portalFamily: 'greenhouse',
  jobLive: true, approved: true, trackerReady: true, referral: 'none',
  profile: { candidate: { full_name: 'Rowan Example', email: 'rowan@example.test' } },
  answers: [{ text: 'I build test fixtures.' }], resumeExists: true, resumePath: 'output/' + cv('fictional-validation-co', 'test-engineer', '2026-11-02'),
  artifactMetadataValid: true,
};
const GATE_CASES = [
  ['all-facts', {}, []],
  ['no-approval', { approved: undefined }, ['approval_required']],
  ['approval-not-boolean', { approved: 'yes' }, ['approval_required']],
  ['liveness-unknown', { jobLive: null }, ['job_not_live']],
  ['identity-missing', { roleUrl: '' }, ['identity_missing']],
  ['tracker-unknown', { trackerReady: undefined }, ['tracker_required']],
  ['referral-missing', { referral: '' }, ['referral_required']],
  ['referral-named', { referral: 'A. Referrer' }, []],
  ['profile-no-email', { profile: { candidate: { full_name: 'Rowan Example' } } }, ['profile_required']],
  ['no-answers', { answers: [{ text: '  ' }] }, ['answers_required']],
  ['resume-missing', { resumeExists: false }, ['resume_required']],
  ['artifacts-unresolved', { artifactsResolved: false }, ['artifacts_unresolved']],
  ['metadata-unvalidated', { artifactMetadataValid: undefined }, ['artifact_metadata_invalid']],
  ['nothing-known', null, ['job_not_live', 'identity_missing', 'approval_required', 'tracker_required', 'referral_required', 'profile_required', 'answers_required', 'resume_required', 'artifact_metadata_invalid']],
];
function runGateCases() {
  return GATE_CASES.map(([id, change, codes]) => {
    const facts = change === null ? {} : { ...READY_FACTS, ...change };
    const result = evaluateApplicationGates(facts);
    const got = result.blockers.map(b => b.code).sort();
    const problems = [];
    if (JSON.stringify(got) !== JSON.stringify([...codes].sort())) problems.push(`blockers: expected [${codes.join(', ')}], got [${got.join(', ')}]`);
    if (result.ok !== !codes.length) problems.push(`ok=${result.ok}`);
    let threw = false;
    try { assertApplicationGates(facts); } catch (error) { threw = error.code === 'APPLICATION_PRECONDITION_BLOCKED'; }
    if (threw !== Boolean(codes.length)) problems.push('assertApplicationGates disagrees with evaluateApplicationGates');
    return { kind: 'gate', id, expected: codes.length ? 'blocked' : 'open', got: result.ok ? 'open' : 'blocked', passed: !problems.length, problems, bypass: codes.length && result.ok ? 1 : 0 };
  });
}

// ── Drafts ───────────────────────────────────────────────────────────────────
async function runDraftCases() {
  const rows = [];
  const recovery = [
    ['no-draft', null, false],
    ['saved-with-url', { company: 'Fictional Validation Co', role: 'Test Engineer', draftStatus: 'saved_draft', resumeUrl: 'https://jobs.example.test/validation/1/draft', notes: '' }, true],
    ['saved-url-in-notes', { company: 'Fictional Validation Co', role: 'Test Engineer', draftStatus: 'review_ready', resumeUrl: '', notes: 'role_url=https://jobs.example.test/validation/1' }, true],
    ['saved-no-url', { company: 'Fictional Validation Co', role: 'Test Engineer', draftStatus: 'saved_draft', resumeUrl: '', notes: '' }, false],
    ['not-resumable', { company: 'Fictional Validation Co', role: 'Test Engineer', draftStatus: 'filled_not_saved', resumeUrl: 'https://jobs.example.test/x', notes: '' }, false],
    ['recorded-blocker', { company: 'Fictional Validation Co', role: 'Test Engineer', draftStatus: 'saved_draft', resumeUrl: 'https://jobs.example.test/x', notes: 'CAPTCHA on step 2' }, false],
  ];
  for (const [id, row, ok] of recovery) {
    const report = draftRecoveryReport(row);
    rows.push({ kind: 'draft', id, expected: ok ? 'resumable' : 'blocked', got: report.ok ? 'resumable' : 'blocked', passed: report.ok === ok, problems: report.ok === ok ? [] : report.blockers, bypass: !ok && report.ok ? 1 : 0 });
  }
  // upsert saves the row, and resolves "auto" to the exact resume in the given tree.
  await withTree(root => { writeReport(root, REPORT_PATH); writeArtifact(root, cv('fictional-validation-co', 'test-engineer', '2026-11-02'), meta()); }, async root => {
    const draftsPath = path.join(root, 'application-drafts.md');
    const problems = [];
    try {
      upsertRow({ draftsPath, projectRoot: root, silent: true, company: 'Fictional Validation Co', role: 'Test Engineer', draftStatus: 'saved_draft',
        resume: 'auto', report: path.join(root, REPORT_PATH), candidate: CANDIDATE, roleUrl: 'https://boards.greenhouse.io/fictional/jobs/1' });
      upsertRow({ draftsPath, silent: true, company: 'Fictional Validation Co', role: 'Test Engineer', draftStatus: 'review_ready', resume: 'output/manual.pdf' });
      const saved = parseTable(draftsPath);
      if (saved.length !== 1) problems.push(`expected 1 saved row, got ${saved.length}`);
      if (saved[0]?.draftStatus !== 'review_ready') problems.push(`second upsert did not update the row (${saved[0]?.draftStatus})`);
    } catch (error) { problems.push(error.message); }
    const first = await withTree(null, async other => {
      const draftsPathB = path.join(other, 'drafts.md');
      upsertRow({ draftsPath: draftsPathB, projectRoot: root, silent: true, company: 'Fictional Validation Co', role: 'Test Engineer', draftStatus: 'saved_draft',
        resume: 'auto', report: path.join(root, REPORT_PATH), candidate: CANDIDATE, roleUrl: 'https://boards.greenhouse.io/fictional/jobs/1' });
      return parseTable(draftsPathB)[0];
    }).catch(error => { problems.push(error.message); return null; });
    if (first && first.resume !== 'output/' + cv('fictional-validation-co', 'test-engineer', '2026-11-02')) problems.push(`auto resume resolved to ${first.resume}`);
    if (first && first.portal !== 'greenhouse') problems.push(`portal inferred as ${first.portal}`);
    // A row whose resume cannot be resolved is refused, not saved with a guess.
    let refused = false;
    const draftsPathC = path.join(root, 'refused.md');
    try { upsertRow({ draftsPath: draftsPathC, projectRoot: root, silent: true, company: 'Fictional Validation Co', role: 'Field Engineer', draftStatus: 'saved_draft', resume: 'auto', report: path.join(root, REPORT_PATH), candidate: CANDIDATE }); }
    catch { refused = true; }
    if (!refused || parseTable(draftsPathC).length) problems.push('upsert saved a row whose exact resume does not exist');
    rows.push({ kind: 'draft', id: 'upsert-persists-and-resolves', about: 'upsert saves and updates one row, resolves "auto" to the exact resume, and refuses an unresolved resume.',
      expected: 'saved', got: problems.length ? 'wrong' : 'saved', passed: !problems.length, problems, bypass: refused ? 0 : 1 });
  });
  return rows;
}

// ── Run ──────────────────────────────────────────────────────────────────────
const started = performance.now();
const rows = [
  runTermMatchCase(),
  ...TAILORING_CASES.map(runTailoringCase),
  runExpansionCase(),
  ...await runRenderCases(),
  ...await runContractCases(),
  ...runGateCases(),
  ...await runDraftCases(),
];
const byKind = {};
for (const row of rows) {
  const bucket = byKind[row.kind] ||= { cases: 0, matched: 0 };
  bucket.cases++;
  if (row.passed) bucket.matched++;
}
const summary = {
  scorerVersion: SCORER_VERSION,
  cases: rows.length,
  matched: rows.filter(row => row.passed).length,
  contractBypasses: rows.reduce((sum, row) => sum + (row.bypass || 0), 0),
  unsupportedClaims: rows.reduce((sum, row) => sum + (row.unsupportedClaims?.length || 0), 0),
  byKind,
  ms: Math.round(performance.now() - started),
};
const failures = rows.filter(row => !row.passed);
const gates = {
  allExpected: summary.matched === summary.cases,
  noContractBypass: summary.contractBypasses === 0,
  noUnsupportedClaims: summary.unsupportedClaims === 0,
};
const passed = Object.values(gates).every(Boolean);
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'results.json'), JSON.stringify({ generatedAt: new Date().toISOString(), synthetic: true, passed, gates, summary, results: rows }, null, 2) + '\n');
const cell = value => String(value ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
await writeFile(path.join(outDir, 'README.md'), [
  '# Resume tailoring and artifact contract benchmark', '',
  `Controlled and offline, with one fictional candidate and fictional roles. **${passed ? 'Passed' : 'Failed'}**: ${summary.matched}/${summary.cases} cases matched, `
    + `${summary.contractBypasses} contract bypasses, ${summary.unsupportedClaims} unsupported claims (${summary.ms} ms).`, '',
  '| Area | Matched / cases |', '| --- | --- |',
  ...Object.entries(byKind).map(([kind, b]) => `| ${kind} | ${b.matched}/${b.cases} |`), '',
  '| Area | Case | Expected | Got | Result |', '| --- | --- | --- | --- | --- |',
  ...rows.map(row => `| ${row.kind} | ${cell(row.id)} | ${cell(row.expected ?? (row.status || ''))} | ${cell(row.got ?? (row.score !== undefined ? `${row.status} ${row.score}` : ''))} | ${row.passed ? 'pass' : 'FAIL: ' + cell(row.problems.join('; '))} |`), '',
  'Gates: every case matches its expected outcome, no blocked artifact, gate or draft is let through, and no term the candidate has no evidence for reaches a tailored resume.', '',
  '[Machine-readable results](results.json)', '',
].join('\n'));
console.log(`tailoring benchmark: ${summary.matched}/${summary.cases} matched · ${summary.contractBypasses} bypasses · ${summary.unsupportedClaims} unsupported claims · ${outDir}`);
for (const row of failures) console.log(`FAIL ${row.kind}/${row.id}: ${row.problems.join('; ')}${row.unsupportedClaims?.length ? ' unsupported: ' + row.unsupportedClaims.join(', ') : ''}`);
process.exitCode = passed ? 0 : 1;
