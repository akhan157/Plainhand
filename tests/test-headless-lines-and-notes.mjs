// Regression tests for the master/packet bugs a second new-user audit found: lines with no
// employer printed under the last employer; the completeness card flagged a reworded
// interview result; packet notes contradicted the packet and leaked reviewer chatter; the
// interview asked about the same period twice; Home counted setup steps its own way.
// Fictional people, employers and numbers only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createPlainhand } from '../plainhand-server.mjs';
import { digest } from '../plainhand/store.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { PACKET_INSTRUCTION, REVIEW_INSTRUCTION, STANDARD_INSTRUCTION, INTERVIEW_INSTRUCTION } from '../plainhand/agents.mjs';
import { HUMANIZE_INSTRUCTION } from '../plainhand/humanize.mjs';
import { groupEntries, renderResumeHtml, DEFAULT_FORMAT } from '../plainhand/resume-format.mjs';
import { displayResume, highlightEntries } from '../plainhand/web/ui/resume-layout.mjs';
import { bindUnheadedLines, verifiedPlacements } from '../plainhand/line-binding.mjs';
import { placeCareerBreaks } from '../plainhand/career-break.mjs';
import { masterCompleteness } from '../plainhand/master-completeness.mjs';
import { reconcileNotes, isSelfCorrection } from '../plainhand/packet-notes.mjs';
import { answeredTopics, questionBlock, repeatsAnswered } from '../plainhand/profile-coverage.mjs';
import { setupChecklist, profileProgress } from '../plainhand/web/ui/profile-progress.mjs';

const CEDAR = { org: 'Cedar Ridge Freight', title: 'Account Lead', location: '', dates: 'Mar 2022 to Jun 2025' };
const HARBOR = { org: 'Lantern Savings', title: 'Teller', location: '', dates: 'Jun 2017 to Jul 2019' };
const row = (heading, text, extra = {}) => ({ section: 'EXPERIENCE', heading, text, ...extra });
const STORY = 'Won back a regional clinic-supply client that had sent a non-renewal notice after a billing error, through weekly calls and a fix plan.';
const OWNER = 'Owned the customer relationship and renewal readiness; Sales Operations owned contracts and pricing.';

// ── A. lines with no employer are never shown under an employer ──────────────────────────────

test('A: a line with no employer prints in its own group after every employer, in the preview data and the PDF html', () => {
  const resume = [
    row(CEDAR, 'Managed 40 accounts.'),
    row(HARBOR, 'Handled 55 calls a day.'),
    row(HARBOR, 'Earned 4.7/5 CSAT in 2018.'),
    row(null, STORY),
    row(null, OWNER),
    { section: 'EDUCATION', heading: null, text: 'B.A. History, Example State University, 2017.' },
  ];
  // The stored resume is not changed: the lines stay unheaded.
  assert.equal(resume[3].heading, null);
  const shown = displayResume(resume);
  assert.deepEqual(shown.filter(entry => entry.heading?.title === 'Selected highlights').map(entry => entry.text), [STORY, OWNER]);
  assert.equal(resume.filter(entry => entry.heading?.title === 'Selected highlights').length, 0);

  const [experience] = groupEntries(resume);
  const labels = experience.blocks.map(block => block.heading?.org || block.heading?.title);
  assert.deepEqual(labels, ['Cedar Ridge Freight', 'Lantern Savings', 'Selected highlights']);
  assert.deepEqual(experience.blocks[1].lines, ['Handled 55 calls a day.', 'Earned 4.7/5 CSAT in 2018.'], 'the last employer keeps only its own lines');
  assert.deepEqual(experience.blocks[2].lines, [STORY, OWNER]);

  const html = renderResumeHtml(DEFAULT_FORMAT, { name: 'Pat Example' }, { resume });
  assert.ok(html.indexOf('Selected highlights') > html.indexOf('Earned 4.7/5 CSAT'), 'the group starts after the last employer’s bullets');
  assert.ok(html.indexOf('weekly calls and a fix plan') > html.indexOf('Selected highlights'));
  assert.ok(html.indexOf('EDUCATION') > html.indexOf('renewal readiness'), 'the next section follows the group');
});

