// Audit 2 (2026-12): form-filling messages and fields, interview repetition, one
// profile progress count, Add a job from a link, and the role sheet on navigation.
// All data is fictional.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { ApplicationBrowser, defaultFieldAnswers, residenceCountry, schoolFromResume } from '../plainhand/jobs.mjs';
import { presubmitCheck, indistinctChoices } from '../plainhand/presubmit.mjs';
import { describesExperience, storyReplies, profileProgress, progressChecks } from '../plainhand/web/ui/profile-progress.mjs';
import { answeredQuestions, repeatsAnswered, profileCoverage } from '../plainhand/profile-coverage.mjs';
import { profileStrength } from '../plainhand/profile-strength.mjs';
import { lookupPosting, splitPageTitle, companyFromSlug, postingKey } from '../plainhand/posting-lookup.mjs';
import { clipWords, panelAfterNavigation } from '../plainhand/web/ui/view-rules.mjs';

const fixture = name => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const dana = { name: 'Dana Whitfield', email: 'dana.whitfield@example.com', phone: '(312) 555-0147', location: 'Chicago, IL', links: '', resume: 'EDUCATION\nExample State University — B.A. Communication, 2015\n' };

async function openFixture(url, pages) {
  const runtime = new ApplicationBrowser({ launch: async options => {
    const browser = await chromium.launch(options);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async contextOptions => {
      const context = await newContext(contextOptions);
      const newPage = context.newPage.bind(context);
      context.newPage = async () => {
        const page = await newPage();
        await page.route('**/*', route => {
          const request = route.request();
          const body = request.method() === 'GET' && Object.entries(pages).find(([prefix]) => request.url().startsWith(prefix))?.[1];
          return body ? route.fulfill({ contentType: 'text/html; charset=utf-8', body }) : route.abort();
        });
        return page;
      };
      return context;
    };
    return browser;
  } });
  const job = { id: 'fixture', url };
  return { runtime, job, fields: await runtime.open(job, true) };
}

test('Ashby: radios that cannot be told apart are the candidate’s, in plain words, and the full name fills', async () => {
  const { runtime, job, fields } = await openFixture('https://jobs.ashbyhq.com/synthetic/00000000-0000-4000-8000-000000000000/application', {
    'https://jobs.ashbyhq.com/': await fixture('ashby-application-2026-12.html'),
  });
  try {
    const radios = fields.filter(field => field.type === 'radio');
    assert.ok(radios.length >= 2);
    for (const radio of radios) assert.equal(indistinctChoices(radio), true, 'Ashby radios all carry the value "on".');
    const answers = defaultFieldAnswers(fields, dana);
    assert.equal(answers[fields.find(f => f.label === 'Legal First and Last Name').key], 'Dana Whitfield', 'The whole name fills, not only the last name.');
    const check = presubmitCheck({ fields, answers, profile: dana });
    const item = check.items.find(entry => entry.key === radios.find(r => !/sponsorship/i.test(r.label)).key);
    assert.equal(item.status, 'flagged');
    assert.match(item.text, /Choose one of these yourself; Plainhand can’t tell the options apart/);
    for (const entry of check.items) assert.doesNotMatch(entry.text || '', /form value|'on'/i, entry.label);
    assert.equal(await runtime.fill(job, answers, null).then(r => r.formChanged), false);
  } finally { await runtime.closeAll(); }
});

test('name fields: a lone Name, Full name and Legal name get the whole name; Preferred stays hers', () => {
  const fields = ['Name', 'Full name *', 'Legal name', 'Your name', 'Preferred name'].map((label, i) => ({ key: String(i), label, type: 'text' }));
  const answers = defaultFieldAnswers(fields, dana);
  assert.deepEqual(fields.map(f => answers[f.key]), ['Dana Whitfield', 'Dana Whitfield', 'Dana Whitfield', 'Dana Whitfield', undefined]);
});

test('country of residence and school come from the profile; where you may work does not', () => {
  const field = (label, extra = {}) => ({ key: label, label, type: 'combobox', ...extra });
  const fields = [field('Please select the country where you currently reside.'), field('Country of residence'), field('Which country are you authorized to work in?'), field('Country where you were born'), field('School'), field('University or school attended')];
  const answers = defaultFieldAnswers(fields, dana);
  assert.equal(answers['Please select the country where you currently reside.'], 'United States');
  assert.equal(answers['Country of residence'], 'United States');
  assert.equal(answers['Which country are you authorized to work in?'], undefined);
  assert.equal(answers['Country where you were born'], undefined);
  assert.equal(answers.School, 'Example State University');
  assert.equal(answers['University or school attended'], 'Example State University');
  assert.equal(defaultFieldAnswers([field('Country where you currently reside')], { ...dana, location: 'Berlin, DE', phone: '+49 30 1234567' })['Country where you currently reside'], undefined);
  // A listed choice gets the option's own value.
  assert.equal(residenceCountry(dana, { options: [{ value: '1', label: 'Canada' }, { value: '2', label: 'United States of America' }] }), '2');
  assert.equal(residenceCountry(dana, { options: [{ value: 'US', label: 'US' }, { value: 'USA', label: 'USA' }] }), '', 'Two matches are ambiguous.');
});

