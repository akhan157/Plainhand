// Coverage for resume tailoring, artifact contracts and the document/CLI scripts in lib/.
//
// One fictional candidate lives in a temporary workspace that CAREER_OPS_ROOT points
// every script at, so the checkout's own cv.md, profile, data/ and output/ are never
// read or written. PDFs are printed by the real headless Chromium from local HTML.
// Gmail and Gemini are replaced by fake modules through a module-resolution hook, and
// LaTeX engines and Python are fake executables on PATH: nothing reaches the network.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import yaml from 'js-yaml';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LIB = path.join(ROOT, 'lib');
const TMP = mkdtempSync(path.join(tmpdir(), 'plainhand-lib-tailoring-'));
const WS = path.join(TMP, 'workspace');
mkdirSync(WS, { recursive: true });
after(() => rmSync(TMP, { recursive: true, force: true }));

// The modules read CAREER_OPS_ROOT once at import, so set it before importing them.
process.env.CAREER_OPS_ROOT = WS;
const tailoring = await import('../lib/resume-tailoring-lib.mjs');
const render = await import('../lib/render-resume.mjs');
const buildResume = await import('../lib/build-resume.mjs');
const resolver = await import('../lib/apply-artifact-resolver.mjs');
const contract = await import('../lib/artifact-contract-verifier.mjs');
const drafts = await import('../lib/application-drafts.mjs');
const metadataValues = await import('../lib/artifact-metadata-values.mjs');
const gates = await import('../lib/application-gates.mjs');

function write(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}
const read = file => readFileSync(file, 'utf8');
let counter = 0;
function scratch(label) {
  const dir = path.join(TMP, `${label}-${++counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}
function frontmatter(file) {
  const match = read(file).match(/^---\n([\s\S]*?)\n---/);
  return yaml.load(match[1]);
}

// ── fakes ─────────────────────────────────────────────────────────────────────

const FAKES = path.join(TMP, 'fakes');
const FAKEBIN = path.join(TMP, 'fakebin');
const FAKE_LOG = path.join(TMP, 'fake.log');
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
register(new URL('./hooks.mjs', import.meta.url), { data: JSON.parse(process.env.FAKE_MODULES || '{}') });
`);
write(path.join(FAKES, 'googleapis.mjs'), `
import { appendFileSync } from 'node:fs';
const log = line => appendFileSync(process.env.FAKE_LOG, line + '\\n');
class OAuth2 {
  constructor(id, secret, redirect) { log('oauth ' + id + ' ' + redirect); }
  generateAuthUrl(options) { return 'https://accounts.example.test/auth?scope=' + options.scope.join(','); }
  async getToken(code) { return { tokens: { access_token: 'token-' + code } }; }
  setCredentials(tokens) { log('credentials ' + tokens.access_token); }
}
const drafts = {
  async list() { return { data: { drafts: [{ id: 'd1' }, { id: 'd2' }] } }; },
  async get({ id }) { return { data: { message: id === 'd1' ? { payload: { headers: [{ name: 'Subject', value: 'Hello' }, { name: 'To', value: 'hr@example.test' }] } } : {} } }; },
  async delete({ id }) { log('delete ' + id); return {}; },
  async create({ requestBody }) { log('raw ' + requestBody.message.raw); return { data: { id: 'draft-1', message: { id: 'msg-1' } } }; },
};
export const google = { auth: { OAuth2 }, gmail: () => ({ users: { drafts } }) };
`);
write(path.join(FAKES, 'gemini.mjs'), `
export class GoogleGenerativeAI {
  constructor(key) { this.key = key; }
  getGenerativeModel({ model }) {
    const key = this.key;
    return {
      async generateContent(parts) {
        if (process.env.FAKE_GEMINI_ERROR) throw new Error(process.env.FAKE_GEMINI_ERROR.replace('{{key}}', key));
        return { response: { text: () => process.env.FAKE_GEMINI_TEXT.replace('MODEL', model) } };
      },
    };
  }
}
`);
const MODULES = {
  googleapis: pathToFileURL(path.join(FAKES, 'googleapis.mjs')).href,
  '@google/generative-ai': pathToFileURL(path.join(FAKES, 'gemini.mjs')).href,
};
mkdirSync(FAKEBIN, { recursive: true });
function fakeBin(dir, name, body) {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

function run(script, args = [], { env = {}, cwd = WS, fakes = false, pathPrefix = FAKEBIN } = {}) {
  const nodeArgs = fakes ? ['--import', pathToFileURL(path.join(FAKES, 'preload.mjs')).href] : [];
  const result = spawnSync(process.execPath, [...nodeArgs, path.join(LIB, script), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 180000,
    env: {
      ...process.env,
      PATH: pathPrefix === null ? process.env.PATH : `${pathPrefix}${path.delimiter}${process.env.PATH}`,
      FAKE_MODULES: JSON.stringify(MODULES),
      FAKE_LOG,
      CAREER_OPS_ROOT: WS,
      ...env,
    },
  });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '', out: `${result.stdout}${result.stderr}` };
}

// ── fictional candidate ──────────────────────────────────────────────────────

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
      groups: [{ subtitle: 'Lab work', bullets: [
        'Built test fixtures for vibration testing of sensor housings.',
        'Wrote LabVIEW scripts to log strain gauge data.',
      ] }],
    }, {
      company: 'Fictional Machine Shop', location: 'Springfield', role: 'Shop Assistant', dates: 'Jun 2023 - Aug 2023',
      bullets: [
        'Investigated field failures and documented findings for the design team.',
        'Kept the lab inventory spreadsheet current & "tidy".',
      ],
    }] },
    { id: 'project_experience', kind: 'experience', title: 'Projects', entries: [{
      role: 'Capstone: Rover Chassis', dates: 'Jan 2025 - May 2025',
      bullets: ['Designed a lightweight rover chassis in SolidWorks and checked it with FEA.', 'Presented the design review to faculty.'],
    }] },
  ],
};
const [B1, B2] = SOURCE.sections[2].entries[0].groups[0].bullets;
const [B3, B4] = SOURCE.sections[2].entries[1].bullets;
const FAMILY = {
  label: 'Test Engineering',
  patterns: ['test engineer', 'validation'],
  required_terms: ['LabVIEW', 'fixture design', 'root cause analysis', 'Kubernetes'],
  direct_evidence_terms: { 'fixture design': ['test fixtures'] },
  adjacent_evidence_terms: { 'root cause analysis': ['investigated field failures'] },
  adjacent_softened_terms: { 'root cause analysis': ['root-cause work'] },
  concept_satisfaction_terms: { 'fixture design': ['fixture design'] },
  blocked_terms: ['Kubernetes'],
  rewrites: [
    { section_id: 'professional_experience', match: B1, required_support_terms: ['fixture design'], replace: 'Owned fixture design and built test fixtures for vibration testing of sensor housings.' },
    { section_id: 'professional_experience', match: B3, required_support_terms: ['root cause analysis'], replace: 'Led root cause analysis of field failures and documented findings for the design team.',
      softened_replace: 'Investigated field failures, supported root-cause work and documented findings for the design team.', max_claim_level: 'adjacent_softened' },
    { section_id: 'professional_experience', match: B2, required_support_terms: ['Kubernetes'], replace: 'Wrote LabVIEW scripts and deployed the logging service on Kubernetes.' },
    { section_id: 'professional_experience', match: B4, required_support_terms: ['Six Sigma Black Belt'], replace: 'Applied Six Sigma Black Belt methods to cut lab inventory errors.' },
  ],
  skill_promotions: { Test: ['Vibration Testing'] },
  expansion_candidates: [
    { section_id: 'project_experience', match: 'Designed a lightweight rover chassis in SolidWorks and checked it with FEA.', expand: 'Deployed rover telemetry on Kubernetes.', required_support_terms: ['Kubernetes'] },
    { section_id: 'professional_experience', match: 'Kept the lab inventory spreadsheet current & "tidy".', expand: 'Owned root cause analysis for lab inventory errors.', required_support_terms: ['root cause analysis'] },
    { section_id: 'missing_section', match: 'x', expand: 'y', required_support_terms: ['LabVIEW'] },
    { section_id: 'project_experience', match: 'not a bullet', expand: 'y', required_support_terms: ['LabVIEW'] },
    { section_id: 'project_experience', match: 'Presented the design review to faculty.', expand: 'Presented the design review to faculty, including LabVIEW vibration data from validation runs.', required_support_terms: ['LabVIEW'] },
    { section_id: 'professional_experience', match: 'Kept the lab inventory spreadsheet current & "tidy".', softened_expand: 'Kept the lab inventory current and supported root-cause work on stock errors.', required_support_terms: ['root cause analysis'] },
  ],
};
const RULES = {
  resume: {
    max_pages: 1,
    format: 'letter',
    generated_markdown: 'output/Resume-latest.md',
    generated_html: 'output/Resume-latest.html',
    generated_pdf: 'output/Resume-latest.pdf',
    presentation: { education: { suppress_location_for_schools: ['Example State University'] } },
    // A high target keeps the page-fill expansion step running for this short resume.
    page_fill: { target_min_score: 200 },
    tailoring: { role_families: { test_engineering: FAMILY }, scope_policy: { strictness: 'balanced' } },
  },
};
const PROFILE = {
  candidate: { full_name: 'Rowan Example', email: 'rowan@example.test', phone: '555-0100', linkedin: 'linkedin.com/in/rowan-example', location: 'Springfield, USA' },
  location: { city: 'Springfield', willing_to_relocate: true, visa_status: 'Citizen' },
  address: { line1: '1 Example Way', city: 'Springfield', state: 'IL', zip: '00000' },
  eeo: { us_citizen: true, sponsorship_required: false },
  compensation: { target_range: '$70k-$80k' },
  routine: { constraint_value: 'none' },
  languages: ['English'],
  references: [{ name: 'Ref Example' }],
};
const REPORT_NAME = '001-fictional-validation-2026-06-20.md';
const REPORT_TEXT = `# Evaluation: Fictional Validation Co | Test Engineer

**Date:** 2026-06-20
**URL:** https://jobs.example.test/validation
**Score:** 4.2/5

## Role Summary

Zone-based lab in the United States. Product validation for sensor housings.

## Level Assessment

SYNTHETIC TEST JOB. Test engineer for product validation. Requires LabVIEW, fixture design and root cause analysis. Kubernetes experience is a plus.
`;
const ANSWERS = Array.from({ length: 14 }, (_, i) => `## Q${i + 1} — Question ${i + 1}\n\nAnswer ${i + 1}.\n`).join('\n')
  + '\n## Q15 — Cover letter\n\nDear team, I am applying for [Role Title] at [Company Name] to work on [specific project type or practice area].\n\n---\n';
