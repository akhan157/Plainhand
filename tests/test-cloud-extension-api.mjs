// The browser extension's server routes (plainhand/cloud/extension-api.mjs), against an
// in-memory workspace: no database, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedWorkspace, callApi, WHY_QUESTION, WHY_ANSWER, RESUME_BYTES, COVER_BYTES } from './extension-fixture.mjs';
import { handleExtensionApi, matchJob, matchJobResult, postingKeys } from '../plainhand/cloud/extension-api.mjs';

const FIELDS = [
  { key: '0:co0', label: 'First Name', type: 'text', required: true },
  { key: '0:co1', label: 'Last Name', type: 'text', required: true },
  { key: '0:co2', label: 'Email', type: 'email', required: true },
  { key: '0:co3', label: 'Resume/CV', type: 'file', required: true },
  { key: '0:co4', label: 'Cover Letter', type: 'file' },
  { key: '0:co5', label: WHY_QUESTION, type: 'textarea' },
  { key: '0:co6', label: 'Are you legally authorized to work in the United States?', type: 'select-one', options: ['Yes', 'No'], required: true },
  { key: '0:co7', label: 'Gender', type: 'combobox' },
  { key: '0:co8', label: 'Legal name', type: 'text' },
  { key: '0:co9', label: 'What is your favourite robot?', type: 'text', required: true },
  { key: '0:co10', label: 'I agree to the privacy notice', type: 'checkbox', required: true },
];

test('ignores paths outside /api/extension/', async () => {
  const deps = await approvedWorkspace();
  const result = await callApi(deps, 'POST', '/api/other', {});
  assert.equal(result.served, false);
});

test('match finds the saved role from the posting, apply page or the embedded Greenhouse form', async () => {
  const deps = await approvedWorkspace();
  for (const url of [
    'https://job-boards.greenhouse.io/acme/jobs/4012345',
    'https://job-boards.greenhouse.io/acme/jobs/4012345/?utm_source=linkedin#app',
    'https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345',
  ]) {
    const { status, json } = await callApi(deps, 'POST', '/api/extension/match', { url });
    assert.equal(status, 200, url);
    assert.equal(json.match?.jobId, deps.approvedId, url);
    assert.equal(json.match.packet, 'approved');
  }
  const lever = await callApi(deps, 'POST', '/api/extension/match', { url: 'https://jobs.lever.co/beta/8f1e2d3c-1111-2222-3333-444455556666/apply' });
  assert.equal(lever.json.match.jobId, deps.draftId);
  assert.equal(lever.json.match.packet, 'needs-approval');
  assert.match(lever.json.match.text, /approve/i);
  // Another site's ?gh_jid= is not Greenhouse saying which role this is.
  const employer = await callApi(deps, 'POST', '/api/extension/match', { url: 'https://www.acme-robotics.example/careers/open-roles?gh_jid=4012345' });
  assert.equal(employer.json.match, null);
  const none = await callApi(deps, 'POST', '/api/extension/match', { url: 'https://example.com/jobs/1' });
  assert.equal(none.json.match, null);
  const local = await callApi(deps, 'POST', '/api/extension/match', { url: 'http://127.0.0.1:3000/x' });
  assert.equal(local.json.match, null);
});

test('match by applyUrl for a role saved from a job board', async () => {
  const jobs = [{ id: 'a', url: 'https://www.linkedin.com/jobs/view/123', applyUrl: 'https://jobs.ashbyhq.com/acme/1b2c3d4e-0000-1111-2222-333344445555' }];
  assert.equal(matchJob(jobs, 'https://jobs.ashbyhq.com/acme/1b2c3d4e-0000-1111-2222-333344445555/application')?.id, 'a');
  assert.equal(matchJob(jobs, 'https://jobs.ashbyhq.com/acme/other'), null);
});

test('a LinkedIn or Indeed posting matches under the URLs those sites show it at', async () => {
  const jobs = [{ id: 'li', url: 'https://www.linkedin.com/jobs/view/4012345678/' }, { id: 'in', url: 'https://www.indeed.com/viewjob?jk=1a2b3c4d5e6f7a8b' }];
  assert.equal(matchJob(jobs, 'https://www.linkedin.com/jobs/search/?currentJobId=4012345678&keywords=analyst')?.id, 'li');
  assert.equal(matchJob(jobs, 'https://www.linkedin.com/jobs/view/4012345678/apply/?openSDUIApplyFlow=true')?.id, 'li');
  assert.equal(matchJob(jobs, 'https://www.linkedin.com/jobs/collections/recommended/?currentJobId=4099999999'), null);
  assert.equal(matchJob(jobs, 'https://www.indeed.com/jobs?q=analyst&vjk=1a2b3c4d5e6f7a8b')?.id, 'in');
  assert.equal(matchJob(jobs, 'https://www.indeed.com/jobs?q=analyst&vjk=ffffffffffffffff'), null);
});

