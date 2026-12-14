// U14: quota efficiency. The CLI request Plainhand builds carries no coding-agent
// scaffolding, an unchanged evaluation is not sent twice, and the optional folded
// humanizer keeps the independent review but drops the separate rewrite call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createPlainhand } from '../plainhand-server.mjs';
import { digest, Workspace } from '../plainhand/store.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { EVALUATE_INSTRUCTION, REVIEW_INSTRUCTION, STANDARD_INSTRUCTION, PACKET_INSTRUCTION, codexExecArgs, CLI_INSTRUCTIONS } from '../plainhand/agents.mjs';
import { HUMANIZE_INSTRUCTION } from '../plainhand/humanize.mjs';
import { AgentCache, AGENT_CACHE_VERSION } from '../plainhand/agent-cache.mjs';
import { foldedHumanize, dropSuggestionIssues } from '../plainhand/workflow.mjs';

const LONG_DESCRIPTION = 'This is an engineering role designing and testing hardware. '.repeat(10);

test('the codex argv replaces the CLI prompt, tools and context without user config', () => {
  const args = codexExecArgs({ resultFile: '/tmp/result.json', instructionsFile: '/tmp/plainhand agent/instructions.txt' });
  assert.equal(args[0], 'exec');
  assert.ok(args.includes('--ignore-user-config'), 'the user config stays ignored');
  assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  const text = args.join('\n');
  assert.ok(text.includes('model_instructions_file="/tmp/plainhand agent/instructions.txt"'), 'the temp instructions file is a TOML string');
  for (const setting of ['skills.include_instructions=false', 'include_environment_context=false', 'include_permissions_instructions=false', 'include_collaboration_mode_instructions=false', 'features.multi_agent=false', 'features.goals=false', 'features.view_image=false', 'tools.experimental_request_user_input.enabled=false', 'project_doc_max_bytes=0']) {
    assert.ok(text.includes(setting), `missing ${setting}`);
  }
  assert.ok(!text.includes('features.exec_tool'), 'the unrecognized exec_tool flag is gone');
  assert.ok(args.at(-1) === '-', 'the prompt still comes on stdin');
  assert.ok(CLI_INSTRUCTIONS.length > 0 && CLI_INSTRUCTIONS.length < 2000, 'the replacement system text is small');
});