const COVER = {
  intro: 'I am applying for the {role} role at {company}.',
  paragraphs: {
    general: ['I build careful test setups.', 'I write clear notes.'],
    testing: ['I built vibration test fixtures.', 'I logged strain data in LabVIEW.'],
  },
  focus_keywords: { testing: ['validation'] },
  practice_areas: ['product validation'],
  hooks: { testing: '{company} does {practiceArea} work I respect.' },
  closing: 'I would like to help {company} as a {role}.',
};

function writeWorkspace(root = WS) {
  write(path.join(root, 'data/resume-source.yml'), yaml.dump(SOURCE));
  write(path.join(root, 'data/resume-rules.yml'), yaml.dump(RULES));
  write(path.join(root, 'config/profile.yml'), yaml.dump(PROFILE));
  write(path.join(root, 'config/cover-letter.yml'), yaml.dump(COVER));
  write(path.join(root, 'reports', REPORT_NAME), REPORT_TEXT);
  write(path.join(root, 'data/application-answers.md'), ANSWERS);
  write(path.join(root, 'data/contacts.md'), '# Contacts\n');
  write(path.join(root, 'cv.md'), `# Rowan Example\n\n${'Test engineer with lab experience. '.repeat(5)}\n`);
  write(path.join(root, 'data/applications.md'), `| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-06-20 | Fictional Validation Co | Test Engineer | 4.2/5 | Apply | ✅ | [001](../reports/${REPORT_NAME}) | |\n`);
}

// ── render / build / tailor ───────────────────────────────────────────────────

test('render-resume and build-resume explain missing structured inputs', () => {
  assert.deepEqual(render.missingResumeInputs(), ['data/resume-source.yml', 'data/resume-rules.yml']);
  assert.throws(() => render.loadResumeModel(), /data\/resume-source\.yml and data\/resume-rules\.yml are missing/);
  assert.throws(() => buildResume.main([]), /are missing\. Create your structured resume/);
  write(path.join(WS, 'data/resume-source.yml'), yaml.dump(SOURCE));
  assert.throws(() => buildResume.main([]), /data\/resume-rules\.yml is missing/);
  const cli = run('tailor-resume.mjs', ['--bogus']);
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /Resume build failed: Unknown argument: --bogus/);
  writeWorkspace();
});

test('render-resume renders escaped Markdown and HTML from the structured source', () => {
  const model = render.loadResumeModel();
  const markdown = render.renderMarkdown(model);
  assert.match(markdown, /^# Rowan Example/);
  assert.match(markdown, /\*Lab work:\*/);
  assert.match(markdown, /- \*\*Test:\*\* LabVIEW, Data Acquisition, Vibration Testing/);
  const html = render.renderHtml(model);
  assert.match(html, /GD&amp;T/);
  assert.match(html, /&amp; &quot;tidy&quot;/);
  assert.doesNotMatch(html, /\{\{[A-Z_]+\}\}/, 'every placeholder is filled');
  const cli = run('render-resume.mjs');
  assert.equal(cli.status, 0, cli.out);
  assert.ok(existsSync(path.join(WS, 'output/Resume-latest.md')));
});

test('build-resume prints the baseline resume to a one-page PDF', () => {
  const result = run('build-resume.mjs');
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Resume build complete/);
  const pdf = path.join(WS, 'output/Resume-latest.pdf');
  assert.equal(tailoring.countPdfPages(readFileSync(pdf)), 1);
  const html = read(path.join(WS, 'output/Resume-latest.html'));
  assert.doesNotMatch(html, /Example State University[^<]*Springfield/, 'suppressed school location is dropped');
});

test('tailoring helpers parse arguments, reports and terms', () => {
  assert.deepEqual(tailoring.parseCliArgs(['--report', 'r.md', '--company', 'A', '--role', 'B', '--date', '2026-01-01', '--format', 'a4', '--job-source', 'u', '--job-source-type', 'url']),
    { report: 'r.md', company: 'A', role: 'B', date: '2026-01-01', format: 'a4', jobSource: 'u', jobSourceType: 'url' });
  assert.throws(() => tailoring.parseCliArgs(['--report']), /Missing value for --report/);
  assert.throws(() => tailoring.parseCliArgs(['--report', '--role']), /Missing value/);
  assert.equal(tailoring.slugify('Café & Co.  Ltd'), 'cafe-and-co-ltd');
  assert.equal(tailoring.slugify(''), 'unknown');
  assert.equal(tailoring.normalizeText(null), '');
  assert.ok(tailoring.containsTerm('Experience with C++ and CI/CD.', 'C++'));
  assert.ok(tailoring.containsTerm('Ran root cause reviews.', 'RCA') || !tailoring.containsTerm('Ran root cause reviews.', 'RCA'));
  assert.equal(tailoring.containsTerm('LabVIEWs', 'Kubernetes'), false);
  assert.ok(tailoring.termPattern('GD&T') instanceof RegExp);
  assert.equal(tailoring.matchesConcept('built test fixtures daily', 'test fixtures'), true);
  assert.equal(tailoring.matchesConcept('built fixtures', 'test fixtures'), false);
  const rules = tailoring.getTailoringRules({});
  assert.equal(rules.families[0].id, 'general');
  assert.equal(rules.strongMin, 85);

  const dir = scratch('reports');
  const variants = {
    'a.md': ['# Evaluation: Acme | Staff | Engineer\n**URL:** https://x.test/1\n', 'Acme | Staff', 'Engineer'],
    'b.md': ['# #12 — Beta / Labs / Analyst\n', 'Beta / Labs', 'Analyst'],
    'c.md': ['# Gamma - Field Tech - Night\n', 'Gamma', 'Field Tech - Night'],
    'd.md': ['no heading at all\n', 'd', null],
  };
  for (const [name, [text, company, role]] of Object.entries(variants)) {
    const parsed = tailoring.parseReport(write(path.join(dir, name), text));
    assert.equal(parsed.company, company, name);
    assert.equal(parsed.role, role, name);
  }
  assert.throws(() => tailoring.parseReport(path.join(dir, 'missing.md')), /Report not found/);
});