test('A: an unheaded line in an Experience section with no employer at all, and in other sections, is left alone', () => {
  assert.equal(highlightEntries([row(null, 'A line.'), row(null, 'Another.')]).size, 0);
  const skills = [{ section: 'SKILLS', heading: null, text: 'Excel' }, row(CEDAR, 'Managed 40 accounts.')];
  assert.equal(highlightEntries(skills).size, 0);
  assert.deepEqual(displayResume(skills), skills);
});

test('A: a line the interview ties to one employer is bound to it, with its citation; anything unclear stays unheaded', () => {
  const conversation = [
    { role: 'assistant', text: 'Thanks.\n\nBeyond the dashboards, what operational work did you own at Cedar Ridge Freight?' },
    { role: 'user', text: STORY },
    { role: 'assistant', text: 'Thanks.\n\nAnything else worth saying?' },
    { role: 'user', text: OWNER },
    { role: 'assistant', text: 'What did you do in July 2018?' },
    { role: 'user', text: 'In July 2018 I trained two new tellers on the deposit desk.' },
    { role: 'user', text: 'At Cedar Ridge Freight and at Lantern Savings I kept a weekly customer log.' },
    { role: 'user', text: 'At Lantern I counted the vault drawers every Friday.' },
  ];
  const cited = (quote, extra = {}) => ({ evidence: [{ sourceId: 'interview', quote }], ...extra });
  const resume = [
    row(CEDAR, 'Managed 40 accounts.', cited('Managed 40 accounts')),
    row(HARBOR, 'Handled 55 calls a day.', cited('Handled 55 calls a day')),
    row(null, STORY, cited(STORY)),
    row(null, OWNER, cited(OWNER)),
    row(null, 'Trained two new tellers on the deposit desk.', cited('I trained two new tellers on the deposit desk')),
    row(null, 'Kept a weekly customer log.', cited('I kept a weekly customer log')),
    row(null, 'Career break for family care, 2025 to 2026.', cited('Career break')),
    row(null, 'Counted the vault drawers every Friday.', cited('I counted the vault drawers every Friday')),
  ];
  const bound = bindUnheadedLines(resume, conversation);
  // The question this answer replies to is about Cedar Ridge Freight.
  assert.deepEqual(bound[2].heading, CEDAR);
  assert.equal(bound[2].evidence[0].quote, STORY, 'the citation travels with the line');
  // No employer named in the answer or the question, and no dates: unclear, so unheaded.
  assert.equal(bound[3].heading, null);
  // Every date in the answer (July 2018) falls inside one role.
  assert.deepEqual(bound[4].heading, HARBOR);
  // The answer names two employers: unclear.
  assert.equal(bound[5].heading, null);
  // A career break is never bound to a job.
  assert.equal(bound[6].heading, null);
  assert.equal(resume[2].heading, null, 'the input is not mutated');
  // People use the short name ("At Lantern"): it names the employer when no other starts with it.
  assert.deepEqual(bound[7].heading, HARBOR);
  const verified = verifiedPlacements(bound, conversation);
  assert.deepEqual(verified.map(item => item.employer), ['Cedar Ridge Freight', 'Lantern Savings', 'Lantern Savings']);
  assert.match(verified[0].because, /question this answer replies to/);
  // A line the model itself placed is verified by the same rules, or by the approved master.
  const placedByModel = [row(CEDAR, 'Managed 40 accounts.', cited('Managed 40 accounts')), row(CEDAR, OWNER, cited(OWNER))];
  assert.deepEqual(verifiedPlacements(placedByModel, conversation).map(item => item.quote), [], 'nothing ties that answer to Cedar Ridge Freight');
  const viaMaster = verifiedPlacements(placedByModel, conversation, [row(CEDAR, OWNER)]);
  assert.equal(viaMaster.length, 1);
  assert.match(viaMaster[0].because, /approved this line under that employer in their master resume/);
});