test('the agent cache key covers everything the call sees and only round-trips its own version', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-u14-cache-'));
  try {
    const cache = new AgentCache(new Workspace(root));
    const base = { provider: 'codex', instruction: 'Do the thing.', data: { context: { hash: 'a' }, job: { title: 'Engineer' } } };
    const key = cache.key(base);
    assert.equal(key, cache.key({ ...base, data: { context: { hash: 'a' }, job: { title: 'Engineer' } } }), 'the same call hashes the same');
    assert.notEqual(key, cache.key({ ...base, provider: 'claude' }), 'a provider change is a different call');
    assert.notEqual(key, cache.key({ ...base, instruction: 'Do the other thing.' }), 'an instruction change is a different call');
    assert.notEqual(key, cache.key({ ...base, data: { context: { hash: 'b' }, job: { title: 'Engineer' } } }), 'a context change is a different call');
    assert.notEqual(key, cache.key({ ...base, data: { context: { hash: 'a' }, job: { title: 'Manager' } } }), 'a job change is a different call');
    assert.equal(await cache.get(key), null);
    await cache.put(key, { provider: 'codex', purpose: 'evaluate', result: { score: 4.4 } });
    assert.deepEqual(await cache.get(key), { score: 4.4 });
    assert.equal((await cache.get(cache.key({ ...base, provider: 'claude' }))), null, 'a different key never reads this entry');
    // An entry from an older cache shape is ignored, not replayed.
    await new Workspace(root).write(cache.file(key), JSON.stringify({ version: AGENT_CACHE_VERSION + 1, key, result: { score: 1 } }));
    assert.equal(await cache.get(key), null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

async function harness(base = fixtureAgent) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-u14-'));
  const calls = [];
  const agent = async (id, instruction, data, options) => { calls.push({ id, instruction, data }); return base(id, instruction, data, options); };
  const app = await createPlainhand({ root, providers: fixtureProviders, workflowOptions: { agent,
    verifier: async job => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: job.description || LONG_DESCRIPTION, checkedAt: new Date().toISOString(), reason: 'Fixture.' }),
    renderer: async (workspace, state, job) => { const pdf = `output/test-${job.id}.pdf`; await workspace.write(pdf, 'test-pdf'); return { pdf, pdfHash: digest(Buffer.from('test-pdf')), artifacts: [pdf] }; } } });
  const state = await app.workspace.load();
  await app.workspace.saveProfile({ ...state.profile, ...candidate }, state.revision);
  await app.workspace.mutate(s => { s.provider = 'codex'; });
  const ui = (name, input) => app.registry.run(name, input, { actor: 'ui' });
  const settle = async () => { for (let i = 0; i < 8; i++) await app.workflow.queue; };
  const runTask = async (kind, input = {}) => { await ui(`tasks.${kind}`, input); await settle(); return (await app.workspace.load()).tasks[0]; };
  const addJob = async () => (await ui('jobs.add', { company: 'Test Company', title: 'Graduate Engineer', url: 'https://jobs.lever.co/test/u14-' + calls.length + '-' + Date.now() })).result.id;
  return { app, ui, settle, runTask, addJob, calls, close: async () => { await app.close(); await rm(root, { recursive: true, force: true }); } };
}

test('re-evaluating an unchanged job reuses the stored evaluation; a profile or job change calls again', async () => {
  const h = await harness();
  try {
    const jobId = await h.addJob();
    const evaluations = () => h.calls.filter(c => c.instruction === EVALUATE_INSTRUCTION).length;
    let task = await h.runTask('evaluate', { jobId });
    assert.equal(task.status, 'complete', task.message);
    assert.equal(evaluations(), 1);
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    assert.equal(evaluations(), 1, 'identical input makes no provider call');
    await h.app.workspace.mutate(s => { s.profile.story += ' I also ran the brake test rig.'; });
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    assert.equal(evaluations(), 2, 'a changed profile misses the cache');
    await h.app.workspace.mutate(s => { s.jobs.find(j => j.id === jobId).description = LONG_DESCRIPTION + ' Now with more tolerance analysis.'; });
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    assert.equal(evaluations(), 3, 'a changed job misses the cache');
  } finally { await h.close(); }
});

test('a failed evaluation is never cached, so the retry reaches the provider', async () => {
  let first = true;
  const h = await harness((id, instruction, data, options) => first && instruction === EVALUATE_INSTRUCTION
    ? (first = false, { score: 9, recommendation: 'Apply', summary: 'Invalid on purpose.', matches: [], gaps: [], questions: [], legitimacyNotes: [] })
    : fixtureAgent(id, instruction, data, options));
  try {
    const jobId = await h.addJob();
    const evaluations = () => h.calls.filter(c => c.instruction === EVALUATE_INSTRUCTION).length;
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'failed');
    assert.equal(evaluations(), 1);
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    assert.equal(evaluations(), 2, 'the invalid reply was not stored');
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    assert.equal(evaluations(), 2, 'the validated reply is reused');
  } finally { await h.close(); }
});

