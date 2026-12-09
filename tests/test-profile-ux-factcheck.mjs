// Profile & brain UX and the fact-check override:
//   1. Step 4 feedback is saved, un-reviews the summary, starts a rebuild, and reaches
//      the interview prompt (candidateFeedback, previousUnderstanding, rebuildFromFeedback).
//   2. The current story holds the step 1 story and every saved story, not the newest 12.
//   3. Inline inputs: story/add saves the candidate's words; profile strength names the
//      missing foundation fields and the requirements roles found no evidence for.
//   4. A master resume or packet draft the factual review flags is kept with its exact
//      issues; only an explicit, confirmed candidate override keeps it, the override is
//      recorded (time, issues, note) and audited, and approval then works.
//   5. Hosted mode saves feedback and stories through the same actions.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createPlainhand } from '../plainhand-server.mjs';
import { Workspace, digest, storyKey } from '../plainhand/store.mjs';
import { MemoryStorage } from '../plainhand/storage.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { profileStrength } from '../plainhand/profile-strength.mjs';
import { currentStory } from '../plainhand/web/ui/profile-progress.mjs';
import { blockingFindings, overrideBlocking } from '../plainhand/claim-calibration.mjs';
import { overrideStandardFactCheck } from '../plainhand/standard.mjs';
import { createCloudApp, SESSION_COOKIE } from '../plainhand/cloud/app.mjs';

