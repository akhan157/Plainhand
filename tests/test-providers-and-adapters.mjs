// Providers, portal-family adapters, upstream form adapters and the local audio solver.
//
// Every fixture is synthetic. Provider HTTP goes to a loopback server or an injected
// ctx; browser tests serve documents through page.route and abort everything else.
// Page functions that normally run inside Chromium (form extraction, native radio
// discovery, element facts) are also run in Node against a snapshot of the very same
// Chromium DOM, and both answers must agree, so Node coverage measures code whose
// behavior Chromium has confirmed.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

import { fetchJson, fetchText, makeHttpCtx } from '../providers/_http.mjs';
import * as providerTypes from '../providers/_types.js';
import ashbyProvider from '../providers/ashby.mjs';
import greenhouseProvider from '../providers/greenhouse.mjs';
import leverProvider from '../providers/lever.mjs';
import localParser from '../providers/local-parser.mjs';
import recruiteeProvider, { parseRecruiteeResponse } from '../providers/recruitee.mjs';
import smartRecruitersProvider, { parseSmartRecruitersResponse } from '../providers/smartrecruiters.mjs';
import workableProvider, { parseWorkableMarkdown } from '../providers/workable.mjs';

import * as shared from '../portal-adapters/_shared.mjs';
import ashbyAdapter, { urlBelongsToAshby } from '../portal-adapters/ashby.mjs';
import genericAdapter from '../portal-adapters/generic.mjs';
import workdayAdapter from '../portal-adapters/workday.mjs';
import PORTAL_ADAPTERS, { detectPortalAdapter, detectPortalFamily, portalFamilyForAdapter, greenhouseAdapter, leverAdapter } from '../portal-adapters/index.mjs';

import { extractForm } from '../plainhand/adapters/upstream/extract.mjs';
import { executeAction, factsOf } from '../plainhand/adapters/upstream/drive-action.mjs';
import { fillNativeChoices, nativeChoices } from '../plainhand/adapters/native-choices.mjs';
import { LocalAudioSolver, recaptchaAudioUrl, recaptchaFrame } from '../plainhand/solvers/local-audio.mjs';
import { evaluateRealSiteResults, findWorkdayPosting } from '../benchmarks/benchmark-real-sites.mjs';

const temp = mkdtempSync(path.join(tmpdir(), 'plainhand-providers-adapters-'));
let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); rmSync(temp, { recursive: true, force: true }); });

// ── loopback HTTP server for providers/_http.mjs ─────────────────────────────
async function loopback(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

test('_http: JSON and text with the scanner user agent, caller headers, method and body', async () => {
  const seen = [];
  const server = await loopback((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, ua: req.headers['user-agent'], custom: req.headers['x-test'], body });
      if (req.url === '/json') return res.end(JSON.stringify({ jobs: [1, 2] }));
      if (req.url === '/redirect') { res.writeHead(302, { Location: '/json' }); return res.end(); }
      res.end('plain text');
    });
  });
  try {
    assert.deepEqual(await fetchJson(`${server.base}/json`), { jobs: [1, 2] });
    assert.equal(await fetchText(`${server.base}/text`, { method: 'POST', body: 'payload', headers: { 'x-test': 'yes' } }), 'plain text');
    assert.equal(await fetchText(`${server.base}/text`, { headers: { 'user-agent': 'override' } }), 'plain text');
    assert.deepEqual(await fetchJson(`${server.base}/redirect`), { jobs: [1, 2] }, 'redirects are followed by default');
    await assert.rejects(fetchJson(`${server.base}/redirect`, { redirect: 'error' }), TypeError);
    assert.equal(seen[0].ua, 'Mozilla/5.0 (compatible; career-ops/1.3)');
    assert.deepEqual([seen[1].method, seen[1].custom, seen[1].body], ['POST', 'yes', 'payload']);
    assert.equal(seen[2].ua, 'override');
    const ctx = makeHttpCtx();
    assert.equal(ctx.transport, 'http');
    assert.equal(ctx.fetchJson, fetchJson);
    assert.equal(ctx.fetchText, fetchText);
  } finally { await server.close(); }
});

test('_http: HTTP errors carry status, a collapsed 300-char snippet and the full body', async () => {
  const long = `${'x'.repeat(400)}`;
  const server = await loopback((req, res) => {
    if (req.url === '/empty') { res.writeHead(503); return res.end(); }
    res.writeHead(404, { 'Content-Type': 'text/html' });
    res.end(`<h1>Not\n\n   found</h1>${long}`);
  });
  try {
    const error = await fetchJson(`${server.base}/missing`).catch((e) => e);
    assert.equal(error.status, 404);
    assert.equal(error.message, `HTTP 404: ${`<h1>Not found</h1>${long}`.slice(0, 300)}`);
    assert.equal(error.body, `<h1>Not\n\n   found</h1>${long}`);
    const empty = await fetchText(`${server.base}/empty`).catch((e) => e);
    assert.equal(empty.message, 'HTTP 503');
    assert.equal(empty.status, 503);
  } finally { await server.close(); }
});

test('_http: the timeout bounds stalled headers and both success and error bodies', async () => {
  const server = await loopback((req, res) => {
    const socket = req.socket;
    const deadline = setTimeout(() => socket.destroy(), 2000);
    socket.once('close', () => clearTimeout(deadline));
    if (req.url === '/headers') return; // never answers
    res.writeHead(req.url === '/error' ? 503 : 200, { 'Content-Type': 'application/json' });
    res.write('{"jobs": ['); // and never finishes
  });
  try {
    await assert.rejects(fetchJson(`${server.base}/headers`, { timeoutMs: 100 }), { name: 'AbortError' });
    await assert.rejects(fetchJson(`${server.base}/body`, { timeoutMs: 100 }), { name: 'AbortError' });
    await assert.rejects(fetchText(`${server.base}/body`, { timeoutMs: 100 }), { name: 'AbortError' });
    await assert.rejects(fetchText(`${server.base}/error`, { timeoutMs: 100 }), { name: 'AbortError' });
  } finally { await server.close(); }
});

test('_types.js is a documentation-only module with no runtime exports', () => {
  assert.deepEqual(Object.keys(providerTypes), []);
});