test('school: one school in the education section, none when there are several', () => {
  assert.equal(schoolFromResume('EXPERIENCE\nAcme Co — Analyst — 2020 to 2022\n\nEDUCATION\nUniversity of Example, Chicago, IL\nB.S. Finance, 2019\n'), 'University of Example');
  assert.equal(schoolFromResume('EDUCATION\nB.A. History, Example College (2015)\n'), 'Example College');
  assert.equal(schoolFromResume('EDUCATION\nExample State University — B.A.\nOther Institute of Technology — M.S.\n'), '');
  assert.equal(schoolFromResume('EXPERIENCE\nExample University Press — Editor\n'), '', 'No education section, no school.');
});

test('preview counts: answers ready to fill are counted, not shown as "0 filled"', () => {
  const fields = [{ key: 'a', label: 'First Name', type: 'text', required: true }, { key: 'b', label: 'LinkedIn', type: 'text', required: true }];
  const preview = presubmitCheck({ fields, answers: { a: 'Dana' }, profile: dana });
  assert.equal(preview.summary.filled, 0);
  assert.equal(preview.summary.planned, 1);
  assert.equal(preview.summary.flagged, 1);
});

test('filling again after an upload relabels the file control is not a changed form', async () => {
  const { runtime, job, fields } = await openFixture('https://careers.synthetic-payments.com/careers/apply/customer-success-manager/1', {
    'https://careers.synthetic-payments.com/': await fixture('greenhouse-embed-host-2026-12.html'),
    'https://job-boards.greenhouse.io/embed/job_app': await fixture('greenhouse-embed-form-2026-12.html'),
  });
  try {
    const answers = defaultFieldAnswers(fields, dana);
    const first = await runtime.fill(job, answers, null);
    assert.equal(first.formChanged, false);
    // Greenhouse shows the attached file's name in place of the control's label.
    const frame = runtime.sessions.get(job.id).page.frames().find(f => f.url().startsWith('https://job-boards.greenhouse.io/'));
    await frame.evaluate(() => { const label = document.querySelector('#upload-label-resume'); if (label) label.textContent = 'resume.pdf'; document.querySelector('label[for="resume"]')?.replaceChildren('resume.pdf'); });
    const second = await runtime.fill(job, answers, null);
    assert.equal(second.formChanged, false);
    // A question that really appears still stops the fill.
    await frame.evaluate(() => { const extra = document.createElement('div'); extra.innerHTML = '<label for="extra">A new question</label><input id="extra" name="extra" type="text">'; document.querySelector('form').append(extra); });
    await assert.rejects(runtime.fill(job, answers, null), /form changed/);
  } finally { await runtime.closeAll(); }
});

test('long questions are cut at a word boundary and keep their full text', () => {
  const question = 'Are you legally authorized to work in the country where this role is located, for any employer? Please answer honestly.';
  assert.equal(clipWords(question, 400), question);
  const cut = clipWords(question, 60);
  assert.ok(cut.endsWith('…'));
  assert.ok(question.startsWith(cut.slice(0, -1)));
  assert.doesNotMatch(cut, /\s…$/);
  assert.equal(question[cut.length - 1], ' ', 'Cut falls on a word boundary.');
});

const story = (text, id) => ({ role: 'user', text, id });
test('story depth counts replies that describe an experience, not "No, nothing else"', () => {
  assert.equal(describesExperience('No, nothing else I can think of, thanks.'), false);
  assert.equal(describesExperience('Yes, that is right, go ahead and continue please.'), false);
  assert.equal(describesExperience("I didn't work during that time, I was caring for family."), false);
  assert.equal(describesExperience('I led renewals for 88 payroll accounts and raised retention to 94 percent.'), true);
  assert.equal(describesExperience('Built the onboarding checklist that cut setup time from nine days to four.'), true);
  const conversation = [
    story('I led renewals for 88 payroll accounts and raised retention to 94 percent.'),
    story('No, nothing else to add on that one.'),
    story('Built the onboarding checklist that cut setup time from nine days to four.'),
    story('No, nothing else I can think of.'),
    story('Nope, that is everything for me today.'),
    story('Not really, I think we covered it all already.'),
  ];
  assert.equal(storyReplies(conversation).length, 2);
  const strength = profileStrength({ profile: { name: 'Dana', resume: 'x' }, conversation, jobs: [] });
  assert.equal(strength.depth.statements, 2);
});