test('A: a career break is a dated Experience entry in date order; without dates it is left out', () => {
  const resume = [row(null, 'Career break for family care, Jul 2025 to Nov 2025.'), row(CEDAR, 'Managed 40 accounts.')];
  const placed = placeCareerBreaks(resume);
  assert.deepEqual(placed.resume[0].heading, { org: '', title: 'Career break', location: '', dates: 'Jul 2025 to Nov 2025' });
  // A break still going is dated from where it began (v1.2.1 audit).
  const ongoing = placeCareerBreaks([row(null, 'Career break for family care and certification after June 2025; job searching since November.'), row(CEDAR, 'Managed 40 accounts.')]);
  assert.equal(ongoing.resume[0].heading.dates, 'July 2025 to Present');
  assert.equal(ongoing.dropped.length, 0);
  const undated = placeCareerBreaks([row(null, 'Career break for family care; job searching since November.'), row(CEDAR, 'Managed 40 accounts.')]);
  assert.equal(undated.resume.length, 1);
  assert.equal(undated.dropped.length, 1);
});

// ── master and packet, end to end ───────────────────────────────────────────────────────────

const CV = `Cedar Ridge Freight — Account Lead — Mar 2022 to Jun 2025
  • Managed 40 accounts
  • Raised renewals from 82% to 91%
Lantern Savings — Teller — Jun 2017 to Jul 2019
  • Handled 55 calls a day`;
const POSTING = 'Account lead for a growing customer team. Keep renewals healthy and run weekly reviews with customers. '.repeat(4);
const LETTER = 'I managed 40 accounts at Cedar Ridge Freight and raised renewals from 82% to 91%.';
const cv = quote => [{ sourceId: 'cv', quote }];
const said = quote => [{ sourceId: 'interview', quote }];
const CEDAR_ROWS = [
  { section: 'EXPERIENCE', heading: CEDAR, text: 'Managed 40 accounts.', evidence: cv('Managed 40 accounts') },
  { section: 'EXPERIENCE', heading: CEDAR, text: 'Raised renewals from 82% to 91%.', evidence: cv('Raised renewals from 82% to 91%') },
  { section: 'EXPERIENCE', heading: HARBOR, text: 'Handled 55 calls a day.', evidence: cv('Handled 55 calls a day') },
];
const STORY_ROW = { section: 'EXPERIENCE', heading: null, text: STORY, evidence: said(STORY) };
const OWNER_ROW = { section: 'EXPERIENCE', heading: null, text: OWNER, evidence: said(OWNER) };
const BREAK_ROW = { section: 'EXPERIENCE', heading: null, text: 'Career break for family care and certification; job searching since November.', evidence: said('I took time off for family care after June 2025') };
const CONVERSATION = [
  { role: 'user', text: 'I ran 40 accounts at Cedar Ridge Freight and raised renewals from 82% to 91%.', at: '2026-01-01T00:00:00.000Z' },
  { role: 'assistant', kind: 'summary', text: 'Thanks.\n\nBeyond that, what operational work did you own at Cedar Ridge Freight?', at: '2026-01-01T00:01:00.000Z' },
  { role: 'user', text: STORY, at: '2026-01-01T00:02:00.000Z' },
  { role: 'assistant', kind: 'summary', text: 'Thanks.\n\nHow did the split of ownership work?', at: '2026-01-01T00:03:00.000Z' },
  { role: 'user', text: `${OWNER} I took time off for family care after June 2025.`, at: '2026-01-01T00:04:00.000Z' },
];