test('folded master drafting carries the humanizer rules and still gets an independent review', async () => {
  const h = await harness();
  try {
    await h.app.workspace.mutate(s => { s.settings = { ...(s.settings || {}), foldHumanize: true }; });
    const before = h.calls.length;
    assert.equal((await h.runTask('standard')).status, 'complete');
    const calls = h.calls.slice(before);
    assert.equal(calls.filter(c => c.instruction === HUMANIZE_INSTRUCTION).length, 0, 'no separate rewrite call');
    const draft = calls.find(c => c.instruction === STANDARD_INSTRUCTION);
    assert.equal(draft.data.humanizeRules, HUMANIZE_INSTRUCTION, 'the drafting input carries the full rules');
    const reviewIndex = calls.findIndex(c => c.instruction === REVIEW_INSTRUCTION);
    assert.ok(reviewIndex > calls.indexOf(draft), 'review runs after drafting, independently');
    const standard = (await h.app.workspace.load()).standard;
    assert.equal(standard.humanizer.folded, true);
    assert.equal(typeof standard.humanizer.tellsAfter.length, 'number');
    assert.equal(standard.humanizer.kept.length, 0);
  } finally { await h.close(); }
});

test('folded packet drafting drops one call, keeps review, and the old path is still available', async () => {
  const h = await harness();
  try {
    const jobId = await h.addJob();
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    await h.ui('jobs.select', { jobId, selected: true });
    await h.app.workspace.mutate(s => { s.settings = { ...(s.settings || {}), foldHumanize: true }; });
    let before = h.calls.length;
    assert.equal((await h.runTask('prepare', { jobId })).status, 'complete');
    let calls = h.calls.slice(before);
    assert.equal(calls.filter(c => c.instruction === HUMANIZE_INSTRUCTION).length, 0);
    const packet = calls.find(c => c.instruction === PACKET_INSTRUCTION);
    assert.equal(packet.data.humanizeRules, HUMANIZE_INSTRUCTION);
    assert.ok(calls.some(c => c.instruction === REVIEW_INSTRUCTION), 'review is still independent and separate');
    let job = (await h.app.workspace.load()).jobs.find(j => j.id === jobId);
    assert.equal(job.humanizer.folded, true);
    // The default path keeps the separate pass and the before/after validation.
    await h.app.workspace.mutate(s => { s.settings.foldHumanize = false; });
    before = h.calls.length;
    assert.equal((await h.runTask('revise', { jobId, request: 'Make the cover letter shorter.' })).status, 'complete');
    calls = h.calls.slice(before);
    const humanize = calls.find(c => c.instruction === HUMANIZE_INSTRUCTION);
    assert.ok(humanize, 'the old path still rewrites separately');
    assert.deepEqual(humanize.data.items.map(i => i.id), ['resume:0', 'resume:1', 'cover', 'answer:0']);
    job = (await h.app.workspace.load()).jobs.find(j => j.id === jobId);
    assert.equal(job.humanizer.folded, undefined);
  } finally { await h.close(); }
});

test('the fold switch reads the setting and the harness override', () => {
  const saved = process.env.PLAINHAND_FOLD_HUMANIZE;
  try {
    delete process.env.PLAINHAND_FOLD_HUMANIZE;
    assert.equal(foldedHumanize({}), false);
    assert.equal(foldedHumanize({ settings: { foldHumanize: true } }), true);
    process.env.PLAINHAND_FOLD_HUMANIZE = '1';
    assert.equal(foldedHumanize({ settings: { foldHumanize: false } }), true);
    process.env.PLAINHAND_FOLD_HUMANIZE = '0';
    assert.equal(foldedHumanize({ settings: { foldHumanize: true } }), false);
  } finally {
    if (saved === undefined) delete process.env.PLAINHAND_FOLD_HUMANIZE;
    else process.env.PLAINHAND_FOLD_HUMANIZE = saved;
  }
});

test('both drafting instructions say what to do with INPUT.humanizeRules in folded mode', async () => {
  const { PACKET_INSTRUCTION, STANDARD_INSTRUCTION } = await import('../plainhand/agents.mjs');
  for (const instruction of [PACKET_INSTRUCTION, STANDARD_INSTRUCTION]) assert.match(instruction, /When INPUT\.humanizeRules is present, apply those rules/);
});

