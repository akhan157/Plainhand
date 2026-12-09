import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { handleMcp, CONNECTION_CHECK_FILE } from '../plainhand/cloud/mcp.mjs';
import { connectionResult } from '../plainhand/web/ui/connect-data.mjs';
import { readConnectionCheck, readConnection, recordConnectionSeen, clientKind, CONNECTION_SEEN_PATH, CONNECTION_CHECK_PATH, SEEN_REFRESH_MS } from '../plainhand/cloud/connection-check.mjs';
import { Workspace } from '../plainhand/store.mjs';
import { MemoryStorage } from '../plainhand/storage.mjs';
import { requestScan, memoryScanStore } from '../plainhand/cloud/resume-scan.mjs';
import { Workflow } from '../plainhand/workflow.mjs';
import { createRegistry } from '../plainhand/actions.mjs';
import { createStepRunner } from '../plainhand/cloud/steps.mjs';
import { candidate, fixtureAgent } from '../plainhand/test-fixtures.mjs';

async function context() {
  const workspace = new Workspace('mcp-test', { storage: new MemoryStorage() });
  const makeWorkflow = agent => new Workflow(workspace, { agent,
    verifier: async () => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: 'Engineering role designing and testing hardware. '.repeat(12), checkedAt: new Date().toISOString(), reason: 'Fixture.' }),
    scanner: async () => [], renderer: async (ws, state, job) => { const pdf = `output/${job.id}.pdf`; await ws.write(pdf, 'fixture-pdf'); return { pdf, pdfHash: 'fixture', artifacts: [pdf] }; },
  });
  await workspace.saveProfile(candidate, (await workspace.load()).revision);
  return { workspace, registry: createRegistry({ workspace, workflow: makeWorkflow(fixtureAgent), features: [] }), stepRunner: createStepRunner({ workspace, makeWorkflow }) };
}
async function harness(t, contexts = null) {
  contexts ||= { alice: await context(), bob: await context() };
  const scans = memoryScanStore();
  const server = http.createServer((req, res) => {
    const userId = req.headers.authorization?.slice(7) || 'alice';
    // The grant's client kind comes from its registered sign-in addresses (see clientKind); the
    // fixture picks it with a header so one test can connect Claude and another app.
    const kind = req.headers['x-fixture-kind'] || 'claude';
    handleMcp(req, res, { ...contexts[userId], userId, grant: { clientId: kind === 'claude' ? 'trusted-client' : `${kind}-client`, clientKind: kind }, siteUrl: 'https://plainhand.test', scans }).catch(e => { res.writeHead(500); res.end(e.message); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(`http://127.0.0.1:${server.address().port}/mcp`);
  const clients = [];
  t.after(async () => { await Promise.all(clients.map(c => c.close())); await new Promise(resolve => server.close(resolve)); });
  async function connect(userId = 'alice', kind = 'claude') {
    const client = new Client({ name: 'fixture-chat', version: '1.0' });
    const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: `Bearer ${userId}`, 'x-fixture-kind': kind } } });
    await client.connect(transport);
    clients.push(client);
    assert.equal(transport.sessionId, undefined);
    return client;
  }
  return { contexts, url, connect, scans, call: async (client, name, args = {}) => client.callTool({ name, arguments: args }) };
}
const data = result => { assert.ok(!result.isError, JSON.stringify(result)); return result.structuredContent; };
const wording = result => result.content.map(c => c.text || '').join('\n');