async function harness() {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-ux-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, features: [], startFeatures: false, workflowOptions: {
    agent: fixtureAgent,
    verifier: async () => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: 'This is an engineering role designing and testing hardware. '.repeat(10), checkedAt: new Date().toISOString(), reason: 'Fixture browser verification.' }),
    renderer: async (workspace, state, job) => { const pdf = `output/test-${job.id}-${Date.now()}.pdf`; await workspace.write(pdf, 'test-pdf'); return { pdf, pdfHash: digest(Buffer.from('test-pdf')), artifacts: [pdf] }; },
  } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const request = async (endpoint, input) => {
    const response = await fetch(base + '/api/' + endpoint, { method: input === undefined ? 'GET' : 'POST', headers: { 'X-Plainhand-Token': app.token, ...(input === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
    return { status: response.status, data: await response.json() };
  };
  const state = (await request('state')).data;
  assert.equal((await request('profile', { profile: candidate, revision: state.revision })).status, 200);
  assert.equal((await request('provider', { id: 'codex' })).status, 200);
  const run = async (kind, jobId = null) => {
    const result = await request('tasks', { kind, jobId });
    assert.equal(result.status, 202, JSON.stringify(result.data));
    await app.workflow.queue;
    return (await app.workspace.load()).tasks.find(t => t.id === result.data.taskId);
  };
  const close = async () => { await app.close(); await rm(root, { recursive: true, force: true }); };
  return { app, request, run, close };
}

test('Step 4 feedback is saved, un-reviews the summary and rebuilds it with the candidate’s notes', async () => {
  const h = await harness();
  try {
    const seen = [];
    h.app.workflow.agent = (provider, instruction, data) => { if (instruction.includes('Interview a')) seen.push(data); return fixtureAgent(provider, instruction, data); };
    await h.request('conversation', { text: 'I built the test rig for the chassis and cut setup time by 30 percent.' });
    await h.app.workflow.queue;
    assert.equal((await h.request('understanding/approve', {})).status, 200);
    assert.equal((await h.app.workspace.load()).understanding.approved, true);

    const empty = await h.request('understanding/feedback', { text: '   ' });
    assert.equal(empty.status, 400);
    const saved = await h.request('understanding/feedback', { text: 'I supported the rig build, I did not lead it. My voice is more formal.' });
    assert.equal(saved.status, 202, JSON.stringify(saved.data));
    assert.ok(saved.data.id && saved.data.taskId);
    await h.app.workflow.queue;

    const state = await h.app.workspace.load();
    assert.deepEqual(state.understandingFeedback.map(note => note.text), ['I supported the rig build, I did not lead it. My voice is more formal.']);
    const task = state.tasks.find(t => t.id === saved.data.taskId);
    assert.equal(task.kind, 'interview'); assert.equal(task.input.fromFeedback, true); assert.equal(task.status, 'complete');
    const rebuild = seen.at(-1);
    assert.deepEqual(rebuild.candidateFeedback.map(note => note.text), ['I supported the rig build, I did not lead it. My voice is more formal.']);
    assert.equal(rebuild.rebuildFromFeedback, true);
    assert.equal(rebuild.previousUnderstanding.summary, 'You have hands-on engineering design experience.');
    assert.equal(state.understanding.approved, false, 'the rebuilt summary waits for review again');
    assert.ok(state.understandingLog.some(entry => entry.event === 'feedback'));

    // A later ordinary rebuild still applies the saved note, but does not force a full summary.
    await h.run('interview');
    assert.equal(seen.at(-1).candidateFeedback.length, 1);
    assert.equal(seen.at(-1).rebuildFromFeedback, undefined);

    assert.equal((await h.request('understanding/feedback/remove', { id: saved.data.id })).status, 200);
    assert.deepEqual((await h.app.workspace.load()).understandingFeedback, []);
    assert.equal((await h.request('understanding/feedback/remove', { id: saved.data.id })).status, 400);
  } finally { await h.close(); }
});

test('feedback without an AI account is still saved, and the response says why nothing was rebuilt', async () => {
  const h = await harness();
  try {
    await h.app.workspace.mutate(state => { state.provider = null; });
    const saved = await h.request('understanding/feedback', { text: 'Leave out the robotics club.' });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.taskId, null);
    assert.match(saved.data.message, /Connect an AI first/);
    assert.equal((await h.app.workspace.load()).understandingFeedback.length, 1);
  } finally { await h.close(); }
});

test('story/add saves the candidate’s own words and the current story lists every entry', async () => {
  const h = await harness();
  try {
    for (let i = 1; i <= 15; i++) assert.equal((await h.request('story/add', { text: `Story number ${i}: I ran ${i} load tests on the chassis.`, topic: 'Testing' })).status, 200);
    assert.equal((await h.request('story/add', { text: '' })).status, 400);
    const state = (await h.request('state')).data;
    const story = currentStory(state);
    assert.equal(story.base, candidate.story.trim());
    assert.equal(story.told.length, 15, 'all saved stories, not only the newest 12');
    assert.equal(story.count, candidate.story.trim() ? 16 : 15);
    assert.equal(story.told[0].text, 'Story number 1: I ran 1 load tests on the chassis.');
    assert.ok(story.told.every(m => m.key === storyKey(m)));
    // Editing and deleting through the same keys updates the list.
    assert.equal((await h.request('story/edit', { key: story.told[0].key, text: 'Story one, corrected.' })).status, 200);
    assert.equal((await h.request('story/remove', { key: story.told[1].key })).status, 200);
    const after = currentStory((await h.request('state')).data);
    assert.equal(after.told.length, 14);
    assert.equal(after.told[0].text, 'Story one, corrected.');
  } finally { await h.close(); }
});

test('profile strength names missing foundation fields and uncovered requirements for inline inputs', () => {
  const evaluation = (gaps) => ({ matches: [{ text: 'Design', evidence: [{ sourceId: 'cv', quote: 'Designed things' }] }], gaps });
  const state = {
    profile: { name: 'Ana', resume: 'Resume text', roles: '', location: '', story: '', voice: '' },
    conversation: [], writingSamples: [],
    jobs: [{ id: 'a', evaluation: evaluation(['No SQL experience shown', 'No budget ownership']) }, { id: 'b', evaluation: evaluation(['No SQL experience shown']) }],
  };
  const s = profileStrength(state);
  assert.deepEqual(s.foundation.missingFields, ['roles', 'location', 'story', 'voice']);
  assert.equal(s.coverage.evaluated, 2); assert.equal(s.coverage.minimum, 3);
  assert.deepEqual(s.coverage.uncovered, [{ text: 'No SQL experience shown', roles: 2 }, { text: 'No budget ownership', roles: 1 }]);
});

test('an overridden unsupported claim stays unsupported and visible but no longer blocks', () => {
  const calibration = { claims: [
    { id: 'resume:0', text: 'Cut costs by 40%', rating: 'unsupported', signals: ['number-not-in-sources'] },
    { id: 'resume:1', text: 'Built a rig', rating: 'balanced', signals: [] },
  ] };
  assert.equal(blockingFindings(calibration).length, 1);
  const kept = overrideBlocking(calibration);
  assert.equal(blockingFindings(kept).length, 0);
  assert.equal(kept.claims[0].rating, 'unsupported');
  assert.equal(kept.claims[0].factCheckOverridden, true);
  assert.equal(kept.claims[1].factCheckOverridden, undefined);
  assert.throws(() => overrideStandardFactCheck({}, 'x', { at: 'now' }), /no flagged master resume draft/);
  assert.throws(() => overrideStandardFactCheck({ standardBlocked: { draft: {}, contextHash: 'old' } }, 'new', { at: 'now' }), /profile changed/);
});

test('a flagged master resume is kept with its issues; only a confirmed override keeps it, and approval then works', async () => {
  const h = await harness();
  try {
    h.app.workflow.agent = (provider, instruction, data) => instruction.includes('Review this') ? { passed: false, issues: ['The chassis line claims a weight saving no source states.'] } : fixtureAgent(provider, instruction, data);
    const task = await h.run('standard');
    assert.equal(task.status, 'failed');
    assert.match(task.message, /factual review found issues/);
    let state = await h.app.workspace.load();
    assert.equal(state.standard, undefined, 'nothing flagged becomes the master resume on its own');
    assert.ok(state.standardBlocked.draft.resume.length, 'the flagged draft is kept');
    assert.deepEqual(state.standardBlocked.issues, ['The chassis line claims a weight saving no source states.']);
    assert.equal((await h.request('standard/approve', {})).status, 400);

    const unconfirmed = await h.request('standard/override', { note: 'checked' });
    assert.equal(unconfirmed.status, 400);
    assert.match(unconfirmed.data.error, /Confirm/);
    const kept = await h.request('standard/override', { confirm: true, note: 'The weight saving is on my team’s final report.' });
    assert.equal(kept.status, 200, JSON.stringify(kept.data));
    state = await h.app.workspace.load();
    assert.equal(state.standardBlocked, undefined);
    assert.equal(state.standard.factCheckOverride.factCheckOverridden, true);
    assert.deepEqual(state.standard.factCheckOverride.issues, ['The chassis line claims a weight saving no source states.']);
    assert.equal(state.standard.factCheckOverride.note, 'The weight saving is on my team’s final report.');
    assert.ok(Date.parse(state.standard.factCheckOverride.at));
    assert.equal(state.standard.review.overridden, true);
    assert.deepEqual(state.standard.review.issues, ['The chassis line claims a weight saving no source states.'], 'the flagged issues are never hidden');
    assert.equal((await h.request('state')).data.standardStatus, 'draft', 'an override still waits for approval');
    assert.equal((await h.request('standard/approve', {})).status, 200);
    assert.equal((await h.request('state')).data.standardStatus, 'approved');
    const audit = await h.app.workspace.read('data/plainhand/audit.jsonl');
    assert.match(audit, /standard\.overrideFactCheck/);
    assert.equal((await h.request('standard/override', { confirm: true })).status, 400, 'nothing left to override');

    // A clean rewrite replaces the override.
    h.app.workflow.agent = fixtureAgent;
    assert.equal((await h.run('standard')).status, 'complete');
    state = await h.app.workspace.load();
    assert.equal(state.standard.factCheckOverride, undefined);
  } finally { await h.close(); }
});

test('a flagged master draft from an older profile cannot be kept', async () => {
  const h = await harness();
  try {
    h.app.workflow.agent = (provider, instruction, data) => instruction.includes('Review this') ? { passed: false, issues: ['Unsupported claim.'] } : fixtureAgent(provider, instruction, data);
    await h.run('standard');
    const state = await h.app.workspace.load();
    await h.request('profile', { profile: { ...state.profile, roles: 'Design Engineer' }, revision: state.revision });
    const refused = await h.request('standard/override', { confirm: true });
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /profile changed/);
  } finally { await h.close(); }
});

test('a flagged packet keeps its draft and issues; a confirmed override builds it, records it and allows approval', async () => {
  const h = await harness();
  try {
    const id = (await h.request('jobs', { company: 'Test', title: 'Engineer', url: 'https://jobs.lever.co/test/1' })).data.id;
    await h.run('evaluate', id); await h.request('jobs/update', { id, selected: true });
    h.app.workflow.agent = (provider, instruction, data) => instruction.includes('Review this') ? { passed: false, issues: ['resume:0 claims a weight saving no source states.'] } : fixtureAgent(provider, instruction, data);
    assert.equal((await h.run('prepare', id)).status, 'failed');
    let job = (await h.app.workspace.load()).jobs[0];
    assert.equal(job.stage, 'review-blocked');
    assert.equal(job.packet, undefined, 'a flagged draft is never the packet on its own');
    assert.ok(job.factCheck.packet.resume.length, 'the flagged draft is kept');
    assert.deepEqual(job.factCheck.review.issues, ['resume:0 claims a weight saving no source states.']);
    assert.ok(job.factCheck.review.problems.length);
    assert.equal((await h.request('packet/approve', { id })).status, 400);
    assert.equal((await h.request('packet/override', { id })).status, 400, 'the override needs the explicit confirmation');

    const kept = await h.request('packet/override', { id, confirm: true, note: 'I checked the report.' });
    assert.equal(kept.status, 200, JSON.stringify(kept.data));
    job = (await h.app.workspace.load()).jobs[0];
    assert.equal(job.factCheck, undefined);
    assert.ok(job.packet.resume.length && job.pdf && job.pdfHash);
    assert.equal(job.stage, 'packet-ready');
    assert.equal(job.review.overridden, true);
    assert.deepEqual(job.review.issues, ['resume:0 claims a weight saving no source states.'], 'the flagged issues stay on the packet');
    assert.equal(job.factCheckOverride.factCheckOverridden, true);
    assert.deepEqual(job.factCheckOverride.issues, ['resume:0 claims a weight saving no source states.']);
    assert.equal(job.factCheckOverride.note, 'I checked the report.');
    assert.equal(job.approvedHash, null, 'the override is not an approval');
    assert.equal(job.submittedAt, undefined);
    const written = JSON.parse(await h.app.workspace.read(`output/packet-${id}.json`));
    assert.equal(written.factCheckOverride.factCheckOverridden, true);
    assert.match(await h.app.workspace.read('data/plainhand/audit.jsonl'), /packet\.overrideFactCheck/);

    assert.equal((await h.request('packet/approve', { id })).status, 200, 'the same issues no longer block approval');
    job = (await h.app.workspace.load()).jobs[0];
    assert.ok(job.approvedHash);
    assert.notEqual(job.status, 'Applied', 'nothing is ever submitted');

    // A later clean packet replaces the override.
    h.app.workflow.agent = fixtureAgent;
    assert.equal((await h.run('prepare', id)).status, 'complete');
    job = (await h.app.workspace.load()).jobs[0];
    assert.equal(job.factCheckOverride, undefined);
    assert.equal(job.review.overridden, undefined);
  } finally { await h.close(); }
});

test('a flagged packet cannot be kept after the profile changes, and agents cannot override it', async () => {
  const h = await harness();
  try {
    const id = (await h.request('jobs', { company: 'Test', title: 'Engineer', url: 'https://jobs.lever.co/test/1' })).data.id;
    await h.run('evaluate', id); await h.request('jobs/update', { id, selected: true });
    h.app.workflow.agent = (provider, instruction, data) => instruction.includes('Review this') ? { passed: false, issues: ['Unsupported claim.'] } : fixtureAgent(provider, instruction, data);
    await h.run('prepare', id);
    for (const actor of ['agent', 'mcp']) await assert.rejects(h.app.registry.run('packet.overrideFactCheck', { jobId: id, confirm: true }, { actor, confirmed: true }), error => error.code === 'candidate_only');
    await h.request('story/add', { text: 'I also machined the brackets for the rig myself.' });
    const refused = await h.request('packet/override', { id, confirm: true });
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /changed since this draft/);
  } finally { await h.close(); }
});

