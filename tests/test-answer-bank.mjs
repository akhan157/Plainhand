import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Workspace } from '../plainhand/store.mjs';
import { AnswerBank, ANSWER_BANK_FILE, withProvenance } from '../plainhand/answer-bank.mjs';
import { prepareMemoryCheck } from '../plainhand/memory-checks.mjs';
import { suggestFormAnswers } from '../plainhand/workflow.mjs';

const evidence = [{ sourceId: 'cv', quote: 'I introduced a written handoff checklist' }];

async function bank() {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-answer-bank-'));
  const workspace = new Workspace(root);
  return { root, workspace, bank: new AnswerBank(workspace), close: () => rm(root, { recursive: true, force: true }) };
}

test('a reusable answer requires a question, an answer and an exact source quote', async () => {
  const h = await bank();
  try {
    await assert.rejects(() => h.bank.add({ question: '', answer: 'x', evidence }), /question and an answer/);
    await assert.rejects(() => h.bank.add({ question: 'Why this role?', answer: 'x', evidence: [] }), /source quote/);
    await assert.rejects(() => h.bank.add({ question: 'Why this role?', answer: 'x', evidence: [{ sourceId: 'cv', quote: 'short' }] }), /source quote/);
    const record = await h.bank.add({ question: 'Why this role?', answer: 'Because the work matches my evidence.', evidence });
    assert.equal(record.scope, 'global');
    assert.match(record.id, /^answer-/);
    const stored = await h.workspace.read(ANSWER_BANK_FILE);
    assert.match(stored, /Why this role\?/);
  } finally { await h.close(); }
});

test('a reusable answer cannot cite a writing sample or the reviewed understanding', async () => {
  const h = await bank();
  try {
    await assert.rejects(() => h.bank.add({ question: 'Describe an improvement you made', answer: 'Checklist.', evidence: [{ sourceId: 'writing-samples', quote: 'Hi team, quick update: the upright passed the load test this morning.' }] }), /not a writing sample/);
    await assert.rejects(() => h.bank.add({ question: 'Describe an improvement you made', answer: 'Checklist.', evidence: [{ sourceId: 'reviewed-understanding', quote: 'The candidate has designed and tested hardware.' }] }), /not the reviewed understanding/);
    assert.equal((await h.bank.load()).length, 0, 'nothing is stored');
  } finally { await h.close(); }
});

test('sensitive and legally meaningful questions are never stored as reusable answers', async () => {
  const h = await bank();
  try {
    for (const question of ['Are you legally authorized to work?', 'Do you require sponsorship?', 'Gender', 'Salary expectations']) {
      await assert.rejects(() => h.bank.add({ question, answer: 'yes', evidence }), /Sensitive or legally meaningful/);
    }
  } finally { await h.close(); }
});

test('matching honours expiry, scope and label sensitivity', async () => {
  const h = await bank();
  try {
    // Reuse needs the quote in a current source.
    await h.workspace.write('cv.md', 'Operations lead. I introduced a written handoff checklist for the night shift.\n');
    await h.bank.add({ question: 'Describe an improvement you made', answer: 'Checklist.', evidence, scope: 'global' });
    await h.bank.add({ question: 'Why this company?', answer: 'Their mission.', evidence, scope: { companies: ['grip'] } });
    await h.bank.add({ question: 'What is your notice period?', answer: 'Four weeks.', evidence, reviewBy: '2020-01-01' });
    const answers = await h.bank.load();

    assert.equal(AnswerBank.match(answers, { label: 'Describe an improvement you made', asOf: '2026-10-21' }).answer, 'Checklist.');
    assert.equal(AnswerBank.match(answers, { label: 'Why this company?', asOf: '2026-10-21', job: { id: 'j1', company: 'Grip' } }).answer, 'Their mission.');
    assert.equal(AnswerBank.match(answers, { label: 'Why this company?', asOf: '2026-10-21', job: { id: 'j2', company: 'Other' } }), null);
    assert.equal(AnswerBank.match(answers, { label: 'What is your notice period?', asOf: '2026-10-21' }), null, 'expired review date is not reusable');
    assert.equal(AnswerBank.match(answers, { label: 'Are you authorized to work?', asOf: '2026-10-21' }), null);
    assert.equal(AnswerBank.match(answers, { label: 'Unrelated question', asOf: '2026-10-21' }), null);
  } finally { await h.close(); }
});

