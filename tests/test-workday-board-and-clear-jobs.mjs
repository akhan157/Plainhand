// Workday company boards (providers/workday.mjs through discover()) and clearing
// searched roles from Jobs → Your roles (jobs.clearDiscovered / jobs.remove), in the
// local server and the hosted app.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import workday, { createWorkdayPacer, retryAfterMs, workdayBoard, isWorkdaySearchUrl, parseWorkdayResponse, WORKDAY_PAGE_SIZE } from '../providers/workday.mjs';
import { boardProvider, boardUrl, discover, discoveryRequest, UNSUPPORTED_BOARD } from '../plainhand/jobs.mjs';
import { createPlainhand } from '../plainhand-server.mjs';
import { createCloudApp, SESSION_COOKIE } from '../plainhand/cloud/app.mjs';
import { Workspace } from '../plainhand/store.mjs';
import { MemoryStorage } from '../plainhand/storage.mjs';
import { Workflow } from '../plainhand/workflow.mjs';
import { clearableRoles, roleProtection, discoverySources } from '../plainhand/web/ui/role-cleanup.mjs';
import { fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { pinnedFetch, detectBoards } from '../plainhand/careers-page.mjs';

const FIREFLY = 'https://fireflyspace.wd115.myworkdayjobs.com/en-US/Firefly';
const FIREFLY_API = 'https://fireflyspace.wd115.myworkdayjobs.com/wday/cxs/fireflyspace/Firefly/jobs';

// ── Workday URL detection ─────────────────────────────────────────────────

test('Workday board links resolve to one board across shards, locales, slashes, queries and single postings', () => {
  const cases = [
    [FIREFLY, FIREFLY, FIREFLY_API],
    [FIREFLY + '/', FIREFLY, FIREFLY_API],
    [FIREFLY + '?locations=abc&q=engineer', FIREFLY, FIREFLY_API],
    [FIREFLY + '/job/Cedar-Park-TX/Internship---Electrical-Engineering---Summer-2027_JR100493', FIREFLY, FIREFLY_API],
    [FIREFLY + '/details/Some-Role_JR1?q=1#top', FIREFLY, FIREFLY_API],
    ['https://fireflyspace.wd115.myworkdayjobs.com/Firefly', 'https://fireflyspace.wd115.myworkdayjobs.com/Firefly', FIREFLY_API],
    ['https://FireflySpace.WD115.MyWorkdayJobs.com/Firefly/job/X_JR1', 'https://fireflyspace.wd115.myworkdayjobs.com/Firefly', FIREFLY_API],
    ['https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite', 'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite', 'https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/jobs'],
    ['https://acme.wd1.myworkdayjobs.com/fr-CA/External_Careers/', 'https://acme.wd1.myworkdayjobs.com/fr-CA/External_Careers', 'https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/External_Careers/jobs'],
    ['https://acme.wd3.myworkdayjobs.com/es-419/Careers', 'https://acme.wd3.myworkdayjobs.com/es-419/Careers', 'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/Careers/jobs'],
    ['https://salesforce.wd12.myworkdayjobs.com/en-US/External_Career_Site', 'https://salesforce.wd12.myworkdayjobs.com/en-US/External_Career_Site', 'https://salesforce.wd12.myworkdayjobs.com/wday/cxs/salesforce/External_Career_Site/jobs'],
    // A short site name is not mistaken for a locale.
    ['https://acme.wd5.myworkdayjobs.com/ABC/job/Role_JR9', 'https://acme.wd5.myworkdayjobs.com/ABC', 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/ABC/jobs'],
  ];
  for (const [input, root, api] of cases) {
    const board = workdayBoard(input);
    assert.ok(board, input);
    assert.equal(board.root, root, input);
    assert.equal(board.api, api, input);
    assert.equal(workday.detect({ name: 'X', careers_url: input })?.url, api, input);
    assert.equal(boardProvider('X', input)?.id, 'workday', input);
    assert.equal(boardUrl(input), root, input);
  }
  // Like other boards, a copied link without https:// is upgraded and saved as its root.
  assert.equal(boardUrl('fireflyspace.wd115.myworkdayjobs.com/en-US/Firefly/job/X_JR1'), FIREFLY);
  assert.equal(boardUrl('http://fireflyspace.wd115.myworkdayjobs.com/en-US/Firefly'), FIREFLY);
  assert.equal(workdayBoard(FIREFLY).shard, 'wd115');
  assert.equal(workdayBoard(FIREFLY).locale, 'en-US');
});

test('non-Workday, insecure, spoofed, private and malformed links are refused', () => {
  for (const url of [
    'http://fireflyspace.wd115.myworkdayjobs.com/en-US/Firefly',               // not HTTPS
    'https://user:pw@fireflyspace.wd115.myworkdayjobs.com/en-US/Firefly',      // credentials
    'https://fireflyspace.wd115.myworkdayjobs.com:8443/en-US/Firefly',         // custom port
    'https://fireflyspace.wd115.myworkdayjobs.com.evil.example/en-US/Firefly', // suffix spoof
    'https://evil.example/fireflyspace.wd115.myworkdayjobs.com/Firefly',       // host in path
    'https://myworkdayjobs.com/Firefly',                                       // no tenant
    'https://fireflyspace.myworkdayjobs.com/Firefly',                          // no shard
    'https://a.b.wd5.myworkdayjobs.com/Firefly',                               // nested subdomain
    'https://-bad.wd5.myworkdayjobs.com/Firefly',                              // invalid label
    'https://fireflyspace.wd5.myworkdayjobs.com/',                             // no site
    'https://fireflyspace.wd5.myworkdayjobs.com/en-US',                        // locale only
    'https://fireflyspace.wd5.myworkdayjobs.com/wday/cxs/fireflyspace/Firefly/jobs', // the API itself
    'https://fireflyspace.wd5.myworkdayjobs.com/en-US/job/Role_JR1',           // reserved segment
    'https://localhost/en-US/Firefly', 'https://127.0.0.1/Firefly', 'https://[::1]/Firefly',
    'https://fireflyspace.wd5.myworkdaysite.com/Firefly', 'not a url', '',
  ]) {
    assert.equal(workdayBoard(url), null, url);
    assert.equal(workday.detect({ name: 'X', careers_url: url }), null, url);
  }
  assert.equal(boardProvider('X', 'https://careers.example.com/jobs'), null);
  assert.match(UNSUPPORTED_BOARD, /Workday/);
  assert.equal(isWorkdaySearchUrl(FIREFLY_API), true);
  for (const url of [FIREFLY_API + '?x=1', FIREFLY_API.replace('/fireflyspace/Firefly', '/other/Firefly'), FIREFLY_API.replace('https:', 'http:'), FIREFLY_API + '/extra', 'https://evil.example/wday/cxs/x/y/jobs']) assert.equal(isWorkdaySearchUrl(url), false, url);
});

// ── Workday CXS reading ───────────────────────────────────────────────────

const posting = (i, extra = {}) => ({ title: `Role ${i}`, externalPath: `/job/Cedar-Park-TX/Role-${i}_JR${i}`, locationsText: 'Cedar Park, TX', postedOn: 'Posted Today', ...extra });
const page = (offset, count, total) => ({ ...(total === undefined ? {} : { total }), jobPostings: Array.from({ length: count }, (_, i) => posting(offset + i)) });

test('the CXS parser builds clickable posting links on the board and readable locations', () => {
  const board = workdayBoard(FIREFLY);
  const jobs = parseWorkdayResponse({ jobPostings: [
    posting(1),
    posting(2, { title: '  Internship -   Propulsion  ', externalPath: '/job/Briggs-TX/Internship_JR2', locationsText: '2 Locations' }),
    posting(3, { externalPath: '/job/Role_JR3', locationsText: '' }),
    posting(4, { externalPath: 'https://evil.example/job/x' }),
    posting(5, { externalPath: '/job/../../wday/cxs/x' }),
    posting(6, { externalPath: '//evil.example/job/x' }),
    posting(7, { externalPath: '/other/x' }),
    posting(8, { title: '' }),
    null, 'junk',
    posting(9, { externalPath: '/job/Remote/Role_JR9', locationsText: '4 Locations' }),
  ] }, 'Firefly', board);
  assert.deepEqual(jobs, [
    { title: 'Role 1', url: FIREFLY + '/job/Cedar-Park-TX/Role-1_JR1', location: 'Cedar Park, TX', company: 'Firefly' },
    { title: 'Internship - Propulsion', url: FIREFLY + '/job/Briggs-TX/Internship_JR2', location: 'Briggs TX and 1 other location', company: 'Firefly' },
    { title: 'Role 3', url: FIREFLY + '/job/Role_JR3', location: '', company: 'Firefly' },
    { title: 'Role 9', url: FIREFLY + '/job/Remote/Role_JR9', location: 'Remote and 3 other locations', company: 'Firefly' },
  ]);
  assert.deepEqual(parseWorkdayResponse({ errorCode: 'S21' }, 'Firefly', board), []);
  assert.deepEqual(parseWorkdayResponse(null, 'Firefly', board), []);
});

function fakeCtx(respond) {
  const calls = [];
  return { calls, sleeps: [], ctx: {
    transport: 'http',
    schedule: createWorkdayPacer({ sleep: async () => {} }),
    fetchJson: async (url, options) => { const body = JSON.parse(options.body); calls.push({ url, options, body }); return respond(body, calls.length); },
  } };
}

test('Workday pages 20 at a time with POST JSON, stops at the total and caps a board at 100 postings', async () => {
  const total = 191;
  const { calls, ctx } = fakeCtx(body => page(body.offset, Math.min(WORKDAY_PAGE_SIZE, total - body.offset), body.offset === 0 ? total : 0));
  const jobs = await workday.fetch({ name: 'Firefly', careers_url: FIREFLY }, ctx);
  assert.equal(jobs.length, 100);
  assert.deepEqual(calls.map(c => c.body.offset), [0, 20, 40, 60, 80]);
  for (const call of calls) {
    assert.equal(call.url, FIREFLY_API);
    assert.equal(call.options.method, 'POST');
    assert.equal(call.options.redirect, 'error');
    assert.equal(call.options.headers.accept, 'application/json');
    assert.equal(call.options.headers['content-type'], 'application/json');
    assert.deepEqual(call.body, { appliedFacets: {}, limit: 20, offset: call.body.offset, searchText: '' });
  }
  // A short board ends on its last short page; an empty board makes one request.
  const short = fakeCtx(body => page(body.offset, body.offset ? 5 : 20, body.offset ? 0 : 25));
  assert.equal((await workday.fetch({ name: 'Firefly', careers_url: FIREFLY }, short.ctx)).length, 25);
  assert.equal(short.calls.length, 2);
  const empty = fakeCtx(() => ({ total: 0, jobPostings: [] }));
  assert.deepEqual(await workday.fetch({ name: 'Firefly', careers_url: FIREFLY }, empty.ctx), []);
  assert.equal(empty.calls.length, 1);
});

test('keyword filters search Workday server side, one bounded search per term, without duplicates', async () => {
  const { calls, ctx } = fakeCtx(body => body.searchText === 'engineer' ? page(0, 3, 3) : { total: 2, jobPostings: [posting(1), posting(50)] });
  ctx.searchTerms = ['engineer', 'intern', 'engineer', ' ', 'a', 'b', 'c', 'd'];
  const jobs = await workday.fetch({ name: 'Firefly', careers_url: FIREFLY }, ctx);
  assert.deepEqual(calls.map(c => c.body.searchText), ['engineer', 'intern', 'a', 'b', 'c']);
  assert.deepEqual(jobs.map(j => j.title), ['Role 0', 'Role 1', 'Role 2', 'Role 50']);
});

test('a missing career site says so; a busy board stops immediately and keeps pages it read', async () => {
  const missing = fakeCtx(() => { throw Object.assign(new Error('No public board was found at that link.'), { status: 404 }); });
  await assert.rejects(workday.fetch({ name: 'Firefly', careers_url: 'https://fireflyspace.wd115.myworkdayjobs.com/en-US/NoSuchSite' }, missing.ctx), /no career site "NoSuchSite"/);
  const busy = Object.assign(new Error('HTTP 429'), { status: 429 });
  const always = fakeCtx(() => { throw busy; });
  await assert.rejects(workday.fetch({ name: 'Firefly', careers_url: FIREFLY }, always.ctx), /busy right now/);
  assert.equal(always.calls.length, 1, 'no retries');
  let n = 0;
  const later = fakeCtx(body => { if (body.offset === 20) throw busy; n++; return page(body.offset, 20, 60); });
  const kept = await workday.fetch({ name: 'Firefly', careers_url: FIREFLY }, later.ctx);
  assert.equal(kept.length, 20, 'the first page is kept');
  assert.equal(n, 1);
  assert.equal(later.calls.length, 2);
});

test('concurrent Workday scans respect server cooldowns and serialize after recovery', async () => {
  let now = 0;
  const times = [];
  const schedule = createWorkdayPacer({ now: () => now, sleep: async ms => { now += ms; } });
  const request = () => schedule(async () => { times.push(now); });
  const denied = schedule(async () => { throw Object.assign(new Error(), { status: 429, retryAfter: '600' }); });
  await Promise.all([assert.rejects(denied, { retryAt: 600000 }), assert.rejects(request(), { status: 429 })]);
  now = 600000;
  await Promise.all([request(), request(), request()]);
  assert.deepEqual(times, [600000, 615000, 630000]);
  assert.equal(retryAfterMs(new Date(900000).toUTCString(), now), 270000);
  assert.equal(retryAfterMs('invalid'), 0);
  await assert.rejects(schedule(async () => { throw Object.assign(new Error(), { status: 503 }); }), { retryAt: 945000 });
});

test('app discovery carries Retry-After into the shared queue', async () => {
  const workdaySchedule = createWorkdayPacer({ now: () => 0 });
  let calls = 0;
  const fetcher = async () => { calls++; return new Response('', { status: 429, headers: { 'retry-after': '800' } }); };
  for (let i = 0; i < 2; i++) await assert.rejects(discover({ name: 'Firefly', url: FIREFLY }, '', '', { workdaySchedule, fetcher, hostCheck: async () => false }), { retryAt: 800000 });
  assert.equal(calls, 1);
});

test('a Workday bot check says what to do; a plain rate limit still says the board is busy', async () => {
  const refuse = headers => async () => new Response('', { status: 429, headers });
  const search = (fetcher, workdaySchedule) => discover({ name: 'Firefly', url: FIREFLY }, '', '', { workdaySchedule, fetcher, hostCheck: async () => false });
  let now = 0;
  const schedule = createWorkdayPacer({ now: () => now, sleep: async ms => { now += ms; } });
  // The second search is answered from the pause, and still names the bot check.
  for (let i = 0; i < 2; i++) await assert.rejects(search(refuse({ 'cf-mitigated': 'challenge' }), schedule), error => {
    assert.match(error.message, /bot check stopped this search.*usual browser.*link and description/);
    assert.doesNotMatch(error.message, /busy/i);
    assert.deepEqual([error.status, error.botCheck], [429, true]);
    return true;
  });
  now = 300_000;
  await assert.rejects(search(refuse({}), schedule), error => /busy right now/.test(error.message) && error.botCheck === false);
});

// ── discover() boundary ───────────────────────────────────────────────────

function response(body, { status = 200 } = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('discover() reads a Workday board with POST only to its search endpoint, filters title and location, and caps at 100', async () => {
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push({ url, init });
    const body = JSON.parse(init.body);
    return response({ total: 30, jobPostings: Array.from({ length: body.offset ? 10 : 20 }, (_, i) => posting(body.offset + i, { title: i % 2 ? `Propulsion Engineer ${body.offset + i}` : `Technician ${body.offset + i}`, locationsText: i % 3 ? 'Cedar Park, TX' : 'Vandenberg, CA' })) });
  };
  const hostCheck = async () => false;
  const all = await discover({ name: 'Firefly', url: FIREFLY + '/job/X_JR1?utm_source=x' }, '', '', { fetcher, hostCheck, workdaySchedule: createWorkdayPacer({ sleep: async () => {} }) });
  assert.equal(all.length, 30);
  assert.ok(all.every(j => j.url.startsWith(FIREFLY + '/job/')));
  for (const { url, init } of seen) {
    assert.equal(url, FIREFLY_API);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'manual', 'redirects are handled, and refused for the Workday search');
    assert.equal(init.headers['content-type'], 'application/json');
    assert.match(init.headers['user-agent'], /Plainhand/);
  }
  seen.length = 0;
  const engineers = await discover({ name: 'Firefly', url: FIREFLY }, 'engineer', 'cedar park', { fetcher, hostCheck, workdaySchedule: createWorkdayPacer({ sleep: async () => {} }) });
  assert.ok(engineers.length > 0 && engineers.every(j => /Engineer/.test(j.title) && /Cedar Park/.test(j.location)));
  assert.equal(seen[0] && JSON.parse(seen[0].init.body).searchText, 'engineer');
});

test('discover() refuses private tenant hosts, non-Workday POSTs and oversized bodies; other boards stay GET', async () => {
  await assert.rejects(discover({ name: 'Firefly', url: FIREFLY }, '', '', { fetcher: async () => response({}), hostCheck: async () => true }), /Unsupported discovery endpoint/);
  // Any other employer page is a careers page (plainhand/careers-page.mjs), never the Workday provider.
  assert.equal(boardProvider('Acme', 'https://careers.example.com/jobs'), null);
  assert.equal(boardProvider('Acme', 'https://acme.myworkdayjobs.com.attacker.example/en-US/Acme'), null);
  assert.match(UNSUPPORTED_BOARD, /Workday/);
  // A Lever board is read with GET and no body, whatever a provider asks for.
  const lever = [];
  await discover({ name: 'Zoox', url: 'https://jobs.lever.co/zoox' }, '', '', { hostCheck: async () => false, fetcher: async (url, init) => { lever.push(init); return response([{ text: 'Engineer', hostedUrl: 'https://jobs.lever.co/zoox/1', categories: { location: 'Remote' } }]); } });
  assert.ok([undefined, 'GET'].includes(lever[0].method));
  assert.equal(lever[0].body, undefined);
  // The Workday search never follows a redirect, and only its exact endpoint takes a POST.
  await assert.rejects(discover({ name: 'Firefly', url: FIREFLY }, '', '', { workdaySchedule: createWorkdayPacer(), hostCheck: async () => false, fetcher: async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }) }), /Unsupported discovery endpoint/);
  await assert.rejects(discoveryRequest('https://api.lever.co/v0/postings/zoox', { method: 'POST', body: '{}', hostCheck: async () => false, fetcher: async () => response({}) }), /Unsupported discovery request/);
  await assert.rejects(discoveryRequest(FIREFLY_API, { method: 'POST', body: 'x'.repeat(3000), hostCheck: async () => false, fetcher: async () => response({}) }), /Unsupported discovery request/);
  await assert.rejects(discoveryRequest(FIREFLY_API, { method: 'DELETE', hostCheck: async () => false, fetcher: async () => response({}) }), /Unsupported discovery request/);
  // A huge declared body is refused before it is read.
  await assert.rejects(discover({ name: 'Firefly', url: FIREFLY }, '', '', { workdaySchedule: createWorkdayPacer(), hostCheck: async () => false, fetcher: async () => new Response('{}', { headers: { 'content-length': String(50 * 1024 * 1024) } }) }), /more data/);
  // A 404 from Workday names the board problem, not a retry.
  await assert.rejects(discover({ name: 'Firefly', url: 'https://fireflyspace.wd115.myworkdayjobs.com/en-US/Nope' }, '', '', { workdaySchedule: createWorkdayPacer(), hostCheck: async () => false, fetcher: async () => response({ errorCode: 'S21', httpStatus: 404 }, { status: 404 }) }), /no career site "Nope"/);
});

