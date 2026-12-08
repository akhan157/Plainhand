// Company board links: every supported board's real-world URL shapes, discovery
// requests per provider, safe redirect handling and failure messages. No network:
// discovery runs against an injected fetcher.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boardUrl, boardProvider, discover, discoveryRequest, UNSUPPORTED_BOARD } from '../plainhand/jobs.mjs';

const BOARDS = [
  // Greenhouse: classic, new and EU hosts, a posting, the embed and the public API.
  ['https://boards.greenhouse.io/acme', 'https://boards.greenhouse.io/acme', 'greenhouse'],
  ['https://job-boards.greenhouse.io/acme/', 'https://job-boards.greenhouse.io/acme', 'greenhouse'],
  ['https://job-boards.greenhouse.io/acme/jobs/4020305008?gh_src=abc#apply', 'https://job-boards.greenhouse.io/acme', 'greenhouse'],
  ['https://job-boards.eu.greenhouse.io/acme/jobs/1', 'https://job-boards.eu.greenhouse.io/acme', 'greenhouse'],
  ['https://boards.eu.greenhouse.io/acme', 'https://job-boards.eu.greenhouse.io/acme', 'greenhouse'],
  ['https://boards.greenhouse.io/embed/job_board?for=acme', 'https://boards.greenhouse.io/acme', 'greenhouse'],
  ['https://boards.greenhouse.io/embed/job_app?for=acme&token=123', 'https://boards.greenhouse.io/acme', 'greenhouse'],
  ['https://boards-api.greenhouse.io/v1/boards/acme/jobs', 'https://job-boards.greenhouse.io/acme', 'greenhouse'],
  ['http://boards.greenhouse.io/acme', 'https://boards.greenhouse.io/acme', 'greenhouse'],
  ['job-boards.greenhouse.io/acme', 'https://job-boards.greenhouse.io/acme', 'greenhouse'],
  ['  HTTPS://Job-Boards.Greenhouse.io/acme  ', 'https://job-boards.greenhouse.io/acme', 'greenhouse'],
  // Lever: US and EU boards, postings, apply pages and the public API.
  ['https://jobs.lever.co/acme', 'https://jobs.lever.co/acme', 'lever'],
  ['https://jobs.lever.co/acme/0168ad29-2fd8-4c91-865c-b9fff8aa30c1/apply?lever-source=LinkedIn', 'https://jobs.lever.co/acme', 'lever'],
  ['https://jobs.eu.lever.co/acme/', 'https://jobs.eu.lever.co/acme', 'lever'],
  ['https://api.lever.co/v0/postings/acme?mode=json', 'https://jobs.lever.co/acme', 'lever'],
  ['https://api.eu.lever.co/v0/postings/acme', 'https://jobs.eu.lever.co/acme', 'lever'],
  // Ashby: board, posting, application page and API.
  ['https://jobs.ashbyhq.com/acme', 'https://jobs.ashbyhq.com/acme', 'ashby'],
  ['https://jobs.ashbyhq.com/acme/8fb1615c-34bf-47c4-a1d1-b7b2f836bbd3/application?utm_source=x', 'https://jobs.ashbyhq.com/acme', 'ashby'],
  ['https://api.ashbyhq.com/posting-api/job-board/acme', 'https://jobs.ashbyhq.com/acme', 'ashby'],
  // Workable: board, posting, the legacy <slug>.workable.com host.
  ['https://apply.workable.com/acme/', 'https://apply.workable.com/acme', 'workable'],
  ['https://apply.workable.com/acme/j/81B46579FE/', 'https://apply.workable.com/acme', 'workable'],
  ['https://acme.workable.com', 'https://apply.workable.com/acme', 'workable'],
  // SmartRecruiters: careers and jobs hosts, a posting, one-click and the API.
  ['https://careers.smartrecruiters.com/Acme1', 'https://jobs.smartrecruiters.com/Acme1', 'smartrecruiters'],
  ['https://jobs.smartrecruiters.com/Acme1/744000165679613-associate-director', 'https://jobs.smartrecruiters.com/Acme1', 'smartrecruiters'],
  ['https://jobs.smartrecruiters.com/oneclick-ui/company/Acme1/publication/9ce6a8ab?dcr_ci=Acme1', 'https://jobs.smartrecruiters.com/Acme1', 'smartrecruiters'],
  ['https://api.smartrecruiters.com/v1/companies/Acme1/postings', 'https://jobs.smartrecruiters.com/Acme1', 'smartrecruiters'],
  // Recruitee: tenant subdomain, an offer page and the API.
  ['https://acme.recruitee.com', 'https://acme.recruitee.com/', 'recruitee'],
  ['https://acme.recruitee.com/o/backend-engineer?source=x', 'https://acme.recruitee.com/', 'recruitee'],
  ['https://acme.recruitee.com/api/offers/', 'https://acme.recruitee.com/', 'recruitee'],
];