test('the reviewed packet wins over the reusable bank, which fills only unanswered fields', async () => {
  const h = await bank();
  try {
    const fields = [
      { key: 'a', label: 'Why this role?', type: 'text' },
      { key: 'b', label: 'Describe an improvement you made', type: 'text' },
      { key: 'email', label: 'Email', type: 'email' },
      { key: 'phone', label: 'Phone', type: 'text' },
    ];
    const packet = { answers: [{ question: 'Why this role?', answer: 'Packet answer.', evidence }] };
    const bankAnswers = [
      { id: 'x', question: 'Why this role?', answer: 'Bank answer.', evidence, scope: 'global', verifiedAt: '2026-10-01' },
      { id: 'y', question: 'Describe an improvement you made', answer: 'Bank reuse.', evidence, scope: 'global', verifiedAt: '2026-10-01' },
    ];
    await h.workspace.write('cv.md', evidence[0].quote);
    await h.bank.save(bankAnswers);
    const answers = suggestFormAnswers(fields, { name: 'Test Candidate', email: 'a@example.invalid', phone: '+1 202 555 0189' }, packet, { bank: await h.bank.load(), asOf: '2026-10-21' });
    assert.equal(answers.a, 'Packet answer.');
    assert.equal(answers.b, 'Bank reuse.');
    assert.equal(answers.email, 'a@example.invalid', 'contact details still fill forms locally');
    assert.equal(answers.phone, '+1 202 555 0189', 'contact details still fill forms locally');
  } finally { await h.close(); }
});

const SOURCES = [{ id: 'cv', text: 'Designed and tested a lightweight chassis for a Formula SAE team.' }];
const chassisEvidence = [{ sourceId: 'cv', quote: 'Designed and tested a lightweight chassis for a Formula SAE team.' }];
const JOB = { id: 'job-1', company: 'Grip' };

test('provenance follows the evidence: a typed answer is an assertion, never packet grounding', async () => {
  const h = await bank();
  try {
    const typed = await h.bank.add({ question: 'Describe a hands-on project', answer: 'I rebuilt the test rig myself.', evidence: [{ sourceId: 'candidate-answer', quote: 'I rebuilt the test rig myself.' }] });
    assert.equal(typed.sourceKind, 'assertion');
    assert.match(typed.verifiedAt, /^\d{4}-\d{2}-\d{2}$/);
    // The candidate's own approved assertion may fill a later form field.
    assert.equal(AnswerBank.match([typed], { label: 'Describe a hands-on project', job: JOB }).answer, 'I rebuilt the test rig myself.');
    // It can never replace a packet answer, even when a source happens to repeat it.
    const { entry, reason } = AnswerBank.reuse([typed], { label: 'Describe a hands-on project', job: JOB, sources: [{ id: 'cv', text: 'I rebuilt the test rig myself.' }] });
    assert.equal(entry, null);
    assert.match(reason, /assertion/);
    await assert.rejects(() => h.bank.add({ question: 'Why us?', answer: 'Because.', evidence: [{ sourceId: 'candidate-answer', quote: 'Because.' }], sourceKind: 'factual' }), /provenance follows its evidence/);
  } finally { await h.close(); }
});

