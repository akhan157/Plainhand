import test from 'node:test';
import assert from 'node:assert/strict';
import { allNodes, findNode } from '../core/documents/model.mjs';
import { documentBody, documentCss, documentHtml } from '../core/documents/template.mjs';
import { estimateLines } from '../core/jobs/select.mjs';
import { tightened, FLOOR } from '../core/documents/pages.mjs';
import { deriveFormat } from '../core/documents/format.mjs';
import { evaluationReply, scriptedAI, testApp } from './helpers/fixtures.mjs';

async function drafted(options) { const t = await testApp(options); await t.wait(await t.run('jobs.draft', { jobId: t.jobId })); return t; }
const view = (t, kind = 'resume') => t.run('studio', { jobId: t.jobId, kind });
const edit = (t, op, kind = 'resume', base) => t.run('studio.edit', { jobId: t.jobId, kind, op, base });
const node = (v, rx) => (v.doc.kind === 'letter' ? v.doc.paragraphs : allNodes(v.doc)).find(n => rx.test(n.text));
const badge = (v, id) => v.assessment.items[id]?.badge;

test('The canvas and the PDF share one template and one stylesheet', async () => {
  const t = await drafted(), v = await view(t);
  const strip = html => html.replace(/ data-[a-z-]+(?:="[^"]*")?/g, '').replace(/<ul><\/ul>/g, '');
  const printed = documentHtml(v.doc, t.state().profile);
  assert.ok(printed.includes(documentCss(v.doc.format))); assert.equal(v.css, documentCss(v.doc.format));
  assert.equal(strip(v.body), documentBody(v.doc, t.state().profile));
});
test('Inline editing marks the line “Edited by you” and touches nothing else', async () => {
  const t = await drafted(), before = await view(t), target = node(before, /Trained 6/);
  const after = await edit(t, { type: 'text', id: target.id, text: 'Taught SQL to 6 new analysts.' });
  assert.equal(badge(after, target.id), 'you');
  assert.deepEqual(allNodes(after.doc).filter(n => n.id !== target.id), allNodes(before.doc).filter(n => n.id !== target.id));
});
test('Provenance badges: exact source, your edit, and an unverified number', async () => {
  const t = await drafted(), v = await view(t), line = node(v, /Trained 6/);
  assert.equal(badge(v, line.id), 'verified');
  const changed = await edit(t, { type: 'text', id: line.id, text: 'Trained 60 new analysts on SQL.' });
  assert.equal(badge(changed, line.id), 'check'); assert.match(changed.assessment.items[line.id].detail, /60/);
  const back = await edit(t, { type: 'text', id: line.id, text: 'Trained 6 new analysts on SQL.' });
  assert.equal(badge(back, line.id), 'verified');
});
test('Confirming a line is recorded without pretending the record supports it', async () => {
  const t = await drafted(), line = node(await view(t), /Trained 6/);
  await edit(t, { type: 'text', id: line.id, text: 'Trained 60 new analysts on SQL.' });
  const confirmed = await edit(t, { type: 'confirm', id: line.id });
  assert.equal(badge(confirmed, line.id), 'you'); assert.equal(confirmed.assessment.items[line.id].rating, 'unsupported');
  const again = await edit(t, { type: 'text', id: line.id, text: 'Trained 61 new analysts on SQL.' });
  assert.equal(badge(again, line.id), 'check', 'a confirmation covers those exact words only');
});
test('A changed job title or date is flagged against the record', async () => {
  const t = await drafted(), v = await view(t), entry = v.doc.sections.flatMap(s => s.entries)[0];
  const after = await edit(t, { type: 'text', field: `${entry.id}.title`, text: 'Director of Operations' });
  assert.equal(badge(after, entry.id), 'check'); assert.match(after.assessment.items[entry.id].detail, /Senior Operations Analyst/);
});
test('Reordering, toggling, adding and deleting never call the AI', async () => {
  const t = await drafted(), calls = t.ai.calls.length; let v = await view(t);
  const work = v.doc.sections.find(s => s.type === 'work'), skills = v.doc.sections.find(s => s.type === 'skill');
  v = await edit(t, { type: 'move', id: skills.id, at: 0 }); assert.equal(v.doc.sections[0].id, skills.id);
  v = await edit(t, { type: 'move', id: work.entries[1].id, at: 0 }); assert.equal(v.doc.sections.find(s => s.type === 'work').entries[0].id, work.entries[1].id);
  const bullets = v.doc.sections.find(s => s.type === 'work').entries[1].bullets;
  v = await edit(t, { type: 'move', id: bullets[0].id, at: 2 }); assert.equal(v.doc.sections.find(s => s.type === 'work').entries[1].bullets[2].id, bullets[0].id);
  v = await edit(t, { type: 'insert', after: bullets[1].id, text: 'Wrote the on-call guide.' }); assert.equal(badge(v, v.result.id), 'you');
  v = await edit(t, { type: 'remove', id: v.result.id }); assert.equal(node(v, /on-call guide/), undefined);
  const fact = t.fact(/4 clinics/);
  v = await edit(t, { type: 'use-fact', factId: fact.id, on: false }); assert.equal(v.master.facts.find(f => f.id === fact.id).on, false); assert.ok(!v.body.includes('4 clinics'));
  v = await edit(t, { type: 'use-fact', factId: fact.id, on: true }); assert.ok(v.body.includes('4 clinics'));
  v = await edit(t, { type: 'use-role', roleId: t.state().roles[2].id, on: false }); assert.ok(!v.body.includes('Bus Finder'));
  assert.equal(t.ai.calls.length, calls);
});
test('A line proven by one job cannot be moved under another', async () => {
  const t = await drafted(), v = await view(t), [first, second] = v.doc.sections.find(s => s.type === 'work').entries;
  await assert.rejects(edit(t, { type: 'move', id: first.bullets[0].id, into: second.id, at: 0 }), /another position/);
});
test('Undo and redo walk every change, and typing is one step', async () => {
  const t = await drafted(), start = await view(t), line = node(start, /Trained 6/);
  await edit(t, { type: 'text', id: line.id, text: 'Trained 6 analysts.' }); await edit(t, { type: 'text', id: line.id, text: 'Trained 6 analysts on SQL and Python.' });
  await edit(t, { type: 'move', id: start.doc.sections[1].id, at: 0 });
  let v = await t.run('studio.undo', { jobId: t.jobId, kind: 'resume' }); assert.equal(v.doc.sections[0].id, start.doc.sections[0].id); assert.match(findNode(v.doc, line.id).node.text, /Python/);
  v = await t.run('studio.undo', { jobId: t.jobId, kind: 'resume' }); assert.equal(findNode(v.doc, line.id).node.text, line.text);
  v = await t.run('studio.redo', { jobId: t.jobId, kind: 'resume' }); assert.match(findNode(v.doc, line.id).node.text, /Python/);
});
test('An edit made against an old copy is refused instead of overwriting', async () => {
  const t = await drafted(), v = await view(t), line = node(v, /Trained 6/);
  await edit(t, { type: 'text', id: line.id, text: 'Trained 6 people.' }, 'resume', v.rev);
  await assert.rejects(edit(t, { type: 'text', id: line.id, text: 'Lost.' }, 'resume', v.rev), error => error.code === 'stale');
});
test('Page meter and Fit to 1 page come from the rendered PDF', async () => {
  const t = await drafted(); let v = await view(t); const entry = v.doc.sections.find(s => s.type === 'work').entries[0];
  for (let i = 0; i < 26; i++) await edit(t, { type: 'insert', into: entry.id, text: `Kept the week ${'abcdefghijklmnopqrstuvwxyz'[i]} schedule running for the dispatch desk.` });
  const over = await t.run('studio.measure', { jobId: t.jobId, kind: 'resume' });
  assert.equal(over.pages, 2); assert.match(over.label, /^Overflow: \+\d+ lines?$/);
  const count = allNodes((await view(t)).doc).length, fitted = await t.run('studio.fit', { jobId: t.jobId, kind: 'resume' });
  assert.equal(fitted.fits, true); assert.equal(fitted.measure.label, 'Page 1 of 1'); assert.equal(allNodes(fitted.doc).length, count, 'fitting never removes a line');
  assert.ok(fitted.doc.format.font.size >= FLOOR.size);
  v = await t.run('studio.undo', { jobId: t.jobId, kind: 'resume' }); assert.equal(v.doc.format.font.size, 10.5);
  for (let i = 0; i < 40; i++) await edit(t, { type: 'insert', into: entry.id, text: `Another line number ${'abcdefghijklmnopqrstuvwxyz'[i % 26]} that takes up space on this page.` });
  const cannot = await t.run('studio.fit', { jobId: t.jobId, kind: 'resume' });
  assert.equal(cannot.fits, false); assert.ok(cannot.overflow > 0);
});
test('Tightening moves toward a readable floor and never past it', () => {
  const f = tightened({ font: { size: 10.5, lineHeight: 1.3 } }, 1);
  assert.equal(f.font.size, FLOOR.size); assert.equal(f.margins.top, FLOOR.margin);
  assert.equal(tightened({ font: { size: 9 } }, 1).font.size, 9, 'an already smaller choice is left alone');
});
test('A copilot action changes one line, only when accepted, and is labelled as AI wording', async () => {
  const t = await drafted(), v = await view(t), other = node(v, /Trained 6/), line = node(v, /routing model/);
  await edit(t, { type: 'text', id: other.id, text: 'Taught SQL to 6 new analysts.' });
  await edit(t, { type: 'text', id: line.id, text: 'Cut late deliveries by 18% by rebuilding the routing model in Python.' });
  const s = await t.wait(await t.run('studio.suggest', { jobId: t.jobId, kind: 'resume', nodeId: line.id, action: 'tighten' }));
  assert.equal(findNode((await view(t)).doc, line.id).node.text, 'Cut late deliveries by 18% by rebuilding the routing model in Python.');
  const after = await t.run('studio.accept', { jobId: t.jobId, kind: 'resume', suggestionId: s.id });
  assert.equal(findNode(after.doc, line.id).node.origin, 'ai'); assert.equal(badge(after, line.id), 'reworded');
  assert.equal(findNode(after.doc, other.id).node.text, 'Taught SQL to 6 new analysts.');
});
test('Accepting a suggestion that claims too much is still shown as Needs check', async () => {
  const ai = scriptedAI({ edit: () => ({ text: 'Led the team that cut late deliveries by 18% with a routing model in Python.' }) }), t = await drafted({ ai }), line = node(await view(t), /Helped move 14/);
  const s = await t.wait(await t.run('studio.suggest', { jobId: t.jobId, kind: 'resume', nodeId: line.id, action: 'tailor' }));
  assert.ok(s.problem); assert.equal(s.assessment.badge, 'check');
  const after = await t.run('studio.accept', { jobId: t.jobId, kind: 'resume', suggestionId: s.id });
  assert.equal(badge(after, line.id), 'check'); assert.notEqual(after.assessment.items[line.id].rating, 'balanced');
  await assert.rejects(t.run('studio.approve', { jobId: t.jobId }), /needs your check/);
});
test('A client cannot pass off AI wording as its own suggestion', async () => {
  const t = await drafted(), line = node(await view(t), /Trained 6/);
  await assert.rejects(edit(t, { type: 'suggestion', id: line.id, text: 'x' }), /does not know/);
});
test('Check evidence works with no AI at all', async () => {
  const t = await drafted(), line = node(await view(t), /Trained 6/), calls = t.ai.calls.length;
  await edit(t, { type: 'text', id: line.id, text: 'Trained 9 new analysts on SQL.' });
  const out = await t.run('studio.evidence', { jobId: t.jobId, kind: 'resume', nodeId: line.id });
  assert.equal(out.linked[0].text, 'Trained 6 new analysts on SQL.'); assert.equal(out.assessment.badge, 'check'); assert.equal(t.ai.calls.length, calls);
});
test('A line can be kept in the master resume from the page', async () => {
  const t = await drafted(), v = await view(t), entry = v.doc.sections.find(s => s.type === 'work').entries[0], added = await edit(t, { type: 'insert', into: entry.id, text: 'Ran the Monday dispatch call.' });
  const kept = await t.run('studio.keep', { jobId: t.jobId, kind: 'resume', nodeId: added.result.id }), fact = t.state().facts.find(f => f.id === kept.factId);
  assert.equal(fact.basis, 'candidate'); assert.equal(fact.roleId, entry.roleId); assert.equal(badge(kept, added.result.id), 'you');
});
test('The Studio works with no AI connected', async () => {
  const t = await testApp({ ai: async () => { throw new Error('must not be called'); } });
  await t.run('jobs.start-blank', { jobId: t.jobId });
  const v = await view(t); assert.equal(v.assessment.counts.check, 0); assert.ok(v.assessment.counts.verified > 8);
  const letter = await edit(t, { type: 'insert', into: 'letter', text: 'I would like to work on your routes.' }, 'letter'); assert.equal(letter.doc.paragraphs.length, 1);
});
test('Page style is read from the candidate’s own PDF', async () => {
  const t = await drafted(), { bytes } = await t.service.preview(t.jobId, 'resume'), format = await deriveFormat(bytes);
  assert.equal(format.page, 'letter'); assert.equal(format.font.size, 10.5); assert.ok(Math.abs(format.margins.left - 0.7) < 0.06);
});
test('Stage 1 picks by requirement and fits the page before any wording', async () => {
  const t = await testApp(), extra = t.state().roles[1].id;
  for (let i = 0; i < 45; i++) await t.run('fact.add', { kind: 'bullet', roleId: extra, text: `Filed the ${['north', 'south', 'east', 'west', 'central'][i % 5]} office paperwork for week ${i + 100} and sent it to the records room.` });
  await t.wait(await t.run('jobs.draft', { jobId: t.jobId }));
  const v = await view(t), kept = allNodes(v.doc).filter(n => !n.hidden).map(n => n.text).join('\n'), { used, room } = estimateLines(v.doc);
  assert.match(kept, /30 SQL reports/); assert.match(kept, /routing model/); assert.ok(used <= room * 1.1); assert.equal(v.files.resumePages, 1);
  assert.equal(t.state().facts.filter(f => /paperwork/.test(f.text)).length, 45, 'nothing left the master resume');
  assert.equal(evaluationReply(t.state().facts).requirements.length, 5);
});
