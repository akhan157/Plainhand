// Reading a company's own careers page: safe fetching, board detection and posting links.
import test from 'node:test';
import assert from 'node:assert/strict';
import { botWall, BLOCKED_SOURCE, careersPageJobs, careersPageUrl, detectBoards, fetchPage, jsonLdJobs, linkJobs, pageJobs, postingLink, sourceUrl } from '../core/discovery/careers-page.mjs';
import { publicLookup } from '../core/net/public-web.mjs';

// `.example` never resolves, so these hosts count as public without touching the network.
const PAGE = 'https://acme.example/careers';
const html = body => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const redirect = (location, status = 302) => new Response(null, { status, headers: { location } });
const fetcherFor = routes => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, method: options.method, redirect: options.redirect });
    const route = routes[url];
    if (!route) throw new Error(`unexpected fetch ${url}`);
    return typeof route === 'function' ? route(url, options) : route.clone();
  };
  return Object.assign(fetcher, { calls });
};

test('careers page addresses: https added, unsafe and job-board addresses refused', () => {
  assert.equal(careersPageUrl('acme.example/careers'), 'https://acme.example/careers');
  assert.equal(careersPageUrl(' https://acme.example/jobs?utm_source=x#open '), 'https://acme.example/jobs');
  assert.throws(() => careersPageUrl('http://acme.example/careers'), /https:\/\//);
  assert.throws(() => careersPageUrl('https://user:pw@acme.example/careers'), /sign-in name, password or port/);
  assert.throws(() => careersPageUrl('https://acme.example:8443/careers'), /port/);
  assert.throws(() => careersPageUrl('ftp://acme.example/careers'), /full address/);
  assert.throws(() => careersPageUrl('careers'), /full address/);
  for (const url of ['https://localhost/careers', 'https://127.0.0.1/careers', 'https://10.0.0.8/jobs', 'https://192.168.1.2/', 'https://169.254.169.254/latest/meta-data', 'https://intranet.internal/careers', 'https://[::1]/careers'])
    assert.throws(() => careersPageUrl(url), /public careers page/, url);
  for (const url of ['https://www.linkedin.com/jobs/view/123', 'https://www.indeed.com/viewjob?jk=abc', 'glassdoor.com/Jobs/acme', 'https://www.ziprecruiter.com/c/Acme/Jobs', 'https://www.monster.com/jobs', 'https://wellfound.com/company/acme/jobs'])
    assert.throws(() => careersPageUrl(url), err => err.message === BLOCKED_SOURCE, url);
});

test('every redirect hop is checked: private hosts, plain http, job boards, loops and long chains stop', async () => {
  const ok = fetcherFor({ [PAGE]: redirect('/jobs'), 'https://acme.example/jobs': html('<p>jobs</p>') });
  const page = await fetchPage(PAGE, { fetcher: ok });
  assert.equal(page.url, 'https://acme.example/jobs');
  assert.ok(ok.calls.every(c => c.method === 'GET' && c.redirect === 'manual'), 'GET only, redirects followed by hand');

  for (const [target, message] of [
    ['https://127.0.0.1/admin', /private network/], ['https://169.254.169.254/latest/meta-data/', /private network/],
    ['https://localhost/', /private network/], ['https://[::ffff:10.0.0.1]/', /private network/],
    ['http://acme.example/jobs', /not HTTPS/], ['https://acme.example:444/jobs', /custom port/],
    ['https://www.linkedin.com/jobs/', /job board it does not read/],
  ]) {
    const fetcher = fetcherFor({ [PAGE]: redirect(target) });
    await assert.rejects(fetchPage(PAGE, { fetcher }), message, target);
    assert.equal(fetcher.calls.length, 1, `${target} is never requested`);
  }
  await assert.rejects(fetchPage(PAGE, { fetcher: fetcherFor({ [PAGE]: redirect('/a'), 'https://acme.example/a': redirect('/careers') }) }), /loop/);
  const chain = {};
  for (let i = 0; i < 10; i++) chain[i ? `https://acme.example/${i}` : PAGE] = redirect(`/${i + 1}`);
  await assert.rejects(fetchPage(PAGE, { fetcher: fetcherFor(chain), maxRedirects: 3 }), /too many times/);
  await assert.rejects(fetchPage('https://10.1.2.3/careers', { fetcher: fetcherFor({}) }), /private network/);
});

test('a huge page is cut off at the byte cap and a slow one times out', async () => {
  let pulled = 0, cancelled = false;
  const endless = new ReadableStream({ pull(controller) { pulled++; controller.enqueue(new TextEncoder().encode('<p>' + 'x'.repeat(16 * 1024) + '</p>')); }, cancel() { cancelled = true; } });
  const page = await fetchPage(PAGE, { fetcher: async () => new Response(endless, { headers: { 'content-type': 'text/html' } }), maxBytes: 100 * 1024 });
  assert.equal(page.truncated, true);
  assert.ok(Buffer.byteLength(page.html) <= 100 * 1024);
  assert.ok(cancelled && pulled < 20, 'the rest of the body is never read');

  const hanging = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  // AbortSignal.timeout does not hold the process open; a real socket would.
  const hold = setTimeout(() => {}, 5000);
  await assert.rejects(fetchPage(PAGE, { fetcher: hanging, timeoutMs: 50 }), /took too long/);
  clearTimeout(hold);
  await assert.rejects(fetchPage(PAGE, { fetcher: async () => new Response('%PDF', { headers: { 'content-type': 'application/pdf' } }) }), /not a web page/);
  await assert.rejects(fetchPage(PAGE, { fetcher: async () => new Response('gone', { status: 404 }) }), /No page was found/);
});

test('supported boards are found in iframes, embed scripts, links and API calls', () => {
  const page = `
    <iframe src="https://boards.greenhouse.io/embed/job_board?for=acmeco&amp;b=https%3A%2F%2Facme.example"></iframe>
    <script src="https://boards.greenhouse.io/embed/job_board/js?for=acmeco"></script>
    <a href="https://boards.greenhouse.io/ai_opt_out_request/job_post/1">AI opt out</a>
    <a href="https://jobs.lever.co/partner">A partner is hiring</a>`;
  assert.deepEqual(detectBoards(page, 'Acme'), ['https://boards.greenhouse.io/acmeco', 'https://jobs.lever.co/partner'], 'most-mentioned board first; opt-out links are not boards');
  assert.deepEqual(detectBoards('{"url":"https:\\/\\/jobs.ashbyhq.com\\/acme\\/0f6f0e7e-1111-2222-3333-444455556666"}'), ['https://jobs.ashbyhq.com/acme']);
  assert.deepEqual(detectBoards('fetch("https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true")'), ['https://boards.greenhouse.io/acme']);
  assert.deepEqual(detectBoards('<a href="https://api.lever.co/v0/postings/acme?mode=json">'), ['https://jobs.lever.co/acme']);
  assert.deepEqual(detectBoards('<a href="https://apply.workable.com/acme/j/ABC123/">'), ['https://apply.workable.com/acme']);
  assert.deepEqual(detectBoards('<a href="https://jobs.smartrecruiters.com/Acme1/744000012345">'), ['https://jobs.smartrecruiters.com/Acme1']);
  assert.deepEqual(detectBoards('<script src="https://acme.recruitee.com/embed.js"></script>'), ['https://acme.recruitee.com/']);
  assert.deepEqual(detectBoards('<a href="https://www.linkedin.com/company/acme/jobs">'), []);
});

test('JSON-LD job postings, lists and graphs are read with their locations', () => {
  const ld = obj => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
  const page = ld({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Data Analyst', url: '/careers/data-analyst-1', jobLocation: { '@type': 'Place', address: { addressLocality: 'Boston', addressRegion: 'MA', addressCountry: 'US' } } }) +
    ld({ '@graph': [{ '@type': 'Organization', name: 'Acme' }, { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', item: { '@type': 'JobPosting', title: 'Support Lead &amp; Trainer', url: 'https://acme.example/careers/support-lead', jobLocationType: 'TELECOMMUTE' } }] }] }) +
    ld([{ '@type': ['JobPosting'], name: 'Designer', sameAs: 'https://acme.example/careers/designer-7', hiringOrganization: { name: 'Acme Labs' } }]) +
    '<script type="application/ld+json">{ not json</script>' +
    ld({ '@type': 'JobPosting', title: 'No link' });
  assert.deepEqual(jsonLdJobs(page, PAGE, 'Acme'), [
    { title: 'Data Analyst', url: 'https://acme.example/careers/data-analyst-1', company: 'Acme', location: 'Boston, MA, US' },
    { title: 'Support Lead & Trainer', url: 'https://acme.example/careers/support-lead', company: 'Acme', location: 'Remote' },
    { title: 'Designer', url: 'https://acme.example/careers/designer-7', company: 'Acme Labs', location: '' },
  ]);
});

const CUSTOM_PAGE = `<!doctype html><html><head><title>Careers at Acme</title></head><body>
  <header><nav><a href="/careers">Careers</a><a href="/about">About</a><a href="/careers/benefits">Benefits</a><a href="/careers/jobs/view-all">View all jobs</a></nav></header>
  <main>
    <a href="/careers?page=2">Next</a><a href="/careers/jobs?department=sales">Sales</a><a href="/careers/engineering">Engineering</a>
    <a href="/careers/life-at-acme">Life at Acme</a><a href="/careers/search">Search jobs</a><a href="/fr-fr/careers/jobs/">Français</a>
    <ul>
      <li><a href="/careers/senior-data-engineer-4012"><div><h3>Senior Data Engineer</h3></div><div><span class="job-location">Berlin, Germany</span><span>Learn more</span> →</div></a></li>
      <li><a href="/careers/0f6f0e7e-1111-2222-3333-444455556666"><span>Account <b>Executive</b>, Growth</span></a><p class="role-location">Remote (US)</p></li>
      <li><a href="/careers/product-designer-ux"><span>Read more</span></a></li>
      <li><a href="https://boards.greenhouse.io/acme/jobs/5551234?gh_jid=5551234">Security Engineer</a></li>
      <li><a href="/careers/apply?gh_jid=777">Support Specialist</a></li>
      <li><a href="/careers/senior-data-engineer-4012?utm_source=list">Senior Data Engineer</a></li>
      <li><a href="https://www.linkedin.com/jobs/view/999">Recruiter, on LinkedIn</a></li>
      <li><a href="https://elsewhere.example/careers/sre-lead-12">Another company's SRE Lead</a></li>
      <li><a href="mailto:jobs@acme.example">Email us</a></li>
    </ul>
  </main>
  <footer><a href="/privacy">Privacy</a><a href="/careers/job-scam-awareness">Job scam awareness</a><a href="/careers/positions/terms-of-use">Terms</a></footer>
  <script>var x = '<a href="/careers/not-real-99">Fake</a>';</script>
</body></html>`;


test('posting links are kept and navigation, footer, filter, pagination and social links are not', () => {
  const jobs = pageJobs(CUSTOM_PAGE, PAGE, 'Acme');
  assert.deepEqual(jobs, [
    { title: 'Senior Data Engineer', url: 'https://acme.example/careers/senior-data-engineer-4012', company: 'Acme', location: 'Berlin, Germany' },
    { title: 'Account Executive, Growth', url: 'https://acme.example/careers/0f6f0e7e-1111-2222-3333-444455556666', company: 'Acme', location: 'Remote (US)' },
    { title: 'Product Designer UX', url: 'https://acme.example/careers/product-designer-ux', company: 'Acme', location: '' },
    { title: 'Security Engineer', url: 'https://boards.greenhouse.io/acme/jobs/5551234?gh_jid=5551234', company: 'Acme', location: '' },
    { title: 'Support Specialist', url: 'https://acme.example/careers/apply?gh_jid=777', company: 'Acme', location: '' },
  ]);
  assert.equal(linkJobs(CUSTOM_PAGE, PAGE, 'Acme').length, 6, 'the utm duplicate is found, then merged by pageJobs');
  assert.ok(postingLink('https://acme.wd5.myworkdayjobs.com/en-US/External/job/Boston/Analyst_R123', PAGE));
  assert.ok(postingLink('https://jobs.lever.co/acme/0f6f0e7e-1111-2222-3333-444455556666', PAGE));
  assert.ok(postingLink('https://careers.acme.example/positions/ops-manager-3', PAGE), 'a sibling subdomain of the same company counts');
  assert.ok(!postingLink('https://jobs.lever.co/acme', PAGE), 'a board root is a board, not a posting');
  assert.ok(!postingLink('https://acme.example/careers/teams', PAGE));
});

test('a bot check, sign-in wall or refusal gets a plain explanation', () => {
  assert.match(botWall('<title>Just a moment...</title><div id="cf-chl-widget">'), /bot check/);
  assert.match(botWall('<div class="g-recaptcha" data-sitekey="x"></div>'), /bot check/);
  assert.match(botWall('<script src="https://ct.captcha-delivery.com/c.js"></script>'), /bot check/);
  assert.match(botWall('<form><input type="password" name="pw"></form>'), /sign in/);
  assert.match(botWall('<p>Forbidden</p>', 403), /refused automated reading/);
  assert.equal(botWall('<p>We are hiring</p>'), null);
  assert.equal(botWall('<main>' + 'x'.repeat(40000) + '</main><form class="newsletter"><div class="g-recaptcha"></div></form>'), null, 'a newsletter captcha on a full page is not a wall');
});

test('a page with a supported board reads the board, and falls back to the page', async () => {
  const fetcher = fetcherFor({ [PAGE]: html('<iframe src="https://job-boards.greenhouse.io/embed/job_board?for=acme"></iframe><a href="/careers/old-role-1">Old role</a>') }), boards = [];
  await careersPageJobs({ name: 'Acme', url: PAGE }, { fetcher, discoverBoard: async b => { boards.push(b); return { jobs: [], limits: [] }; } });
  assert.deepEqual(boards, ['https://boards.greenhouse.io/acme']);
  const page = await careersPageJobs({ name: 'Acme', url: PAGE }, { fetcher, discoverBoard: async () => { throw new Error('404'); } });
  assert.deepEqual(page.jobs.map(j => j.title), ['Old role']);
  assert.equal(page.limits[0].kind, 'page', 'one web page is never called the whole list');
});
test('an empty or walled page says what to do next, and a bot check is never worked around', async () => {
  await assert.rejects(careersPageJobs({ name: 'Acme', url: PAGE }, { fetcher: fetcherFor({ [PAGE]: html('<div id="root"></div>') }) }), /found no roles in the page itself/);
  const walled = fetcherFor({ [PAGE]: new Response('<title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/h/b"></script>', { status: 403, headers: { 'content-type': 'text/html' } }) });
  await assert.rejects(careersPageJobs({ name: 'Acme', url: PAGE }, { fetcher: walled }), /bot check/); assert.equal(walled.calls.length, 1);
});
test('pages connect only to the address that passed the public check', async () => {
  for (const options of [{}, { all: true }]) assert.equal((await new Promise(done => publicLookup('localhost', options, error => done(error))))?.code, 'EPRIVATE');
});
