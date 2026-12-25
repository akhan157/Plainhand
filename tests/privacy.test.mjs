import test from 'node:test';
import assert from 'node:assert/strict';
import { createGuard, REMOVED } from '../core/ai/privacy.mjs';
import { editFact, isPrivate } from '../core/evidence/facts.mjs';
import { scriptedAI, testApp } from './helpers/fixtures.mjs';

const SECRET = 'I was treated for burnout at the Lakeside clinic during spring 2021 and took unpaid leave.';
test('Nothing private reaches a provider, whichever field it hides in', async () => {
  const t = await testApp();
  await t.run('fact.add', { kind: 'story', text: SECRET, private: true });
  await t.run('fact.add', { kind: 'story', text: 'My salary at Fabrikam was $91,250 before bonus.', private: true });
  await t.run('profile.save', { neverSend: ['Project Bluebird'] });
  // Planted where a leak would really happen: a stored evaluation, an answer, a note in the posting, and the voice sample.
  await t.workspace.update(s => {
    const job = s.jobs[0];
    job.evaluation = { summary: 'x', score: 90, at: '', deps: {}, requirements: [{ id: 'r1', text: `Resilience. The candidate said: ${SECRET}`, quote: 'q', importance: 'must', status: 'met', factIds: [], answerIds: [], why: SECRET }] };
    job.roleAnswers = [{ id: 'ra1', question: 'Why the gap?', answer: `Well, ${SECRET.replace(/'/g, '’')} I now earn $91,250.` }];
    job.description += '\nCall Riley on 512.555.0142 or RILEY@example.com about Project  Bluebird.';
    s.profile.voice = `Here is how I write. ${SECRET}`;
  });
  await t.wait(await t.run('jobs.draft', { jobId: t.jobId }));
  await t.run('form.add', { jobId: t.jobId, question: 'Tell us about a hard project' }); await t.wait(await t.run('form.draft', { jobId: t.jobId }));
  const v = await t.run('studio', { jobId: t.jobId, kind: 'resume' }), nodeId = Object.keys(v.assessment.items)[1];
  for (const action of ['tighten', 'tailor', 'humanize']) await t.wait(await t.run('studio.suggest', { jobId: t.jobId, kind: 'resume', nodeId, action }));
  assert.ok(t.ai.calls.length >= 7);
  for (const { user, kind } of t.ai.calls) {
    const flat = user.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    for (const word of ['lakeside clinic', 'burnout', 'bluebird', 'riley example com', '512 555 0142', '91 250']) assert.ok(!flat.includes(word), `${kind} leaked ${word}`);
  }
  assert.ok(t.ai.calls.some(c => c.user.includes(REMOVED)));
});
test('A private position takes its lines and its employer’s name with it', async () => {
  const t = await testApp(), role = t.state().roles.find(r => r.org === 'Contoso Health');
  await t.run('role.edit', { roleId: role.id, private: true }); await t.wait(await t.run('jobs.draft', { jobId: t.jobId }));
  for (const { user } of t.ai.calls) assert.ok(!/contoso|nurse managers/i.test(user));
  assert.ok(!(await t.run('studio', { jobId: t.jobId, kind: 'resume' })).body.includes('Contoso'));
});
test('Marking a used line private stops the application until it is gone', async () => {
  const t = await testApp(); await t.wait(await t.run('jobs.draft', { jobId: t.jobId })); await t.run('studio.approve', { jobId: t.jobId });
  await t.run('fact.edit', { factId: t.fact(/Trained 6/).id, private: true });
  const v = await t.run('studio', { jobId: t.jobId, kind: 'resume' }); assert.equal(v.job.packet.packet, 'stale'); const id = v.assessment.open[0];
  await t.run('studio.edit', { jobId: t.jobId, kind: 'resume', op: { type: 'confirm', id } });
  await assert.rejects(t.run('studio.approve', { jobId: t.jobId }), /needs your check/, 'confirming does not override private');
});
test('If a leak ever got past the cleaning, the request is refused', () => {
  const state = { profile: { email: 'riley@example.com', phone: '+1 (512) 555-0142' }, privacy: { neverSend: ["O'Hara deal"] }, facts: [], roles: [], sources: [] }, guard = createGuard(state);
  for (const text of ['mail riley@example.com', 'call 512-555-0142', 'call 5125550142', 'the O’Hara  deal']) assert.throws(() => guard.assert(text), /Nothing was sent/);
  assert.equal(guard.assert('nothing to see, 512 555'), 'nothing to see, 512 555');
});
test('Contact details and the name are never part of a request', async () => {
  const t = await testApp({ ai: scriptedAI() }); await t.wait(await t.run('jobs.draft', { jobId: t.jobId }));
  for (const { user } of t.ai.calls) assert.ok(!/riley/i.test(user));
});
test('A private file keeps its positions, not only its lines, out of requests and resumes', async () => {
  const t = await testApp(), role = t.state().roles.find(r => r.org === 'Contoso Health');
  await t.workspace.update(s => {
    s.sources.push({ id: 'src_private', name: 'Old resume', kind: 'resume', text: 'Contoso Health', hash: 'private', private: true });
    s.roles.find(r => r.id === role.id).sourceId = 'src_private';
  });
  await t.wait(await t.run('jobs.draft', { jobId: t.jobId }));
  assert.ok(t.ai.calls.length);
  for (const { user } of t.ai.calls) assert.ok(!/contoso/i.test(user));
  assert.ok(!(await t.run('studio', { jobId: t.jobId, kind: 'resume' })).body.includes('Contoso'));
});
test('Rewording a line from a private file leaves it private', () => {
  const text = 'Built the confidential zebra pipeline for twelve teams';
  const state = { sources: [{ id: 's', private: true, text }], roles: [], facts: [{ id: 'f', kind: 'bullet', roleId: null, text, quote: text, sourceId: 's', private: false }] };
  editFact(state, 'f', { text: 'Built the confidential zebra pipeline for twelve groups' });
  assert.equal(isPrivate(state, state.facts[0]), true);
  editFact(state, 'f', { private: false });
  assert.equal(isPrivate(state, state.facts[0]), false);
});
test('A phone number is removed however it is written', () => {
  const guard = phone => createGuard({ facts: [], roles: [], sources: [], privacy: { neverSend: [] }, profile: { email: '', phone } });
  for (const [phone, forms] of [
    ['+44 20 7946 0958', ['020 7946 0958', '+44 (0)20 7946 0958', '+442079460958', '02079460958']],
    ['020 7946 0958', ['+44 20 7946 0958', '+442079460958']],
    ['+33 1 23 45 67 89', ['01 23 45 67 89', '+33 1 23 45 67 89']],
    ['512-555-0142 x12', ['512-555-0142', '(512) 555 0142', '+1 512 555 0142']],
  ]) for (const form of forms) {
    const out = guard(phone).clean(`Call ${form} today`);
    assert.ok(out.includes(REMOVED) && !/\d{2}/.test(out), `${phone} leaked as ${form}: ${out}`);
    assert.deepEqual(guard(phone).leaks(`Call ${form} today`), ['a private detail']);
  }
  const other = 'Grew revenue 45% to $2,079,460 across 958 stores in 2021';
  assert.equal(guard('+44 20 7946 0958').clean(other), other);
});