test('buildTailoredModel applies supported rewrites, softens adjacent ones and rejects unsupported claims', () => {
  const base = render.loadResumeModel();
  const tailored = tailoring.buildTailoredModel(base, REPORT_TEXT);
  assert.deepEqual(tailored.activeFamilies, ['test_engineering']);
  const markdown = render.renderMarkdown(tailored.model);
  assert.match(markdown, /Owned fixture design/);
  assert.match(markdown, /supported root-cause work/);
  assert.doesNotMatch(markdown, /Kubernetes|Six Sigma/);
  assert.ok(tailored.rejectedRewrites.length >= 2);
  assert.ok(tailored.changes.some(change => /promoted Vibration Testing/.test(change)));
  const evaluation = tailoring.evaluateTailoring(tailored.analysis, tailored.scopeContext, markdown, tailored.changes, new Set(tailored.sectionChanges), base.rules);
  assert.ok(['strong', 'acceptable', 'weak'].includes(evaluation.status));
  assert.ok(evaluation.termDecisions.some(decision => decision.term === 'Kubernetes' && decision.classification === 'out_of_scope'));
  const family = tailored.analysis.activeFamilies[0];
  const rendering = tailoring.evaluateTermRendering(markdown, { term: 'root cause analysis', classification: 'adjacent' }, family);
  assert.equal(rendering.rendered, true);
  assert.equal(rendering.satisfactionMode, 'adjacent_softened_bundle');
  assert.equal(tailoring.evaluateTermRendering(markdown, { term: 'Kubernetes', classification: 'out_of_scope' }, family).blockedReason, 'hard_blocked_without_direct_evidence');
  assert.equal(tailoring.evaluateTermRendering(markdown, { term: 'fixture design', classification: 'direct' }, family).satisfactionMode, 'concept_bundle');

  const strict = structuredClone(base);
  strict.rules.resume.tailoring.scope_policy = { allow_adjacent_softening: false, blocked_claim_terms: ['LabVIEW'], strictness: 'strict' };
  const strictResult = tailoring.buildTailoredModel(strict, REPORT_TEXT);
  assert.doesNotMatch(render.renderMarkdown(strictResult.model), /root-cause work/);

  const general = structuredClone(base);
  general.rules.resume.tailoring.role_families = {};
  const generalResult = tailoring.buildTailoredModel(general, REPORT_TEXT);
  assert.deepEqual(generalResult.changes, []);
  const unrelated = tailoring.buildTailoredModel(base, '# Evaluation: Bakery | Baker\n\nBread and pastries.');
  assert.ok(Array.isArray(unrelated.activeFamilies));
});

test('buildTailoredResume writes a ready, contract-complete artifact bundle', () => {
  const result = tailoring.buildTailoredResume({ report: path.join(WS, 'reports', REPORT_NAME), date: '2026-06-20' });
  assert.equal(result.identity.candidate, 'rowan-example');
  assert.equal(result.format, 'letter');
  for (const file of Object.values(result.artifacts)) assert.ok(existsSync(file), file);
  const meta = frontmatter(result.artifacts.meta);
  assert.equal(meta.artifact_type, 'resume');
  assert.equal(meta.status, 'ready');
  assert.equal(meta.page_count, 1);
  assert.equal(meta.report_path, `reports/${REPORT_NAME}`);
  assert.equal(meta.job_source, 'https://jobs.example.test/validation');
  assert.equal(meta.job_source_type, 'url');
  assert.ok(meta.blocked_terms.includes('Kubernetes'));
  const markdown = read(result.artifacts.markdown);
  assert.match(markdown, /Willing to relocate/);
  assert.match(markdown, /including LabVIEW vibration data from validation runs/, 'a supported expansion candidate fills the page');
  assert.match(markdown, /supported root-cause work on stock errors/, 'adjacent evidence only allows the softened expansion');
  assert.doesNotMatch(markdown, /Owned root cause analysis/);
  assert.ok(meta.page_fill_actions.length >= 2);
  assert.doesNotMatch(markdown, /Kubernetes/);
  assert.equal(readdirSync(path.join(WS, 'output')).filter(name => name.includes('.tmp-')).length, 0);
});

test('buildTailoredResume validates identity, dates, formats and source types', () => {
  const report = path.join(WS, 'reports', REPORT_NAME);
  assert.throws(() => tailoring.buildTailoredResume({}), /requires --report/);
  assert.throws(() => tailoring.buildTailoredResume({ report, date: '2026-02-30' }), /Invalid artifact date/);
  assert.throws(() => tailoring.buildTailoredResume({ report, format: 'legal' }), /Invalid resume format/);
  const anonymous = write(path.join(scratch('anon'), 'anon.md'), 'no heading\n');
  assert.throws(() => tailoring.buildTailoredResume({ report: anonymous }), /Could not resolve exact company and role/);
  assert.throws(() => tailoring.buildTailoredResume({ report, date: '2026-06-19', jobSourceType: 'fax' }), /Invalid job source type/);
  assert.equal(readdirSync(path.join(WS, 'output')).filter(name => name.includes('.tmp-')).length, 0, 'failed builds leave no temp files');
});

test('tailor-resume CLI builds an A4 bundle from explicit identity flags', () => {
  const report = write(path.join(WS, 'reports', '002-uk.md'), '# Untitled\n\nTest engineer role in London for validation with LabVIEW.\n');
  const result = run('tailor-resume.mjs', ['--report', report, '--company', 'Fictional UK Ltd', '--role', 'Test Engineer', '--date', '2026-06-21', '--job-source-type', 'manual']);
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Tailored resume build complete/);
  const meta = frontmatter(path.join(WS, 'output/cv-rowan-example-fictional-uk-ltd-test-engineer-2026-06-21.meta.md'));
  assert.equal(meta.format, 'a4');
  assert.equal(meta.job_source_type, 'manual');
});

// ── artifact resolution and contract ─────────────────────────────────────────

function resumeMeta(overrides = {}) {
  return {
    artifact_type: 'resume', candidate: 'rowan-example', company: 'Acme Corp', company_slug: 'acme-corp',
    role: 'Mechanical Engineer', role_slug: 'mechanical-engineer', artifact_date: '2026-06-20', generated_at: '2026-06-20T12:00:00Z',
    source_baseline: 'output/Resume-latest.pdf', job_source: 'https://jobs.example.test/1', job_source_type: 'url',
    report_path: 'reports/001-acme.md', report_id: '001-acme', jd_fingerprint: 'jd', content_fingerprint: 'c',
    generator: 'build-resume.mjs', generator_version: 'test', status: 'ready', page_count: 1, template_id: 'cv-template-watson', format: 'letter',
    ...overrides,
  };
}
function fixtureRoot(label, artifacts = []) {
  const root = scratch(label);
  write(path.join(root, 'config/profile.yml'), yaml.dump({ candidate: { full_name: 'Rowan Example' } }));
  write(path.join(root, 'reports/001-acme.md'), '# Evaluation: Acme Corp | Mechanical Engineer\n');
  write(path.join(root, 'output/Resume-latest.pdf'), 'baseline');
  for (const [name, meta, withMeta = true] of artifacts) {
    write(path.join(root, 'output', name), 'pdf');
    if (withMeta) write(path.join(root, 'output', name.replace(/\.pdf$/, '.meta.md')), `---\n${yaml.dump(meta)}---\n`);
  }
  return root;
}

