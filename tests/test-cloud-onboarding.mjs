import test from 'node:test';
import assert from 'node:assert/strict';
import { importResume, RESUME_LIMITS } from '../plainhand/cloud/resume-import.mjs';
import { CONNECTION_CHECK_PATH, CONNECTION_SEEN_PATH, recordConnectionSeen } from '../plainhand/cloud/connection-check.mjs';
import { connectionResult, setupCoverage, claudeNewChatUrl, connectionSummary, EXAMPLE_PROMPTS, CLAUDE_PROBLEMS, ADMIN_MESSAGE } from '../plainhand/web/ui/connect-data.mjs';
import { startHostedFixture, textPdf } from './helpers/hosted-onboarding.mjs';
const file = (bytes, name = 'resume.pdf') => ({ name, content: bytes.toString('base64') });
test('PDF.js extracts actual PDF text as a preview on Node, with no profile write', async () => {
  const result = await importResume(file(textPdf()));
  assert.match(result.text, /Candidate supplied resume/); assert.equal(result.preview, true);
});
test('text and Markdown imports preserve candidate text; invalid encodings rejected', async () => {
  for (const name of ['cv.txt', 'cv.md']) assert.equal((await importResume(file(Buffer.from('My real résumé'), name))).text, 'My real résumé');
  await assert.rejects(importResume(file(Buffer.from([255]), 'cv.txt')), /UTF-8/);
  await assert.rejects(importResume(file(Buffer.from('a\0b'), 'cv.md')), /plain text/);
});
test('filename, canonical base64, upload size and text output bounds', async () => {
  for (const name of ['../cv.pdf', 'folder\\cv.pdf', 'a\0.pdf', '', 'cv.exe', 'a'.repeat(201) + '.txt']) await assert.rejects(importResume(file(Buffer.from('text'), name)));
  for (const content of ['', '####', 'YQ', 'YQ==\n', 'YR==', 'data:application/pdf;base64,YQ==', 'a'.repeat(4 * Math.ceil(RESUME_LIMITS.bytes / 3) + 4)]) await assert.rejects(importResume({ name: 'cv.txt', content }));
  await assert.rejects(importResume(file(Buffer.alloc(RESUME_LIMITS.bytes + 1), 'cv.txt')), /2 MB/);
  await assert.rejects(importResume(file(Buffer.from('x'.repeat(100001)), 'cv.txt')), /100,000/);
});
test('corrupt, empty/image-only and oversized-page PDFs give paste guidance', async () => {
  for (const bytes of [Buffer.from('not pdf'), Buffer.from('%PDF-1.7\ngarbage'), textPdf({ text: '' })]) await assert.rejects(importResume(file(bytes)), /[Pp]aste.*text/);
  await assert.rejects(importResume(file(textPdf({ pages: 21 }))), /20 pages.*[Pp]aste/s);
});
test('encrypted PDFs give paste guidance', async () => {
  await assert.rejects(importResume(file(textPdf({ encrypted: true }))), /password protected.*paste/s);
});
test('PDF extracted output is bounded', async () => {
  await assert.rejects(importResume(file(textPdf({ text: 'Resume evidence.', repeats: 10000 }))), /100,000/);
});
test('connection result requires a new matching successful read AND write', () => {
  const start = Date.now(), marker = { checkedAt: new Date(start + 1).toISOString(), provider: 'claude', read: true, write: true };
  assert.equal(connectionResult(marker, start, 'claude'), 'connected');
  assert.equal(connectionResult({ ...marker, provider: 'connector', clientId: 'authenticated-client' }, start, 'claude'), 'connected');
  assert.equal(connectionResult({ ...marker, provider: 'connector' }, start, 'claude'), 'waiting');
  assert.equal(connectionResult({ ...marker, checkedAt: new Date(start).toISOString() }, start, 'claude'), 'waiting');
  assert.equal(connectionResult(marker, start, 'chatgpt'), 'waiting');
  assert.equal(connectionResult({ ...marker, write: false }, start, 'claude'), 'read-only');
  assert.equal(connectionResult({ ...marker, read: false }, start, 'claude'), 'waiting');
  assert.equal(connectionResult({ ...marker, write: 'true' }, start, 'claude'), 'waiting');
  assert.equal(connectionResult(null, start, 'claude'), 'waiting');
});
test('coverage never claims real-account verification or downloads', () => {
  assert.equal(setupCoverage.accountStatus, 'unverified'); assert.equal(setupCoverage.screenshots.status, 'pending');
  for (const provider of ['chatgpt', 'claude']) for (const c of Object.values(setupCoverage[provider].coverage)) assert.equal(c.status, 'unverified');
});
test('session and CSRF isolate connection markers; client cannot set success; import is preview only', async () => {
  const app = await startHostedFixture();
  try {
    const marker = { checkedAt: new Date().toISOString(), read: true, write: true, provider: 'claude', clientId: 'test-client', private: 'not returned' };
    await app.workspaces.get('alice').write(CONNECTION_CHECK_PATH, JSON.stringify(marker));
    assert.deepEqual(await (await app.request('/api/connection-check', { user: 'bob' })).json(), null);
    const result = await (await app.request('/api/connection-check')).json(); assert.equal(result.clientId, 'test-client'); assert.equal(result.private, undefined);
    assert.equal((await app.request('/api/connection-check', { user: 'unknown' })).status, 401);
    assert.equal((await app.request('/api/connection-check', { csrf: app.token('bob') })).status, 403);
    assert.equal((await app.request('/api/connection-check', { data: marker })).status, 404);
    for (const raw of ['bad json', '{}', JSON.stringify({ checkedAt: { toString: null }, read: true, write: true }), ' '.repeat(4097), '{"checkedAt":"bad","read":true,"write":true}']) { await app.workspaces.get('bob').write(CONNECTION_CHECK_PATH, raw); assert.equal(await (await app.request('/api/connection-check', { user: 'bob' })).json(), null); }
    const imported = await app.request('/api/resume/import', { data: file(textPdf()) }); assert.equal(imported.status, 200); assert.match((await imported.json()).text, /Candidate supplied/);
    assert.equal((await app.workspaces.get('alice').load()).profile.resume, ''); assert.equal(await app.workspaces.get('alice').read('cv.md'), '');
    assert.equal((await app.request('/api/onboarding', { data: { provider: 'claude', plan: 'Free' } })).status, 200);
    assert.equal((await app.request('/api/onboarding', { data: { provider: 'fake', plan: 'Free' } })).status, 400);
    assert.equal((await app.request('/api/tasks', { data: { kind: 'evaluate' } })).status, 409);
    assert.equal((await app.request('/api/action', { data: { name: 'tasks.interview', input: {} } })).status, 409);
    assert.equal((await app.workspaces.get('alice').load()).tasks.length, 0);
  } finally { await app.close(); }
});
test('connection route: private to the session, null until a chat app is seen, part of the page state', async () => {
  const app = await startHostedFixture();
  try {
    assert.equal(await (await app.request('/api/connection')).json(), null);
    assert.equal((await (await app.request('/api/state')).json()).connection, null);
    await recordConnectionSeen(app.workspaces.get('alice'), { tool: true, clientId: 'claude-fixture' });
    const seen = await (await app.request('/api/connection')).json();
    assert.equal(seen.clientId, 'claude-fixture'); assert.ok(seen.firstToolAt);
    assert.deepEqual((await (await app.request('/api/state')).json()).connection, seen);
    assert.equal(await (await app.request('/api/connection', { user: 'bob' })).json(), null);
    assert.equal((await app.request('/api/connection', { user: 'unknown' })).status, 401);
    assert.equal((await app.request('/api/connection', { csrf: app.token('bob') })).status, 403);
    // The website cannot write it: there is no POST route and a client's own marker file is ignored if malformed.
    assert.equal((await app.request('/api/connection', { data: { firstSeenAt: new Date().toISOString() } })).status, 404);
    await app.workspaces.get('bob').write(CONNECTION_SEEN_PATH, '{"firstSeenAt":"yesterday"}');
    assert.equal(await (await app.request('/api/connection', { user: 'bob' })).json(), null);
  } finally { await app.close(); }
});
test('Claude needs no plan; an unknown plan or provider is still refused; website tasks still go through the chat', async () => {
  const app = await startHostedFixture();
  try {
    assert.equal((await app.request('/api/onboarding', { data: { provider: 'claude' } })).status, 200);
    assert.deepEqual(JSON.parse(await app.workspaces.get('alice').read('data/plainhand/onboarding.json')), { provider: 'claude', plan: '' });
    assert.equal((await app.request('/api/onboarding', { data: { provider: 'claude', plan: 'Platinum' } })).status, 400);
    assert.equal((await app.request('/api/onboarding', { data: { provider: 'chatgpt' } })).status, 400);
    assert.equal((await app.request('/api/onboarding', { data: { provider: 'chatgpt', plan: 'Plus' } })).status, 200);
    // Hosted safety rules are unchanged: the website never starts AI work, and approvals stay candidate-only.
    for (const [path, data] of [['/api/tasks', { kind: 'standard' }], ['/api/conversation', { text: 'hi' }], ['/api/action', { name: 'tasks.prepare', input: { jobId: 'x' } }]]) assert.equal((await app.request(path, { data })).status, 409, path);
    assert.equal((await app.workspaces.get('alice').load()).tasks.length, 0);
  } finally { await app.close(); }
});
test('prompts, links and connection summary: short, plain, encoded, honest about use', () => {
  assert.equal(claudeNewChatUrl('Use Plainhand to draft my master resume.'), 'https://claude.ai/new?q=Use%20Plainhand%20to%20draft%20my%20master%20resume.');
  assert.equal(claudeNewChatUrl('a&b=c d'), 'https://claude.ai/new?q=a%26b%3Dc%20d');
  assert.deepEqual(connectionSummary(null), { connected: false, used: false, state: 'none', otherName: null });
  const now = Date.parse('2026-12-08T12:00:00Z');
  const claude = (extra = {}) => ({ claude: { firstSeenAt: '2026-12-08T11:00:00Z', lastSeenAt: '2026-12-08T11:30:00Z', firstToolAt: null, lastOkAt: null, active: true, ...extra }, others: [] });
  // Reached, no step yet: green, but says a step hasn't happened.
  assert.deepEqual(connectionSummary(claude(), now), { connected: true, used: false, state: 'connected', idleDays: 0, lastOkDays: null, otherName: null });
  // A step finished: "used" comes from a successful call, not from contact.
  assert.equal(connectionSummary(claude({ firstToolAt: '2026-12-08T11:31:00Z' }), now).used, false);
  assert.deepEqual(connectionSummary(claude({ firstSeenAt: '2026-12-01T11:00:00Z', lastSeenAt: '2026-12-05T11:00:00Z', lastOkAt: '2026-12-05T11:00:00Z' }), now), { connected: true, used: true, state: 'connected', idleDays: 3, lastOkDays: 3, otherName: null });
  // Review findings: another client is not Claude; an old contact is not green; removed access is not connected.
  assert.deepEqual(connectionSummary({ claude: null, others: [{ kind: 'chatgpt', lastSeenAt: '2026-12-08T11:00:00Z' }] }, now), { connected: false, used: false, state: 'other', otherName: 'ChatGPT' });
  assert.equal(connectionSummary({ claude: null, others: [{ kind: 'other' }] }, now).otherName, 'another app');
  assert.equal(connectionSummary({ claude: null, others: [], unknown: { lastSeenAt: '2026-12-01T00:00:00Z' } }, now).state, 'other');
  assert.equal(connectionSummary(claude({ lastSeenAt: '2026-11-20T00:00:00Z' }), now).state, 'stale');
  assert.equal(connectionSummary(claude({ active: false }), now).state, 'disconnected');
  assert.equal(connectionSummary(claude({ active: false }), now).connected, false);
  assert.equal(connectionSummary(claude({ active: null }), now).state, 'connected', 'unknown access (no grant list) is not called removed');
  for (const prompt of EXAMPLE_PROMPTS) { assert.match(prompt, /^Use Plainhand to /); assert.ok(prompt.length < 80); }
  // Claude's steps name every button the way Claude does, and the failure copy covers each known case.
  const steps = setupCoverage.claude.steps.map(s => s.text).join(' ');
  for (const word of ['Customize', 'Connectors', 'Add custom connector', 'Connect', 'Allow']) assert.ok(steps.includes(word), word);
  assert.deepEqual(CLAUDE_PROBLEMS.map(p => p.id), ['no-button', 'cannot-reach', 'not-in-chat', 'signed-out']);
  const free = CLAUDE_PROBLEMS[0].body.join(' ');
  for (const word of ['Free plan', 'one custom connector', 'Team or Enterprise', 'Owner', 'Organization settings']) assert.ok(free.includes(word), word);
  assert.match(ADMIN_MESSAGE('https://plainhand.test'), /https:\/\/plainhand\.test\/mcp/);
});
