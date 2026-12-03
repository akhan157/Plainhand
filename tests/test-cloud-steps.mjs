// The deferred-agent step protocol (plainhand/cloud/steps.mjs) against a
// MemoryStorage workspace: a chat app answers each model call as a step, and
// the server validates and replays deterministically. No Postgres needed: the
// runner only touches workspace files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Workspace } from '../plainhand/store.mjs';
import { MemoryStorage } from '../plainhand/storage.mjs';
import { Workflow } from '../plainhand/workflow.mjs';
import { createStepRunner, MAX_STEP_ATTEMPTS, STEP_TTL_MS } from '../plainhand/cloud/steps.mjs';
import { candidate, fixtureAgent } from '../plainhand/test-fixtures.mjs';
import { agentTask, INTERVIEW_INSTRUCTION, EVALUATE_INSTRUCTION } from '../plainhand/agents.mjs';

async function seedProfile(workspace, overrides = {}) {
  const revision = (await workspace.load()).revision;
  await workspace.saveProfile({ ...candidate, ...overrides }, revision);
}

function makeHarness({ verifierCallCount = { n: 0 } } = {}) {
  const workspace = new Workspace('test', { storage: new MemoryStorage() });
  const makeWorkflow = agent => new Workflow(workspace, {
    agent,
    verifier: async () => { verifierCallCount.n++; return { state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: 'This is an engineering role designing and testing hardware. '.repeat(10), checkedAt: new Date().toISOString(), reason: 'Fixture verification.' }; },
    scanner: async () => [],
    renderer: async (ws, state, job) => { const pdf = `output/test-${job.id}.pdf`; await ws.write(pdf, 'test-pdf'); return { pdf, pdfHash: 'fixture', artifacts: [pdf] }; },
  });
  const runner = createStepRunner({ workspace, makeWorkflow });
  return { workspace, makeWorkflow, runner, verifierCallCount };
}

test('start returns the first step; a valid answer finishes and commits exactly once', async () => {
  const { workspace, runner } = makeHarness();
  await seedProfile(workspace);
  // The "chat": answers the interview step with the fixture-shaped result.
  const step = await runner.start('interview');
  assert.equal(step.status, 'step');
  assert.equal(step.step.purpose, 'interview');
  assert.match(step.step.instruction, /respond.*submit_step/s);
  assert.ok(step.step.resultSchema.properties.summary, 'result schema is attached');
  const answer = { summary: 'Hands-on design and testing.', strengths: ['Physical design'], voice: 'Direct.', questions: ['What changed?'], sampleAnswer: 'I designed and tested a chassis.', gaps: ['Outcomes.'] };
  const done = await runner.submit(step.taskId, step.step.stepId, answer);
  assert.equal(done.status, 'done', JSON.stringify(done));
  const state = await workspace.load();
  assert.equal(state.understanding.result.summary, answer.summary);
  // Replay: the same submit is refused, and current() reports the settled outcome.
  assert.equal((await runner.submit(step.taskId, step.step.stepId, answer)).status, 'done');
  assert.equal((await runner.current(step.taskId)).status, 'done');
});

test('a rejected answer comes back with the reason and the same stepId', async () => {
  const { workspace, runner } = makeHarness();
  await seedProfile(workspace);
  const step = await runner.start('interview');
  // Valid JSON, but the schema requires questions (present) — wrong shape: summary missing.
  const bad = await runner.submit(step.taskId, step.step.stepId, { strengths: ['x'] });
  assert.equal(bad.status, 'step');
  assert.equal(bad.step.stepId, step.step.stepId);
  assert.match(bad.error, /Plainhand could not accept that result: /);
  assert.match(bad.error, /2 tries left/);
  const state = await workspace.load();
  assert.equal(state.understanding, null, 'nothing committed');
  // Then the fixed answer is accepted.
  const ok = await runner.submit(step.taskId, step.step.stepId, { summary: 'S', strengths: ['a'], voice: 'v', questions: [], sampleAnswer: 'sa', gaps: [] });
  assert.equal(ok.status, 'done');
});

test('too many bad answers fail the task; nothing is committed', async () => {
  const { workspace, runner } = makeHarness();
  await seedProfile(workspace);
  const step = await runner.start('interview');
  let outcome = step;
  for (let i = 0; i < MAX_STEP_ATTEMPTS; i++) outcome = await runner.submit(step.taskId, step.step.stepId, { wrong: true });
  assert.equal(outcome.status, 'failed');
  assert.match(outcome.error, /could not accept this step after 3 tries/);
  const state = await workspace.load();
  assert.equal(state.understanding, null);
  assert.equal((await runner.current(step.taskId)).status, 'failed');
});

