// Grounding, scoped revisions, fit policy, immutable artifacts and the run preflight
// in plainhand/workflow.mjs. Fixture agents only; no live model calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createPlainhand } from '../plainhand-server.mjs';
import { digest } from '../plainhand/store.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { PACKET_INSTRUCTION, REVIEW_INSTRUCTION, INTERVIEW_INSTRUCTION } from '../plainhand/agents.mjs';
import {
  groundingIssues, reviewRepair, revisionScope, displayScore, interviewEvidence,
  renderPacket, packetIdentity, verifyPacketFiles,
} from '../plainhand/workflow.mjs';

async function harness(base = fixtureAgent, { renderer } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-grounding-'));
  const inputs = [];
  const agent = async (id, instruction, data, options) => { inputs.push({ instruction, data }); return base(id, instruction, data, options); };
  let renders = 0;
  const app = await createPlainhand({ root, providers: fixtureProviders, workflowOptions: { agent,
    verifier: async () => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: 'This is an engineering role designing and testing hardware on a daily basis. '.repeat(10), checkedAt: new Date().toISOString(), reason: 'Fixture.' }),
    renderer: renderer || (async (workspace, state, job, packet) => {
      renders++;
      const pdf = `output/test-${job.id}-${renders}.pdf`, cover = `output/cover-${job.id}-${renders}.pdf`;
      await workspace.write(pdf, `pdf-${digest(packet)}`); await workspace.write(cover, `cover-${digest(packet)}`);
      return { pdf, pdfHash: digest(Buffer.from(`pdf-${digest(packet)}`)), coverPdf: cover, coverPdfHash: digest(Buffer.from(`cover-${digest(packet)}`)), artifacts: [pdf, cover] };
    }) } });
  const state = await app.workspace.load();
  await app.workspace.saveProfile({ ...state.profile, ...candidate }, state.revision);
  await app.workspace.mutate(s => { s.provider = 'codex'; });
  const ui = (name, input) => app.registry.run(name, input, { actor: 'ui' });
  const settle = async () => { for (let i = 0; i < 5; i++) await app.workflow.queue; };
  const lastTask = async () => (await app.workspace.load()).tasks[0];
  const prepared = async () => {
    const jobId = (await ui('jobs.add', { company: 'Test Company', title: 'Graduate Engineer', url: 'https://jobs.lever.co/test/grounding-1' })).result.id;
    await ui('tasks.evaluate', { jobId }); await settle();
    await ui('jobs.select', { jobId, selected: true });
    await ui('tasks.prepare', { jobId }); await settle();
    return jobId;
  };
  return { app, ui, settle, inputs, lastTask, prepared, close: async () => { await app.close(); await rm(root, { recursive: true, force: true }); } };
}

test('posting cadence/scope words and relative dates absent from the sources are flagged', () => {
  const sources = [{ id: 'cv', text: 'Engineering intern, Example Pumps, June–August 2026. Ran 40 bench tests.' }, { id: 'writing-samples', text: 'I ran daily standups last summer.' }];
  const packet = { resume: [{ text: 'Ran daily bench tests across an enterprise-wide program.' }, { text: 'Ran 40 bench tests.' }], answers: [{ answer: 'Last summer I interned at Example Pumps.' }], coverLetter: '' };
  const issues = groundingIssues(packet, { sources, jobText: 'You will run daily, enterprise-wide checks.' });
  assert.deepEqual(issues.map(issue => [issue.id, issue.kind, issue.word.toLowerCase()]), [
    ['resume:0', 'posting-graft', 'daily'], ['resume:0', 'posting-graft', 'enterprise-wide'], ['answer:0', 'relative-date', 'last summer'],
  ], 'a writing sample never licenses a word or a date');
  assert.deepEqual(groundingIssues({ resume: [{ text: 'Ran daily checks.' }] }, { sources: [{ id: 'cv', text: 'Ran daily checks.' }], jobText: 'daily' }), []);
});

