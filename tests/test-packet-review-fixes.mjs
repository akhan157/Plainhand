// Regression tests for the application-packet fixes found by a new-user audit:
// false factual-review alarms, per-role context, notes that match the packet, "Use
// suggested wording", and the career-break line. Fictional people, employers and numbers only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createPlainhand } from '../plainhand-server.mjs';
import { digest } from '../plainhand/store.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { PACKET_INSTRUCTION, REVIEW_INSTRUCTION } from '../plainhand/agents.mjs';
import { HUMANIZE_INSTRUCTION } from '../plainhand/humanize.mjs';
import { gradePacket, blockingFindings, numbersIn, numberOccurrences } from '../plainhand/claim-calibration.mjs';
import { splitReviewIssues, isSoftIssue, wordingNote, cleanNotes, failureMessage, problemOf, describeIssue } from '../plainhand/packet-notes.mjs';
import { placeCareerBreaks, breakParts } from '../plainhand/career-break.mjs';
import { guardSuggestions, dropSharedTitleIssues, packetIsStale } from '../plainhand/workflow.mjs';
import { headingLinkedToEvidence } from '../plainhand/resume-format.mjs';

const SOURCES = [{ id: 'cv', text: 'Rivermark Logistics — Account Lead — Mar 2022 to Jun 2025\n  • Managed 62 accounts\n  • Raised renewals from 88% to 94%\n' }];
const grade = (coverLetter, jobText, resume = []) => gradePacket({ resume, answers: [], coverLetter }, SOURCES, [], null, { jobText });
const unsupported = graded => blockingFindings(graded).map(item => item.reason);

// ── 1. false alarms ──────────────────────────────────────────────────────────

test('a ratio from the posting such as 1:many is a shape, never a number the candidate claims', () => {
  const job = 'You will design and deploy scalable 1:many solutions for a broad customer base.';
  const graded = grade('Your posting says this role will design and deploy scalable 1:many solutions for your broad customer base.', job);
  assert.deepEqual(unsupported(graded), []);
  assert.deepEqual(numbersIn('A 3:1 ratio and 24 accounts'), ['24']);
  assert.deepEqual(numberOccurrences('1:many').map(item => item.value), []);
  // A plain number in the same letter is still checked.
  assert.equal(blockingFindings(grade('I ran 1:many programs and cut churn by 40%.', job)).length, 1);
});

test('a number the posting states about the job is not the candidate’s claim; the candidate’s own numbers still are', () => {
  const job = 'The role expects at least 50% of each month in the office or with customers. You will manage 25 engineers.';
  assert.deepEqual(unsupported(grade('The posting names Chicago as an office for this role and expects at least 50% of each month in the office or with users.', job)), []);
  assert.deepEqual(unsupported(grade('Your posting expects at least 50% of the month in the office.', job)), []);
  // The candidate claiming a posting number as their own work stays a hard failure.
  assert.equal(blockingFindings(grade('I managed 25 engineers.', job)).length, 1);
  assert.equal(blockingFindings(grade('I led growth of 50%.', job)).length, 1);
  assert.equal(blockingFindings(grade('Led your 25 engineers.', job)).length, 1);
  assert.equal(blockingFindings(grade('The role asks for 25 engineers and I managed 25 of them.', job)).length, 1);
});