test('replay only reuses answers whose input did not change', async () => {
  const { workspace, runner } = makeHarness();
  await seedProfile(workspace);
  const step = await runner.start('interview');
  const answer = { summary: 'S1', strengths: ['a'], voice: 'v', questions: [], sampleAnswer: 'sa', gaps: [] };
  // A half-finished evaluate-style flow is overkill here; instead edit the profile so the
  // step's input digest changes, and confirm the accepted answer is not reused.
  await runner.submit(step.taskId, step.step.stepId, answer).then(r => assert.equal(r.status, 'done'));
  // New task, same kind: the profile changed in between (resume below), so the
  // previously recorded digest no longer matches and a fresh step is issued.
  await seedProfile(workspace, { resume: candidate.resume + ' Led the cooling subteam.' });
  const second = await runner.start('interview');
  assert.equal(second.status, 'step');
  assert.notEqual(second.step.stepId, step.step.stepId);
});

test('the posting verifier and job-board scanner run once per task across replays', async () => {
  const { workspace, runner, verifierCallCount } = makeHarness();
  await seedProfile(workspace);
  const jobId = 'job-1';
  await workspace.mutate(state => { state.jobs.push({ id: jobId, company: 'Fixture Co', title: 'Graduate Engineer', url: 'https://jobs.example.com/1', status: 'Evaluated', selected: false, evidence: [], createdAt: new Date().toISOString() }); });
  const step = await runner.start('evaluate', { jobId });
  assert.equal(step.status, 'step');
  assert.equal(verifierCallCount.n, 1, 'verifier ran once for the first pass');
  // Wrong stepId: rejected, then resubmit the right one; the verifier is cached.
  const wrong = await runner.submit(step.taskId, 's0-000000000000', {});
  assert.equal(wrong.status, 'step');
  assert.match(wrong.error, /not s0-000000000000/);
  assert.equal(verifierCallCount.n, 1, 'still cached after the rejected submit');
  const answer = { score: 4.4, recommendation: 'Apply', summary: 'Relevant.', matches: [{ text: 'design and testing', evidence: [{ sourceId: 'cv', quote: 'Designed and tested a lightweight chassis for a Formula SAE team.' }] }], gaps: [], questions: [], legitimacyNotes: [] };
  const done = await runner.submit(step.taskId, step.step.stepId, answer);
  assert.equal(done.status, 'done', JSON.stringify(done));
  assert.match(done.summary, /fit 4\.4\/5/);
  assert.equal(verifierCallCount.n, 1, 'replayed passes reuse the cached verification');
  const job = (await workspace.load()).jobs.find(j => j.id === jobId);
  assert.equal(job.evaluation.score, 4.4);
});

test('an unanswered step expires after STEP_TTL_MS and the task can be restarted', async () => {
  let clock = 0;
  const storage = new MemoryStorage();
  const workspace = new Workspace('test', { storage });
  const makeWorkflow = agent => new Workflow(workspace, { agent, verifier: async () => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: 'This is an engineering role designing and testing hardware. '.repeat(10), checkedAt: new Date().toISOString(), reason: 'Fixture verification.' }), scanner: async () => [], renderer: async () => ({ pdf: 'output/x.pdf', pdfHash: 'h', artifacts: ['output/x.pdf'] }) });
  const runner = createStepRunner({ workspace, makeWorkflow, now: () => clock });
  await seedProfile(workspace);
  const step = await runner.start('interview');
  assert.equal(step.status, 'step');
  clock = STEP_TTL_MS + 1;
  const expired = await runner.submit(step.taskId, step.step.stepId, { summary: 'S', strengths: ['a'], voice: 'v', questions: [], sampleAnswer: 'sa', gaps: [] });
  assert.equal(expired.status, 'interrupted');
  assert.match(expired.error, /waited more than 2 hours/);
  const task = (await workspace.load()).tasks.find(t => t.id === step.taskId);
  assert.equal(task.status, 'interrupted');
});