test('a failed review feeds exact entry ids, issues and approved headings into the retry', () => {
  const standard = { resume: [
    { section: 'Experience', heading: { org: 'Example Pumps', title: 'Intern', location: '', dates: 'June–August 2026' }, text: 'Ran 40 bench tests.' },
    { section: 'Projects', heading: null, text: 'Suspension sub-team member, Formula SAE.' },
  ] };
  const packet = { resume: [{ section: 'Experience', heading: standard.resume[0].heading, text: 'Suspension sub-team member, Formula SAE.' }], answers: [], coverLetter: 'Hello.' };
  const repair = reviewRepair({ review: { passed: false, issues: ['resume:0 puts the sub-team line under Example Pumps, which no source links.'] }, packet, standard });
  assert.deepEqual(repair.entries.map(entry => entry.id), ['resume:0']);
  assert.equal(repair.entries[0].heading.org, 'Example Pumps');
  assert.equal(repair.approvedHeadings.length, 2);
  assert.equal(repair.approvedHeadings[1].heading, null);
  assert.deepEqual(repair.approvedHeadings[1].lines, ['Suspension sub-team member, Formula SAE.']);
  assert.match(repair.rule, /approved heading/);
});

test('the drafting and review instructions carry the grounding rules', () => {
  for (const instruction of [PACKET_INSTRUCTION, REVIEW_INSTRUCTION]) {
    assert.match(instruction, /Heading binding/);
    assert.match(instruction, /recurring/);
    assert.match(instruction, /last summer/);
  }
});

test('the corrective retry carries the review repair', async () => {
  let reviews = 0;
  const agent = (id, instruction, data, options) => {
    if (instruction === REVIEW_INSTRUCTION) { reviews++; return reviews === 1 ? { passed: false, issues: ['resume:0 is attached to the wrong heading.'] } : { passed: true, issues: [] }; }
    return fixtureAgent(id, instruction, data, options);
  };
  const h = await harness(agent);
  try {
    await h.prepared();
    assert.equal((await h.lastTask()).status, 'complete', (await h.lastTask()).message);
    const drafts = h.inputs.filter(call => call.instruction === PACKET_INSTRUCTION);
    assert.equal(drafts.length, 2);
    assert.equal(drafts[0].data.reviewRepair, undefined);
    assert.deepEqual(drafts[1].data.reviewRepair.entries.map(entry => entry.id), ['resume:0']);
    assert.deepEqual(drafts[1].data.reviewRepair.issues, ['resume:0 is attached to the wrong heading.']);
  } finally { await h.close(); }
});

test('a cover-letter-only revision never changes the resume, headline or answers', async () => {
  assert.equal(revisionScope('Keep the cover letter under 120 words.'), 'cover-letter');
  assert.equal(revisionScope('Make the opening warmer.'), 'cover-letter');
  assert.equal(revisionScope('Shorten the resume and the cover letter.'), 'all');
  assert.equal(revisionScope('Lead with the chassis project.'), 'all');
  const agent = (id, instruction, data, options) => {
    if (instruction === PACKET_INSTRUCTION && data.revisionRequest) {
      return { ...data.previousPacket, headline: 'Rewritten headline', resume: data.previousPacket.resume.map(entry => ({ ...entry, text: entry.text + ' Rewritten.' })), coverLetter: 'I would like to bring my design and testing work to this role.' };
    }
    return fixtureAgent(id, instruction, data, options);
  };
  const h = await harness(agent);
  try {
    const jobId = await h.prepared();
    const before = (await h.app.workspace.load()).jobs.find(j => j.id === jobId).packet;
    await h.ui('tasks.revise', { jobId, request: 'Keep the cover letter under 120 words.' }); await h.settle();
    assert.equal((await h.lastTask()).status, 'complete', (await h.lastTask()).message);
    const after = (await h.app.workspace.load()).jobs.find(j => j.id === jobId).packet;
    assert.deepEqual(after.resume.map(entry => entry.text), before.resume.map(entry => entry.text));
    assert.equal(after.headline, before.headline);
    assert.equal(after.coverLetter, 'Dear Hiring Team,\n\nI would like to bring my design and testing work to this role.\n\nSincerely,\nTest Graduate', 'the revised body is framed with a greeting and the candidate’s sign-off');
    assert.equal(before.coverLetter.startsWith('Dear Hiring Team,'), true, 'the first draft was framed too');
    const revision = h.inputs.filter(call => call.instruction === PACKET_INSTRUCTION).at(-1);
    assert.equal(revision.data.revisionScope, 'cover-letter');
  } finally { await h.close(); }
});