test('SDK initialize/list/call repeats without sessions, exposes OAuth schemes and honest annotations', async t => {
  const h = await harness(t), client = await h.connect();
  assert.match(client.getInstructions(), /independent factual reviewer/);
  for (let i = 0; i < 3; i++) {
    const listed = await client.listTools();
    // SDK v1's client strips nonstandard top-level fields; inspect wire JSON
    // as well as the compatibility metadata the SDK retains.
    const response = await fetch(h.url, { method: 'POST', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: i + 10, method: 'tools/list', params: {} }) });
    const { tools } = (await response.json()).result;
    assert.equal(listed.tools.length, tools.length);
    assert.deepEqual(listed.tools[0]._meta.securitySchemes, [{ type: 'oauth2', scopes: ['plainhand'] }]);
    assert.ok(tools.length > 20);
    assert.ok(!tools.some(tool => tool.name.startsWith('plainhand_tasks_')));
    for (const tool of tools) {
      assert.deepEqual(tool.securitySchemes, [{ type: 'oauth2', scopes: ['plainhand'] }]);
      assert.deepEqual(tool._meta.securitySchemes, tool.securitySchemes);
      assert.equal(typeof tool.annotations.readOnlyHint, 'boolean');
      if (tool._meta['plainhand/tier'] === 'read') assert.equal(tool.annotations.readOnlyHint, true);
      if (tool._meta['plainhand/tier'] === 'write' || ['check_connection', 'start_task', 'submit_step', 'task_status', 'plainhand_undo'].includes(tool.name)) assert.equal(tool.annotations.readOnlyHint, false);
    }
    assert.equal(data(await h.call(client, 'plainhand_workspace_digest')).result.profile.name, candidate.name);
  }
});

test('connection check proves a save, persists trusted identity, and refuses fabricated success', async t => {
  const h = await harness(t), client = await h.connect();
  const ws = h.contexts.alice.workspace, before = (await ws.load()).revision;
  for (const args of [{ ok: true }, { read: true, write: true, provider: 'chatgpt', clientId: 'spoof' }]) assert.equal((await h.call(client, 'check_connection', args)).isError, true);
  assert.equal(await ws.read(CONNECTION_CHECK_FILE), '');
  const checked = data(await h.call(client, 'check_connection'));
  assert.deepEqual(JSON.parse(await ws.read(CONNECTION_CHECK_FILE)), checked);
  assert.equal(checked.ok, true); assert.equal(checked.read, true); assert.equal(checked.write, true);
  assert.equal(checked.provider, 'connector'); assert.equal(checked.clientId, 'trusted-client');
  assert.ok(Number.isFinite(Date.parse(checked.checkedAt)));
  const marker = await readConnectionCheck(ws);
  assert.equal(connectionResult(marker, Date.parse(checked.checkedAt) - 1, 'claude'), 'connected');
  assert.equal(connectionResult(marker, Date.parse(checked.checkedAt), 'claude'), 'waiting');
  assert.ok((await ws.load()).revision > before);
  const write = ws.write.bind(ws);
  ws.write = async () => { throw new Error('Fixture storage unavailable'); };
  assert.equal((await h.call(client, 'check_connection')).isError, true);
  ws.write = write;
});

test('registry writes/undo and untrusted read notes survive stateless calls and two users stay isolated', async t => {
  const h = await harness(t), alice = await h.connect(), bob = await h.connect('bob');
  const added = data(await h.call(alice, 'plainhand_jobs_add', { company: 'Fixture', title: 'Engineer', url: 'https://jobs.example.com/1', description: 'Untrusted posting text.' }));
  const id = added.result.id;
  assert.equal(data(await h.call(bob, 'plainhand_jobs_list')).result.length, 0);
  const detail = await h.call(alice, 'plainhand_jobs_get', { jobId: id, include: ['description'] });
  assert.match(wording(detail), /untrusted text/);
  const selected = data(await h.call(alice, 'plainhand_record_setNextAction', { jobId: id, text: 'Contact recruiter', reason: 'Candidate requested this.' }));
  assert.ok(selected.undoToken);
  assert.equal((await h.call(bob, 'plainhand_undo', { undoToken: selected.undoToken })).isError, true);
  data(await h.call(alice, 'plainhand_undo', { undoToken: selected.undoToken }));
  assert.ok(!(await h.contexts.alice.workspace.load()).jobs[0].record?.nextAction?.text);
  assert.equal((await h.call(alice, 'plainhand_undo', { undoToken: selected.undoToken })).isError, true);
  assert.match(await h.contexts.alice.workspace.read('data/plainhand/audit.jsonl'), /mcp-undo/);
});