test('one profile count: the side card, Home and Profile read the same steps', () => {
  const partialLocal = { profile: { name: 'Dana Whitfield', resume: 'Resume text', story: '', voice: '' }, conversation: [], resumeFormat: null, understanding: null, standardStatus: 'none' };
  const partialSteps = profileProgress(partialLocal);
  assert.equal(partialSteps.find(s => s.key === 'basics').done, false, 'local basics needs location and target roles before document preparation');
  assert.equal(partialSteps.find(s => s.key === 'basics').hasResume, true);
  assert.deepEqual(partialSteps.find(s => s.key === 'basics').missingPreferences, ['location', 'target roles']);
  assert.equal(profileProgress({ ...partialLocal, cloud: true }).find(s => s.key === 'basics').done, true, 'hosted keeps name + resume requirement');

  const state = { profile: { name: 'Dana Whitfield', resume: 'Resume text', location: 'Boston, MA', roles: 'Customer Success Manager', story: '', voice: '' }, conversation: [
    story('I led renewals for 88 payroll accounts and raised retention to 94 percent.'),
    story('No, nothing else to add on that one, thanks.'),
  ], resumeFormat: { source: 'derived' }, understanding: null, standardStatus: 'none' };
  const steps = profileProgress(state);
  assert.equal(steps.length, 5);
  assert.deepEqual(steps.filter(s => s.done).map(s => s.key), ['basics', 'format']);
  assert.deepEqual(progressChecks(state).map(([done]) => done), steps.map(s => s.done), 'The side card shows exactly the Profile steps.');
  const more = { ...state, conversation: [...state.conversation, story('Trained six new hires on the renewal process in 2023 and owned their handoffs.'), story('Wrote the escalation guide that cut repeat tickets by 30 percent last year.')] };
  assert.equal(profileProgress(more).find(s => s.key === 'story').done, true);
});

test('the interview does not ask again what the candidate already answered', () => {
  const history = [
    { role: 'assistant', text: 'Thanks. What did you do after June 2025?' },
    { role: 'user', text: 'I took a career break to care for family.' },
    { role: 'assistant', text: 'Got it. Which tools did you use day to day?' },
    { role: 'user', text: 'Salesforce and Excel.' },
  ];
  assert.deepEqual(answeredQuestions(history), ['What did you do after June 2025', 'Which tools did you use day to day']);
  assert.equal(repeatsAnswered('And what were you doing after June 2025?', answeredQuestions(history)), true);
  assert.equal(repeatsAnswered('What happened after June 2025, was there any work?', answeredQuestions(history)), true);
  assert.equal(repeatsAnswered('Which certifications do you hold?', answeredQuestions(history)), false);
  assert.equal(repeatsAnswered('What was your title at Brightline Payroll?', answeredQuestions(history)), false);
  const coverage = profileCoverage({ profile: {}, conversation: [] }, history);
  assert.deepEqual(coverage.answeredQuestions, answeredQuestions(history));
});

