import test from 'node:test';
import assert from 'node:assert/strict';
import { answersForFields, cleanFields, canonicalChoice } from '../core/apply/form-matching.mjs';
import { matchJobResult } from '../core/apply/posting-match.mjs';
import { planForForm } from '../core/apply/answers.mjs';
import { approvedApp, FIELDS, scriptedAI, testApp } from './helpers/fixtures.mjs';
import { captureForm } from '../core/apply/answers.mjs';

const capture = (t, fields = FIELDS) => t.workspace.update(s => captureForm(s, s.jobs[0], { url: 'https://northwind.example/apply', fields }));

test('The form is read before approval, and drafted answers are labelled and must be read', async () => {
  const t = await testApp(); await capture(t); const by = rx => t.job().answers.find(a => rx.test(a.question));
  assert.equal(by(/First name/).answer, 'Riley'); assert.equal(by(/First name/).origin, 'profile'); assert.equal(by(/sponsorship/).sensitive, true); assert.equal(by(/sponsorship/).answer, '');
  await t.wait(await t.run('jobs.draft', { jobId: t.jobId })); await t.wait(await t.run('form.draft', { jobId: t.jobId, ids: [by(/process/).id] }));
  assert.equal(by(/process/).origin, 'ai'); assert.equal(by(/process/).reviewed, false);
  await assert.rejects(t.run('studio.approve', { jobId: t.jobId }), /Read the drafted answer/);
  await t.run('form.review', { jobId: t.jobId, answerId: by(/process/).id }); await t.run('studio.approve', { jobId: t.jobId });
  await t.run('form.answer', { jobId: t.jobId, answerId: by(/process/).id, answer: 'Something new.' }); assert.equal((await t.run('home')).jobs[0].packet.packet, 'stale');
});
test('Sensitive questions are never sent to the AI or filled in', async () => {
  const t = await testApp(); await capture(t); await t.wait(await t.run('form.draft', { jobId: t.jobId }));
  const sent = t.ai.calls.at(-1).data.questions.map(q => q.question).join(); assert.ok(!/sponsor|gender/i.test(sent));
  await t.workspace.update(s => { for (const a of s.jobs[0].answers) { a.answer ||= 'x'; a.reviewed = true; } });
  const plan = planForForm(t.state(), t.job(), FIELDS, { hasCover: true }); assert.equal(plan.answers.f8, undefined); assert.equal(plan.answers.f9, undefined); assert.equal(plan.left.find(l => l.key === 'f8').reason, 'yours');
});
test('Capturing twice keeps what was already answered', async () => {
  const t = await testApp(); await capture(t); const a = t.job().answers.find(x => /process/.test(x.question)); await t.run('form.answer', { jobId: t.jobId, answerId: a.id, answer: 'I fixed the rota.', remember: true });
  await capture(t, [...FIELDS, { key: 'f11', label: 'When can you start?', type: 'text' }]); assert.equal(t.job().answers.find(x => x.id === a.id).answer, 'I fixed the rota.'); assert.equal(t.state().answers.length, 1);
  const { jobId } = await t.run('jobs.add', { company: 'Second Co', title: 'Analyst', url: 'https://second.example/jobs/1' }); await t.workspace.update(s => captureForm(s, s.jobs.find(j => j.id === jobId), { fields: FIELDS }));
  assert.equal(t.state().jobs.find(j => j.id === jobId).answers.find(x => /process/.test(x.question)).origin, 'bank');
});
test('A draft never replaces an answer typed while it was being written', async () => {
  let release; const gate = new Promise(r => { release = r; }), t = await testApp({ ai: scriptedAI({ answers: async (d, usual) => { await gate; return usual(); } }) }); await capture(t);
  const a = t.job().answers.find(x => /process/.test(x.question)), task = await t.run('form.draft', { jobId: t.jobId }); await t.run('form.answer', { jobId: t.jobId, answerId: a.id, answer: 'Mine.' }); release(); await t.wait(task);
  assert.equal(t.job().answers.find(x => x.id === a.id).answer, 'Mine.');
});
test('Contact details stay out of other people’s fields', () => {
  const profile = { name: 'Riley Example', email: 'r@example.com', phone: '5125550142', location: 'Austin, TX', links: [], roles: [] };
  const out = answersForFields(cleanFields([{ key: 'a', label: 'Reference email', type: 'email' }, { key: 'b', label: 'Manager phone', type: 'tel' }, { key: 'c', label: 'Email', type: 'email', sectionContext: { label: 'Employment 1', index: 0, count: 2 } }, { key: 'd', label: 'Preferred name', type: 'text' }]), profile);
  assert.deepEqual(out, {});
});
test('Employment blocks are filled from the approved page', () => {
  const profile = { name: 'R E', links: [], roles: [{ kind: 'work', title: 'Analyst', org: 'Fabrikam', location: 'Austin, TX', dates: 'Jan 2021 – Present' }] }, f = (key, label) => ({ key, label, type: 'text', sectionContext: { label: 'Work Experience 1', index: 0, count: 1 } });
  const out = answersForFields(cleanFields([f('a', 'Company'), f('b', 'Job title'), f('c', 'From'), f('d', 'To')]), profile);
  assert.deepEqual(Object.values(out).map(v => v.value), ['Fabrikam', 'Analyst', '01/2021']);
});
test('Unreadable fields are refused', () => {
  for (const bad of [[], [{ key: '<x>', type: 'text' }], [{ key: 'a', type: 'password' }], [{ key: 'a', type: 'text' }, { key: 'a', type: 'text' }], Array.from({ length: 301 }, (_, i) => ({ key: `k${i}`, type: 'text' }))]) assert.throws(() => cleanFields(bad));
});
test('A page is matched to one saved job or none', () => {
  const jobs = [{ id: '1', url: 'https://boards.greenhouse.io/acme/jobs/123456' }, { id: '2', url: 'https://jobs.lever.co/acme/11111111-1111-4111-8111-111111111111' }, { id: '3', url: 'https://www.linkedin.com/jobs/view/998877665' }];
  const at = url => matchJobResult(jobs, url);
  assert.equal(at('https://jobs.lever.co/acme/11111111-1111-4111-8111-111111111111/apply').job.id, '2'); assert.equal(at('https://boards.greenhouse.io/embed/job_app?for=acme&token=123456').job.id, '1');
  assert.equal(at('https://boards.greenhouse.io/acme/jobs/999999').job, null); assert.equal(at('https://evil.example/?gh_jid=123456').job, null); assert.equal(at('https://www.linkedin.com/jobs/search').job, null);
});
test('The Manual Kit holds the approved packet and cannot send anything', async () => {
  const t = await approvedApp(), kit = await t.run('apply.kit', { jobId: t.jobId }), { bytes, name } = await t.service.kitFile(t.jobId), html = bytes.toString();
  assert.equal(kit.files.length, 2); assert.equal(kit.contact.find(c => c.label === 'Email').value, 'riley@example.com'); assert.match(kit.letter, /^Dear Hiring Team/); assert.match(name, /Kit\.html$/);
  assert.ok(html.includes((await t.service.file(t.jobId, 'resume')).bytes.toString('base64'))); assert.match(html, /default-src 'none'/); assert.ok(!/<form|fetch\(|XMLHttp|\.submit\(/.test(html));
});
test('Contact details answer only the fields that ask for them', () => {
  const profile = { name: 'Riley Example', email: 'r@example.com', phone: '5125550142', location: 'Austin, TX', links: ['github.com/riley', 'riley.example'], roles: [] };
  const answer = (label, type = 'text') => answersForFields(cleanFields([{ key: 'k', label, type }]), profile).k?.value;
  for (const label of ['Describe your experience with mobile development', 'Years of email marketing', 'Have you used GitHub Actions?', 'Tell us about a portfolio you managed']) assert.equal(answer(label, 'textarea'), undefined, label);
  assert.equal(answer('Phone number', 'tel'), profile.phone); assert.equal(answer('What is your mobile number?'), profile.phone);
  assert.equal(answer('Email address'), profile.email); assert.match(answer('GitHub URL'), /github\.com\/riley/); assert.match(answer('Portfolio or website'), /riley\.example/);
});
test('A state abbreviation is not read as a degree', () => {
  const choose = (label, options, value) => canonicalChoice({ type: 'radio', label, options }, value);
  assert.equal(choose('Location', ['Boston, MA', 'New York, NY'], 'Cambridge, MA'), '');
  assert.equal(choose('Location', ['Boston, MA', 'New York, NY'], 'Boston, MA'), 'Boston, MA');
  assert.equal(choose('Highest degree', ["Bachelor's degree", "Master's degree"], 'Economics, MA'), "Master's degree");
  assert.equal(choose('Level', ["Bachelor's degree", "Master's degree"], 'M.A. Economics'), "Master's degree");
});
