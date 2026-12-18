/** Real-site dry run: does Plainhand's application browser work on live employer
 * postings? Finds one current posting per portal through its public job API, opens
 * it in the guarded browser (writes blocked, submit never pressed), inspects the
 * real form and reports what Plainhand would fill and what it would flag for the
 * candidate. Nothing is filled, uploaded or submitted.
 *
 *   node benchmarks/benchmark-real-sites.mjs            Greenhouse, Lever, Ashby, Workday
 *   options: --only greenhouse,lever --strict
 *
 * With --strict, exits non-zero if any public-form portal fails to open or extracts
 * 0 fields, or if Workday fails for a reason other than public-API rate limiting (429)
 * or an expected Apply/sign-in wall. Without --strict, always exits 0 after writing
 * the evidence directory.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { ApplicationBrowser, ATS_HOSTS } from '../plainhand/jobs.mjs';
import { suggestFormAnswers } from '../plainhand/workflow.mjs';
import { presubmitCheck } from '../plainhand/presubmit.mjs';
import { candidate, fixtureAgent } from '../plainhand/test-fixtures.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { WORKDAY_GAP_MS, workdayBoard, workdayRestriction, retryAfterMs } from '../providers/workday.mjs';
import { fetchJson } from '../providers/_http.mjs';

// The same client the app's board scan uses. Workday's edge answers Node's bare default
// client with HTTP 429 on every request, which made the finder report a rate limit that
// the app itself never meets (run 48697144377).
export const getJson = async (url, init = {}) => {
  try { return await fetchJson(url, { ...init, timeoutMs: 20000 }); }
  catch (error) { throw Object.assign(new Error(`${url} → ${error.status ?? error.message}`), { status: error.status }); }
};
const finders = {
  greenhouse: async () => {
    for (const board of ['gitlab', 'figma', 'discord', 'cloudflare']) {
      try {
        const { jobs } = await getJson(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs`);
        const job = jobs?.find(j => j.id);
        if (job) return { company: board, title: job.title, url: `https://job-boards.greenhouse.io/${board}/jobs/${job.id}` };
      } catch {}
    }
  },
  lever: async () => {
    for (const company of ['palantir', 'spotify', 'plaid']) {
      try { const [job] = await getJson(`https://api.lever.co/v0/postings/${company}?mode=json&limit=1`); if (job) return { company, title: job.text, url: job.applyUrl || `${job.hostedUrl}/apply` }; } catch {}
    }
  },
  ashby: async () => {
    for (const org of ['ramp', 'linear', 'notion']) {
      try { const { jobs } = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${org}`); const job = jobs?.[0]; if (job) return { company: org, title: job.title, url: `${job.jobUrl}/application` }; } catch {}
    }
  },
  workday: findWorkdayPosting,
};

export async function findWorkdayPosting(fetchJson = getJson, diagnostics = null, sleep = delay) {
  const tenants = [
    ['nvidia', 'wd5', 'NVIDIAExternalCareerSite'],
    ['mastercard', 'wd1', 'CorporateCareers'],
    // Walmart's site answers its job search with HTTP 422 since 2026-12 (a stale tenant).
    ['intel', 'wd1', 'External'],
  ];
  const query = { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appliedFacets: {}, limit: 1, offset: 0, searchText: 'engineer' }) };
  for (const [index, [company, region, site]] of tenants.entries()) {
    if (index) await sleep(WORKDAY_GAP_MS);
    const origin = `https://${company}.${region}.myworkdayjobs.com`;
    try {
      const data = await fetchJson(`${origin}/wday/cxs/${company}/${site}/jobs`, query);
      const job = data.jobPostings?.[0];
      if (job?.title && job.externalPath?.startsWith('/job/')) return { company, title: job.title, url: `${origin}/en-US/${site}${job.externalPath}/apply` };
    } catch (error) {
      diagnostics?.errors?.push(error?.message || String(error));
      const restriction = workdayRestriction(error);
      if (restriction) {
        if (diagnostics) diagnostics.httpStatus = restriction;
        return;
      }
    }
  }
}

// The nightly board check already found and verified a public posting.
export function workdayApplication(url) {
  const board = workdayBoard(url);
  if (!board || !url.startsWith(board.root + '/job/') || new URL(url).href !== url ||
      /[?#]/.test(url) || url.endsWith('/apply')) throw new Error('Invalid Workday posting');
  return { company: board.tenant, title: 'Workday posting', url: url + '/apply' };
}

// The guarded browser's main-frame documents, recorded as they arrive (read-only: a response
// listener changes nothing). Cloudflare marks the page it puts in front of a site with
// `cf-mitigated: challenge` (HTTP 403 or 429); Workday's career sites answer headless
// browsers that way since 2026-12-09. The guard never lets the challenge's own POSTs out
// and nothing here tries to pass it: the row only says the form was behind it.
export function watchDocuments(launch = options => chromium.launch(options)) {
  const documents = [];
  const wrapped = async options => {
    const browser = await launch(options);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async contextOptions => {
      const context = await newContext(contextOptions);
      context.on('response', response => {
        try {
          const request = response.request();
          if (!request.isNavigationRequest() || request.frame() !== request.frame().page().mainFrame()) return;
          const headers = response.headers();
          documents.push({ ...(headers['retry-after'] ? { retryAt: Date.now() + retryAfterMs(headers['retry-after']) } : {}), url: response.url(), status: response.status(), mitigated: headers['cf-mitigated'] || '', ray: headers['cf-ray'] || '' });
        } catch {}
      });
      return context;
    };
    return browser;
  };
  return { launch: wrapped, documents };
}

// The bot check a run of main-frame documents met, or null.
export function documentChallenge(documents = []) {
  const hit = [...documents].reverse().find(doc => /^(?:challenge|block)$/i.test(doc.mitigated || ''));
  if (!hit) return null;
  return { vendor: 'cloudflare', httpStatus: hit.status, mitigated: hit.mitigated.toLowerCase(), ray: hit.ray || null, url: hit.url };
}

// The finder's errors were a rate limit: at least one tenant answered 429 and the others
// only refused (a stale tenant answers 404 or 422), so the finder itself is not broken.
export const discoveryRateLimited = (errors = []) => errors.some(message => /\b429\b/.test(message)) && errors.every(message => /\b4\d\d\b/.test(message));

export function evaluateRealSiteResults(results) {
  const failures = [];
  const warnings = [];
  if (!Array.isArray(results) || results.length === 0) {
    failures.push('No portals were checked.');
    return { passed: false, failures, warnings };
  }
  for (const row of results) {
    if (!row.opened) {
      if (row.portal === 'workday' && row.rateLimited) {
        warnings.push(`workday: public discovery API rate-limited (HTTP 429); not treated as an extraction failure.`);
      } else if (row.portal === 'workday' && row.challenge) {
        warnings.push(`workday: a ${row.challenge.vendor} bot check (HTTP ${row.challenge.httpStatus}, cf-mitigated: ${row.challenge.mitigated}) stood in front of the form; extraction not verified.`);
      } else if (row.challenge) {
        failures.push(`${row.portal}: a ${row.challenge.vendor} bot check (HTTP ${row.challenge.httpStatus}) stood in front of the form; extraction not verified`);
      } else {
        failures.push(`${row.portal}: failed to open (${row.error || 'unknown error'})`);
      }
      continue;
    }
    if (row.portal === 'workday') {
      if (!(row.fields > 0)) {
        if (['login', 'navigating', 'challenge'].includes(row.observation)) {
          warnings.push(`workday: stopped at ${row.observation} with 0 fields (expected when sign-in is required).`);
        } else {
          failures.push(`workday: opened (${row.observation || 'unknown'}) but extracted 0 fields`);
        }
      }
      continue;
    }
    if (!(row.fields > 0)) {
      failures.push(`${row.portal}: opened (${row.observation || 'unknown'}) but extracted 0 fields`);
    }
  }
  return { passed: failures.length === 0, failures, warnings };
}

async function main() {
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1].split(',') : null;
  const strict = process.argv.includes('--strict');
  const packet = fixtureAgent('codex', 'Prepare a packet', {});
  // A fuller fictional profile, as a real user would have.
  const profile = { ...candidate, phone: '+1 617 555 0100', links: 'https://www.linkedin.com/in/test-graduate-example https://github.com/test-graduate-example' };
  const results = [];
  for (const [portal, find] of Object.entries(finders)) {
    if (only && !only.includes(portal)) continue;
    const started = Date.now();
    let posting = null;
    const diagnostics = { errors: [] };
    const watched = watchDocuments();
    const browser = new ApplicationBrowser({ launch: watched.launch });
    try {
      if (portal === 'workday') {
        const index = process.argv.indexOf('--workday-posting');
        posting = index < 0 ? await find(getJson, diagnostics) : workdayApplication(process.argv[index + 1]);
        if (posting) await delay(WORKDAY_GAP_MS);
      } else posting = await find();
      if (!posting) {
        const rateLimited = diagnostics.httpStatus === 429 || discoveryRateLimited(diagnostics.errors);
        const err = new Error(diagnostics.httpStatus ? `Public API unavailable (HTTP ${diagnostics.httpStatus}).` : 'No live posting found through the public API.');
        err.rateLimited = rateLimited;
        throw err;
      }
      const job = { id: `dry-${portal}`, ...posting };
      const fields = await browser.open(job, true);
      const observation = await browser.status(job.id);
      const challenge = observation.state === 'challenge' && documentChallenge(watched.documents);
      if (challenge) {
        results.push({ portal, posting, opened: false, challenge, error: observation.message, seconds: (Date.now() - started) / 1000 });
        console.log(`${portal}: verification required (HTTP ${challenge.httpStatus})`);
        continue;
      }
      const answers = suggestFormAnswers(fields, profile, packet, { bank: [] });
      const check = presubmitCheck({ fields, answers, profile });
      const reasons = {};
      for (const item of check.items.filter(i => i.status === 'flagged')) reasons[item.reason] = (reasons[item.reason] || 0) + 1;
      results.push({ portal, posting, knownAts: ATS_HOSTS.has(new URL(posting.url).hostname), opened: true, observation: observation.state, fields: fields.length, required: fields.filter(f => f.required).length,
        filled: check.summary.filled, planned: check.items.filter(i => i.status === 'planned').length, flagged: check.summary.flagged, requiredFlagged: check.summary.requiredFlagged, flaggedReasons: reasons,
        sample: check.items.slice(0, 40).map(i => `${i.status}${i.reason ? '/' + i.reason : ''}${i.required ? '*' : ''}: ${i.label.slice(0, 70)}`), seconds: Math.round((Date.now() - started) / 100) / 10 });
    } catch (error) {
      const challenge = documentChallenge(watched.documents);
      results.push({ portal, posting, opened: false, httpStatus: diagnostics.httpStatus, ...(error.rateLimited ? { rateLimited: true } : {}), ...(challenge ? { challenge } : {}), error: error.message.slice(0, 300), seconds: Math.round((Date.now() - started) / 100) / 10 });
    } finally {
      const limited = watched.documents.find(d => [403, 429, 503].includes(d.status));
      if (portal === 'workday' && limited) {
        Object.assign(results.at(-1), { opened: false, rateLimited: limited.status === 429, retryAt: limited.retryAt, httpStatus: limited.status, error: `HTTP ${limited.status} on form navigation` });
      }
      await browser.close(`dry-${portal}`).catch(() => {});
    }
    const r = results.at(-1);
    console.log(r.opened ? `${portal}: ${r.observation} · ${r.fields} fields (${r.required} required) · ${r.planned} proposed answers · ${r.flagged} flagged (${JSON.stringify(r.flaggedReasons)}) · ${r.seconds}s` : `${portal}: not opened${r.challenge ? ` (${r.challenge.vendor} ${r.challenge.mitigated}, HTTP ${r.challenge.httpStatus})` : ''}: ${r.error}`);
  }
  const strictReport = strict ? evaluateRealSiteResults(results) : null;
  const directory = path.join('output', `real-sites-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'results.json'), JSON.stringify({
    date: new Date().toISOString(),
    note: 'Inspection only. Proposed answers come from identity and the packet. In the app the model also answers from your evidence.',
    ...(strictReport ? { strict: strictReport } : {}),
    results,
  }, null, 2));
  console.log('Evidence: ' + directory);
  if (strictReport) {
    for (const warning of strictReport.warnings) console.warn('WARN ' + warning);
    for (const failure of strictReport.failures) console.error('FAIL ' + failure);
    if (!strictReport.passed) process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
