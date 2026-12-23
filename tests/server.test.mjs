import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { digest } from '../core/text.mjs';
import { SESSION_HEADER } from '../core/server/http.mjs';
import { approvedApp, FIELDS, testApp } from './helpers/fixtures.mjs';

const EXT = 'chrome-extension://kafecnhjgmknlkcjebangjmbldhokpab', PAGE = 'https://northwind.example/careers/ops-analyst';
async function up(t, context) {
  const { port } = await t.server.listen([0]); context.after(() => t.close());
  const send = (path, { method = 'GET', headers = {}, body, host = `127.0.0.1:${port}` } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ port, path, method, headers: { host, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers } }, res => { const chunks = []; res.on('data', c => chunks.push(c)).on('end', () => { const bytes = Buffer.concat(chunks); let json = null; try { json = JSON.parse(bytes); } catch {} resolve({ status: res.statusCode, headers: res.headers, bytes, json }); }); });
    req.on('error', reject); req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
  const own = { [SESSION_HEADER]: t.server.session };
  return { port, send, own, act: (action, input) => send('/api/do', { method: 'POST', headers: own, body: { action, input } }) };
}
async function connect(t, s, origin = EXT, approve = true) {
  const verifier = randomBytes(32).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url');
  const start = await s.send('/api/extension/pair/start', { method: 'POST', headers: { origin }, body: { challenge } }), claim = v => s.send('/api/extension/pair/claim', { method: 'POST', headers: { origin }, body: { requestId: start.json.requestId, verifier: v ?? verifier } });
  if (approve) await t.run('browsers.decide', { requestId: start.json.requestId, allow: true });
  return { start: start.json, claim, async token() { return (await claim()).json.token; } };
}