test('packet reuse needs the exact normalized label, a factual quote still in the shared sources, scope and no expiry', async () => {
  const h = await bank();
  try {
    const base = { question: 'Describe a hands-on project', answer: 'I designed and tested a lightweight chassis.', evidence: chassisEvidence, scope: { jobs: ['job-1'], companies: [] } };
    const entry = await h.bank.add(base);
    const options = { label: '  describe   A HANDS-ON   project ', job: JOB, asOf: '2026-11-15', sources: SOURCES };
    assert.equal(AnswerBank.reuse([entry], options).entry.id, entry.id, 'case and spacing normalize, the label is otherwise exact');
    assert.equal(AnswerBank.reuse([entry], { ...options, label: 'Describe a hands-on project you led' }).entry, null, 'aliases are not matched');
    assert.match(AnswerBank.reuse([entry], { ...options, sources: [] }).reason, /quote is not in the current sources/);
    assert.match(AnswerBank.reuse([entry], { ...options, sources: [{ id: 'writing-samples', text: 'I designed and tested a lightweight chassis for a Formula SAE team.' }] }).reason, /quote is not in the current sources/);
    assert.match(AnswerBank.reuse([entry], { ...options, job: { id: 'job-2', company: 'Other' } }).reason, /scope does not match/);
    const byCompany = await h.bank.add({ ...base, scope: { jobs: [], companies: ['Grip'] } });
    assert.equal(AnswerBank.reuse([byCompany], { ...options, job: { id: 'job-9', company: 'grip' } }).entry.id, byCompany.id, 'company scope matches case-insensitively');
    const expired = await h.bank.add({ ...base, reviewBy: '2020-01-01' });
    assert.match(AnswerBank.reuse([expired], options).reason, /expired/);
    const held = await h.bank.add({ ...base, status: 'needs-review' });
    assert.match(AnswerBank.reuse([held], options).reason, /needs review/);
  } finally { await h.close(); }
});

test('an edited answer loses its verification; an expiry-only change keeps it', async () => {
  const h = await bank();
  try {
    const entry = await h.bank.add({ question: 'Describe a hands-on project', answer: 'I designed and tested a lightweight chassis.', evidence: chassisEvidence, scope: 'global' });
    const verified = entry.verifiedAt;
    const edited = await h.bank.add({ ...entry, answer: 'I led a team of twelve engineers.', verifiedAt: null, needsReview: true });
    assert.equal(edited.verifiedAt, null);
    assert.equal(edited.needsReview, true);
    assert.deepEqual(edited.evidence, entry.evidence, 'the old quote is kept for display only');
    assert.match(AnswerBank.reuse([edited], { label: entry.question, job: JOB, sources: SOURCES }).reason, /needs review/);
    const expiryOnly = await h.bank.add({ ...entry, reviewBy: '2030-01-01' });
    assert.equal(expiryOnly.verifiedAt, verified, 'changing the expiry does not re-verify the content');
    assert.equal(expiryOnly.needsReview, undefined);
    assert.equal(AnswerBank.reuse([expiryOnly], { label: entry.question, job: JOB, sources: SOURCES }).entry.answer, 'I designed and tested a lightweight chassis.');
  } finally { await h.close(); }
});

test('malformed banks fail closed on read, add, remove and replacement', async () => {
  const h = await bank();
  try {
    const entry = { question: 'Describe an improvement', answer: 'Checklist.', evidence };
    for (const malformed of ['', 'answers: [', 'answers: null', 'answers: [null]', 'unrelated: true']) {
      await h.workspace.write(ANSWER_BANK_FILE, malformed);
      for (const attempt of [() => h.bank.load(), () => h.bank.add(entry), () => h.bank.remove('any'), () => h.bank.save([])]) {
        await assert.rejects(attempt, { code: 'answer_bank_unreadable' });
        assert.equal(await h.workspace.read(ANSWER_BANK_FILE), malformed);
      }
    }
  } finally { await h.close(); }
});

