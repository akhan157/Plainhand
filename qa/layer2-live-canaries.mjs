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
// Each canary keeps three things apart: reachability (did the posting or form answer),
// challenge/login detection (was a bot check, rate limit or sign-in wall in the way), and
// functional extraction (did Plainhand read the jobs or the form). Its overall status:
//   pass           reachable, no challenge, and extraction verified
//   expected-gate  a sign-in wall Plainhand correctly stops at (Workday); nothing to extract
//   blocked        a bot check or a 403/429 stood in the way, so extraction is NOT verified
//   probe          only an API host's response shape was checked (Lever EU with no
//                  QA_LEVER_EU_BOARDS configured); no board was read
//   deferred       no Workday check due or no verified posting for the form
//   transient      the network, a 5xx or a timeout got in the way
//   regression     the site answered but Plainhand read it wrong (0 jobs, broken contract,
//                  a refused source accepted, a 404 posting link, a form that opens with
//                  fewer fields than a real form has)
// Only pass counts as verified. blocked and transient are P2 findings; regression is P1.
//
// Writes output/qa-layer2-canaries.{json,md}. Regressions are P1 findings; transient
// failures are P2. With --strict (nightly CI) the exit code is 1 when there is any
// regression, or when no board canary passed at all (nothing was verified); strict also
// requires every configured board canary's posting link to be verified reachable (P1). A
// board that returned postings while the form canary's posting finder said "No live posting
// found" is a finder regression: P1 in strict mode, P2 otherwise.
import { createWorkdayPacer, retryAfterMs, workdayRestriction } from '../providers/workday.mjs';
import { spawn } from 'node:child_process';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isBotCheck } from '../providers/_http.mjs';
import { createRecorder, parseArgs, isMain, writeJsonAndMarkdown, layerMarkdown, printSummary, OUTPUT, ROOT, scanJargon, LAYER_MIN_CHECKS } from './lib/common.mjs';

const TRANSIENT = /fetch failed|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|socket hang up|other side closed|aborted|AbortError|timeout|timed out|\bHTTP (?:408|425|429|5\d\d)\b|\b(?:429|502|503|504)\b|busy right now|rate.?limit|network|certificate|TLS/i;
export const classifyError = error => TRANSIENT.test(String(error?.message || error || '')) || error?.name === 'AbortError' || (error?.status >= 500) || error?.status === 429 ? 'transient' : 'regression';

// A posting link's answer, as reachability. 403 and 429 are a bot check or rate limit:
// the link exists, but nothing was verified behind it, so it is never a pass.
export function classifyReach({ status, error } = {}) {
  if (error) return { reachability: classifyError(error), challenge: classifyError(error) === 'transient' && /429|rate.?limit/i.test(String(error.message || error)) ? 'rate-limited' : 'none' };
  if (status === 403) return { reachability: 'blocked', challenge: 'bot-check' };
  if (status === 429) return { reachability: 'blocked', challenge: 'rate-limited' };
  if (status >= 500) return { reachability: 'transient', challenge: 'none' };
  if (status >= 400) return { reachability: 'regression', challenge: 'none' };
  return { reachability: 'pass', challenge: 'none' };
}

// A board canary's overall status from its extraction and its posting reachability.
export function boardStatus({ extraction, reachability }) {
  if (extraction !== 'pass') return extraction;
  return reachability;
}

// The fewest fields a real Greenhouse, Lever or Ashby application form has (name, email,
// resume at least): fewer means the read was truncated, not that the form is small.
export const MIN_FORM_FIELDS = 3;

export const CHALLENGE_OBSERVATIONS = ['challenge', 'captcha', 'blocked', 'bot-check'];

