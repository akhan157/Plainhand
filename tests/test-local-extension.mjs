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
import { PAIRING_FILE, extensionCaller, createLocalExtension } from '../plainhand/local-extension.mjs';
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