async function harness({ master = null, packet = null, review = () => ({ passed: true, issues: [] }) } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-headless-'));
  const calls = [];
  const rendered = [];
  const agent = async (id, instruction, data, options) => {
    calls.push({ instruction, data });
    if (instruction === STANDARD_INSTRUCTION && master) return master(data);
    if (instruction === PACKET_INSTRUCTION && packet) return packet(data);
    if (instruction === REVIEW_INSTRUCTION) return review(data);
    if (instruction === HUMANIZE_INSTRUCTION) return { items: data.items.map(item => ({ id: item.id, text: item.text })), remaining: [] };
    return fixtureAgent(id, instruction, data, options);
  };
  const app = await createPlainhand({ root, providers: fixtureProviders, workflowOptions: {
    agent,
    verifier: async () => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: POSTING, checkedAt: new Date().toISOString(), reason: 'Fixture.' }),
    renderer: async (workspace, state, job, finished) => {
      const pdf = `output/test-${job.id}-${rendered.length}.pdf`, cover = `output/test-cover-${job.id}-${rendered.length}.pdf`;
      rendered.push(renderResumeHtml(DEFAULT_FORMAT, state.profile, finished));
      await workspace.write(pdf, `resume ${rendered.length}`); await workspace.write(cover, `letter ${rendered.length}`);
      return { pdf, pdfHash: digest(Buffer.from(`resume ${rendered.length}`)), coverPdf: cover, coverPdfHash: digest(Buffer.from(`letter ${rendered.length}`)), artifacts: [pdf, cover] };
    },
  } });
  const state = await app.workspace.load();
  await app.workspace.saveProfile({ ...state.profile, ...candidate, email: 'pat.example@example.invalid', phone: '555-0100', resume: `${candidate.resume}\n\n${CV}` }, state.revision);
  await app.workspace.mutate(s => { s.provider = 'codex'; s.conversation.push(...CONVERSATION); });
  const ui = (name, input) => app.registry.run(name, input, { actor: 'ui' });
  const settle = async () => { for (let i = 0; i < 8; i++) await app.workflow.queue; };
  const load = () => app.workspace.load();
  const writeMaster = async () => { await ui('tasks.standard', {}); await settle(); const state = await load(); return { state, task: state.tasks.find(task => task.kind === 'standard') }; };
  let n = 0;
  const prepare = async () => {
    n += 1;
    const jobId = (await ui('jobs.add', { company: 'Orchard', title: `Account Lead ${n}`, url: `https://jobs.lever.co/orchard/${n}` })).result.id;
    await ui('tasks.evaluate', { jobId }); await settle();
    await ui('jobs.select', { jobId, selected: true });
    await ui('tasks.prepare', { jobId }); await settle();
    const state = await load();
    return { job: state.jobs.find(item => item.id === jobId), task: state.tasks.find(task => task.kind === 'prepare' && task.jobId === jobId) };
  };
  return { app, ui, settle, load, calls, rendered, writeMaster, prepare, close: async () => { await app.close(); await rm(root, { recursive: true, force: true }); } };
}
const masterOf = rows => () => ({ headline: 'Account Lead', resume: rows, coverLetter: 'I would like to bring my account work to the {role} role at {company}.', suggestions: [] });
const packetOf = (rows, extra = {}) => () => ({ headline: 'Account Lead', resume: rows, coverLetter: LETTER, answers: [], questions: [], suggestions: [], ...extra });

test('A, master: an interview line is bound to its employer, the unclear one prints apart, an undated career break is left out in the document and the notes', async () => {
  const h = await harness({ master: masterOf([...CEDAR_ROWS, structuredClone(STORY_ROW), structuredClone(OWNER_ROW), structuredClone(BREAK_ROW)]) });
  try {
    const { state, task } = await h.writeMaster();
    assert.equal(task.status, 'complete', task.message);
    const resume = state.standard.draft.resume;
    const story = resume.find(item => item.text === STORY);
    assert.deepEqual(story.heading, resume.find(item => item.text === 'Managed 40 accounts.').heading, 'the story sits under the employer the conversation was about');
    assert.deepEqual(story.evidence, said(STORY), 'with its citation');
    assert.equal(resume.findIndex(item => item.text === STORY) < resume.findIndex(item => item.heading?.org === 'Lantern Savings'), true, 'it joined that employer’s block, not the last one');
    assert.equal(resume.find(item => item.text === OWNER).heading, null, 'an unclear line stays unheaded in the data');
    assert.ok(!resume.some(item => /career break/i.test(item.text)), 'an undated career break is not in the document');
    assert.ok(state.standard.draft.suggestions.some(note => /^Left out the career break because it has no dates/.test(note)), 'and the notes say the same');
    const review = h.calls.find(call => call.instruction === REVIEW_INSTRUCTION);
    assert.equal(review.data.interviewBindings.length, 1, 'the reviewer is told which line the app placed, and why');
    assert.equal(review.data.interviewBindings[0].employer, 'Cedar Ridge Freight');
    const shown = groupEntries(resume)[0].blocks.map(block => block.heading?.org || block.heading?.title);
    assert.deepEqual(shown, ['Cedar Ridge Freight', 'Lantern Savings', 'Selected highlights']);
  } finally { await h.close(); }
});