// ── Clearing roles: the rules ─────────────────────────────────────────────

const found = (id, extra = {}) => ({ id, company: 'Firefly', title: `Role ${id}`, url: `https://fireflyspace.wd115.myworkdayjobs.com/Firefly/job/R_${id}`, stage: 'inbox', selected: false, description: '', createdAt: '2026-12-01T00:00:00.000Z', discovered: { source: 'Firefly', at: '2026-12-01T00:00:00.000Z' }, ...extra });

test('only roles nobody has started can be cleared; every kind of started role is kept with its reason', () => {
  const tasks = [{ id: 't', jobId: 'busy', status: 'running' }];
  const kept = {
    applied: found('a', { submittedAt: '2026-12-02' }),
    applied2: found('a2', { status: 'Interview' }),
    applied3: found('a3', { statusHistory: [{ to: 'Applied' }], status: 'Evaluated' }),
    chosen: found('c', { selected: true, evaluation: { score: 4.5 } }),
    prepared: found('p', { packet: { resume: 'x' } }),
    approved: found('p2', { approvedHash: 'h' }),
    tracked: found('t1', { status: 'Apply', evaluation: { score: 4 } }),
    progress: found('s', { stage: 'needs-refresh' }),
    notes: found('n', { record: { contacts: [{ id: 'x', name: 'R' }] } }),
    next: found('n2', { record: { nextAction: { text: 'Email' } } }),
    answers: found('r', { roleAnswers: 'Because.' }),
    link: found('l', { applyUrl: 'https://acme.example/apply' }),
    busy: found('busy'),
  };
  const expected = { applied: 'applied', applied2: 'applied', applied3: 'applied', chosen: 'chosen', prepared: 'prepared', approved: 'prepared', tracked: 'tracked', progress: 'in progress', notes: 'has your notes', next: 'has your notes', answers: 'has your answers', link: 'has your answers', busy: 'being worked on' };
  for (const [key, job] of Object.entries(kept)) assert.equal(roleProtection(job, tasks), expected[key], key);
  const fresh = found('f'), evaluated = found('e', { evaluation: { score: 3 }, stage: 'evaluated', status: 'Evaluated' }), skipped = found('k', { evaluation: { score: 2 }, status: 'SKIP' });
  const manual = { ...found('m'), discovered: undefined }, campaign = { ...found('g'), discovered: undefined, campaign: { id: 'c1', name: 'Space' } };
  const state = { jobs: [...Object.values(kept), fresh, evaluated, skipped, manual, campaign], tasks };
  assert.deepEqual(clearableRoles(state).roles.map(j => j.id), ['f', 'g']);
  assert.deepEqual(clearableRoles(state, { includeEvaluated: true }).roles.map(j => j.id), ['f', 'e', 'k', 'g']);
  assert.deepEqual(clearableRoles(state, { scope: 'unstarted' }).roles.map(j => j.id), ['f', 'm', 'g']);
  assert.deepEqual(clearableRoles(state, { source: 'campaign Space' }).roles.map(j => j.id), ['g']);
  assert.deepEqual(clearableRoles(state, { source: 'Firefly' }).roles.map(j => j.id), ['f']);
  assert.equal(clearableRoles(state).kept.length, Object.keys(kept).length + 2);
  assert.deepEqual(discoverySources(state), [{ name: 'Firefly', count: 16 }, { name: 'campaign Space', count: 1 }]);
});

