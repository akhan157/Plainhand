import test from 'node:test';
import assert from 'node:assert/strict';
import { createGuard, REMOVED } from '../core/ai/privacy.mjs';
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