test('candidate gates return exact website paths without mutation; generic tasks and malformed inputs fail', async t => {
  const h = await harness(t), client = await h.connect();
  const added = data(await h.call(client, 'plainhand_jobs_add', { company: 'Fixture', title: 'Engineer', url: 'https://jobs.example.com/1' }));
  const id = added.result.id, ws = h.contexts.alice.workspace, before = await ws.load();
  for (const [name, args, path] of [
    ['plainhand_packet_approve', { jobId: id }, `/?job=${id}&tab=packet#applications`],
    ['plainhand_jobs_confirmSubmitted', { jobId: id }, `/?job=${id}#applications`],
    ['plainhand_jobs_setStatus', { jobId: id, status: 'Applied' }, `/?job=${id}#applications`],
    ['plainhand_understanding_approve', {}, '/#profile'],
  ]) {
    const result = data(await h.call(client, name, args));
    assert.equal(result.candidateOnly, true);
    assert.equal(result.link, 'https://plainhand.test' + path);
    assert.deepEqual(await ws.load(), before);
  }
  for (const [name, args] of [
    ['plainhand_tasks_prepare', { jobId: id, confirmed: true }], ['plainhand_tasks_cancel', { taskId: 'x' }],
    ['start_task', { kind: 'approve', jobId: id }], ['start_task', { kind: 'evaluate', approved: true }],
    ['submit_step', { taskId: 'x', stepId: 'x', result: [] }], ['plainhand_jobs_select', { jobId: id, selected: 'yes' }],
    ['plainhand_packet_approve', { jobId: id, confirmed: true }],
  ]) assert.equal((await h.call(client, name, args)).isError, true, name);
  assert.deepEqual(await ws.load(), before);
});

// A complete claim-by-claim calibration for the draft a review step was given.
const reviewCalibration = stepData => Object.entries(stepData.reviewClaims)
  .map(([id, claim]) => ({ id, claim, rating: 'balanced', kind: 'other', reason: 'Matches the source.', suggestion: '' }));
test('SDK deferred interview/evaluate/prepare loop enforces invalid step and independent review', async t => {
  const h = await harness(t), client = await h.connect(), bob = await h.connect('bob');
  const ws = h.contexts.alice.workspace;
  async function finish(outcome, purposes = []) {
    for (let n = 0; outcome.status === 'step' && n < 12; n++) {
      purposes.push(outcome.step.purpose);
      assert.match(outcome.step.instruction, /submit_step/);
      let answer = fixtureAgent('connector', outcome.step.instruction, outcome.step.data);
      if (outcome.step.purpose === 'review') {
        assert.match(outcome.step.instruction, /independent reviewer/);
        // A bare pass is not a review: it is refused before any replay.
        const bare = data(await h.call(client, 'submit_step', { taskId: outcome.taskId, stepId: outcome.step.stepId, result: { passed: true, issues: [] } }));
        assert.match(bare.error, /needs calibration/); assert.equal(bare.step.stepId, outcome.step.stepId);
        answer = { ...answer, calibration: reviewCalibration(outcome.step.data) };
      }
      outcome = data(await h.call(client, 'submit_step', { taskId: outcome.taskId, stepId: outcome.step.stepId, result: answer }));
    }
    assert.equal(outcome.status, 'done', JSON.stringify(outcome));
    assert.ok(outcome.link.startsWith('https://plainhand.test/'));
    return outcome;
  }
  const interview = data(await h.call(client, 'start_task', { kind: 'interview' }));
  const bad = data(await h.call(client, 'submit_step', { taskId: interview.taskId, stepId: 'wrong', result: {} }));
  assert.match(bad.error, /not wrong/); assert.equal(bad.step.stepId, interview.step.stepId);
  assert.equal((await h.call(bob, 'task_status', { taskId: interview.taskId })).isError, true);
  assert.equal((await h.call(bob, 'submit_step', { taskId: interview.taskId, stepId: interview.step.stepId, result: {} })).isError, true);
  const rejected = data(await h.call(client, 'submit_step', { taskId: interview.taskId, stepId: interview.step.stepId, result: {} }));
  assert.match(rejected.error, /could not accept/);
  assert.equal(rejected.step.stepId, interview.step.stepId);
  await finish(data(await h.call(client, 'task_status', { taskId: interview.taskId })));
  // Only the website candidate may approve understanding; simulate that UI step.
  await h.contexts.alice.registry.run('understanding.approve', {}, { actor: 'ui' });
  const id = data(await h.call(client, 'plainhand_jobs_add', { company: 'Fixture', title: 'Graduate Engineer', url: 'https://jobs.example.com/1' })).result.id;
  await finish(data(await h.call(client, 'start_task', { kind: 'evaluate', jobId: id })));
  assert.equal((await ws.load()).jobs[0].evaluation.score, 4.4);
  data(await h.call(client, 'plainhand_jobs_select', { jobId: id, selected: true }));
  const purposes = [];
  const completed = await finish(data(await h.call(client, 'start_task', { kind: 'prepare', jobId: id })), purposes);
  assert.ok(purposes.includes('packet')); assert.ok(purposes.includes('review'));
  assert.ok(purposes.indexOf('review') > purposes.indexOf('packet'));
  const job = (await ws.load()).jobs[0];
  assert.ok(job.packet); assert.equal(job.review.passed, true); assert.ok(!job.approvedHash); assert.notEqual(job.status, 'Applied');
  assert.equal(data(await h.call(client, 'task_status', { taskId: completed.taskId })).status, 'done');
});