test('hosted mode saves feedback and stories through the same actions and asks the chat to rebuild', async () => {
  const userId = randomUUID();
  const workspace = new Workspace('fixture', { storage: new MemoryStorage() });
  await workspace.saveProfile({ ...(await workspace.load()).profile, ...candidate }, (await workspace.load()).revision);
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
    const headers = { cookie: `${SESSION_COOKIE}=fixture`, origin: 'https://plainhand.test' };
    const page = await (await fetch(base, { headers })).text();
    headers['x-plainhand-token'] = /name="plainhand-session" content="([^"]+)"/.exec(page)[1];
    const post = async (endpoint, body) => { const response = await fetch(`${base}/api/${endpoint}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: response.status, data: await response.json() }; };
    const feedback = await post('understanding/feedback', { text: 'I did not manage the team.' });
    assert.equal(feedback.status, 200, JSON.stringify(feedback.data));
    assert.equal(feedback.data.chat, true);
    assert.equal(feedback.data.taskId, null);
    const story = await post('story/add', { text: 'I organised the Formula SAE testing schedule for 12 people.' });
    assert.equal(story.status, 200, JSON.stringify(story.data));
    const state = await workspace.load();
    assert.equal(state.understandingFeedback[0].text, 'I did not manage the team.');
    assert.ok(state.conversation.some(m => m.role === 'user' && m.text.startsWith('I organised')));
    assert.equal((await post('standard/override', { confirm: true })).status, 400);
    assert.equal((await post('packet/override', { id: 'missing', confirm: true })).status, 400);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