// One row of benchmark-real-sites results → a canary with separate reachability,
// challenge and extraction statuses.
export function classifyFormRow(row) {
  const base = { retryAt: row.retryAt, id: `ats-form.${row.portal}`, group: 'ats-form', target: row.posting?.url || null, ms: Math.round((row.seconds || 0) * 1000), count: row.fields ?? null };
  if (!row.opened && row.httpStatus === 403 && !row.challenge) return { ...base, status: 'blocked', reachability: 'blocked', challenge: 'bot-check', extraction: 'not-verified', detail: row.error };
  if (!row.opened && row.challenge) {
    // The page in front of the form was a bot check (Cloudflare's cf-mitigated: challenge):
    // the site answered, so this is neither a parser regression nor network luck. It is
    // blocked, and --strict files it as P1 (strictFormChallengeFindings), as for any form
    // a bot check kept us from verifying.
    const c = row.challenge;
    return { ...base, status: 'blocked', reachability: 'blocked', challenge: 'bot-check', extraction: 'not-verified', challengeEvidence: c,
      detail: `${c.vendor || 'a'} bot check in front of the form (HTTP ${c.httpStatus ?? '?'}, cf-mitigated: ${c.mitigated || '?'}${c.ray ? `, ray ${c.ray}` : ''}); nothing was clicked or solved, so extraction is not verified` };
  }
  if (!row.opened) {
    const transient = row.rateLimited || classifyError({ message: row.error }) === 'transient' || /No live posting found/.test(row.error || '');
    const status = row.rateLimited ? 'blocked' : transient ? 'transient' : 'regression';
    return { ...base, status, reachability: status, challenge: row.rateLimited ? 'rate-limited' : 'none', extraction: 'not-run', detail: row.error };
  }
  const observation = String(row.observation || '');
  const fields = Number(row.fields || 0);
  if (observation === 'login') return { ...base, status: 'expected-gate', reachability: 'pass', challenge: 'login', extraction: 'not-applicable', detail: `sign-in wall detected; nothing typed (${fields} fields)` };
  // A challenge, CAPTCHA or block is checked before the field count: a form seen behind a bot
  // check was not verified, however many fields its page happened to show.
  if (CHALLENGE_OBSERVATIONS.includes(observation)) return { ...base, status: 'blocked', reachability: 'pass', challenge: observation === 'captcha' ? 'captcha' : 'bot-check', extraction: 'not-verified', detail: `${observation}: a bot check stood in front of the form (${fields} fields seen), so extraction is not verified` };
  if (observation === 'navigating' && !fields) return { ...base, status: 'blocked', reachability: 'pass', challenge: 'never-settled', extraction: 'not-verified', detail: `${observation}: the form was not reached, so extraction is not verified` };
  const extraction = fields >= MIN_FORM_FIELDS ? 'pass' : 'regression';
  return { ...base, status: extraction, reachability: 'pass', challenge: 'none', extraction, detail: `${observation}: ${fields} fields (${row.required} required), ${row.planned} proposed, ${row.flagged} flagged${extraction === 'pass' ? '' : ` — fewer than the ${MIN_FORM_FIELDS} a real form has`}` };
}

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
  { id: 'workday', provider: 'workday', candidates: [['NVIDIA', 'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite'], ['Intel', 'https://intel.wd1.myworkdayjobs.com/en-US/External'], ['Mastercard', 'https://mastercard.wd1.myworkdayjobs.com/en-US/CorporateCareers']] },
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

// What proves a posting link is real. Workday's career-site pages are one app shell that
// answers HTTP 200 for any /job/ path, a made-up one included, so for Workday the probe is
// the same public job-detail read the site's own page makes (`/wday/cxs/<tenant>/<site>
// /job/...`): 200 with the posting's title for a real posting, 404 for a wrong one. Every
// other provider's posting page answers 404 for a wrong link, so the page itself is read.
export function postingProbe(provider, postingUrl) {
  if (provider !== 'workday') return { url: postingUrl, kind: 'page' };
  try {
    const parsed = new URL(postingUrl);
    const match = /^([a-z0-9][a-z0-9-]{0,62})\.wd\d{1,3}\.myworkdayjobs\.com$/.exec(parsed.hostname);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const jobAt = parts.indexOf('job');
    if (!match || jobAt < 1) return { url: postingUrl, kind: 'page' };
    const site = parts[jobAt - 1];
    return { url: `https://${parsed.hostname}/wday/cxs/${match[1]}/${site}/${parts.slice(jobAt).join('/')}`, kind: 'workday-detail' };
  } catch { return { url: postingUrl, kind: 'page' }; }
}