test('fit policy: the unrounded score decides, and Apply needs cited matches', async () => {
  assert.equal(displayScore(3.96), 3.9);
  assert.equal(displayScore(4.04), 4);
  assert.equal(displayScore(4.46), 4.5);
  for (const [reply, expected] of [[{ score: 3.96 }, 'Investigate'], [{ score: 4.4, matches: [] }, 'Investigate'], [{ score: 4.4 }, 'Apply']]) {
    const agent = (id, instruction, data, options) => instruction.includes('Evaluate this') ? { ...fixtureAgent(id, instruction, data, options), ...reply } : fixtureAgent(id, instruction, data, options);
    const h = await harness(agent);
    try {
      const jobId = (await h.ui('jobs.add', { company: 'Test Company', title: 'Graduate Engineer', url: 'https://jobs.lever.co/test/fit' })).result.id;
      await h.ui('tasks.evaluate', { jobId }); await h.settle();
      const job = (await h.app.workspace.load()).jobs.find(j => j.id === jobId);
      assert.equal(job.evaluation.recommendation, expected, JSON.stringify(reply));
      assert.equal(job.evaluation.rawScore, reply.score);
      if (reply.score === 3.96) {
        assert.equal(job.evaluation.score, 3.9, 'display rounding never crosses 4.0');
        // 3.96 is below 4/5 wherever the threshold is checked: choosing the role, or
        // preparing it if it was chosen some other way.
        await assert.rejects(h.ui('jobs.select', { jobId, selected: true }), /below 4\/5/);
        await h.app.workspace.mutate(state => { state.jobs.find(j => j.id === jobId).selected = true; });
        await h.ui('tasks.prepare', { jobId }).catch(() => {}); await h.settle();
        assert.match((await h.lastTask()).message, /below 4\/5/);
      }
    } finally { await h.close(); }
  }
});

test('artifact paths are collision-safe per job and versioned per packet; both PDF hashes are recorded', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-artifacts-'));
  const files = new Map();
  const workspace = { write: async (file, data) => { files.set(file, Buffer.isBuffer(data) ? data : Buffer.from(String(data))); }, read: async file => files.get(file)?.toString() || '', readBinary: async file => { if (!files.has(file)) throw new Error('missing'); return files.get(file); } };
  const renderDocuments = async ([html, letter]) => [Buffer.from(`%PDF ${html.length}`), Buffer.from(`%PDF ${letter.length}`)];
  const state = { profile: { name: 'Riley Chen' } };
  const packet = { headline: 'h', resume: [{ section: 'Projects', text: 'Built a rig.' }], coverLetter: 'Hello.', answers: [] };
  const base = { company: 'Acme', description: 'x', url: 'https://a', reportPath: 'reports/r.md' };
  try {
    const plus = await renderPacket(workspace, state, { ...base, id: 'job-plus', title: 'C++ Engineer' }, packet, { renderDocuments });
    const sharp = await renderPacket(workspace, state, { ...base, id: 'job-sharp', title: 'C# Engineer', url: 'https://b' }, packet, { renderDocuments });
    assert.notEqual(plus.pdf, sharp.pdf);
    assert.notEqual(plus.coverPdf, sharp.coverPdf);
    const revised = await renderPacket(workspace, state, { ...base, id: 'job-plus', title: 'C++ Engineer' }, { ...packet, coverLetter: 'Hello again.' }, { renderDocuments });
    assert.notEqual(revised.pdf, plus.pdf, 'a revision writes a new version, never over the approved one');
    assert.ok(files.has(plus.pdf) && files.has(plus.coverPdf));
    assert.equal(plus.coverPdfHash, digest(files.get(plus.coverPdf)));
    await verifyPacketFiles(workspace, plus);
    files.set(plus.coverPdf, Buffer.from('tampered'));
    await assert.rejects(verifyPacketFiles(workspace, plus), /cover letter file changed/);
    const job = { contextHash: 'c', packet, pdfHash: plus.pdfHash, coverPdfHash: plus.coverPdfHash, url: 'u', company: 'Acme', title: 't', description: 'd' };
    assert.notEqual(packetIdentity(job), packetIdentity({ ...job, coverPdfHash: 'other' }), 'the approval covers the cover letter PDF too');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a prepared packet records the cover PDF hash; a failed revision render keeps the approved PDFs', async () => {
  let fail = false, renders = 0;
  const renderer = async (workspace, state, job, packet) => {
    if (fail) throw new Error('Render failed.');
    renders++;
    const pdf = `output/r-${renders}.pdf`, cover = `output/c-${renders}.pdf`;
    await workspace.write(pdf, `pdf-${renders}`); await workspace.write(cover, `cover-${renders}`);
    return { pdf, pdfHash: digest(Buffer.from(`pdf-${renders}`)), coverPdf: cover, coverPdfHash: digest(Buffer.from(`cover-${renders}`)), artifacts: [pdf, cover] };
  };
  const h = await harness(fixtureAgent, { renderer });
  try {
    const jobId = await h.prepared();
    let job = (await h.app.workspace.load()).jobs.find(j => j.id === jobId);
    assert.equal(job.coverPdf, 'output/c-1.pdf');
    assert.equal(job.coverPdfHash, digest(Buffer.from('cover-1')));
    await verifyPacketFiles(h.app.workspace, job);
    fail = true;
    await h.ui('tasks.revise', { jobId, request: 'Make the resume shorter.' }); await h.settle();
    assert.equal((await h.lastTask()).status, 'failed');
    job = (await h.app.workspace.load()).jobs.find(j => j.id === jobId);
    assert.deepEqual([job.pdf, job.coverPdf], ['output/r-1.pdf', 'output/c-1.pdf']);
    await verifyPacketFiles(h.app.workspace, job);
  } finally { await h.close(); }
});