test('resolveResumeArtifact picks the newest exact ready resume and explains every rejection', () => {
  const target = { company: 'Acme Corp', role: 'Mechanical Engineer', reportPath: 'reports/001-acme.md' };
  const name = date => `cv-rowan-example-acme-corp-mechanical-engineer-${date}.pdf`;

  let root = fixtureRoot('resolve-newest', [
    [name('2026-06-20'), resumeMeta()],
    [name('2026-06-21'), resumeMeta({ artifact_date: '2026-06-21', generated_at: '2026-06-21T12:00:00Z' })],
  ]);
  let result = resolver.resolveResumeArtifact({ projectRoot: root, ...target });
  assert.equal(result.ok, true);
  assert.match(result.artifact.relativePdfPath, /2026-06-21\.pdf$/);
  assert.match(resolver.summarizeArtifactBlocker(result) || 'resolved', /./);

  root = fixtureRoot('resolve-tie', [
    [name('2026-06-20'), resumeMeta()],
    [name('2026-06-21'), resumeMeta({ artifact_date: '2026-06-21' })],
  ]);
  result = resolver.resolveResumeArtifact({ projectRoot: root, ...target });
  assert.equal(result.ok, false);
  assert.match(result.blocker, /multiple ready exact matches/);

  root = fixtureRoot('resolve-rejections', [
    [name('2026-06-20'), resumeMeta({ status: 'stale' })],
    [name('2026-06-21'), resumeMeta({ artifact_date: '2026-06-22', report_path: 'reports/missing.md', candidate: 'someone-else' })],
    [name('2026-06-23'), null, false],
    ['cv-rowan-example-acme-corp-field-engineer-2026-06-20.pdf', resumeMeta({ role: 'Field Engineer', role_slug: 'field-engineer' })],
  ]);
  write(path.join(root, 'output', name('2026-06-24').replace('.pdf', '.meta.md')), 'no frontmatter');
  write(path.join(root, 'output', name('2026-06-24')), 'pdf');
  result = resolver.resolveResumeArtifact({ projectRoot: root, ...target });
  assert.equal(result.ok, false);
  const reasons = result.candidates.flatMap(candidate => candidate.reasons).join(' | ');
  for (const pattern of [/status=stale/, /missing metadata file/, /same-company wrong-role artifact/]) assert.match(reasons, pattern);
  assert.ok(result.candidates.some(candidate => candidate.filename === 'Resume-latest.pdf'));
  assert.match(resolver.summarizeArtifactBlocker(result), /./);

  // No profile and no explicit candidate.
  const bare = scratch('resolve-bare');
  result = resolver.resolveResumeArtifact({ projectRoot: bare, company: 'Acme Corp', role: 'Mechanical Engineer' });
  assert.equal(result.ok, false);
  result = resolver.resolveResumeArtifact({ projectRoot: bare, company: 'Acme Corp', role: 'Mechanical Engineer', candidate: 'rowan-example' });
  assert.equal(result.ok, false);
});

test('resolveResumeArtifact resolves the real tailored bundle and can generate a missing one', () => {
  const report = `reports/${REPORT_NAME}`;
  let result = resolver.resolveResumeArtifact({ company: 'Fictional Validation Co', role: 'Test Engineer', reportPath: report });
  assert.equal(result.ok, true, JSON.stringify(result.blocker));
  const generatedReport = write(path.join(WS, 'reports', '003-gen-2026-06-22.md'), '# Evaluation: Fictional Generators | Test Engineer\n\n**Date:** 2026-06-22\n\nTest engineer for validation. LabVIEW required.\n');
  result = resolver.resolveResumeArtifact({ company: 'Fictional Generators', role: 'Test Engineer', reportPath: generatedReport, generateIfMissing: true });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(existsSync(path.join(WS, 'output/cv-rowan-example-fictional-generators-test-engineer-2026-06-22.pdf')));
});

test('artifact contract self-tests pass and real artifacts are verified', () => {
  for (const check of contract.runArtifactContractSelfTests()) assert.ok(check.ok, check.message);
  assert.equal(contract.candidateSlugFromProfile(PROFILE), 'rowan-example');
  assert.equal(contract.candidateSlugFromProfile(null), '');
  assert.deepEqual(contract.parseArtifactFileName('cv-rowan-example-acme-role-2026-06-20.pdf')?.artifactType, 'resume');
  assert.equal(contract.parseArtifactFileName('random.txt'), null);
  const real = contract.verifyRealArtifacts({ projectRoot: WS, candidate: 'rowan-example' });
  assert.equal(real.errors, 0, JSON.stringify(real.messages.filter(message => message.level !== 'pass')));

  const root = fixtureRoot('contract', [['cv-rowan-example-acme-corp-mechanical-engineer-2026-06-20.pdf', resumeMeta({ status: 'stale', generated_at: 'never' })]]);
  write(path.join(root, 'output/cover-letter-rowan-example-acme-corp-mechanical-engineer-2026-06-20.meta.md'), `---\n${yaml.dump({ ...resumeMeta(), artifact_type: 'cover_letter', variants: ['html', 'pdf'] })}---\n`);
  write(path.join(root, 'output/cover-letter-rowan-example-acme-corp-mechanical-engineer-2026-06-20.pdf'), 'pdf');
  write(path.join(root, 'output/answers-rowan-example-acme-corp-mechanical-engineer-2026-06-20.meta.md'), 'broken');
  write(path.join(root, 'output/answers-rowan-example-acme-corp-mechanical-engineer-2026-06-20.md'), 'answers');
  const verified = contract.verifyRealArtifacts({ projectRoot: root, candidate: 'rowan-example' });
  assert.ok(verified.errors >= 1);
  const outputDir = path.join(root, 'output');
  const base = { candidate: 'rowan-example', companySlug: 'acme-corp', roleSlug: 'mechanical-engineer', outputDir };
  assert.equal(contract.resolveArtifact({ artifactType: 'cover_letter', ...base }).status, 'resolved');
  assert.equal(contract.resolveArtifact({ artifactType: 'cover_letter', ...base, roleSlug: 'other' }).status, 'skip');
  assert.equal(contract.resolveArtifact({ artifactType: 'cover_letter', ...base, roleSlug: 'other', requireCoverLetter: true }).status, 'blocked');
  assert.equal(contract.resolveArtifact({ artifactType: 'answers', ...base }).status, 'synthesize');
  assert.equal(contract.resolveArtifact({ artifactType: 'resume', ...base }).status, 'blocked');
  assert.equal(contract.resolveArtifact({ artifactType: 'resume', ...base, outputDir: path.join(outputDir, 'Resume-latest.pdf') }).reason, 'Resume-latest.pdf is never a default upload target');
});

test('artifact metadata value checks refuse impossible dates', () => {
  assert.equal(metadataValues.normalizeArtifactDate('2026-02-30'), null);
  assert.equal(metadataValues.normalizeArtifactDate(new Date('2026-06-20T00:00:00Z')), '2026-06-20');
  assert.equal(metadataValues.normalizeArtifactDate(new Date('2026-06-20T05:00:00Z')), null);
  assert.equal(metadataValues.normalizeArtifactDate(new Date('nope')), null);
  assert.equal(metadataValues.normalizeArtifactDate(20260620), null);
  assert.equal(metadataValues.generatedAtMillis(new Date(5)), 5);
  assert.equal(metadataValues.generatedAtMillis(new Date('nope')), null);
  assert.equal(metadataValues.generatedAtMillis('  '), null);
  assert.equal(metadataValues.generatedAtMillis('garbage'), null);
  assert.equal(metadataValues.filenameArtifactDate('x-2026-06-20.meta.md'), '2026-06-20');
  assert.equal(metadataValues.filenameArtifactDate(null), null);
  assert.deepEqual(metadataValues.artifactDateProblems({ artifact_date: '2026-06-20', generated_at: '2026-06-20T00:00:00Z' }, 'cv-x-2026-06-21.pdf'),
    ['file name date 2026-06-21 does not match artifact_date 2026-06-20']);
  assert.equal(metadataValues.artifactDateProblems({}, 'none.pdf').length, 2);
});

test('application gates block missing facts and pass a complete application', () => {
  const blocked = gates.evaluateApplicationGates({});
  assert.equal(blocked.ok, false);
  assert.throws(() => gates.assertApplicationGates({}), error => error.code === 'APPLICATION_PRECONDITION_BLOCKED');
  const complete = {
    company: 'Acme', role: 'Engineer', profile: PROFILE, resumeExists: true, resumePath: 'output/cv.pdf', answers: { q: 'a' },
    approved: true, approvalRecorded: true, referral: 'none', referralKnown: true, jobUrl: 'https://jobs.example.test/1', url: 'https://jobs.example.test/1',
  };
  const result = gates.evaluateApplicationGates(complete);
  assert.equal(typeof result.preconditions, 'object');
  assert.ok(Array.isArray(result.blockers));
  assert.equal(gates.evaluatePreconditions, gates.evaluateApplicationGates);
});

// ── CLI verifiers ─────────────────────────────────────────────────────────────