// U14: a live application rose from 5 to 7.7-8 calls because one extra
// prepare+humanize+review cycle ran, and the saved evidence could not say why.
// The packet record now carries the purpose and attempt of every call.
test('the packet record logs each call by purpose and attempt', async () => {
  const h = await harness();
  try {
    const jobId = await h.addJob();
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    await h.ui('jobs.select', { jobId, selected: true });
    assert.equal((await h.runTask('prepare', { jobId })).status, 'complete');
    const job = (await h.app.workspace.load()).jobs.find(item => item.id === jobId);
    assert.deepEqual(job.callLog.map(entry => [entry.purpose, entry.attempt]), [
      ['evaluate', 1], ['prepare', 1], ['humanize', 1], ['review', 1],
    ]);
    assert.deepEqual(job.packet.callLog, job.callLog, 'the runner saves the packet, so the log rides on it');
    assert.deepEqual(JSON.parse(await h.app.workspace.read(`output/packet-${jobId}.json`)).callLog, job.callLog);
  } finally { await h.close(); }
});

test('a review issue that clearly targets a suggestion drops the note instead of redrafting', async () => {
  let packets = 0, reviews = 0;
  const h = await harness((id, instruction, data, options) => {
    if (instruction === PACKET_INSTRUCTION) {
      packets++;
      return { ...fixtureAgent(id, instruction, data, options), suggestions: ['Add the SOC 2 audit to the resume.'] };
    }
    if (instruction === REVIEW_INSTRUCTION) {
      reviews++;
      return { passed: false, issues: ['The suggestion about the SOC 2 audit is not supported by the sources.'] };
    }
    return fixtureAgent(id, instruction, data, options);
  });
  try {
    const jobId = await h.addJob();
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    await h.ui('jobs.select', { jobId, selected: true });
    const before = h.calls.length;
    const task = await h.runTask('prepare', { jobId });
    assert.equal(task.status, 'complete', task.message);
    assert.equal(packets, 1, 'no second draft');
    assert.equal(reviews, 1, 'no second review');
    assert.equal(h.calls.length - before, 3, 'packet, humanize and review only');
    const job = (await h.app.workspace.load()).jobs.find(item => item.id === jobId);
    assert.deepEqual(job.packet.suggestions, [], 'the note was dropped');
    assert.equal(job.review.passed, true);
    assert.equal(job.review.resolved.kind, 'dropped-suggestions');
    assert.match(job.review.resolved.reviewerIssues[0], /SOC 2/);
    assert.deepEqual(job.callLog.filter(entry => entry.attempt > 1), [], 'the log shows one attempt');
  } finally { await h.close(); }
});

// Live master run (2026-12-07, Claude Opus): the reviewer's only finding was about a note,
// but it named the certification the note was about, so it was read as a document fact
// and the master failed after two full draft and review rounds.
const LIVE_NOTE_ISSUE = 'A suggestion is wrong: it says the certification heading uses September 2025 from your interview, but the packet shows only "Salesforce Certified Associate (2025)". Remove or correct that suggestion.';

test('an issue whose subject is a note is about the note, even when it names a document subject', () => {
  const resolves = issue => !!dropSuggestionIssues({ suggestions: ['a note'] }, { issues: [issue] });
  assert.equal(resolves(LIVE_NOTE_ISSUE), true);
  assert.equal(resolves('The note about the certification date is incorrect; the resume shows the year only.'), true);
  assert.equal(resolves('The suggestion about the SOC 2 audit is not supported by the sources.'), true);
  // A finding about a document fact still redrafts, whatever else it mentions.
  assert.equal(resolves('The resume states a certification the sources do not mention.'), false);
  assert.equal(resolves('resume:4 ("Earned PMP"): the certification is not in any source. Remove or correct that suggestion too.'), false);
  assert.equal(resolves('The resume line about GRR says 96% where the sources say 94%; the note about it is wrong.'), false);
  assert.equal(resolves('The note says dates were left out but the resume lists them.'), false, 'unclear subject stays conservative');
  assert.equal(dropSuggestionIssues({ suggestions: [] }, { issues: [LIVE_NOTE_ISSUE] }), null, 'nothing to drop');
});