test('a board posting is identified by its id, never by its list path', () => {
  const jobs = [
    { id: 'job-a', url: 'https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa' },
    { id: 'job-b', url: 'https://www.indeed.com/viewjob?jk=bbbbbbbbbbbbbbbb' },
  ];
  assert.equal(matchJob(jobs, 'https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa')?.id, 'job-a');
  assert.equal(matchJob(jobs, 'https://www.indeed.com/viewjob?jk=bbbbbbbbbbbbbbbb')?.id, 'job-b', 'the second role is not the first one');
  assert.equal(matchJob(jobs, 'https://www.indeed.com/viewjob?jk=cccccccccccccccc'), null, 'an unsaved posting is not a saved role');
  assert.equal(matchJob([jobs[0]], 'https://www.indeed.com/viewjob?jk=bbbbbbbbbbbbbbbb'), null);
  // The same posting under the other URL shapes Indeed shows it at.
  assert.equal(matchJob([jobs[0]], 'https://www.indeed.com/jobs?q=analyst&vjk=aaaaaaaaaaaaaaaa')?.id, 'job-a');
  assert.equal(matchJob([jobs[0]], 'https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa&from=serp')?.id, 'job-a');
});

test('LinkedIn pages need the posting id; a list or search page alone matches nothing', () => {
  const saved = [{ id: 'li', url: 'https://www.linkedin.com/jobs/view/4012345678/' }];
  assert.equal(matchJob(saved, 'https://www.linkedin.com/jobs/search/?currentJobId=4012345678&keywords=analyst')?.id, 'li');
  assert.equal(matchJob(saved, 'https://www.linkedin.com/jobs/collections/recommended/?currentJobId=4012345678')?.id, 'li');
  assert.equal(matchJob(saved, 'https://www.linkedin.com/jobs/search/?currentJobId=4099999999'), null);
  assert.equal(matchJob(saved, 'https://www.linkedin.com/jobs/search/?keywords=analyst'), null);
  const savedFromSearch = [{ id: 'saved-search-page', url: 'https://www.linkedin.com/jobs/search/?currentJobId=4012345678' }];
  assert.equal(matchJob(savedFromSearch, 'https://www.linkedin.com/jobs/search/?currentJobId=4099999999'), null);
  assert.equal(matchJob(savedFromSearch, 'https://www.linkedin.com/jobs/search/?keywords=analyst'), null);
});

test('contradictory ids and id-less board pages fail closed', () => {
  const jobs = [{ id: 'in', url: 'https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa' }];
  assert.equal(matchJob(jobs, 'https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa&vjk=bbbbbbbbbbbbbbbb'), null, 'two different ids are not one posting');
  assert.equal(matchJob(jobs, 'https://www.indeed.com/jobs?q=analyst'), null, 'no id, no match');
  const list = [{ id: 'list', url: 'https://www.indeed.com/jobs?q=analyst' }];
  assert.equal(matchJob(list, 'https://www.indeed.com/jobs?q=analyst'), null, 'an identical list address is still not a posting');
  assert.deepEqual(postingKeys('https://www.indeed.com/jobs?q=analyst').keys, []);
  assert.deepEqual(postingKeys('https://www.linkedin.com/jobs/search/?keywords=analyst').keys, []);
});

test('posting keys carry one host-scoped posting id', () => {
  assert.deepEqual(postingKeys('https://www.indeed.com/viewjob?jk=AAAAAAAAAAAAAAAA').keys, ['indeed.com:aaaaaaaaaaaaaaaa']);
  assert.deepEqual(postingKeys('https://uk.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa').keys, ['uk.indeed.com:aaaaaaaaaaaaaaaa']);
  assert.deepEqual(postingKeys('https://www.linkedin.com/jobs/view/senior-analyst-4012345678').keys, ['linkedin.com:4012345678']);
  assert.deepEqual(postingKeys('https://www.glassdoor.com/Job/x?jobListingId=1234567&utm_source=x').keys, ['glassdoor.com:1234567']);
  for (const url of ['https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa', 'https://www.linkedin.com/jobs/search/?currentJobId=4012345678']) {
    const { keys } = postingKeys(url);
    assert.equal(keys.length, 1, url);
    assert.match(keys[0], /^[a-z0-9.-]+:[a-z0-9_-]+$/);
  }
});

test('two saved roles matching one page are ambiguous, not a guess', () => {
  const jobs = [
    { id: 'a', url: 'https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa', approvedHash: 'forged' },
    { id: 'b', url: 'https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa' },
  ];
  assert.equal(matchJob(jobs, 'https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa'), null);
});

test('saving a board role twice is a duplicate; another posting is a new role', async () => {
  const deps = await approvedWorkspace();
  const posting = { company: 'Gamma Ltd', title: 'Financial Analyst', url: 'https://www.indeed.com/viewjob?jk=1212121212121212', description: 'Forecast and variance analysis in Excel.' };
  const first = await callApi(deps, 'POST', '/api/extension/save-job', posting);
  assert.equal(first.status, 201, JSON.stringify(first.json));
  assert.equal(first.json.saved, true);
  const again = await callApi(deps, 'POST', '/api/extension/save-job', { ...posting, url: 'https://www.indeed.com/viewjob?jk=1212121212121212&from=serp' });
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(again.json.saved, false, 'the same posting with tracking parameters is not saved twice');
  assert.equal(again.json.jobId, first.json.jobId);
  const other = await callApi(deps, 'POST', '/api/extension/save-job', { ...posting, company: 'Delta Ltd', title: 'Accountant', url: 'https://www.indeed.com/viewjob?jk=3434343434343434' });
  assert.equal(other.status, 201, JSON.stringify(other.json));
  assert.equal(other.json.saved, true, 'a different posting on the same board path is a new role');
  assert.notEqual(other.json.jobId, first.json.jobId);
});