// Never retry Workday. Other providers get one retry only within the time budget.
export async function reachPosting(provider, postingUrl, { fetchImpl = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), userAgent } = {}) {
  const probe = postingProbe(provider, postingUrl);
  const headers = { 'user-agent': userAgent || 'Mozilla/5.0 (compatible; plainhand-qa-canary)', ...(probe.kind === 'workday-detail' ? { accept: 'application/json' } : {}) };
  let response, retried = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    response = await fetchImpl(probe.url, { redirect: 'follow', signal: AbortSignal.timeout(15000), headers });
    if (provider === 'workday' || response.status !== 429 || attempt) break;
    const wait = retryAfterMs(response.headers?.get?.('retry-after')) || 3000;
    if (wait > 10000) break;
    await response.body?.cancel?.();
    retried = true;
    await sleep(wait);
  }
  let title = null;
  if (probe.kind === 'workday-detail' && response.status === 200) {
    try { title = (await response.json())?.jobPostingInfo?.title || null; } catch { title = null; }
  } else await response.body?.cancel?.();
  const after = retryAfterMs(response.headers?.get?.('retry-after'));
  return { retryAt: after ? Date.now() + after : undefined, status: response.status, botCheck: isBotCheck(response), probe: probe.kind, probeUrl: probe.url, retried, title };
}

const timed = async fn => { const started = Date.now(); try { return { value: await fn(), ms: Date.now() - started }; } catch (error) { return { error, ms: Date.now() - started }; } };

export async function boardCanary(def, { schedule = createWorkdayPacer(), http, probe = reachPosting } = {}) {
  const { makeHttpCtx } = await import('../providers/_http.mjs');
  const { discoveryRequest, discoveryFetch, DISCOVERY_USER_AGENT } = await import('../plainhand/jobs.mjs');
  const provider = (await import(`../providers/${def.provider}.mjs`)).default;
  const wd = def.provider === 'workday';
  // Read Workday with the client Check sources uses, so the canary tests what people get.
  const appHttp = { fetchJson: async (target, options) => JSON.parse(await (await discoveryRequest(target, options)).text()) };
  const ctx = { ...(http || (wd ? appHttp : makeHttpCtx())), ...(wd ? { schedule, firstPageOnly: true } : {}) };
  const attempts = [];
  for (const [name, url] of def.candidates) {
    const entry = { name, careers_url: url };
    if (!provider.detect(entry)) { attempts.push({ target: url, status: 'regression', extraction: 'regression', detail: `${def.provider} no longer claims ${url}` }); continue; }
    const run = await timed(() => provider.fetch(entry, ctx));
    if (wd && workdayRestriction(run.error)) {
      const code = run.error.status;
      const botCheck = run.error.botCheck === true;
      const { reachability, challenge } = classifyReach({ status: code });
      attempts.push({ target: url, status: reachability, reachability, challenge: botCheck ? 'bot-check' : challenge, botCheck, extraction: 'not-verified', retryAt: run.error.retryAt, detail: `Workday search HTTP ${code}${botCheck ? ' from a Cloudflare bot check (cf-mitigated: challenge)' : ''}, stopped without retry`, ms: run.ms });
      break;
    }
    if (run.error) { attempts.push({ target: url, status: classifyError(run.error), extraction: classifyError(run.error), detail: String(run.error.message).slice(0, 200), ms: run.ms }); continue; }
    const jobs = run.value || [];
    const problems = jobContractProblems(jobs);
    if (problems.length) { attempts.push({ target: url, status: 'regression', extraction: 'regression', detail: `job contract: ${problems.join('; ')}`, count: jobs.length, ms: run.ms }); continue; }
    if (!jobs.length) { attempts.push({ target: url, status: 'empty', extraction: 'empty', detail: 'the board answered with 0 postings', count: 0, ms: run.ms }); continue; }
    // One posting link must open (GET, read-only). A 404 here means the URL is built wrong.
    const posting = jobs[0].url;
    // Workday's posting is read with the app's own client too, as the board itself just was.
    const read = () => probe(def.provider, posting, wd ? { userAgent: DISCOVERY_USER_AGENT, fetchImpl: discoveryFetch } : {});
    const reach = await timed(() => wd ? schedule(read) : read());
    const probed = reach.value;
    if (probed) reach.value = probed.status;
    let { reachability, challenge } = classifyReach({ status: reach.value, error: reach.error });
    if (probed?.botCheck && reachability === 'blocked') challenge = 'bot-check';
    // A Workday detail read that answers 200 without the posting is not proof it exists.
    if (reachability === 'pass' && probed?.probe === 'workday-detail' && !probed.title) reachability = 'regression';
    const status = boardStatus({ extraction: 'pass', reachability });
    const why = reach.error ? `failed: ${reach.error.message}` : `returned HTTP ${reach.value}${probed?.probe === 'workday-detail' && reach.value === 200 && !probed.title ? ' without the posting' : ''}${probed?.retried ? ' (after one polite retry)' : ''}`;
    const via = probed?.probe === 'workday-detail' ? ' (Workday job-detail read)' : '';
    attempts.push({ target: url, status, botCheck: probed?.botCheck === true, retryAt: probed?.retryAt, extraction: 'pass', reachability, challenge, count: jobs.length, sample: { title: jobs[0].title, url: posting, httpStatus: reach.value ?? null, probe: probed?.probe || null, probeUrl: probed?.probeUrl || null, probeTitle: probed?.title || null, retried: probed?.retried || false },
      detail: status === 'pass' ? `${jobs.length} postings; first posting HTTP ${reach.value}${via}` : `${jobs.length} postings parsed, but the first posting link ${why}${reachability === 'blocked' ? ` (${challenge}; reachability not verified)` : ''}`, ms: run.ms + reach.ms });
    if (status === 'pass' || (wd && workdayRestriction(probed))) break;
  }
  if (def.euProbe && !attempts.some(a => a.status === 'pass')) {
    // No EU board was read. The EU API host answering an unknown board in Lever's shape
    // shows the host is reachable and unchanged: a probe, never a board-extraction pass.
    const probe = await timed(async () => { const r = await fetch('https://api.eu.lever.co/v0/postings/plainhand-qa-canary-unknown?mode=json', { signal: AbortSignal.timeout(15000) }); return { status: r.status, body: await r.text() }; });
    const ok = !probe.error && probe.value.status === 404 && /"ok"\s*:\s*false/.test(probe.value.body);
    const configured = def.candidates.length > 0;
    attempts.push({ target: 'https://api.eu.lever.co/v0/postings/<unknown>', status: probe.error ? classifyError(probe.error) : !ok ? 'regression' : configured ? 'transient' : 'probe', extraction: 'not-run', reachability: probe.error ? classifyError(probe.error) : 'pass',
      detail: probe.error ? probe.error.message : !ok ? `unexpected EU API answer: HTTP ${probe.value.status} ${probe.value.body.slice(0, 120)}` : configured ? 'the configured EU boards could not be read; the EU API host itself answers in the Lever shape' : 'probe only: the EU API host answers in the Lever shape, but no EU board was read (set QA_LEVER_EU_BOARDS="slug,slug" to verify extraction)', ms: probe.ms });
  }
  return boardResult(def, attempts);
}