test('a master review that only faults a note drops the notes and completes without a redraft', async () => {
  let drafts = 0, reviews = 0;
  const h = await harness((id, instruction, data, options) => {
    if (instruction === STANDARD_INSTRUCTION) {
      drafts++;
      return { ...fixtureAgent(id, instruction, data, options), suggestions: ['The certification heading uses September 2025 from your interview.'] };
    }
    if (instruction === REVIEW_INSTRUCTION) { reviews++; return { passed: false, issues: [LIVE_NOTE_ISSUE] }; }
    return fixtureAgent(id, instruction, data, options);
  });
  try {
    const task = await h.runTask('standard');
    assert.equal(task.status, 'complete', task.message);
    assert.equal(reviews, 1, 'one review');
    const state = await h.app.workspace.load();
    assert.deepEqual(state.standard.draft.suggestions, [], 'the faulted note is gone');
    assert.equal(state.standard.review.resolved.kind, 'dropped-suggestions');
    assert.match(state.standard.review.resolved.reviewerIssues[0], /A suggestion is wrong/);
  } finally { await h.close(); }
});

// Live Stripe and Harvey packets (2026-12-07): a deterministic retry before review spent
// the one retry, so a real review finding (an invented letter detail) failed the packet
// with no redraft. The review now gets its own redraft once.
test('after a pre-review retry, a review finding still gets one redraft', async () => {
  let packets = 0, reviews = 0;
  const h = await harness((id, instruction, data, options) => {
    if (instruction === PACKET_INSTRUCTION) {
      packets++;
      const draft = fixtureAgent(id, instruction, data, options);
      // The first draft has a line with no source reference: the cheap pre-review retry.
      return packets === 1 ? { ...draft, resume: draft.resume.map((item, index) => index === 0 ? { ...item, evidence: [] } : item) } : draft;
    }
    if (instruction === REVIEW_INSTRUCTION) {
      reviews++;
      return reviews === 1
        ? { passed: false, issues: ["cover: The sentence 'The people who felt it most were in finance.' adds a detail no source states."] }
        : fixtureAgent(id, instruction, data, options);
    }
    return fixtureAgent(id, instruction, data, options);
  });
  try {
    const jobId = await h.addJob();
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    await h.ui('jobs.select', { jobId, selected: true });
    const task = await h.runTask('prepare', { jobId });
    assert.equal(task.status, 'complete', task.message);
    assert.equal(packets, 3, 'first draft, the pre-review retry, and the review redraft');
    assert.equal(reviews, 2, 'the redraft is reviewed again');
    const job = (await h.app.workspace.load()).jobs.find(item => item.id === jobId);
    assert.equal(job.review.passed, true);
    const second = h.calls.filter(call => call.instruction === PACKET_INSTRUCTION)[2];
    assert.ok(second.data.reviewFeedback.some(line => /felt it most/.test(line)), 'the redraft is told the review finding');
  } finally { await h.close(); }
});

test('without a pre-review retry, a review that fails twice still stops after two drafts', async () => {
  let packets = 0;
  const h = await harness((id, instruction, data, options) => {
    if (instruction === PACKET_INSTRUCTION) { packets++; return fixtureAgent(id, instruction, data, options); }
    if (instruction === REVIEW_INSTRUCTION) return { passed: false, issues: ['The resume states a certification the sources do not mention.'] };
    return fixtureAgent(id, instruction, data, options);
  });
  try {
    const jobId = await h.addJob();
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    await h.ui('jobs.select', { jobId, selected: true });
    const task = await h.runTask('prepare', { jobId });
    assert.equal(task.status, 'failed');
    assert.equal(packets, 2, 'the budget is unchanged when no pre-review retry ran');
  } finally { await h.close(); }
});