test('evaluate requires a job; revise without one revises the standard; unknown kinds are refused', async () => {
  const { workspace, runner } = makeHarness();
  await seedProfile(workspace);
  assert.equal((await runner.start('evaluate', {})).status, 'failed');
  assert.match((await runner.start('evaluate', {})).error, /Say which role/);
  const revise = await runner.start('revise', { request: 'make it shorter' });
  assert.equal(revise.status, 'failed');
  assert.match(revise.error, /Write your master resume before asking for changes/);
  const standard = await runner.start('standard');
  assert.equal(standard.status, 'step');
  assert.equal(standard.step.purpose, 'standard');
  const unknownJob = await runner.start('evaluate', { jobId: 'nope' });
  assert.equal(unknownJob.status, 'failed');
  assert.match(unknownJob.error, /Job not found/);
  assert.equal((await runner.start('nonsense')).status, 'failed');
  assert.match((await runner.start('nonsense')).error, /Unknown task/);
  assert.match((await runner.current('not-a-task-id')).error, /No Plainhand task with that id/);
});

test('a chat result wrapped in markdown code fences is unwrapped', async () => {
  const { workspace, runner } = makeHarness();
  await seedProfile(workspace);
  const step = await runner.start('interview');
  const answer = '```json\n' + JSON.stringify({ summary: 'S', strengths: ['a'], voice: 'v', questions: [], sampleAnswer: 'sa', gaps: [] }) + '\n```';
  const done = await runner.submit(step.taskId, step.step.stepId, answer);
  assert.equal(done.status, 'done', JSON.stringify(done));
});

// ── Server-side step validation and the claim/lease race ──────────────────────
test('review results are validated server-side against the exact draft they review', async () => {
  const { stepResultProblem, reviewBinding, schemaProblem } = await import('../plainhand/cloud/steps.mjs');
  const packet = { resume: [{ text: 'Designed a chassis.' }, { text: 'B.S. 2027.' }], answers: [{ question: 'Q', answer: 'A' }], coverLetter: 'I designed and tested a chassis. I would like this role.' };
  const pending = { purpose: 'review', binding: reviewBinding({ packet }) };
  const entry = (id, claim = pending.binding[id] || 'x') => ({ id, claim, rating: 'balanced', kind: 'other', reason: 'r', suggestion: '' });
  const full = Object.keys(pending.binding).map(id => entry(id));
  assert.match(stepResultProblem(pending, { passed: true }), /issues is missing/);
  assert.match(stepResultProblem(pending, { passed: true, issues: [] }), /needs calibration/);
  assert.match(stepResultProblem(pending, { passed: 'yes', issues: [] }), /passed must be true or false/);
  assert.match(stepResultProblem(pending, { passed: true, issues: ['Wrong date.'], calibration: full }), /cannot list issues/);
  assert.match(stepResultProblem(pending, { passed: false, issues: [] }), /must name each blocking issue/);
  assert.match(stepResultProblem(pending, { passed: true, issues: [], calibration: full.slice(1) }), /missing resume:0/);
  assert.match(stepResultProblem(pending, { passed: true, issues: [], calibration: [...full, entry('resume:5')] }), /not in this draft/);
  assert.match(stepResultProblem(pending, { passed: true, issues: [], calibration: [...full.slice(0, 3), entry('cover:0', 'I led a team of fifty.')] }), /copied exactly from this draft/);
  assert.match(stepResultProblem(pending, { passed: true, issues: [], calibration: [{ ...full[0], rating: 'great' }, ...full.slice(1)] }), /rating must be one of/);
  assert.match(stepResultProblem(pending, { passed: true, issues: [], calibration: full.slice(0, -1) }), /missing cover:1/);
  assert.match(stepResultProblem(pending, { passed: true, issues: [], calibration: [...full, full[0]] }), /duplicate/);
  assert.match(stepResultProblem(pending, { passed: true, issues: [], calibration: [entry('resume:0', 'A different draft.'), ...full.slice(1)] }), /copied exactly/);
  assert.match(stepResultProblem(pending, { passed: true, issues: [], calibration: [{ ...full[0], rating: 'unsupported' }, ...full.slice(1)] }), /unsupported/);
  assert.equal(stepResultProblem(pending, { passed: true, issues: [], calibration: full }), null);
  assert.equal(stepResultProblem(pending, { passed: false, issues: ['The 2019 date is not in the sources.'] }), null);
  // Other steps also enforce required fields and validate any supplied optional lists.
  assert.match(stepResultProblem({ purpose: 'evaluate' }, { score: 'high', recommendation: 'Apply', summary: 'S', matches: [] }), /score must be a number/);
  assert.equal(stepResultProblem({ purpose: 'packet' }, { headline: 'H', resume: [{ section: 's', heading: null, text: 't', evidence: [{ sourceId: 'cv', quote: 'Designed and tested' }] }], coverLetter: 'c', answers: [] }), null);
  assert.equal(schemaProblem({ type: 'object', properties: { a: { anyOf: [{ type: 'null' }, { type: 'string' }] } } }, { a: null }), null);
});