test('A, packet: the PDF html never puts an unheaded line under an employer; the notes match the document', async () => {
  const dated = { ...BREAK_ROW, text: 'Career break for family care, Jul 2025 to Nov 2025.' };
  const notes = [
    'Left out the career break because it has no dates. Add the months or years to your story and prepare again to list it.',
    'The career break line sits at the bottom of Experience, using your approved wording.',
    'The final suggestion says the career break was left out for lack of dates. The resume does include a career-break line, so that suggestion should be disregarded.',
    'Fill these in yourself in the browser: Email, Phone. Your sources don’t give your email, phone.',
    'Left out two master lines to keep the resume to one page: Trained 4 new reps.',
  ];
  const h = await harness({ packet: packetOf([...CEDAR_ROWS, structuredClone(STORY_ROW), structuredClone(OWNER_ROW), dated], { suggestions: notes }), review: () => ({ passed: true, issues: [], notes: ['The advice to change “managed” is mistaken and should be disregarded.'] }) });
  try {
    const { job, task } = await h.prepare();
    assert.equal(task.status, 'complete', task.message);
    const html = h.rendered.at(-1);
    const lanternEnds = html.indexOf('Handled 55 calls a day');
    assert.ok(html.indexOf('Selected highlights') > lanternEnds, 'the group opens after the last employer’s lines');
    assert.ok(html.indexOf('renewal readiness') > html.indexOf('Selected highlights'));
    assert.ok(html.indexOf('weekly calls and a fix plan') < html.indexOf('Lantern Savings'), 'the bound story sits with its own employer, before the last one');
    // The career break is a dated entry in the packet and the notes no longer say it was left out.
    const breakRow = job.packet.resume.find(item => /career break/i.test(item.heading?.title || ''));
    assert.equal(breakRow.heading.dates, 'Jul 2025 to Nov 2025');
    const suggestions = job.packet.suggestions;
    assert.ok(!suggestions.some(note => /career break/i.test(note) && /left out/i.test(note)), suggestions.join('\n'));
    assert.ok(!suggestions.some(note => /bottom of Experience/.test(note)), 'a wrong position claim is dropped: the dated break is the newest entry, so it leads Experience');
    assert.equal(job.packet.resume.filter(item => /Experience/i.test(item.section))[0], breakRow, 'placed in date order, newest first');
    assert.ok(!suggestions.some(note => /disregard|mistaken/.test(note)), 'a reviewer self-correction is not shown');
    assert.ok(!suggestions.some(note => /your email|Email, Phone/.test(note)), 'the profile has an email and phone');
    assert.ok(suggestions.some(note => /Trained 4 new reps/.test(note)), 'a true omission note stays');
  } finally { await h.close(); }
});

test('A, packet: an undated career break that a rewrite brought back is left out of the document and the notes say so', async () => {
  const h = await harness({ packet: packetOf([...CEDAR_ROWS, structuredClone(BREAK_ROW)], { suggestions: [] }) });
  try {
    const { job, task } = await h.prepare();
    assert.equal(task.status, 'complete', task.message);
    assert.ok(!job.packet.resume.some(item => /career break/i.test(item.text)));
    assert.ok(!/career break/i.test(h.rendered.at(-1)));
    assert.ok(job.packet.suggestions.some(note => /^Left out the career break because it has no dates/.test(note)));
  } finally { await h.close(); }
});