test('two titles at one employer above one block of bullets: a bullet is linked to either title', () => {
  const cv = 'Tallgrass Fleet — Implementation Consultant — Jan 2021 to Feb 2022\nTallgrass Fleet — Onboarding Specialist — Aug 2019 to Dec 2020\n  • Led 34 implementations for trucking customers\n\nHarbor Bank — Teller — 2017 to 2019\n  • Handled 60 calls a day\n';
  const quote = 'Led 34 implementations for trucking customers';
  assert.equal(headingLinkedToEvidence({ org: 'Tallgrass Fleet', title: 'Implementation Consultant', dates: 'Jan 2021 to Feb 2022' }, quote, cv), true);
  assert.equal(headingLinkedToEvidence({ org: 'Tallgrass Fleet', title: 'Onboarding Specialist', dates: 'Aug 2019 to Dec 2020' }, quote, cv), true);
  assert.equal(headingLinkedToEvidence({ org: 'Harbor Bank', title: 'Teller', dates: '2017 to 2019' }, quote, cv), false, 'another employer’s heading never links');
  assert.equal(headingLinkedToEvidence({ org: 'Harbor Bank', title: 'Teller', dates: '2017 to 2019' }, 'Handled 60 calls a day', cv), true);
  // A reviewer complaint about exactly that placement is dropped when the source settles it.
  const packet = { resume: [{ heading: { org: 'Tallgrass Fleet', title: 'Implementation Consultant', dates: 'Jan 2021 to Feb 2022' }, text: 'Led 34 implementations.', evidence: [{ sourceId: 'cv', quote }] }] };
  const review = { passed: false, issues: ['resume:0 places "Led 34 implementations" under the Implementation Consultant heading, but the CV never says which role this work happened in.'] };
  const kept = dropSharedTitleIssues(review, packet, [{ id: 'cv', text: cv }]);
  assert.deepEqual(kept.issues, []);
  assert.equal(kept.passed, true);
  const invented = dropSharedTitleIssues({ passed: false, issues: ['resume:0 says Led 34 implementations, but no source states 34.'] }, packet, [{ id: 'cv', text: cv }]);
  assert.equal(invented.issues.length, 1, 'an invented number is not a placement question');
});

test('only an invented fact is hard; wording concerns become notes', () => {
  const plural = 'cover:13 ("One of our hospital-staffing clients had a tax-filing error."): "One of our hospital-staffing clients" implies the candidate had more than one such client, but the interview names a single client.';
  const pairing = 'cover: The letter quotes the posting and follows it with a sentence that presents the candidate’s work as meeting that duty, but the sources show a different audience and scope.';
  const invented = 'resume:3 ("Grew revenue 40%"): 40% is not in any factual source';
  const credential = 'resume:5 lists an AWS certification that no source states.';
  assert.equal(isSoftIssue(plural), true);
  assert.equal(isSoftIssue(pairing), true);
  assert.equal(isSoftIssue(invented), false);
  assert.equal(isSoftIssue(credential), false);
  // Live Harvey packet (2026-12-07): sourced facts set beside the posting's words.
  const equating = 'cover: "You describe a high-volume book of business. Mine at Brightline was 62 accounts in the mid-market, around $4.1M in ARR." presents Dana\'s book as the posting\'s high-volume book. The sources show 62 mid-market accounts, not a high-volume SMB scaled book.';
  assert.equal(isSoftIssue(equating), true);
  assert.equal(isSoftIssue('cover: presents an invented 40-account book as the posting\'s book.'), false, 'an invented fact stays hard');
  assert.equal(isSoftIssue("cover: The sentence 'The people who felt it most were in finance.' adds a detail no source states."), false);
  const split = splitReviewIssues({ issues: [plural, invented, pairing, credential] });
  assert.deepEqual(split.hard, [invented, credential]);
  assert.deepEqual(split.soft, [plural, pairing]);
  // The deterministic number findings that lead the list are always hard, however they read.
  assert.deepEqual(splitReviewIssues({ issues: [plural, pairing] }, 1).hard, [plural]);
  const note = wordingNote(plural);
  assert.match(note, /^Check the wording in the cover letter: “One of our hospital-staffing clients had a tax-filing error\.”/);
  assert.doesNotMatch(note, /INPUT|candidateLine|cited evidence/);
});

test('a failed packet names the sentence and says what to do', () => {
  const problem = problemOf('cover:19 ("I grew the book 40%."): 40% is not in any factual source Remove the number or cite a factual source that states it.');
  assert.deepEqual(problem, { where: 'cover letter', sentence: 'I grew the book 40%.', reason: '40% is not in any factual source' });
  const message = failureMessage([problem], 'Stripe');
  assert.match(message, /issues in the Stripe packet/);
  assert.match(message, /“I grew the book 40%\.”/);
  assert.match(message, /Your answers or corrections/);
  assert.match(message, /prepare again/);
  assert.doesNotMatch(message, /Add missing evidence before retrying/);
  assert.match(failureMessage([]), /named no sentence/);
  assert.deepEqual(describeIssue('resume:2 something'), { where: 'resume line', sentence: null, reason: 'something' });
});

// ── 3. notes match the packet ────────────────────────────────────────────────