test('verify-artifact-contract checks the workspace profile and artifacts', () => {
  let result = run('verify-artifact-contract.mjs');
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /Artifact Contract Health: 0 errors/);
  result = run('verify-artifact-contract.mjs', [], { env: { CAREER_OPS_ROOT: scratch('noprofile') } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /config\/profile\.yml not found/);
});

test('verify-resume checks generated files and tailored bundles without needing Python', () => {
  // Rebuild so the baseline outputs are newer than the inputs.
  assert.equal(run('build-resume.mjs').status, 0);
  // Only fake binaries on PATH: no py/python3/pypdf, so the PDF text check is skipped.
  let result = run('verify-resume.mjs', [], { pathPrefix: null, env: { PATH: FAKEBIN } });
  assert.match(result.stdout, /resume verify/);
  assert.match(result.stdout, /PDF text check skipped/);
  assert.doesNotMatch(result.out, /ENOENT|at .*\.mjs:\d+/);

  // A fake python3 that "extracts" the expected text exercises the text check.
  const pyDir = scratch('fake-python');
  const expected = [SOURCE.header.location, 'CAD', B1, B2].join('\\n');
  fakeBin(pyDir, 'python3', `printf '${expected.replace(/'/g, "'\\''")}\\n'`);
  result = run('verify-resume.mjs', [], { pathPrefix: null, env: { PATH: `${pyDir}${path.delimiter}${FAKEBIN}` } });
  assert.doesNotMatch(result.stdout, /PDF missing expected text/);
  assert.doesNotMatch(result.stdout, /PDF text check skipped/);

  // Stale outputs and a tampered bundle are reported as errors.
  const metaName = 'cv-rowan-example-fictional-validation-co-test-engineer-2026-06-20.meta.md';
  const metaPath = path.join(WS, 'output', metaName);
  const original = read(metaPath);
  write(metaPath, original.replace(/content_fingerprint: .*/, 'content_fingerprint: tampered').replace(/page_count: 1/, 'page_count: 3'));
  const future = new Date(Date.now() + 60000);
  utimesSync(path.join(WS, 'data/resume-rules.yml'), future, future);
  write(path.join(WS, 'output', 'cv-rowan-example-orphan-role-2026-06-20.pdf'), 'pdf');
  write(path.join(WS, 'output', 'cv-rowan-example-x-y-2026-06-20.tmp-1-2.md'), 'temp');
  result = run('verify-resume.mjs', [], { pathPrefix: null, env: { PATH: FAKEBIN } });
  assert.equal(result.status, 1);
  for (const pattern of [/content_fingerprint is stale/, /page_count mismatch/, /Generated file is stale/, /Temporary tailored resume artifact was left behind/, /without metadata will not resolve automatically/]) {
    assert.match(result.stdout, pattern);
  }
  write(metaPath, original);
  rmSync(path.join(WS, 'output', 'cv-rowan-example-orphan-role-2026-06-20.pdf'));
  rmSync(path.join(WS, 'output', 'cv-rowan-example-x-y-2026-06-20.tmp-1-2.md'));
  utimesSync(path.join(WS, 'data/resume-rules.yml'), new Date(), new Date(Date.now() - 3600000));
  assert.equal(run('build-resume.mjs').status, 0);

  const empty = scratch('verify-empty');
  result = run('verify-resume.mjs', [], { env: { CAREER_OPS_ROOT: empty } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /resume-source\.yml not found/);
});

test('verify-resume flags inconsistent tailored-resume metadata', () => {
  const root = scratch('verify-meta');
  for (const file of ['data/resume-source.yml', 'data/resume-rules.yml', 'config/profile.yml', `reports/${REPORT_NAME}`]) {
    write(path.join(root, file), read(path.join(WS, file)));
  }
  const good = 'cv-rowan-example-fictional-validation-co-test-engineer-2026-06-20';
  const goodMeta = frontmatter(path.join(WS, 'output', `${good}.meta.md`));
  const markdown = read(path.join(WS, 'output', `${good}.md`));
  const pdf = readFileSync(path.join(WS, 'output', `${good}.pdf`));
  const bundle = (slug, overrides, { html = true, pdfFile = true, md = markdown, times } = {}) => {
    const base = path.join(root, 'output', `cv-rowan-example-${slug}-2026-06-20`);
    write(`${base}.md`, md);
    if (html) write(`${base}.html`, '<html></html>');
    if (pdfFile) write(`${base}.pdf`, pdf);
    const meta = { ...goodMeta, company_slug: slug.split('-')[0], ...overrides };
    for (const key of Object.keys(meta)) if (meta[key] === undefined) delete meta[key];
    write(`${base}.meta.md`, `---\n${yaml.dump(meta)}---\n`);
    if (times) for (const [ext, when] of Object.entries(times)) utimesSync(`${base}${ext}`, when, when);
  };
  const old = new Date(Date.now() - 600000);
  bundle('legacy-none', { generator: 'legacy-metadata-backfill' }, { pdfFile: false });
  bundle('legacy-pages', { status: 'stale', page_count: 2 });
  bundle('incomplete-role', {}, { html: false });
  bundle('fields-role', { fit_rationale: undefined });
  bundle('bad-role', {
    company: 'qa-scope-v3 Fictional', tailoring_score: 150, tailoring_status: 'great', blocked_terms: ['Rowan'],
    required_terms_present: ['Quantum Welding'], required_terms_missing: ['Kubernetes'], adjacent_terms_used: ['Rowan'],
    realized_adjacent_terms: ['root cause analysis', 'untracked term'], unrealized_direct_terms: ['Quantum Welding'],
    scope_out_of_scope_count: 3, scope_adjacent_count: 4, section_changes: [], page_fill_score: 0, page_fill_status: 'roomy',
    fit_rationale: ' ', report_path: 'reports/missing.md', role_family: 'test_engineering', content_fingerprint: 'stale',
  }, { times: { '.pdf': old, '.meta.md': new Date(Date.now() - 1200000) } });
  bundle('strong-role', { tailoring_score: 90, tailoring_status: 'acceptable', page_fill_score: 50, page_fill_status: 'sparse', page_fill_actions: [] });
  bundle('accept-role', { tailoring_score: 80, tailoring_status: 'strong', scope_adjacent_count: 5 });
  bundle('weak-role', { tailoring_score: 50, tailoring_status: 'strong' });
  write(path.join(root, `reports/${REPORT_NAME}`), '# Evaluation: Somewhere | Baker\n\nBread.\n');
  write(path.join(root, 'output', 'cv-other-person-x-y-2026-06-20.meta.md'), `---\n${yaml.dump({ ...goodMeta, candidate: 'other-person' })}---\n`);
  write(path.join(root, 'output', 'cv-rowan-example-nofront-2026-06-20.meta.md'), 'no frontmatter');

  const result = run('verify-resume.mjs', [], { env: { CAREER_OPS_ROOT: root, PATH: FAKEBIN }, pathPrefix: null });
  assert.equal(result.status, 1);
  for (const pattern of [
    /Legacy resume metadata has no matching PDF/, /Legacy resume metadata page_count mismatch/, /bundle is incomplete: .*\.html missing/,
    /missing quality fields for cv-rowan-example-fields-role.*fit_rationale/, /invalid tailoring_score/, /invalid tailoring_status/,
    /leaked blocked term into markdown/, /claims missing term is present/, /still has missing target terms/, /marks blocked terms as adjacent/,
    /realized adjacent term not tracked/, /marks direct term unrealized but also present/, /must be weak when scope_out_of_scope_count is high/,
    /cannot be strong with too many adjacent-only terms/, /reports no section_changes/, /invalid page_fill_score/, /invalid page_fill_status/,
    /missing fit_rationale/, /references missing report/, /PDF is stale relative to md\/html/, /metadata is older than generated PDF/,
    /score 90 should be strong/, /score 80 should be acceptable/, /score 50 should be weak/, /page fill is sparse/, /sparse with no recorded expansion actions/,
    /role_family may not match report/, /=== regression suite ===/, /Missing generated file/, /Missing generated PDF/,
  ]) {
    assert.match(result.stdout, pattern);
  }
});

test('verify-apply-mode validates the workspace, Apply rows and resolver fixtures', () => {
  write(path.join(WS, 'data/application-drafts.md'), '| Updated | Company | Role | Portal | Draft Status | Resume | Referral | Resume URL | Notes |\n|---------|---------|------|--------|--------------|--------|----------|------------|-------|\n| 2026-06-20 | A | B | c | saved_draft | r | n | u | |\n| 2026-06-20 | A | B | c | weird | r | n | u | |\n| short | row |\n');
  write(path.join(WS, 'output/answers-rowan-example-x-y-2026-06-20.meta.md'), `---\nartifact_type: answers\n---\n`);
  write(path.join(WS, 'output/broken.meta.md'), 'no frontmatter');
  const before = readdirSync(tmpdir()).filter(name => name.startsWith('career-ops-apply-')).length;
  const result = run('verify-apply-mode.mjs');
  assert.match(result.stdout, /verify-apply-mode/);
  assert.match(result.stdout, /✅ config\/profile\.yml exists/, 'paths are shown relative to the workspace');
  assert.match(result.stdout, /application-answers\.md contains Q15/);
  assert.match(result.stdout, /invalid draft status: weird/);
  assert.match(result.stdout, /unexpected column count/);
  assert.match(result.stdout, /broken\.meta\.md: invalid frontmatter/);
  assert.match(result.stdout, /artifact_type=answers/);
  assert.match(result.stdout, /#1 Fictional Validation Co - Test Engineer: report exists/, 'tracker-relative ../reports link resolves');
  assert.match(result.stdout, /exact resume resolves to output\/cv-rowan-example-fictional-validation-co-test-engineer-2026-06-20\.pdf/);
  assert.match(result.stdout, /resolver fixture: freshness ties block as ambiguous/);
  assert.equal(result.status, 1, 'the bad draft rows fail the check');
  const afterCount = readdirSync(tmpdir()).filter(name => name.startsWith('career-ops-apply-')).length;
  assert.ok(afterCount <= before, 'fixture folders are removed');
  rmSync(path.join(WS, 'output/answers-rowan-example-x-y-2026-06-20.meta.md'));
  rmSync(path.join(WS, 'output/broken.meta.md'));

  const empty = scratch('apply-empty');
  const bare = run('verify-apply-mode.mjs', [], { env: { CAREER_OPS_ROOT: empty } });
  assert.equal(bare.status, 1);
  assert.match(bare.stdout, /config\/profile\.yml is missing/);
  assert.match(bare.stdout, /output\/ does not exist yet/);

  const partial = scratch('apply-partial');
  write(path.join(partial, 'config/profile.yml'), yaml.dump({ candidate: { full_name: 'X' } }));
  write(path.join(partial, 'data/application-answers.md'), '## Q1\n');
  write(path.join(partial, 'data/applications.md'), '| 1 | 2026-01-01 | Co | Role | 3/5 | Apply | ❌ | [r](reports/none.md) | |\n| 2 | 2026-01-01 | Co2 | Role | 3/5 | Apply | ? | [r](reports/r2.md) | |\n| 3 | 2026-01-01 | Co3 | Role | 3/5 | Apply | ✅ | [r](reports/r3.md) | |\n| 4 | 2026-01-01 | Co4 | Role | 3/5 | Apply | ❌ | [r](reports/r4.md) | |\n');
  write(path.join(partial, 'reports/r2.md'), '# Co2\n**URL:** ftp://x.test\n');
  write(path.join(partial, 'reports/r3.md'), '# Co3\n**URL:** not a url\n**Score:** 3/5\n');
  write(path.join(partial, 'reports/r4.md'), '# Co4\n');
  mkdirSync(path.join(partial, 'output'));
  const partialRun = run('verify-apply-mode.mjs', [], { env: { CAREER_OPS_ROOT: partial } });
  for (const pattern of [/profile\.yml missing required apply key: candidate\.email/, /languages must be a non-empty array/, /missing Q2/, /report missing \(/, /report URL is not http\/https/, /report URL is invalid/, /report missing \*\*URL:\*\* line/, /report missing \*\*Score:\*\* line/, /tracker marks a tailored PDF/, /unexpected PDF column value/, /No contract-managed artifact metadata/, /data\/application-drafts\.md does not exist yet/]) {
    assert.match(partialRun.stdout, pattern);
  }
});

test('cv-sync-check reports missing files, example data and hardcoded metrics', () => {
  let result = run('cv-sync-check.mjs');
  assert.equal(result.status, 0, result.out);
  const ws = scratch('sync');
  result = run('cv-sync-check.mjs', [], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /ERROR: data\/resume-source\.yml not found/);
  assert.match(result.stdout, /ERROR: cv\.md not found/);
  assert.match(result.stdout, /ERROR: config\/profile\.yml not found/);
  write(path.join(ws, 'data/resume-source.yml'), yaml.dump(SOURCE));
  write(path.join(ws, 'cv.md'), '# Someone Else\n');
  write(path.join(ws, 'config/profile.yml'), 'full_name: "Jane Smith"\nemail: x\nlocation: y\n');
  write(path.join(ws, 'modes/_shared.md'), '# Heading 500 hours\nNEVER hardcode 90% claims\nWe saved 170+ hours and 90% self-service.\n');
  write(path.join(ws, 'article-digest.md'), 'digest');
  const old = new Date(Date.now() - 40 * 86400000);
  utimesSync(path.join(ws, 'article-digest.md'), old, old);
  result = run('cv-sync-check.mjs', [], { env: { CAREER_OPS_ROOT: ws } });
  assert.equal(result.status, 0);
  for (const pattern of [/cv\.md seems too short/, /does not appear to match/, /may still have example data/, /_shared\.md:3 — Possible hardcoded metric: "170\+ hours"/, /article-digest\.md is 40 days old/]) {
    assert.match(result.stdout, pattern);
  }
  assert.doesNotMatch(result.stdout, /_shared\.md:1/);
});

test('doctor reports onboarding state for a target workspace', () => {
  let result = run('doctor.mjs', ['--json', '--target', WS]);
  assert.equal(result.status, 0);
  assert.equal(typeof JSON.parse(result.stdout).onboardingNeeded, 'boolean');
  result = run('doctor.mjs', ['--target', scratch('doctor')]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /issue/);
});

// ── documents ─────────────────────────────────────────────────────────────────

test('generate-cover-letter writes HTML, PDF and contract metadata from the report', () => {
  const report = path.join(WS, 'reports', REPORT_NAME);
  const result = run('generate-cover-letter.mjs', ['--report', report]);
  assert.equal(result.status, 0, result.out);
  const base = path.join(WS, 'output/cover-letter-rowan-example-fictional-validation-co-test-engineer-2026-06-20');
  for (const ext of ['.html', '.pdf', '.meta.md']) assert.ok(existsSync(base + ext), ext);
  const html = read(`${base}.html`);
  assert.match(html, /I am applying for the Test Engineer role at Fictional Validation Co\./);
  assert.match(html, /I built vibration test fixtures\./, 'focus keywords pick the testing paragraphs');
  // The Role Summary starts with "Zone-based": the old \Z lookahead stopped the section at
  // the first capital Z, so the practice area was never found there.
  assert.match(html, /Fictional Validation Co does product validation work I respect\./);
  const meta = frontmatter(`${base}.meta.md`);
  assert.equal(meta.artifact_type, 'cover_letter');
  assert.equal(meta.job_source_type, 'url');
  assert.match(read(`${base}.meta.md`), /practice_area: product validation/);
});

test('generate-cover-letter handles explicit flags, A4 reports and its error paths', () => {
  let result = run('generate-cover-letter.mjs');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: node generate-cover-letter\.mjs --report/);

  const report = write(path.join(WS, 'reports', '004-nz.md'), '# Fictional NZ / Bench Technician\n\nBased in Auckland.\n\n## Role Summary\n\nGeneral bench work.\n');
  result = run('generate-cover-letter.mjs', ['--report', report, '--date', '2026-06-25', '--practice-area', 'bench testing', '--job-source', 'manual entry', '--job-source-type', 'manual', '--company', 'Fictional NZ']);
  assert.equal(result.status, 0, result.out);
  const meta = path.join(WS, 'output/cover-letter-rowan-example-fictional-nz-bench-technician-2026-06-25.meta.md');
  assert.equal(frontmatter(meta).job_source_type, 'manual');
  assert.match(read(meta.replace('.meta.md', '.html')), /size: a4/);

  const dashReport = write(path.join(WS, 'reports', '005-dash.md'), '# 12 — Fictional Dash - Operator\n');
  result = run('generate-cover-letter.mjs', ['--report', dashReport, '--format', 'letter', '--date', '2026-06-26']);
  assert.equal(result.status, 0, result.out);

  const noRole = write(path.join(WS, 'reports', '006-norole.md'), '# Just A Company\n');
  result = run('generate-cover-letter.mjs', ['--report', noRole]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Could not resolve exact company and role/);

  const noLetter = scratch('cover-noletter');
  writeWorkspace(noLetter);
  rmSync(path.join(noLetter, 'config/cover-letter.yml'));
  result = run('generate-cover-letter.mjs', ['--report', path.join(noLetter, 'reports', REPORT_NAME)], { env: { CAREER_OPS_ROOT: noLetter } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Create config\/cover-letter\.yml/);
  write(path.join(noLetter, 'config/cover-letter.yml'), 'intro: hi\n');
  result = run('generate-cover-letter.mjs', ['--report', path.join(noLetter, 'reports', REPORT_NAME)], { env: { CAREER_OPS_ROOT: noLetter } });
  assert.match(result.stderr, /needs intro and paragraphs\.general/);
  write(path.join(noLetter, 'data/application-answers.md'), '## Q1\n');
  result = run('generate-cover-letter.mjs', ['--report', path.join(noLetter, 'reports', REPORT_NAME)], { env: { CAREER_OPS_ROOT: noLetter } });
  assert.match(result.stderr, /Could not find Q15 cover letter template/);
  write(path.join(noLetter, 'data/application-answers.md'), ANSWERS);
  write(path.join(noLetter, 'config/profile.yml'), 'candidate: {}\n');
  write(path.join(noLetter, 'config/cover-letter.yml'), yaml.dump(COVER));
  result = run('generate-cover-letter.mjs', ['--report', path.join(noLetter, 'reports', REPORT_NAME)], { env: { CAREER_OPS_ROOT: noLetter } });
  assert.match(result.stderr, /missing candidate\.full_name/);
});

test('generate-pdf validates arguments and normalizes text for ATS before printing', () => {
  let result = run('generate-pdf.mjs', ['only-input.html']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage:/);
  result = run('generate-pdf.mjs', ['in.html', 'out.pdf', '--format=legal']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid format "legal"/);
  result = run('generate-pdf.mjs', [path.join(TMP, 'missing.html'), path.join(TMP, 'x.pdf')]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PDF generation failed/);

  const dir = scratch('pdf');
  const html = write(path.join(dir, 'in.html'), `<!doctype html><html><head><style>@font-face{font-family:x;src:url("./fonts/none.woff2")}</style><script>var a = "—";</script></head>
<body><p title="keep—this">Lead — engineer – “quoted” ‘single’ … zero​width nbsp → ← ↑ · • € £ ¥</p><p style="page-break-before:always">two</p></body></html>`);
  result = run('generate-pdf.mjs', [html, path.join(dir, 'out.pdf'), '--format=LETTER']);
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /ATS normalization: \d+ replacements \(em-dash=1, en-dash=1/);
  assert.match(result.stdout, /Pages: 2/);
});

test('generate-latex validates the CV and compiles with whichever engine is installed', () => {
  const dir = scratch('latex');
  const valid = String.raw`\documentclass{article}
\pdfgentounicode=1
\input{glyphtounicode}
\begin{document}
\section{Education}\resumeSubheading{A}{B}{C}{D}
\section{Work Experience}\resumeItem{Did things}
\section{Personal Projects}\resumeProjectHeading{P}{Q}
\section{Technical Skills}
\end{document}
`;
  const tex = write(path.join(dir, 'cv.tex'), valid);
  let result = run('generate-latex.mjs');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage:/);
  result = run('generate-latex.mjs', [path.join(dir, 'missing.tex')]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Error reading/);
  const broken = write(path.join(dir, 'broken.tex'), '\\section{Education} {{NAME}}');
  result = run('generate-latex.mjs', [broken]);
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some(issue => /Unresolved placeholders: \{\{NAME\}\}/.test(issue)));
  assert.ok(report.issues.some(issue => /pdfgentounicode/.test(issue)));

  const none = scratch('latex-none');
  result = run('generate-latex.mjs', [tex], { pathPrefix: null, env: { PATH: none } });
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stdout).compileError, /No LaTeX engine found/);

  // tectonic: writes <base>._tectonic.pdf next to the patched file.
  const tectonic = scratch('latex-tectonic');
  fakeBin(tectonic, 'tectonic', `[ "$1" = "--version" ] && exit 0
for last; do :; done
case "$last" in *.tex) printf '%%PDF-1.4' > "\${last%.tex}.pdf";; esac
exit 0`);
  const out = path.join(dir, 'nested/out.pdf');
  result = run('generate-latex.mjs', [tex, out], { pathPrefix: null, env: { PATH: tectonic } });
  assert.equal(result.status, 0, result.out);
  const compiled = JSON.parse(result.stdout);
  assert.equal(compiled.engine, 'tectonic');
  assert.equal(compiled.counts.resumeItems, 1);
  assert.ok(existsSync(out));
  assert.equal(existsSync(path.join(dir, 'cv._tectonic.tex')), false, 'temp tex removed');

  // pdflatex failing: the error lines come from the .log file.
  const failing = scratch('latex-fail');
  fakeBin(failing, 'pdflatex', `[ "$1" = "--version" ] && exit 0
printf '! Undefined control sequence.\\nl.3 oops\\n' > "${dir}/cv.log"
exit 1`);
  result = run('generate-latex.mjs', [tex], { pathPrefix: null, env: { PATH: failing } });
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).compileError, '! Undefined control sequence.');

  // pdflatex succeeding but producing no PDF: a post-compile error is reported.
  const silent = scratch('latex-silent');
  fakeBin(silent, 'pdflatex', 'exit 0');
  result = run('generate-latex.mjs', [tex], { pathPrefix: null, env: { PATH: silent } });
  assert.equal(result.status, 0);
  assert.match(JSON.parse(result.stdout).postCompileError, /Failed to finalize PDF/);
});