test('parallel mutations serialize with workspace changes and retain distinct job scopes', async () => {
  const h = await bank();
  try {
    const question = 'Describe an improvement', banks = [h.bank, new AnswerBank(h.workspace)];
    await h.workspace.write('cv.md', evidence[0].quote);
    const jobs = [{ id: 'a', company: 'Same' }, { id: 'b', company: 'Same' }];
    const entries = await Promise.all(jobs.map((job, i) => banks[i].add({ question, answer: job.id, evidence, scope: { jobs: [job.id] } })));
    assert.notEqual(entries[0].id, entries[1].id);
    await h.workspace.mutate(() => h.bank.add({ question, answer: 'Global.', evidence }));
    await banks[1].add({ question: question.toUpperCase(), answer: 'A revised.', evidence, scope: { jobs: ['a', 'a'] } });
    const answers = await h.bank.load();
    assert.equal(answers.length, 3);
    assert.equal(AnswerBank.match(answers, { label: question, job: jobs[0] }).answer, 'A revised.');
    assert.equal(AnswerBank.match(answers, { label: question, job: jobs[1] }).answer, 'b');
    assert.equal(AnswerBank.match(answers, { label: question }).answer, 'Global.');
    await h.bank.add({ question: 'Describe an-improvement', answer: 'Different question.', evidence });
    assert.equal((await h.bank.load()).length, 4, 'different questions that produce the same ID slug keep separate entries');
  } finally { await h.close(); }
});

test('verification and a live quote gate forms, packets and question suppression', async () => {
  const h = await bank();
  try {
    const question = 'Describe an improvement you made';
    const entry = { question, answer: 'Checklist.', evidence };
    const field = { key: 'improvement', label: question, type: 'text' };
    const untrusted = await h.bank.add(entry);
    assert.equal(AnswerBank.match([untrusted], { label: question }), null, 'A raw factual entry lacks a live-source check.');
    async function check(expected) {
      const answers = await h.bank.load();
      const { sources } = await h.workspace.context(await h.workspace.load());
      assert.equal(suggestFormAnswers([field], {}, { answers: [] }, { bank: answers }).improvement, expected ? entry.answer : undefined);
      assert.equal(Boolean(AnswerBank.reuse(answers, { label: question, sources }).entry), expected);
      const packet = { questions: [question] };
      prepareMemoryCheck({ packet, bank: answers, sources });
      assert.deepEqual(packet.questions, expected ? [] : [question]);
    }
    await check(false);
    await h.workspace.write('cv.md', evidence[0].quote);
    await check(true);
    await h.bank.add({ ...entry, verifiedAt: null });
    await check(false);
    await h.bank.add(entry);
    await h.workspace.mutate(state => { state.contextPrefs = { excludedSources: ['cv'] }; });
    await check(false);
  } finally { await h.close(); }
});

test('withProvenance blocks forged factual upgrades while preserving explicit assertion downgrades', () => {
  assert.equal(withProvenance({ evidence: [{ sourceId: 'candidate-answer', quote: 'Typed by the candidate.' }], sourceKind: 'factual' }).sourceKind, 'assertion');
  assert.equal(withProvenance({ evidence: [{ sourceId: 'cv', quote: 'Designed and tested a lightweight chassis' }], sourceKind: 'assertion' }).sourceKind, 'assertion');
});

// ── Corruption, locking, verification and scoped keys ─────────────────────────
test('a malformed answer bank fails closed: writes refuse it and the file is never overwritten', async () => {
  const h = await bank();
  try {
    for (const damaged of ['answers: [unclosed', 'answers: "not a list"', '- just\n- a list\n']) {
      await h.workspace.write(ANSWER_BANK_FILE, damaged);
      await assert.rejects(h.bank.add({ question: 'Why this role?', answer: 'Because.', evidence }), /could not be read/);
      await assert.rejects(h.bank.remove('answer-x'), /could not be read/);
      // Reads fail too: an empty result would let an import or export treat the bank
      // as empty and remove the candidate's file.
      await assert.rejects(h.bank.load(), error => error.code === 'answer_bank_unreadable');
      assert.equal(await h.workspace.read(ANSWER_BANK_FILE), damaged, 'the candidate’s file is untouched');
    }
  } finally { await h.close(); }
});