test('every supported board link becomes its board root and provider', () => {
  for (const [input, root, provider] of BOARDS) {
    assert.equal(boardUrl(input), root, input);
    assert.equal(boardProvider('Acme', input)?.id, provider, input);
  }
});

test('links that are not a readable board are refused', () => {
  for (const input of [
    '', '   ', 'not a url', 'ftp://jobs.lever.co/acme', 'javascript:alert(1)',
    'https://careers.example.com/jobs', 'https://www.linkedin.com/jobs/view/1', 'https://www.indeed.com/viewjob?jk=1',
    'https://jobs.lever.co/', 'https://jobs.lever.co:8443/acme', 'https://user:pw@jobs.lever.co/acme',
    'https://jobs.lever.co/a$b', 'https://evil.example/jobs.lever.co/acme', 'https://jobs.lever.co.evil.example/acme',
    'https://boards.greenhouse.io/embed/job_board', 'https://boards-api.greenhouse.io/v1/other/acme',
    'https://api.lever.co/v1/acme', 'https://api.ashbyhq.com/other/acme',
    'https://jobs.workable.com/view/abc', 'https://www.workable.com/', 'https://apply.workable.com/j/ABC123',
    'https://api.smartrecruiters.com/v2/acme', 'https://app.recruitee.com/', 'https://www.recruitee.com/',
    'https://evil.example/?u=acme.recruitee.com',
  ]) {
    assert.equal(boardProvider('Acme', input), null, input);
  }
  assert.match(UNSUPPORTED_BOARD, /own careers page/);
  assert.match(UNSUPPORTED_BOARD, /Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee or Workday/);
});

// A fetcher that answers by URL and records every request.
function fakeFetch(routes) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    const route = typeof routes === 'function' ? routes(url) : routes[url];
    if (!route) return new Response('missing', { status: 404 });
    if (route.redirect) return new Response(null, { status: route.status || 302, headers: { location: route.redirect } });
    return new Response(typeof route.body === 'string' ? route.body : JSON.stringify(route.body), { status: route.status || 200 });
  };
  return { calls, fetcher };
}

test('discovery reads each provider from its public API and keeps real posting links', async () => {
  const cases = [
    ['https://boards.eu.greenhouse.io/acme', 'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
      { jobs: [{ title: 'Engineer', absolute_url: 'https://job-boards.eu.greenhouse.io/acme/jobs/1', location: { name: 'Berlin' } }] },
      { title: 'Engineer', url: 'https://job-boards.eu.greenhouse.io/acme/jobs/1', location: 'Berlin' }],
    ['https://jobs.eu.lever.co/acme/123', 'https://api.eu.lever.co/v0/postings/acme',
      [{ text: 'Engineer', hostedUrl: 'https://jobs.eu.lever.co/acme/1', categories: { location: 'Madrid' } }],
      { title: 'Engineer', url: 'https://jobs.eu.lever.co/acme/1', location: 'Madrid' }],
    ['https://jobs.ashbyhq.com/acme/1/application', 'https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true',
      { jobs: [{ title: 'Engineer', jobUrl: 'https://jobs.ashbyhq.com/acme/1', location: 'Remote' }] },
      { title: 'Engineer', url: 'https://jobs.ashbyhq.com/acme/1', location: 'Remote' }],
    ['acme.workable.com', 'https://apply.workable.com/acme/jobs.md',
      '| Title | Department | Location | Type | Salary | Posted | Details |\n|---|---|---|---|---|---|---|\n| Engineer | Eng | Paris | Full-time | | 2026-11-01 | [View](https://apply.workable.com/acme/jobs/view/AB12.md) |',
      { title: 'Engineer', url: 'https://apply.workable.com/acme/j/AB12/', location: 'Paris' }],
    ['https://careers.smartrecruiters.com/Acme1', 'https://api.smartrecruiters.com/v1/companies/Acme1/postings?limit=100&offset=0&status=PUBLIC',
      { content: [{ id: '744', name: 'Engineer', ref: 'https://api.smartrecruiters.com/v1/companies/Acme1/postings/744', location: { fullLocation: 'Pune, India' } }] },
      { title: 'Engineer', url: 'https://jobs.smartrecruiters.com/Acme1/744', location: 'Pune, India' }],
    ['http://acme.recruitee.com/o/engineer', 'https://acme.recruitee.com/api/offers/',
      { offers: [{ title: 'Engineer', careers_url: 'https://careers.acme.example.com/o/engineer', city: 'Utrecht', country: 'Netherlands' }] },
      { title: 'Engineer', url: 'https://careers.acme.example.com/o/engineer', location: 'Utrecht, Netherlands' }],
  ];
  for (const [link, api, body, expected] of cases) {
    const { calls, fetcher } = fakeFetch({ [api]: { body } });
    const jobs = await discover({ name: 'Acme', url: link }, '', '', { fetcher });
    assert.deepEqual(calls.map(c => c.url), [api], link);
    assert.equal(calls[0].init.redirect, 'manual', 'redirects are checked by Plainhand, not followed blindly');
    assert.deepEqual(jobs, [{ ...expected, company: 'Acme' }], link);
  }
  // A link that is not a board is read as a careers page; a job board is refused before any request.
  await assert.rejects(discover({ name: 'Acme', url: 'https://www.linkedin.com/jobs/view/1' }, '', '', { fetcher: () => assert.fail('no request') }), /does not read job boards/);
});

