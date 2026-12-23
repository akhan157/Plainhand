import test from 'node:test';
import assert from 'node:assert/strict';
import { parseResume } from '../core/evidence/resume-parse.mjs';
import { factStanding } from '../core/evidence/facts.mjs';
import { RESUME, testApp } from './helpers/fixtures.mjs';
import { htmlToLines } from '../core/documents/docx-text.mjs';

test('A resume becomes roles and lines, copied and never reworded', () => {
  const { contact, roles, facts } = parseResume(RESUME);
  assert.deepEqual([contact.name, contact.email, contact.phone, contact.location], ['Riley Example', 'riley@example.com', '(512) 555-0142', 'Austin, TX']);
  assert.deepEqual(roles.map(r => [r.kind, r.title, r.org, r.dates]), [['work', 'Senior Operations Analyst', 'Fabrikam Logistics', 'Jan 2021 – Present'], ['work', 'Data Analyst', 'Contoso Health', '2018 – 2020'], ['project', '', 'Bus Finder', '2022'], ['education', 'B.S. Statistics', 'Example State University', '2018']]);
  for (const fact of facts) assert.ok(RESUME.replace(/\s+/g, ' ').includes(fact.text), fact.text);
  assert.equal(facts.filter(f => f.kind === 'bullet').length, 6);
});
test('Other common layouts are read too', () => {
  const { roles, facts } = parseResume('Sam Sample\n\nEmployment History\n\nAcme Corp | Boston, MA\nProduct Manager | Mar 2019 to Jun 2022\n- Launched a mobile app that reached 40,000 people in\n  its first year.\n- Ran weekly planning.\n\nShop Assistant at Corner Books\n2016 - 2018\n* Served customers.\n\nEducation\nB.A. History, Example College, 2016\n');
  assert.equal(roles[0].org, 'Acme Corp'); assert.equal(roles[0].title, 'Product Manager'); assert.equal(roles[0].location, 'Boston, MA');
  assert.equal(roles[1].title, 'Shop Assistant'); assert.equal(roles[1].org, 'Corner Books');
  assert.equal(facts[0].text, 'Launched a mobile app that reached 40,000 people in its first year.');
});
test('Every record has a stable ID, its exact source quote, figures and ownership', async () => {
  const t = await testApp({ job: false }), fact = t.fact(/routing model/);
  assert.match(fact.id, /^fact_/);
  assert.equal(fact.quote, fact.text); assert.equal(fact.basis, 'source'); assert.deepEqual(fact.metrics, ['18%']);
  assert.equal(t.fact(/14 reports/).ownership, 'took part');
  assert.equal(factStanding(t.state(), fact), 'source');
});
test('Importing the same resume twice adds nothing and keeps every ID', async () => {
  const t = await testApp({ job: false }), before = t.state().facts.map(f => f.id);
  await t.run('resume.import', { name: 'again.txt', text: `${RESUME}\nLANGUAGES\nSpanish\n` });
  const after = t.state().facts.map(f => f.id);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(after.length, before.length + 1);
  assert.equal(t.state().roles.length, 4);
});
test('Changing a record’s words makes them the candidate’s, not the source’s', async () => {
  const t = await testApp({ job: false }), fact = t.fact(/routing model/);
  await t.run('fact.edit', { factId: fact.id, text: 'Cut late deliveries by 25% by rebuilding the routing model in Python.' });
  assert.equal(factStanding(t.state(), t.fact(/25%/)), 'stated');
  await t.run('fact.edit', { factId: fact.id, text: fact.text });
  assert.equal(factStanding(t.state(), t.fact(/18%/)), 'stated', 'typed back by hand, it stays the candidate’s statement');
});
test('Adding a story leaves every evaluation and draft current', async () => {
  const t = await testApp();
  await t.wait(await t.run('jobs.draft', { jobId: t.jobId }));
  await t.run('fact.add', { kind: 'story', text: 'I once drove a night shift with dispatch to see why the routes failed.' });
  await t.run('fact.add', { kind: 'bullet', roleId: t.state().roles[1].id, text: 'Ran the weekly stock meeting.' });
  const [row] = (await t.run('home')).jobs, view = await t.run('studio', { jobId: t.jobId, kind: 'resume' });
  assert.deepEqual(row.evaluationChanges, []); assert.deepEqual(view.changes, []);
});
test('Changing one line marks only what rests on it', async () => {
  const t = await testApp();
  await t.wait(await t.run('jobs.draft', { jobId: t.jobId }));
  await t.run('fact.edit', { factId: t.fact(/4 clinics/).id, text: 'Tracked supply orders for 5 clinics.' });
  let [row] = (await t.run('home')).jobs;
  assert.deepEqual(row.evaluationChanges, [], 'no requirement rested on this line');
  assert.equal((await t.run('studio', { jobId: t.jobId, kind: 'resume' })).changes.length, 1);
  await t.run('fact.edit', { factId: t.fact(/30 SQL/).id, text: 'Wrote 35 SQL reports used by nurse managers.' });
  [row] = (await t.run('home')).jobs;
  assert.match(row.evaluationChanges[0], /a line in your record/);
});
test('Word files keep bullets and side-by-side dates', () => {
  assert.equal(htmlToLines('<table><tr><td><p>Analyst</p></td><td><p>2020</p></td></tr></table><ul><li>Did a thing</li></ul>'), 'Analyst    2020\n• Did a thing');
});