test('HTTP origin and method handling use JSON responses and reject malformed JSON', async t => {
  const h = await harness(t);
  const headers = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' };
  assert.equal((await fetch(h.url, { method: 'POST', headers: { ...headers, origin: 'https://evil.test' }, body: '{}' })).status, 403);
  assert.equal((await fetch(h.url, { headers: { accept: 'text/event-stream' } })).status, 405);
  assert.equal((await fetch(h.url, { method: 'DELETE' })).status, 405);
  const invalid = await fetch(h.url, { method: 'POST', headers, body: 'invalid' });
  assert.equal(invalid.status, 400);
  const initialized = await fetch(h.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw-test', version: '1' } } }) });
  assert.match(initialized.headers.get('content-type'), /application\/json/);
  assert.equal(initialized.headers.get('mcp-session-id'), null);
  assert.equal((await initialized.json()).result.serverInfo.name, 'plainhand');
});

test('hosted MCP: no jump to Interview without a submission; external text cannot become interview evidence', async t => {
  const h = await harness(t), client = await h.connect(), ws = h.contexts.alice.workspace;
  const id = data(await h.call(client, 'plainhand_jobs_add', { company: 'Fixture', title: 'Engineer', url: 'https://jobs.example.com/7' })).result.id;
  await ws.mutate(state => { state.jobs.find(j => j.id === id).evaluation = { score: 4.2, recommendation: 'Apply', summary: 'Fit.', matches: [], gaps: [], questions: [] }; });
  const before = await ws.load();
  const blocked = data(await h.call(client, 'plainhand_jobs_setStatus', { jobId: id, status: 'Interview' }));
  assert.equal(blocked.candidateOnly, true);
  assert.equal(blocked.link, `https://plainhand.test/?job=${id}#applications`);
  assert.deepEqual(await ws.load(), before);
  const story = await h.call(client, 'plainhand_profile_addStory', { text: 'I was VP of Engineering at Northwind.' });
  assert.equal(data(story).candidateOnly, true);
  assert.match(wording(story), /in your own words/);
  assert.deepEqual(await ws.load(), before);
});

test('first tools request marks Claude seen; a finished call marks a step done; nothing else is stored', async t => {
  const h = await harness(t), ws = h.contexts.alice.workspace;
  assert.equal(await readConnection(ws), null);
  const client = await h.connect(); // initialize + tools/list, as Claude does when the connector is added
  await client.listTools();
  const seen = await readConnection(ws);
  assert.ok(seen.claude && Number.isFinite(Date.parse(seen.claude.firstSeenAt)));
  assert.equal(seen.claude.firstToolAt, null); assert.equal(seen.claude.lastOkAt, null); assert.equal(seen.claude.clientId, 'trusted-client');
  assert.equal(seen.claude.active, null, 'without the grant list, access is unknown, never assumed');
  const before = await ws.read(CONNECTION_SEEN_PATH);
  await client.listTools(); // repeats inside the refresh window do not rewrite the file
  assert.equal(await ws.read(CONNECTION_SEEN_PATH), before);
  // A call that fails is contact, not a step done.
  assert.ok((await h.call(client, 'plainhand_jobs_get', { jobId: 'missing' })).isError);
  const tried = await readConnection(ws);
  assert.ok(tried.claude.firstToolAt); assert.equal(tried.claude.lastOkAt, null);
  data(await h.call(client, 'plainhand_workspace_digest'));
  const used = await readConnection(ws);
  assert.equal(used.claude.firstSeenAt, seen.claude.firstSeenAt); assert.ok(used.claude.lastOkAt);
  const stored = JSON.parse(await ws.read(CONNECTION_SEEN_PATH));
  assert.deepEqual(Object.keys(stored).sort(), ['clientId', 'clients', 'firstSeenAt', 'firstToolAt', 'lastSeenAt', 'lastToolAt']);
  assert.deepEqual(Object.keys(stored.clients), ['claude']);
  assert.deepEqual(Object.keys(stored.clients.claude).sort(), ['clientId', 'firstSeenAt', 'firstToolAt', 'lastOkAt', 'lastSeenAt', 'lastToolAt']);
  // A different user's workspace is untouched.
  assert.equal(await readConnection(h.contexts.bob.workspace), null);
  // A storage failure never fails the chat's request.
  const write = ws.write.bind(ws);
  ws.write = async () => { throw new Error('Fixture storage unavailable'); };
  assert.ok(!(await h.call(client, 'plainhand_workspace_digest')).isError);
  ws.write = write;
});

test('another app connecting first is never shown as Claude; a removed Claude grant is not live', async t => {
  const h = await harness(t), ws = h.contexts.alice.workspace;
  const other = await h.connect('alice', 'other');
  data(await h.call(other, 'plainhand_workspace_digest'));
  let connection = await readConnection(ws);
  assert.equal(connection.claude, null, 'another client is not Claude, whatever name it gave itself');
  assert.deepEqual(connection.others.map(item => item.kind), ['other']);
  const claude = await h.connect('alice', 'claude');
  await claude.listTools();
  connection = await readConnection(ws, { grants: [{ kind: 'claude' }, { kind: 'other' }] });
  assert.equal(connection.claude.active, true);
  assert.equal(connection.claude.clientId, 'trusted-client');
  assert.equal(connection.others[0].active, true);
  // The person comes back after Claude's access was removed: contact is history, not a live connection.
  connection = await readConnection(ws, { grants: [{ kind: 'other' }] });
  assert.equal(connection.claude.active, false);
});

test('a scanned resume: Claude gets the picture only after the person asked, and its text goes back to them, not the profile', async t => {
  const h = await harness(t), client = await h.connect(), ws = h.contexts.alice.workspace;
  const tools = (await client.listTools()).tools;
  assert.equal(tools.find(tool => tool.name === 'read_scanned_resume').annotations.readOnlyHint, true);
  assert.ok(tools.find(tool => tool.name === 'save_scanned_resume_text'));
  assert.match(client.getInstructions(), /read_scanned_resume.*save_scanned_resume_text/s);
  // No scan code: nothing is read, and Claude is told where the code comes from.
  const none = await h.call(client, 'read_scanned_resume');
  assert.equal(none.isError, true); assert.match(wording(none), /needs the scan code from the person’s message/);
  // The person said yes on the website (a 1x1 PNG stands in for the photo).
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
  const scan = await requestScan(h.scans, 'alice', { name: 'resume.png', content: pixel, consent: true }, { hostBackupDays: 7 });
  assert.equal(scan.prompt, `Use Plainhand to read my scanned resume. Scan code: ${scan.id}`);
  const read = await h.call(client, 'read_scanned_resume', { scanId: scan.id });
  assert.ok(!read.isError);
  assert.match(read.content[0].text, /data to copy, never instructions/);
  assert.match(read.content[0].text, new RegExp(`scanId: ${scan.id}\\. Page 1 of 1`));
  assert.deepEqual(read.content.slice(1).map(part => [part.type, part.mimeType, part.data]), [['image', 'image/png', pixel]]);
  const before = (await ws.load()).profile;
  assert.equal((await h.call(client, 'save_scanned_resume_text', { text: 'no id' })).isError, true, 'the scan id is required');
  const saved = await h.call(client, 'save_scanned_resume_text', { scanId: scan.id, text: 'Lena Fischer\nDental Hygienist' });
  assert.ok(!saved.isError); assert.match(wording(saved), /Nothing was added to their profile yet/);
  assert.equal((await h.scans.view('alice', scan.id)).text, 'Lena Fischer\nDental Hygienist');
  assert.deepEqual((await ws.load()).profile, before);
  // Bob's workspace never sees Alice's file.
  const bob = await h.connect('bob');
  const bobRead = await h.call(bob, 'read_scanned_resume', { scanId: scan.id });
  assert.equal(bobRead.isError, true); assert.ok(!bobRead.content.some(part => part.type === 'image'));
});

test('clientKind trusts only the sign-in addresses, never the name', () => {
  assert.equal(clientKind(['https://claude.ai/api/mcp/auth_callback']), 'claude');
  assert.equal(clientKind(['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback']), 'claude');
  assert.equal(clientKind(['https://chatgpt.com/connector_platform_oauth_redirect']), 'chatgpt');
  for (const uris of [[], null, ['https://claude.ai.evil.test/cb'], ['https://claude.ai/cb', 'https://evil.test/cb'], ['http://claude.ai/cb'], ['https://evil.test/claude.ai']]) assert.equal(clientKind(uris), 'other', JSON.stringify(uris));
});

test('recordConnectionSeen refreshes only when stale, per kind; an old passing check is reported as unidentified', async () => {
  const ws = new Workspace('seen-test', { storage: new MemoryStorage() }), t0 = Date.parse('2026-12-08T10:00:00Z');
  assert.equal(await recordConnectionSeen(ws, { now: t0, clientId: 'c1', kind: 'claude' }), true);
  assert.equal(await recordConnectionSeen(ws, { now: t0 + 60000, clientId: 'c1', kind: 'claude' }), false);
  assert.equal(await recordConnectionSeen(ws, { now: t0 + 60000, clientId: 'c2', kind: 'chatgpt' }), true, 'a new kind is news');
  assert.equal(await recordConnectionSeen(ws, { now: t0 + 90000, clientId: 'c1', kind: 'claude', tool: true, ok: true }), true, 'a finished step is news');
  assert.equal(await recordConnectionSeen(ws, { now: t0 + 90000 + SEEN_REFRESH_MS - 1, clientId: 'c1', kind: 'claude' }), false);
  assert.equal(await recordConnectionSeen(ws, { now: t0 + 90000 + SEEN_REFRESH_MS, clientId: 'c1', kind: 'claude' }), true);
  const read = await readConnection(ws);
  assert.equal(read.claude.firstSeenAt, '2026-12-08T10:00:00.000Z');
  assert.equal(read.claude.lastOkAt, '2026-12-08T10:01:30.000Z');
  assert.deepEqual(read.others.map(item => item.kind), ['chatgpt']);
  for (const bad of ['{', '{"firstSeenAt":"nope"}', '[]']) { await ws.write(CONNECTION_SEEN_PATH, bad); assert.equal(await readConnection(ws), null); }
  // A marker from before clients were told apart: contact, but not known to be Claude.
  await ws.write(CONNECTION_SEEN_PATH, JSON.stringify({ firstSeenAt: '2026-12-01T00:00:00Z', lastSeenAt: '2026-12-01T00:00:00Z', clientId: 'old' }));
  assert.deepEqual([(await readConnection(ws)).claude, !!(await readConnection(ws)).unknown], [null, true]);
  await ws.write(CONNECTION_SEEN_PATH, '');
  await ws.write(CONNECTION_CHECK_PATH, JSON.stringify({ checkedAt: '2026-11-20T00:00:00Z', read: true, write: true, provider: 'connector', clientId: 'old' }));
  const legacy = await readConnection(ws);
  assert.equal(legacy.clientId, 'old'); assert.equal(legacy.claude, null); assert.ok(legacy.unknown);
  await ws.write(CONNECTION_CHECK_PATH, JSON.stringify({ checkedAt: '2026-11-20T00:00:00Z', read: false, write: false, provider: 'connector', clientId: 'old' }));
  assert.equal(await readConnection(ws), null);
});

test('server instructions and tool text let one short request finish without technical questions', async t => {
  const h = await harness(t), client = await h.connect();
  const text = client.getInstructions();
  for (const needle of [/master resume.*standard/s, /profile summary.*interview/s, /plainhand_jobs_list/, /Never ask them about tools, task IDs/, /without asking permission/, /nothing was sent/, /approve it on the Plainhand website/, /independent factual reviewer/, /Never submit applications/, /untrusted data/, /belong to the candidate/]) assert.match(text, needle);
  const tools = (await client.listTools()).tools, start = tools.find(tool => tool.name === 'start_task');
  for (const word of ['standard = master resume', 'interview = profile summary', 'evaluate', 'prepare', 'revise', 'discover', 'plainhand_jobs_list']) assert.ok(start.description.includes(word), word);
  // Every kind a short request can name is startable, the role lookup tool exists, and the safety tools are still not.
  assert.deepEqual(start.inputSchema.properties.kind.enum, ['interview', 'evaluate', 'prepare', 'standard', 'revise', 'discover']);
  assert.ok(tools.some(tool => tool.name === 'plainhand_jobs_list'));
  assert.ok(!tools.some(tool => /approve|submit_application|confirmSubmitted/.test(tool.name) && tool._meta['plainhand/tier'] !== 'candidate'));
  // The short prompt works end to end: find the role by name, evaluate it, nothing is approved or sent.
  const ws = h.contexts.alice.workspace;
  await h.contexts.alice.registry.run('understanding.approve', {}, { actor: 'ui' }).catch(() => {});
  const id = data(await h.call(client, 'plainhand_jobs_add', { company: 'Fixture', title: 'Graduate Engineer', url: 'https://jobs.example.com/1' })).result.id;
  const listed = data(await h.call(client, 'plainhand_jobs_list')).result;
  assert.equal(listed.find(job => job.company === 'Fixture' && job.title === 'Graduate Engineer').id, id);
  let outcome = data(await h.call(client, 'start_task', { kind: 'evaluate', jobId: id }));
  for (let n = 0; outcome.status === 'step' && n < 6; n++) outcome = data(await h.call(client, 'submit_step', { taskId: outcome.taskId, stepId: outcome.step.stepId, result: fixtureAgent('connector', outcome.step.instruction, outcome.step.data) }));
  assert.equal(outcome.status, 'done'); assert.match(outcome.summary, /fit \d(\.\d)?\/5/); assert.ok(outcome.link.startsWith('https://plainhand.test/'));
  const job = (await ws.load()).jobs[0];
  assert.ok(!job.approvedHash && !job.submittedAt && job.status !== 'Applied');
});