// ── Clearing roles: actions, undo, backups, discovery ─────────────────────

async function seed(workspace, jobs) {
  await workspace.mutate(state => { state.jobs.push(...jobs); });
}

test('jobs.clearDiscovered clears only confirmed unstarted roles, backs them up, audits, and undo restores them in place', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-clear-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
  try {
    const { registry } = app;
    const ws = app.workflow.workspace;
    await seed(ws, [found('1'), found('2', { selected: true, evaluation: { score: 4.2 } }), found('3', { submittedAt: '2026-12-03', status: 'Applied', evaluation: { score: 4 } }), found('4'), found('5', { packet: { resume: 'x' } }), { ...found('6'), discovered: undefined }]);
    // Never for the agent or an external client.
    for (const actor of ['agent', 'mcp']) await assert.rejects(registry.run('jobs.clearDiscovered', {}, { actor, confirmed: true }), e => e.code === 'candidate_only');
    // A role started after the dialog opened is kept even though its id was confirmed.
    await ws.mutate(state => { state.jobs.find(j => j.id === '4').roleAnswers = 'Started meanwhile.'; });
    const { result, undoToken } = await registry.run('jobs.clearDiscovered', { jobIds: ['1', '2', '3', '4'] });
    assert.equal(result.removed, 1);
    assert.deepEqual(result.ids, ['1']);
    let state = await ws.load();
    assert.deepEqual(state.jobs.map(j => j.id), ['2', '3', '4', '5', '6']);
    assert.deepEqual(state.dismissedRoles.map(d => d.url), [found('1').url]);
    assert.match(state.events[0].text, /Cleared 1 searched role/);
    const backup = JSON.parse(await ws.read(result.backup));
    assert.deepEqual(backup.roles.map(j => j.id), ['1']);
    assert.match(JSON.stringify((await registry.run('audit.list', { limit: 5 })).result), /clear-roles.*Backup data\/plainhand\/backups\//);
    // Undo puts it back where it was and forgets the dismissal.
    await registry.undo(undoToken);
    state = await ws.load();
    assert.deepEqual(state.jobs.map(j => j.id), ['1', '2', '3', '4', '5', '6']);
    assert.deepEqual(state.dismissedRoles, []);
    // Without ids, the default clears every discovered unstarted role; unstarted adds hand-saved ones.
    assert.equal((await registry.run('jobs.clearDiscovered', {})).result.removed, 1);
    assert.equal((await registry.run('jobs.clearDiscovered', { scope: 'unstarted' })).result.removed, 1);
    state = await ws.load();
    assert.deepEqual(state.jobs.map(j => j.id), ['2', '3', '4', '5']);
    assert.equal((await registry.run('jobs.clearDiscovered', { scope: 'unstarted', includeEvaluated: true })).result.removed, 0, 'chosen, applied and prepared roles are never cleared');
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('jobs.remove removes one unstarted role and refuses a started one; discovery does not re-add a cleared role until it is saved again', async () => {
  const workspace = new Workspace('fixture', { storage: new MemoryStorage() });
  const scanner = async () => [found('x'), found('y')].map(({ title, url, company }) => ({ title, url, company, location: 'Cedar Park, TX' }));
  const workflow = new Workflow(workspace, { scanner });
  const { createRegistry } = await import('../plainhand/actions.mjs');
  const registry = createRegistry({ workspace, workflow, features: [] });
  await workspace.mutate(state => { state.sources.push({ id: 's', name: 'Firefly', url: FIREFLY }); });
  await registry.run('tasks.discover', {}); await workflow.queue;
  let state = await workspace.load();
  assert.equal(state.jobs.length, 2);
  assert.ok(state.jobs.every(j => j.discovered?.source === 'Firefly'), 'discovered roles are tagged with their source');
  const [x, y] = state.jobs;
  await workspace.mutate(s => { s.jobs.find(j => j.id === y.id).selected = true; });
  await assert.rejects(registry.run('jobs.remove', { jobId: y.id }), /kept because you chose it/);
  await assert.rejects(registry.run('jobs.remove', { jobId: 'nope' }), /Job not found/);
  const removed = await registry.run('jobs.remove', { jobId: x.id });
  assert.equal(removed.result.removed, 1);
  await registry.run('tasks.discover', {}); await workflow.queue;
  state = await workspace.load();
  assert.deepEqual(state.jobs.map(j => j.url), [y.url], 'the cleared role stays cleared');
  // Saving it again by hand brings it back for later checks too.
  await registry.run('jobs.add', { company: x.company, title: x.title, url: x.url });
  state = await workspace.load();
  assert.equal(state.dismissedRoles.length, 0);
  assert.equal(state.jobs.length, 2);
});

test('local server: clearing through /api/action returns an undo that /api/action/undo honours', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-clear-http-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (endpoint, body) => { const r = await fetch(`${base}/api/${endpoint}`, { method: 'POST', headers: { 'X-Plainhand-Token': app.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
  try {
    await seed(app.workflow.workspace, [found('1'), found('2'), found('3', { selected: true, evaluation: { score: 4.5 } })]);
    const cleared = await post('action', { name: 'jobs.clearDiscovered', input: { jobIds: ['1', '2', '3'] } });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.result.removed, 2);
    assert.ok(cleared.data.undoToken);
    const state = async () => (await (await fetch(`${base}/api/state`, { headers: { 'X-Plainhand-Token': app.token } })).json()).jobs.map(j => j.id);
    assert.deepEqual(await state(), ['3']);
    assert.equal((await post('action/undo', { undoToken: cleared.data.undoToken })).status, 200);
    assert.deepEqual(await state(), ['1', '2', '3']);
    const refused = await post('action', { name: 'jobs.remove', input: { jobId: '3' } });
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /kept because you chose it/);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('hosted app: clearing and undo work through the same /api/action routes', async () => {
  const userId = randomUUID();
  const workspace = new Workspace('fixture', { storage: new MemoryStorage() });
  await seed(workspace, [found('1'), found('2', { submittedAt: '2026-12-01', status: 'Applied', evaluation: { score: 4 } })]);
  const handler = createCloudApp({
    env: { SITE_URL: 'https://plainhand.test', SESSION_SECRET: 's'.repeat(40), CRON_SECRET: 'cron-secret-value' },
    sql: async () => [{ count: 1 }],
    accounts: { get: async () => ({ userId }), workspaceFor: () => workspace },
    sessions: { resolve: async () => ({ userId }) },
  });
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { cookie: `${SESSION_COOKIE}=fixture` };
    const page = await (await fetch(base, { headers })).text();
    headers['x-plainhand-token'] = /name="plainhand-session" content="([^"]+)"/.exec(page)[1];
    const post = async (p, body) => { const r = await fetch(base + '/api/' + p, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', origin: 'https://plainhand.test' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
    const cleared = await post('action', { name: 'jobs.clearDiscovered', input: { scope: 'unstarted', includeEvaluated: true } });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.data));
    assert.equal(cleared.data.result.removed, 1);
    assert.deepEqual((await workspace.load()).jobs.map(j => j.id), ['2'], 'the submitted application is kept');
    assert.equal((await post('action/undo', { undoToken: cleared.data.undoToken })).status, 200);
    assert.deepEqual((await workspace.load()).jobs.map(j => j.id), ['1', '2']);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('board discovery connects only to public addresses it checked (no DNS rebinding), including the Workday POST', async () => {
  // pinnedFetch resolves the name itself and refuses a private address at connect time,
  // whatever an earlier check said.
  await assert.rejects(pinnedFetch('https://localhost/wday/cxs/a/b/jobs', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }), error => error.code === 'EPRIVATE');
  await assert.rejects(discoveryRequest('https://localhost/', { hostCheck: async () => false }), /Unsupported discovery endpoint/);
});

test('a careers page that links a Workday board is read through the Workday provider', () => {
  const html = `<a href="${FIREFLY}/job/Cedar-Park-TX/Engineer_JR1">Engineer</a><a href="${FIREFLY}">All jobs</a>`;
  assert.deepEqual(detectBoards(html, 'Firefly'), [FIREFLY]);
  assert.deepEqual(detectBoards('<a href="https://evil.myworkdayjobs.com/x">x</a>', 'Evil'), []);
});

test('a cleared role stays cleared when the board lists it again under another link (same company and title)', async () => {
  const workspace = new Workspace('fixture', { storage: new MemoryStorage() });
  const twin = { ...found('x'), url: found('x').url + '-2' };
  const scanner = async () => [found('x'), twin].map(({ title, url, company }) => ({ title, url, company, location: 'Cedar Park, TX' }));
  const workflow = new Workflow(workspace, { scanner });
  const { createRegistry } = await import('../plainhand/actions.mjs');
  const registry = createRegistry({ workspace, workflow, features: [] });
  await workspace.mutate(state => { state.sources.push({ id: 's', name: 'Firefly', url: FIREFLY }); });
  await registry.run('tasks.discover', {}); await workflow.queue;
  let state = await workspace.load();
  assert.equal(state.jobs.length, 1, 'the twin is the same role');
  await registry.run('jobs.remove', { jobId: state.jobs[0].id });
  await registry.run('tasks.discover', {}); await workflow.queue;
  state = await workspace.load();
  assert.deepEqual(state.jobs, [], 'neither link brings the cleared role back');
});