test('task_status is read-only while a submit holds the step, and a finished step is never replayed over', async () => {
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const workspace = new Workspace('test', { storage: new MemoryStorage() });
  const makeWorkflow = agent => new Workflow(workspace, { agent, verifier: async () => ({ state: 'active' }), scanner: async () => [], renderer: async () => ({ pdf: null, artifacts: [] }) });
  const runner = createStepRunner({ workspace, makeWorkflow, now: () => clock });
  await seedProfile(workspace);
  const step = await runner.start('interview');
  const file = `data/plainhand/steps/${step.taskId}.json`;
  // Simulate a submit in flight: a fresh claim with its lease.
  const record = JSON.parse(await workspace.read(file));
  await workspace.write(file, JSON.stringify({ ...record, claim: { stepId: step.step.stepId, at: new Date(clock).toISOString(), lease: 'other-submit' }, rev: (record.rev || 0) + 1 }));
  const held = await workspace.read(file);
  const stateBeforePoll = await workspace.load();
  const polled = await runner.current(step.taskId);
  assert.equal(polled.status, 'checking');
  assert.equal(await workspace.read(file), held, 'polling wrote nothing');
  assert.deepEqual(await workspace.load(), stateBeforePoll);
  const duplicate = await runner.submit(step.taskId, step.step.stepId, { summary: 'S', strengths: [], voice: 'v', questions: [], sampleAnswer: 's', gaps: [] });
  assert.equal(duplicate.status, 'checking');
  assert.equal(await workspace.read(file), held, 'a duplicate submit wrote nothing');
  assert.equal((await runner.start('interview')).status, 'checking', 'start continues the held task instead of starting another');
  // The claim expires (its submit crashed): the step can be answered again.
  clock += 61 * 1000;
  const answer = { summary: 'S', strengths: ['a'], voice: 'v', questions: [], sampleAnswer: 's', gaps: [] };
  const done = await runner.submit(step.taskId, step.step.stepId, answer);
  assert.equal(done.status, 'done');
  const finished = await workspace.read(file);
  // Stale or duplicate retries after completion return the saved outcome and change nothing.
  assert.equal((await runner.submit(step.taskId, step.step.stepId, answer)).status, 'done');
  assert.equal((await runner.current(step.taskId)).status, 'done');
  assert.equal(await workspace.read(file), finished);
});

test('concurrent submits and polls commit one result exactly once', async () => {
  const { workspace, runner } = makeHarness();
  await seedProfile(workspace);
  const step = await runner.start('interview');
  const answer = { summary: 'S', strengths: ['a'], voice: 'v', questions: [], sampleAnswer: 's', gaps: [] };
  const outcomes = await Promise.all([runner.submit(step.taskId, step.step.stepId, answer), runner.submit(step.taskId, step.step.stepId, answer), runner.current(step.taskId), runner.current(step.taskId)]);
  assert.equal(outcomes.filter(o => o.status === 'done').length >= 1, true, JSON.stringify(outcomes));
  assert.ok(outcomes.every(o => ['done', 'checking', 'step'].includes(o.status)), JSON.stringify(outcomes));
  const record = JSON.parse(await workspace.read(`data/plainhand/steps/${step.taskId}.json`));
  assert.equal(record.status, 'done');
  assert.equal(record.steps.length, 1);
  const state = await workspace.load();
  assert.equal(state.tasks.filter(t => t.id === step.taskId && t.status === 'complete').length, 1);
  assert.equal((await runner.current(step.taskId)).status, 'done');
});