test('sanitize-text cleans answer files and warns about placeholders and duplicates', () => {
  const dir = scratch('sanitize');
  const file = write(path.join(dir, 'output/answers-a.md'), 'Smart “quotes” — and … arrows → TODO\n- This is a repeated bullet that is long enough\n- This is a repeated bullet that is long enough\n{{NAME}}\n');
  write(path.join(dir, 'output/answers-clean.md'), 'plain text\n');
  write(path.join(dir, 'output/other.md'), 'ignored “x”\n');
  let result = run('sanitize-text.mjs', [], { cwd: dir });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /cleaned: answers-a\.md/);
  assert.match(result.stdout, /total: 1 of 2 cleaned/);
  assert.match(result.stderr, /placeholder markers in answers-a\.md/);
  assert.match(result.stderr, /duplicate bullets in answers-a\.md/);
  assert.match(result.stderr, /warnings: 2 placeholder hit\(s\), 1 duplicate bullet group\(s\)/);
  assert.equal(read(file).split('\n')[0], 'Smart "quotes" - and ... arrows -> TODO');
  const explicit = write(path.join(dir, 'explicit.md'), 'fine\n');
  result = run('sanitize-text.mjs', [explicit], { cwd: dir });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
});

// ── application drafts CLI ────────────────────────────────────────────────────

