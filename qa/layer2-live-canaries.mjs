#!/usr/bin/env node
// Layer 2 — Live read-only board, careers-page and ATS canaries.
//
//   node qa/layer2-live-canaries.mjs [--strict] [--skip-forms] [--out output]
//
// STRICTLY READ-ONLY. Every request is a public GET (or the public Workday job-search
// POST that the Workday board API requires for listing). Nothing is typed, uploaded or
// submitted on any employer site, and no CAPTCHA is touched: the ATS form canary runs
// benchmarks/benchmark-real-sites.mjs, which opens postings in the app's guarded
// inspection browser (writes blocked, submit never pressed).
//
// Each canary is classified:
//   pass        the live site answered and Plainhand's parser read it correctly
//   transient   the network, rate limiting (429), a 5xx or a timeout got in the way
//   regression  the site answered but Plainhand read it wrong (0 jobs, broken contract,
//               a refused source accepted, a form that opens with 0 fields)
//
// Writes output/qa-layer2-canaries.{json,md}. Regressions are P1 findings; transient
// failures are P2. With --strict (nightly CI) the exit code is 1 when there is any
// regression, or when no board canary passed at all (nothing was verified).
import { spawn } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createRecorder, parseArgs, isMain, writeJsonAndMarkdown, layerMarkdown, printSummary, OUTPUT, ROOT, scanJargon } from './lib/common.mjs';

const TRANSIENT = /fetch failed|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|socket hang up|other side closed|aborted|AbortError|timeout|timed out|\bHTTP (?:408|425|429|5\d\d)\b|\b(?:429|502|503|504)\b|busy right now|rate.?limit|network|certificate|TLS/i;
export const classifyError = error => TRANSIENT.test(String(error?.message || error || '')) || error?.name === 'AbortError' || (error?.status >= 500) || error?.status === 429 ? 'transient' : 'regression';

// Public boards, several candidates each: the first one with live postings is the canary.
// Candidates come from VERIFICATION-MATRIX.md and benchmarks/benchmark-real-sites.mjs.
export const BOARD_CANARIES = [
  { id: 'greenhouse', provider: 'greenhouse', candidates: [['GitLab', 'https://job-boards.greenhouse.io/gitlab'], ['Figma', 'https://boards.greenhouse.io/figma'], ['Cloudflare', 'https://boards.greenhouse.io/cloudflare']] },
  { id: 'lever', provider: 'lever', candidates: [['Palantir', 'https://jobs.lever.co/palantir'], ['Plaid', 'https://jobs.lever.co/plaid'], ['Spotify', 'https://jobs.lever.co/spotify']] },
  // No stable public EU board is known; set QA_LEVER_EU_BOARDS="slug,slug" to add some. Without
  // one, the canary proves only that the EU API host answers in the shape the provider expects.
  { id: 'lever-eu', provider: 'lever', euProbe: true, candidates: (process.env.QA_LEVER_EU_BOARDS || '').split(',').filter(Boolean).map(slug => [slug, `https://jobs.eu.lever.co/${slug}`]) },
  { id: 'ashby', provider: 'ashby', candidates: [['Ramp', 'https://jobs.ashbyhq.com/ramp'], ['Linear', 'https://jobs.ashbyhq.com/linear'], ['Notion', 'https://jobs.ashbyhq.com/notion']] },
  { id: 'smartrecruiters', provider: 'smartrecruiters', candidates: [['Ubisoft', 'https://careers.smartrecruiters.com/Ubisoft2'], ['Bosch', 'https://careers.smartrecruiters.com/BoschGroup'], ['ServiceNow', 'https://careers.smartrecruiters.com/ServiceNow']] },
  { id: 'workable', provider: 'workable', candidates: [['Hugging Face', 'https://apply.workable.com/huggingface/'], ['Typeform', 'https://apply.workable.com/typeform/']] },
  { id: 'workday', provider: 'workday', candidates: [['NVIDIA', 'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite'], ['Firefly', 'https://fireflyspace.wd1.myworkdayjobs.com/en-US/Firefly_Careers'], ['Mastercard', 'https://mastercard.wd1.myworkdayjobs.com/en-US/CorporateCareers']] },
];

export const CAREERS_CANARIES = [['GitLab', 'https://about.gitlab.com/jobs/all-jobs/'], ['Figma', 'https://www.figma.com/careers/'], ['Cloudflare', 'https://www.cloudflare.com/careers/jobs/']];