test('notes: reviewer chatter and other roles’ text are dropped; a false "added" claim is corrected without garbling', () => {
  const notes = cleanNotes([
    'Fixed from the last review: the summary no longer says "Built".',
    'Scope check (not a factual issue): the cover-letter sentence "Your posting lists Chicago." says "lists" where its cited evidence says "list".',
    'You gave that instruction for the Orchard packet, and it is also the only accurate layout.',
    'The summary leaves out the CV’s “6+ years”. Consider updating the CV summary as well.',
    'The summary leaves out the CV’s “6+ years”. Consider updating the CV summary as well.',
    'Compensation fields were not filled in.',
  ], { company: 'Harbor', otherCompanies: ['Orchard', 'Harbor'] });
  assert.deepEqual(notes, ['The summary leaves out the CV’s “6+ years”. Consider updating the CV summary as well.', 'Compensation fields were not filled in.']);

  const resume = [{ section: 'SKILLS', text: 'Salesforce, Gainsight, Looker' }, { section: 'SUMMARY', text: 'Career break, August to October 2025.' }];
  const fixed = guardSuggestions([
    'Added the Salesforce Certified Associate (2025) under CERTIFICATIONS. The previous packet left it out, and the posting prefers Salesforce experience. It’s listed in your interview.',
    'Added Looker to SKILLS.',
  ], resume, 'Dear team, I use Looker daily.');
  assert.equal(fixed[0], 'Left out: Salesforce Certified Associate (2025).', 'the note no longer claims the certification was added');
  assert.doesNotMatch(fixed[0], /It/);
  assert.equal(fixed[1], 'Added Looker to SKILLS.', 'a true claim is kept');
  assert.deepEqual(guardSuggestions(['No work experience, coursework or GPA section is included.'], resume, ''), ['No work experience, coursework or GPA section is included.'], 'a statement that something is absent is not an inclusion claim');
});

// ── 5. career break ──────────────────────────────────────────────────────────

test('a career break is a dated experience entry wherever the drafter put it', () => {
  assert.deepEqual(breakParts('Career break for family care, August to October 2025; actively job searching since November 2025.'), { dates: 'August to October 2025', reason: 'Family care. Actively job searching since November 2025' });
  assert.equal(breakParts('Managed a career break program.'), null, 'only a sentence that opens with the break is one');
  const loose = text => ({ section: 'SUMMARY', heading: null, text, evidence: [] });
  const placed = placeCareerBreaks([loose('Mid-market customer success manager.'), loose('Career break for family care, August to October 2025; actively job searching since November 2025.'), { section: 'EXPERIENCE', heading: { org: 'Rivermark', title: 'Lead', location: '', dates: '2022 to 2025' }, text: 'Managed 62 accounts.' }]);
  assert.equal(placed.resume.length, 3);
  assert.deepEqual(placed.resume[1].heading, { org: '', title: 'Career break', location: '', dates: 'August to October 2025' });
  assert.equal(placed.resume[1].section, 'EXPERIENCE', 'under Experience, not Summary');
  assert.equal(placed.resume[1].text, 'Family care. Actively job searching since November 2025.');
  assert.equal(placed.resume[0].section, 'SUMMARY');
  // The same line already under Experience with no heading is placed the same way.
  const bare = placeCareerBreaks([{ section: 'EXPERIENCE', heading: null, text: 'Career break for family care, August to October 2025.' }]);
  assert.deepEqual(bare.resume[0].heading, { org: '', title: 'Career break', location: '', dates: 'August to October 2025' });
  // With no dates there is nothing to date it by, so it stays off the resume.
  const undated = placeCareerBreaks([loose('Career break for family care.')]);
  assert.deepEqual(undated.resume, []);
  assert.deepEqual(undated.dropped, ['Career break for family care.']);
});

// ── end to end ───────────────────────────────────────────────────────────────

const CV = `Rivermark Logistics — Account Lead — Mar 2022 to Jun 2025
  • Managed 62 mid-market accounts
  • Raised renewals from 88% to 94%
Harbor Street Bank — Client Service Representative — Jun 2017 to Jul 2019
  • Handled about 60 calls a day`;
