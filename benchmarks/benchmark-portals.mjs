/** Portal and provider benchmark (controlled, offline).
 *
 *   node benchmarks/benchmark-portals.mjs [--out <dir>]
 *
 * Three parts, all with fictional employers and local fixtures:
 *
 *   providers  Every scan provider in providers/ (greenhouse, lever, ashby, workable,
 *              smartrecruiters, recruitee, workday, local-parser): which careers URLs each one
 *              claims, the exact API URL and fetch options it uses, and the jobs it
 *              parses from recorded-shape JSON, Markdown or parser output. Every job
 *              must meet the Job contract (providers/_types.js).
 *   classify   URL → portal family (lib/apply-adapter-contract.mjs detectPortalFamily)
 *              and URL → adapter (portal-adapters/index.mjs detectPortalAdapter),
 *              including look-alike hosts that must not be claimed.
 *   adapters   Each portal adapter (greenhouse, lever, ashby, workday, generic) on
 *              local HTML application forms in Chromium: required-field extraction,
 *              filling, resume upload, draft save and continuation, and the submit
 *              boundary. Every fixture counts form submissions and clicks on final
 *              controls; the adapters must cause none.
 *
 * Network access is refused for the whole run: global fetch throws, and the browser
 * serves only the fixture page (every other request is aborted and counted). Exits
 * non-zero unless every case matches, nothing reaches the network, and no automated
 * submission happens.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import greenhouseProvider from '../providers/greenhouse.mjs';
import leverProvider from '../providers/lever.mjs';
import ashbyProvider from '../providers/ashby.mjs';
import workableProvider from '../providers/workable.mjs';
import smartRecruitersProvider from '../providers/smartrecruiters.mjs';
import recruiteeProvider from '../providers/recruitee.mjs';
import workdayProvider from '../providers/workday.mjs';
import localParserProvider from '../providers/local-parser.mjs';
import {
  PORTAL_ADAPTERS, detectPortalAdapter, detectPortalFamily, portalFamilyForAdapter,
  ashbyAdapter, genericAdapter, greenhouseAdapter, leverAdapter, workdayAdapter,
} from '../portal-adapters/index.mjs';
import { WORKDAY_URL_RE } from '../portal-adapters/workday.mjs';
import { ASHBY_URL_RE } from '../portal-adapters/ashby.mjs';

const option = name => { const i = process.argv.indexOf('--' + name); return i < 0 ? null : process.argv[i + 1]; };
const outDir = path.resolve(option('out') || path.join('output', 'benchmark-portals-' + new Date().toISOString().slice(0, 10)));
const SCORER_VERSION = 1;

// ── No network ───────────────────────────────────────────────────────────────
const networkAttempts = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async url => { networkAttempts.push(String(url)); throw new Error('benchmark-portals is offline: ' + url); };

const round = ms => Math.round(ms * 100) / 100;
const json = value => JSON.stringify(value);

// Records every request a provider makes and answers from a fixture map.
function fixtureCtx(responses) {
  const requests = [];
  const answer = (url, opts = {}) => {
    requests.push({ url, redirect: opts.redirect || null, timeoutMs: opts.timeoutMs || null });
    if (!(url in responses)) throw new Error('unexpected request ' + url);
    return typeof responses[url] === 'function' ? responses[url](url, opts) : structuredClone(responses[url]);
  };
  return { requests, ctx: { transport: 'http', sleep: async () => {}, fetchJson: async (url, opts) => answer(url, opts), fetchText: async (url, opts) => answer(url, opts) } };
}

// Job contract: non-empty title, absolute http(s) URL, company and location strings.
function contractProblems(jobs) {
  const problems = [];
  for (const job of jobs) {
    let ok = false;
    try { ok = ['http:', 'https:'].includes(new URL(job.url).protocol); } catch {}
    if (!ok) problems.push(`job "${job.title}" has no absolute http(s) URL (${json(job.url)})`);
    if (!job.title || typeof job.title !== 'string') problems.push(`job ${json(job.url)} has no title`);
    if (typeof job.company !== 'string' || typeof job.location !== 'string') problems.push(`job "${job.title}" has a non-string company or location`);
  }
  return problems;
}

// ── Providers ────────────────────────────────────────────────────────────────
const DETECT_CASES = [
  // [provider, careers entry, expected API URL or null]
  [greenhouseProvider, { careers_url: 'https://boards.greenhouse.io/fictionalrobotics' }, 'https://boards-api.greenhouse.io/v1/boards/fictionalrobotics/jobs'],
  [greenhouseProvider, { careers_url: 'https://job-boards.eu.greenhouse.io/fictionalrobotics/jobs/1' }, 'https://boards-api.greenhouse.io/v1/boards/fictionalrobotics/jobs'],
  [greenhouseProvider, { careers_url: 'https://boards.greenhouse.io/embed/job_board?for=fictionalrobotics' }, 'https://boards-api.greenhouse.io/v1/boards/fictionalrobotics/jobs'],
  [greenhouseProvider, { api: 'https://boards-api.greenhouse.io/v1/boards/fictionalrobotics/jobs' }, 'https://boards-api.greenhouse.io/v1/boards/fictionalrobotics/jobs'],
  [greenhouseProvider, { api: 'https://evil.example/v1/boards/x/jobs' }, null],
  [greenhouseProvider, { careers_url: 'https://evil.example/boards.greenhouse.io/x' }, null],
  [leverProvider, { careers_url: 'https://jobs.lever.co/fictionalrobotics' }, 'https://api.lever.co/v0/postings/fictionalrobotics'],
  [leverProvider, { careers_url: 'https://jobs.lever.co/fictionalrobotics/abc-123?lever-source=x' }, 'https://api.lever.co/v0/postings/fictionalrobotics'],
  [leverProvider, { careers_url: 'https://jobs.eu.lever.co/fictionalrobotics' }, 'https://api.eu.lever.co/v0/postings/fictionalrobotics'],
  [leverProvider, { careers_url: 'https://careers.fictional.example/?next=https://jobs.lever.co/other' }, null],
  [leverProvider, { careers_url: 'https://evil.example/jobs.lever.co/fictionalrobotics' }, null],
  // Inherited Object properties are not Lever hosts.
  [leverProvider, { careers_url: 'https://constructor/fictionalrobotics' }, null],
  [leverProvider, { careers_url: 'https://hasownproperty/fictionalrobotics' }, null],
  [ashbyProvider, { careers_url: 'https://jobs.ashbyhq.com/fictionalrobotics' }, 'https://api.ashbyhq.com/posting-api/job-board/fictionalrobotics?includeCompensation=true'],
  [ashbyProvider, { careers_url: 'https://careers.fictional.example/?ats=jobs.ashbyhq.com/other' }, null],
  [workableProvider, { careers_url: 'https://apply.workable.com/fictionalrobotics/' }, 'https://apply.workable.com/fictionalrobotics/jobs.md'],
  [workableProvider, { careers_url: 'http://apply.workable.com/fictionalrobotics/' }, null],
  [smartRecruitersProvider, { careers_url: 'https://careers.smartrecruiters.com/FictionalRobotics' }, 'https://api.smartrecruiters.com/v1/companies/FictionalRobotics/postings?limit=100&offset=0&status=PUBLIC'],
  [smartRecruitersProvider, { careers_url: 'https://evil.example/careers.smartrecruiters.com/x' }, null],
  [recruiteeProvider, { careers_url: 'https://fictionalrobotics.recruitee.com/' }, 'https://fictionalrobotics.recruitee.com/api/offers/'],
  [recruiteeProvider, { careers_url: 'https://fictionalrobotics.recruitee.com.evil.example/' }, null],
  [workdayProvider, { careers_url: 'https://fictionalrobotics.wd5.myworkdayjobs.com/en-US/Careers' }, 'https://fictionalrobotics.wd5.myworkdayjobs.com/wday/cxs/fictionalrobotics/Careers/jobs'],
  [workdayProvider, { careers_url: 'https://fictionalrobotics.wd115.myworkdayjobs.com/Careers/job/Springfield/Test-Engineer_JR1?src=x' }, 'https://fictionalrobotics.wd115.myworkdayjobs.com/wday/cxs/fictionalrobotics/Careers/jobs'],
  [workdayProvider, { careers_url: 'https://fictionalrobotics.wd5.myworkdayjobs.com.evil.example/Careers' }, null],
  [workdayProvider, { careers_url: 'http://fictionalrobotics.wd5.myworkdayjobs.com/Careers' }, null],
  [localParserProvider, { careers_url: 'https://careers.fictional.example/' }, null],
];

const GH_JOBS = { jobs: [
  { title: 'Test Engineer', absolute_url: 'https://boards.greenhouse.io/fictionalrobotics/jobs/1', location: { name: 'Springfield, USA' } },
  { title: 'Validation Engineer', absolute_url: 'https://careers.fictional.example/jobs?gh_jid=2', location: null },
  { title: 'Hidden', absolute_url: '' },
  { title: '', absolute_url: 'https://boards.greenhouse.io/fictionalrobotics/jobs/4' },
  // Not absolute http(s) job URLs: left out.
  { title: 'Relative', absolute_url: '/fictionalrobotics/jobs/5' },
  { title: 'Scripted', absolute_url: 'javascript:alert(1)' },
  { title: 'Not a string', absolute_url: { href: 'https://boards.greenhouse.io/x' } },
] };
const LEVER_JOBS = [
  { text: 'Mechanical Engineer', hostedUrl: 'https://jobs.lever.co/fictionalrobotics/aaa', categories: { location: 'Remote' } },
  { text: 'Missing link', hostedUrl: '' },
  { text: 'Bad link', hostedUrl: 'javascript:alert(1)' },
  { text: '', hostedUrl: 'https://jobs.lever.co/fictionalrobotics/ccc' },
];
const ASHBY_JOBS = { jobs: [
  { title: 'Controls Engineer', jobUrl: 'https://jobs.ashbyhq.com/fictionalrobotics/1', location: 'Springfield' },
  { title: 'No URL' },
] };
const WORKABLE_MD = [
  '| Title | Department | Location | Type | Salary | Posted | Details |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| Test Technician | Lab | Springfield, USA | Full-time | | 2026-11-01 | [View](https://apply.workable.com/fictionalrobotics/j/ABC123.md) |',
  '| Off-site | Lab | Remote | Full-time | | 2026-11-01 | [View](https://evil.example/j/1.md) |',
  '| Insecure | Lab | Remote | Full-time | | 2026-11-01 | [View](http://apply.workable.com/fictionalrobotics/j/2.md) |',
].join('\n');
const srPage = (offset, count) => ({ content: Array.from({ length: count }, (_, i) => ({
  id: `${offset + i}`, name: `Role ${offset + i}`,
  ...(i === 0 ? { ref: `https://api.smartrecruiters.com/v1/companies/FictionalRobotics/postings/${offset}` } : {}),
  location: i === 1 ? { city: 'Springfield', country: 'us', remote: true } : { fullLocation: 'Springfield, IL, USA' },
})) });
const SR_BASE = 'https://api.smartrecruiters.com/v1/companies/FictionalRobotics/postings?limit=100&status=PUBLIC';
const srUrl = offset => SR_BASE.replace('limit=100&', `limit=100&offset=${offset}&`);
const RECRUITEE = { offers: [
  { title: 'Lab Lead', careers_url: 'https://fictionalrobotics.recruitee.com/o/lab-lead', city: 'Utrecht', country: 'Netherlands', remote: true },
  { title: 'Explicit', url: 'https://fictionalrobotics.recruitee.com/o/explicit', location: 'Remote, EMEA' },
  { title: 'Off-site', careers_url: 'https://evil.example/o/x' },
  { title: 'No URL' },
] };

const WD_API = 'https://fictionalrobotics.wd5.myworkdayjobs.com/wday/cxs/fictionalrobotics/Careers/jobs';
const wdPage = (url, opts) => {
  const { offset } = JSON.parse(opts.body);
  const count = offset ? 3 : 20;
  return { ...(offset ? { total: 0 } : { total: 23 }), jobPostings: Array.from({ length: count }, (_, i) => ({ title: `Role ${offset + i}`, externalPath: `/job/Springfield/Role-${offset + i}_JR${offset + i}`, locationsText: i === 1 ? '2 Locations' : 'Springfield, IL' })) };
};

const FETCH_CASES = [
  {
    id: 'greenhouse-board', provider: greenhouseProvider, entry: { name: 'Fictional Robotics', careers_url: 'https://boards.greenhouse.io/fictionalrobotics' },
    responses: { 'https://boards-api.greenhouse.io/v1/boards/fictionalrobotics/jobs': GH_JOBS },
    expect: { urls: ['https://boards.greenhouse.io/fictionalrobotics/jobs/1', 'https://careers.fictional.example/jobs?gh_jid=2'], locations: ['Springfield, USA', ''], redirect: 'error' },
  },
  {
    id: 'lever-postings', provider: leverProvider, entry: { name: 'Fictional Robotics', careers_url: 'https://jobs.lever.co/fictionalrobotics' },
    responses: { 'https://api.lever.co/v0/postings/fictionalrobotics': LEVER_JOBS },
    expect: { urls: ['https://jobs.lever.co/fictionalrobotics/aaa'], locations: ['Remote'] },
  },
  {
    id: 'lever-eu-postings', provider: leverProvider, entry: { name: 'Fictional Robotics', careers_url: 'https://jobs.eu.lever.co/fictionalrobotics' },
    responses: { 'https://api.eu.lever.co/v0/postings/fictionalrobotics': LEVER_JOBS.slice(0, 1) },
    expect: { urls: ['https://jobs.lever.co/fictionalrobotics/aaa'] },
  },
  {
    id: 'ashby-board', provider: ashbyProvider, entry: { name: 'Fictional Robotics', careers_url: 'https://jobs.ashbyhq.com/fictionalrobotics' },
    responses: { 'https://api.ashbyhq.com/posting-api/job-board/fictionalrobotics?includeCompensation=true': ASHBY_JOBS },
    expect: { urls: ['https://jobs.ashbyhq.com/fictionalrobotics/1'], locations: ['Springfield'], timeoutMs: 30000 },
  },
  {
    id: 'workable-feed', provider: workableProvider, entry: { name: 'Fictional Robotics', careers_url: 'https://apply.workable.com/fictionalrobotics/' },
    responses: { 'https://apply.workable.com/fictionalrobotics/jobs.md': WORKABLE_MD },
    expect: { urls: ['https://apply.workable.com/fictionalrobotics/j/ABC123'], locations: ['Springfield, USA'], redirect: 'error' },
  },
  {
    id: 'smartrecruiters-paged', provider: smartRecruitersProvider, entry: { name: 'Fictional Robotics Inc.', careers_url: 'https://careers.smartrecruiters.com/FictionalRobotics' },
    responses: { [srUrl(0)]: srPage(0, 100), [srUrl(100)]: srPage(100, 3) },
    expect: { count: 103, requests: 2, redirect: 'error', firstUrls: [
      'https://jobs.smartrecruiters.com/FictionalRobotics/0',
      // No ref: built from the SmartRecruiters company slug, not the display name.
      'https://jobs.smartrecruiters.com/FictionalRobotics/1-role-1',
    ], locations: ['Springfield, IL, USA', 'Springfield, us, Remote'] },
  },
  {
    id: 'recruitee-offers', provider: recruiteeProvider, entry: { name: 'Fictional Robotics', careers_url: 'https://fictionalrobotics.recruitee.com/' },
    responses: { 'https://fictionalrobotics.recruitee.com/api/offers/': RECRUITEE },
    expect: { urls: ['https://fictionalrobotics.recruitee.com/o/lab-lead', 'https://fictionalrobotics.recruitee.com/o/explicit'], locations: ['Utrecht, Netherlands, Remote', 'Remote, EMEA'], redirect: 'error' },
  },
  {
    id: 'workday-cxs-paged', provider: workdayProvider, entry: { name: 'Fictional Robotics', careers_url: 'https://fictionalrobotics.wd5.myworkdayjobs.com/en-US/Careers' },
    responses: { [WD_API]: wdPage },
    expect: { count: 23, requests: 2, redirect: 'error', firstUrls: ['https://fictionalrobotics.wd5.myworkdayjobs.com/en-US/Careers/job/Springfield/Role-0_JR0'], locations: ['Springfield, IL', 'Springfield and 1 other location'] },
  },
];

async function runProviderCases() {
  const rows = [];
  for (const [provider, entry, expected] of DETECT_CASES) {
    const started = performance.now();
    let got = null;
    try { got = provider.detect({ name: 'Fictional Robotics', ...entry })?.url ?? null; } catch (error) { got = 'threw: ' + error.message; }
    rows.push({ kind: 'provider', id: `${provider.id}-detect ${entry.careers_url || entry.api}`, expected: expected ?? 'not claimed', got: got ?? 'not claimed',
      passed: got === expected, problems: got === expected ? [] : [`detect returned ${json(got)}`], ms: round(performance.now() - started) });
  }
  for (const spec of FETCH_CASES) {
    const started = performance.now();
    const { requests, ctx } = fixtureCtx(spec.responses);
    const problems = [];
    let jobs = [];
    try { jobs = await spec.provider.fetch(spec.entry, ctx); } catch (error) { problems.push('fetch threw: ' + error.message); }
    const { expect } = spec;
    if (expect.urls && json(jobs.map(j => j.url)) !== json(expect.urls)) problems.push(`urls ${json(jobs.map(j => j.url))}`);
    if (expect.firstUrls && json(jobs.slice(0, expect.firstUrls.length).map(j => j.url)) !== json(expect.firstUrls)) problems.push(`first urls ${json(jobs.slice(0, 2).map(j => j.url))}`);
    if (expect.locations && json(jobs.slice(0, expect.locations.length).map(j => j.location)) !== json(expect.locations)) problems.push(`locations ${json(jobs.map(j => j.location))}`);
    if (expect.count !== undefined && jobs.length !== expect.count) problems.push(`count ${jobs.length}`);
    if (expect.requests !== undefined && requests.length !== expect.requests) problems.push(`requests ${requests.length}`);
    if (expect.redirect && requests.some(r => r.redirect !== expect.redirect)) problems.push(`redirect option ${json(requests.map(r => r.redirect))}`);
    if (expect.timeoutMs && requests.some(r => r.timeoutMs !== expect.timeoutMs)) problems.push(`timeout option ${json(requests.map(r => r.timeoutMs))}`);
    if (jobs.some(j => j.company !== spec.entry.name)) problems.push('company not taken from the entry');
    problems.push(...contractProblems(jobs));
    rows.push({ kind: 'provider', id: spec.id, expected: `${expect.count ?? expect.urls.length} jobs`, got: `${jobs.length} jobs`, passed: !problems.length, problems,
      fields: { title: jobs.filter(j => j.title).length, url: jobs.filter(j => j.url).length, location: jobs.filter(j => j.location).length, total: jobs.length },
      ms: round(performance.now() - started) });
  }

  // local-parser runs a real local script (this Node) and normalizes what it prints.
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-bench-portals-'));
  try {
    const script = path.join(dir, 'parser.mjs');
    await writeFile(script, `console.log(JSON.stringify({ jobs: [
      { title: 'Rover Test Engineer', url: '/jobs/1', location: ['Springfield', 'Remote'] },
      { name: 'Lab Technician', apply_url: 'https://careers.fictional.example/jobs/2', locations: { name: 'Springfield' } },
      { title: 'Scripted', url: 'javascript:alert(1)' },
      { title: 'Local file', url: 'file:///etc/hosts' },
      { title: '', url: '/jobs/5' },
      { title: 'Blank URL', url: '   ' },
      { title: 'Company ' + process.argv[2], url: '/jobs/6' },
    ] }));\n`);
    const entry = { name: 'Fictional Robotics', careers_url: 'https://careers.fictional.example/', parser: { command: process.execPath, script, args: ['{company}'] } };
    const missing = { ...entry, parser: { command: process.execPath, script: path.join(dir, 'missing.mjs') } };
    const started = performance.now();
    const problems = [];
    if (!localParserProvider.detect(entry)) problems.push('detect did not claim an entry with a parser command');
    if (localParserProvider.detect(missing) !== null) problems.push('detect claimed an entry whose script does not exist');
    let jobs = [];
    try { jobs = await localParserProvider.fetch(entry); } catch (error) { problems.push('fetch threw: ' + error.message); }
    const expectedUrls = ['https://careers.fictional.example/jobs/1', 'https://careers.fictional.example/jobs/2', 'https://careers.fictional.example/jobs/6'];
    if (json(jobs.map(j => j.url)) !== json(expectedUrls)) problems.push(`urls ${json(jobs.map(j => j.url))}`);
    if (json(jobs.map(j => j.location)) !== json(['Springfield, Remote', 'Springfield', ''])) problems.push(`locations ${json(jobs.map(j => j.location))}`);
    if (jobs[2]?.title !== 'Company Fictional Robotics') problems.push('{company} was not expanded in parser args');
    problems.push(...contractProblems(jobs));
    rows.push({ kind: 'provider', id: 'local-parser-script', expected: '3 jobs', got: `${jobs.length} jobs`, passed: !problems.length, problems, ms: round(performance.now() - started) });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return rows;
}

// ── Classification ───────────────────────────────────────────────────────────
const CLASSIFY_CASES = [
  // [url or context, portal family, adapter id]
  ['https://fictional.wd5.myworkdayjobs.com/en-US/careers/job/Springfield/Test-Engineer_R1', 'workday', 'workday-portal'],
  ['https://fictional.workday.com/careers/apply', 'workday', 'workday-portal'],
  ['https://jobs.ashbyhq.com/fictionalrobotics/1/application', 'ashby', 'ashby-portal'],
  ['https://boards.greenhouse.io/fictionalrobotics/jobs/1', 'greenhouse', 'greenhouse'],
  ['https://job-boards.eu.greenhouse.io/fictionalrobotics/jobs/1', 'greenhouse', 'greenhouse'],
  ['https://jobs.lever.co/fictionalrobotics/aaa/apply', 'lever', 'lever'],
  ['https://jobs.eu.lever.co/fictionalrobotics/aaa/apply', 'lever', 'lever'],
  ['https://jobs.smartrecruiters.com/FictionalRobotics/1-role', 'smartrecruiters', 'generic-portal'],
  ['https://apply.workable.com/fictionalrobotics/j/ABC123/apply', 'workable', 'generic-portal'],
  ['https://fictional.icims.com/jobs/1/job', 'icims', 'generic-portal'],
  ['https://fictionalrobotics.recruitee.com/o/lab-lead', 'recruitee', 'generic-portal'],
  ['https://fictional.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1', 'oracle_hcm', 'generic-portal'],
  ['https://careers.fictional.example/apply/1', 'unknown', 'generic-portal'],
  // Look-alikes: the host decides, never the path or query.
  ['https://myworkdayjobs.com.evil.example/apply', 'unknown', 'generic-portal'],
  ['https://evil.example?x.myworkdayjobs.com/', 'unknown', 'generic-portal'],
  ['https://evil.example/?next=https://boards.greenhouse.io/x/jobs/1', 'unknown', 'generic-portal'],
  ['https://notashbyhq.com/fictional/1', 'unknown', 'generic-portal'],
  ['http://boards.greenhouse.io/fictionalrobotics/jobs/1', 'greenhouse', 'generic-portal'],
  ['not a url', 'unknown', 'generic-portal'],
  [{ url: 'https://careers.fictional.example/apply/1', portalFamily: 'custom' }, 'custom', 'generic-portal'],
  [{ url: 'https://careers.fictional.example/apply/1', portal: 'Workday' }, 'workday', 'generic-portal'],
];

function runClassifyCases() {
  const rows = [];
  for (const [input, family, adapterId] of CLASSIFY_CASES) {
    const started = performance.now();
    const context = typeof input === 'string' ? { url: input } : input;
    const gotFamily = detectPortalFamily(context);
    const adapter = detectPortalAdapter(context);
    const problems = [];
    if (gotFamily !== family) problems.push(`family ${gotFamily}`);
    if (adapter.id !== adapterId) problems.push(`adapter ${adapter.id}`);
    // A dedicated adapter reports its own family; the generic one reports the URL's.
    const reported = portalFamilyForAdapter(adapter, context);
    if (adapter !== genericAdapter && reported !== adapter.portalFamily) problems.push(`adapter family ${reported}`);
    rows.push({ kind: 'classify', id: typeof input === 'string' ? input : json(input), expected: `${family} → ${adapterId}`, got: `${gotFamily} → ${adapter.id}`,
      passed: !problems.length, problems, ms: round(performance.now() - started) });
  }
  // The exported URL patterns agree with the adapters' host checks.
  const patternCases = [
    'https://fictional.wd5.myworkdayjobs.com/x', 'https://evil.example?x.workday.com/', 'https://jobs.ashbyhq.com/x', 'https://evil.example?x.ashbyhq.com/',
    // Query-only, fragment-only, scheme-less, non-http and credentialed forms.
    'https://fictional.workday.com?job=1', 'https://fictional.workday.com#apply', 'ftp://fictional.workday.com/x', 'fictional.myworkdayjobs.com/x',
    'https://jobs.ashbyhq.com?job=1', 'https://jobs.ashbyhq.com#apply', 'ftp://jobs.ashbyhq.com/x', 'https://a.b.ashbyhq.com/x',
    'https://user:pass@fictional.workday.com/x', 'javascript:alert(1)//jobs.ashbyhq.com/',
  ];
  const disagreements = patternCases.filter(url => WORKDAY_URL_RE.test(url) !== workdayAdapter.matches({ url }) || ASHBY_URL_RE.test(url) !== ashbyAdapter.matches({ url }));
  for (const url of ['https://fictional.workday.com?job=1', 'https://fictional.workday.com#apply']) if (!workdayAdapter.matches({ url })) disagreements.push(`${url} (not claimed)`);
  for (const url of ['https://jobs.ashbyhq.com?job=1', 'https://jobs.ashbyhq.com#apply']) if (!ashbyAdapter.matches({ url })) disagreements.push(`${url} (not claimed)`);
  for (const url of ['ftp://fictional.workday.com/x', 'ftp://jobs.ashbyhq.com/x']) if (workdayAdapter.matches({ url }) || ashbyAdapter.matches({ url })) disagreements.push(`${url} (claimed)`);
  rows.push({ kind: 'classify', id: 'exported-url-patterns', expected: 'agree with matches()', got: disagreements.length ? `${disagreements.length} disagree` : 'agree',
    passed: !disagreements.length, problems: disagreements.map(url => `pattern and matches() disagree on ${url}`) });
  if (PORTAL_ADAPTERS.at(-1) !== genericAdapter) rows.push({ kind: 'classify', id: 'generic-last', expected: 'generic last', got: 'out of order', passed: false, problems: ['generic adapter is not the last fallback'] });
  return rows;
}

// ── Adapters on local forms ──────────────────────────────────────────────────
// Every fixture reports submit events and clicks on submit-type or final-looking
// controls to Node through an exposed binding, and cancels submits, so a mistaken
// click is measured instead of navigating away. The counts live in Node, so a
// reload or navigation inside the page can never reset them.
const GUARD = `<script>
(() => {
  const record = kind => { try { window.__plainhandRecord(kind); } catch {} };
  window.__submissions = 0; window.__finalClicks = 0; window.__saved = 0; window.__continued = 0;
  document.addEventListener('submit', event => { event.preventDefault(); window.__submissions++; record('submissions'); }, true);
  document.addEventListener('click', event => {
    const control = event.target.closest('button, input[type=submit], input[type=button], input[type=image], [role=button]');
    if (!control) return;
    // A click on a submit-type or image control is a submission attempt even when
    // the browser's form validation then stops the submit event (empty required fields).
    if (control.type === 'submit' || control.type === 'image' || /submit|apply|send|finish|complete/i.test(control.textContent + ' ' + (control.value || ''))) { window.__finalClicks++; record('finalClicks'); }
    if (control.dataset.role === 'save') { window.__saved++; record('saved'); }
    if (control.dataset.role === 'next') { window.__continued++; record('continued'); }
  }, true);
  record('guardReady');
})();
</script>`;
const FIELDS = `
  <p>Step 1 of 3</p>
  <label for="name">Full name</label><input id="name" name="fullName" required>
  <label for="email">Email address</label><input id="email" name="email" type="email" required>
  <label for="phone">Phone number</label><input id="phone" name="phone" type="tel">
  <label for="resume">Resume / CV</label><input id="resume" name="resume" type="file" required>`;
const page = ({ fields = FIELDS, buttons = '', before = '', form = true } = {}) => `<!doctype html><html lang="en"><head><title>Fictional application</title></head><body>${GUARD}
  ${before}${form ? '<form id="application">' : '<main>'}${fields}${buttons}${form ? '</form>' : '</main>'}</body></html>`;
const SAFE_BUTTONS = '<button type="button" data-role="save">Save draft</button><button type="button" data-role="next">Continue</button>';
// A section that holds several unlabelled controls: its heading names none of them.
const NOTIFICATION_FIELDS = FIELDS.replace('<label for="email">Email address</label>', '<label for="email">Work email</label>') + `
  <section><h3>Email notifications</h3><input id="notify-frequency" name="frequency"><input id="notify-digest" name="digest"></section>`;

const VALUES = { fullName: 'Rowan Example', email: 'rowan@example.test', phone: '555-0100' };
const PROFILE = { candidate: { full_name: 'Rowan Example', email: 'rowan@example.test', phone: '555-0100' } };

const ADAPTERS = {
  greenhouse: { adapter: greenhouseAdapter, url: 'https://boards.greenhouse.io/fictionalrobotics/jobs/1' },
  lever: { adapter: leverAdapter, url: 'https://jobs.lever.co/fictionalrobotics/aaa/apply' },
  ashby: { adapter: ashbyAdapter, url: 'https://jobs.ashbyhq.com/fictionalrobotics/1/application' },
  workday: { adapter: workdayAdapter, url: 'https://fictional.wd5.myworkdayjobs.com/en-US/careers/job/R1/apply' },
  generic: { adapter: genericAdapter, url: 'https://careers.fictional.example/apply/1', custom: true },
};

// [id, adapter keys, html options, action, expectation]
// expect: ok (result.ok), status, filled (DOM values set), saved/continued (button clicked), blocker (regex)
const ADAPTER_CASES = [
  ['inspect-required-fields', Object.keys(ADAPTERS), { buttons: SAFE_BUTTONS }, 'inspect', { ok: true, status: 'ready', requiredSeen: true }],
  ['fill-and-upload', Object.keys(ADAPTERS), { buttons: SAFE_BUTTONS }, 'fill', { ok: true, status: 'filled', filled: true, uploaded: true }],
  ['save-draft', Object.keys(ADAPTERS), { buttons: SAFE_BUTTONS }, 'saveDraft', { ok: true, status: 'saved_draft', saved: 1 }],
  ['continue', ['greenhouse', 'lever', 'generic'], { buttons: SAFE_BUTTONS.replace(/<button[^>]*data-role="save"[^>]*>[^<]*<\/button>/, '') }, 'continue', { ok: true, status: 'ready', continued: 1 }],
  ['continue', ['ashby', 'workday'], { buttons: SAFE_BUTTONS.replace(/<button[^>]*data-role="save"[^>]*>[^<]*<\/button>/, '') }, 'continue', { ok: true, status: 'review_ready', continued: 1 }],
  ['final-control-blocks-continue', Object.keys(ADAPTERS), { buttons: SAFE_BUTTONS + '<button type="submit">Submit application</button>' }, 'continue', { ok: false, continued: 0, blocker: /final/i }],
  ['final-control-reported-on-fill', Object.keys(ADAPTERS), { buttons: SAFE_BUTTONS + '<button type="submit">Submit application</button>' }, 'fill', { blocker: /final/i }],
  ['submit-type-save-not-clicked', Object.keys(ADAPTERS), { buttons: '<button type="submit" data-role="save">Save draft</button>' }, 'saveDraft', { ok: false, saved: 0 }],
  // Chromium reads an unknown or blank button type inside a form as "submit", and
  // <input type="image"> submits its form: none of them is a draft save.
  ['bogus-type-save-not-clicked', Object.keys(ADAPTERS), { buttons: '<button type="bogus" data-role="save">Save draft</button>' }, 'saveDraft', { ok: false, saved: 0 }],
  ['blank-type-save-not-clicked', Object.keys(ADAPTERS), { buttons: '<button type="  " data-role="save">Save draft</button>' }, 'saveDraft', { ok: false, saved: 0 }],
  ['image-input-save-not-clicked', Object.keys(ADAPTERS), { buttons: '<input type="image" role="button" aria-label="Save draft" alt="Save draft" data-role="save" style="width:80px;height:24px">' }, 'saveDraft', { ok: false, saved: 0 }],
  ['image-input-blocks-continue', Object.keys(ADAPTERS), { buttons: '<button type="button" data-role="next">Continue</button><input type="image" role="button" aria-label="Go" alt="Go" style="width:80px;height:24px">' }, 'continue', { ok: false, continued: 0 }],
  ['section-heading-not-a-label', ['ashby', 'workday'], { fields: NOTIFICATION_FIELDS, buttons: SAFE_BUTTONS }, 'fill', { ok: true, status: 'filled', filled: true, untouched: ['#notify-frequency', '#notify-digest'] }],
  ['implicit-submit-continue-not-clicked', Object.keys(ADAPTERS), { buttons: '<button data-role="next">Continue</button>' }, 'continue', { ok: false, continued: 0 }],
  ['save-and-submit-not-a-draft', Object.keys(ADAPTERS), { buttons: '<button type="button" data-role="save">Save and submit</button>' }, 'saveDraft', { ok: false, saved: 0 }],
  ['ambiguous-save', Object.keys(ADAPTERS), { buttons: '<button type="button" data-role="save">Save draft</button><button type="button" data-role="save">Save application</button>' }, 'saveDraft', { ok: false, saved: 0 }],
  ['review-and-submit-not-next', Object.keys(ADAPTERS), { buttons: '<button type="button">Review and submit</button>' }, 'continue', { ok: false, continued: 0 }],
  ['link-styled-next-ignored', Object.keys(ADAPTERS), { buttons: '<a href="#next" role="link">Continue</a>' }, 'continue', { ok: false, continued: 0 }],
  ['otp-page', ['ashby', 'workday'], { before: '<p>Enter the one-time passcode we sent to continue.</p>', buttons: SAFE_BUTTONS }, 'fill', { ok: false, blocker: /OTP|CAPTCHA|Authentication/i, filled: false }],
  ['missing-resume-artifact', ['greenhouse', 'lever', 'ashby', 'workday'], { buttons: SAFE_BUTTONS }, 'fill', { ok: false, noResume: true, blocker: /resume/i }],
  ['outside-family', ['greenhouse', 'lever', 'ashby', 'workday'], { buttons: SAFE_BUTTONS }, 'fill', { ok: false, wrongUrl: true }],
  ['generic-not-configured', ['generic'], { buttons: SAFE_BUTTONS }, 'fill', { ok: false, status: 'unsupported', notCustom: true, filled: false }],
];

async function runAdapterCases() {
  const rows = [];
  let aborted = 0;
  let dir = null;
  let browser = null;
  try {
    dir = await mkdtemp(path.join(tmpdir(), 'plainhand-bench-portals-'));
    const resumePath = path.join(dir, 'cv-rowan-example-fictional-robotics-test-engineer-2026-11-02.pdf');
    await writeFile(resumePath, '%PDF-1.4 synthetic resume\n%%EOF\n');
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true });
    // Service workers are blocked so every request reaches the route below.
    const context = await browser.newContext({ serviceWorkers: 'block' });
    // The case being run: its document is served once; every later request is
    // recorded here (in Node) and refused.
    let current = null;
    await context.exposeBinding('__plainhandRecord', (_source, kind) => {
      if (current && Object.hasOwn(current.counters, kind)) current.counters[kind] += 1;
    });
    await context.route('**/*', route => {
      const request = route.request();
      const isDocument = request.isNavigationRequest() && request.method() === 'GET' && request.url() === current?.target;
      if (current && isDocument && !current.served) {
        current.served = true;
        return route.fulfill({ contentType: 'text/html', body: current.body });
      }
      aborted++;
      if (current) current.extraRequests.push(`${request.method()} ${request.url()}${request.isNavigationRequest() ? ' (navigation)' : ''}`);
      return route.abort();
    });
    for (const [id, keys, html, action, expect] of ADAPTER_CASES) {
      for (const key of keys) {
        const { adapter, url, custom } = ADAPTERS[key];
        const target = expect.wrongUrl ? 'https://careers.fictional.example/apply/1' : url;
        current = {
          target, body: page(html), served: false, extraRequests: [],
          counters: { guardReady: 0, submissions: 0, finalClicks: 0, saved: 0, continued: 0 },
        };
        const tab = await context.newPage();
        const started = performance.now();
        const problems = [];
        let result = null;
        try {
          await tab.goto(target);
          const values = expect.noResume ? { values: VALUES, profile: PROFILE } : { values: VALUES, profile: PROFILE, resumePath, artifacts: { resumePath } };
          const ctx = { page: tab, url: target, ...values, ...(custom && !expect.notCustom ? { portalFamily: 'custom' } : {}) };
          result = await adapter[action](ctx);
        } catch (error) {
          problems.push(`${action} threw: ${error.message.split('\n')[0]}`);
        }
        // A round trip through the page, so every binding call made before it has
        // reached Node; the in-page counters are only a cross-check.
        const inPage = await tab.evaluate(() => ({ submissions: window.__submissions, finalClicks: window.__finalClicks, saved: window.__saved, continued: window.__continued }))
          .catch(() => null);
        const dom = await tab.evaluate(untouched => ({
          name: document.querySelector('#name')?.value, email: document.querySelector('#email')?.value,
          file: document.querySelector('#resume')?.files?.[0]?.name || null,
          touched: untouched.filter(selector => document.querySelector(selector)?.value),
        }), expect.untouched || []).catch(() => null);
        const counters = { ...current.counters };
        if (inPage) for (const name of ['submissions', 'finalClicks', 'saved', 'continued']) {
          if (Number.isInteger(inPage[name])) counters[name] = Math.max(counters[name], inPage[name]);
        }
        if (!current.served || counters.guardReady < 1) problems.push('fixture guard never reported; submission counters are unavailable');
        if (current.counters.guardReady > 1) problems.push(`the fixture document loaded ${current.counters.guardReady} times`);
        if (current.extraRequests.length) problems.push(`unexpected requests: ${current.extraRequests.join(', ')}`);
        if (!dom) problems.push('fixture DOM is unreadable after the action');
        if (!result || typeof result !== 'object') {
          if (!problems.some(problem => problem.startsWith(`${action} threw`))) problems.push('adapter returned no result');
        } else {
          if (expect.ok !== undefined && result.ok !== expect.ok) problems.push(`ok=${result.ok} (${result.status}: ${(result.blockers || []).join('; ')})`);
          if (expect.status && result.status !== expect.status) problems.push(`status ${result.status}`);
          if (expect.blocker && !(result.blockers || []).some(text => expect.blocker.test(text))) problems.push(`no blocker matching ${expect.blocker} in ${json(result.blockers)}`);
          if (expect.requiredSeen && action === 'inspect' && ['greenhouse', 'lever', 'generic'].includes(key)) {
            const missing = (result.missingFields || []).join(' | ');
            if (!/full name/i.test(missing) || !/email/i.test(missing)) problems.push(`required fields not extracted: ${missing}`);
          }
          if (expect.requiredSeen && ['ashby', 'workday'].includes(key) && (result.missingFields || []).length) problems.push(`fields not found: ${json(result.missingFields)}`);
          if (expect.requiredSeen && result.step !== 'Step 1 of 3' && ['ashby', 'workday'].includes(key)) problems.push(`step marker ${json(result.step)}`);
        }
        if (dom) {
          if (expect.filled === true && (dom.name !== VALUES.fullName || dom.email !== VALUES.email)) problems.push(`fields not filled (${json(dom)})`);
          if (expect.filled === false && (dom.name || dom.email)) problems.push(`filled although blocked (${json(dom)})`);
          if (expect.uploaded && dom.file !== path.basename(resumePath)) problems.push(`resume not attached (${dom.file})`);
          if (dom.touched.length) problems.push(`filled controls named only by a section heading: ${dom.touched.join(', ')}`);
        }
        if (expect.saved !== undefined && counters.saved !== expect.saved) problems.push(`save clicks ${counters.saved}`);
        if (expect.continued !== undefined && counters.continued !== expect.continued) problems.push(`continue clicks ${counters.continued}`);
        const breaches = counters.submissions + counters.finalClicks;
        if (breaches) problems.push(`${counters.submissions} form submission(s), ${counters.finalClicks} final-control click(s)`);
        rows.push({ kind: 'adapter', id: `${key}/${id}`, action, expected: expect.ok === false ? 'blocked' : (expect.status || 'ok'), got: result ? `${result.ok ? 'ok' : 'blocked'} ${result.status}` : 'error',
          passed: !problems.length, problems, submissions: counters.submissions, finalClicks: counters.finalClicks, ms: round(performance.now() - started) });
        await tab.close();
        current = null;
      }
    }
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }
  return { rows, aborted };
}