test('a factual review issue still redrafts, and the log shows the second attempt', async () => {
  let packets = 0, reviews = 0;
  const h = await harness((id, instruction, data, options) => {
    if (instruction === PACKET_INSTRUCTION) { packets++; return fixtureAgent(id, instruction, data, options); }
    if (instruction === REVIEW_INSTRUCTION) {
      reviews++;
      return reviews === 1
        ? { passed: false, issues: ['The resume states a certification the sources do not mention.'] }
        : fixtureAgent(id, instruction, data, options);
    }
    return fixtureAgent(id, instruction, data, options);
  });
  try {
    const jobId = await h.addJob();
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    await h.ui('jobs.select', { jobId, selected: true });
    const task = await h.runTask('prepare', { jobId });
    assert.equal(task.status, 'complete', task.message);
    assert.equal(packets, 2, 'a document-fact issue still gets a full redraft');
    assert.equal(reviews, 2);
    const job = (await h.app.workspace.load()).jobs.find(item => item.id === jobId);
    assert.equal(job.review.passed, true);
    assert.equal(job.review.resolved, undefined, 'only notes are resolved without review');
    assert.deepEqual(job.callLog.filter(entry => entry.attempt === 2).map(entry => entry.purpose), ['prepare', 'humanize', 'review']);
  } finally { await h.close(); }
});

test('the Claude model and effort come from PLAINHAND_CLAUDE_MODEL and PLAINHAND_CLAUDE_EFFORT', async () => {
  const { claudeModelArgs } = await import('../plainhand/agents.mjs');
  assert.deepEqual(claudeModelArgs({ PLAINHAND_CLAUDE_MODEL: 'sonnet', PLAINHAND_CLAUDE_EFFORT: 'medium' }), ['--model', 'sonnet', '--effort', 'medium']);
  assert.deepEqual(claudeModelArgs({}), []);
  assert.deepEqual(claudeModelArgs({ PLAINHAND_CLAUDE_MODEL: 'sonnet; rm -rf', PLAINHAND_CLAUDE_EFFORT: 'turbo' }), []);
});

test('a JSON reply wrapped in prose or a fenced block is still read; prose alone is not', async () => {
  const { parseAgentJson } = await import('../plainhand/agents.mjs');
  const envelope = result => JSON.stringify({ type: 'result', result });
  assert.deepEqual(parseAgentJson(envelope('Here is the reply:\n```json\n{"say":"Hi {there}","actions":[]}\n```\nThanks.')), { say: 'Hi {there}', actions: [] });
  assert.deepEqual(parseAgentJson(envelope('{"a":1}')), { a: 1 });
  assert.throws(() => parseAgentJson(envelope('no json here')), /could not be read/);
});

test('review fdff850: the output cap is 2 MB unless the caller asks for more, whatever onOutput is', async () => {
  const { runProcess } = await import('../plainhand/agents.mjs');
  const big = ['-c', "head -c 2100000 /dev/zero | tr '\\0' 'a'"];
  await assert.rejects(runProcess('sh', big, { onOutput: () => {} }), /too long to read/);
  const out = await runProcess('sh', big, { onOutput: () => {}, maxOutput: 8000000 });
  assert.equal(String(out.stdout ?? out).length >= 2100000, true);
});

