// Local Plainhand's browser-extension routes (plainhand/local-extension.mjs) over real
// HTTP on an ephemeral port: pairing, token checks, refusal of web pages, and the
// match / plan / file / save-job / submitted routes against a workspace on disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createPlainhand } from '../plainhand-server.mjs';
import { fixtureProviders } from '../plainhand/test-fixtures.mjs';
import http from 'node:http';
import { Workspace } from '../plainhand/store.mjs';
import { MemoryStorage } from '../plainhand/storage.mjs';
import { PAIRING_FILE, extensionCaller, createLocalExtension, knownExtensionIds } from '../plainhand/local-extension.mjs';
import { seedApprovedRoles, RESUME_BYTES, WHY_QUESTION, WHY_ANSWER } from './extension-fixture.mjs';

const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const OTHER_EXT = 'chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba';
const b64 = buffer => Buffer.from(buffer).toString('base64url');
const challengeOf = verifier => b64(createHash('sha256').update(verifier).digest());

async function harness() {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-local-ext-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
  const ids = await seedApprovedRoles(app.workspace);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, route, { body, origin = EXT, token, headers = {} } = {}) => {
    const response = await fetch(base + route, {
      method,
      headers: { ...(origin ? { Origin: origin } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const type = response.headers.get('content-type') || '';
    const raw = Buffer.from(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, json: /json/.test(type) ? JSON.parse(raw.toString('utf8') || 'null') : null, raw };
  };
  const ui = (method, route, body) => call(method, route, { body, origin: null, headers: { 'X-Plainhand-Token': app.token } });
  // The full one-click flow: start, approve on Plainhand's page, claim.
  const pair = async (origin = EXT) => {
    const verifier = b64(Buffer.alloc(32, Math.random() * 255 | 0)) + 'v';
    const start = await call('POST', '/api/extension/pair/start', { body: { challenge: challengeOf(verifier) }, origin });
    assert.equal(start.status, 201);
    const approved = await ui('POST', '/api/extension-pairing/approve', { requestId: start.json.requestId });
    assert.equal(approved.status, 200);
    const claim = await call('POST', '/api/extension/pair/claim', { body: { requestId: start.json.requestId, verifier }, origin });
    assert.equal(claim.status, 200, JSON.stringify(claim.json));
    return claim.json.token;
  };
  const close = async () => { await app.close(); await rm(root, { recursive: true, force: true }); };
  return { app, base, call, ui, pair, close, root, ...ids };
}

test('extensionCaller: extension origins and non-browser callers pass; every web page is refused', () => {
  assert.equal(extensionCaller({ origin: EXT }), EXT);
  assert.equal(extensionCaller({ origin: 'moz-extension://0f6c-11aa' }), 'moz-extension://0f6c-11aa');
  assert.equal(extensionCaller({}), null);
  assert.equal(extensionCaller({ 'sec-fetch-site': 'none' }), null);
  for (const origin of ['https://evil.example', 'http://127.0.0.1:3210', 'null', 'chrome-extension://bad/../x', 'chrome://settings']) assert.equal(extensionCaller({ origin }), false, origin);
  for (const site of ['cross-site', 'same-site', 'same-origin']) assert.equal(extensionCaller({ 'sec-fetch-site': site }), false, site);
});

test('health answers the extension without a token and says whether it is connected', async () => {
  const h = await harness();
  try {
    const health = await h.call('GET', '/api/extension/health');
    assert.equal(health.status, 200);
    assert.deepEqual({ ...health.json, version: 'x' }, { ok: true, app: 'plainhand', kind: 'local', version: 'x', connected: false });
    assert.equal(health.headers.get('access-control-allow-origin'), EXT);
    const token = await h.pair();
    assert.equal((await h.call('GET', '/api/extension/health', { token })).json.connected, true);
  } finally { await h.close(); }
});

test('evil web origins get no data and no CORS, with or without a valid token', async () => {
  const h = await harness();
  try {
    const token = await h.pair();
    for (const origin of ['https://evil.example', 'http://127.0.0.1:1', `http://127.0.0.1:${new URL(h.base).port}`]) {
      for (const [method, route, body] of [['GET', '/api/extension/health'], ['POST', '/api/extension/match', { url: 'https://job-boards.greenhouse.io/acme/jobs/4012345' }], ['POST', '/api/extension/pair/start', { challenge: 'a'.repeat(43) }], ['OPTIONS', '/api/extension/match']]) {
        const result = await h.call(method, route, { body, origin, token });
        assert.equal(result.status, 403, `${origin} ${route}`);
        assert.equal(result.headers.get('access-control-allow-origin'), null, `${origin} ${route}`);
        assert.doesNotMatch(result.raw.toString(), /Acme|jobId/);
      }
    }
    // A page that leaves out Origin still says it is a page.
    const noOrigin = await h.call('POST', '/api/extension/match', { origin: null, token, body: { url: 'https://job-boards.greenhouse.io/acme/jobs/4012345' }, headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(noOrigin.status, 403);
    // The preflight for the extension itself is allowed, and never with a wildcard.
    const preflight = await h.call('OPTIONS', '/api/extension/match');
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), EXT);
    assert.match(preflight.headers.get('access-control-allow-headers'), /Authorization/);
  } finally { await h.close(); }
});

test('workspace routes need a paired token, bound to the extension it was issued to', async () => {
  const h = await harness();
  try {
    const body = { url: 'https://job-boards.greenhouse.io/acme/jobs/4012345' };
    assert.equal((await h.call('POST', '/api/extension/match', { body })).status, 401);
    assert.equal((await h.call('POST', '/api/extension/match', { body, token: 'x'.repeat(43) })).status, 401);
    const token = await h.pair();
    assert.equal((await h.call('POST', '/api/extension/match', { body, token })).status, 200);
    assert.equal((await h.call('POST', '/api/extension/match', { body, token, origin: OTHER_EXT })).status, 401, 'another extension cannot reuse the key');
    // Only the hash is stored.
    const stored = await readFile(path.join(h.root, PAIRING_FILE), 'utf8');
    assert.doesNotMatch(stored, new RegExp(token));
    assert.match(stored, /abcdefghijklmnopabcdefghijklmnop/);
  } finally { await h.close(); }
});

test('pairing: waits for the click, refuses a stranger claim, declines, and revokes', async () => {
  const h = await harness();
  try {
    const verifier = 'v'.repeat(43);
    const start = await h.call('POST', '/api/extension/pair/start', { body: { challenge: challengeOf(verifier) } });
    assert.equal(start.status, 201);
    assert.match(start.json.connectUrl, /^\/extension-connect\?request=[\w-]+$/);
    const requestId = start.json.requestId;
    const claim = (body, origin) => h.call('POST', '/api/extension/pair/claim', { body, origin });
    assert.equal((await claim({ requestId, verifier })).status, 202, 'not approved yet');
    assert.equal((await claim({ requestId, verifier: 'w'.repeat(43) })).status, 403, 'wrong verifier');
    assert.equal((await claim({ requestId, verifier }, OTHER_EXT)).status, 403, 'another extension');
    // The approval page and its API need the UI session.
    // A browser tab opening the page (fetch() always says cors, so plain http here).
    const page = await new Promise((resolve, reject) => http.get(`${h.base}${start.json.connectUrl}`, { headers: { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'none' } }, res => {
      let text = ''; res.on('data', c => { text += c; }); res.on('end', () => resolve({ status: res.statusCode, text, frame: res.headers['x-frame-options'] }));
    }).on('error', reject));
    assert.equal(page.status, 200);
    assert.match(page.text, new RegExp(h.app.token));
    assert.equal(page.frame, 'DENY');
    assert.equal((await fetch(`${h.base}/extension-connect`, { headers: { 'Sec-Fetch-Mode': 'cors' } })).status, 404, 'never readable by script');
    assert.equal((await h.call('POST', '/api/extension-pairing/approve', { body: { requestId }, origin: null })).status, 403, 'no session token');
    assert.equal((await h.call('POST', '/api/extension-pairing/approve', { body: { requestId }, origin: 'https://evil.example', headers: { 'X-Plainhand-Token': h.app.token } })).status, 403, 'web page with a stolen token');
    assert.equal((await h.call('POST', '/api/extension-pairing/approve', { body: { requestId }, origin: EXT, headers: { 'X-Plainhand-Token': h.app.token } })).status, 403, 'the extension cannot approve itself');
    const listed = await h.ui('GET', `/api/extension-pairing?request=${requestId}`);
    assert.equal(listed.json.request.extensionId, 'abcdefghijklmnopabcdefghijklmnop');
    assert.equal(listed.json.request.status, 'pending');
    assert.equal((await h.ui('POST', '/api/extension-pairing/approve', { requestId })).status, 200);
    const issued = await claim({ requestId, verifier });
    assert.equal(issued.status, 200);
    assert.ok(issued.json.token.length >= 40);
    assert.equal((await claim({ requestId, verifier })).status, 410, 'a key is issued once');

    // Declined.
    const v2 = 'x'.repeat(43);
    const second = await h.call('POST', '/api/extension/pair/start', { body: { challenge: challengeOf(v2) }, origin: OTHER_EXT });
    await h.ui('POST', '/api/extension-pairing/deny', { requestId: second.json.requestId });
    const denied = await claim({ requestId: second.json.requestId, verifier: v2 }, OTHER_EXT);
    assert.equal(denied.status, 403);
    assert.match(denied.json.error, /declined/);

    // Revoke from Settings.
    const clients = (await h.ui('GET', '/api/extension-pairing')).json.clients;
    assert.equal(clients.length, 1);
    assert.equal(clients[0].tokenHash, undefined, 'Settings never sees the key');
    const revoked = await h.ui('POST', '/api/extension-pairing/revoke', { clientId: clients[0].id });
    assert.equal(revoked.json.removed, 1);
    assert.equal((await h.call('POST', '/api/extension/match', { body: { url: 'https://x.example/' }, token: issued.json.token })).status, 401);
  } finally { await h.close(); }
});

test('match, plan, file, save-job and submitted work against the local workspace; nothing is submitted', async () => {
  const h = await harness();
  try {
    const token = await h.pair();
    const page = 'https://job-boards.greenhouse.io/acme/jobs/4012345';
    const match = await h.call('POST', '/api/extension/match', { token, body: { url: page } });
    assert.equal(match.json.match.jobId, h.approvedId);
    assert.equal(match.json.match.packet, 'approved');
    const plan = await h.call('POST', '/api/extension/plan', { token, body: { jobId: h.approvedId, fields: [
      { key: 'f0', label: 'First Name', type: 'text', required: true },
      { key: 'f1', label: 'Resume/CV', type: 'file', required: true },
      { key: 'f2', label: WHY_QUESTION, type: 'textarea' },
      { key: 'f3', label: 'Are you legally authorized to work in the United States?', type: 'select-one', options: ['Yes', 'No'] },
      { key: 'f4', label: 'Gender', type: 'combobox' },
      { key: 'f5', label: 'Expected salary', type: 'text' },
    ] } });
    assert.equal(plan.status, 200);
    assert.equal(plan.json.answers.f0, 'Riley');
    assert.equal(plan.json.answers.f1, '__resume__');
    assert.equal(plan.json.answers.f2, WHY_ANSWER);
    for (const key of ['f3', 'f4', 'f5']) assert.equal(plan.json.answers[key], undefined, `${key} is the candidate's`);
    assert.match(plan.json.note, /submit it yourself/);
    const file = await h.call('GET', `/api/extension/file?jobId=${h.approvedId}&kind=resume`, { token });
    assert.equal(file.status, 200);
    assert.deepEqual(file.raw, RESUME_BYTES);
    // Never: a role not approved gets no answers.
    assert.equal((await h.call('POST', '/api/extension/plan', { token, body: { jobId: h.draftId, fields: [{ key: 'a', label: 'First Name', type: 'text' }] } })).status, 409);
    const saved = await h.call('POST', '/api/extension/save-job', { token, body: { company: 'Gamma Works', title: 'Design Engineer', url: 'https://jobs.lever.co/gamma/11111111-2222-3333-4444-555555555555', description: 'Build things.' } });
    assert.equal(saved.status, 201);
    const again = await h.call('POST', '/api/extension/save-job', { token, body: { company: 'Gamma Works', title: 'Design Engineer', url: 'https://jobs.lever.co/gamma/11111111-2222-3333-4444-555555555555' } });
    assert.equal(again.json.saved, false);
    let state = await h.app.workspace.load();
    assert.ok(state.jobs.some(j => j.company === 'Gamma Works'));
    assert.equal(state.jobs.find(j => j.id === h.approvedId).submittedAt, undefined, 'nothing marks a role submitted on its own');
    const submitted = await h.call('POST', '/api/extension/submitted', { token, body: { jobId: h.approvedId } });
    assert.deepEqual(submitted.json, { status: 'Applied', already: false });
    state = await h.app.workspace.load();
    const job = state.jobs.find(j => j.id === h.approvedId);
    assert.equal(job.submissionSource, 'candidate-confirmed');
    assert.match(await readFile(path.join(h.root, 'data/applications.md'), 'utf8'), /Acme Robotics[\s\S]*Applied/);
    // Disconnect forgets this browser.
    assert.equal((await h.call('POST', '/api/extension/disconnect', { token })).status, 200);
    assert.equal((await h.call('GET', '/api/extension/health', { token })).json.connected, false);
  } finally { await h.close(); }
});

test('the rest of local Plainhand still refuses extension origins', async () => {
  const h = await harness();
  try {
    const result = await h.call('GET', '/api/state', { headers: { 'X-Plainhand-Token': h.app.token } });
    assert.equal(result.status, 403);
  } finally { await h.close(); }
});

test('an unanswered connection request expires', async () => {
  const workspace = new Workspace('memory', { storage: new MemoryStorage() });
  const ext = createLocalExtension({ workspace, sessionToken: 's'.repeat(64), version: '9.9.9' });
  const server = http.createServer(async (req, res) => { if (!await ext.handle(req, res, new URL(req.url, 'http://127.0.0.1'))) { res.statusCode = 404; res.end(); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const verifier = 'z'.repeat(43);
    const post = (route, body) => fetch(base + route, { method: 'POST', headers: { Origin: EXT, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const { requestId } = await (await post('/api/extension/pair/start', { challenge: challengeOf(verifier) })).json();
    ext.pending.get(requestId).expiresAt = Date.now() - 1;
    const claim = await post('/api/extension/pair/claim', { requestId, verifier });
    assert.equal(claim.status, 410);
    assert.match((await claim.json()).error, /expired/);
    assert.equal((await post('/api/extension/pair/start', { challenge: 'short' })).status, 400);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

// ── Pairing-file changes run one at a time ──────────────────────────────────
// A standalone local extension whose workspace reads can be watched and whose lock can
// be held, so the interleavings that used to lose or restore a browser are forced.
async function standalone({ knownIds = '', isUpdateFrozen } = {}) {
  const inner = new Workspace('memory', { storage: new MemoryStorage() });
  const reads = [];
  const session = 's'.repeat(64);
  const writes = [];
  const loads = [];
  const workspace = {
    read: async (...args) => { reads.push(args[0]); return inner.read(...args); },
    write: (...args) => { writes.push(args[0]); return inner.write(...args); },
    load: (...args) => { loads.push('load'); return inner.load(...args); },
    readBinary: (...args) => { loads.push(`file:${args[0]}`); return inner.readBinary(...args); },
    // Straight to storage, past the update freeze: only revoke and disconnect use it.
    storage: { write: (...args) => { writes.push(`storage:${args[0]}`); return inner.storage.write(...args); } },
  };
  const ext = createLocalExtension({ workspace, sessionToken: session, version: '9.9.9', knownIds, ...(isUpdateFrozen ? { isUpdateFrozen } : {}) });
  const server = http.createServer(async (req, res) => { if (!await ext.handle(req, res, new URL(req.url, 'http://127.0.0.1'))) { res.statusCode = 404; res.end(); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, route, { body, origin = EXT, token, ui = false } = {}) => {
    const response = await fetch(base + route, {
      method,
      headers: { ...(origin ? { Origin: origin } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(ui ? { 'X-Plainhand-Token': session } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, headers: response.headers, json: await response.json().catch(() => null) };
  };
  const start = async (origin, verifier) => (await call('POST', '/api/extension/pair/start', { body: { challenge: challengeOf(verifier) }, origin })).json.requestId;
  const approve = requestId => call('POST', '/api/extension-pairing/approve', { body: { requestId }, origin: null, ui: true });
  const claim = (origin, requestId, verifier) => call('POST', '/api/extension/pair/claim', { body: { requestId, verifier }, origin });
  const pair = async (origin = EXT) => {
    const verifier = `${origin.slice(-8)}`.padEnd(43, 'q');
    const requestId = await start(origin, verifier);
    await approve(requestId);
    return (await claim(origin, requestId, verifier)).json.token;
  };
  // Holds the pairing-file lock until release() is called.
  const hold = () => { let release; const gate = new Promise(resolve => { release = resolve; }); ext.exclusive(() => gate); return release; };
  const stored = async () => JSON.parse(await inner.read(PAIRING_FILE) || '{"clients":[]}').clients;
  const close = () => new Promise(resolve => server.close(resolve));
  // A POST whose body arrives in two parts: the headers and half the body now, the rest
  // when finish() is called. The server has authorized the request by the time the first
  // half is in, and then waits for the rest.
  const streaming = (route, { token, body, origin = EXT }) => {
    const text = JSON.stringify(body);
    const half = Math.floor(text.length / 2);
    const { port } = server.address();
    let finish;
    const response = new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' } }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') }));
      });
      req.on('error', reject);
      req.write(text.slice(0, half));
      finish = () => req.end(text.slice(half));
    });
    return { response, finish: () => finish() };
  };
  return { ext, inner, reads, writes, loads, call, start, approve, claim, pair, hold, stored, close, streaming };
}
const until = async (check, what) => {
  for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail(`timed out waiting for ${what}`);
};

test('two extensions that claim at the same moment both stay connected', async () => {
  const s = await standalone();
  try {
    const [a, b] = [EXT, OTHER_EXT].map(origin => ({ origin, verifier: origin.slice(-8).padEnd(43, 'c') }));
    for (const item of [a, b]) { item.requestId = await s.start(item.origin, item.verifier); assert.equal((await s.approve(item.requestId)).status, 200); }
    // Both claims read the (empty) file before either writes: hold the lock until both are queued.
    const release = s.hold();
    const claims = [a, b].map(item => s.claim(item.origin, item.requestId, item.verifier));
    await new Promise(resolve => setTimeout(resolve, 50));
    release();
    const [first, second] = await Promise.all(claims);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual((await s.stored()).map(c => c.origin).sort(), [EXT, OTHER_EXT].sort());
    for (const [item, result] of [[a, first], [b, second]]) assert.equal((await s.call('GET', '/api/extension/health', { origin: item.origin, token: result.json.token })).json.connected, true);
  } finally { await s.close(); }
});

test('a request already in flight when a browser is revoked or disconnected never brings it back', async () => {
  const s = await standalone();
  try {
    const token = await s.pair(EXT);
    const other = await s.pair(OTHER_EXT);
    const [revokedClient] = (await s.stored()).filter(c => c.origin === EXT);
    // 1. Revoke is queued first, then an authorized request reads the list (the browser is
    //    still there) and queues its lastUsedAt note behind the revoke.
    let release = s.hold();
    const revoke = s.call('POST', '/api/extension-pairing/revoke', { body: { clientId: revokedClient.id }, origin: null, ui: true });
    await new Promise(resolve => setTimeout(resolve, 30));
    const before = s.reads.length;
    const inFlight = s.call('GET', '/api/extension/health', { token });
    await until(() => s.reads.length > before, 'the in-flight request to read the list');
    release();
    assert.equal((await revoke).json.removed, 1);
    await inFlight;
    await until(async () => !(await s.stored()).some(c => c.origin === EXT), 'the revoke');
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual((await s.stored()).map(c => c.origin), [OTHER_EXT], 'the revoked browser stays revoked');
    assert.equal((await s.call('GET', '/api/extension/health', { token })).json.connected, false);
    assert.equal((await s.call('POST', '/api/extension/disconnect', { token })).status, 401);

    // 2. Disconnect from the other browser while its own request is in flight.
    release = s.hold();
    const disconnect = s.call('POST', '/api/extension/disconnect', { origin: OTHER_EXT, token: other });
    const racing = s.call('GET', '/api/extension/health', { origin: OTHER_EXT, token: other });
    await new Promise(resolve => setTimeout(resolve, 50));
    release();
    assert.equal((await disconnect).status, 200);
    await racing;
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(await s.stored(), [], 'nothing writes a disconnected browser back');
    assert.equal((await s.call('GET', '/api/extension/health', { origin: OTHER_EXT, token: other })).json.connected, false);
  } finally { await s.close(); }
});

test('the lastUsedAt note changes only that browser and keeps one connected meanwhile', async () => {
  const s = await standalone();
  try {
    const token = await s.pair(EXT);
    const release = s.hold();
    const inFlight = s.call('GET', '/api/extension/health', { token });
    // A second browser connects while the note is waiting for the lock.
    const verifier = 'n'.repeat(43);
    const requestId = await s.start(OTHER_EXT, verifier);
    await s.approve(requestId);
    const claim = s.claim(OTHER_EXT, requestId, verifier);
    await new Promise(resolve => setTimeout(resolve, 50));
    release();
    await inFlight;
    assert.equal((await claim).status, 200);
    assert.deepEqual((await s.stored()).map(c => c.origin).sort(), [EXT, OTHER_EXT].sort(), 'the note never drops a browser that connected meanwhile');
  } finally { await s.close(); }
});

test('a browser revoked while its request waits for the lock is never authorized, even when its note is throttled', async () => {
  const s = await standalone();
  try {
    const token = await s.pair(EXT);
    // The first use notes lastUsedAt; every later one inside the hour is throttled.
    assert.equal((await s.call('GET', '/api/extension/health', { token })).json.connected, true);
    const [client] = await s.stored();
    // Revoke queued first; the workspace request reads the (still listed) browser and then
    // waits behind it. It must come back 401, not with the client it read before the lock.
    const release = s.hold();
    const revoke = s.call('POST', '/api/extension-pairing/revoke', { body: { clientId: client.id }, origin: null, ui: true });
    await new Promise(resolve => setTimeout(resolve, 30));
    const before = s.reads.length;
    const inFlight = s.call('POST', '/api/extension/match', { token, body: { url: 'https://job-boards.greenhouse.io/acme/jobs/4012345' } });
    const health = s.call('GET', '/api/extension/health', { token });
    await until(() => s.reads.length >= before + 2, 'both in-flight requests to read the list');
    release();
    assert.equal((await revoke).json.removed, 1);
    const stale = await inFlight;
    assert.equal(stale.status, 401, JSON.stringify(stale.json));
    assert.equal((await health).json.connected, false, 'health does not report the revoked browser as connected');
    assert.deepEqual(await s.stored(), []);
  } finally { await s.close(); }
});

test('while Plainhand updates, authenticated reads write nothing and extension writes get 409 with CORS', async () => {
  let frozen = false;
  const s = await standalone({ isUpdateFrozen: () => frozen });
  try {
    const token = await s.pair(EXT);
    const [before] = await s.stored();
    frozen = true;
    const writesBefore = s.writes.length;
    const health = await s.call('GET', '/api/extension/health', { token });
    assert.equal(health.status, 200);
    assert.equal(health.json.connected, true);
    const file = await s.call('GET', '/api/extension/file?jobId=missing&kind=resume', { token });
    assert.notEqual(file.status, 401, 'the paired browser is still recognised');
    assert.notEqual(file.status, 409, 'reads are not blocked');
    assert.equal(s.writes.length, writesBefore, 'no lastUsedAt write during the update');
    assert.deepEqual(await s.stored(), [before]);
    for (const [route, body] of [['/api/extension/save-job', { company: 'Acme', title: 'Engineer', url: 'https://example.com/jobs/1' }], ['/api/extension/match', { url: 'https://example.com/jobs/1' }], ['/api/extension/submitted', { jobId: 'job-acme' }], ['/api/extension/pair/claim', { requestId: 'x', verifier: 'y' }]]) {
      const blocked = await s.call('POST', route, { token, body });
      assert.equal(blocked.status, 409, route);
      assert.deepEqual(blocked.json, { error: 'Plainhand is updating right now. Wait a moment and try again.', code: 'UPDATE_IN_PROGRESS' }, route);
      assert.equal(blocked.headers.get('access-control-allow-origin'), EXT, `${route}: the extension can read why`);
    }
    const preflight = await s.call('OPTIONS', '/api/extension/save-job');
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), EXT);
    // A web page is still refused first, with no CORS.
    const page = await s.call('POST', '/api/extension/save-job', { origin: 'https://evil.example', token, body: {} });
    assert.equal(page.status, 403);
    assert.equal(page.headers.get('access-control-allow-origin'), null);
    assert.equal(s.writes.length, writesBefore, 'nothing at all was written while frozen');
    assert.equal((await s.stored()).length, 1, 'still connected');
    // Disconnecting only takes access away: it works during the update, with CORS.
    const gone = await s.call('POST', '/api/extension/disconnect', { token });
    assert.equal(gone.status, 200, JSON.stringify(gone.json));
    assert.equal(gone.headers.get('access-control-allow-origin'), EXT);
    assert.deepEqual(await s.stored(), []);
    assert.deepEqual(s.writes.slice(writesBefore), [`storage:${PAIRING_FILE}`], 'straight to storage, nothing else');
    assert.equal((await s.call('GET', '/api/extension/health', { token })).json.connected, false);
  } finally { await s.close(); }
});

test('a pairing key expires after 90 days with a plain-English reconnect message', async () => {
  const s = await standalone();
  try {
    const token = await s.pair();
    const [client] = await s.stored();
    const days = (Date.parse(client.expiresAt) - Date.parse(client.createdAt)) / 86_400_000;
    assert.equal(days, 90);
    assert.equal((await s.call('GET', '/api/extension/health', { token })).json.connected, true);
    await s.inner.write(PAIRING_FILE, JSON.stringify({ version: 1, clients: [{ ...client, expiresAt: new Date(Date.now() - 1000).toISOString() }] }));
    const health = (await s.call('GET', '/api/extension/health', { token })).json;
    assert.equal(health.connected, false);
    assert.equal(health.expired, true);
    const refused = await s.call('POST', '/api/extension/match', { token, body: { url: 'https://job-boards.greenhouse.io/acme/jobs/4012345' } });
    assert.equal(refused.status, 401);
    assert.equal(refused.json.expired, true);
    assert.match(refused.json.error, /more than 90 days old[\s\S]*Click Connect to local Plainhand/);
    // A key saved by an older Plainhand (no expiresAt) runs out 90 days after it was made.
    const { expiresAt, ...legacy } = client;
    await s.inner.write(PAIRING_FILE, JSON.stringify({ version: 1, clients: [{ ...legacy, createdAt: new Date(Date.now() - 91 * 86_400_000).toISOString() }] }));
    assert.equal((await s.call('GET', '/api/extension/health', { token })).json.expired, true);
    await s.inner.write(PAIRING_FILE, JSON.stringify({ version: 1, clients: [{ ...legacy, createdAt: new Date(Date.now() - 10 * 86_400_000).toISOString() }] }));
    assert.equal((await s.call('GET', '/api/extension/health', { token })).json.connected, true);
  } finally { await s.close(); }
});

test('the approval request names the extension ID and says whether it is a published Plainhand build', async () => {
  assert.deepEqual([...knownExtensionIds(' AbCdefghijklmnopabcdefghijklmnop, bad_id!, ponmlkjihgfedcbaponmlkjihgfedcba ')], ['abcdefghijklmnopabcdefghijklmnop', 'ponmlkjihgfedcbaponmlkjihgfedcba']);
  assert.equal(knownExtensionIds('').size, 0, 'nothing is trusted until the store assigns an ID');
  const s = await standalone({ knownIds: 'abcdefghijklmnopabcdefghijklmnop' });
  try {
    const known = await s.start(EXT, 'k'.repeat(43));
    const unknown = await s.start(OTHER_EXT, 'u'.repeat(43));
    const view = async requestId => (await s.call('GET', `/api/extension-pairing?request=${requestId}`, { origin: null, ui: true })).json.request;
    assert.deepEqual(await view(known).then(r => [r.extensionId, r.verified]), ['abcdefghijklmnopabcdefghijklmnop', true]);
    assert.deepEqual(await view(unknown).then(r => [r.extensionId, r.verified]), ['ponmlkjihgfedcbaponmlkjihgfedcba', false]);
  } finally { await s.close(); }
  // The connect page shows it in words.
  const page = await readFile(new URL('../plainhand/web/extension-connect.js', import.meta.url), 'utf8');
  assert.match(page, /Unverified \/ developer extension \(ID /);
  assert.match(page, /Published Plainhand extension \(ID /);
});

// ── The store reviewer's zero-AI demo ───────────────────────────────────────
// scripts/extension-review-demo.mjs seeds one approved fictional role whose application
// page is httpbin.org's public test form. A copy of that form is served here (no network)
// and the real content script fills it with the plan local Plainhand returns.
const HTTPBIN_FORM = `<!DOCTYPE html><html><head></head><body>
  <form method="post" action="/post">
   <p><label>Customer name: <input name="custname"></label></p>
   <p><label>Telephone: <input type=tel name="custtel"></label></p>
   <p><label>E-mail address: <input type=email name="custemail"></label></p>
   <fieldset><legend> Pizza Size </legend>
    <p><label> <input type=radio name=size value="small"> Small </label></p>
    <p><label> <input type=radio name=size value="medium"> Medium </label></p>
   </fieldset>
   <p><label>Preferred delivery time: <input type=time min="11:00" max="21:00" step="900" name="delivery"></label></p>
   <p><label>Delivery instructions: <textarea name="comments"></textarea></label></p>
   <p><button>Submit order</button></p>
  </form>
  <script>window.__submitted = 0; document.querySelector('form').addEventListener('submit', e => { e.preventDefault(); window.__submitted++; });</script>
</body></html>`;

test('the reviewer demo needs no AI: its sample role matches the public test form and fills without submitting', { timeout: 120000 }, async () => {
  const { seedReviewDemo, REVIEW_FORM, REVIEW_ANSWERS } = await import('../scripts/extension-review-demo.mjs');
  const { chromium } = await import('playwright');
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-review-demo-test-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
  await seedReviewDemo(app.workspace);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const call = async (route, body, token) => (await fetch(base + route, { method: 'POST', headers: { Origin: EXT, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json();
    const verifier = 'r'.repeat(43);
    const { requestId } = await call('/api/extension/pair/start', { challenge: challengeOf(verifier) });
    await fetch(`${base}/api/extension-pairing/approve`, { method: 'POST', headers: { 'X-Plainhand-Token': app.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId }) });
    const { token } = await call('/api/extension/pair/claim', { requestId, verifier });
    const { match } = await call('/api/extension/match', { url: REVIEW_FORM }, token);
    assert.equal(match.packet, 'approved', JSON.stringify(match));

    const page = await browser.newPage();
    await page.route('**/*', route => route.request().url() === REVIEW_FORM ? route.fulfill({ contentType: 'text/html', body: HTTPBIN_FORM }) : route.abort());
    await page.goto(REVIEW_FORM);
    for (const file of ['vendor/plainhand-vendor.js', 'content/fill.js']) await page.addScriptTag({ path: path.join(path.dirname(new URL(import.meta.url).pathname), '../extension', file) });
    const read = await page.evaluate(() => globalThis.__plainhand.read());
    // As the service worker's planFields sends them: the field id is the key.
    const fields = read.fields.filter(f => f.type !== 'time').map(({ id, label, type, required, options }) => ({ key: id, label, type, required, options }));
    const plan = await call('/api/extension/plan', { jobId: match.jobId, fields }, token);
    const result = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: read.fields.filter(f => plan.answers[f.id] !== undefined), answers: plan.answers, identity: plan.identity, files: {}, expectedUrl: REVIEW_FORM, expectedOrigin: new URL(REVIEW_FORM).origin });
    assert.equal(result.error, undefined, result.error);
    const values = await page.evaluate(() => ({ name: document.querySelector('[name=custname]').value, comments: document.querySelector('[name=comments]').value, email: document.querySelector('[name=custemail]').value, submitted: window.__submitted, url: location.href }));
    assert.equal(values.name, REVIEW_ANSWERS[0].answer);
    assert.equal(values.comments, REVIEW_ANSWERS[1].answer);
    assert.equal(values.email, 'riley@example.invalid');
    assert.equal(values.submitted, 0, 'Submit order is never pressed');
    assert.equal(values.url, REVIEW_FORM);
    // Reviewer step 4: the console snippet from docs/store/chrome-web-store.md adds pay and
    // demographic questions; a second Fill leaves both empty.
    const guide = await readFile(new URL('../docs/store/chrome-web-store.md', import.meta.url), 'utf8');
    const snippet = guide.match(/```js\n\s*([\s\S]*?)\n\s*```/)[1];
    await page.evaluate(snippet);
    const again = await page.evaluate(() => globalThis.__plainhand.read());
    const againFields = again.fields.filter(f => f.type !== 'time').map(({ id, label, type, required, options }) => ({ key: id, label, type, required, options }));
    const plan2 = await call('/api/extension/plan', { jobId: match.jobId, fields: againFields }, token);
    const second = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: again.fields.filter(f => plan2.answers[f.id] !== undefined), answers: plan2.answers, identity: plan2.identity, files: {}, expectedUrl: REVIEW_FORM, expectedOrigin: new URL(REVIEW_FORM).origin });
    assert.equal(second.error, undefined);
    assert.deepEqual(await page.evaluate(() => [document.querySelector('[name=salary]').value, document.querySelector('[name=gender]').value, window.__submitted]), ['', '', 0]);
  } finally {
    await browser.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

// Round 3 audit (Codex P1): the browser and the freeze are checked again once the body has
// arrived, right before the protected read or write.
test('a browser revoked while its request body is still arriving gets 401 and reads nothing', async () => {
  const s = await standalone();
  try {
    const token = await s.pair(EXT);
    const [client] = await s.stored();
    for (const [route, body] of [['/api/extension/match', { url: 'https://job-boards.greenhouse.io/acme/jobs/4012345' }], ['/api/extension/plan', { jobId: 'job-acme', fields: [{ key: 'a', label: 'Email', type: 'email' }] }], ['/api/extension/save-job', { company: 'Acme', title: 'Engineer', url: 'https://example.com/jobs/1', description: 'x'.repeat(200) }], ['/api/extension/submitted', { jobId: 'job-acme' }]]) {
      const fresh = route === '/api/extension/match' ? token : await s.pair(EXT);
      const [current] = await s.stored();
      const before = s.reads.length;
      const slow = s.streaming(route, { token: fresh, body });
      // Authorized: the list was read and the lastUsedAt note handled.
      await until(() => s.reads.length >= before + 2, `${route}: the request to be authorized`);
      await new Promise(resolve => setTimeout(resolve, 30));
      const revoked = await s.call('POST', '/api/extension-pairing/revoke', { body: { clientId: current.id }, origin: null, ui: true });
      assert.equal(revoked.json.removed, 1, route);
      const writesBefore = s.writes.length;
      slow.finish();
      const result = await slow.response;
      assert.equal(result.status, 401, `${route}: ${JSON.stringify(result.json)}`);
      assert.equal(result.headers['access-control-allow-origin'], EXT, route);
      assert.deepEqual(s.loads, [], `${route}: the workspace and files were never read`);
      assert.equal(s.writes.length, writesBefore, `${route}: nothing written`);
    }
    assert.ok(client);
  } finally { await s.close(); }
});

test('an update that starts while a request body is still arriving gets 409 UPDATE_IN_PROGRESS with CORS', async () => {
  let frozen = false;
  const s = await standalone({ isUpdateFrozen: () => frozen });
  try {
    const token = await s.pair(EXT);
    for (const [route, body] of [['/api/extension/save-job', { company: 'Acme', title: 'Engineer', url: 'https://example.com/jobs/1', description: 'x'.repeat(200) }], ['/api/extension/submitted', { jobId: 'job-acme' }], ['/api/extension/plan', { jobId: 'job-acme', fields: [{ key: 'a', label: 'Email', type: 'email' }] }]]) {
      frozen = false;
      const before = s.reads.length;
      const slow = s.streaming(route, { token, body });
      await until(() => s.reads.length >= before + 1, `${route}: the request to be authorized`);
      await new Promise(resolve => setTimeout(resolve, 30));
      frozen = true;
      const writesBefore = s.writes.length;
      slow.finish();
      const result = await slow.response;
      assert.equal(result.status, 409, `${route}: ${JSON.stringify(result.json)}`);
      assert.deepEqual(result.json, { error: 'Plainhand is updating right now. Wait a moment and try again.', code: 'UPDATE_IN_PROGRESS' }, route);
      assert.equal(result.headers['access-control-allow-origin'], EXT, `${route}: the extension can read why`);
      assert.deepEqual(s.loads, [], `${route}: nothing was read or run`);
      assert.equal(s.writes.length, writesBefore, `${route}: nothing written`);
    }
    // Pairing changes that arrive as the update starts are refused too.
    frozen = false;
    const verifier = 'f'.repeat(43);
    const requestId = await s.start(OTHER_EXT, verifier);
    frozen = true;
    assert.equal((await s.approve(requestId)).status, 409, 'approve while updating');
    assert.equal((await s.stored()).length, 1, 'no second browser was connected');
  } finally { await s.close(); }
});

// Round 4 audit (Claude P2-4): a browser the person wants gone is removed even while an
// update is stuck, and loses access at once.
test('revoking a paired browser while Plainhand updates goes through and ends its access at once', async () => {
  let frozen = false;
  const s = await standalone({ isUpdateFrozen: () => frozen });
  try {
    const token = await s.pair(EXT);
    const other = await s.pair(OTHER_EXT);
    const clients = await s.stored();
    const client = clients.find(c => c.origin === EXT);
    frozen = true;
    assert.notEqual((await s.call('GET', '/api/extension/file?jobId=missing&kind=resume', { token })).status, 401, 'connected before the revoke');
    const revoke = await s.call('POST', '/api/extension-pairing/revoke', { body: { clientId: client.id }, origin: null, ui: true });
    assert.equal(revoke.status, 200, JSON.stringify(revoke.json));
    assert.equal(revoke.json.removed, 1);
    assert.deepEqual((await s.stored()).map(c => c.origin), [OTHER_EXT], 'only that browser is gone');
    const file = await s.call('GET', '/api/extension/file?jobId=missing&kind=resume', { token });
    assert.equal(file.status, 401, 'the revoked browser is refused at once');
    assert.notEqual((await s.call('GET', '/api/extension/file?jobId=missing&kind=resume', { token: other, origin: OTHER_EXT })).status, 401, 'the other browser keeps working');
    // Writes that add access or change the workspace stay frozen, with CORS.
    for (const [route, body] of [['/api/extension/save-job', { company: 'Acme', title: 'Engineer', url: 'https://example.com/jobs/1' }], ['/api/extension/submitted', { jobId: 'job-acme' }], ['/api/extension/pair/claim', { requestId: 'x', verifier: 'y' }]]) {
      const blocked = await s.call('POST', route, { token: other, origin: OTHER_EXT, body });
      assert.equal(blocked.status, 409, route);
      assert.equal(blocked.json.code, 'UPDATE_IN_PROGRESS', route);
      assert.equal(blocked.headers.get('access-control-allow-origin'), OTHER_EXT, route);
    }
    const verifier = 'g'.repeat(43);
    frozen = false;
    const requestId = await s.start(EXT, verifier);
    frozen = true;
    assert.equal((await s.approve(requestId)).status, 409, 'approve stays frozen');
    // Revoke everything still works too.
    const all = await s.call('POST', '/api/extension-pairing/revoke', { body: { all: true }, origin: null, ui: true });
    assert.equal(all.status, 200);
    assert.deepEqual(await s.stored(), []);
  } finally { await s.close(); }
});

// Round 5 audit (Codex P1 #1, Claude P1): through the real server, with the real disk
// update lock held, disconnect and revoke reach the extension module (they only take
// access away) while every other change is still refused with 409 and extension CORS.
test('the real server lets disconnect and revoke through the update lock; every other change stays frozen', async () => {
  const { acquireUpdateLock, releaseUpdateLock } = await import('../lib/update-lock.mjs');
  const h = await harness();
  let lock = null;
  try {
    const token = await h.pair(EXT);
    const other = await h.pair(OTHER_EXT);
    const listed = await h.ui('GET', '/api/extension-pairing');
    assert.equal(listed.status, 200);
    const otherClient = listed.json.clients.find(c => c.extensionId === new URL(OTHER_EXT).host);
    assert.ok(otherClient, 'both browsers are paired');
    const verifier = 'h'.repeat(43);
    const pending = await h.call('POST', '/api/extension/pair/start', { body: { challenge: challengeOf(verifier) }, origin: EXT });
    assert.equal(pending.status, 201);

    lock = acquireUpdateLock(h.root, { source: 'test' });

    // Everything that changes the workspace or adds access is refused.
    for (const [route, body] of [['/api/extension/save-job', { company: 'Acme', title: 'Engineer', url: 'https://example.com/jobs/1' }], ['/api/extension/submitted', { jobId: 'job-acme' }], ['/api/extension/pair/claim', { requestId: pending.json.requestId, verifier }]]) {
      const blocked = await h.call('POST', route, { token, body });
      assert.equal(blocked.status, 409, `${route}: ${JSON.stringify(blocked.json)}`);
      assert.equal(blocked.json.code, 'UPDATE_IN_PROGRESS', route);
      assert.equal(blocked.headers.get('access-control-allow-origin'), EXT, `${route}: the extension can read why`);
    }
    const approve = await h.ui('POST', '/api/extension-pairing/approve', { requestId: pending.json.requestId });
    assert.equal(approve.status, 409, 'approving a new browser stays frozen');
    assert.equal(approve.json.code, 'UPDATE_IN_PROGRESS');

    // Disconnect (the browser's own bearer token) goes through.
    const gone = await h.call('POST', '/api/extension/disconnect', { token });
    assert.equal(gone.status, 200, JSON.stringify(gone.json));
    assert.equal(gone.headers.get('access-control-allow-origin'), EXT);
    // Revoke (Plainhand's own page, with its session token) goes through.
    const revoke = await h.ui('POST', '/api/extension-pairing/revoke', { clientId: otherClient.id });
    assert.equal(revoke.status, 200, JSON.stringify(revoke.json));
    assert.equal(revoke.json.removed, 1);
    assert.deepEqual(revoke.json.clients, [], 'no browser is left connected');

    // Both tokens are dead at once, while the lock is still held.
    for (const [bearer, origin] of [[token, EXT], [other, OTHER_EXT]]) {
      assert.equal((await h.call('GET', '/api/extension/health', { token: bearer, origin })).json.connected, false, origin);
      assert.equal((await h.call('POST', '/api/extension/match', { token: bearer, origin, body: { url: 'https://example.com/jobs/1' } })).status, 409, 'a write is still refused first while frozen');
      assert.equal((await h.call('GET', '/api/extension/file?jobId=missing&kind=resume', { token: bearer, origin })).status, 401, `${origin}: the file route refuses the revoked token`);
    }
    // The same checks still guard the exempt routes: no token, or a web page.
    assert.equal((await h.call('POST', '/api/extension/disconnect', {})).status, 401, 'disconnect without a token');
    assert.equal((await h.call('POST', '/api/extension-pairing/revoke', { body: { all: true }, origin: 'https://evil.example', headers: { 'X-Plainhand-Token': h.app.token } })).status, 403, 'a web page cannot revoke');
    assert.equal((await h.call('POST', '/api/extension-pairing/revoke', { body: { all: true }, origin: null })).status, 403, 'revoke needs the session token');

    releaseUpdateLock(h.root, lock.token);
    lock = null;
    // Once the update is over, a revoked token stays refused on every route.
    assert.equal((await h.call('POST', '/api/extension/match', { token, body: { url: 'https://example.com/jobs/1' } })).status, 401);
    assert.equal((await h.call('POST', '/api/extension/match', { token: other, origin: OTHER_EXT, body: { url: 'https://example.com/jobs/1' } })).status, 401);
  } finally {
    if (lock) releaseUpdateLock(h.root, lock.token);
    await h.close();
  }
});