test('plan answers from the profile, packet and answer bank, leaves sensitive and unknown fields', async () => {
  const deps = await approvedWorkspace();
  const { status, json } = await callApi(deps, 'POST', '/api/extension/plan', { jobId: deps.approvedId, fields: FIELDS });
  assert.equal(status, 200, JSON.stringify(json));
  assert.equal(json.answers['0:co0'], 'Riley');
  assert.equal(json.answers['0:co1'], 'Example');
  assert.equal(json.answers['0:co2'], 'riley@example.invalid');
  assert.equal(json.answers['0:co3'], '__resume__');
  assert.equal(json.answers['0:co4'], '__cover_letter__');
  assert.equal(json.answers['0:co5'], WHY_ANSWER);
  assert.equal(json.answers['0:co8'], 'Riley Example');
  assert.deepEqual(json.identity, ['0:co8']);
  for (const key of ['0:co6', '0:co7', '0:co9', '0:co10']) assert.equal(json.answers[key], undefined, key);
  assert.deepEqual(json.files, { resume: true, cover: true });
  const left = Object.fromEntries(json.left.map(item => [item.key, item.reason]));
  assert.equal(left['0:co6'], 'sensitive');
  assert.equal(left['0:co7'], 'sensitive');
  assert.equal(left['0:co10'], 'sensitive');
  assert.equal(left['0:co9'], 'no-information');
  assert.equal(json.check.ready, false);
  assert.ok(json.check.summary.requiredFlagged >= 3);
});

test('plan uses an approved reusable answer when the packet has none', async () => {
  const deps = await approvedWorkspace();
  await deps.registry.run('answers.add', { question: 'What is your favourite robot?', answer: 'The Mars rover drive train.', evidence: [{ sourceId: 'candidate-answer', quote: 'The Mars rover drive train.' }] }, { actor: 'ui' }).catch(async () => {
    const { AnswerBank } = await import('../plainhand/answer-bank.mjs');
    await new AnswerBank(deps.workspace).add({ question: 'What is your favourite robot?', answer: 'The Mars rover drive train.', evidence: [{ sourceId: 'candidate-answer', quote: 'The Mars rover drive train.' }] });
  });
  const { json } = await callApi(deps, 'POST', '/api/extension/plan', { jobId: deps.approvedId, fields: FIELDS });
  assert.equal(json.answers['0:co9'], 'The Mars rover drive train.');
});

test('plan keeps employment and reference fields out of profile and packet matching', async () => {
  const deps = await approvedWorkspace();
  const sectionContext = { label: ' Employment ', index: 1, count: 2 };
  const fields = [
    { key: 'repeat-name', label: 'Full Name', type: 'text', sectionContext },
    { key: 'repeat-question', label: WHY_QUESTION, type: 'textarea', sectionContext },
    { key: 'reference-question', label: WHY_QUESTION, type: 'textarea', sectionContext: { label: 'Reference', index: 0, count: 1 } },
    { key: 'candidate', label: 'Full Name', type: 'text' },
  ];
  const { status, json } = await callApi(deps, 'POST', '/api/extension/plan', { jobId: deps.approvedId, fields });
  assert.equal(status, 200);
  assert.deepEqual(json.answers, { candidate: 'Riley Example' });
  assert.deepEqual(json.left.map(item => item.key), ['repeat-name', 'repeat-question', 'reference-question']);
});

test('plan needs an approved, current packet', async () => {
  const deps = await approvedWorkspace();
  const draft = await callApi(deps, 'POST', '/api/extension/plan', { jobId: deps.draftId, fields: FIELDS });
  assert.equal(draft.status, 409);
  assert.match(draft.json.error, /approve/i);
  // A profile change after approval makes the packet stale.
  await deps.workspace.mutate(state => { state.profile.story = 'A different story.'; });
  const stale = await callApi(deps, 'POST', '/api/extension/plan', { jobId: deps.approvedId, fields: FIELDS });
  assert.equal(stale.status, 409);
  assert.match(stale.json.error, /changed/i);
});

test('plan refuses when the approved resume file was replaced', async () => {
  const deps = await approvedWorkspace();
  const state = await deps.workspace.load();
  await deps.workspace.write(state.jobs[0].pdf, Buffer.from('%PDF-1.4 something else'));
  const result = await callApi(deps, 'POST', '/api/extension/plan', { jobId: deps.approvedId, fields: FIELDS });
  assert.equal(result.status, 409);
  assert.match(result.json.error, /resume file changed/);
});

test('plan validates its input and size', async () => {
  const deps = await approvedWorkspace();
  assert.equal((await callApi(deps, 'POST', '/api/extension/plan', { jobId: deps.approvedId, fields: [] })).status, 400);
  assert.equal((await callApi(deps, 'POST', '/api/extension/plan', { jobId: deps.approvedId, fields: [{ key: 'x', label: 'A', type: 'password' }] })).status, 400);
  assert.equal((await callApi(deps, 'POST', '/api/extension/plan', { jobId: 'nope', fields: FIELDS })).status, 404);
  assert.equal((await callApi(deps, 'POST', '/api/extension/plan', '{not json')).status, 400);
  const many = Array.from({ length: 301 }, (_, i) => ({ key: 'k' + i, label: 'Q' + i, type: 'text' }));
  assert.equal((await callApi(deps, 'POST', '/api/extension/plan', { jobId: deps.approvedId, fields: many })).status, 413);
  const huge = await callApi(deps, 'POST', '/api/extension/match', { url: 'https://example.com/' + 'x'.repeat(20000) });
  assert.equal(huge.status, 413);
  assert.match(huge.json.error, /too large/);
  assert.equal((await callApi(deps, 'GET', '/api/extension/plan')).status, 405);
  assert.equal((await callApi(deps, 'POST', '/api/extension/unknown', {})).status, 404);
});