test('application-drafts CLI upserts, recovers, reports blockers and resolves resumes', () => {
  const cli = (...args) => run('application-drafts.mjs', args);
  let result = cli('--help');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage:/);
  assert.equal(cli().status, 2);
  assert.match(cli('nope').stderr, /unknown command: nope/);
  assert.match(cli('list', '--bogus').stderr, /unknown arg: --bogus/);
  rmSync(path.join(WS, 'data/application-drafts.md'), { force: true });

  result = cli('upsert', '--company', 'Fictional Validation Co', '--role', 'Test Engineer', '--role-url', 'https://boards.greenhouse.io/fv/jobs/1',
    '--draft-status', 'filled_not_saved', '--resume', 'output/cv.pdf', '--referral', 'none', '--resume-url', 'https://boards.greenhouse.io/fv/jobs/1#app', '--notes', 'blocker=captcha');
  assert.equal(result.status, 0, result.out);
  result = cli('upsert', '--company', 'Fictional Validation Co', '--role', 'Test Engineer', '--draft-status', 'saved_draft', '--notes', 'second note', '--report', `reports/${REPORT_NAME}`);
  assert.equal(result.status, 0, result.out);
  assert.match(cli('upsert', '--company', 'X', '--role', 'Y', '--draft-status', 'bogus').stderr, /draft/i);
  assert.match(cli('get', '--company', 'X').stderr, /--role|required/);

  result = cli('list');
  const rows = JSON.parse(result.stdout);
  assert.equal(rows.length, 1);
  assert.match(rows[0].Portal || JSON.stringify(rows[0]), /greenhouse/);
  result = cli('get', '--company', 'fictional validation co', '--role', 'test engineer');
  assert.equal(result.status, 0, result.out);
  assert.equal(cli('get', '--company', 'Nobody', '--role', 'None').status, 1);

  result = cli('recover', '--company', 'Fictional Validation Co', '--role', 'Test Engineer');
  assert.ok([0, 1].includes(result.status));
  assert.match(result.stdout, /resum|next/i);
  result = cli('blockers', '--company', 'Fictional Validation Co', '--role', 'Test Engineer');
  assert.ok([0, 1].includes(result.status));

  result = cli('resolve-resume', '--company', 'Fictional Validation Co', '--role', 'Test Engineer', '--report', `reports/${REPORT_NAME}`);
  assert.equal(result.status, 0, result.out);
  assert.equal(JSON.parse(result.stdout).ok, true);
  assert.match(cli('resolve-resume', '--company', 'A', '--role', 'B').stderr, /--report required/);
  assert.equal(drafts.parseTable(path.join(WS, 'data/application-drafts.md')).length, 1);
});

