import test from 'node:test';
import assert from 'node:assert/strict';
import { insights } from '../core/jobs/tracking.mjs';
import { emptyState } from '../core/workspace.mjs';
import { approvedApp, testApp } from './helpers/fixtures.mjs';

const DAY = 86400000, NOW = Date.parse('2026-06-30T00:00:00Z'), ago = d => new Date(NOW - d * DAY).toISOString();
const sent = (days, outcomes = [], more = {}) => ({ id: `s${Math.random()}`, jobId: 'j', at: ago(days), score: 80, reversedAt: null, outcomes: outcomes.map(([status, d]) => ({ status, at: ago(d) })), ...more });
const read = submissions => insights({ ...emptyState(), submissions }, { now: NOW });

test('The interview rate counts silence and leaves out what is too recent to call', () => {
  const r = read([sent(60, [['interview', 50]]), sent(60), sent(60), sent(60, [['rejected', 40]]), sent(5), sent(3)]);
  assert.equal(r.sent, 6); assert.equal(r.settled, 4); assert.equal(r.silent, 2); assert.equal(r.waiting, 2); assert.equal(r.rate, 0.25);
});
test('An early answer counts at once; a withdrawal is left out', () => {
  const r = read([sent(4, [['interview', 1]]), sent(40, [['withdrawn', 30]]), sent(40)]); assert.equal(r.settled, 2); assert.equal(r.rate, 0.5); assert.equal(r.withdrawn, 1); assert.equal(r.medianDays, 3);
});
test('With nothing settled there is no rate, not zero', () => { assert.equal(read([sent(2)]).rate, null); assert.equal(read([]).rate, null); });
test('Submitting freezes exactly what was sent, whatever changes later', async () => {
  const t = await approvedApp(); await t.run('apply.submitted', { jobId: t.jobId }); const [s] = t.state().submissions, file = `submissions/${s.id}/submission.json`, before = (await t.storage.read(file)).toString(), snapshot = JSON.parse(before), pdf = await t.storage.read(`submissions/${s.id}/resume.pdf`);
  assert.equal(snapshot.contact.phone, '(512) 555-0142'); assert.match(snapshot.text.letter, /Fabrikam/); assert.equal(snapshot.pdfHash, t.job().approval.pdfHash);
  await t.run('profile.save', { phone: '999 999 9999' }); await t.run('fact.edit', { factId: t.fact(/Trained 6/).id, text: 'Changed.' }); await t.run('jobs.edit', { jobId: t.jobId, title: 'Other' });
  assert.equal((await t.storage.read(file)).toString(), before); assert.deepEqual(await t.storage.read(`submissions/${s.id}/resume.pdf`), pdf);
  await assert.rejects(t.run('studio.edit', { jobId: t.jobId, kind: 'letter', op: { type: 'insert', into: 'letter', text: 'x' } }), /locked/); await assert.rejects(t.run('apply.submitted', { jobId: t.jobId }), /already/);
});
test('Un-submitting takes the application and its results out of the count, and keeps the record', async () => {
  const t = await approvedApp(); await t.run('apply.submitted', { jobId: t.jobId }); await t.run('jobs.status', { jobId: t.jobId, status: 'interview' }); assert.equal((await t.run('insights')).rate, 1);
  await t.run('apply.reverse', { jobId: t.jobId }); let i = await t.run('insights'); assert.equal(i.sent, 0); assert.equal(i.rate, null); assert.equal(i.reversed, 1); assert.equal(t.job().status, 'saved'); assert.equal((await t.run('home')).jobs[0].packet.packet, 'approved');
  assert.ok(await t.storage.read(`submissions/${t.state().submissions[0].id}/submission.json`));
  await t.run('apply.submitted', { jobId: t.jobId }); i = await t.run('insights'); assert.equal(i.sent, 1); assert.equal(i.interviews, 0, 'the earlier interview belonged to the reversed submission'); assert.equal(t.state().submissions.length, 2);
});
test('An outcome recorded by mistake can be taken back', async () => {
  const t = await approvedApp(); await assert.rejects(t.run('jobs.status', { jobId: t.jobId, status: 'interview' }), /submitted first/); await t.run('apply.submitted', { jobId: t.jobId }); await t.run('jobs.status', { jobId: t.jobId, status: 'offer' }); await t.run('jobs.status', { jobId: t.jobId, status: 'applied' }); assert.equal((await t.run('insights')).answered, 0);
});
test('A job applied to elsewhere can be recorded without a packet', async () => {
  const t = await testApp(); await t.run('apply.submitted', { jobId: t.jobId }); assert.equal(t.state().submissions[0].pdfHash, null); assert.equal((await t.run('insights')).sent, 1);
});
test('Removing a submitted job archives it, so the numbers stay true', async () => {
  const t = await approvedApp(); await t.run('apply.submitted', { jobId: t.jobId }); await t.run('jobs.remove', { jobId: t.jobId }); assert.equal(t.job().status, 'archived'); assert.equal((await t.run('insights')).sent, 1);
});