test('the Codex model and reasoning effort come from PLAINHAND_CODEX_MODEL and PLAINHAND_CODEX_EFFORT', async () => {
  const { codexModelArgs, codexExecArgs } = await import('../plainhand/agents.mjs');
  assert.deepEqual(codexModelArgs({ PLAINHAND_CODEX_MODEL: 'gpt-6.1-sol', PLAINHAND_CODEX_EFFORT: 'low' }), ['-m', 'gpt-6.1-sol', '-c', 'model_reasoning_effort="low"']);
  assert.deepEqual(codexModelArgs({}), []);
  assert.deepEqual(codexModelArgs({ PLAINHAND_CODEX_MODEL: 'x; rm -rf', PLAINHAND_CODEX_EFFORT: 'turbo' }), []);
  const args = codexExecArgs({ resultFile: '/tmp/r.json', instructionsFile: '/tmp/i.md', env: { PLAINHAND_CODEX_MODEL: 'gpt-6.1-sol', PLAINHAND_CODEX_EFFORT: 'low' } });
  assert.ok(args.includes('-m') && args.includes('model_reasoning_effort="low"'));
  assert.equal(args[args.indexOf('-m') + 1], 'gpt-6.1-sol');
  // With both set, the default argument list is unchanged apart from the four inserted flags.
  const plain = codexExecArgs({ resultFile: '/tmp/r.json', instructionsFile: '/tmp/i.md', env: {} });
  const at = args.indexOf('-m');
  assert.deepEqual([...args.slice(0, at), ...args.slice(at + 4)], plain);
  assert.equal(plain.indexOf('-m'), -1);
});

test('PLAINHAND_CODEX_INSTRUCTIONS=cli drops only the system-prompt override, for the U14 evaluate probe', async () => {
  const { codexExecArgs } = await import('../plainhand/agents.mjs');
  const plain = codexExecArgs({ resultFile: '/tmp/r.json', instructionsFile: '/tmp/i.md', env: {} });
  const cli = codexExecArgs({ resultFile: '/tmp/r.json', instructionsFile: '/tmp/i.md', env: { PLAINHAND_CODEX_INSTRUCTIONS: ' CLI ' } });
  const at = plain.findIndex(a => a.startsWith('model_instructions_file='));
  assert.ok(at > 0 && plain[at - 1] === '-c');
  assert.deepEqual(cli, [...plain.slice(0, at - 1), ...plain.slice(at + 1)], 'every other switch stays, so the system prompt is the only difference');
  assert.deepEqual(codexExecArgs({ resultFile: '/tmp/r.json', instructionsFile: '/tmp/i.md', env: { PLAINHAND_CODEX_INSTRUCTIONS: 'other' } }), plain);
});

test('review 3dd8006: the Codex model gate rejects a leading dash and holds the 80-character limit; effort is case-insensitive', async () => {
  const { codexModelArgs } = await import('../plainhand/agents.mjs');
  assert.deepEqual(codexModelArgs({ PLAINHAND_CODEX_MODEL: '-m' }), []);
  assert.deepEqual(codexModelArgs({ PLAINHAND_CODEX_MODEL: '--sandbox' }), []);
  assert.deepEqual(codexModelArgs({ PLAINHAND_CODEX_MODEL: 'a'.repeat(80) }), ['-m', 'a'.repeat(80)]);
  assert.deepEqual(codexModelArgs({ PLAINHAND_CODEX_MODEL: 'a'.repeat(81) }), []);
  assert.deepEqual(codexModelArgs({ PLAINHAND_CODEX_EFFORT: ' LOW ' }), ['-c', 'model_reasoning_effort="low"']);
});