test('discovery follows a redirect only to another board API endpoint', async () => {
  const start = 'https://boards-api.greenhouse.io/v1/boards/old/jobs';
  const moved = 'https://boards-api.greenhouse.io/v1/boards/new/jobs';
  const followed = fakeFetch({ [start]: { redirect: '/v1/boards/new/jobs', status: 301 }, [moved]: { body: { jobs: [] } } });
  assert.equal((await discoveryRequest(start, { fetcher: followed.fetcher })).status, 200);
  assert.deepEqual(followed.calls.map(c => c.url), [start, moved]);

  for (const location of ['https://evil.example/jobs', 'http://boards-api.greenhouse.io/v1/boards/new/jobs', 'https://127.0.0.1/', 'https://169.254.169.254/latest/meta-data', 'https://boards-api.greenhouse.io:8443/x', 'https://user@boards-api.greenhouse.io/x']) {
    const refused = fakeFetch({ [start]: { redirect: location } });
    await assert.rejects(discoveryRequest(start, { fetcher: refused.fetcher }), /Unsupported discovery endpoint/, location);
    assert.equal(refused.calls.length, 1, `${location} is never requested`);
  }

  const loop = fakeFetch(() => ({ redirect: start }));
  await assert.rejects(discoveryRequest(start, { fetcher: loop.fetcher }), /redirected too many times/);
  assert.equal(loop.calls.length, 4);
  await assert.rejects(discoveryRequest('https://evil.example/', { fetcher: () => assert.fail('no request') }), /Unsupported discovery endpoint/);
});

test('discovery explains a missing board and a failing source', async () => {
  const missing = fakeFetch({});
  await assert.rejects(discover({ name: 'Acme', url: 'https://jobs.lever.co/nosuchboard' }, '', '', { fetcher: missing.fetcher }), /No public board was found at that link/);
  const ashby = fakeFetch({});
  await assert.rejects(discover({ name: 'Acme', url: 'https://jobs.ashbyhq.com/nosuchboard' }, '', '', { fetcher: ashby.fetcher }), /No public board was found/);
  assert.equal(ashby.calls.length, 1, 'a missing Ashby board is not retried');
  const down = fakeFetch(() => ({ status: 503, body: 'down' }));
  await assert.rejects(discover({ name: 'Acme', url: 'https://jobs.lever.co/acme' }, '', '', { fetcher: down.fetcher }), /HTTP 503\. Retry later/);
});

test('discovery filters by title terms and location', async () => {
  const api = 'https://api.lever.co/v0/postings/acme';
  const { fetcher } = fakeFetch({ [api]: { body: [
    { text: 'Backend Engineer', hostedUrl: 'https://jobs.lever.co/acme/1', categories: { location: 'Berlin' } },
    { text: 'Designer', hostedUrl: 'https://jobs.lever.co/acme/2', categories: { location: 'Berlin' } },
    { text: 'Frontend Engineer', hostedUrl: 'https://jobs.lever.co/acme/3', categories: { location: 'Paris' } },
  ] } });
  const jobs = await discover({ name: 'Acme', url: 'https://jobs.lever.co/acme' }, 'engineer, product', 'berlin', { fetcher });
  assert.deepEqual(jobs.map(j => j.title), ['Backend Engineer']);
});