// The best attempt decides: a verified pass; else, when another candidate's jobs were read
// (extraction verified, only its posting link blocked), blocked, since one candidate board
// that no longer exists is stale canary data, not a parser fault; else a regression; else
// every board empty (a parser regression, not bad luck); else blocked, probe or transient.
// Every attempt stays in `attempts` for the report.
export function boardResult(def, attempts) {
  const pick = status => attempts.find(a => a.status === status);
  const allEmpty = attempts.length > 0 && attempts.every(a => a.status === 'empty');
  const extracted = attempts.find(a => a.status === 'blocked' && a.extraction === 'pass');
  const chosen = pick('pass') || extracted || pick('regression') || (allEmpty ? null : pick('blocked') || pick('probe') || pick('transient')) || attempts.at(-1) || { detail: 'no candidates' };
  const status = allEmpty ? 'regression' : chosen.status === 'empty' ? 'transient' : chosen.status || 'transient';
  return { id: `board.${def.id}`, group: 'board', status, extraction: allEmpty ? 'regression' : chosen.extraction || 'not-run', reachability: chosen.reachability || null, challenge: chosen.challenge || 'none', botCheck: chosen.botCheck === true, target: chosen.target, count: chosen.count ?? null, sample: chosen.sample,
    detail: allEmpty ? `every candidate board parsed to 0 postings (${attempts.map(a => a.target).join(', ')})` : chosen.detail + (chosen === extracted && pick('regression') ? ` Another candidate failed: ${pick('regression').target}: ${String(pick('regression').detail).slice(0, 160)}` : ''), attempts };
}