const LETTER = 'Your posting asks for at least 50% of each month in the office. I managed 62 mid-market accounts at Rivermark and raised renewals from 88% to 94%.';
const ROW = { section: 'EXPERIENCE', heading: { org: 'Rivermark Logistics', title: 'Account Lead', location: '', dates: 'Mar 2022 to Jun 2025' }, text: 'Managed 62 mid-market accounts.', evidence: [{ sourceId: 'cv', quote: 'Managed 62 mid-market accounts' }] };
const POSTING = 'Account lead for a growing customer team. At least 50% of each month in the office. Scalable 1:many programs. '.repeat(4);

async function harness({ draft, review = () => ({ passed: true, issues: [] }) }) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-packet-fixes-'));
  const calls = [];
  const agent = async (id, instruction, data, options) => {
    calls.push({ instruction, data });
    if (instruction === PACKET_INSTRUCTION) return draft(calls.filter(call => call.instruction === PACKET_INSTRUCTION).length, data);
    if (instruction === REVIEW_INSTRUCTION) return review(calls.filter(call => call.instruction === REVIEW_INSTRUCTION).length, data);
    if (instruction === HUMANIZE_INSTRUCTION) return { items: data.items.map(item => ({ id: item.id, text: item.text })), remaining: [] };
    return fixtureAgent(id, instruction, data, options);
  };
  const rendered = [];
  const app = await createPlainhand({ root, providers: fixtureProviders, workflowOptions: {
    agent,
    verifier: async () => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: POSTING, checkedAt: new Date().toISOString(), reason: 'Fixture.' }),
    renderer: async (workspace, state, job, packet) => {
      const pdf = `output/test-${job.id}-${rendered.length}.pdf`, cover = `output/test-cover-${job.id}-${rendered.length}.pdf`;
      rendered.push(packet.resume.map(item => item.text).join('|'));
      await workspace.write(pdf, `resume ${rendered.length}`); await workspace.write(cover, `letter ${rendered.length}`);
      return { pdf, pdfHash: digest(Buffer.from(`resume ${rendered.length}`)), coverPdf: cover, coverPdfHash: digest(Buffer.from(`letter ${rendered.length}`)), artifacts: [pdf, cover] };
    },
  } });
  const state = await app.workspace.load();
  await app.workspace.saveProfile({ ...state.profile, ...candidate, resume: `${candidate.resume}\n\n${CV}` }, state.revision);
  await app.workspace.mutate(s => { s.provider = 'codex'; });
  const ui = (name, input) => app.registry.run(name, input, { actor: 'ui' });
  const settle = async () => { for (let i = 0; i < 6; i++) await app.workflow.queue; };
  let n = 0;
  const addJob = async company => { n += 1; const jobId = (await ui('jobs.add', { company, title: `Account Lead ${n}`, url: `https://jobs.lever.co/${company.toLowerCase()}/${n}` })).result.id; await ui('tasks.evaluate', { jobId }); await settle(); const evaluated = (await app.workspace.load()).tasks.find(task => task.kind === 'evaluate' && task.jobId === jobId); assert.equal(evaluated.status, 'complete', evaluated.message); await ui('jobs.select', { jobId, selected: true }); return jobId; };
  const prepare = async jobId => { await ui('tasks.prepare', { jobId }); await settle(); const state = await app.workspace.load(); return { job: state.jobs.find(item => item.id === jobId), task: state.tasks.find(task => task.kind === 'prepare' && task.jobId === jobId) }; };
  return { app, ui, settle, addJob, prepare, calls, rendered, load: () => app.workspace.load(), close: async () => { await app.close(); await rm(root, { recursive: true, force: true }); } };
}
const packetFor = (extra = {}) => ({ headline: 'Account Lead', resume: [ROW], coverLetter: LETTER, answers: [], questions: [], suggestions: [], ...extra });

test('a posting number and a ratio in the letter do not fail the packet', async () => {
  const h = await harness({ draft: () => packetFor({ coverLetter: `${LETTER} The posting describes scalable 1:many programs and expects at least 50% of each month in the office.` }) });
  try {
    const jobId = await h.addJob('Orchard');
    const { job, task } = await h.prepare(jobId);
    assert.equal(task.status, 'complete', task.message);
    assert.ok(job.packet);
  } finally { await h.close(); }
});