test('a workspace read error during preflight fails the task retryably instead of stranding it queued', async () => {
  const h = await harness();
  try {
    const original = h.app.workspace.context.bind(h.app.workspace);
    let broken = true;
    h.app.workspace.context = async state => { if (broken) { broken = false; throw new Error('Workspace read failed.'); } return original(state); };
    await h.ui('tasks.standard', {}); await h.settle();
    const task = await h.lastTask();
    assert.equal(task.status, 'failed');
    assert.equal(task.retryable, true);
    assert.match(task.message, /Workspace read failed/);
    assert.equal(h.app.workflow.controllers.size, 0, 'the controller is released');
  } finally { await h.close(); }
});

test('assistant summaries never reach the interviewer as candidate evidence', async () => {
  const conversation = [
    { role: 'assistant', text: 'What did you build?' },
    { role: 'user', text: 'I built a gearbox rig.' },
    { role: 'assistant', kind: 'summary', text: 'You led a 20-person team.\n\nWhat next?' },
    { role: 'assistant', text: 'Old summary text.\n\nQ?' },
  ];
  assert.deepEqual(interviewEvidence(conversation).map(m => m.text), ['I built a gearbox rig.'], 'untagged older summaries are excluded too');
  const h = await harness();
  try {
    await h.app.workspace.mutate(state => { state.conversation = conversation; });
    await h.ui('tasks.interview', {}); await h.settle();
    const call = h.inputs.find(item => item.instruction === INTERVIEW_INSTRUCTION);
    assert.ok(call.data.conversation.every(message => message.role === 'user'));
    const saved = (await h.app.workspace.load()).conversation.at(-1);
    assert.equal(saved.kind, 'summary', 'a new summary is tagged so it is never read back as evidence');
  } finally { await h.close(); }
});

test('the interview instruction asks for a one-sentence acknowledgement per turn and keeps its output contract', () => {
  assert.match(INTERVIEW_INSTRUCTION, /at most one sentence that acknowledges/);
  assert.match(INTERVIEW_INSTRUCTION, /never a recap of everything said so far/);
  assert.match(INTERVIEW_INSTRUCTION, /full summary[^.]*only when you have no further question[^.]*or when the candidate asks/);
  assert.ok(INTERVIEW_INSTRUCTION.includes('{summary:string, strengths:string[], voice:string, questions:string[], sampleAnswer:string, gaps:string[]}'), 'the structured output contract is unchanged');
});