async function careersCanary([name, url]) {
  const { careersPageJobs, sourceUrl } = await import('../plainhand/careers-page.mjs');
  const run = await timed(async () => { const source = await sourceUrl(name, url); return careersPageJobs({ name, url: source.url, kind: source.kind }, '', ''); });
  if (run.error) {
    const transient = classifyError(run.error) === 'transient' || run.error.wall;
    return { id: `careers.${name.toLowerCase()}`, group: 'careers', status: transient ? 'transient' : 'regression', extraction: transient ? 'not-run' : 'regression', reachability: transient ? 'transient' : 'pass', target: url, detail: run.error.message.slice(0, 240), ms: run.ms };
  }
  const jobs = run.value || [];
  const problems = jobContractProblems(jobs);
  const extraction = !jobs.length || problems.length ? 'regression' : 'pass';
  return { id: `careers.${name.toLowerCase()}`, group: 'careers', status: extraction, extraction, reachability: 'pass', target: url, count: jobs.length, sample: jobs[0] ? { title: jobs[0].title, url: jobs[0].url } : null, detail: problems.length ? problems.join('; ') : `${jobs.length} postings`, ms: run.ms };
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
async function formCanaries({ workdayUrl, timeoutMs = 15 * 60 * 1000 } = {}) {
  const started = Date.now();
  const before = new Set(await readdir(OUTPUT).catch(() => []));
  const args = workdayUrl ? ['--workday-posting', workdayUrl] : ['--only', 'greenhouse,lever,ashby'];
  const child = spawn(process.execPath, [path.join(ROOT, 'benchmarks/benchmark-real-sites.mjs'), ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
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
  return results.map(row => ({ ...classifyFormRow(row), evidence: `output/${newest.name}/results.json` }));
}

// The posting finder (benchmark-real-sites) said "No live posting found" for a portal whose
// board canary just read live postings from that same provider. The board works, so the
// finder extracting 0 usable posting URLs from it is a regression in the finder, never
// network luck: P1 in strict mode, P2 otherwise (never a silent transient).
export const NO_LIVE_POSTING = /No live posting found/i;
export function postingFinderFindings(canaries, { strict = false } = {}) {
  const boards = new Map(canaries.filter(c => c.group === 'board').map(c => [c.id.replace(/^board\./, ''), c]));
  const out = [];
  for (const form of canaries.filter(c => c.group === 'ats-form' && NO_LIVE_POSTING.test(String(c.detail || '')))) {
    const portal = form.id.replace(/^ats-form\./, '');
    const board = boards.get(portal);
    if (!board || board.extraction !== 'pass' || !(Number(board.count) > 0)) continue;
    out.push({ severity: strict ? 'P1' : 'P2', id: `${form.id}.posting-finder`, title: `${form.id}: the posting finder found no live posting, but the ${portal} board canary read ${board.count} postings`,
      detail: `board ${board.target} returned ${board.count} postings (first: ${board.sample?.url || 'n/a'}), yet the finder extracted 0 usable posting URLs: ${String(form.detail || '').slice(0, 200)}` });
  }
  return out;
}

// Workday refusing a visit with a bot check it named itself (cf-mitigated). That is not a
// Plainhand fault, so it stays a P2 `blocked` row and keeps the tracking issue open
// without failing the run. A bare 403, 429 or 503 carries no such proof and still fails.
export const knownWorkdayBlock = c => /\.workday$/.test(c.id) && c.status === 'blocked' && (c.botCheck === true || Boolean(c.challengeEvidence));

// A form canary that met a challenge, CAPTCHA or block: recordCanary files it as P2 (blocked);
// --strict requires the form to be verified, so it is also a P1 there.
export function strictFormChallengeFindings(canaries) {
  return canaries.filter(c => c.group === 'ats-form' && c.status === 'blocked' && ['bot-check', 'captcha', 'rate-limited'].includes(c.challenge) && !knownWorkdayBlock(c)).map(c => ({
    severity: 'P1', id: `${c.id}.strict-challenge`, title: `${c.id}: access blocked (${c.challenge}), so form extraction is not verified (strict)`,
    detail: `challenge ${c.challenge} · extraction ${c.extraction}: ${String(c.detail || '').slice(0, 240)}`,
  }));
}

// --strict requires every configured board canary's posting link to be verified reachable.
// A probe-only canary (Lever EU with no boards configured) has nothing configured to reach.
export function strictReachabilityFindings(canaries) {
  return canaries.filter(c => c.group === 'board' && !['pass', 'probe', 'expected-gate', 'deferred'].includes(c.status) && !knownWorkdayBlock(c)).map(c => ({
    severity: 'P1', id: `${c.id}.strict-reachability`, title: `${c.id}: posting reachability not verified (strict)`,
    detail: `status ${c.status} · reachability ${c.reachability ?? 'n/a'} · challenge ${c.challenge ?? 'none'}: ${String(c.detail || '').slice(0, 240)}`,
  }));
}

export const WORKDAY_INTERVAL = 48 * 60 * 60 * 1000;

export function nextWorkdayState(canaries, runUrl, now = Date.now()) {
  const rows = canaries.filter(c => c.id.endsWith('.workday'));
  const nextAt = Math.max(now + WORKDAY_INTERVAL, ...rows.flatMap(c => [c, ...(c.attempts || [])]).map(c => c.retryAt || 0));
  const failed = rows.some(c => !['pass', 'expected-gate'].includes(c.status) && !knownWorkdayBlock(c));
  return { nextAt, failedRun: failed ? runUrl : null };
}

export async function run({ strict = false, skipForms = false, deferUntil = 0 } = {}) {
  const rec = createRecorder(2, 'Live read-only board, careers & ATS canaries', strict ? 'live-strict' : 'live', { minChecks: LAYER_MIN_CHECKS[2] });
  const canaries = [];
  const deferred = (group, detail) => ({ id: `${group}.workday`, group, status: 'deferred', extraction: 'not-run', detail });
  for (const def of BOARD_CANARIES) {
    if (def.id === 'workday' && deferUntil) {
      canaries.push(deferred('board', `Next Workday check eligible ${new Date(deferUntil).toISOString()}`));
      continue;
    }
    canaries.push(await rec.step(`board.${def.id}`, () => boardCanary(def)) || { id: `board.${def.id}`, group: 'board', status: 'regression', detail: 'canary crashed' });
  }
  if (!skipForms) {
    const wd = canaries.find(c => c.id === 'board.workday');
    const workdayUrl = wd.status === 'pass' ? wd.sample.url : null;
    if (!workdayUrl) canaries.push(deferred('ats-form', `Workday board ${wd.status}, no verified posting`));
    canaries.push(...(await rec.step('ats-form', () => formCanaries({ workdayUrl })) || []));
    if (workdayUrl && !canaries.some(c => c.id === 'ats-form.workday')) canaries.push({ id: 'ats-form.workday', group: 'ats-form', status: 'regression', detail: 'missing form evidence' });
  }
  for (const page of CAREERS_CANARIES) canaries.push(await careersCanary(page));
  for (const source of REFUSED_SOURCES) canaries.push(await refusalCanary(source));
  for (const c of canaries) recordCanary(rec, c);
  // Careers pages are fragile by nature: one page failing is a warning, all of them a regression.
  const careers = canaries.filter(c => c.group === 'careers');
  if (careers.length && careers.some(c => c.status === 'pass')) {
    for (const c of careers.filter(c => c.status === 'regression')) {
      const index = rec.findings.findIndex(f => f.id === `2.${c.id}`);
      if (index >= 0) rec.findings[index] = { ...rec.findings[index], severity: 'P2', title: `${c.id}: this careers page no longer parses (others do)` };
    }
  }
  const boardsPassed = canaries.filter(c => c.group === 'board' && c.extraction === 'pass').length;
  if (strict && !boardsPassed) rec.check('board.any-verified', false, 'no board canary could be verified (network down?)', { severity: 'P1' });
  for (const f of postingFinderFindings(canaries, { strict })) rec.check(f.id, false, f.detail, { severity: f.severity, title: f.title });
  if (strict) for (const f of [...strictReachabilityFindings(canaries), ...strictFormChallengeFindings(canaries)]) rec.check(f.id, false, f.detail, { severity: f.severity, title: f.title });
  const summary = summarize(canaries);
  return rec.result({ canaries, summary, readOnly: 'GET-only discovery and guarded inspection; zero typing, uploads, submissions or CAPTCHA interaction.', notes: [Object.entries(summary).map(([k, v]) => `${v} ${k}`).join(' · ')] });
}

export const CANARY_STATUSES = ['pass', 'expected-gate', 'blocked', 'probe', 'transient', 'regression', 'deferred'];
export function summarize(canaries) {
  const summary = Object.fromEntries(CANARY_STATUSES.map(k => [k, 0]));
  for (const c of canaries) summary[CANARY_STATUSES.includes(c.status) ? c.status : 'regression']++;
  return summary;
}

// One canary → a check (and a finding unless it was verified or an expected gate).
export function recordCanary(rec, c) {
  if (c.status === 'deferred') return;
  const parts = `reachability ${c.reachability ?? 'n/a'} · challenge ${c.challenge ?? 'none'} · extraction ${c.extraction ?? 'n/a'}`;
  if (c.status === 'pass') rec.check(c.id, true, c.detail);
  else if (c.status === 'expected-gate') rec.check(c.id, true, `expected sign-in gate, nothing typed: ${c.detail}`);
  else if (c.status === 'probe') { rec.checks.push({ id: c.id, ok: true, detail: `probe only, not an extraction pass: ${c.detail}` }); }
  else if (c.status === 'blocked') rec.check(c.id, false, `${parts}: ${c.detail}`, { severity: 'P2', title: `${c.id}: blocked by a bot check or rate limit; extraction not verified` });
  else if (c.status === 'transient') { rec.checks.push({ id: c.id, ok: true, detail: `transient: ${c.detail}` }); rec.finding('P2', c.id, `${c.id}: transient (network/rate limit), not a parser regression`, c.detail); }
  else rec.check(c.id, false, `${parts}: ${c.detail}`, { severity: c.severity || 'P1', title: `${c.id}: live regression` });
}

export function canaryMarkdown(result) {
  const lines = ['# Plainhand QA — Layer 2 live canaries', '', `Checked ${new Date().toISOString()} · ${result.readOnly}`, '', layerMarkdown(result), '| Canary | Status | Reachability | Challenge | Extraction | Target | Detail |', '| --- | --- | --- | --- | --- | --- | --- |'];
  const label = { deferred: 'deferred (unverified)', pass: 'pass', 'expected-gate': 'expected gate', blocked: 'blocked ⚠', probe: 'probe only', transient: 'transient ⚠', regression: 'REGRESSION ✗' };
  for (const c of result.canaries) lines.push(`| ${c.id} | ${label[c.status] || 'REGRESSION ✗'} | ${c.reachability ?? ''} | ${c.challenge ?? ''} | ${c.extraction ?? ''} | ${c.target || ''} | ${String(c.detail || '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').slice(0, 200)} |`);
  return lines.join('\n') + '\n';
}

if (isMain(import.meta.url)) {
  const args = parseArgs();
  const marker = process.env.QA_WORKDAY_STATE;
  const previous = marker ? JSON.parse(await readFile(marker, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}';
    throw error;
  })) : {};
  const deferUntil = previous.nextAt > Date.now() ? previous.nextAt : 0;
  // Save an attempt even if a later canary crashes before writing its report.
  if (marker && !deferUntil) await writeFile(marker, JSON.stringify({ ...previous, nextAt: Date.now() + WORKDAY_INTERVAL }));
  const result = await run({ strict: Boolean(args.strict), skipForms: Boolean(args['skip-forms']), deferUntil });
  if (marker && !deferUntil) {
    const runUrl = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
    const state = nextWorkdayState(result.canaries, runUrl);
    if (state.failedRun) result.previousWorkdayFailure = previous.failedRun;
    await writeFile(marker, JSON.stringify(state));
  }
  const out = args.out ? path.resolve(args.out) : OUTPUT;
  await writeJsonAndMarkdown(path.join(out, 'qa-layer2-canaries'), result, canaryMarkdown(result));
  printSummary(result);
  console.log(`Canary evidence: ${path.join(out, 'qa-layer2-canaries')}.{json,md}`);
  process.exit(args.strict && !result.passed ? 1 : 0);
}