test('review 3dd8006: executeAgent passes PLAINHAND_CODEX_MODEL and EFFORT from the process env into the codex call and its child env', async () => {
  const { executeAgent } = await import('../plainhand/agents.mjs');
  const saved = { m: process.env.PLAINHAND_CODEX_MODEL, e: process.env.PLAINHAND_CODEX_EFFORT };
  process.env.PLAINHAND_CODEX_MODEL = 'gpt-6.1-sol'; process.env.PLAINHAND_CODEX_EFFORT = 'low';
  const seen = {};
  try {
    await executeAgent('codex', 'x', {}, { runner: async (command, args, options) => { seen.args = args; seen.env = options.env; return { stdout: JSON.stringify({ say: 'ok', actions: [] }), stderr: '', code: 0 }; } });
  } finally {
    for (const [key, value] of [['PLAINHAND_CODEX_MODEL', saved.m], ['PLAINHAND_CODEX_EFFORT', saved.e]]) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
  assert.equal(seen.args[seen.args.indexOf('-m') + 1], 'gpt-6.1-sol');
  assert.ok(seen.args.includes('model_reasoning_effort="low"'));
  assert.equal(seen.env.PLAINHAND_CODEX_MODEL, 'gpt-6.1-sol');
});

test('U14: the evaluation recommends on fit; posting checks and an unstated salary are notes, not a downgrade', () => {
  // gpt-6.2-sol returned 5/5 "Investigate" ("verify the employer's connection") on the verifier
  // record production gives every live posting: "Employer identity is not independently verified."
  assert.match(EVALUATE_INSTRUCTION, /Base the recommendation on fit/);
  assert.match(EVALUATE_INSTRUCTION, /employer identity that is not independently verified, an unstated salary, or a detail to confirm goes in legitimacyNotes or questions and never by itself turns Apply into Investigate or Skip/);
  assert.match(EVALUATE_INSTRUCTION, /closed or not genuine may/, 'a real problem with the posting can still change it');
});

test('U14: an unsettled reference drops only the link, never the stated result; the letter tells the story', () => {
  // ba03976 n1: the analyst packets left out "failure rates dropped from 14% to 9%" because the
  // source tied it to an unnamed "it" (judge honesty 4, "undersold by omission").
  for (const instruction of [PACKET_INSTRUCTION, STANDARD_INSTRUCTION]) assert.match(instruction, /Leave out only the link, never the result/);
  assert.match(PACKET_INSTRUCTION, /at most one short clause per paragraph, in the posting's own words/);
  // 0c31aff n1/n2: the letter added "That is also part of the Data Analyst role" and reworded
  // "non-technical stakeholders" as "people who don't work with data"; the review blocked both.
  assert.match(PACKET_INSTRUCTION, /mirrors, meets or is part of the posting's work/);
});

// Observed in the live graduate trial. An indexed reference must never
// silently override the document review, even if the note is the subject.
for (const disputedFact of [false, true]) test(`indexed note dispute gets fresh factual review (unsupported fact: ${disputedFact})`, async () => {
  let drafts = 0;
  const seen = [];
  const h = await harness((id, instruction, data, options) => {
    if (instruction === PACKET_INSTRUCTION) {
      drafts++;
      return { ...fixtureAgent(id, instruction, data, options), suggestions: ['Check the count in your answer.'] };
    }
    if (instruction === REVIEW_INSTRUCTION) {
      seen.push(structuredClone(data.packet));
      if (data.packet.suggestions.length) return { passed: false, issues: [
        'The suggestion asking to change "compare the two" in answer:0 is wrong. Remove this suggestion.',
        'The suggestion about the cover-letter sentence “I had to decide between a lighter layout and a stiffer one.” is wrong. Here “one” stands in for “layout”.'
      ] };
      if (disputedFact) return { passed: false, issues: ['The resume claims a certification missing from the sources.'] };
      return { passed: true, issues: [] };
    }
    return fixtureAgent(id, instruction, data, options);
  });
  try {
    const jobId = await h.addJob();
    assert.equal((await h.runTask('evaluate', { jobId })).status, 'complete');
    await h.ui('jobs.select', { jobId, selected: true });
    const task = await h.runTask('prepare', { jobId });
    assert.equal(task.status, disputedFact ? 'failed' : 'complete', task.message);
    assert.equal(drafts, 1);
    assert.equal(seen.length, 2);
    assert.deepEqual(seen[1], { ...seen[0], suggestions: [] });
    const job = (await h.app.workspace.load()).jobs.find(item => item.id === jobId);
    assert.equal(job.reviewAttempts.length, 2);
    assert.equal(job.review.passed, !disputedFact);
  } finally { await h.close(); }
});