test('a wording-only reviewer concern passes the packet with a note; an invented fact fails it with the sentence and the options', async () => {
  const soft = 'cover:0 ("I managed 62 mid-market accounts"): the sentence implies more than one client but the sources name a single book of accounts.';
  const wording = await harness({ draft: () => packetFor({ suggestions: ['Fixed from the last review: the summary changed.'] }), review: () => ({ passed: false, issues: [soft] }) });
  try {
    const jobId = await wording.addJob('Orchard');
    const { job, task } = await wording.prepare(jobId);
    assert.equal(task.status, 'complete', task.message);
    assert.equal(job.review.passed, true);
    assert.equal(wording.calls.filter(call => call.instruction === PACKET_INSTRUCTION).length, 1, 'no retry is spent on a wording note');
    assert.ok(job.packet.suggestions.some(note => /^Check the wording in the cover letter/.test(note)), job.packet.suggestions.join('\n'));
    assert.ok(!job.packet.suggestions.some(note => /Fixed from the last review/.test(note)), 'reviewer chatter is not shown');
  } finally { await wording.close(); }

  const hard = 'resume:0 ("Managed 62 mid-market accounts."): the sources never state a 62-account book.';
  const failing = await harness({ draft: () => packetFor(), review: () => ({ passed: false, issues: [hard, soft] }) });
  try {
    const jobId = await failing.addJob('Orchard');
    const { job, task } = await failing.prepare(jobId);
    assert.equal(task.status, 'failed');
    assert.equal(failing.calls.filter(call => call.instruction === PACKET_INSTRUCTION).length, 2, 'one bounded retry');
    assert.match(task.message, /the Orchard packet/);
    assert.match(task.message, /“Managed 62 mid-market accounts\.”/);
    assert.match(task.message, /Your answers or corrections/);
    assert.deepEqual(job.review.problems.map(problem => problem.where), ['resume line']);
    assert.ok(failing.calls.filter(call => call.instruction === PACKET_INSTRUCTION)[1].data.reviewFeedback.includes(soft), 'the retry still hears the wording concern');
  } finally { await failing.close(); }
});

test('a note that claims a certification was added is corrected against the final packet', async () => {
  const h = await harness({ draft: () => packetFor({ suggestions: ['Added the Orbit Certified Associate (2025) under CERTIFICATIONS. The previous packet left it out.'] }) });
  try {
    const jobId = await h.addJob('Orchard');
    const { job, task } = await h.prepare(jobId);
    assert.equal(task.status, 'complete', task.message);
    assert.deepEqual(job.packet.suggestions, ['Left out: Orbit Certified Associate (2025).']);
  } finally { await h.close(); }
});

// ── 2. per-role context ──────────────────────────────────────────────────────

test('answers saved on one role change no other role, and appear in no other role’s prompt', async () => {
  const SECRET = 'My Rivermark bullets cover both of my roles there, listed as one combined period (Orchard instruction).';
  const h = await harness({ draft: () => packetFor() });
  try {
    const orchard = await h.addJob('Orchard');
    const harbor = await h.addJob('Harbor');
    assert.equal((await h.prepare(orchard)).task.status, 'complete');
    assert.equal((await h.prepare(harbor)).task.status, 'complete');
    const before = await h.load();
    const fingerprint = (await h.app.workspace.context(before)).hash;
    await h.ui('jobs.setContext', { jobId: orchard, roleAnswers: SECRET });
    const after = await h.load();
    assert.equal((await h.app.workspace.context(after)).hash, fingerprint, 'the profile fingerprint every role depends on is unchanged');
    assert.equal(after.conversation.length, before.conversation.length, 'nothing is added to the shared interview');
    assert.equal(after.jobs.find(job => job.id === harbor).approvedHash, before.jobs.find(job => job.id === harbor).approvedHash);
    assert.equal(after.jobs.find(job => job.id === harbor).stage, before.jobs.find(job => job.id === harbor).stage, 'the other role keeps its packet as it was');
    assert.equal(packetIsStale(after.jobs.find(job => job.id === harbor), await h.app.workspace.context(after)), false);
    // The role that got the answers needs a new packet, not a new evaluation.
    assert.equal(packetIsStale(after.jobs.find(job => job.id === orchard), await h.app.workspace.context(after)), true);
    h.calls.length = 0;
    await h.ui('tasks.prepare', { jobId: harbor }); await h.settle();
    const harborPrompt = JSON.stringify(h.calls.map(call => call.data.context?.sources || call.data));
    assert.ok(!harborPrompt.includes('Orchard instruction'), 'the other role’s answers never reach this role’s prompt');
    assert.equal((await h.load()).tasks.find(task => task.jobId === harbor).status, 'complete');
    h.calls.length = 0;
    const refreshed = await h.prepare(orchard);
    assert.equal(refreshed.task.status, 'complete', `preparing the role again works without re-evaluating: ${refreshed.task.message}`);
    const orchardPrompt = JSON.stringify(h.calls.filter(call => call.instruction === PACKET_INSTRUCTION).map(call => call.data.context?.sources));
    assert.ok(orchardPrompt.includes('Orchard instruction'), 'the role’s own answers are evidence for its own packet');
    assert.equal(packetIsStale(refreshed.job, await h.app.workspace.context(await h.load())), false);
  } finally { await h.close(); }
});

