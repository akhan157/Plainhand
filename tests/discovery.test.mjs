import test from 'node:test';
import assert from 'node:assert/strict';
import { compareLooks, discover, listingState } from '../core/discovery/discover.mjs';
import { locationMatches, parsePlaces, titleMatches } from '../core/discovery/match.mjs';
import { findSaved, postingIdentity } from '../core/discovery/identity.mjs';
import { testApp } from './helpers/fixtures.mjs';

const board = 'https://boards.greenhouse.io/acme';
const greenhouse = roles => async url => { assert.match(url, /greenhouse\.io/); return Response.json({ jobs: roles.map(([id, title, location, requisition]) => ({ id, title, location: { name: location }, absolute_url: `https://boards.greenhouse.io/acme/jobs/${id}`, requisition_id: requisition, content: 'A real job description that is long enough to be compared with a record, with several sentences in it.' })) }); };
const options = roles => ({ fetcher: greenhouse(roles), hostCheck: async () => false });

test('Titles match whole words, with exclusions', () => {
  for (const [title, filter, expected] of [['Internal Audit Manager', 'intern', false], ['Smart Home Lead', 'art', false], ['Data Analyst II', 'data analyst', true], ['Product Managers', 'product manager', true], ['Data-Analyst', 'data analyst', true], ['Senior Data Analyst Intern', 'data analyst, -intern', false], ['Internal Data Analyst', 'data analyst, -intern', true], ['Java Developer', 'javascript', false], ['C++ Engineer', 'c++', true], ['Anything', '', true]]) assert.equal(titleMatches(title, filter), expected, `${title} / ${filter}`);
});
test('"Boston, remote" is two places, and a state belongs to its city', () => {
  assert.equal(parsePlaces('Boston, remote').length, 2); assert.deepEqual(parsePlaces('Portland, OR, remote'), [{ city: 'portland', state: 'or' }, { remote: true }]);
  for (const [at, want, expected] of [['Boston, MA', 'Boston, remote', true], ['Remote (US)', 'Boston, remote', true], ['Chicago, IL', 'Boston, remote', false], ['Portland, ME', 'Portland, OR', false], ['Portland, OR', 'Portland, OR', true], ['Austin, Texas', 'TX', true], ['We work in Paris', 'IN', false], ['New York, NY; Austin, TX', 'Austin', true], ['Bostonia', 'Boston', false]]) assert.equal(locationMatches(at, want).match, expected, `${at} / ${want}`);
  assert.deepEqual(locationMatches('', 'Boston'), { match: true, unknown: true });
});
test('One posting keeps one identity across its links', () => {
  const a = postingIdentity({ url: 'https://boards.greenhouse.io/acme/jobs/123456?gh_src=x' }).postingId, b = postingIdentity({ url: 'https://job-boards.greenhouse.io/acme/jobs/123456' }).postingId; assert.equal(a, b);
  const saved = [{ id: '1', company: 'Acme, Inc', postingId: 'x:1', requisitionId: 'R-9' }]; assert.equal(findSaved(saved, { company: 'ACME INC', title: 'T', url: 'https://jobs.lever.co/acme/11111111-1111-4111-8111-111111111111', requisitionId: 'R-9' })?.id, '1'); assert.equal(findSaved(saved, { company: 'Other', title: 'T', requisitionId: 'R-9' }), null);
});
test('Everything matched is counted, and hidden results are disclosed', async () => {
  const roles = Array.from({ length: 30 }, (_, i) => [1000 + i, `Analyst ${i}`, 'Austin, TX']), out = await discover({ name: 'Acme', url: board }, { titles: 'analyst', limit: 10, ...options(roles) });
  assert.deepEqual([out.read, out.matched, out.jobs.length, out.complete], [30, 30, 10, true]); assert.match(out.limits[0].message, /10 of 30/); assert.equal(out.postingIds.length, 30, 'the comparison uses the whole board, not the shown slice');
});
test('"Gone" is only said when both looks read the whole board', () => {
  const full = ids => ({ complete: true, postingIds: ids }), part = ids => ({ complete: false, postingIds: ids });
  assert.deepEqual(compareLooks(full(['a', 'b']), full(['b', 'c'])), { comparable: true, gone: ['a'], added: ['c'] });
  for (const [x, y] of [[full(['a']), part(['b'])], [part(['a']), full(['b'])], [undefined, full(['b'])]]) { const r = compareLooks(x, y); assert.equal(r.comparable, false); assert.deepEqual(r.gone, []); }
  assert.equal(listingState({ postingId: 'a' }, full(['a']), full(['b'])), 'closed'); assert.equal(listingState({ postingId: 'a' }, full(['a']), part(['b'])), 'unknown'); assert.equal(listingState({ postingId: 'z' }, full(['a']), full(['b'])), 'unknown');
});
test('Follow a company, save a role once, and learn when it closes', async () => {
  let roles = [[111111, 'Operations Analyst', 'Austin, TX', 'R-1'], [222222, 'Internal Auditor', 'Austin, TX', 'R-2']];
  const t = await testApp({ resume: false, discoverOptions: { fetcher: (url, init) => greenhouse(roles)(url, init), hostCheck: async () => false }, lookupOptions: { fetch: async () => Response.json({ title: 'Operations Analyst', content: '&lt;p&gt;Plan routes &amp;amp; reports.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;3 years of SQL&lt;/li&gt;&lt;li&gt;Python, and clear writing for the dispatch team&lt;/li&gt;&lt;/ul&gt;' }) } }), { id } = await t.run('companies.add', { name: 'Acme', url: board });
  const first = await t.run('companies.look', { companyId: id, titles: 'analyst', places: 'austin' }); assert.equal(first.jobs.length, 1); assert.equal(first.jobs[0].isNew, false, 'nothing is new on a first look');
  const { jobId } = await t.run('companies.save-job', { companyId: id, postingId: first.jobs[0].postingId }); const saved = t.state().jobs.find(j => j.id === jobId); assert.match(saved.description, /^Plan routes & reports\.\n+- 3 years of SQL\n- Python/);
  assert.equal((await t.run('jobs.add', { company: 'Acme', title: 'Operations Analyst', url: 'https://job-boards.greenhouse.io/acme/jobs/111111' })).already, true);
  roles = [[222222, 'Internal Auditor', 'Austin, TX', 'R-2'], [333333, 'Sales Analyst', 'Remote', 'R-3']]; const second = await t.run('companies.look', { companyId: id, titles: 'analyst', places: '' });
  assert.equal(second.jobs[0].isNew, true); assert.equal(second.gone, 1); assert.equal(t.state().jobs.find(j => j.id === jobId).listing.state, 'closed');
});
test('A company’s own careers page is stored as a link', async () => {
  const t = await testApp({ resume: false }); await t.run('companies.add', { name: 'Acme', url: 'acme.example/careers' }); assert.equal((await t.run('companies'))[0].url, 'https://acme.example/careers');
  await assert.rejects(t.run('companies.add', { name: 'Acme', url: 'https://acme.example/careers' }), /already follow/); await assert.rejects(t.run('companies.add', { name: 'Acme', url: 'https://www.indeed.com/cmp/acme' }), /job boards/);
});