test('a replay whose commit lost to a newer claim never overwrites it', async () => {
  const workspace = new Workspace('test', { storage: new MemoryStorage() });
  let inject = null;
  const makeWorkflow = agent => {
    const workflow = new Workflow(workspace, { agent, verifier: async () => ({ state: 'active' }), scanner: async () => [], renderer: async () => ({ pdf: null, artifacts: [] }) });
    const run = workflow.run.bind(workflow);
    workflow.run = async (...args) => { if (inject) { const fn = inject; inject = null; await fn(); } return run(...args); };
    return workflow;
  };
  const runner = createStepRunner({ workspace, makeWorkflow });
  await seedProfile(workspace);
  const step = await runner.start('interview');
  const file = `data/plainhand/steps/${step.taskId}.json`;
  // While current() replays, a submit claims the step (bumping the record version).
  inject = async () => { const record = JSON.parse(await workspace.read(file)); await workspace.write(file, JSON.stringify({ ...record, claim: { stepId: step.step.stepId, at: new Date().toISOString(), lease: 'winner' }, rev: (record.rev || 0) + 1 })); };
  const before = await workspace.load();
  const outcome = await runner.current(step.taskId);
  assert.equal(outcome.status, 'checking');
  assert.deepEqual(await workspace.load(), before, 'the stale replay wrote no task progress or evidence');
  assert.equal(JSON.parse(await workspace.read(file)).claim.lease, 'winner', 'the stale replay did not clobber the claim');
});

test('a submitted result for stale inputs returns a new step without committing the old answer', async () => {
  const { workspace, runner } = makeHarness();
  await seedProfile(workspace);
  const { taskId, step } = await runner.start('interview');
  await seedProfile(workspace, { resume: candidate.resume + '\nLed the cooling subteam.' });
  const old = { summary: 'Old inputs.', strengths: [], voice: 'v', questions: [], sampleAnswer: 's', gaps: [] };
  const next = await runner.submit(taskId, step.stepId, old);
  assert.equal(next.status, 'step');
  assert.notEqual(next.step.stepId, step.stepId);
  assert.equal((await workspace.load()).understanding, null);
  assert.equal((await runner.submit(taskId, next.step.stepId, { ...old, summary: 'New inputs.' })).status, 'done');
});

test('raw interview messages are scrubbed in CLI prompts and hosted steps', async () => {
  const { workspace, runner } = makeHarness();
  await seedProfile(workspace, { phone: '+1 202 555 0189' });
  await workspace.mutate(state => {
    state.conversation.push({ role: 'user', text: `My contact is ${candidate.email} or 202.555.0189.` });
  });
  const state = await workspace.load();
  const context = await workspace.context(state);
  const prompt = agentTask(INTERVIEW_INSTRUCTION, { context, conversation: state.conversation });
  const step = await runner.start('interview');
  for (const output of [prompt, JSON.stringify(step.step.data)]) {
    assert.ok(!output.includes(candidate.email));
    assert.ok(!output.includes('202.555.0189'));
    assert.match(output, /My contact is \[email withheld\] or \[phone withheld\]/);
  }
  assert.equal((await workspace.load()).conversation[0].text, state.conversation[0].text);
});

test('a submit that loses an expired lease cannot overwrite the winning submission', async () => {
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const workspace = new Workspace('test', { storage: new MemoryStorage() });
  let intercept = false;
  const { promise: entered, resolve: didEnter } = Promise.withResolvers();
  const { promise: blocked, resolve: release } = Promise.withResolvers();
  const makeWorkflow = agent => {
    const workflow = new Workflow(workspace, { agent });
    const run = workflow.run.bind(workflow);
    workflow.run = async (...args) => {
      if (intercept) {
        intercept = false;
        didEnter();
        await blocked;
      }
      return run(...args);
    };
    return workflow;
  };
  const runner = createStepRunner({ workspace, makeWorkflow, now: () => clock });
  await seedProfile(workspace);
  const { taskId, step } = await runner.start('interview');
  const answer = { summary: 'First submit.', strengths: [], voice: 'v', questions: [], sampleAnswer: 's', gaps: [] };
  intercept = true;
  const stale = runner.submit(taskId, step.stepId, answer);
  await entered;
  try {
    assert.equal((await runner.current(taskId)).status, 'checking');
    clock += 61_000;
    const winner = await runner.submit(taskId, step.stepId, { ...answer, summary: 'Winning submit.' });
    assert.equal(winner.status, 'done');
    const saved = await workspace.load();
    release();
    assert.deepEqual(await stale, winner);
    assert.deepEqual(await workspace.load(), saved);
    assert.equal(saved.understanding.result.summary, 'Winning submit.');
  } finally { release(); }
});