test('The window’s API needs the session, its own origin and a loopback host', async context => {
  const t = await testApp({ resume: false }), s = await up(t, context), body = { action: 'home' };
  assert.equal((await s.act('home')).status, 200);
  for (const options of [{ headers: {} }, { headers: { [SESSION_HEADER]: 'f'.repeat(64) } }, { headers: { ...s.own, origin: 'https://evil.example' } }, { headers: { ...s.own, origin: EXT } }, { headers: { ...s.own, 'sec-fetch-site': 'cross-site' } }]) assert.equal((await s.send('/api/do', { method: 'POST', body, ...options })).status, 403);
  assert.equal((await s.send('/api/do', { method: 'POST', headers: s.own, body, host: 'evil.example' })).status, 421);
  assert.equal((await s.send('/api/do', { method: 'POST', headers: { ...s.own, 'content-type': 'text/plain' }, body: '{}' })).status, 415);
  assert.equal((await s.act('constructor')).status, 404); assert.equal((await s.send('/%2e%2e/package.json', { headers: s.own })).status, 404);
});
test('Errors say what to do and never show internals', async context => {
  const t = await testApp({ resume: false, log: () => {} }), s = await up(t, context); t.service.actions.broken = async () => { throw new Error('secret path /home/x'); };
  const out = await s.act('broken'); assert.equal(out.status, 500); assert.ok(!out.bytes.includes('/home/x')); const known = await s.act('job', { jobId: 'nope' }); assert.equal(known.status, 404); assert.match(known.json.error, /no longer here/);
});
test('Pairing: the code is approved in the app and only the asking browser gets the token', async context => {
  const t = await testApp({ resume: false }), s = await up(t, context), p = await connect(t, s, EXT, false);
  assert.match(p.start.code, /^\d{6}$/); assert.equal((await t.run('browsers')).requests[0].code, p.start.code); assert.equal((await t.run('browsers')).requests[0].official, true);
  assert.equal((await p.claim()).status, 202); await t.run('browsers.decide', { requestId: p.start.requestId, allow: true });
  assert.equal((await p.claim('wrong')).status, 403); const token = await p.token(); assert.ok(token); assert.equal((await p.claim()).status, 410);
  const saved = (await t.storage.read('workspace.json')).toString(); assert.ok(!saved.includes(token));
  const use = headers => s.send('/api/extension/match', { method: 'POST', headers, body: { url: PAGE } });
  assert.equal((await use({ origin: EXT, authorization: `Bearer ${token}` })).status, 200); assert.equal((await use({ origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', authorization: `Bearer ${token}` })).status, 401);
  await t.run('browsers.revoke', { clientId: (await t.run('browsers')).clients[0].id }); assert.equal((await use({ origin: EXT, authorization: `Bearer ${token}` })).status, 401);
});
test('A declined or web-page request gets nothing', async context => {
  const t = await testApp({ resume: false }), s = await up(t, context), p = await connect(t, s, EXT, false); await t.run('browsers.decide', { requestId: p.start.requestId, allow: false }); assert.equal((await p.claim()).status, 403);
  for (const headers of [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'same-origin' }, { origin: `http://127.0.0.1:${s.port}` }]) { const r = await s.send('/api/extension/health', { headers }); assert.equal(r.status, 403); assert.equal(r.headers['access-control-allow-origin'], undefined); }
});
test('Before approval the extension can send the form in, and gets no answers or files out', async context => {
  const t = await testApp(), s = await up(t, context), token = await (await connect(t, s)).token(), headers = { origin: EXT, authorization: `Bearer ${token}` }, post = (route, body) => s.send(`/api/extension/${route}`, { method: 'POST', headers, body });
  const captured = await post('capture', { jobId: t.jobId, url: PAGE, fields: FIELDS }); assert.equal(captured.status, 200); assert.deepEqual(Object.keys(captured.json).sort(), ['fields', 'jobId', 'open', 'questions', 'text']); assert.ok(!captured.bytes.includes('riley'));
  assert.equal((await post('plan', { jobId: t.jobId, url: PAGE, fields: FIELDS })).status, 409); assert.equal((await s.send(`/api/extension/file?jobId=${t.jobId}&kind=resume`, { headers })).status, 409);
  assert.equal((await post('capture', { jobId: t.jobId, url: 'https://other.example/apply', fields: FIELDS })).status, 409);
});
test('After approval: a plan, both files with both hashes checked, and submitted only when told', async context => {
  const t = await approvedApp(), s = await up(t, context), token = await (await connect(t, s)).token(), headers = { origin: EXT, authorization: `Bearer ${token}` }, post = (route, body) => s.send(`/api/extension/${route}`, { method: 'POST', headers, body }), file = kind => s.send(`/api/extension/file?jobId=${t.jobId}&kind=${kind}`, { headers });
  const plan = (await post('plan', { jobId: t.jobId, url: PAGE, fields: FIELDS })).json; assert.equal(plan.answers.f5, '__resume__'); assert.equal(plan.answers.f6, '__cover_letter__'); assert.ok(plan.left.some(l => l.key === 'f7'));
  assert.equal(digest((await file('resume')).bytes), plan.pdfHash); assert.equal(digest((await file('cover')).bytes), plan.coverPdfHash); assert.equal(t.job().submittedAt, undefined);
  const path = t.job().files.letter.path, bytes = await t.storage.read(path); await t.storage.write(path, 'changed'); assert.equal((await file('resume')).status, 409); assert.equal((await file('cover')).status, 409); assert.equal((await post('plan', { jobId: t.jobId, fields: FIELDS })).status, 409); await t.storage.write(path, bytes);
  assert.equal((await post('submitted', { jobId: t.jobId })).json.already, false); assert.equal((await post('submitted', { jobId: t.jobId })).json.already, true); assert.equal(t.state().submissions.length, 1);
});
test('A hard blocker found later stops the extension too', async context => {
  const t = await approvedApp(), s = await up(t, context), token = await (await connect(t, s)).token(); await t.run('profile.save', { dealbreakers: ['two yards'] });
  assert.equal((await s.send('/api/extension/plan', { method: 'POST', headers: { origin: EXT, authorization: `Bearer ${token}` }, body: { jobId: t.jobId, fields: FIELDS } })).status, 409);
});
test('A page saved from the browser becomes a job once', async context => {
  const t = await testApp({ resume: false }), s = await up(t, context), token = await (await connect(t, s)).token(), save = url => s.send('/api/extension/save-job', { method: 'POST', headers: { origin: EXT, authorization: `Bearer ${token}` }, body: { company: 'Acme', title: 'Clerk', url, description: 'x' } });
  assert.equal((await save('https://jobs.lever.co/acme/11111111-1111-4111-8111-111111111111')).json.saved, true); assert.equal((await save('https://jobs.lever.co/acme/11111111-1111-4111-8111-111111111111/apply?lever-source=x')).json.saved, false); assert.equal(t.state().jobs.length, 1);
});
test('When its port is taken the server moves to the next one in its range', async context => {
  const a = await testApp({ resume: false }), b = await testApp({ resume: false }); context.after(async () => { await a.close(); await b.close(); });
  const { port } = await a.server.listen([0]); const next = await b.server.listen([port, 0]); assert.notEqual(next.port, port);
});
test('Uploads that are too large are cut off', async context => {
  const t = await testApp({ resume: false }), s = await up(t, context), token = await (await connect(t, s)).token();
  assert.equal((await s.send('/api/extension/match', { method: 'POST', headers: { origin: EXT, authorization: `Bearer ${token}` }, body: { url: 'x'.repeat(20000) } })).status, 413);
});