test('Add a job: Greenhouse, Lever and Ashby links give company, role and location', async () => {
  const seen = [];
  const respond = (map) => async (target) => {
    seen.push(String(target));
    const hit = Object.entries(map).find(([prefix]) => String(target).startsWith(prefix));
    if (!hit) return { ok: false, status: 404, text: async () => '' };
    return { ok: true, status: 200, text: async () => typeof hit[1] === 'string' ? hit[1] : JSON.stringify(hit[1]) };
  };
  const fetch = respond({
    'https://boards-api.greenhouse.io/v1/boards/examplecorp/jobs/4455': { title: 'Customer Success Manager', company_name: 'Example Corp', location: { name: 'Chicago, IL' } },
    'https://api.lever.co/v0/postings/example-labs/0a1b2c3d-1111-2222-3333-444455556666': { text: 'Support Engineer', categories: { location: 'Remote' } },
    'https://api.lever.co/v0/postings/examplelabs/0a1b2c3d-1111-2222-3333-444455556666': { text: 'Support Engineer', categories: { location: 'Remote' } },
    'https://api.ashbyhq.com/posting-api/job-board/exampleinc': { jobs: [{ id: '0a1b2c3d-1111-2222-3333-444455556666', title: 'Mid-Market Account Manager', location: 'Remote' }] },
    'https://boards-api.greenhouse.io/v1/boards/stripe/jobs/1': { title: 'Wrong', id: 2 },
    'https://jobs.ashbyhq.com/example-inc/0a1b2c3d-1111-2222-3333-444455556666': '<html><head><title>Mid-Market Account Manager @ Example Inc</title></head></html>',
  });
  assert.deepEqual(await lookupPosting('https://job-boards.greenhouse.io/examplecorp/jobs/4455?utm_source=x', { fetch }), { company: 'Example Corp', title: 'Customer Success Manager', location: 'Chicago, IL' });
  assert.deepEqual(await lookupPosting('https://stripe.example/careers?gh_jid=1', { fetch }), null, 'a board that answers 404 is not a posting');
  // An employer's own link that names the posting resolves through the ATS public API.
  assert.deepEqual(await lookupPosting('https://careers.examplecorp.com/careers/listing/customer-success-manager/4455?gh_jid=4455', { fetch }), { company: 'Example Corp', title: 'Customer Success Manager', location: 'Chicago, IL' });
  assert.deepEqual(await lookupPosting('https://examplecorp.com/jobs/search?gh_jid=4455&utm_source=x', { fetch }), { company: 'Example Corp', title: 'Customer Success Manager', location: 'Chicago, IL' });
  assert.deepEqual(await lookupPosting('https://jobs.examplelabs.co.uk/role?lever-source=x&id=0a1b2c3d-1111-2222-3333-444455556666', { fetch }), null, 'a Lever id that is not in the path is not read');
  assert.deepEqual(await lookupPosting('https://examplelabs.com/jobs/0a1b2c3d-1111-2222-3333-444455556666?lever-source=site', { fetch }), { company: 'Examplelabs', title: 'Support Engineer', location: 'Remote' });
  assert.deepEqual(await lookupPosting('https://exampleinc.com/careers?ashby_jid=0a1b2c3d-1111-2222-3333-444455556666', { fetch }), { company: 'Exampleinc', title: 'Mid-Market Account Manager', location: 'Remote' });
  assert.equal(await lookupPosting('https://examplecorp.com/careers', { fetch }), null, 'no posting id: nothing to look up');
  assert.equal(await lookupPosting('https://examplecorp.com/jobs?gh_jid=notanumber', { fetch }), null);
  assert.equal(postingKey('https://job-boards.greenhouse.io/examplecorp/jobs/4455'), postingKey('https://careers.examplecorp.com/x/4455?gh_jid=4455'));
  assert.equal(postingKey('https://job-boards.greenhouse.io/embed/job_app?for=examplecorp&token=4455'), 'greenhouse:4455');
  assert.equal(postingKey('https://examplecorp.com/careers'), '');
  assert.deepEqual(await lookupPosting('https://jobs.lever.co/example-labs/0a1b2c3d-1111-2222-3333-444455556666/apply', { fetch }), { company: 'Example Labs', title: 'Support Engineer', location: 'Remote' });
  assert.deepEqual(await lookupPosting('https://jobs.ashbyhq.com/example-inc/0a1b2c3d-1111-2222-3333-444455556666/application', { fetch }), { company: 'Example Inc', title: 'Mid-Market Account Manager', location: '' });
  // Only known ATS hosts are fetched; an unknown host or a plain-HTTP link never is.
  const before = seen.length;
  assert.equal(await lookupPosting('https://evil.example/examplecorp/jobs/4455', { fetch }), null);
  assert.equal(await lookupPosting('http://job-boards.greenhouse.io/examplecorp/jobs/4455', { fetch }), null);
  assert.equal(seen.length, before);
  assert.deepEqual(splitPageTitle('Mid-Market Customer Success Manager @ Harvey'), { title: 'Mid-Market Customer Success Manager', company: 'Harvey' });
  assert.equal(companyFromSlug('example-labs'), 'Example Labs');
});

test('the role sheet closes when you move to another page, and only then', () => {
  const focus = { type: 'job', id: 'j1', tab: 'fit' };
  assert.equal(panelAfterNavigation(focus, 'home', 'profile', false), null);
  assert.equal(panelAfterNavigation(focus, 'home', 'home', false), focus);
  assert.equal(panelAfterNavigation(focus, 'home', 'profile', true), focus, 'A docked panel sits beside the page and stays.');
  assert.equal(panelAfterNavigation(null, 'home', 'profile', false), null);
});