test('file returns the exact approved PDFs and refuses other roles', async () => {
  const deps = await approvedWorkspace();
  const resume = await callApi(deps, 'GET', `/api/extension/file?jobId=${deps.approvedId}&kind=resume`);
  assert.equal(resume.status, 200);
  assert.equal(resume.headers['content-type'], 'application/pdf');
  assert.deepEqual(resume.raw, RESUME_BYTES);
  const cover = await callApi(deps, 'GET', `/api/extension/file?jobId=${deps.approvedId}&kind=cover`);
  assert.deepEqual(cover.raw, COVER_BYTES);
  // The unapproved role's files are never handed out.
  const other = await callApi(deps, 'GET', `/api/extension/file?jobId=${deps.draftId}&kind=resume`);
  assert.equal(other.status, 409);
  assert.equal(other.raw.includes(Buffer.from('%PDF')), false);
  assert.equal((await callApi(deps, 'GET', `/api/extension/file?jobId=${deps.approvedId}&kind=../../cv.md`)).status, 400);
  assert.equal((await callApi(deps, 'GET', `/api/extension/file?jobId=missing&kind=resume`)).status, 404);
});

test('file is scoped to the signed-in user\'s workspace', async () => {
  const mine = await approvedWorkspace();
  const theirs = await approvedWorkspace();
  // Same job id, other user's workspace: the handler only ever reads the workspace it is given.
  await theirs.workspace.mutate(state => { state.jobs = []; });
  const result = await callApi({ ...theirs, userId: 'user-2' }, 'GET', `/api/extension/file?jobId=${mine.approvedId}&kind=resume`);
  assert.equal(result.status, 404);
  const anonymous = await callApi({ ...mine, userId: null }, 'GET', `/api/extension/file?jobId=${mine.approvedId}&kind=resume`);
  assert.equal(anonymous.status, 401);
});

test('save-job adds the posting once', async () => {
  const deps = await approvedWorkspace();
  const body = { company: 'Gamma Motors', title: 'Design Engineer', url: 'https://jobs.ashbyhq.com/gamma/9a8b7c6d-0000-1111-2222-333344445555?utm_source=x', description: 'Design motors.' };
  const first = await callApi(deps, 'POST', '/api/extension/save-job', body);
  assert.equal(first.status, 201, JSON.stringify(first.json));
  assert.equal(first.json.saved, true);
  const state = await deps.workspace.load();
  const job = state.jobs.find(j => j.id === first.json.jobId);
  assert.equal(job.company, 'Gamma Motors');
  assert.equal(job.url, 'https://jobs.ashbyhq.com/gamma/9a8b7c6d-0000-1111-2222-333344445555');
  assert.equal(job.description, 'Design motors.');
  assert.equal(job.stage, 'inbox');
  const again = await callApi(deps, 'POST', '/api/extension/save-job', body);
  assert.equal(again.status, 200);
  assert.equal(again.json.saved, false);
  assert.equal(again.json.jobId, first.json.jobId);
  assert.equal((await callApi(deps, 'POST', '/api/extension/save-job', { ...body, company: '' })).status, 400);
  assert.equal((await callApi(deps, 'POST', '/api/extension/save-job', { ...body, url: 'http://intranet/job' })).status, 400);
  const tooBig = await callApi(deps, 'POST', '/api/extension/save-job', { ...body, description: 'x'.repeat(300 * 1024) });
  assert.equal(tooBig.status, 413);
});

test('submitted records Applied through the candidate path', async () => {
  const deps = await approvedWorkspace();
  const { status, json } = await callApi(deps, 'POST', '/api/extension/submitted', { jobId: deps.approvedId });
  assert.equal(status, 200, JSON.stringify(json));
  assert.equal(json.status, 'Applied');
  const state = await deps.workspace.load();
  const job = state.jobs.find(j => j.id === deps.approvedId);
  assert.equal(job.status, 'Applied');
  assert.equal(job.stage, 'submitted');
  assert.equal(job.submissionSource, 'candidate-confirmed');
  assert.ok(job.submittedAt);
  assert.match(await deps.workspace.read('data/applications.md'), /Acme Robotics \| Mechanical Engineer \| 4.5\/5 \| Applied/);
  const again = await callApi(deps, 'POST', '/api/extension/submitted', { jobId: deps.approvedId });
  assert.equal(again.json.already, true);
  // After submission, filling the form again is refused.
  const plan = await callApi(deps, 'POST', '/api/extension/plan', { jobId: deps.approvedId, fields: FIELDS });
  assert.equal(plan.status, 409);
  assert.equal((await callApi(deps, 'POST', '/api/extension/submitted', { jobId: 'missing' })).status, 404);
});