// ── 4. use suggested wording ─────────────────────────────────────────────────

const SUMMARY = { section: 'SUMMARY', heading: null, text: 'Account lead who keeps customers through renewal.', evidence: [{ sourceId: 'cv', quote: 'Raised renewals from 88% to 94%' }] };
const undersold = (suggestion, id = 'resume:0') => ({ id, claim: SUMMARY.text, rating: 'undersold', kind: 'numbers', reason: 'Leaves out the renewal result.', suggestion });

test('"Use suggested wording" rewrites the sentence in the packet, rebuilds the documents and clears the approval', async () => {
  const better = 'Account lead who raised renewals from 88% to 94%.';
  const h = await harness({ draft: () => packetFor({ resume: [SUMMARY, ROW] }), review: () => ({ passed: true, issues: [], calibration: [undersold(better)] }) });
  try {
    const jobId = await h.addJob('Orchard');
    const { job } = await h.prepare(jobId);
    assert.equal(job.calibration.claims[0].rating, 'undersold');
    await h.ui('packet.approve', { jobId });
    const approved = (await h.load()).jobs.find(item => item.id === jobId);
    assert.ok(approved.approvedHash);
    const renders = h.rendered.length;

    const { result } = await h.ui('calibration.decide', { jobId, claimId: 'resume:0', decision: 'use-suggestion' });
    assert.equal(result.applied, true);
    const state = await h.load();
    const changed = state.jobs.find(item => item.id === jobId);
    assert.equal(changed.packet.resume[0].text, better, 'the packet carries the wording');
    assert.equal(h.rendered.length, renders + 1, 'the documents were rebuilt');
    assert.match(h.rendered.at(-1), /raised renewals from 88% to 94%/);
    assert.notEqual(changed.pdf, approved.pdf);
    assert.equal(changed.approvedHash, null, 'the packet being read is no longer the approved one');
    assert.equal(changed.calibration.claims[0].rating, 'balanced', 'the claim leaves the "you can say more" list');
    assert.equal(changed.calibration.counts.undersold, 0);
    assert.equal(state.claimLine.decisions.find(item => item.claimId === 'resume:0').decision, 'use-suggestion', 'the decision is recorded');
    assert.ok(state.events[0].text.includes('Used the suggested wording'));
    // The packet can be approved again as it now stands.
    await h.ui('packet.approve', { jobId });
    assert.ok((await h.load()).jobs.find(item => item.id === jobId).approvedHash);
  } finally { await h.close(); }
});

test('suggested wording that states a number no source gives is refused and changes nothing', async () => {
  const h = await harness({ draft: () => packetFor({ resume: [SUMMARY, ROW] }), review: () => ({ passed: true, issues: [], calibration: [undersold('Account lead with 12 years of renewals work.')] }) });
  try {
    const jobId = await h.addJob('Orchard');
    const { job } = await h.prepare(jobId);
    const renders = h.rendered.length;
    await assert.rejects(h.ui('calibration.decide', { jobId, claimId: 'resume:0', decision: 'use-suggestion' }), /12/);
    const after = (await h.load()).jobs.find(item => item.id === jobId);
    assert.equal(after.packet.resume[0].text, job.packet.resume[0].text);
    assert.equal(h.rendered.length, renders);
    assert.equal((await h.load()).claimLine.decisions.length, 0, 'no choice is recorded for a rewrite that was not applied');
  } finally { await h.close(); }
});