// ── providers ────────────────────────────────────────────────────────────────
function fakeCtx(responses) {
  const calls = [];
  const take = async (url, opts) => {
    calls.push({ url, opts });
    const next = typeof responses === 'function' ? responses(url, calls.length) : responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { calls, transport: 'http', fetchJson: take, fetchText: take };
}

test('ashby provider: host-parsed detection, contract filtering and retry with backoff', async (t) => {
  assert.deepEqual(ashbyProvider.detect({ careers_url: 'https://jobs.ashbyhq.com/acme/jobs' }), { url: 'https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true' });
  for (const careers_url of [undefined, 'not a url', 'http://jobs.ashbyhq.com/acme', 'https://evil.example/jobs.ashbyhq.com/acme', 'https://jobs.ashbyhq.com/', 'https://jobs.ashbyhq.com/a$b']) {
    assert.equal(ashbyProvider.detect({ careers_url }), null, String(careers_url));
  }
  await assert.rejects(ashbyProvider.fetch({ name: 'Nope', careers_url: 'https://evil.example' }, fakeCtx([])), /cannot derive API URL for Nope/);

  const ok = fakeCtx([{ jobs: [
    { title: ' Engineer \n', jobUrl: 'https://jobs.ashbyhq.com/acme/1', location: 'Remote' },
    { title: 'No location', jobUrl: 'https://jobs.ashbyhq.com/acme/2' },
    { title: '', jobUrl: 'https://jobs.ashbyhq.com/acme/3' },
    { title: '  ', jobUrl: 'https://jobs.ashbyhq.com/acme/4' },
    { title: 'Bad URL', jobUrl: 'javascript:alert(1)' },
    { title: 'Unparseable', jobUrl: 'not a url' },
    null,
  ] }]);
  assert.deepEqual(await ashbyProvider.fetch({ name: 'Acme', careers_url: 'https://jobs.ashbyhq.com/acme' }, ok), [
    { title: 'Engineer', url: 'https://jobs.ashbyhq.com/acme/1', company: 'Acme', location: 'Remote' },
    { title: 'No location', url: 'https://jobs.ashbyhq.com/acme/2', company: 'Acme', location: '' },
  ]);
  assert.equal(ok.calls[0].opts.timeoutMs, 30_000);
  assert.deepEqual(await ashbyProvider.fetch({ name: 'A', careers_url: 'https://jobs.ashbyhq.com/a' }, fakeCtx([{}])), []);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = async (promise) => {
    let settled = false;
    promise.then(() => { settled = true; }, () => { settled = true; });
    while (!settled) { await new Promise((resolve) => setImmediate(resolve)); t.mock.timers.tick(3000); }
    return promise;
  };
  const flaky = fakeCtx([new Error('timeout'), { jobs: [{ title: 'Later', jobUrl: 'https://jobs.ashbyhq.com/a/9' }] }]);
  assert.equal((await drain(ashbyProvider.fetch({ name: 'A', careers_url: 'https://jobs.ashbyhq.com/a' }, flaky)))[0].title, 'Later');
  assert.equal(flaky.calls.length, 2);
  const down = fakeCtx([new Error('one'), new Error('two'), new Error('three')]);
  await assert.rejects(drain(ashbyProvider.fetch({ name: 'A', careers_url: 'https://jobs.ashbyhq.com/a' }, down)), /three/);
  // A missing board is not retried; rate limiting still is.
  const missing = fakeCtx([Object.assign(new Error('missing'), { status: 404 }), { jobs: [] }]);
  await assert.rejects(drain(ashbyProvider.fetch({ name: 'A', careers_url: 'https://jobs.ashbyhq.com/a' }, missing)), /missing/);
  assert.equal(missing.calls.length, 1);
  const limited = fakeCtx([Object.assign(new Error('slow down'), { status: 429 }), { jobs: [] }]);
  assert.deepEqual(await drain(ashbyProvider.fetch({ name: 'A', careers_url: 'https://jobs.ashbyhq.com/a' }, limited)), []);
  assert.equal(limited.calls.length, 2);
  assert.equal(down.calls.length, 3);
});

test('greenhouse provider: explicit API allowlist, board/embed detection and redirect refusal', async () => {
  assert.deepEqual(greenhouseProvider.detect({ careers_url: 'https://job-boards.greenhouse.io/acme' }), { url: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs' });
  assert.deepEqual(greenhouseProvider.detect({ careers_url: 'https://boards.greenhouse.io/embed/job_board?for=acme' }), { url: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs' });
  assert.deepEqual(greenhouseProvider.detect({ careers_url: 'https://boards.eu.greenhouse.io/acme' }), { url: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs' });
  assert.deepEqual(greenhouseProvider.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/x/jobs' }), { url: 'https://boards-api.greenhouse.io/v1/boards/x/jobs' });
  for (const entry of [{ api: 'http://boards-api.greenhouse.io/v1' }, { api: 'https://evil.example/v1' }, { api: '::' }, { careers_url: 'nope' }, { careers_url: 'https://evil.example/acme' }, { careers_url: 'https://boards.greenhouse.io/embed/job_board' }, { careers_url: 'https://boards.greenhouse.io/a.b' }]) {
    assert.equal(greenhouseProvider.detect(entry), null, JSON.stringify(entry));
  }
  await assert.rejects(greenhouseProvider.fetch({ name: 'X', api: 'https://evil.example/' }, fakeCtx([])), /untrusted hostname "evil.example"/);
  await assert.rejects(greenhouseProvider.fetch({ name: 'X', api: 'http://boards-api.greenhouse.io/' }, fakeCtx([])), /must use HTTPS/);
  await assert.rejects(greenhouseProvider.fetch({ name: 'X', api: 'bad url' }, fakeCtx([])), /invalid URL/);
  await assert.rejects(greenhouseProvider.fetch({ name: 'X', careers_url: 'https://evil.example' }, fakeCtx([])), /cannot derive API URL for X/);
  const ctx = fakeCtx([{ jobs: [
    { title: 'SRE', absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/1', location: { name: 'Berlin' } },
    { title: 'No location', absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/2' },
    { title: 'Empty URL', absolute_url: '' },
    { title: 'Bad scheme', absolute_url: 'ftp://x/1' },
    { title: 'Garbage', absolute_url: '::' },
  ] }]);
  assert.deepEqual(await greenhouseProvider.fetch({ name: 'Acme', careers_url: 'https://boards.greenhouse.io/acme' }, ctx), [
    { title: 'SRE', url: 'https://job-boards.greenhouse.io/acme/jobs/1', company: 'Acme', location: 'Berlin' },
    { title: 'No location', url: 'https://job-boards.greenhouse.io/acme/jobs/2', company: 'Acme', location: '' },
  ]);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.deepEqual(await greenhouseProvider.fetch({ name: 'Acme', careers_url: 'https://boards.greenhouse.io/acme' }, fakeCtx([null])), []);
});

test('lever provider: US and EU hosts, prototype-safe host map and contract filtering', async () => {
  assert.deepEqual(leverProvider.detect({ careers_url: 'https://jobs.lever.co/acme' }), { url: 'https://api.lever.co/v0/postings/acme' });
  assert.deepEqual(leverProvider.detect({ careers_url: 'https://JOBS.EU.LEVER.CO/acme/123' }), { url: 'https://api.eu.lever.co/v0/postings/acme' });
  for (const careers_url of ['https://constructor/acme', 'http://jobs.lever.co/acme', 'https://jobs.lever.co/', 'https://jobs.lever.co/a%20b', 'x', undefined, 'https://evil.example/?jobs.lever.co/acme']) {
    assert.equal(leverProvider.detect({ careers_url }), null, String(careers_url));
  }
  await assert.rejects(leverProvider.fetch({ name: 'Q' }, fakeCtx([])), /lever: cannot derive API URL for Q/);
  assert.deepEqual(await leverProvider.fetch({ name: 'Acme', careers_url: 'https://jobs.lever.co/acme' }, fakeCtx([{ not: 'array' }])), []);
  assert.deepEqual(await leverProvider.fetch({ name: 'Acme', careers_url: 'https://jobs.lever.co/acme' }, fakeCtx([[
    { text: 'Designer', hostedUrl: 'https://jobs.lever.co/acme/1', categories: { location: 'NYC' } },
    { text: 'Writer', hostedUrl: 'https://jobs.lever.co/acme/2' },
    { text: 'Bad', hostedUrl: 'mailto:x@example.test' },
    { hostedUrl: 'https://jobs.lever.co/acme/3' },
    null,
  ]])), [
    { title: 'Designer', url: 'https://jobs.lever.co/acme/1', company: 'Acme', location: 'NYC' },
    { title: 'Writer', url: 'https://jobs.lever.co/acme/2', company: 'Acme', location: '' },
  ]);
});

test('recruitee provider: per-tenant host guard, location assembly and null offers', async () => {
  assert.deepEqual(recruiteeProvider.detect({ careers_url: 'https://acme.recruitee.com/o/role' }), { url: 'https://acme.recruitee.com/api/offers/' });
  for (const careers_url of [undefined, 42, '', 'garbage', 'http://acme.recruitee.com', 'https://recruitee.com', 'https://a.b.recruitee.com', 'https://-x.recruitee.com', 'https://acme.recruitee.com.evil.example']) {
    assert.equal(recruiteeProvider.detect({ careers_url }), null, String(careers_url));
  }
  await assert.rejects(recruiteeProvider.fetch({ name: 'N', careers_url: 'https://evil.example' }, fakeCtx([])), /cannot derive API URL for N/);
  const ctx = fakeCtx([{ offers: [
    { title: 'PM', careers_url: 'https://acme.recruitee.com/o/pm', location: 'Amsterdam' },
    { title: 'Dev', url: 'https://acme.recruitee.com/o/dev', city: 'Utrecht', country: 'NL', remote: true },
    { title: 'Remote only', careers_url: 'https://acme.recruitee.com/o/r', remote: true },
    { title: 'Custom careers domain', careers_url: 'https://careers.bunq.com/o/engineer' },
    { title: 'Second custom domain', careers_url: 'https://jobs.channable.com/o/engineer' },
    { title: 'Plain http', careers_url: 'http://acme.recruitee.com/o/x' },
    { title: 'Malformed', careers_url: 'https://' },
    ...['file:///tmp/job', 'https://candidate:secret@careers.example/o/job', 'https://localhost./o/job', 'https://sub.localhost/o/job',
      'https://127.1/o/job', 'https://192.168.1.10/o/job', 'https://10.0.0.1/o/job', 'https://169.254.1.2/o/job',
      'https://[::1]/o/job', 'https://[fd00::1]/o/job', 'https://[fe80::1]/o/job',
    ].map(careers_url => ({ title: 'Invalid job URL', careers_url })),
    { title: 'Not a string', careers_url: 42 },
    { title: '', careers_url: 'https://acme.recruitee.com/o/untitled' },
    // Bug fixed: one null offer threw a TypeError and lost the whole board.
    null,
    'garbage',
  ] }]);
  assert.deepEqual(await recruiteeProvider.fetch({ name: 'Acme', careers_url: 'https://acme.recruitee.com' }, ctx), [
    { title: 'PM', url: 'https://acme.recruitee.com/o/pm', location: 'Amsterdam', company: 'Acme' },
    { title: 'Dev', url: 'https://acme.recruitee.com/o/dev', location: 'Utrecht, NL, Remote', company: 'Acme' },
    { title: 'Remote only', url: 'https://acme.recruitee.com/o/r', location: 'Remote', company: 'Acme' },
    { title: 'Custom careers domain', url: 'https://careers.bunq.com/o/engineer', location: '', company: 'Acme' },
    { title: 'Second custom domain', url: 'https://jobs.channable.com/o/engineer', location: '', company: 'Acme' },
  ]);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.deepEqual(parseRecruiteeResponse({}, 'X'), []);
  assert.deepEqual(parseRecruiteeResponse(null, 'X'), []);
  assert.deepEqual(parseRecruiteeResponse({ offers: [
    { title: 'Custom port', careers_url: 'https://acme.recruitee.com:8443/o/pm' },
  ] }, 'X'), []);
});

test('real-site Workday discovery stops at a rate limit and spaces fallback after a stale or empty board', async () => {
  const calls = [];
  const posting = await findWorkdayPosting(async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) throw new Error('HTTP 422');
    if (calls.length === 2) return { jobPostings: [] };
    return { jobPostings: [{ title: 'Engineer', externalPath: '/job/Remote/Engineer_R1' }] };
  }, null, async ms => assert.equal(ms, 15000));
  assert.deepEqual(calls.map(({ url }) => new URL(url).hostname.split('.')[0]), ['nvidia', 'mastercard', 'intel']);
  assert.ok(calls.every(({ init }) => init.method === 'POST'));
  assert.deepEqual(posting, { company: 'intel', title: 'Engineer', url: 'https://intel.wd1.myworkdayjobs.com/en-US/External/job/Remote/Engineer_R1/apply' });

  const diagnostics = { errors: [] };
  const rateLimited = await findWorkdayPosting(async () => { throw new Error('https://example.myworkdayjobs.com → 429'); }, diagnostics);
  assert.equal(rateLimited, undefined);
  assert.equal(diagnostics.errors.length, 1);
  assert.ok(diagnostics.errors.every(message => /\b429\b/.test(message)));
});

test('real-site Workday discovery: the finder reads with the app client, and a stale tenant does not hide a rate limit', async () => {
  const { getJson, documentChallenge, discoveryRateLimited } = await import('../benchmarks/benchmark-real-sites.mjs');
  assert.equal(discoveryRateLimited(['https://nvidia… → 429', 'https://mastercard… → 429', 'https://walmart… → 422']), true);
  assert.equal(discoveryRateLimited(['https://a → 422', 'https://b → 404']), false);
  assert.equal(discoveryRateLimited(['https://a → 429', 'fetch failed']), false);
  assert.equal(discoveryRateLimited([]), false);
  const original = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => { seen.push(init.headers); return new Response('{"jobPostings":[]}', { status: 200, headers: { 'content-type': 'application/json' } }); };
  try { await getJson('https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/External/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); }
  finally { globalThis.fetch = original; }
  assert.match(seen[0]['user-agent'], /^Mozilla\/5\.0 \(compatible; career-ops/);
  assert.equal(documentChallenge([{ status: 200, mitigated: '' }]), null);
  assert.deepEqual(documentChallenge([{ url: 'u', status: 403, mitigated: 'Block', ray: '' }]), { vendor: 'cloudflare', httpStatus: 403, mitigated: 'block', ray: null, url: 'u' });
});

test('real-sites strict evaluation fails broken public portals while tolerating Workday 429 or login walls', () => {
  const ok = evaluateRealSiteResults([
    { portal: 'greenhouse', opened: true, observation: 'ready', fields: 10 },
    { portal: 'lever', opened: true, observation: 'ready', fields: 21 },
    { portal: 'ashby', opened: true, observation: 'ready', fields: 13 },
    { portal: 'workday', opened: false, rateLimited: true, error: 'Public API rate-limited (HTTP 429).' },
  ]);
  assert.equal(ok.passed, true);
  assert.deepEqual(ok.failures, []);
  assert.equal(ok.warnings.length, 1);

  const workdayLogin = evaluateRealSiteResults([
    { portal: 'greenhouse', opened: true, observation: 'ready', fields: 8 },
    { portal: 'workday', opened: true, observation: 'login', fields: 0 },
  ]);
  assert.equal(workdayLogin.passed, true);
  assert.equal(workdayLogin.warnings.length, 1);

  const zeroFields = evaluateRealSiteResults([
    { portal: 'greenhouse', opened: true, observation: 'ready', fields: 0 },
    { portal: 'lever', opened: false, error: 'Navigation timeout' },
    { portal: 'workday', opened: false, error: 'Browser crashed' },
    { portal: 'workday', opened: true, observation: 'ready', fields: 0 },
  ]);
  assert.equal(zeroFields.passed, false);
  assert.equal(zeroFields.failures.length, 4);
  assert.match(zeroFields.failures[0], /greenhouse.*extracted 0 fields/);
  assert.match(zeroFields.failures[1], /lever.*failed to open/);
  assert.match(zeroFields.failures[2], /workday.*failed to open/);
  assert.match(zeroFields.failures[3], /workday.*extracted 0 fields/);

  assert.equal(evaluateRealSiteResults([]).passed, false);
});

test('smartrecruiters provider: paging by raw page size, URL rewriting, synthesized URLs and null postings', async () => {
  assert.deepEqual(smartRecruitersProvider.detect({ careers_url: 'https://careers.smartrecruiters.com/Acme1' }), { url: 'https://api.smartrecruiters.com/v1/companies/Acme1/postings?limit=100&offset=0&status=PUBLIC' });
  for (const careers_url of [undefined, '', 'nope', 'http://jobs.smartrecruiters.com/a', 'https://evil.example/a', 'https://jobs.smartrecruiters.com/']) {
    assert.equal(smartRecruitersProvider.detect({ careers_url }), null, String(careers_url));
  }
  await assert.rejects(smartRecruitersProvider.fetch({ name: 'Z' }, fakeCtx([])), /cannot derive API URL for Z/);

  // A full first page whose postings partly lack URLs still pages on; the short page ends it.
  const fullPage = Array.from({ length: 100 }, (_, i) => (i % 2
    ? { name: `Role ${i}`, ref: `https://api.smartrecruiters.com/v1/companies/Acme1/postings/${i}`, location: { city: 'Paris', country: 'FR', remote: i === 1 } }
    : { name: `Unlinked ${i}` }));
  const ctx = fakeCtx([{ content: fullPage }, { content: [{ name: 'Last', id: 'p 7', location: { fullLocation: 'Lyon, France' } }] }]);
  const jobs = await smartRecruitersProvider.fetch({ name: 'Acme Corp', careers_url: 'https://jobs.smartrecruiters.com/Acme1' }, ctx);
  assert.equal(ctx.calls.length, 2);
  assert.match(ctx.calls[1].url, /offset=100&status=PUBLIC$/);
  assert.equal(ctx.calls[1].opts.redirect, 'error');
  assert.equal(jobs.length, 51);
  assert.deepEqual(jobs[0], { title: 'Role 1', url: 'https://jobs.smartrecruiters.com/Acme1/1', location: 'Paris, FR, Remote', company: 'Acme Corp' });
  assert.deepEqual(jobs.at(-1), { title: 'Last', url: 'https://jobs.smartrecruiters.com/Acme1/p%207-last', location: 'Lyon, France', company: 'Acme Corp' });

  const endless = fakeCtx(() => ({ content: Array.from({ length: 100 }, () => ({ name: 'x' })) }));
  assert.deepEqual(await smartRecruitersProvider.fetch({ name: 'A', careers_url: 'https://jobs.smartrecruiters.com/A' }, endless), []);
  assert.equal(endless.calls.length, 50, 'paging stops at the safety cap');

  assert.deepEqual(parseSmartRecruitersResponse({ content: [
    { name: 'Foreign ref', id: 1, ref: 'https://evil.example/v1/companies/x/postings/1' },
    { name: 'Bad ref', ref: 'not a url' },
    { name: 'Odd ref path', id: 5, ref: 'https://api.smartrecruiters.com/v1/companies/x/other/5' },
    { name: 'Name slug', id: 2 },
    { name: 'Unsafe slug', id: 3 },
    { name: 'No id' },
    null,
    { id: 4 },
  ] }, 'Big Co!', 'bad slug'), [
    { title: 'Foreign ref', url: 'https://jobs.smartrecruiters.com/big-co/1-foreign-ref', location: '', company: 'Big Co!' },
    { title: 'Odd ref path', url: 'https://jobs.smartrecruiters.com/big-co/5-odd-ref-path', location: '', company: 'Big Co!' },
    { title: 'Name slug', url: 'https://jobs.smartrecruiters.com/big-co/2-name-slug', location: '', company: 'Big Co!' },
    { title: 'Unsafe slug', url: 'https://jobs.smartrecruiters.com/big-co/3-unsafe-slug', location: '', company: 'Big Co!' },
  ]);
  assert.deepEqual(parseSmartRecruitersResponse({ content: [{ name: 'x', id: 1 }] }, '', ''), []);
  assert.deepEqual(parseSmartRecruitersResponse({ content: [{ name: 'x', id: 1 }] }), []);
  assert.deepEqual(parseSmartRecruitersResponse({}, 'X'), []);
});

test('workable provider: feed derivation, host guard and markdown table parsing', async () => {
  assert.deepEqual(workableProvider.detect({ careers_url: 'https://apply.workable.com/acme/j/1' }), { url: 'https://apply.workable.com/acme/jobs.md' });
  for (const careers_url of [undefined, 7, 'bad', 'http://apply.workable.com/acme', 'https://evil.example/acme', 'https://apply.workable.com/']) {
    assert.equal(workableProvider.detect({ careers_url }), null, String(careers_url));
  }
  await assert.rejects(workableProvider.fetch({ name: 'W' }, fakeCtx([])), /cannot derive feed URL for W/);
  const feed = [
    '# Acme jobs',
    '| Title | Department | Location | Type | Salary | Posted | Details |',
    '|---|---|---|---|---|---|---|',
    '| Backend Engineer | Eng | Remote | Full-time | | 2026-11-01 | [View](https://apply.workable.com/acme/jobs/view/ABC.md) |',
    '| No location | Eng |  | Full-time | | 2026-11-01 | [View](https://apply.workable.com/acme/jobs/view/DEF) |',
    '| Posting page | Eng | Berlin | Full-time | | 2026-11-01 | [View](https://apply.workable.com/acme/j/GHI/) |',
    '| Title | x | x | x | x | x | [View](https://apply.workable.com/acme/jobs/view/header.md) |',
    '|  | x | x | x | x | x | [View](https://apply.workable.com/acme/jobs/view/untitled.md) |',
    '| Off domain | x | x | x | x | x | [View](https://evil.example/acme.md) |',
    '| Plain http | x | x | x | x | x | [View](http://apply.workable.com/acme/1.md) |',
    '| Not a URL | x | x | x | x | x | [View](not-a-url) |',
    '| Empty link | x | x | x | x | x | [View]() |',
    '| Short | [View](https://apply.workable.com/acme/jobs/view/short.md) |',
    '| No link row | x | x | x | x | x | none |',
  ].join('\n');
  const ctx = fakeCtx([feed]);
  assert.deepEqual(await workableProvider.fetch({ name: 'Acme', careers_url: 'https://apply.workable.com/acme' }, ctx), [
    { title: 'Backend Engineer', url: 'https://apply.workable.com/acme/j/ABC/', location: 'Remote', company: 'Acme' },
    { title: 'No location', url: 'https://apply.workable.com/acme/j/DEF/', location: '', company: 'Acme' },
    { title: 'Posting page', url: 'https://apply.workable.com/acme/j/GHI/', location: 'Berlin', company: 'Acme' },
  ]);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.deepEqual(parseWorkableMarkdown(null, 'X'), []);
});

test('local-parser provider: detection, argument expansion, JSON shapes, URL safety and failures', async () => {
  const script = path.join(temp, 'parser.mjs');
  writeFileSync(script, `
    const [mode, careers, company] = process.argv.slice(2);
    const jobs = [
      { title: ' Relative ', url: '/jobs/1', location: [' Berlin ', { name: 'Remote' }, '', { text: 'EU' }, {}] },
      { name: 'From name', jobUrl: 'https://example.test/2', company: 'Explicit Co', locations: { text: 'Paris' } },
      { title: 'Snake', job_url: 'https://example.test/3' },
      { title: 'Apply', applyUrl: 'https://example.test/4' },
      { title: 'Apply snake', apply_url: 'https://example.test/5' },
      { title: 'Script URL', url: 'javascript:alert(1)' },
      { title: 'Blank URL', url: '   ' },
      { title: 'Broken URL', url: 'http://[::1' },
      { title: '', url: 'https://example.test/6' },
      null,
      'garbage',
    ];
    const out = { array: jobs, jobs: { jobs }, results: { results: [{ title: careers + '|' + company, url: 'https://example.test/r' }] },
      invalid: 'not json', shape: { nothing: true }, null: null };
    if (mode === 'sleep') setTimeout(() => {}, 10000);
    else process.stdout.write(typeof out[mode] === 'string' ? out[mode] : JSON.stringify(out[mode]));
  `);
  const entry = (mode, extra = {}) => ({ name: 'Acme', careers_url: 'https://careers.example.test/list', parser: { command: process.execPath, args: [script, mode, '{careers_url}', '{company}'], ...extra } });

  assert.equal(localParser.detect({ name: 'x' }), null);
  assert.equal(localParser.detect({ name: 'x', parser: { command: 'node', args: ['/no/such/parser.py'] } }), null, 'a missing script is not claimed');
  assert.equal(localParser.detect({ name: 'x', parser: { command: 'node', script: '/no/such/{company}.mjs' } }), null);
  assert.deepEqual(localParser.detect(entry('array')), { url: 'https://careers.example.test/list' });
  assert.deepEqual(localParser.detect({ name: 'x', parser: { command: 'curl', args: ['--silent', 'https://x'] } }), { url: 'local-parser' }, 'no script argument: claimed by command');

  const jobs = await localParser.fetch(entry('array'));
  assert.deepEqual(jobs, [
    { title: 'Relative', url: 'https://careers.example.test/jobs/1', company: 'Acme', location: 'Berlin, Remote, EU' },
    { title: 'From name', url: 'https://example.test/2', company: 'Explicit Co', location: 'Paris' },
    { title: 'Snake', url: 'https://example.test/3', company: 'Acme', location: '' },
    { title: 'Apply', url: 'https://example.test/4', company: 'Acme', location: '' },
    { title: 'Apply snake', url: 'https://example.test/5', company: 'Acme', location: '' },
  ]);
  assert.equal((await localParser.fetch(entry('jobs'))).length, 5);
  assert.deepEqual(await localParser.fetch(entry('results')), [{ title: 'https://careers.example.test/list|Acme', url: 'https://example.test/r', company: 'Acme', location: '' }]);
  // The script form: parser.script is prepended and expanded like any argument.
  assert.equal((await localParser.fetch({ name: 'Acme', careers_url: 'https://careers.example.test/', parser: { command: process.execPath, script, args: ['results', '{careers_url}', '{company}'] } }))[0].title, 'https://careers.example.test/|Acme');
  // Without a careers URL, only absolute links survive.
  assert.equal((await localParser.fetch({ name: '', parser: { command: process.execPath, args: [script, 'array'] } })).some((job) => job.title === 'Relative'), false);

  await assert.rejects(localParser.fetch(entry('invalid')), /local parser returned invalid JSON/);
  await assert.rejects(localParser.fetch(entry('shape')), /must be an array or contain jobs\[\]\/results\[\]/);
  // Bug fixed: a parser printing `null` crashed with a TypeError instead of the shape error.
  await assert.rejects(localParser.fetch(entry('null')), /must be an array or contain jobs\[\]\/results\[\]/);
  await assert.rejects(localParser.fetch(entry('sleep', { timeout_ms: 150 })), (error) => error.killed === true);
  await assert.rejects(localParser.fetch(entry('array', { max_buffer_bytes: 10 })), /maxBuffer/);
  await assert.rejects(localParser.fetch({ name: 'x', parser: { command: path.join(temp, 'missing-binary') } }), { code: 'ENOENT' });
});

// ── portal-adapters/_shared.mjs (pure helpers) ───────────────────────────────
test('_shared: text normalization, URLs and host predicates', () => {
  assert.equal(shared.normalize('  Ｆull—Name  (Legal) '), 'full name legal');
  assert.equal(shared.normalize(null), '');
  assert.equal(shared.textMatches('Your Email Address *', ['email']), true);
  assert.equal(shared.textMatches('Phone', ['', 'email']), false);
  assert.equal(shared.contextUrl({ url: 'https://a' }), 'https://a');
  assert.equal(shared.contextUrl({ roleUrl: 'https://b' }), 'https://b');
  assert.equal(shared.contextUrl({ url: '' }), null);
  assert.equal(shared.contextUrl(), null);
  assert.equal(shared.liveUrl({ page: { url: () => 'https://live.example' }, url: 'https://given' }), 'https://live.example');
  assert.equal(shared.liveUrl({ page: { url: () => 'about:blank' }, url: 'https://given' }), 'https://given');
  assert.equal(shared.liveUrl({ page: { url: () => { throw new Error('closed'); } }, url: 'https://given' }), 'https://given');
  assert.equal(shared.liveUrl({ page: {}, roleUrl: 'https://role' }), 'https://role');
  const isAcme = (host) => host === 'acme.example';
  for (const [url, expected] of [
    ['https://acme.example/x', true], ['acme.example/path', true], ['acme.example:8443/path', true], ['HTTP://ACME.EXAMPLE', true],
    ['ftp://acme.example', false], ['javascript:alert(1)//acme.example', false], ['https://user:pw@acme.example', false],
    ['https://acme.example.evil.example', false], ['', false], ['   ', false], [42, false], ['https://[bad', false],
  ]) assert.equal(shared.httpUrlHostMatches(url, isAcme), expected, String(url));
  assert.equal(urlBelongsToAshby('https://jobs.ashbyhq.com/a'), true);
  assert.equal(urlBelongsToAshby('https://ashbyhq.com.evil.example'), false);
});

test('_shared: values, results, steps and the effective-type rule', async () => {
  const context = { profile: { email: 'profile@example.test', address: { city: 'Lisbon' } }, values: { email: 'values@example.test', 'Phone Number': '555', list: [1], skip: undefined } };
  assert.deepEqual(shared.valuesFrom(context), { email: 'values@example.test', 'address.city': 'Lisbon', 'Phone Number': '555', list: [1], skip: undefined });
  assert.deepEqual(shared.valuesFrom({ values: 'nope', profile: null }), {});
  assert.equal(shared.valueForAliases(context, ['email']), 'values@example.test');
  assert.equal(shared.valueForAliases(context, ['city']), 'Lisbon', 'matches a nested key by its last segment');
  assert.equal(shared.valueForAliases(context, ['phone number']), '555');
  assert.equal(shared.valueForAliases(context, ['skip', 'nothing']), undefined);
  assert.equal(shared.stepMarker('Application — Step 2 of 4'), 'Step 2 of 4');
  assert.equal(shared.stepMarker('page 3/5'), 'page 3/5');
  assert.equal(shared.stepMarker(null), null);
  assert.equal(shared.finalControlLabel('Next'), false);
  assert.equal(shared.finalControlLabel('Next', 'submit'), true);
  assert.equal(shared.finalControlLabel('Review and submit'), true);

  const filled = shared.resultForFill('ashby', 'https://jobs.ashbyhq.com/a', ['Email'], [], [], 'Step 1');
  assert.deepEqual([filled.status, filled.ok, filled.filledFields, filled.step], ['filled', true, ['Email'], 'Step 1']);
  const blocked = shared.resultForFill('ashby', null, [], ['phone'], ['dup', 'dup'], null);
  assert.deepEqual(blocked.blockers, ['dup', 'Required field has no approved value: phone.']);
  assert.equal(shared.unsupportedResult('ashby', 'x').action, 'inspect');
  assert.equal(shared.unsupportedResult('ashby', 'x', 'm', 'fill').action, 'fill');
  assert.deepEqual(shared.blockedResult('workday', 'continue', 'u', ['b'], { step: 'Step 1' }).step, 'Step 1');

  // EFFECTIVE_TYPE_SCRIPT, on element-shaped objects.
  const el = (tagName, declared, type, inForm = true) => ({ tagName, type, form: inForm ? {} : null, closest: () => null, getAttribute: () => declared });
  assert.equal(shared.EFFECTIVE_TYPE_SCRIPT(el('BUTTON', null, 'submit')), 'submit');
  assert.equal(shared.EFFECTIVE_TYPE_SCRIPT(el('BUTTON', null, 'submit', false)), '', 'a default button outside a form submits nothing');
  assert.equal(shared.EFFECTIVE_TYPE_SCRIPT(el('BUTTON', 'submit', 'submit', false)), 'submit');
  assert.equal(shared.EFFECTIVE_TYPE_SCRIPT(el('INPUT', 'IMAGE', 'image')), 'submit');
  assert.equal(shared.EFFECTIVE_TYPE_SCRIPT(el('BUTTON', 'button', 'button')), 'button');
  assert.equal(shared.EFFECTIVE_TYPE_SCRIPT(el('BUTTON', 'x', undefined)), 'submit', 'unreadable type fails closed');
  assert.equal(shared.EFFECTIVE_TYPE_SCRIPT(el('A', ' Submit ', undefined)), 'submit');
  assert.equal(shared.EFFECTIVE_TYPE_SCRIPT({ ...el('DIV', null, undefined, false), closest: () => ({}) }), '');
  assert.equal(await shared.effectiveType({ evaluate: async () => { throw new Error('detached'); } }), 'submit');
  const notALocator = { label: 'plain' };
  assert.equal(await shared.pinElement(notALocator), notALocator);
  assert.equal(await shared.pinElement({ elementHandle: async () => { throw new Error('gone'); } }), null);
});

test('_shared: resume upload and value filling report each failure', async () => {
  assert.deepEqual(await shared.uploadResume([], null), { blocker: 'No exact resume artifact was supplied.' });
  assert.match((await shared.uploadResume([], '/r.pdf')).blocker, /No unambiguous resume upload/);
  assert.match((await shared.uploadResume([{}, {}], '/r.pdf')).blocker, /Multiple resume upload controls/);
  assert.match((await shared.uploadResume([{ locator: { setInputFiles: async () => { throw new Error('x'); } } }], '/r.pdf')).blocker, /could not be uploaded/);
  assert.deepEqual(await shared.uploadResume([{ locator: { setInputFiles: async () => {} } }], '/r.pdf'), { uploaded: true, label: 'resume upload' });
  assert.deepEqual(await shared.uploadResume([{ label: 'CV', locator: { setInputFiles: async () => {} } }], '/r.pdf'), { uploaded: true, label: 'CV' });

  const calls = [];
  const fake = (type, tag, options = []) => ({
    getAttribute: async () => type,
    evaluate: async (fn) => (fn.toString().includes('options') ? options : tag),
    check: async () => calls.push('check'), uncheck: async () => calls.push('uncheck'),
    selectOption: async (value) => calls.push(['select', value]), fill: async (value) => calls.push(['fill', value]),
  });
  await shared.fillValue(fake('checkbox', 'input'), 'Yes');
  await shared.fillValue(fake('checkbox', 'input'), false);
  await shared.fillValue(fake('radio', 'input'), 'no');
  await shared.fillValue(fake('radio', 'input'), true);
  await shared.fillValue(fake(null, 'select', ['United States', 'Canada']), 'canada');
  await shared.fillValue(fake(null, 'select', ['United States of America']), 'united states');
  await assert.rejects(shared.fillValue(fake(null, 'select', ['Canada']), 'Narnia'), /no select option matches Narnia/);
  await shared.fillValue(fake('text', 'input'), 42);
  assert.deepEqual(calls, ['check', 'uncheck', 'check', ['select', { label: 'Canada' }], ['select', { label: 'United States of America' }], ['fill', '42']]);
});

// ── browser-backed portal adapters ───────────────────────────────────────────
const ASHBY_URL = 'https://jobs.ashbyhq.com/acme/123/application';
const WORKDAY_URL = 'https://acme.wd1.myworkdayjobs.com/en-US/careers/job/1/apply';
const CUSTOM_URL = 'https://careers.custom-employer.example/apply';
const OFF_HOST = 'https://evil.example/apply';

async function routedPage(documents) {
  const page = await browser.newPage();
  await page.route('**/*', (route) => {
    const body = documents[route.request().url()];
    return body ? route.fulfill({ contentType: 'text/html', body }) : route.abort();
  });
  return page;
}

// Wrap a real page so its URL can be scripted call by call: the adapters read only
// page.locator() and page.url(), so this is how a mid-action navigation looks to them.
function scriptedUrl(page, urls) {
  let call = 0;
  return { locator: (...args) => page.locator(...args), url: () => urls[Math.min(call++, urls.length - 1)] };
}

const ashbyForm = ({ buttons = '<button type="button">Save draft</button><button type="button">Continue</button>', extra = '' } = {}) => `<!doctype html><title>Apply</title>
  <main><p>Step 1 of 3</p>
    <label for="name">Full name</label><input id="name">
    <label for="email">Email</label><input id="email" type="email">
    <label for="country">Country</label><select id="country"><option>United States</option></select>
    <label for="resume">Resume</label><input id="resume" type="file" name="resume">
    ${extra}${buttons}
  </main>`;

test('ashby adapter: a field that cannot be filled is a blocker, not a filled field', async () => {
  // Bug fixed (Ashby and Workday): fillValue's failure was caught and reported as a
  // blocker, and the field was then still pushed to filledFields, so one result said
  // both "Could not fill Ashby field: country." and that Country had been filled.
  const resume = path.join(temp, 'resume.pdf');
  writeFileSync(resume, '%PDF-1.4 synthetic');
  const page = await routedPage({ [ASHBY_URL]: ashbyForm() });
  try {
    await page.goto(ASHBY_URL);
    const result = await ashbyAdapter.fill({ page, url: ASHBY_URL, values: { fullName: 'Test Candidate', email: 'candidate@example.test', country: 'Narnia' }, artifacts: { resume: { path: resume } } });
    assert.equal(result.status, 'blocked');
    assert.deepEqual(result.blockers, ['Could not fill Ashby field: country.']);
    assert.deepEqual(result.filledFields, ['Full name', 'Email', 'Resume | resume']);
    assert.equal(await page.locator('#name').inputValue(), 'Test Candidate');
    assert.equal(await page.locator('#resume').evaluate((input) => input.files[0].name), 'resume.pdf');

    const clean = await ashbyAdapter.fill({ page, url: ASHBY_URL, values: { fullName: 'T C', country: 'United States' }, artifacts: { resumePath: resume } });
    assert.equal(clean.status, 'filled');
    assert.equal(clean.step, 'Step 1 of 3');
  } finally { await page.close(); }
});

test('ashby adapter: repeaters report unsupported sections, bad rows, unmapped keys, ambiguity and failures', async () => {
  const extra = `
    <label for="company">Company</label><input id="company">
    <label for="title">Job title</label><input id="title">
    <label for="degree">Degree</label><select id="degree"><option>BSc</option></select>
    <label for="school1">School</label><input id="school1"><label for="school2">School</label><input id="school2">`;
  const page = await routedPage({ [ASHBY_URL]: ashbyForm({ extra }) });
  try {
    await page.goto(ASHBY_URL);
    const result = await ashbyAdapter.fill({ page, url: ASHBY_URL, resumePath: null, repeaters: {
      experience: [{ company: 'Acme', title: 'Engineer', startDate: '2020-01', description: '', bogus: 'x' }, null],
      education: [{ degree: 'PhD', school: 'Synthetic U' }],
      skills: [{ name: 'x' }],
      awards: 'not rows',
    } });
    assert.equal(result.status, 'blocked');
    assert.deepEqual(result.filledFields, ['Company', 'Job title']);
    assert.deepEqual(result.missingFields, ['experience.startDate']);
    for (const blocker of [
      'No exact resume artifact was supplied.',
      'Unmapped Ashby repeater field requires review: experience.bogus.',
      'Invalid Ashby repeater row: experience.',
      'Could not fill Ashby repeater field: education.degree.',
      'Ambiguous Ashby repeater control: education.school.',
      'Unsupported or ambiguous Ashby repeater: skills.',
      'Unsupported or ambiguous Ashby repeater: awards.',
    ]) assert.ok(result.blockers.includes(blocker), blocker);
    assert.equal(await page.locator('#company').inputValue(), 'Acme');

    const ambiguous = await ashbyAdapter.fill({ page, url: ASHBY_URL, values: { email: 'x@example.test' }, repeaterValues: {} });
    assert.ok(ambiguous.blockers.includes('No exact resume artifact was supplied.'));
  } finally { await page.close(); }
});

test('ashby adapter: inspect, guarded actions and safety blockers', async () => {
  const docs = {
    [ASHBY_URL]: ashbyForm(),
    'https://jobs.ashbyhq.com/acme/none': ashbyForm({ buttons: '' }),
    'https://jobs.ashbyhq.com/acme/two': ashbyForm({ buttons: '<button type="button">Save draft</button><button type="button">Save for later</button><button type="button">Next</button><button type="button">Continue</button>' }),
    'https://jobs.ashbyhq.com/acme/auth': ashbyForm({ extra: '<p>Please sign in to continue</p>' }),
    'https://jobs.ashbyhq.com/acme/final': ashbyForm({ buttons: '<button type="button">Submit application</button>' }),
    'https://jobs.ashbyhq.com/acme/empty': '<!doctype html><p>Nothing here</p>',
  };
  const page = await routedPage(docs);
  try {
    await page.goto(ASHBY_URL);
    const inspected = await ashbyAdapter.inspect({ page });
    assert.deepEqual([inspected.status, inspected.step, inspected.missingFields], ['ready', 'Step 1 of 3', []]);
    assert.equal(inspected.message, '4 visible Ashby controls inspected.');
    const saved = await ashbyAdapter.saveDraft({ page });
    assert.deepEqual([saved.status, saved.saved, saved.message], ['saved_draft', true, 'Clicked safe Ashby draft-save control: Save draft.']);
    const continued = await ashbyAdapter.continue({ page });
    assert.deepEqual([continued.status, continued.step], ['review_ready', 'Step 1 of 3']);

    await page.goto('https://jobs.ashbyhq.com/acme/empty');
    assert.deepEqual((await ashbyAdapter.inspect({ page })).missingFields, ['fullName', 'email']);

    await page.goto('https://jobs.ashbyhq.com/acme/none');
    assert.deepEqual((await ashbyAdapter.saveDraft({ page })).blockers, ['No safe Ashby draft-save control was found.']);
    assert.deepEqual((await ashbyAdapter.continue({ page })).blockers, ['No unambiguous Ashby continuation marker was found.']);
    await page.goto('https://jobs.ashbyhq.com/acme/two');
    assert.deepEqual((await ashbyAdapter.saveDraft({ page })).blockers, ['Ambiguous Ashby draft-save controls; candidate review is required.']);
    assert.deepEqual((await ashbyAdapter.continue({ page })).blockers, ['Multiple Ashby continuation markers were found.']);
    await page.goto('https://jobs.ashbyhq.com/acme/auth');
    assert.match((await ashbyAdapter.fill({ page, values: { fullName: 'x' } })).blockers[0], /Authentication, OTP, or CAPTCHA/);
    await page.goto('https://jobs.ashbyhq.com/acme/final');
    const final = await ashbyAdapter.continue({ page });
    assert.equal(final.status, 'blocked');
    assert.match(final.blockers[0], /Final-submit control detected and intentionally untouched: Submit application\./);
  } finally { await page.close(); }
});

test('ashby and workday adapters: off-host pages are refused with the requested action', async () => {
  // Bug fixed: unsupportedResult always reported action "inspect", so a refused fill,
  // save or continue was recorded as an inspection.
  for (const adapter of [ashbyAdapter, workdayAdapter]) {
    for (const action of ['inspect', 'fill', 'saveDraft', 'continue']) {
      const result = await adapter[action]({ url: OFF_HOST });
      assert.equal(result.status, 'unsupported');
      assert.equal(result.action, { saveDraft: 'save_draft' }[action] || action, `${adapter.id}.${action}`);
      assert.deepEqual(result.blockers, ['URL is outside this adapter family.']);
    }
  }
});

test('ashby adapter: a page that navigates away mid-action stops touching fields and clicks nothing', async () => {
  const page = await routedPage({ [ASHBY_URL]: ashbyForm({ extra: '<label for="company">Company</label><input id="company">' }) });
  try {
    await page.goto(ASHBY_URL);
    const values = { fullName: 'Test Candidate', email: 'candidate@example.test' };
    // Off host before the first field.
    const early = await ashbyAdapter.fill({ page: scriptedUrl(page, [ASHBY_URL, OFF_HOST]), values });
    assert.deepEqual(early.filledFields, []);
    assert.ok(early.blockers.includes('The page left the Ashby host during the fill; no further fields were touched.'));
    // Off host between matching a field and filling it.
    const between = await ashbyAdapter.fill({ page: scriptedUrl(page, [ASHBY_URL, ASHBY_URL, OFF_HOST]), values });
    assert.deepEqual(between.filledFields, []);
    // Off host before a repeater field is filled.
    const repeater = await ashbyAdapter.fill({ page: scriptedUrl(page, [ASHBY_URL, ASHBY_URL, ASHBY_URL, ASHBY_URL, OFF_HOST]), repeaters: { experience: [{ company: 'Acme' }] } });
    assert.ok(repeater.blockers.includes('The page left the Ashby host during the fill; no further fields were touched.'));
    assert.equal(await page.locator('#company').inputValue(), '');

    for (const [action, enumName] of [['saveDraft', 'save_draft'], ['continue', 'continue']]) {
      const moved = await ashbyAdapter[action]({ page: scriptedUrl(page, [ASHBY_URL, OFF_HOST]) });
      assert.deepEqual([moved.status, moved.action, moved.url, moved.blockers], ['unsupported', enumName, OFF_HOST, ['The page left the Ashby host; nothing was clicked.']]);
    }
  } finally { await page.close(); }
});

test('workday adapter: a failed fill and the save/continue off-host refusals', async () => {
  const workdayForm = (buttons = '<button type="button">Save for later</button><button type="button">Next</button>') => `<!doctype html><main><p>Page 2 of 5</p>
    <label for="email">Email address</label><input id="email">
    <label for="phone1">Phone</label><input id="phone1"><label for="phone2">Phone</label><input id="phone2">
    <label for="country">Country</label><select id="country"><option>Canada</option></select>
    <label for="company">Company</label><input id="company">
    <label for="degree">Degree</label><select id="degree"><option>BSc</option></select>
    <label for="school1">School</label><input id="school1"><label for="school2">School</label><input id="school2">
    ${buttons}</main>`;
  const page = await routedPage({
    [WORKDAY_URL]: workdayForm(),
    [`${WORKDAY_URL}?none`]: workdayForm(''),
    [`${WORKDAY_URL}?two`]: workdayForm('<button type="button">Save</button><button type="button">Save draft</button><button type="button">Next</button><button type="button">Continue</button>'),
  });
  try {
    await page.goto(WORKDAY_URL);
    const result = await workdayAdapter.fill({ page, values: { email: 'a@example.test', country: 'Narnia', phone: '555', city: 'Lisbon' }, repeaters: {
      experience: [{ company: 'Acme', title: 'Engineer', bogus: 'x', endDate: '' }, null],
      education: [{ degree: 'PhD', school: 'Synthetic U' }],
      workExperience: [{ company: 'Ignored' }],
      notRows: 'x',
    } });
    assert.ok(result.blockers.includes('Could not fill Workday field: country.'));
    assert.equal(result.filledFields.includes('Country'), false);
    assert.deepEqual(result.filledFields, ['Email address', 'Company']);
    assert.deepEqual(result.missingFields, ['city', 'experience.title']);
    for (const blocker of [
      'Ambiguous Workday field control: phone.',
      'Unmapped Workday repeater field requires review: experience.bogus.',
      'Unsupported or ambiguous Workday repeater: experience.',
      'Could not fill Workday repeater field: education.degree.',
      'Ambiguous Workday repeater control: education.school.',
      'Unsupported or ambiguous Workday repeater: workExperience.',
    ]) assert.ok(result.blockers.includes(blocker), blocker);
    const early = await workdayAdapter.fill({ page: scriptedUrl(page, [WORKDAY_URL, OFF_HOST]), values: { email: 'b@example.test' } });
    assert.ok(early.blockers.includes('The page left the Workday host during the fill; no further fields were touched.'));
    const between = await workdayAdapter.fill({ page: scriptedUrl(page, [WORKDAY_URL, WORKDAY_URL, OFF_HOST]), values: { email: 'b@example.test' } });
    assert.deepEqual(between.filledFields, []);
    const repeater = await workdayAdapter.fill({ page: scriptedUrl(page, [WORKDAY_URL, WORKDAY_URL, WORKDAY_URL, WORKDAY_URL, OFF_HOST]), repeaterValues: { experience: [{ company: 'Late' }] } });
    assert.ok(repeater.blockers.includes('The page left the Workday host during the fill; no further fields were touched.'));
    assert.equal(await page.locator('#email').inputValue(), 'a@example.test');
    assert.equal(await page.locator('#company').inputValue(), 'Acme');
    await page.goto(`${WORKDAY_URL}?none`);
    assert.deepEqual((await workdayAdapter.saveDraft({ page })).blockers, ['No safe Workday draft-save control was found.']);
    assert.deepEqual((await workdayAdapter.continue({ page })).blockers, ['No unambiguous Workday continuation marker was found.']);
    await page.goto(`${WORKDAY_URL}?two`);
    assert.deepEqual((await workdayAdapter.saveDraft({ page })).blockers, ['Ambiguous Workday draft-save controls; candidate review is required.']);
    assert.deepEqual((await workdayAdapter.continue({ page })).blockers, ['Multiple Workday continuation markers were found.']);
    await page.goto(WORKDAY_URL);
    const moved = await workdayAdapter.saveDraft({ page: scriptedUrl(page, [WORKDAY_URL, OFF_HOST]) });
    assert.deepEqual([moved.status, moved.action], ['unsupported', 'save_draft']);
    const stopped = await workdayAdapter.continue({ page: scriptedUrl(page, [WORKDAY_URL, OFF_HOST]) });
    assert.deepEqual([stopped.status, stopped.action], ['unsupported', 'continue']);
  } finally { await page.close(); }
});

test('generic adapter: only an explicitly custom portal gets generic controls', async () => {
  for (const action of ['inspect', 'fill', 'saveDraft', 'continue']) {
    const unknown = await genericAdapter[action]({ url: CUSTOM_URL });
    assert.equal(unknown.status, 'unsupported');
    assert.match(unknown.blockers[0], /configured for unknown; generic field mapping and navigation are disabled/);
    const known = await genericAdapter[action]({ url: 'https://acme.icims.com/jobs/1' });
    assert.match(known.blockers[0], /configured for icims;/);
  }
  assert.equal((await genericAdapter.inspect()).status, 'unsupported');
  assert.equal(genericAdapter.matches(), true);

  const page = await routedPage({ [CUSTOM_URL]: `<!doctype html><main><p>Step 1 of 2</p>
    <label for="email">Email</label><input id="email" required>
    <button type="button">Save draft</button><button type="button">Next</button></main>` });
  try {
    await page.goto(CUSTOM_URL);
    const context = { page, url: CUSTOM_URL, portalFamily: 'custom', values: { email: 'candidate@example.test' } };
    const inspected = await genericAdapter.inspect(context);
    assert.equal(inspected.status, 'ready');
    assert.equal(inspected.portalFamily, 'custom');
    const filled = await genericAdapter.fill(context);
    assert.equal(filled.status, 'filled', JSON.stringify(filled.blockers));
    assert.equal(await page.locator('#email').inputValue(), 'candidate@example.test');
    assert.equal((await genericAdapter.saveDraft({ ...context, portal: 'CUSTOM', portalFamily: undefined })).status, 'saved_draft');
    assert.equal((await genericAdapter.continue(context)).ok, true);
  } finally { await page.close(); }
});

test('portal adapter index: dedicated adapters first, explicit custom, family of the fallback', () => {
  assert.deepEqual(PORTAL_ADAPTERS.map((adapter) => adapter.id), [workdayAdapter.id, ashbyAdapter.id, greenhouseAdapter.id, leverAdapter.id, genericAdapter.id]);
  assert.equal(detectPortalAdapter({ url: WORKDAY_URL }), workdayAdapter);
  assert.equal(detectPortalAdapter({ url: ASHBY_URL }), ashbyAdapter);
  assert.equal(detectPortalAdapter({ url: 'https://job-boards.greenhouse.io/acme/jobs/1' }), greenhouseAdapter);
  assert.equal(detectPortalAdapter({ url: 'https://jobs.lever.co/acme/1' }), leverAdapter);
  assert.equal(detectPortalAdapter({ url: ASHBY_URL, portalFamily: ' Custom ' }), genericAdapter, 'explicit custom wins over the URL');
  assert.equal(detectPortalAdapter({ portal: 'custom' }), genericAdapter);
  assert.equal(detectPortalAdapter({ url: CUSTOM_URL }), genericAdapter);
  assert.equal(detectPortalAdapter(), genericAdapter);
  assert.equal(detectPortalAdapter(null), genericAdapter);
  assert.equal(portalFamilyForAdapter(ashbyAdapter), 'ashby');
  assert.equal(portalFamilyForAdapter(genericAdapter, { url: 'https://acme.icims.com/x' }), 'icims');
  assert.equal(portalFamilyForAdapter({ id: genericAdapter.id }, { portalFamily: 'custom' }), 'custom');
  assert.equal(portalFamilyForAdapter({ id: 'other' }), 'unknown');
  assert.equal(portalFamilyForAdapter(null), 'unknown');
  assert.equal(detectPortalFamily({ url: WORKDAY_URL }), 'workday');
});

// ── a Node DOM built from a Chromium snapshot ────────────────────────────────
// The snapshot keeps exactly what the page functions read: attributes, text, the
// computed display/visibility, offsetParent, checkVisibility() and form-control
// properties. Selectors are compound-only (with comma lists and :not()); anything
// else throws, so an unsupported selector can never silently match nothing.
const SNAPSHOT = () => {
  const props = ['name', 'type', 'value', 'placeholder', 'maxLength', 'required', 'disabled', 'checked'];
  const walk = (node) => {
    if (node.nodeType === 3) return { text: node.textContent };
    if (node.nodeType !== 1) return null;
    const style = getComputedStyle(node);
    const own = { display: style.display, visibility: style.visibility, hidden: node.hidden, offsetParentNull: node.offsetParent === null, visible: node.checkVisibility() };
    for (const key of props) if (key in node) own[key] = node[key];
    return { tag: node.tagName.toLowerCase(), attrs: Object.fromEntries([...node.attributes].map((a) => [a.name, a.value])), props: own, children: [...node.childNodes].map(walk).filter(Boolean) };
  };
  return { title: document.title, root: walk(document.documentElement) };
};

function splitTop(text) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '[' || c === '(') depth += 1;
    else if (c === ']' || c === ')') depth -= 1;
    else if (c === ',' && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

const compiled = new Map();
function parseCompound(source) {
  if (compiled.has(source)) return compiled.get(source);
  const out = { tag: null, id: null, classes: [], attrs: [], nots: [] };
  let rest = source.trim();
  const tag = rest.match(/^([a-zA-Z][\w-]*|\*)/);
  if (tag) { out.tag = tag[1].toLowerCase(); rest = rest.slice(tag[0].length); }
  while (rest) {
    let m;
    if ((m = rest.match(/^\.([\w-]+)/))) out.classes.push(m[1]);
    else if ((m = rest.match(/^#([\w-]+)/))) out.id = m[1];
    else if ((m = rest.match(/^\[\s*([\w-]+)\s*(?:([*^$]?=)\s*("(?:[^"\\]|\\.)*"|'[^']*'|[^\]\s]+)\s*(i)?)?\s*\]/))) {
      const raw = m[3] ?? null;
      const value = raw === null ? null : raw.replace(/^["']|["']$/g, '').replace(/\\(.)/g, '$1');
      out.attrs.push({ name: m[1].toLowerCase(), op: m[2] || null, value, i: Boolean(m[4]) });
    } else if (rest.startsWith(':not(')) {
      let depth = 0;
      let end = -1;
      for (let i = 4; i < rest.length; i += 1) {
        if (rest[i] === '(') depth += 1;
        else if (rest[i] === ')' && --depth === 0) { end = i; break; }
      }
      out.nots.push(...splitTop(rest.slice(5, end)).map(parseCompound));
      m = [rest.slice(0, end + 1)];
    } else throw new Error(`fake DOM: unsupported selector "${source}"`);
    rest = rest.slice(m[0].length);
  }
  compiled.set(source, out);
  return out;
}

function matchCompound(el, c) {
  if (c.tag && c.tag !== '*' && el.localName !== c.tag) return false;
  if (c.id && el.getAttribute('id') !== c.id) return false;
  const classes = (el.getAttribute('class') || '').split(/\s+/);
  if (!c.classes.every((name) => classes.includes(name))) return false;
  for (const a of c.attrs) {
    let have = el.getAttribute(a.name);
    if (have === null) return false;
    if (!a.op) continue;
    let want = a.value;
    // HTML matches the type attribute case-insensitively, like an `i` flag.
    if (a.i || a.name === 'type') { have = have.toLowerCase(); want = want.toLowerCase(); }
    if (a.op === '=' && have !== want) return false;
    if (a.op === '*=' && !have.includes(want)) return false;
    if (a.op === '^=' && !have.startsWith(want)) return false;
    if (a.op === '$=' && !have.endsWith(want)) return false;
  }
  return !c.nots.some((n) => matchCompound(el, n));
}

class FakeText {
  constructor(text, parent) { this.nodeType = 3; this.textContent = text; this.parentElement = parent; }
}

class FakeElement {
  constructor(doc, data, parent) {
    this.ownerDocument = doc;
    this.nodeType = 1;
    this.localName = data.tag;
    this.tagName = data.tag.toUpperCase();
    this.attrs = new Map(Object.entries(data.attrs));
    this.parentElement = parent;
    this.snapshot = data.props;
    this.hidden = data.props.hidden;
    for (const key of ['name', 'type', 'value', 'placeholder', 'maxLength', 'required', 'disabled', 'checked']) if (key in data.props) this[key] = data.props[key];
    this.childNodes = data.children.map((child) => ('text' in child ? new FakeText(child.text, this) : new FakeElement(doc, child, this)));
  }
  get id() { return this.getAttribute('id') || ''; }
  get offsetParent() { return this.snapshot.offsetParentNull ? null : (this.parentElement || this); }
  get textContent() { return this.childNodes.map((node) => node.textContent).join(''); }
  get innerText() { return this.textContent; }
  get options() { return this.localName === 'select' ? this.querySelectorAll('option') : undefined; }
  get labelable() { return ['input', 'select', 'textarea', 'button'].includes(this.localName); }
  get form() { return this.labelable ? this.closest('form') : undefined; }
  get labels() {
    if (!this.labelable) return undefined;
    const found = this.id ? this.ownerDocument.querySelectorAll(`label[for="${this.id}"]`) : [];
    const wrapping = this.closest('label');
    if (wrapping && !found.includes(wrapping)) found.push(wrapping);
    return found;
  }
  *descendants() { for (const node of this.childNodes) if (node.nodeType === 1) { yield node; yield* node.descendants(); } }
  checkVisibility() { return this.snapshot.visible; }
  getAttribute(name) { return this.attrs.has(name.toLowerCase()) ? this.attrs.get(name.toLowerCase()) : null; }
  setAttribute(name, value) { this.attrs.set(name.toLowerCase(), String(value)); }
  matches(selector) { return splitTop(selector).some((part) => matchCompound(this, parseCompound(part))); }
  closest(selector) { for (let el = this; el; el = el.parentElement) if (el.matches(selector)) return el; return null; }
  querySelectorAll(selector) { return [...this.descendants()].filter((el) => el.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function fakeDocument(snapshot) {
  const doc = { title: snapshot.title };
  doc.documentElement = new FakeElement(doc, snapshot.root, null);
  doc.body = doc.documentElement.childNodes.find((node) => node.localName === 'body') || null;
  doc.querySelectorAll = (selector) => [doc.documentElement, ...doc.documentElement.descendants()].filter((el) => el.matches(selector));
  doc.querySelector = (selector) => doc.querySelectorAll(selector)[0] || null;
  doc.getElementById = (id) => doc.querySelector(`[id="${id}"]`);
  return doc;
}

async function inFakeDom(doc, fn) {
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, CSS: globalThis.CSS, window: globalThis.window };
  Object.assign(globalThis, {
    document: doc,
    getComputedStyle: (el) => ({ display: el.snapshot.display, visibility: el.snapshot.visibility }),
    CSS: { escape: (value) => String(value).replace(/["\\]/g, '\\$&') },
    window: { scrolled: 0, scrollBy(x, y) { this.scrolled += y; } },
  });
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
  }
}

async function snapshotPage(html) {
  const page = await browser.newPage();
  await page.setContent(html);
  const doc = fakeDocument(await page.evaluate(SNAPSHOT));
  return { page, doc };
}

const FORM = `<!doctype html><title>Synthetic application</title><style>.gone{display:none}.ghost{visibility:hidden}</style>
<form>
  <input aria-label="First name" name="first" required maxlength="40" value="Prefilled">
  <span id="ln-label">Last name</span><input aria-labelledby="ln-label" name="last" aria-required="true">
  <input aria-label="0a1b2c3d-1111-2222-3333-444455556666" id="uuid" name="uuid-field"><label for="uuid">Preferred <b>name</b><span class="gone">hidden helper</span><span hidden>also hidden</span></label>
  <label>Gender <select name="gender"><option>Select...</option><option>Prefer not to say</option><option>Woman</option></select></label>
  <div class="ashby-application-form-field-entry"><div class="ashby-application-form-question-title">Why <i>us</i>?</div><textarea name="why"></textarea></div>
  <div><div><h4>Portfolio link</h4><div><input type="url" name="portfolio"></div></div></div>
  <input type="checkbox" class="gone" aria-label="Subscribe">
  <input type="password" aria-label="Password"><input type="hidden" name="token"><input type="submit"><input type="button"><input type="image"><input type="reset">
  <input class="gone" aria-label="Invisible">
  <div aria-hidden="true"><input aria-label="Hidden question"></div>
  <div inert><input aria-label="Inactive question"></div>
  <div class="autofill-widget"><input type="file" aria-label="Autofill from resume"></div>
  <input type="file" class="gone" aria-label="Resume">
  <div class="select__container"><label class="select__label">Country</label><input role="combobox" aria-label="Country"><input class="select__input-dummy" name="dummy"></div>
  <div contenteditable="true" aria-label="Cover letter"></div>
  <fieldset><legend>Are you over 18?</legend><label><input type="radio" name="adult" value="yes">Yes</label><label><input type="radio" name="adult" value="no">No</label></fieldset>
  <div role="radiogroup" aria-label="Preferred shift"><label><input type="radio" name="shift" value="day">Day</label><label><input type="radio" name="shift" value="night">Night</label></div>
  <span id="remote-q">Open to remote?</span><div role="radiogroup" aria-labelledby="remote-q"><label><input type="radio" name="remote" value="y">Remote yes</label></div>
  <div class="question"><div class="question-title">Start date flexibility</div><div><label><input type="radio" name="flex" value="1">Flexible</label><label><input type="radio" name="flex" value="2">Fixed</label></div></div>
  <div class="opts"><span><label><input type="radio" name="bare" value="b1">B1</label></span></div>
  <select aria-label="Team"><option>-- choose --</option><option>Platform</option><option></option></select>
</form>`;

// Controls with no label anywhere on the page fall back to placeholder, then name.
// (They are on their own page: the ancestor walk in labelFor searches whole ancestor
// subtrees, so on a page with any <label> an unlabeled control borrows the first one.)
const FALLBACKS = `<!doctype html><title>Fallbacks</title>
  <div><input placeholder="Mobile phone" type="tel"></div>
  <div><input placeholder="e.g. Jane" name="nickname"></div>
  <div><input type="email" name="email_address"></div>
  <div><input type="number"></div>
  <div><input type="date" placeholder="Start typing..."></div>
  <div><input aria-label="Select an option" name="0a1b2c3d-1111-2222-3333-444455556666"></div>
  <div><input type="radio" value="orphan"></div>`;

test('upstream extractForm: Chromium and the snapshot DOM agree on a broad synthetic form', async () => {
  const { page, doc } = await snapshotPage(FORM);
  try {
    const inBrowser = await extractForm(page);
    const inNode = await extractForm({ evaluate: (fn) => inFakeDom(doc, fn), url: () => page.url() });
    assert.deepEqual(inNode, inBrowser);
    // Every control was tagged in place for the fill phase, in both DOMs.
    assert.equal(await page.locator('[data-co-field]').count(), doc.querySelectorAll('[data-co-field]').length);
    const byLabel = Object.fromEntries(inBrowser.fields.map((field) => [field.label, field]));
    assert.equal(inBrowser.title, 'Synthetic application');
    assert.deepEqual(byLabel['First name'], { id: 'co0', type: 'text', label: 'First name', required: true, maxLength: 40, value: 'Prefilled', nativeId: undefined, nativeName: 'first' });
    assert.equal(byLabel['Last name'].required, true);
    assert.ok(byLabel['Preferred name'], 'a UUID aria-label falls through to the label, minus hidden helper text');
    assert.deepEqual(byLabel.Gender.options, ['Prefer not to say', 'Woman']);
    assert.equal(byLabel['Why us?'].type, 'textarea');
    assert.equal(byLabel['Portfolio link'].type, 'url');
    assert.deepEqual(byLabel.Country, { id: byLabel.Country.id, type: 'select', combobox: true, label: 'Country', required: false, options: [], nativeId: undefined, nativeName: undefined });
    assert.equal(byLabel['Cover letter'].type, 'text');
    assert.deepEqual(byLabel['Are you over 18?'].options, ['Yes', 'No']);
    assert.deepEqual(byLabel['Preferred shift'].options, ['Day', 'Night']);
    assert.equal(byLabel['Open to remote?'].type, 'radio');
    assert.deepEqual(byLabel['Start date flexibility'].options, ['Flexible', 'Fixed']);
    assert.deepEqual(byLabel.Team.options, ['Platform']);
    const labels = inBrowser.fields.map((field) => field.label);
    for (const absent of ['Password', 'Invisible', 'Hidden question', 'Inactive question', 'Autofill from resume']) {
      assert.equal(labels.includes(absent), false, absent);
    }
    assert.ok(inBrowser.fields.some((field) => field.type === 'file' && field.label === 'Resume'), 'a hidden resume upload is still a field');
    assert.ok(inBrowser.fields.some((field) => field.type === 'checkbox' && field.label === 'Subscribe'), 'hidden checkboxes are kept');
    assert.equal(byLabel.bare.type, 'radio', 'a radio group with no question falls back to its name');
    assert.equal(inBrowser.fields.filter((field) => field.nativeName === 'dummy').length, 0, 'the react-select dummy input is dropped');
    // Radio ids stay dense: a second option of a seen group does not consume an id.
    assert.deepEqual(inBrowser.fields.map((field) => field.id), inBrowser.fields.map((_, i) => `co${i}`));
  } finally { await page.close(); }

  const fallbacks = await snapshotPage(FALLBACKS);
  try {
    const inBrowser = await extractForm(fallbacks.page);
    assert.deepEqual(await extractForm({ evaluate: (fn) => inFakeDom(fallbacks.doc, fn), url: () => fallbacks.page.url() }), inBrowser);
    assert.deepEqual(inBrowser.fields.map((field) => [field.type, field.label]), [
      ['tel', 'Mobile phone'], ['text', 'nickname'], ['email', 'email_address'], ['number', ''], ['date', ''], ['text', ''], ['radio', ''],
    ]);
  } finally { await fallbacks.page.close(); }
});

// Regression: an unlabeled control sharing a <form>/section with labeled ones must
// not borrow their labels (it falls through to placeholder/name), while single-field
// Ashby/Greenhouse/Lever wrappers keep resolving their own question titles.
const SHARED_CONTAINERS = `<!doctype html><title>Shared containers</title>
<form>
  <label for="first">First name</label><input id="first" name="first">
  <input name="notes">
  <section><div class="label">Team size</div><input name="size"></section>
  <section class="fields"><label>Wraps <input name="wrapped"></label><input name="sibling" placeholder="Sibling note"></section>
  <div class="form-group"><span class="label">Street</span><input name="street"><input name="unit"></div>
  <fieldset><legend>Address</legend><input name="city"><input name="zip"></fieldset>
  <div class="ashby-application-form-field-entry"><div class="ashby-application-form-question-title">Why this team?</div><textarea name="why"></textarea></div>
  <div class="field"><label class="select__label">Country</label><div class="select__container"><input role="combobox" name="country"><input class="select__input-dummy" name="dummy"></div></div>
  <div class="application-question"><div class="application-label">LinkedIn profile</div><div class="application-field"><input type="url" name="urls[LinkedIn]"></div></div>
  <div><div><h4>Portfolio link</h4><div><input type="url" name="portfolio"></div></div></div>
</form>`;

test('upstream extractForm: unlabeled controls do not steal labels from other fields in a shared container', async () => {
  const { page, doc } = await snapshotPage(SHARED_CONTAINERS);
  try {
    const inBrowser = await extractForm(page);
    assert.deepEqual(await extractForm({ evaluate: (fn) => inFakeDom(doc, fn), url: () => page.url() }), inBrowser);
    const byName = Object.fromEntries(inBrowser.fields.map((field) => [field.nativeName, field.label]));
    assert.equal(byName.first, 'First name');
    assert.equal(byName.notes, 'notes', 'the unlabeled input does not borrow <label for="first">');
    assert.equal(byName.size, 'Team size', 'a single-field section still resolves its label');
    assert.equal(byName.wrapped, 'Wraps');
    assert.equal(byName.sibling, 'Sibling note', 'a label wrapping another control is not borrowed');
    assert.equal(byName.street, 'street', 'a label shared by two sibling controls is ambiguous, so neither borrows it');
    assert.equal(byName.unit, 'unit');
    assert.equal(byName.city, 'city');
    assert.equal(byName.zip, 'zip');
    assert.equal(byName.why, 'Why this team?', 'Ashby question title');
    assert.equal(byName.country, 'Country', 'Greenhouse combobox wrapper counts as one control');
    assert.equal(byName['urls[LinkedIn]'], 'LinkedIn profile', 'Lever application-question label');
    assert.equal(byName.portfolio, 'Portfolio link');
  } finally { await page.close(); }
});

// Regression: the label heuristics count only controls the extractor itself keeps,
// composite wrappers merge at most one combobox, empty/foreign label `for` values are
// not borrowed, and radios group per (form, name) with unnamed radios on their own.
const ELIGIBILITY = `<!doctype html><title>Eligibility</title><style>.gone{display:none}</style>
<div class="field"><label>Email</label><input type="email" name="email"></div>
<fieldset><legend>Social Security number</legend><input name="ssn"><input type="password" name="ssn_confirm"></fieldset>
<fieldset><legend>Tax ID</legend><input name="tax"><input type="hidden" name="tax_token"><input class="gone" name="tax_ghost"></fieldset>
<fieldset><legend>Passport number</legend><input name="passport"><input TYPE="PASSWORD" name="passport_confirm"></fieldset>
<div class="select__section">
  <div><label class="select__label">Country</label><div class="select__control"><input role="combobox" name="country"><input class="select__input-dummy" name="dummy1"></div></div>
  <div><label class="select__label">Region</label><div class="select__control"><input role="combobox" name="region"><input class="select__input-dummy" name="dummy2"></div></div>
</div>
<section><label for="">Nickname</label><input name="nickname" placeholder="Nick placeholder"></section>
<section><label for="other-id">Pronouns <input name="pronouns" placeholder="Pronoun placeholder"></label><input id="other-id" name="other"></section>
<div><div><input type="radio" value="solo-a"></div></div><div><div><input type="radio" value="solo-b"></div></div>
<form id="f1"><fieldset><legend>Relocate (first form)?</legend><label><input type="radio" name="relocate" value="y">Yes</label><label><input type="radio" name="relocate" value="n">No</label></fieldset></form>
<form id="f2"><fieldset><legend>Relocate (second form)?</legend><label><input TYPE="RADIO" name="relocate" value="y2">Sure</label><label><input type="radio" name="relocate" value="n2">Nope</label></fieldset></form>`;

test('upstream extractForm: excluded controls, multi-combobox wrappers, empty label for, and per-form radios', async () => {
  const { page, doc } = await snapshotPage(ELIGIBILITY);
  try {
    const inBrowser = await extractForm(page);
    assert.deepEqual(await extractForm({ evaluate: (fn) => inFakeDom(doc, fn), url: () => page.url() }), inBrowser);
    const byName = Object.fromEntries(inBrowser.fields.filter((field) => field.nativeName).map((field) => [field.nativeName, field.label]));
    assert.equal(byName.email, 'Email');
    assert.equal(byName.ssn, 'Social Security number', 'a sibling password input does not compete for the legend');
    assert.equal(byName.tax, 'Tax ID', 'hidden and display:none siblings do not compete for the legend');
    assert.equal(byName.passport, 'Passport number', 'an uppercase TYPE="PASSWORD" sibling is excluded too');
    for (const absent of ['ssn_confirm', 'tax_token', 'tax_ghost', 'passport_confirm', 'dummy1', 'dummy2']) assert.equal(absent in byName, false, absent);
    assert.equal(byName.country, 'Country', 'a select__ section around two comboboxes does not merge them');
    assert.equal(byName.region, 'Region');
    assert.equal(byName.nickname, 'Nick placeholder', 'an empty for="" label is not borrowed');
    assert.equal(byName.pronouns, 'Pronoun placeholder', 'a wrapping label whose for names another id is not this control’s label');
    const radios = inBrowser.fields.filter((field) => field.type === 'radio');
    assert.deepEqual(radios.map((field) => [field.label, field.options]), [
      ['', ['solo-a']], ['', ['solo-b']],
      ['Relocate (first form)?', ['Yes', 'No']],
      ['Relocate (second form)?', ['Sure', 'Nope']],
    ]);
    // Every radio is tagged with its own group's id, unnamed ones included.
    for (const field of radios) {
      assert.equal(await page.locator(`[data-co-field="${field.id}"]`).count(), field.options.length, field.label || field.options[0]);
      assert.equal(doc.querySelectorAll(`[data-co-field="${field.id}"]`).length, field.options.length);
    }
    assert.deepEqual(inBrowser.fields.map((field) => field.id), inBrowser.fields.map((_, i) => `co${i}`));
  } finally { await page.close(); }
});

// Regression: a radio group with no field wrapper must not climb into <body>,
// <html> or a multi-field <form> and borrow the page title or another field's label,
// while dedicated wrappers, <fieldset><legend> and [role=radiogroup] keep resolving.
// Unlabeled options use their own value, never the group's question or name.
const BARE_RADIOS_BODY = `<!doctype html><title>Bare radios</title><body>
<h1>Careers at Example Synthetic Co</h1>
<label for="unrelated">Unrelated question</label>
<input type="radio" name="sponsor" value="yes"><input type="radio" name="sponsor" value="no">
</body>`;
const BARE_RADIOS_ALONE = `<!doctype html><title>Lonely radios</title><body>
<h1>Page heading only</h1>
<input type="radio" name="solo" value="a"><input type="radio" name="solo" value="b">
</body>`;
const RADIOS_SHARED_FORM = `<!doctype html><title>Shared form radios</title>
<form>
  <h2>Apply now</h2>
  <label for="email">Email address</label><input id="email" name="email">
  <label><input type="radio" name="relocate" value="y">Yes</label><label><input type="radio" name="relocate" value="n">No</label>
  <div><input type="radio" name="remote" value="r-yes"><input type="radio" name="remote" value="r-no"></div>
  <div class="fields"><h3>Contact section</h3><label for="phone">Phone</label><input id="phone" name="phone"><input type="radio" name="sms" value="s-yes"><input type="radio" name="sms" value="s-no"></div>
</form>`;
const RADIOS_DEDICATED = `<!doctype html><title>Dedicated radios</title>
<form>
  <label for="email2">Email address</label><input id="email2" name="email">
  <div><div class="prompt"><h4>Will you need visa sponsorship?</h4></div><div><input type="radio" name="visa" value="y"><input type="radio" name="visa" value="n"></div></div>
  <fieldset><legend>Willing to travel?</legend><label><input type="radio" name="travel" value="y">Yes</label><label><input type="radio" name="travel" value="n">No</label></fieldset>
  <div role="radiogroup"><h4>Preferred start</h4><label><input type="radio" name="start" value="now">Now</label><label><input type="radio" name="start" value="later">Later</label></div>
  <div class="question"><div class="question-title">Work authorization</div><label for="email2">Email again</label><label><input type="radio" name="auth" value="y">Authorized</label><label><input type="radio" name="auth" value="n">Not authorized</label></div>
</form>`;

test('upstream extractForm: bare radio groups do not borrow page titles or other fields\' labels', async () => {
  const radioLabels = async (html) => {
    const { page, doc } = await snapshotPage(html);
    try {
      const inBrowser = await extractForm(page);
      assert.deepEqual(await extractForm({ evaluate: (fn) => inFakeDom(doc, fn), url: () => page.url() }), inBrowser);
      return Object.fromEntries(inBrowser.fields.filter((field) => field.type === 'radio').map((field) => [field.options.join('/'), field.label]));
    } finally { await page.close(); }
  };
  const body = await radioLabels(BARE_RADIOS_BODY);
  assert.deepEqual(body, { 'yes/no': 'sponsor' }, 'radios under <body> fall back to their name, not the <h1> or an unrelated <label>; unlabeled options keep their values');
  assert.deepEqual(Object.values(await radioLabels(BARE_RADIOS_ALONE)), ['solo'], '<body> is never a group container, even when it holds only that group');
  const shared = await radioLabels(RADIOS_SHARED_FORM);
  assert.equal(shared['Yes/No'], 'relocate', 'radios in a shared <form> do not borrow the email label or form heading');
  assert.equal(shared['r-yes/r-no'], 'remote', 'a bare wrapper inside a shared <form> does not climb into the form');
  assert.equal(shared['s-yes/s-no'], 'sms', 'a multi-field [class*=field] wrapper does not lend another control\'s label or its heading');
  const dedicated = await radioLabels(RADIOS_DEDICATED);
  assert.equal(dedicated['y/n'], 'Will you need visa sponsorship?', 'a dedicated wrapper still resolves its question, and its unlabeled options do not borrow it');
  assert.equal(dedicated['Yes/No'], 'Willing to travel?', 'a fieldset legend still resolves');
  assert.equal(dedicated['Now/Later'], 'Preferred start', 'an unnamed [role=radiogroup] still resolves its heading');
  assert.equal(dedicated['Authorized/Not authorized'], 'Work authorization', 'a field wrapper skips a <label for> owned by another control');
});

// Regression: radio option slots stay 1-to-1 with the radios (an unlabeled,
// empty-valued radio keeps an empty slot, never a later option's label), an option
// with no label of its own takes the visible text beside it (so a sensitive option
// such as "U.S. citizen" is seen), and neither <body class="application-fields"> nor a
// shared <fieldset><legend> around several fields names a nested radio group.
const RADIO_SLOTS = `<!doctype html><title>Radio slots</title><body class="application-fields">
<h1>Synthetic Example Co application</h1>
<div class="opts"><input type="radio" name="relocate" value=""><label><input type="radio" name="relocate" value="y">Yes</label><label><input type="radio" name="relocate" value="n">No</label></div>
<div class="question"><span class="question-title">Status</span>
  <div class="option"><input type="radio" name="status" value="a"><span>U.S. citizen</span></div>
  <div class="option"><input type="radio" name="status" value="b"><span>Other</span></div>
</div>
<div class="opts"><input type="radio" name="flat" value="f1"> First choice <input type="radio" name="flat" value="f2"> Second choice</div>
<input type="radio" name="bare" value="b-yes"><input type="radio" name="bare" value="b-no">
<fieldset><legend>Contact and visa</legend>
  <label for="phone">Phone</label><input id="phone" name="phone">
  <div class="question"><span class="question-title">Will you require visa sponsorship?</span><label><input type="radio" name="visa" value="y">Yes</label><label><input type="radio" name="visa" value="n">No</label></div>
</fieldset>
</body>`;

test('upstream extractForm: radio slots align 1-to-1, unlabeled options use adjacent text, and shared wrappers never name a group', async () => {
  const { page, doc } = await snapshotPage(RADIO_SLOTS);
  try {
    const inBrowser = await extractForm(page);
    assert.deepEqual(await extractForm({ evaluate: (fn) => inFakeDom(doc, fn), url: () => page.url() }), inBrowser);
    const radios = Object.fromEntries(inBrowser.fields.filter((field) => field.type === 'radio').map((field) => [field.options.join('/'), field]));
    // 1-to-1 slots: the empty radio keeps "", "Yes"/"No" stay on their own radios.
    const relocate = radios['Yes/No'];
    assert.ok(relocate, Object.keys(radios).join(', '));
    const slots = async (name) => ({
      browser: await page.locator(`input[name="${name}"]`).evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-co-option'))),
      node: doc.querySelectorAll(`input[name="${name}"]`).map((node) => node.getAttribute('data-co-option')),
    });
    assert.deepEqual(await slots('relocate'), { browser: ['', 'Yes', 'No'], node: ['', 'Yes', 'No'] }, 'an unlabeled empty radio never takes a later option\'s label');
    // Adjacent option text, never the question heading.
    assert.equal(radios['U.S. citizen/Other']?.label, 'Status', 'the adjacent option text is recovered, and the heading stays the question');
    assert.deepEqual((await slots('status')).browser, ['U.S. citizen', 'Other']);
    assert.deepEqual((await slots('flat')).browser, ['First choice', 'Second choice'], 'flat option text stops at the next radio');
    // <body class="application-fields"> is not a wrapper: the page heading is not the question.
    assert.equal(radios['b-yes/b-no']?.label, 'bare', 'bare radios fall back to their name');
    assert.notEqual(relocate.label, 'Synthetic Example Co application');
    // A shared <fieldset><legend> around another input does not override the nested group's own question.
    const visa = inBrowser.fields.find((field) => field.type === 'radio' && field.label.includes('sponsorship'));
    assert.ok(visa, inBrowser.fields.map((field) => field.label).join(', '));
    assert.equal(visa.label, 'Will you require visa sponsorship?');
    assert.ok(!inBrowser.fields.some((field) => field.type === 'radio' && field.label === 'Contact and visa'));
  } finally { await page.close(); }
});

test('upstream extractForm: a flat form of 120 unlabeled controls extracts quickly', async () => {
  const html = `<!doctype html><title>Flat</title><form>${Array.from({ length: 120 }, (_, i) => `<span class="label">Q${i}</span><input name="q${i}">`).join('')}</form>`;
  const { page, doc } = await snapshotPage(html);
  try {
    const started = Date.now();
    const inNode = await extractForm({ evaluate: (fn) => inFakeDom(doc, fn), url: () => page.url() });
    assert.ok(Date.now() - started < 5000, 'the snapshot extraction stays near-linear');
    assert.equal(inNode.fields.length, 120);
    assert.deepEqual(inNode, await extractForm(page));
    assert.ok(inNode.fields.every((field, i) => field.label === `q${i}`), 'a shared container label is never borrowed');
  } finally { await page.close(); }
});

test('native radio choices: discovery agrees across DOMs; sensitive, unknown and drifted choices are not filled', async () => {
  const html = `<!doctype html><style>.gone{display:none}</style>
    <fieldset><legend>Preferred contact</legend><input type="radio" id="c1" name="contact" value="email" required><label for="c1">Email</label><input type="radio" id="c2" name="contact" value="phone"><label for="c2">Phone</label></fieldset>
    <div role="radiogroup" aria-label="Do you require sponsorship?"><input type="radio" name="sponsor" value="yes"><input type="radio" name="sponsor" value="no"></div>
    <input type="radio" name="shift" value="day"><input type="radio" name="shift" value="night" disabled><input type="radio" class="gone" name="shift" value="late"><input type="radio" value="unnamed">`;
  const { page, doc } = await snapshotPage(html);
  try {
    const inBrowser = await nativeChoices(page);
    const inNode = await inFakeDom(doc, () => nativeChoices({ evaluate: (fn) => fn() }));
    assert.deepEqual(inNode, inBrowser);
    assert.deepEqual(inBrowser.map((field) => [field.key, field.label, field.required, field.options.map((o) => o.label)]), [
      ['native-radio:contact', 'Preferred contact', true, ['Email', 'Phone']],
      ['native-radio:sponsor', 'Do you require sponsorship?', false, ['yes', 'no']],
      ['native-radio:shift', 'shift', false, ['day']],
    ]);
    const result = await fillNativeChoices(page, [...inBrowser, { type: 'text', label: 'ignored', options: [] }], { 'native-radio:contact': 'phone', 'native-radio:sponsor': 'yes', 'native-radio:shift': 'evening' });
    assert.deepEqual(result, { filled: ['Preferred contact'], skipped: ['Do you require sponsorship?', 'shift'], failed: [] });
    assert.equal(await page.locator('#c2').isChecked(), true);
    assert.equal(await page.locator('input[name=sponsor]:checked').count(), 0);

    // The page changed under the stored index: the radio there is a different control.
    const drifted = [{ ...inBrowser[0], options: [{ value: 'phone', label: 'Phone', index: 0 }] }];
    assert.deepEqual(await fillNativeChoices(page, drifted, { 'native-radio:contact': 'phone' }), { filled: [], skipped: [], failed: ['Preferred contact'] });
  } finally { await page.close(); }

  const field = { type: 'radio', key: 'k', name: 'n', label: 'Shift', options: [{ value: 'a', label: 'A', index: 0 }] };
  const fakePage = (locator) => ({ locator: () => ({ nth: () => ({ evaluate: async (fn) => fn({ name: 'n', value: 'a' }), ...locator }) }) });
  assert.deepEqual(await fillNativeChoices(fakePage({ check: async () => { throw new Error('detached'); } }), [field], { k: 'a' }), { filled: [], skipped: [], failed: ['Shift'] });
  assert.deepEqual(await fillNativeChoices(fakePage({ check: async () => {}, isChecked: async () => false }), [field], { k: 'a' }), { filled: [], skipped: [], failed: ['Shift'] });
});

test('drive-action factsOf: Chromium and the snapshot DOM read the same element facts', async () => {
  const html = `<!doctype html><form id="f"><span id="lbl">Save   progress</span>
    <button data-co-ref="1" aria-labelledby="lbl missing">ignored</button>
    <input data-co-ref="2" name="email" placeholder="Email" value="a@example.test">
    <a data-co-ref="3" title="Help" href="#">  Help   center </a>
    <img data-co-ref="4" alt="logo" role="Button"></form>
    <input data-co-ref="5" form="f" type="Submit" value="Send">
    <div data-co-ref="6">${'x'.repeat(250)}</div>`;
  const { page, doc } = await snapshotPage(html);
  try {
    for (const ref of ['1', '2', '3', '4', '5', '6']) {
      const handle = await page.$(`[data-co-ref="${ref}"]`);
      const inBrowser = await handle.evaluate(factsOf, ref === '3' ? null : ref);
      const inNode = await inFakeDom(doc, () => factsOf(doc.querySelector(`[data-co-ref="${ref}"]`), ref === '3' ? null : ref));
      // The snapshot cannot see a form="id" association; everything else must agree.
      if (ref === '5') { assert.equal(inBrowser.inForm, true); inNode.inForm = true; }
      assert.deepEqual(inNode, inBrowser, ref);
    }
    const first = await (await page.$('[data-co-ref="1"]')).evaluate(factsOf, '1');
    assert.deepEqual([first.aria, first.role, first.inForm], ['Save progress', 'button', true]);
    assert.equal((await (await page.$('[data-co-ref="3"]')).evaluate(factsOf, null)).ref, '3');
    assert.equal((await (await page.$('[data-co-ref="6"]')).evaluate(factsOf, '6')).text.length, 200);
  } finally { await page.close(); }
});

test('_shared controlLabels: Chromium and the snapshot DOM agree on explicit and fallback labels', async () => {
  const html = `<!doctype html>
    <label for="a">Email address</label><input id="a" name="email" placeholder="you@example.test">
    <label>Wrapped <input id="b" name="wrapped"></label>
    <span id="l1">Given</span><span id="l2">name</span><input id="c" aria-labelledby="l1 missing l2">
    <input id="d" aria-label="Phone">
    <section data-automation-id="phoneSection"><h3>Mobile number</h3><input id="e" data-automation-id="phone" data-testid="tel"></section>
    <fieldset><legend>Emails</legend><input id="f"><input id="g"></fieldset>
    <input id="h" placeholder="Only placeholder">
    <div data-automation-id="combo" role="combobox"><span>Shared widget text</span><input id="i"></div>`;
  const { page, doc } = await snapshotPage(html);
  try {
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'h', 'i']) {
      const inBrowser = await shared.controlLabels(page.locator(`#${id}`));
      const element = doc.querySelector(`[id="${id}"]`);
      const inNode = await shared.controlLabels({ evaluate: (fn) => inFakeDom(doc, () => fn(element)) });
      // innerText trims in Chromium; the snapshot keeps raw text, so compare trimmed.
      const trim = (labels) => ({ explicit: labels.explicit.map((t) => t.replace(/\s+/g, ' ').trim()), fallback: labels.fallback.map((t) => t.replace(/\s+/g, ' ').trim()) });
      assert.deepEqual(trim(inNode), trim(inBrowser), id);
    }
    assert.deepEqual(await shared.controlLabels(page.locator('#a')), { explicit: ['Email address'], fallback: ['you@example.test', 'email'] });
    assert.equal(await shared.controlLabel(page.locator('#c')), 'Given | name');
    // Bug fixed: a control with its own data-automation-id matched itself in closest(),
    // so its one-control wrapper's text ("Mobile number") was never used.
    assert.deepEqual((await shared.controlLabels(page.locator('#e'))).fallback, ['phone', 'tel', 'Mobile number']);
    assert.deepEqual(await shared.controlLabels(page.locator('#f')), { explicit: [], fallback: [] }, 'a shared fieldset heading names no single control');
    assert.deepEqual(await shared.controlLabels(page.locator('#i')), { explicit: [], fallback: [] }, 'the combobox wrapper and its input are two controls');
    assert.deepEqual(await shared.controlLabels({ evaluate: async () => { throw new Error('detached'); } }), { explicit: [], fallback: [] });
    const actions = [{ label: 'Next', locator: { evaluate: async () => 'button' } }, { label: 'Go', locator: { evaluate: async () => 'submit' } }];
    assert.deepEqual((await shared.finalControls(actions)).map((action) => action.label), ['Go']);
  } finally { await page.close(); }
});

function driveFixture(elements) {
  const log = [];
  const handles = new Map(Object.entries(elements).map(([ref, spec]) => [ref, {
    evaluate: async (fn, arg) => { if (spec.unreadable) throw new Error('detached'); return { ...fn({ ...spec.facts, getAttribute: () => null, tagName: 'X', closest: () => null }, arg), ...spec.facts }; },
    scrollIntoViewIfNeeded: async () => log.push(`scroll ${ref}`),
    click: async (options) => { log.push(`click ${ref} ${options.timeout}`); if (spec.clickFails) throw new Error('element is not attached to the DOM anymore'); },
    fill: async (text) => { if (spec.fillFails) throw new Error('not fillable'); log.push(`fill ${ref} ${text}`); },
    selectOption: async (value) => { if (spec.labelFails && typeof value === 'object') throw new Error('no label'); log.push(`select ${ref} ${JSON.stringify(value)}`); },
    dispose: async () => { log.push(`dispose ${ref}`); if (spec.disposeFails) throw new Error('already gone'); },
  }]));
  const frame = { $: async (selector) => {
    const ref = selector.match(/data-co-ref="([^"]+)"/)[1];
    if (elements[ref]?.lookupFails) throw new Error('frame detached');
    return handles.get(ref) || null;
  } };
  const page = {
    waitForLoadState: async () => { log.push('wait'); throw new Error('timeout'); },
    keyboard: { type: async (text) => log.push(`keyboard ${text}`) },
    evaluate: async (fn) => { globalThis.window = { scrollBy: (x, y) => log.push(`scrollBy ${y}`) }; try { return fn(); } finally { delete globalThis.window; } },
  };
  return { log, page, frame };
}

test('drive-action executeAction: never-submit refusals and every action branch', async () => {
  const field = (extra = {}) => ({ facts: { tag: 'input', type: 'text', role: 'input', inForm: true, aria: 'Email', placeholder: '', text: '', value: '', name: 'email', title: '', alt: '', ...extra } });
  const { log, page, frame } = driveFixture({
    email: field(),
    stubborn: { ...field({ aria: 'Notes' }), fillFails: true },
    team: { ...field({ tag: 'select', aria: 'Team' }), labelFails: true },
    region: field({ tag: 'select', aria: 'Region' }),
    next: field({ tag: 'button', type: 'button', role: 'button', aria: 'Next step' }),
    submit: field({ tag: 'button', type: 'submit', role: 'button', aria: 'Submit application' }),
    broken: { ...field({ tag: 'button', type: 'button', role: 'button', aria: 'Continue' }), clickFails: true, disposeFails: true },
    unreadable: { ...field(), unreadable: true },
    detached: { ...field(), lookupFails: true },
    unnamed: field({ aria: '', name: '' }),
  });
  const offered = new Set(['email', 'stubborn', 'team', 'region', 'next', 'submit', 'broken', 'unreadable', 'detached', 'missing', 'unnamed']);
  const run = (act) => executeAction(page, frame, act, offered);

  assert.deepEqual(await run({ action: 'click', ref: 'not-offered-ref-that-is-quite-long-indeed' }), { detail: 'blocked ref not-offered-ref-that-is- (not offered this turn)', note: 'not offered this turn', refusal: 'not-offered' });
  assert.deepEqual(await run({ action: 'click', ref: 'missing' }), { detail: 'blocked ref missing (gone)', note: 'element gone', refusal: 'gone' });
  assert.equal((await run({ action: 'type', ref: 'unreadable', text: 'x' })).refusal, 'gone');
  assert.equal((await run({ action: 'click', ref: 'detached' })).refusal, 'gone');
  assert.deepEqual(await run({ action: 'type', ref: 'submit', text: 'x' }), { detail: 'blocked submit "Submit application"', note: 'refused to click a submit control (the human submits)', refusal: 'submit-control' });
  assert.equal((await run({ action: 'click', ref: 'next' })).detail, 'click "Next step"');
  assert.equal((await run({ action: 'type', ref: 'email', text: 'a@example.test' })).detail, 'type into Email');
  assert.equal((await run({ action: 'type', ref: 'unnamed' })).detail, 'type into unnamed');
  assert.equal((await run({ action: 'type', ref: 'stubborn', text: 'hello' })).detail, 'type into Notes');
  assert.equal((await run({ action: 'select', ref: 'team', value: 'Platform' })).detail, 'select "Platform"');
  assert.equal((await run({ action: 'select', ref: 'region' })).detail, 'select "undefined"');
  assert.equal((await run({ action: 'scroll' })).detail, 'scroll');
  assert.equal((await run({ action: 'dance' })).detail, 'unknown action dance');
  assert.equal((await run({ action: 'click', ref: 'broken' })).detail, 'click failed: element is not attached to the DOM anymore');
  assert.deepEqual((await executeAction(page, { $: async () => { throw new Error('x'); } }, { action: 'scroll' }, new Set())), { detail: 'scroll', note: '', refusal: undefined });
  // Never throws, even for a non-Error thrown synchronously by the page.
  const thrown = await executeAction({ ...page, evaluate: () => { throw 'not an Error'; } }, frame, { action: 'scroll' }, offered);
  assert.equal(thrown.detail, 'scroll failed: err');

  assert.deepEqual(log.filter((line) => !line.startsWith('dispose')), [
    'scroll next', 'wait', 'click next 6000',
    'fill email a@example.test',
    'fill unnamed ',
    'click stubborn 6000', 'keyboard hello',
    'select team "Platform"',
    'select region {"label":""}',
    'scrollBy 700',
    'scroll broken', 'wait', 'click broken 6000',
    'scrollBy 700',
  ]);
  for (const ref of ['submit', 'next', 'email', 'broken', 'unreadable']) assert.ok(log.includes(`dispose ${ref}`), `handle for ${ref} is released`);
});

// ── local audio solver ───────────────────────────────────────────────────────
const ANCHOR = 'https://www.google.com/recaptcha/api2/anchor?k=synthetic';
const BFRAME = 'https://www.recaptcha.net/recaptcha/enterprise/bframe?k=synthetic';
const AUDIO = 'https://www.google.com/recaptcha/api2/payload?p=synthetic';

test('local audio solver: frame and audio URLs are checked by origin, port, credentials and path', () => {
  assert.equal(recaptchaFrame(ANCHOR, 'anchor'), true);
  assert.equal(recaptchaFrame(BFRAME, 'bframe'), true);
  assert.equal(recaptchaFrame(BFRAME, 'anchor'), false);
  for (const url of ['http://www.google.com/recaptcha/api2/anchor', 'https://www.google.com:8443/recaptcha/api2/anchor', 'https://u:p@www.google.com/recaptcha/api2/anchor', 'https://google.com/recaptcha/api2/anchor', 'https://www.google.com/recaptcha/api3/anchor', 'nonsense']) {
    assert.equal(recaptchaFrame(url, 'anchor'), false, url);
  }
  assert.equal(recaptchaAudioUrl(AUDIO), true);
  assert.equal(recaptchaAudioUrl('https://www.recaptcha.net/recaptcha/enterprise/payload'), true);
  for (const url of ['https://www.google.com/recaptcha/api2/payload/x', 'http://www.google.com/recaptcha/api2/payload', null, 'https://www.google.com:1/recaptcha/api2/payload', 'https://a:b@www.google.com/recaptcha/api2/payload']) {
    assert.equal(recaptchaAudioUrl(url), false, String(url));
  }
});

test('local audio solver: readiness, local transcription and grid classification through the runner', async () => {
  const root = path.join(temp, 'solver-root');
  const dir = path.join(root, 'data/plainhand/solver');
  const calls = [];
  const runner = async (command, args, options) => {
    calls.push({ command, args, options });
    if (args.includes('--audio')) {
      assert.ok(existsSync(args[args.indexOf('--audio') + 1]));
      return { stdout: ` ${JSON.stringify(runnerReply.shift())}\n` };
    }
    if (gridReply instanceof Error) throw gridReply;
    return { stdout: JSON.stringify(gridReply) };
  };
  let runnerReply = [];
  let gridReply = null;
  const solver = new LocalAudioSolver({ root, runner });
  assert.equal(await solver.ready(), false, 'nothing installed');
  mkdirSync(path.join(dir, 'model'), { recursive: true });
  mkdirSync(path.dirname(solver.python), { recursive: true });
  writeFileSync(path.join(dir, 'ready.json'), JSON.stringify({ ready: true }));
  writeFileSync(solver.python, '');
  assert.equal(await solver.ready(), false, 'model missing');
  writeFileSync(path.join(dir, 'model/model.bin'), '');
  assert.equal(await solver.ready(), true);
  writeFileSync(path.join(dir, 'ready.json'), JSON.stringify({ ready: 'yes' }));
  assert.equal(await solver.ready(), false, 'only ready: true counts');
  writeFileSync(path.join(dir, 'ready.json'), '{broken');
  assert.equal(await solver.ready(), false);

  runnerReply = [{ text: `  ${'a'.repeat(600)}` }, { text: 42 }];
  assert.equal((await solver.transcribe(Buffer.from('SYNTHETIC'))).length, 500);
  assert.equal(await solver.transcribe(Buffer.from('SYNTHETIC')), '');
  const audioCall = calls[0];
  assert.equal(audioCall.command, solver.python);
  assert.ok(audioCall.args[0].endsWith(path.join('solvers', 'transcribe.py')));
  assert.deepEqual(audioCall.args.slice(1, 3), ['--model-dir', path.join(dir, 'model')]);
  assert.equal(audioCall.options.timeout, 60000);
  assert.deepEqual([audioCall.options.env.HF_HUB_OFFLINE, audioCall.options.env.HF_HUB_DISABLE_TELEMETRY, audioCall.options.env.HF_HUB_DISABLE_XET], ['1', '1', '1']);
  assert.equal(existsSync(path.dirname(audioCall.args.at(-1))), false, 'the temporary audio is removed');

  assert.equal(await solver.classifyGrid(Buffer.from('png'), 'bus'), null, 'no classifier model');
  writeFileSync(path.join(dir, 'model/recaptcha_classifier.onnx'), '');
  gridReply = { matchingTiles: [1, 4] };
  assert.deepEqual(await solver.classifyGrid(Buffer.from('png'), 'bus'), { matchingTiles: [1, 4] });
  const gridCall = calls.at(-1);
  assert.deepEqual(gridCall.args.slice(-2), ['--target', 'bus']);
  assert.equal(gridCall.options.timeout, 30000);
  assert.equal(existsSync(gridCall.args[gridCall.args.indexOf('--image') + 1]), false);
  gridReply = new Error('python crashed');
  assert.equal(await solver.classifyGrid(Buffer.from('png'), 'bus'), null);

  const injected = new LocalAudioSolver({ root, transcribe: async (audio) => `heard ${audio.length}` });
  assert.equal(await injected.ready(), true);
  assert.equal(await injected.transcribe(Buffer.from('abc')), 'heard 3');
});

// A scripted reCAPTCHA: anchor and challenge frames whose locators answer from state.
function recaptcha({ checkedAfter = Infinity, offerAudio = true, blockedText = '', blockedAfterAudio = false, audioHref = AUDIO, bytes = [1, 2, 3], acceptAnswer = true, imageGrid = null, clickFails = false, noChallenge = false } = {}) {
  const state = { clicks: [], checked: false, polls: 0, answer: null, audioClicked: false };
  const missing = { isVisible: async () => false, innerText: async () => '', click: async () => {} };
  const anchor = {
    url: () => ANCHOR,
    locator: () => ({
      getAttribute: async () => { state.polls += 1; if (state.polls > checkedAfter) state.checked = true; return state.checked ? 'true' : 'false'; },
      click: async () => { if (clickFails) throw new Error('timeout'); state.clicks.push('anchor'); },
    }),
  };
  const challenge = {
    url: () => BFRAME,
    evaluate: async (fn, url) => { state.fetched = url; return typeof bytes === 'function' ? bytes(fn, url) : bytes; },
    locator: (selector) => {
      if (selector === '#recaptcha-audio-button') return { isVisible: async () => offerAudio, click: async () => { state.audioClicked = true; state.clicks.push('audio'); } };
      if (selector === 'body') return { innerText: async () => (blockedAfterAudio && state.audioClicked ? 'Try again later' : blockedText) };
      if (selector === '.rc-audiochallenge-tdownload-link') return { waitFor: async () => {}, getAttribute: async () => audioHref };
      if (selector === '#audio-response') return { fill: async (value) => { state.answer = value; } };
      if (selector === '#recaptcha-verify-button') return { click: async () => { state.clicks.push('verify'); if ((state.answer && acceptAnswer) || state.tiles?.length) state.checked = true; } };
      if (selector === '#rc-imageselect-target') return imageGrid ? { isVisible: async () => true, screenshot: async () => (imageGrid.noShot ? Promise.reject(new Error('x')) : Buffer.from('grid')) } : missing;
      if (selector.startsWith('.rc-imageselect-desc')) return { innerText: async () => imageGrid?.target ?? '' };
      if (selector.startsWith('.rc-imageselect-tile')) return { nth: (index) => ({ click: async () => { (state.tiles ??= []).push(index); } }) };
      return missing;
    },
  };
  const page = { frames: () => (noChallenge ? [anchor] : [anchor, challenge]) };
  return { state, page };
}

test('local audio solver: solve() covers every outcome without touching the employer form', async () => {
  const transcribe = async () => 'Hello, World! 42';
  const solverWith = (options = {}) => new LocalAudioSolver({ root: temp, transcribe, ...options });

  const notReady = new LocalAudioSolver({ root: path.join(temp, 'empty') });
  assert.equal((await notReady.solve(recaptcha().page)).state, 'unavailable');
  assert.equal((await solverWith().solve({ frames: () => [{ url: () => 'https://employer.example/' }] })).state, 'unsupported');
  assert.equal((await solverWith().solve(recaptcha({ checkedAfter: 0 }).page)).message, 'reCAPTCHA verification is already complete.');
  assert.equal((await solverWith().solve(recaptcha({ checkedAfter: 1 }).page)).message, 'reCAPTCHA accepted the checkbox without an audio challenge.');
  assert.equal((await solverWith().solve(recaptcha({ clickFails: true }).page)).state, 'blocked');

  const solved = recaptcha();
  const result = await solverWith().solve(solved.page);
  assert.deepEqual(result, { state: 'solved', message: 'reCAPTCHA accepted the locally transcribed audio answer.' });
  assert.equal(solved.state.answer, 'hello world 42');
  assert.equal(solved.state.fetched, AUDIO);
  assert.deepEqual(solved.state.clicks, ['anchor', 'audio', 'verify']);

  assert.match((await solverWith().solve(recaptcha({ blockedText: 'Your computer may be sending automated queries' }).page)).message, /blocking automated traffic/);
  assert.match((await solverWith().solve(recaptcha({ blockedAfterAudio: true }).page)).message, /audio challenge is unavailable or blocked\. Your form is preserved for manual/);
  assert.match((await solverWith().solve(recaptcha({ audioHref: 'https://evil.example/audio.mp3' }).page)).message, /outside the supported verification endpoint/);
  assert.match((await solverWith().solve(recaptcha({ bytes: null }).page)).message, /could not be read within its browser session/);
  assert.equal((await solverWith({ transcribe: async () => '?!' }).solve(recaptcha().page)).state, 'failed');
  assert.equal((await solverWith({ transcribe: async () => null }).solve(recaptcha().page)).state, 'failed');
});

test('local audio solver: the in-frame audio fetch enforces type, size and redirect rules', async () => {
  // Run the page function the solver hands to the challenge frame, against a
  // synthetic fetch, so its checks are exercised exactly as written.
  const realFetch = globalThis.fetch;
  const runInFrame = async (response) => {
    let request;
    globalThis.fetch = async (url, init) => { request = { url, init }; return response(); };
    try {
      const scripted = recaptcha({ bytes: (fn, url) => fn(url) });
      const transcripts = [];
      const solver = new LocalAudioSolver({ root: temp, transcribe: async (audio) => { transcripts.push([...audio]); return 'ok'; } });
      const result = await solver.solve(scripted.page);
      return { result, request, transcripts };
    } finally { globalThis.fetch = realFetch; }
  };
  const audio = (body, headers = {}) => () => new Response(body, { status: 200, headers: { 'content-type': 'audio/mpeg', ...headers } });

  const ok = await runInFrame(audio(new Uint8Array([7, 8, 9])));
  assert.equal(ok.result.state, 'solved');
  assert.deepEqual(ok.transcripts, [[7, 8, 9]]);
  assert.equal(ok.request.url, AUDIO);
  assert.deepEqual([ok.request.init.redirect, ok.request.init.credentials], ['error', 'include']);
  assert.ok(ok.request.init.signal instanceof AbortSignal);

  assert.equal((await runInFrame(audio(new Uint8Array([1]), { 'content-type': 'application/octet-stream' }))).result.state, 'solved');
  for (const [name, response] of [
    ['HTTP error', () => new Response('no', { status: 500, headers: { 'content-type': 'audio/mpeg' } })],
    ['HTML instead of audio', audio('<html>', { 'content-type': 'text/html' })],
    ['no content type', () => new Response(new Uint8Array([1]), { status: 200 })],
    ['declared too large', audio(new Uint8Array([1]), { 'content-length': String(11 * 1024 * 1024) })],
    ['streamed too large', audio(new ReadableStream({ start(controller) { for (let i = 0; i < 11; i += 1) controller.enqueue(new Uint8Array(1024 * 1024)); controller.close(); } }))],
    ['empty', audio(new Uint8Array([]))],
  ]) {
    const { result, transcripts } = await runInFrame(response);
    assert.equal(result.state, 'blocked', name);
    assert.equal(transcripts.length, 0, name);
  }
});

test('local audio solver: slow paths — no challenge offered, a rejected answer, and a classified image grid', async () => {
  const transcribe = async () => 'wrong answer';
  assert.equal((await new LocalAudioSolver({ root: temp, transcribe }).solve(recaptcha({ noChallenge: true }).page)).message, 'No supported audio challenge was offered.');
  assert.equal((await new LocalAudioSolver({ root: temp, transcribe }).solve(recaptcha({ acceptAnswer: false }).page)).message, 'The verification service did not accept this local attempt. Your form is preserved.');

  const grid = (imageGrid, classify, blocked = 'automated queries') => {
    const scripted = recaptcha({ blockedText: blocked, imageGrid });
    const solver = new LocalAudioSolver({ root: temp, transcribe });
    solver.classifyGrid = classify;
    return { scripted, solver };
  };
  const visual = grid({ target: 'Select all images with buses' }, async (buffer, target) => { assert.equal(target, 'Select all images with buses'); assert.equal(buffer.toString(), 'grid'); return { matchingTiles: [0, 5] }; });
  assert.deepEqual(await visual.solver.solve(visual.scripted.page), { state: 'solved', message: 'reCAPTCHA accepted the locally classified image challenge.' });
  assert.deepEqual(visual.scripted.state.tiles, [0, 5]);

  const audioBlocked = recaptcha({ blockedAfterAudio: true, imageGrid: { target: 'buses' } });
  const solver = new LocalAudioSolver({ root: temp, transcribe });
  solver.classifyGrid = async () => ({ matchingTiles: [2] });
  assert.equal((await solver.solve(audioBlocked.page)).state, 'solved');

  for (const [name, imageGrid, classify] of [
    ['no instructions', { target: '' }, async () => { throw new Error('unreachable'); }],
    ['no screenshot', { target: 'x', noShot: true }, async () => { throw new Error('unreachable'); }],
    ['no matches', { target: 'x' }, async () => ({ matchingTiles: [] })],
    ['classifier unavailable', { target: 'x' }, async () => null],
    ['classifier throws', { target: 'x' }, async () => { throw new Error('crash'); }],
  ]) {
    const attempt = grid(imageGrid, classify);
    assert.match((await attempt.solver.solve(attempt.scripted.page)).message, /blocking automated traffic/, name);
  }
  // Tiles were clicked but the provider never confirmed.
  const unconfirmed = grid({ target: 'x' }, async () => ({ matchingTiles: [1] }));
  unconfirmed.scripted.page.frames()[1].locator = ((original) => (selector) => (selector === '#recaptcha-verify-button' ? { click: async () => {} } : original(selector)))(unconfirmed.scripted.page.frames()[1].locator);
  const frames = unconfirmed.scripted.page.frames();
  unconfirmed.scripted.page.frames = () => frames;
  assert.match((await unconfirmed.solver.solve(unconfirmed.scripted.page)).message, /blocking automated traffic/);
});
