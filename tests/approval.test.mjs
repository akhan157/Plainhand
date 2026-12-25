import test from 'node:test';
import assert from 'node:assert/strict';
import { setAnswer, unreviewed } from '../core/apply/answers.mjs';
import { digest } from '../core/text.mjs';
import { approvedApp, testApp } from './helpers/fixtures.mjs';

const packet = async t => (await t.run('home')).jobs[0].packet.packet;
test('Saving renders both PDFs and refreshes both hashes', async () => {
  const t = await testApp(); await t.wait(await t.run('jobs.draft', { jobId: t.jobId })); const before = { ...t.job().files };
  const edit = (kind, op) => t.run('studio.edit', { jobId: t.jobId, kind, op });
  await edit('resume', { type: 'text', id: t.job().resume.sections.find(s => s.type === 'work').entries[0].bullets[1].id, text: 'Taught SQL to 6 new analysts.' });
  await edit('letter', { type: 'text', id: t.job().letter.paragraphs[2].id, text: 'Could we talk this week?' });
  const v = await t.run('studio.save', { jobId: t.jobId });
  assert.notEqual(v.files.pdfHash, before.pdfHash); assert.notEqual(v.files.coverPdfHash, before.coverPdfHash); assert.equal(v.files.current, true);
  assert.equal(digest(await t.storage.read(t.job().files.resume.path)), v.files.pdfHash); assert.equal(digest(await t.storage.read(t.job().files.letter.path)), v.files.coverPdfHash);
});
for (const [field, value] of [['phone', '(512) 555-0199'], ['email', 'new@example.com'], ['name', 'Riley B. Example'], ['location', 'Dallas, TX'], ['links', ['riley.example.com']]]) test(`Changing your ${field} ends the approval and renders the PDFs again`, async () => {
  const t = await approvedApp(), before = { ...t.job().files }; assert.equal(await packet(t), 'approved');
  assert.equal((await t.run('profile.save', { [field]: value })).refreshed, 1);
  assert.equal(await packet(t), 'stale'); assert.notEqual(t.job().files.pdfHash, before.pdfHash); assert.notEqual(t.job().files.coverPdfHash, before.coverPdfHash);
  await assert.rejects(t.service.file(t.jobId, 'resume'), /Something changed/); await t.run('studio.approve', { jobId: t.jobId }); assert.equal(await packet(t), 'approved');
});
test('A profile change that is not on the page leaves approvals alone', async () => {
  const t = await approvedApp(); await t.run('profile.save', { targetTitles: 'analyst', voice: 'short' }); assert.equal(await packet(t), 'approved');
});
for (const kind of ['resume', 'letter']) test(`Both hashes are checked on every file: a changed ${kind} blocks both`, async () => {
  const t = await approvedApp(); assert.ok((await t.service.file(t.jobId, 'resume')).bytes.length); const path = t.job().files[kind].path, bytes = await t.storage.read(path);
  await t.storage.write(path, Buffer.concat([bytes, Buffer.from(' ')]));
  for (const asked of ['resume', 'letter']) await assert.rejects(t.service.file(t.jobId, asked), /not the one you approved/);
  await assert.rejects(t.run('apply.kit', { jobId: t.jobId }), /not the one you approved/);
});
test('Any edit after approval ends it, and undoing the edit restores the same packet', async () => {
  const t = await approvedApp(), id = t.job().letter.paragraphs[2].id;
  await t.run('studio.edit', { jobId: t.jobId, kind: 'letter', op: { type: 'text', id, text: 'Call me.' } }); assert.equal(await packet(t), 'stale');
  await t.run('studio.undo', { jobId: t.jobId, kind: 'letter' }); assert.equal(await packet(t), 'approved');
});
test('A draft can be looked at but not downloaded as the application', async () => {
  const t = await testApp(); await t.wait(await t.run('jobs.draft', { jobId: t.jobId }));
  assert.ok((await t.service.preview(t.jobId, 'resume')).bytes.length); await assert.rejects(t.service.file(t.jobId, 'resume'), /approve/); await assert.rejects(t.service.kitFile(t.jobId), /approve/);
});
test('Remembering a drafted answer does not count as reading it', () => {
  const job = { answers: [{ id: 'a', question: 'Why this team?', answer: 'Draft', origin: 'ai', reviewed: false, options: [] }] }, state = { answers: [] };
  assert.throws(() => setAnswer(job, 'a', 'Draft', { remember: true }, state), /Read this answer first/);
  assert.equal(unreviewed(job).length, 1); assert.equal(state.answers.length, 0);
  setAnswer(job, 'a', 'My own words', {}, state);
  assert.equal(unreviewed(job).length, 0); assert.equal(job.answers[0].origin, 'you');
});