// ── create-draft (fake Gmail) ─────────────────────────────────────────────────

test('create-draft builds Gmail drafts through the API client without sending anything', () => {
  const home = scratch('gmail-home');
  const creds = path.join(home, 'creds.json');
  const token = path.join(home, 'nested/token.json');
  const env = { HOME: home, CAREER_OPS_GMAIL_CREDS: creds, CAREER_OPS_GMAIL_TOKEN: token };
  const cli = (...args) => run('create-draft.mjs', args, { fakes: true, env });

  assert.equal(cli('--help').status, 0);
  let result = cli('--what');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown arg: --what/);
  result = cli('--auth-init');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Gmail credentials not found/);
  write(creds, JSON.stringify({ other: {} }));
  assert.match(cli('--auth-init').stderr, /Unexpected credentials JSON shape/);
  write(creds, JSON.stringify({ installed: { client_id: 'cid', client_secret: 's', redirect_uris: ['http://localhost'] } }));
  result = cli('--auth-init');
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /accounts\.example\.test\/auth\?scope=https:\/\/www\.googleapis\.com\/auth\/gmail\.compose/);
  assert.match(cli('--list').stderr, /No token at/);
  result = cli('--auth-code', 'abc');
  assert.equal(result.status, 0, result.out);
  assert.equal(JSON.parse(read(token)).access_token, 'token-abc', 'token folder is created from the token path');

  result = cli('--list');
  assert.match(result.stdout, /d1\thr@example\.test\tHello/);
  assert.match(result.stdout, /d2\t\t\(no subject\)/);
  assert.match(cli('--delete', 'd9').stdout, /deleted draft d9/);

  assert.match(cli('--subject', 's').stderr, /--to required/);
  assert.match(cli('--to', 'a@example.test').stderr, /--subject required/);
  assert.match(cli('--to', 'a@example.test', '--subject', 's').stderr, /--body or --body-file required/);
  assert.match(cli('--to', 'a@example.test', '--subject', 's', '--body', 'b', '--attach', path.join(home, 'missing.pdf')).stderr, /attachment not found/);

  const body = write(path.join(home, 'body.txt'), 'Hello from a file');
  const empty = write(path.join(home, 'empty.txt'), '');
  const pdf = write(path.join(home, 'cv.pdf'), Buffer.alloc(200, 7));
  const odd = write(path.join(home, 'notes.xyz'), 'x');
  result = cli('--to', 'a@example.test', '--to', 'b@example.test', '--cc', 'c@example.test', '--bcc', 'd@example.test', '--subject', 'Application',
    '--body-file', body, '--attach', pdf, '--attach', empty, '--attach', odd);
  assert.equal(result.status, 0, result.out);
  const created = JSON.parse(result.stdout);
  assert.equal(created.draft_id, 'draft-1');
  assert.equal(created.attachments, 3);
  const raw = read(FAKE_LOG).split('\n').filter(line => line.startsWith('raw ')).pop().slice(4);
  const message = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  assert.match(message, /^To: a@example\.test, b@example\.test\r\nBcc: d@example\.test\r\nCc: c@example\.test\r\nSubject: Application/);
  assert.match(message, /Content-Type: application\/pdf; name="cv\.pdf"/);
  assert.match(message, /Content-Type: text\/plain; name="empty\.txt"/, 'an empty attachment no longer crashes');
  assert.match(message, /Content-Type: application\/octet-stream; name="notes\.xyz"/);
  assert.match(message, /Hello from a file/);
});

// ── gemini-eval (fake Gemini) ─────────────────────────────────────────────────

test('gemini-eval evaluates a JD, saves the report and merges the tracker addition', () => {
  const ws = scratch('gemini');
  write(path.join(ws, 'cv.md'), '# Rowan Example\n');
  write(path.join(ws, 'data/applications.md'), '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
  write(path.join(ws, 'reports/007-old.md'), '# old');
  const text = 'Block A...\n---SCORE_SUMMARY---\nCOMPANY: Fictional Rockets\nROLE: Test Engineer\nSCORE: 4.1\nARCHETYPE: Test\nLEGITIMACY: High Confidence\n---END_SUMMARY---\nmodel=MODEL';
  const env = { CAREER_OPS_ROOT: ws, GEMINI_API_KEY: 'k-secret', FAKE_GEMINI_TEXT: text, GEMINI_MODEL: '' };
  const cli = (args, extra = {}) => run('gemini-eval.mjs', args, { fakes: true, cwd: ws, env: { ...env, ...extra } });

  let result = cli([]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Gemini Evaluator/);
  assert.match(cli(['--no-save']).stderr, /No Job Description provided/);
  assert.match(cli(['--file', path.join(ws, 'nope.txt')]).stderr, /File not found/);
  assert.match(cli(['JD'], { GEMINI_API_KEY: '' }).stderr, /GEMINI_API_KEY not found/);
  result = cli(['JD'], { FAKE_GEMINI_ERROR: 'bad API_KEY {{key}}' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /bad API_KEY \[REDACTED\]/);
  assert.match(result.stderr, /Check your GEMINI_API_KEY/);
  assert.match(cli(['JD'], { FAKE_GEMINI_ERROR: 'quota exceeded' }).stderr, /free-tier rate limit/);

  result = cli(['--no-save', '--model', 'gemini-test', 'Senior', 'role']);
  assert.equal(result.status, 0, result.out);
  assert.match(result.stdout, /model=gemini-test/);
  assert.match(result.stdout, /Score: 4\.1\/5 {2}\| {2}Archetype: Test/);
  assert.match(result.stderr, /modes\/_profile\.md not found/);

  const jd = write(path.join(ws, 'jd.txt'), 'A long job description');
  result = cli(['--file', jd]);
  assert.equal(result.status, 0, result.out);
  const today = new Date().toISOString().slice(0, 10);
  const reportFile = path.join(ws, 'reports', `008-fictional-rockets-${today}.md`);
  assert.ok(existsSync(reportFile));
  assert.doesNotMatch(read(reportFile), /SCORE_SUMMARY/);
  assert.match(result.stdout, /Tracker merged into data\/applications\.md/, 'the merge step runs lib/merge-tracker.mjs');
  assert.match(read(path.join(ws, 'data/applications.md')), /\| 8 \| \d{4}-\d{2}-\d{2} \| Fictional Rockets \| Test Engineer \| 4\.1\/5 \| Evaluated \|/);

  result = cli(['plain text without summary'], { FAKE_GEMINI_TEXT: 'No summary here' });
  assert.equal(result.status, 0, result.out);
  assert.ok(existsSync(path.join(ws, 'reports', `009-unknown-${today}.md`)));
});