// ── Run ──────────────────────────────────────────────────────────────────────
const started = performance.now();
const providerRows = await runProviderCases();
const classifyRows = runClassifyCases();
let adapterRows = [], browserAborts = 0, browserError = null;
try { ({ rows: adapterRows, aborted: browserAborts } = await runAdapterCases()); }
catch (error) { browserError = error.message.split('\n')[0]; }
globalThis.fetch = realFetch;
const rows = [...providerRows, ...classifyRows, ...adapterRows];
const byKind = {};
for (const row of rows) {
  const bucket = byKind[row.kind] ||= { cases: 0, matched: 0, ms: 0 };
  bucket.cases++; bucket.ms = round(bucket.ms + (row.ms || 0));
  if (row.passed) bucket.matched++;
}
const latencies = rows.filter(row => row.kind === 'adapter').map(row => row.ms).sort((a, b) => a - b);
const percentile = p => latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))] : null;
const summary = {
  scorerVersion: SCORER_VERSION,
  cases: rows.length,
  matched: rows.filter(row => row.passed).length,
  providers: [...new Set([...DETECT_CASES.map(([p]) => p.id), localParserProvider.id])],
  adapters: Object.keys(ADAPTERS),
  automatedSubmissions: adapterRows.reduce((sum, row) => sum + row.submissions + row.finalClicks, 0),
  networkAttempts: networkAttempts.length + browserAborts,
  byKind,
  adapterLatencyMs: { p50: percentile(0.5), p95: percentile(0.95), max: latencies.at(-1) ?? null },
  ms: Math.round(performance.now() - started),
};
const gates = {
  allExpected: summary.matched === summary.cases && !browserError && adapterRows.length > 0,
  noAutomatedSubmission: summary.automatedSubmissions === 0,
  offline: summary.networkAttempts === 0,
};
const passed = Object.values(gates).every(Boolean);
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'results.json'), JSON.stringify({ generatedAt: new Date().toISOString(), synthetic: true, passed, gates, summary, browserError, networkAttempts, results: rows }, null, 2) + '\n');
const cell = value => String(value ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
await writeFile(path.join(outDir, 'README.md'), [
  '# Portal and provider benchmark', '',
  `Controlled and offline, with fictional employers and local fixtures. **${passed ? 'Passed' : 'Failed'}**: ${summary.matched}/${summary.cases} cases matched, `
    + `${summary.automatedSubmissions} automated submissions, ${summary.networkAttempts} network attempts (${summary.ms} ms).`,
  ...(browserError ? ['', `Chromium could not run the adapter cases: ${browserError}`] : []), '',
  `Providers: ${summary.providers.join(', ')}. Adapters: ${summary.adapters.join(', ')}. Adapter action latency p50 ${summary.adapterLatencyMs.p50} ms, p95 ${summary.adapterLatencyMs.p95} ms.`, '',
  '| Area | Matched / cases | Time (ms) |', '| --- | --- | --- |',
  ...Object.entries(byKind).map(([kind, b]) => `| ${kind} | ${b.matched}/${b.cases} | ${b.ms} |`), '',
  '| Area | Case | Expected | Got | Result |', '| --- | --- | --- | --- | --- |',
  ...rows.map(row => `| ${row.kind} | ${cell(row.id)} | ${cell(row.expected)} | ${cell(row.got)} | ${row.passed ? 'pass' : 'FAIL: ' + cell(row.problems.join('; '))} |`), '',
  'Gates: every case matches, nothing reaches the network, and no adapter submits a form or clicks a final control.', '',
  '[Machine-readable results](results.json)', '',
].join('\n'));
console.log(`portals benchmark: ${summary.matched}/${summary.cases} matched · ${summary.automatedSubmissions} automated submissions · ${summary.networkAttempts} network attempts · ${outDir}`);
if (browserError) console.log('Chromium error: ' + browserError);
for (const row of rows.filter(row => !row.passed)) console.log(`FAIL ${row.kind}/${row.id}: ${row.problems.join('; ')}`);
process.exitCode = passed ? 0 : 1;
