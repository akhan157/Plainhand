import test from 'node:test';
import assert from 'node:assert/strict';
import { UserError } from '../core/workspace.mjs';
import { allNodes, findNode } from '../core/documents/model.mjs';
import { scriptedAI, testApp } from './helpers/fixtures.mjs';

const draft = async t => t.wait(await t.run('jobs.draft', { jobId: t.jobId }));
const doc = (t, kind = 'resume') => t.job()[kind];
const line = (t, rx) => allNodes(doc(t)).find(n => rx.test(n.text));

test('A rewording that claims too much is dropped, and only that line', async () => {
  const ai = scriptedAI({ draft: (d, usual) => { const r = usual(); r.lines = d.lines.map(l => ({ id: l.id, text: /Helped move/.test(l.text) ? 'Led the move of 14 reports to Tableau.' : /routing model/.test(l.text) ? 'Rebuilt the routing model in Python, cutting late deliveries by 18%.' : l.text })); return r; } });
  const t = await testApp({ ai }); await draft(t);
  assert.ok(line(t, /Helped move 14 reports/)); assert.equal(line(t, /Rebuilt the routing/).origin, 'ai'); assert.equal(t.job().report.kept.length, 1);
});
test('A stage that fails is skipped and said so; the letter is never thrown away', async () => {
  const ai = scriptedAI({ humanize: () => { throw new UserError('It is busy.'); }, review: () => { throw new UserError('It is busy.'); } }), t = await testApp({ ai });
  await draft(t); assert.equal(doc(t, 'letter').paragraphs.length, 3); assert.equal(t.job().report.notes.length, 2); assert.ok(t.job().files.coverPdfHash);
});
test('The humanizer keeps good sentences and refuses changed facts', async () => {
  const ai = scriptedAI({ humanize: d => ({ items: d.items.map(i => ({ id: i.id, text: /18%/.test(i.text) ? 'At Fabrikam the routing model had drifted from the road. I rebuilt it in Python, and late deliveries fell by 28%.' : i.text.replace('That is the kind of problem I like working on.', 'I like problems like that.') })) }) });
  const t = await testApp({ ai }); await draft(t); const text = doc(t, 'letter').paragraphs.map(p => p.text).join('\n');
  assert.match(text, /I like problems like that/); assert.match(text, /had drifted from the road/); assert.match(text, /18%/); assert.ok(!/28%/.test(text));
});
test('A letter problem gets one repair, and what is left is shown, not hidden', async () => {
  const bad = d => ({ lines: [], letter: { paragraphs: [{ text: 'I managed 500 people in Dallas.', factIds: [] }, { text: 'I would like to talk about your routes.', factIds: [] }] } });
  const fixed = await testApp({ ai: scriptedAI({ draft: bad, repair: d => ({ paragraphs: d.paragraphs.map(p => ({ id: p.id, text: 'I trained 6 analysts at Fabrikam.', factIds: [] })) }) }) }); await draft(fixed);
  assert.equal(fixed.job().letter.paragraphs[0].text, 'I trained 6 analysts at Fabrikam.');
  const left = await testApp({ ai: scriptedAI({ draft: bad }) }); await draft(left);
  assert.match(left.job().letter.paragraphs[0].text, /500 people/); const v = await left.run('studio', { jobId: left.jobId, kind: 'letter' });
  assert.equal(v.assessment.open.length, 1); assert.equal(left.ai.calls.filter(c => c.kind === 'repair').length, 1);
});
test('A retry that fails keeps the good draft, its PDFs and its approval', async () => {
  let fail = false; const ai = scriptedAI({ draft: (d, usual) => { if (fail) throw new UserError('The AI stopped.'); return usual(); } }), t = await testApp({ ai });
  await draft(t); await t.run('studio.approve', { jobId: t.jobId }); const before = structuredClone(t.job()); fail = true;
  await assert.rejects(draft(t), /The AI stopped/);
  assert.deepEqual(t.job().resume, before.resume); assert.deepEqual(t.job().letter, before.letter); assert.equal(t.job().files.pdfHash, before.files.pdfHash); assert.equal((await t.run('home')).jobs[0].packet.packet, 'approved');
});
test('An answer in the wrong shape is asked for once more, then reported', async () => {
  let n = 0; const once = await testApp({ ai: scriptedAI({ draft: (d, usual) => n++ ? usual() : 'Sure! Here you go' }) }); await draft(once); assert.equal(once.ai.calls.filter(c => c.kind === 'draft').length, 2);
  const never = await testApp({ ai: scriptedAI({ draft: () => 'no json' }) }); await assert.rejects(draft(never), /could not read/); assert.equal(never.job().resume, null);
});
test('Writing it again keeps the lines the candidate wrote, confirmed or switched off', async () => {
  const t = await testApp(); await draft(t); const edit = (op, kind = 'resume') => t.run('studio.edit', { jobId: t.jobId, kind, op });
  const mine = line(t, /Trained 6/), off = line(t, /4 clinics/), paragraph = doc(t, 'letter').paragraphs[2];
  await edit({ type: 'text', id: mine.id, text: 'Taught SQL to 6 new analysts.' }); await edit({ type: 'show', id: off.id, on: false });
  await edit({ type: 'text', id: paragraph.id, text: 'Could we talk this week?' }, 'letter');
  await draft(t);
  assert.equal(findNode(doc(t), mine.id).node.text, 'Taught SQL to 6 new analysts.'); assert.equal(line(t, /4 clinics/).hidden, true); assert.equal(doc(t, 'letter').paragraphs[2].text, 'Could we talk this week?');
  const v = await t.run('studio.undo', { jobId: t.jobId, kind: 'letter' }); assert.equal(v.doc.paragraphs[2].text, 'Could we talk this week?');
});
test('An edit made while a draft is being written wins over the draft', async () => {
  let release, slow = false; const gate = new Promise(r => { release = r; }), ai = scriptedAI({ review: async () => { if (slow) await gate; return { notes: [] }; } }), t = await testApp({ ai }); await draft(t); slow = true;
  const mine = line(t, /Trained 6/), task = await t.run('jobs.draft', { jobId: t.jobId });
  await t.run('studio.edit', { jobId: t.jobId, kind: 'resume', op: { type: 'text', id: mine.id, text: 'Taught SQL to 6 new analysts.' } }); release(); await t.wait(task);
  assert.ok(line(t, /Taught SQL to 6/));
});
test('Stopping a draft changes nothing', async () => {
  let started, release; const began = new Promise(r => { started = r; }), hold = new Promise(r => { release = r; }), t = await testApp({ ai: scriptedAI({ draft: async (d, usual) => { started(); await hold; return usual(); } }) });
  const task = await t.run('jobs.draft', { jobId: t.jobId }); await began; await t.run('task.stop', { taskId: task.id }); release(); await assert.rejects(t.wait(task), /Stopped/); assert.equal(t.job().resume, null);
});
test('Review notes are few and attached to a line', async () => {
  const t = await testApp({ ai: scriptedAI({ review: d => ({ notes: Array.from({ length: 30 }, (_, i) => ({ id: d.items[i % d.items.length].id, note: `Note ${i}` })) }) }) }); await draft(t);
  const noted = [...allNodes(doc(t)), ...doc(t, 'letter').paragraphs].filter(n => n.note); assert.ok(noted.length <= 5 && noted.length > 0); assert.ok(!('suggestionsText' in t.job()));
});