test('CORS is opened for extension origins only, and preflight is answered', async () => {
  const deps = await approvedWorkspace();
  const pre = await callApi(deps, 'OPTIONS', '/api/extension/plan', undefined, { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers['access-control-allow-origin'], 'chrome-extension://abcdefghijklmnopabcdefghijklmnop');
  const web = await callApi(deps, 'POST', '/api/extension/match', { url: 'https://example.com' }, { origin: 'https://evil.example' });
  assert.equal(web.headers['access-control-allow-origin'], undefined);
});

test('handler exports the contract signature', () => {
  assert.equal(typeof handleExtensionApi, 'function');
});

test('an explicit posting id in the query decides the posting before any shared path', () => {
  const saved = [{ id: 'one', url: 'https://acme.example/openings?gh_jid=10001' }];
  assert.equal(matchJob(saved, 'https://acme.example/openings?gh_jid=10002'), null, 'a different gh_jid on the same path is another posting');
  assert.equal(matchJob(saved, 'https://acme.example/openings'), null, 'the bare listing path is not the posting');
  assert.equal(matchJob(saved, 'https://acme.example/openings?gh_jid=10001&utm_source=x')?.id, 'one');
  assert.equal(matchJob(saved, 'https://acme.example/careers?gh_jid=10001')?.id, 'one', 'the same Greenhouse id on the saved role\'s own site');
  assert.equal(matchJob(saved, 'https://boards.greenhouse.io/embed/job_app?token=10001')?.id, 'one', 'Greenhouse\'s own embedded form for that id');
  assert.equal(matchJob(saved, 'https://boards.greenhouse.io/embed/job_app?token=10002'), null);
  // And the other way: a role saved at the bare listing is not every posting under it.
  const listing = [{ id: 'list', url: 'https://acme.example/openings' }];
  assert.equal(matchJob(listing, 'https://acme.example/openings?gh_jid=10001'), null);
  // The queryless path is never a key once the query names a posting.
  assert.equal(new Set(postingKeys('https://acme.example/openings?gh_jid=10001').keys).has('https://acme.example/openings'), false);
  // Other query ids behave the same way, and two different ids in one address match nothing.
  const generic = [{ id: 'g', url: 'https://jobs.acme.example/apply?job_id=A-17' }];
  assert.equal(matchJob(generic, 'https://jobs.acme.example/apply?job_id=A-18'), null);
  assert.equal(matchJob(generic, 'https://jobs.acme.example/apply?job_id=A-17&utm_campaign=x')?.id, 'g');
  assert.equal(matchJob(generic, 'https://jobs.acme.example/apply?job_id=a-17'), null, 'an opaque id is case-sensitive');
  assert.equal(matchJob(generic, 'https://jobs.acme.example/apply?job_id=A-17&postingId=B-2'), null);
  assert.equal(matchJob(saved, 'https://acme.example/openings?gh_jid=10001&job_id=999'), null);
  // A Greenhouse-saved role and its embedded form.
  const gh = [{ id: 'gh', url: 'https://boards.greenhouse.io/embed/job_app?for=acme&token=10001' }];
  assert.equal(matchJob(gh, 'https://acme.example/openings?gh_jid=10001'), null, 'another site\'s gh_jid is not Greenhouse saying so');
  assert.equal(matchJob(gh, 'https://job-boards.greenhouse.io/acme/jobs/10001')?.id, 'gh');
  assert.equal(matchJob(gh, 'https://boards.greenhouse.io/embed/job_app?for=otherco&token=10001'), null);
});

test('a Greenhouse id comes only from Greenhouse addresses and the same company board', () => {
  assert.equal(postingKeys('https://other-ats.example/jobs/12345').ghId, null, 'another site\'s /jobs/<n> is its own numbering');
  assert.equal(postingKeys('https://other-ats.example/embed/job_app?token=12345').ghId, null);
  assert.equal(postingKeys('https://job-boards.greenhouse.io/acme/jobs/12345').ghId, '12345');
  const other = [{ id: 'other', url: 'https://other-ats.example/jobs/12345' }];
  assert.equal(matchJob(other, 'https://job-boards.greenhouse.io/acme/jobs/12345'), null);
  const gh = [{ id: 'gh', url: 'https://job-boards.greenhouse.io/acme/jobs/12345' }];
  assert.equal(matchJob(gh, 'https://other-ats.example/jobs/12345'), null);
  assert.equal(matchJob(gh, 'https://job-boards.greenhouse.io/otherco/jobs/12345'), null, 'another company\'s board');
  assert.equal(matchJob(gh, 'https://boards.greenhouse.io/otherco/jobs/12345'), null);
  assert.equal(matchJob(gh, 'https://boards.greenhouse.io/acme/jobs/12345')?.id, 'gh');
  assert.equal(matchJob(gh, 'https://job-boards.greenhouse.io/acme/jobs/12345/apply')?.id, 'gh');
  // Lever and Ashby /apply steps still match their posting.
  const ats = [
    { id: 'lever', url: 'https://jobs.lever.co/beta/8f1e2d3c-1111-2222-3333-444455556666' },
    { id: 'ashby', url: 'https://jobs.ashbyhq.com/acme/1b2c3d4e-0000-1111-2222-333344445555' },
  ];
  assert.equal(matchJob(ats, 'https://jobs.lever.co/beta/8f1e2d3c-1111-2222-3333-444455556666/apply')?.id, 'lever');
  assert.equal(matchJob(ats, 'https://jobs.ashbyhq.com/acme/1b2c3d4e-0000-1111-2222-333344445555/application')?.id, 'ashby');
});

// Round 3 audit (Claude P1-1): ATS query ids that used to fall back to the shared path.
test('Taleo, SuccessFactors, UltiPro, generic ?id= and ?token= pages with another id never match', () => {
  const cases = [
    ['https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=12345', 'https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=99999'],
    ['https://jobs.acme.example/career?company=acme&career_job_req_id=123', 'https://jobs.acme.example/career?company=acme&career_job_req_id=456'],
    ['https://recruiting.ultipro.com/ACM/JobBoard/1/OpportunityDetail?opportunityId=aaa-111', 'https://recruiting.ultipro.com/ACM/JobBoard/1/OpportunityDetail?opportunityId=bbb-222'],
    ['https://careers.acme.com/job?id=111', 'https://careers.acme.com/job?id=222'],
    ['https://acme.com/careers?token=1', 'https://acme.com/careers?token=2'],
  ];
  for (const [saved, other] of cases) {
    const jobs = [{ id: 'saved', url: saved }];
    assert.equal(matchJob(jobs, other), null, `${other} is not ${saved}`);
    assert.equal(matchJobResult(jobs, other).reason, 'conflict', other);
    assert.equal(matchJob(jobs, saved)?.id, 'saved', saved);
  }
  // The same posting still matches with tracking or locale parameters added.
  assert.equal(matchJob([{ id: 't', url: cases[0][0] }], `${cases[0][0]}&lang=en&utm_source=x&gclid=abc`)?.id, 't');
  assert.equal(matchJob([{ id: 'u', url: cases[2][0] }], cases[2][0].replace('aaa-111', 'AAA-111')), null, 'opaque ids compare exactly, case included');
  assert.equal(matchJob([{ id: 'u', url: cases[2][0] }], cases[2][0].replace('OpportunityDetail', 'OpportunityDetail/'))?.id, 'u');
});

test('any non-tracking parameter that differs on the same path, or a posting id on one side only, is not the same posting', () => {
  const jobs = [{ id: 'one', url: 'https://jobs.acme.example/view?team=robotics&slot=7' }];
  assert.equal(matchJob(jobs, 'https://jobs.acme.example/view?team=robotics&slot=8'), null);
  assert.equal(matchJobResult(jobs, 'https://jobs.acme.example/view?team=robotics&slot=8').reason, 'conflict');
  assert.equal(matchJob(jobs, 'https://jobs.acme.example/view?team=robotics&slot=7&ref=mail&hl=de')?.id, 'one');
  const listing = [{ id: 'list', url: 'https://careers.acme.com/job' }];
  assert.equal(matchJob(listing, 'https://careers.acme.com/job?id=111'), null, 'a posting id on one side only');
  assert.equal(matchJob([{ id: 'p', url: 'https://careers.acme.com/job?id=111' }], 'https://careers.acme.com/job'), null);
});

test('matchJobResult says matched, ambiguous, conflict or unmatched', () => {
  const jobs = [
    { id: 'a', url: 'https://acme.example/openings?gh_jid=10001' },
    { id: 'b', url: 'https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa' },
    { id: 'c', url: 'https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa' },
  ];
  assert.deepEqual(matchJobResult(jobs, 'https://acme.example/openings?gh_jid=10001'), { job: jobs[0], reason: 'matched' });
  assert.deepEqual(matchJobResult(jobs, 'https://www.indeed.com/viewjob?jk=aaaaaaaaaaaaaaaa'), { job: null, reason: 'ambiguous' });
  assert.deepEqual(matchJobResult(jobs, 'https://acme.example/openings?gh_jid=10002'), { job: null, reason: 'conflict' });
  assert.deepEqual(matchJobResult(jobs, 'https://unrelated.example/jobs/1'), { job: null, reason: 'unmatched' });
  assert.equal(matchJobResult(jobs, 'https://acme.example/openings?gh_jid=10001&job_id=999').reason, 'conflict', 'an address naming two postings');
  // matchJob keeps its old shape.
  assert.equal(matchJob(jobs, 'https://acme.example/openings?gh_jid=10001'), jobs[0]);
  assert.equal(matchJob(jobs, 'https://acme.example/openings?gh_jid=10002'), null);
});

test('a Greenhouse company slug never matches another company, and an employer page must fit the slug', () => {
  const gh = [{ id: 'gh', url: 'https://job-boards.greenhouse.io/acme/jobs/10001' }];
  assert.equal(matchJobResult(gh, 'https://boards.greenhouse.io/embed/job_app?for=otherco&token=10001').reason, 'conflict');
  assert.equal(matchJobResult(gh, 'https://job-boards.greenhouse.io/otherco/jobs/10001').reason, 'conflict');
  // Saved on the employer's own page: Greenhouse's form for that id fits only under a matching company.
  const employer = [{ id: 'emp', url: 'https://careers.acme.example/openings?gh_jid=10001' }];
  assert.equal(matchJob(employer, 'https://boards.greenhouse.io/embed/job_app?for=acme&token=10001')?.id, 'emp');
  assert.equal(matchJob(employer, 'https://boards.greenhouse.io/embed/job_app?token=10001')?.id, 'emp', 'no slug to disagree with');
  assert.equal(matchJob(employer, 'https://boards.greenhouse.io/embed/job_app?for=otherco&token=10001'), null, 'another company\'s Greenhouse form');
  assert.equal(matchJobResult(employer, 'https://boards.greenhouse.io/embed/job_app?for=otherco&token=10001').reason, 'conflict');
  assert.equal(matchJob(employer, 'https://job-boards.greenhouse.io/otherco/jobs/10001'), null);
});

test('match answers with a reason the extension can act on', async () => {
  const deps = await approvedWorkspace();
  const hit = await callApi(deps, 'POST', '/api/extension/match', { url: 'https://job-boards.greenhouse.io/acme/jobs/4012345' });
  assert.equal(hit.json.reason, 'matched');
  const other = await callApi(deps, 'POST', '/api/extension/match', { url: 'https://job-boards.greenhouse.io/acme/jobs/4099999' });
  assert.equal(other.json.match, null);
  assert.equal(other.json.reason, 'conflict');
  assert.match(other.json.text, /different posting/);
  const none = await callApi(deps, 'POST', '/api/extension/match', { url: 'https://example.com/jobs/1' });
  assert.deepEqual({ match: none.json.match, reason: none.json.reason }, { match: null, reason: 'unmatched' });
});

test('a write refused because Plainhand is updating keeps 409 UPDATE_IN_PROGRESS through the action registry', async () => {
  const deps = await approvedWorkspace();
  deps.workspace.writeGuard = () => 'Updating.';
  try {
    const save = await callApi(deps, 'POST', '/api/extension/save-job', { company: 'Zeta', title: 'Engineer', url: 'https://zeta.example/jobs/77', description: 'x' }, { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' });
    assert.equal(save.status, 409, JSON.stringify(save.json));
    assert.equal(save.json.code, 'UPDATE_IN_PROGRESS');
    assert.equal(save.headers['access-control-allow-origin'], 'chrome-extension://abcdefghijklmnopabcdefghijklmnop');
    const done = await callApi(deps, 'POST', '/api/extension/submitted', { jobId: deps.approvedId });
    assert.equal(done.status, 409, JSON.stringify(done.json));
    assert.equal(done.json.code, 'UPDATE_IN_PROGRESS');
    await assert.rejects(deps.registry.run('jobs.confirmSubmitted', { jobId: deps.approvedId }, { actor: 'ui' }), error => error.code === 'UPDATE_IN_PROGRESS' && error.statusCode === 409);
  } finally { deps.workspace.writeGuard = null; }
});

// Round 4 audit (Codex P1, Claude P2-2 and nits): opaque ids keep their case, a
// parameter on one side only or named twice is no match, a routed fragment is part of
// the posting, and a Greenhouse slug must be a whole name in the employer's host.
test('opaque posting ids and parameter values keep their case, and must be present on both sides', () => {
  const token = [{ id: 't', url: 'https://acme.example/careers/apply?token=ABC12' }];
  assert.equal(matchJob(token, 'https://acme.example/careers/apply?token=ABC12')?.id, 't');
  assert.equal(matchJobResult(token, 'https://acme.example/careers/apply?token=abc12').reason, 'conflict', '?token=ABC12 is not ?token=abc12');
  assert.equal(matchJobResult(token, 'https://acme.example/careers/apply').reason, 'conflict', 'the bare path is not ?token=ABC12');
  const bare = [{ id: 'bare', url: 'https://acme.example/careers/apply' }];
  assert.equal(matchJobResult(bare, 'https://acme.example/careers/apply?token=ABC12').reason, 'conflict', '?token=ABC12 is not the bare path');
  assert.equal(matchJobResult(bare, 'https://acme.example/careers/apply?posting=aa').reason, 'conflict', '?posting=aa is not bare /apply');
  assert.equal(matchJob(bare, 'https://acme.example/careers/apply?utm_source=x&lang=en')?.id, 'bare', 'tracking parameters still never matter');
});

test('an identity parameter repeated with different values names no single posting', () => {
  const jobs = [
    { id: 'gh', url: 'https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345' },
    { id: 'tok', url: 'https://acme.example/careers?token=1' },
    { id: 'job', url: 'https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=1' },
    { id: 'ghj', url: 'https://acme.example/openings?gh_jid=10001' },
    { id: 'sf', url: 'https://jobs.acme.example/career?company=acme&career_job_req_id=1' },
  ];
  for (const url of [
    'https://boards.greenhouse.io/embed/job_app?for=acme&for=beta&token=4012345',
    'https://acme.example/careers?token=1&token=2',
    'https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=1&job=2',
    'https://acme.example/openings?gh_jid=10001&gh_jid=10002',
    'https://jobs.acme.example/career?company=acme&career_job_req_id=1&career_job_req_id=2',
  ]) {
    assert.equal(postingKeys(url).keys.length, 0, url);
    assert.deepEqual(matchJobResult(jobs, url), { job: null, reason: 'conflict' }, url);
  }
  // The same value twice is still one posting.
  assert.equal(matchJob(jobs, 'https://acme.example/careers?token=1&token=1')?.id, 'tok');
});

test('a hash-routed careers page names its posting in the route', () => {
  assert.notDeepEqual(postingKeys('https://acme.example/careers#/jobs/1').keys, postingKeys('https://acme.example/careers#/jobs/2').keys);
  assert.equal(postingKeys('https://acme.example/careers#!/jobs/1/').route, '/jobs/1');
  assert.equal(postingKeys('https://acme.example/careers#section-2').route, null, 'a plain anchor is not a route');
  const jobs = [{ id: 'one', url: 'https://acme.example/careers' }];
  // A saved role keeps no fragment, so it cannot say which routed posting it was.
  assert.equal(matchJobResult(jobs, 'https://acme.example/careers#/jobs/2').reason, 'conflict');
  assert.equal(matchJob(jobs, 'https://acme.example/careers#apply')?.id, 'one');
  // Two routed addresses compare by route, and jobUrl keeps SPA hash routes when saving.
  const routed = postingKeys('https://acme.example/careers#/jobs/1');
  assert.equal(routed.keys.some(key => postingKeys('https://acme.example/careers#!/jobs/1').keys.includes(key)), true);
  assert.equal(routed.keys.some(key => postingKeys('https://acme.example/careers#/jobs/2').keys.includes(key)), false);
  const savedRouted = [{ id: 'r1', url: 'https://acme.example/careers#/jobs/1' }];
  assert.equal(matchJob(savedRouted, 'https://acme.example/careers#/jobs/1')?.id, 'r1');
  assert.equal(matchJobResult(savedRouted, 'https://acme.example/careers#/jobs/2').reason, 'conflict');
});

test('a Greenhouse company slug fits an employer host only as a whole name', () => {
  const employer = slug => matchJob([{ id: 'emp', url: 'https://careers.acme.example/openings?gh_jid=10001' }], `https://boards.greenhouse.io/embed/job_app?for=${slug}&token=10001`)?.id ?? null;
  assert.equal(employer('acme'), 'emp');
  assert.equal(employer('ac'), null, '"ac" is only part of careers.acme.example');
  assert.equal(employer('acm'), null);
  assert.equal(employer('careers'), null, 'a generic label is not a company');
  const hyphen = slug => matchJob([{ id: 'emp', url: 'https://acme-inc.example/jobs?gh_jid=10001' }], `https://boards.greenhouse.io/embed/job_app?for=${slug}&token=10001`)?.id ?? null;
  assert.equal(hyphen('acme'), 'emp', 'a whole hyphen-separated part');
  assert.equal(hyphen('acme-inc'), 'emp');
  assert.equal(hyphen('acmeinc'), 'emp');
  assert.equal(hyphen('me'), null);
});

// Round 5 audit (Claude P2-1): parameters an application site adds to say how it is
// being shown (embedded, in an iframe, through which link) are not the posting's
// identity, so a role saved at the bare path still matches. Identity parameters still
// conflict.
test('benign ATS and embed parameters match the bare saved role; identity parameters still conflict', () => {
  const lever = [{ id: 'lever', url: 'https://jobs.lever.co/acme/3f2a1b4c-0000-4000-8000-000000000001/apply' }];
  assert.equal(matchJob(lever, 'https://jobs.lever.co/acme/3f2a1b4c-0000-4000-8000-000000000001/apply?lever-via=xyz')?.id, 'lever');
  const workday = [{ id: 'wd', url: 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Boston/Engineer_R123/apply' }];
  assert.equal(matchJob(workday, 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Boston/Engineer_R123/apply?from=y')?.id, 'wd');
  const ashby = [{ id: 'ashby', url: 'https://jobs.ashbyhq.com/acme/1b2c3d4e/application' }];
  assert.equal(matchJob(ashby, 'https://jobs.ashbyhq.com/acme/1b2c3d4e/application?embed=js')?.id, 'ashby');
  const icims = [{ id: 'icims', url: 'https://careers-acme.icims.com/jobs/1234/engineer/job' }];
  assert.equal(matchJob(icims, 'https://careers-acme.icims.com/jobs/1234/engineer/job?in_iframe=1')?.id, 'icims');
  assert.equal(matchJob(icims, 'https://careers-acme.icims.com/jobs/1234/engineer/job?mode=job&iis=Job+Board&in_iframe=1')?.id, 'icims');
  const bare = [{ id: 'bare', url: 'https://acme.example/careers/apply' }];
  assert.equal(matchJob(bare, 'https://acme.example/careers/apply?trk=abc')?.id, 'bare');
  for (const url of [
    'https://acme.example/careers/apply?token=ABC12',
    'https://acme.example/careers/apply?posting=aa',
    'https://acme.example/careers/apply?trk=abc&posting=aa',
    'https://acme.example/careers/apply?job=7',
    'https://acme.example/careers/apply?id=7',
    'https://acme.example/careers/apply?career_job_req_id=7',
    'https://acme.example/careers/apply?opportunityId=7',
  ]) assert.equal(matchJobResult(bare, url).reason, 'conflict', url);
});

test('POST /api/extension/questions saves non-sensitive portal questions, deduplicates, and filters sensitive labels', async () => {
  const deps = await approvedWorkspace();
  const first = await callApi(deps, 'POST', '/api/extension/questions', {
    jobId: deps.approvedId,
    questions: [
      { label: 'Describe a hard reliability bug you fixed *', required: true },
      { label: 'Expected salary', required: false },
      { label: 'Are you authorized to work in the United States?', required: true },
    ],
  });
  assert.equal(first.status, 200);
  assert.equal(first.json.added, 1);
  assert.equal(first.json.total, 1);

  // Sending a punctuation-variant duplicate does not duplicate the stored question.
  const second = await callApi(deps, 'POST', '/api/extension/questions', {
    jobId: deps.approvedId,
    questions: [
      { label: 'Describe a hard reliability bug you fixed (Required)', required: true },
      { label: 'What excites you about our robotics hardware?', required: false },
    ],
  });
  assert.equal(second.status, 200);
  assert.equal(second.json.added, 1);
  assert.equal(second.json.total, 2);

  const saved = (await deps.workspace.load()).jobs.find(j => j.id === deps.approvedId);
  assert.equal(saved.portalQuestions.length, 2);
  assert.ok(saved.approvedHash, 'saving portal questions leaves existing packet approval intact');

  // Sensitive-only payloads are rejected cleanly.
  const sensitiveOnly = await callApi(deps, 'POST', '/api/extension/questions', {
    jobId: deps.approvedId,
    questions: [{ label: 'Desired compensation', required: true }],
  });
  assert.equal(sensitiveOnly.status, 400);
});