test('A, packet: the reviewer is told a placement the candidate approved in the master, so it does not flag it', async () => {
  // The model headed the story itself, and the interview alone does not say which employer it was.
  const placed = { ...structuredClone(OWNER_ROW), heading: CEDAR };
  const h = await harness({ master: masterOf([...CEDAR_ROWS, placed]), packet: packetOf([...CEDAR_ROWS, structuredClone(placed)]) });
  try {
    const { task } = await h.writeMaster();
    assert.equal(task.status, 'complete', task.message);
    const withoutMaster = h.calls.find(call => call.instruction === REVIEW_INSTRUCTION).data.interviewBindings;
    assert.equal(withoutMaster, undefined, 'nothing in the conversation ties it: unverified in the master');
    await h.ui('standard.approve', {});
    const { task: prepared } = await h.prepare();
    assert.equal(prepared.status, 'complete', prepared.message);
    const reviews = h.calls.filter(call => call.instruction === REVIEW_INSTRUCTION);
    const told = reviews.at(-1).data.interviewBindings;
    assert.equal(told.length, 1);
    assert.match(told[0].because, /approved this line under that employer in their master resume/);
  } finally { await h.close(); }
});

// ── B. completeness ─────────────────────────────────────────────────────────────────────────

test('B: an interview sentence reworded into the master is found by its numbers and employer; a number that is not there is still missing', () => {
  const sources = [
    { id: 'cv', text: CV },
    { id: 'interview', text: 'Before that I was a Teller at Lantern Savings from June 2017 to July 2019, about 55 calls a day with a 4.7 out of 5 satisfaction score.' },
  ];
  const master = [
    { section: 'EXPERIENCE', heading: CEDAR, text: 'Managed 40 accounts.' },
    { section: 'EXPERIENCE', heading: CEDAR, text: 'Raised renewals from 82% to 91%.' },
    { section: 'EXPERIENCE', heading: HARBOR, text: 'Handled 55 calls a day.' },
    { section: 'EXPERIENCE', heading: HARBOR, text: 'Earned 4.7/5 CSAT in 2018.' },
  ];
  assert.deepEqual(masterCompleteness(sources, master).missing.map(item => item.text), []);
  const wrong = master.map(entry => ({ ...entry, text: entry.text.replace('4.7', '4.1') }));
  assert.deepEqual(masterCompleteness(sources, wrong).missing.map(item => item.text), [sources[1].text], 'a number the master does not state is flagged');
  const otherEmployer = master.map(entry => ({ ...entry, heading: entry.heading === HARBOR ? CEDAR : entry.heading }));
  assert.equal(masterCompleteness(sources, otherEmployer).missing.length >= 1, true, 'the numbers must sit with the employer the sentence names');
});

// ── C. packet notes ─────────────────────────────────────────────────────────────────────────

const FINAL = {
  resume: [
    { section: 'SUMMARY', heading: null, text: 'Account lead who keeps customers through renewal.' },
    row(CEDAR, 'Managed 40 accounts.'),
    row(HARBOR, 'Handled 55 calls a day.'),
    row({ org: '', title: 'Career break', location: '', dates: 'Jul 2025 - Nov 2025' }, 'Family care and certification.'),
  ],
  coverLetter: 'Hello,\n\nChicago is one of the listed offices, and the posting expects half the month in the local office. I managed 40 accounts at Cedar Ridge Freight.\n\nSincerely, Pat',
  profile: { email: 'pat@example.invalid', phone: '555-0100' },
  corpus: 'The posting lists Atlanta, Chicago and a headquarters as offices.',
};