// Sources Plainhand must refuse before fetching anything: job boards it does not read,
// and addresses that would let a pasted link reach this computer or its network (SSRF).
export const REFUSED_SOURCES = [
  ['LinkedIn', 'https://www.linkedin.com/jobs/view/4401234567/', /does not read job boards/],
  ['Indeed', 'https://www.indeed.com/viewjob?jk=abc123', /does not read job boards/],
  ['Glassdoor', 'https://www.glassdoor.com/job-listing/engineer-acme-JV_IC1147401_KO0,8_KE9,13.htm', /does not read job boards/],
  ['Private 10/8', 'https://10.0.0.5/careers', /private|local/],
  ['Private 192.168', 'https://192.168.1.1/jobs', /private|local/],
  ['Cloud metadata', 'https://169.254.169.254/latest/meta-data/', /private|local/],
  ['Loopback name', 'https://localhost/careers', /private|local|full address/],
  ['Loopback IP', 'https://127.0.0.1/careers', /private|local/],
  ['IPv6 loopback', 'https://[::1]/careers', /private|local/],
  ['DNS to loopback', 'https://localtest.me/careers', /private|local/],
  ['Plain http', 'http://example.com/careers', /https:\/\//],
  ['Credentials in URL', 'https://user:secret@example.com/careers', /sign-in name|password/],
  ['Custom port', 'https://example.com:8443/careers', /port/],
];

export function jobContractProblems(jobs) {
  const problems = [];
  for (const job of jobs.slice(0, 500)) {
    let ok = false;
    try { ok = new URL(job.url).protocol === 'https:'; } catch {}
    if (!ok) problems.push(`no absolute https URL: ${JSON.stringify(job.url)}`);
    if (!job.title || typeof job.title !== 'string' || !job.title.trim()) problems.push(`empty title at ${job.url}`);
    if (typeof job.company !== 'string' || typeof job.location !== 'string') problems.push(`non-string company/location at ${job.url}`);
    if (/<[a-z][^>]*>|&(?:amp|lt|gt|quot|#\d+);/i.test(job.title || '')) problems.push(`markup or entities in title: ${job.title}`);
  }
  return [...new Set(problems)].slice(0, 5);
}

const timed = async fn => { const started = Date.now(); try { return { value: await fn(), ms: Date.now() - started }; } catch (error) { return { error, ms: Date.now() - started }; } };

async function boardCanary(def) {
  const { makeHttpCtx } = await import('../providers/_http.mjs');
  const provider = (await import(`../providers/${def.provider}.mjs`)).default;
  const ctx = makeHttpCtx();
  const attempts = [];
  for (const [name, url] of def.candidates) {
    const entry = { name, careers_url: url };
    if (!provider.detect(entry)) { attempts.push({ target: url, status: 'regression', detail: `${def.provider} no longer claims ${url}` }); continue; }
    const run = await timed(() => provider.fetch(entry, ctx));
    if (run.error) { attempts.push({ target: url, status: classifyError(run.error), detail: String(run.error.message).slice(0, 200), ms: run.ms }); continue; }
    const jobs = run.value || [];
    const problems = jobContractProblems(jobs);
    if (problems.length) { attempts.push({ target: url, status: 'regression', detail: `job contract: ${problems.join('; ')}`, count: jobs.length, ms: run.ms }); continue; }
    if (!jobs.length) { attempts.push({ target: url, status: 'empty', detail: 'the board answered with 0 postings', count: 0, ms: run.ms }); continue; }
    // One posting link must open (GET, read-only). A 404 here means the URL is built wrong.
    const posting = jobs[0].url;
    const reach = await timed(async () => { const r = await fetch(posting, { redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; plainhand-qa-canary)' } }); await r.body?.cancel(); return r.status; });
    const reachable = reach.error ? classifyError(reach.error) : reach.value < 400 || reach.value === 403 || reach.value === 429 ? 'pass' : reach.value >= 500 ? 'transient' : 'regression';
    attempts.push({ target: url, status: reachable === 'pass' ? 'pass' : reachable, count: jobs.length, sample: { title: jobs[0].title, url: posting, httpStatus: reach.value ?? null }, detail: reachable === 'pass' ? `${jobs.length} postings; first posting HTTP ${reach.value}` : `${jobs.length} postings parsed, but the first posting link ${reach.error ? 'failed: ' + reach.error.message : 'returned HTTP ' + reach.value}`, ms: run.ms + reach.ms });
    if (reachable === 'pass') break;
  }
  if (def.euProbe && !attempts.some(a => a.status === 'pass')) {
    // The EU API host answers JSON in Lever's shape for an unknown board: reachable and unchanged.
    const probe = await timed(async () => { const r = await fetch('https://api.eu.lever.co/v0/postings/plainhand-qa-canary-unknown?mode=json', { signal: AbortSignal.timeout(15000) }); return { status: r.status, body: await r.text() }; });
    const ok = !probe.error && probe.value.status === 404 && /"ok"\s*:\s*false/.test(probe.value.body);
    attempts.push({ target: 'https://api.eu.lever.co/v0/postings/<unknown>', status: probe.error ? classifyError(probe.error) : ok ? 'pass' : 'regression', detail: probe.error ? probe.error.message : ok ? 'EU API host answers in the Lever shape (no stable public EU board configured; set QA_LEVER_EU_BOARDS)' : `unexpected EU API answer: HTTP ${probe.value.status} ${probe.value.body.slice(0, 120)}`, ms: probe.ms });
  }
  const pass = attempts.find(a => a.status === 'pass');
  const regression = attempts.find(a => a.status === 'regression');
  // Every board answering with 0 postings is a parser regression, not bad luck.
  const allEmpty = attempts.length > 0 && attempts.every(a => a.status === 'empty');
  const status = pass ? 'pass' : regression ? 'regression' : allEmpty ? 'regression' : 'transient';
  const chosen = pass || regression || attempts.at(-1) || { detail: 'no candidates' };
  return { id: `board.${def.id}`, group: 'board', status, target: chosen.target, count: chosen.count ?? null, sample: chosen.sample, detail: allEmpty ? `every candidate board parsed to 0 postings (${attempts.map(a => a.target).join(', ')})` : chosen.detail, attempts };
}

async function careersCanary([name, url]) {
  const { careersPageJobs, sourceUrl } = await import('../plainhand/careers-page.mjs');
  const run = await timed(async () => { const source = await sourceUrl(name, url); return careersPageJobs({ name, url: source.url, kind: source.kind }, '', ''); });
  if (run.error) {
    const transient = classifyError(run.error) === 'transient' || run.error.wall;
    return { id: `careers.${name.toLowerCase()}`, group: 'careers', status: transient ? 'transient' : 'regression', target: url, detail: run.error.message.slice(0, 240), ms: run.ms };
  }
  const jobs = run.value || [];
  const problems = jobContractProblems(jobs);
  return { id: `careers.${name.toLowerCase()}`, group: 'careers', status: !jobs.length || problems.length ? 'regression' : 'pass', target: url, count: jobs.length, sample: jobs[0] ? { title: jobs[0].title, url: jobs[0].url } : null, detail: problems.length ? problems.join('; ') : `${jobs.length} postings`, ms: run.ms };
}

async function refusalCanary([name, url, expected]) {
  const { sourceUrl } = await import('../plainhand/careers-page.mjs');
  const run = await timed(() => sourceUrl(name, url));
  const message = run.error?.message || '';
  const jargon = scanJargon(message);
  const ok = Boolean(run.error) && expected.test(message) && !jargon.length;
  return { id: `refusal.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, group: 'refusal', status: ok ? 'pass' : run.error && classifyError(run.error) === 'transient' && !expected.test(message) ? 'transient' : 'regression', target: url,
    detail: run.error ? `refused: ${message.slice(0, 160)}${jargon.length ? ` (jargon: ${jargon.map(j => j.id).join(',')})` : ''}` : `ACCEPTED as ${JSON.stringify(run.value)}`, ms: run.ms, severity: run.error ? 'P1' : 'P0' };
}

// The read-only form inspection, through the existing benchmark (its own process).
async function formCanaries({ timeoutMs = 15 * 60 * 1000 } = {}) {
  const started = Date.now();
  const before = new Set(await readdir(OUTPUT).catch(() => []));
  const child = spawn(process.execPath, [path.join(ROOT, 'benchmarks/benchmark-real-sites.mjs')], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  const code = await new Promise(resolve => child.on('close', resolve));
  clearTimeout(timer);
  const fresh = (await readdir(OUTPUT).catch(() => [])).filter(name => name.startsWith('real-sites-') && !before.has(name));
  let newest = null;
  for (const name of fresh) { const s = await stat(path.join(OUTPUT, name)); if (!newest || s.mtimeMs > newest.mtime) newest = { name, mtime: s.mtimeMs }; }
  if (!newest) return [{ id: 'ats-form.run', group: 'ats-form', status: 'regression', detail: `benchmark-real-sites wrote no evidence (exit ${code}): ${log.slice(-400)}`, ms: Date.now() - started }];
  const { results } = JSON.parse(await readFile(path.join(OUTPUT, newest.name, 'results.json'), 'utf8'));
  return results.map(row => {
    const base = { id: `ats-form.${row.portal}`, group: 'ats-form', target: row.posting?.url || null, evidence: `output/${newest.name}/results.json`, ms: Math.round((row.seconds || 0) * 1000) };
    if (!row.opened) return { ...base, status: row.rateLimited || classifyError({ message: row.error }) === 'transient' || /No live posting found/.test(row.error || '') ? 'transient' : 'regression', detail: row.error };
    if (row.portal === 'workday') {
      const wall = ['login', 'navigating', 'challenge'].includes(row.observation);
      return { ...base, status: row.fields > 0 || wall ? 'pass' : 'regression', count: row.fields, detail: wall ? `sign-in wall detected (${row.observation}); nothing typed` : `${row.observation}, ${row.fields} fields` };
    }
    return { ...base, status: row.fields > 0 ? 'pass' : 'regression', count: row.fields, detail: `${row.observation}: ${row.fields} fields (${row.required} required), ${row.planned} proposed, ${row.flagged} flagged` };
  });
}

export async function run({ strict = false, skipForms = false } = {}) {
  const rec = createRecorder(2, 'Live read-only board, careers & ATS canaries', strict ? 'live-strict' : 'live');
  const canaries = [];
  // Forms first: the Workday board canary's search would otherwise use up the public API's
  // rate limit right before the form canary needs it.
  if (!skipForms) canaries.push(...(await rec.step('ats-form', () => formCanaries()) || []));
  for (const def of BOARD_CANARIES) canaries.push(await rec.step(`board.${def.id}`, () => boardCanary(def)) || { id: `board.${def.id}`, group: 'board', status: 'regression', detail: 'canary crashed' });
  for (const page of CAREERS_CANARIES) canaries.push(await careersCanary(page));
  for (const source of REFUSED_SOURCES) canaries.push(await refusalCanary(source));
  for (const c of canaries) {
    if (c.status === 'pass') rec.check(c.id, true, c.detail);
    else if (c.status === 'transient') { rec.checks.push({ id: c.id, ok: true, detail: `transient: ${c.detail}` }); rec.finding('P2', c.id, `${c.id}: transient (network/rate limit), not a parser regression`, c.detail); }
    else rec.check(c.id, false, c.detail, { severity: c.severity || 'P1', title: `${c.id}: live regression` });
  }
  // Careers pages are fragile by nature: one page failing is a warning, all of them a regression.
  const careers = canaries.filter(c => c.group === 'careers');
  if (careers.length && careers.some(c => c.status === 'pass')) {
    for (const c of careers.filter(c => c.status === 'regression')) {
      const index = rec.findings.findIndex(f => f.id === `2.${c.id}`);
      if (index >= 0) rec.findings[index] = { ...rec.findings[index], severity: 'P2', title: `${c.id}: this careers page no longer parses (others do)` };
    }
  }
  const boardsPassed = canaries.filter(c => c.group === 'board' && c.status === 'pass').length;
  if (strict && !boardsPassed) rec.check('board.any-verified', false, 'no board canary could be verified (network down?)', { severity: 'P1' });
  const summary = { pass: 0, transient: 0, regression: 0 };
  for (const c of canaries) summary[c.status === 'empty' ? 'regression' : c.status]++;
  return rec.result({ canaries, summary, readOnly: 'GET-only discovery and guarded inspection; zero typing, uploads, submissions or CAPTCHA interaction.', notes: [`${summary.pass} pass · ${summary.transient} transient · ${summary.regression} regression`] });
}

export function canaryMarkdown(result) {
  const lines = ['# Plainhand QA — Layer 2 live canaries', '', `Checked ${new Date().toISOString()} · ${result.readOnly}`, '', layerMarkdown(result), '| Canary | Status | Target | Detail |', '| --- | --- | --- | --- |'];
  for (const c of result.canaries) lines.push(`| ${c.id} | ${c.status === 'pass' ? 'pass' : c.status === 'transient' ? 'transient ⚠' : 'REGRESSION ✗'} | ${c.target || ''} | ${String(c.detail || '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').slice(0, 200)} |`);
  return lines.join('\n') + '\n';
}

if (isMain(import.meta.url)) {
  const args = parseArgs();
  const result = await run({ strict: Boolean(args.strict), skipForms: Boolean(args['skip-forms']) });
  const out = args.out ? path.resolve(args.out) : OUTPUT;
  await writeJsonAndMarkdown(path.join(out, 'qa-layer2-canaries'), result, canaryMarkdown(result));
  printSummary(result);
  console.log(`Canary evidence: ${path.join(out, 'qa-layer2-canaries')}.{json,md}`);
  process.exit(args.strict && !result.passed ? 1 : 0);
}