test('concurrent saves are serialized, and job-scoped answers to one question are kept per role', async () => {
  const h = await bank();
  try {
    await Promise.all(Array.from({ length: 6 }, (_, i) => h.bank.add({ question: `Question number ${i}`, answer: `Answer ${i}.`, evidence })));
    assert.equal((await h.bank.load()).length, 6, 'no save lost another');
    const a = await h.bank.add({ question: 'Why this company?', answer: 'For role A.', evidence, scope: { jobs: ['job-a'] } });
    const b = await h.bank.add({ question: 'Why this company?', answer: 'For role B.', evidence, scope: { jobs: ['job-b'] } });
    const g = await h.bank.add({ question: 'Why this company?', answer: 'Anywhere.', evidence, scope: 'global' });
    assert.equal(new Set([a.id, b.id, g.id]).size, 3);
    await h.workspace.write('cv.md', 'Ops. I introduced a written handoff checklist for the night shift.\n');
    const answers = await h.bank.load();
    assert.equal(answers.filter(item => item.question === 'Why this company?').length, 3);
    assert.equal(AnswerBank.match(answers, { label: 'Why this company?', job: { id: 'job-a' } }).answer, 'For role A.', 'the role’s own answer wins');
    assert.equal(AnswerBank.match(answers, { label: 'Why this company?', job: { id: 'job-b' } }).answer, 'For role B.');
    assert.equal(AnswerBank.match(answers, { label: 'Why this company?', job: { id: 'job-c' } }).answer, 'Anywhere.');
    // Re-saving the same (question, scope) replaces only that entry.
    await h.bank.add({ question: 'Why this company?', answer: 'For role A, revised.', evidence, scope: { jobs: ['job-a'] } });
    assert.deepEqual((await h.bank.load()).filter(item => item.question === 'Why this company?').map(item => item.answer).sort(), ['Anywhere.', 'For role A, revised.', 'For role B.']);
  } finally { await h.close(); }
});

test('form fill, packets and question suppression all require verification and a quote still in the sources', async () => {
  const { settledQuestion } = await import('../plainhand/memory-checks.mjs');
  const h = await bank();
  try {
    await h.workspace.write('cv.md', 'Ops. I introduced a written handoff checklist for the night shift.\n');
    await h.bank.add({ question: 'Describe an improvement you made', answer: 'Checklist.', evidence });
    await h.bank.add({ question: 'Describe a recent edit', answer: 'Edited.', evidence, verifiedAt: null });
    let answers = await h.bank.load();
    const field = label => suggestFormAnswers([{ key: 'q', label, type: 'text' }], {}, { answers: [] }, { bank: answers });
    assert.equal(field('Describe an improvement you made').q, 'Checklist.');
    assert.equal(field('Describe a recent edit').q, undefined, 'an edited, unverified answer never fills a form');
    assert.equal(settledQuestion('Describe a recent edit', { bank: answers }), null, 'nor suppresses a question');
    assert.equal(AnswerBank.reuse(answers, { label: 'Describe a recent edit', sources: [{ id: 'cv', text: 'I introduced a written handoff checklist' }] }).reason, 'not verified since it was edited');
    // The quote leaves the resume: no path reuses the answer any more.
    await h.workspace.write('cv.md', 'Ops. Nothing about checklists now.\n');
    answers = await h.bank.load();
    assert.equal(field('Describe an improvement you made').q, undefined);
    assert.equal(settledQuestion('Describe an improvement you made', { bank: answers }), null);
    assert.equal(AnswerBank.reuse(answers, { label: 'Describe an improvement you made', sources: [{ id: 'cv', text: 'Nothing here.' }] }).reason, 'quote is not in the current sources');
    // Typed answers (assertions) have no source to check but still need verification.
    const typed = { id: 't', question: 'Preferred start date', answer: 'June.', evidence: [{ sourceId: 'candidate-answer', quote: 'June please, thanks' }], scope: 'global', verifiedAt: '2026-11-01' };
    assert.equal(AnswerBank.match([typed], { label: 'Preferred start date' }).answer, 'June.');
    assert.equal(AnswerBank.match([{ ...typed, verifiedAt: null }], { label: 'Preferred start date' }), null);
  } finally { await h.close(); }
});