test('C: notes that contradict the final packet or discuss the review are dropped; true notes stay', () => {
  const kept = reconcileNotes([
    'Left out the career break because it has no dates. Add the months or years to your story and prepare again to list it.',
    'The career break line sits at the top of Experience, using your approved wording.',
    'The career break line sits at the bottom of Experience, using your approved wording.',
    'The advice to change “offices” to the singular is mistaken. The posting lists three offices.',
    'The final suggestion says the career break was left out for lack of dates, so that suggestion should be disregarded.',
    'Left out two master lines to keep the resume to one page: Trained 4 new reps.',
    'Your sources don’t give your email, phone, so fill those in yourself.',
    'Your sources don’t give your LinkedIn address, so add it yourself.',
  ], FINAL);
  assert.deepEqual(kept, [
    'The career break line sits at the bottom of Experience, using your approved wording.',
    'Left out two master lines to keep the resume to one page: Trained 4 new reps.',
    'Your sources don’t give your LinkedIn address, so add it yourself.',
  ]);
  for (const text of ['That suggestion should be disregarded.', 'The advice about offices is mistaken.', 'The previous note was wrong.']) assert.equal(isSelfCorrection(text), true, text);
  assert.equal(isSelfCorrection('The posting asks for 4+ years of enterprise accounts; your largest was mid-market.'), false);
});

test('C: two notes about one sentence become one, and a note about a sentence the packet no longer has is dropped', () => {
  const sentence = 'Chicago is one of the listed offices, and the posting expects half the month in the local office.';
  const kept = reconcileNotes([
    `Check the cover-letter sentence “${sentence}”: it says “offices” where your sources say “office”.`,
    `Check the wording in the cover letter: “${sentence}”. Some readers may take “half the month” as a firm commitment.`,
    'Check the cover-letter sentence “I led a team of nine account managers through the renewal season.”: it says “led” where your sources say “helped”.',
  ], FINAL);
  assert.equal(kept.length, 1, 'the first is false (the posting lists several offices) and the third is about a sentence no longer there');
  assert.match(kept[0], /firm commitment/);
  const plain = reconcileNotes([
    `Check the cover-letter sentence “${sentence}”: it reads as a promise about hours.`,
    `Check the wording in the cover letter: “${sentence}”. It may read as plural.`,
  ], { ...FINAL, corpus: '' });
  assert.equal(plain.length, 1, 'one note per sentence');
  assert.match(plain[0], /promise about hours/);
});

// ── G. the interview does not ask about the same period twice ───────────────────────────────

const Q3 = 'Thanks, that is a strong save story even without a contract value.\n\nBetween November 2025, when you started searching properly, and now, have you done anything you’d want included, such as contract or freelance work, volunteering, courses or tool projects? Or has it been job searching only?';
const Q4 = 'Thanks for being specific about your limits.\n\nYour search started in November 2025, and it’s now December 2026. During that time, have you done any contract, freelance, volunteer or coursework you’d want listed, or should the whole period through today read as an active job search?';

test('G: a reworded question about an answered period is the same question; a different one is not', () => {
  const history = [{ role: 'assistant', text: Q3 }, { role: 'user', text: 'Job searching only, nothing to add.' }];
  const answered = answeredTopics(history);
  assert.equal(answered.length, 1);
  assert.match(answered[0], /Between November 2025/, 'the whole question block is kept, not only its last sentence');
  assert.equal(repeatsAnswered(questionBlock(Q4), answered), true);
  assert.equal(repeatsAnswered('What did you do between November 2025 and now: any contract work, volunteering or courses?', answered), true);
  for (const different of ['Which tools did you use day to day at Cedar Ridge Freight?', 'Why did you leave Cedar Ridge Freight in June 2025?', 'Do you hold any certifications?']) {
    assert.equal(repeatsAnswered(different, answered), false, different);
  }
});

test('G: the interview task repairs a repeated question once, and drops it if the model repeats again', async () => {
  const replies = [];
  const make = async script => {
    const root = await mkdtemp(path.join(tmpdir(), 'plainhand-interview-'));
    const calls = [];
    const agent = async (id, instruction, data, options) => {
      if (instruction !== INTERVIEW_INSTRUCTION) return fixtureAgent(id, instruction, data, options);
      calls.push(data);
      return script(calls.length);
    };
    const app = await createPlainhand({ root, providers: fixtureProviders, workflowOptions: { agent } });
    const state = await app.workspace.load();
    await app.workspace.saveProfile({ ...state.profile, ...candidate }, state.revision);
    await app.workspace.mutate(s => {
      s.provider = 'codex';
      s.conversation.push({ role: 'user', text: 'I ran 40 accounts at Cedar Ridge Freight.' }, { role: 'assistant', kind: 'summary', text: Q3 }, { role: 'user', text: 'Job searching only, nothing to add.' });
    });
    await app.registry.run('tasks.interview', {}, { actor: 'ui' });
    for (let i = 0; i < 8; i++) await app.workflow.queue;
    return { calls, state: await app.workspace.load(), close: async () => { await app.close(); await rm(root, { recursive: true, force: true }); } };
  };
  const reply = question => ({ summary: 'Thanks.', strengths: ['Account work'], voice: 'Plain.', questions: [question], sampleAnswer: 'I ran accounts.', gaps: [] });
  const repeated = 'During that time since November 2025, have you done any contract, freelance, volunteer or coursework you’d want listed, or has it been job searching only?';
  const fresh = 'Which tools did you use every day at Cedar Ridge Freight?';

  const repaired = await make(call => reply(call === 1 ? repeated : fresh));
  try {
    assert.equal(repaired.calls.length, 2, 'one repair');
    assert.ok(repaired.calls[0].askedBefore.length >= 1, 'the model is told what was already answered');
    assert.match(repaired.calls[1].repair, /already answered/);
    assert.match(repaired.state.conversation.at(-1).text, /Which tools did you use/);
  } finally { await repaired.close(); }

  const stubborn = await make(() => reply(repeated));
  try {
    assert.equal(stubborn.calls.length, 2, 'never more than one repair');
    assert.doesNotMatch(stubborn.state.conversation.at(-1).text, /contract, freelance/, 'the repeated question is not asked a third time');
  } finally { await stubborn.close(); }
  replies.length = 0;
});

// ── H. one count ────────────────────────────────────────────────────────────────────────────

test('H: Home counts the profile steps from the same list as the Profile page', () => {
  const story = text => ({ role: 'user', text });
  const state = {
    provider: 'codex', profile: { name: 'Pat Example', resume: 'A resume', location: 'Chicago, IL', roles: 'Account Manager' },
    conversation: [story('I built the renewal dashboard and cut churn by 12% in 2023.'), story('I trained six new hires on the renewal process and owned their handoffs.'), story('I wrote the escalation guide and ran the weekly customer review for two years.')],
    resumeFormat: { page: 'letter' }, understanding: { approved: true }, standardStatus: 'approved', jobs: [],
  };
  const home = setupChecklist(state);
  const profile = profileProgress(state);
  assert.equal(profile.filter(step => step.done).length, 5, 'Profile and the side card say 5 of 5');
  assert.equal(home.profileDone, 5);
  assert.equal(home.profileTotal, 5);
  assert.deepEqual([home.aroundDone, home.aroundTotal], [1, 2], 'connecting and adding a role are counted on their own');
  assert.equal(home.needed, true, 'no role yet: the list stays');
  assert.equal(setupChecklist({ ...state, jobs: [{}] }).needed, false);
  // Missing location/roles keeps local basics incomplete while hosted preserves name+resume.
  const missingPrefs = { ...state, profile: { name: 'Pat Example', resume: 'A resume' }, jobs: [{}] };
  assert.equal(setupChecklist(missingPrefs).profileDone, 4);
  assert.equal(setupChecklist(missingPrefs).needed, true);
  assert.equal(setupChecklist({ ...missingPrefs, cloud: true }).profileDone, 5);
  // The format step is optional: skipping it counts, and never holds the list open.
  const noFormat = { ...state, resumeFormat: null, jobs: [{}] };
  assert.equal(setupChecklist(noFormat).needed, false);
  assert.equal(setupChecklist(noFormat).profileDone, 4);
  assert.equal(setupChecklist(noFormat, { skipFormat: true }).profileDone, 5);
});
