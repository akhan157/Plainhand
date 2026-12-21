import { chromium } from 'playwright';
import { LocalAudioSolver, recaptchaFrame } from './solvers/local-audio.mjs';
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import { canonicalValue } from './presubmit.mjs';
import { pickComboboxOption } from './adapters/upstream/option-match.mjs';
import { isResumeLabel } from './adapters/upstream/resume-label.mjs';
import { setSubmissionGuard, notifyHeld } from './browser-guard.mjs';
import { readSubmitSignals } from './post-submit.mjs';
import { navigationSnapshot, executeNavigation } from './browser-driver.mjs';
import { extractForm } from './adapters/upstream/extract.mjs';
import { isSubmitControl } from './adapters/upstream/submit-guard.mjs';
import { collectHiddenText } from './posting-integrity.mjs';
import { ResumeTransfers } from './browser-transfers.mjs';
import { ashbySchemaRead } from './browser-schema.mjs';
import { fillNativeChoices } from './adapters/native-choices.mjs';
import { isSensitiveLabel } from './field-policy.mjs';
import { postingKey } from './posting-lookup.mjs';
import { pickCountryOption, pickNamedOption, pickDegreeOption, countryCode, countryAliases, schoolName, searchQueries } from './option-names.mjs';
import { AuditLog } from './audit.mjs';
import { careersPageJobs, pinnedFetch } from './careers-page.mjs';
export { isSensitiveLabel };
const transfers = new WeakMap();
const FIELD_SELECTOR = 'input,textarea,select,[role="combobox"],[contenteditable="true"]';
const formShape = fields => JSON.stringify(fields.map(f => [f.key, f.name, f.label, f.type, f.required, f.options, f.sectionContext]));
import greenhouse from '../providers/greenhouse.mjs';
import lever from '../providers/lever.mjs';
import ashby from '../providers/ashby.mjs';
import workable from '../providers/workable.mjs';
import smartrecruiters from '../providers/smartrecruiters.mjs';
import recruitee from '../providers/recruitee.mjs';
import { isBotCheck } from '../providers/_http.mjs';
import workday, { isWorkdaySearchUrl, workdayBoard } from '../providers/workday.mjs';

export const ATS_HOSTS = new Set(['boards.greenhouse.io', 'job-boards.greenhouse.io', 'job-boards.eu.greenhouse.io', 'jobs.lever.co', 'jobs.eu.lever.co', 'jobs.ashbyhq.com']);
const API_HOSTS = new Set(['boards-api.greenhouse.io', 'api.lever.co', 'api.ashbyhq.com']);
function portalAsset(url) {
  return url.hostname === 'job-boards.cdn.greenhouse.io' && (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/locales/')) ||
    url.hostname === 'api-geocode-earth-proxy.greenhouse.io' && url.pathname.startsWith('/v1/') ||
    /^s\d+-recruiting\.cdn\.greenhouse\.io$/.test(url.hostname) && url.pathname.startsWith('/external_greenhouse_job_boards/') ||
    url.hostname === 'cdn.lever.co' && /^\/(?:fonts|css|js|images)\//.test(url.pathname) ||
    url.hostname === 'cdn.ashbyprd.com' && /^\/(?:frontend_non_user|cdn_assets)\//.test(url.pathname) ||
    url.hostname === 'app.ashbyhq.com' && url.pathname.startsWith('/api/images/') ||
    /^[a-z0-9-]+\.myworkdaycdn\.com$/.test(url.hostname) && url.pathname.startsWith('/wday/asset/');
}
// Employer portals are public sites only: never loopback, private ranges or mDNS.
const PRIVATE_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.home\.arpa|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[[0-9a-f:.]*\])$/i;
const PRIVATE_RANGES = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) PRIVATE_RANGES.addSubnet(net, bits, 'ipv4');
// The local-use NAT64 prefix (64:ff9b:1::/48) reaches whatever the operator maps it to.
for (const [net, bits] of [['::', 127], ['::1', 128], ['64:ff9b:1::', 48], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE_RANGES.addSubnet(net, bits, 'ipv6');
const NAT64 = new BlockList();
NAT64.addSubnet('64:ff9b::', 96, 'ipv6');
// The well-known NAT64 prefix (64:ff9b::/96) carries an IPv4 address in its last 32 bits
// that the network's gateway connects to: 64:ff9b::a00:1 reaches 10.0.0.1. That address
// is checked, so a DNS64 network still reaches public sites.
function nat64Target(address) {
  if (!NAT64.check(address, 'ipv6')) return null;
  const tail = address.split(':').slice(-2);
  if (tail[1]?.includes('.')) return tail[1];
  const [high, low] = tail.map(part => parseInt(part || '0', 16));
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}
// True for a loopback, private, link-local or multicast IP address (IPv4-mapped IPv6
// included: BlockList matches IPv4 rules against ::ffff:a.b.c.d).
export const privateAddress = address => {
  const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
  if (PRIVATE_RANGES.check(address, family)) return true;
  const embedded = family === 'ipv6' && nat64Target(address);
  return Boolean(embedded) && PRIVATE_RANGES.check(embedded, 'ipv4');
};
const resolvedHosts = new Map();
// True when a hostname is, or resolves to, a loopback, private, link-local or
// multicast address. Checked on every browser request, so a public-looking name
// pointing at the candidate's own network is refused too.
export async function privateHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (PRIVATE_HOST.test(hostname)) return true;
  const blocked = privateAddress;
  if (isIP(host)) return blocked(host);
  if (!resolvedHosts.has(host)) {
    resolvedHosts.set(host, lookup(host, { all: true }).then(list => list.some(a => blocked(a.address)), () => false));
    setTimeout(() => resolvedHosts.delete(host), 60_000).unref();
  }
  return resolvedHosts.get(host);
}
export function jobUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a complete HTTPS job URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error('Use an HTTPS job URL without credentials or custom ports.');
  if (PRIVATE_HOST.test(url.hostname)) throw new Error('Use a public job URL; local and private addresses are not supported.');
  // Keep SPA hash routes (#/jobs/1, #!/jobs/1); drop plain page anchors (#apply).
  if (!/^#!?\/./.test(url.hash)) url.hash = '';
  for (const key of [...url.searchParams.keys()]) if (/^utm_|^ref$|^source$/i.test(key)) url.searchParams.delete(key);
  return url.href;
}
// Job boards whose terms prohibit automated use. Plainhand saves their postings but
// never opens them in its browser; applying goes to the employer's own site.
const BOARD_HOST = /(^|\.)(linkedin\.com|indeed\.com|glassdoor\.com|ziprecruiter\.com|monster\.com|simplyhired\.com|joinhandshake\.com|wellfound\.com)$/i;
export function isBoardUrl(value) { try { return BOARD_HOST.test(new URL(value).hostname); } catch { return false; } }
// Where the application browser goes: the employer's link for a board posting.
export function applicationTarget(job) {
  if (!isBoardUrl(job.url)) return job;
  if (!job.applyUrl) throw new Error(`Plainhand doesn't open ${new URL(job.url).hostname.replace(/^www\./, '')} pages. Add the employer's application link from the posting, then continue.`);
  if (isBoardUrl(job.applyUrl)) throw new Error('Use the employer’s own application link, not another job board page.');
  return { ...job, url: job.applyUrl };
}
export function supportedUrl(value) { return ATS_HOSTS.has(new URL(jobUrl(value)).hostname); }
// A portal is any public HTTPS hiring site. Known ATS hosts are fully supported;
// any other employer portal is supported on its own registrable domain, so its
// frames, assets and same-site endpoints load without widening writes.
export function portalRoot(value) {
  const hostname = new URL(value).hostname.toLowerCase();
  if (ATS_HOSTS.has(hostname)) return hostname;
  const parts = hostname.split('.');
  return parts.length <= 2 ? hostname : parts.slice(-2).join('.');
}
export function portalFrame(frameUrl, root) {
  try {
    const hostname = new URL(frameUrl).hostname.toLowerCase();
    return ATS_HOSTS.has(hostname) || (root && (hostname === root || hostname.endsWith('.' + root) || portalRoot(frameUrl) === root));
  } catch { return false; }
}
export async function browserAvailable() {
  let browser;
  try { browser = await chromium.launch({ headless: true }); return true; }
  catch { return false; }
  finally { await browser?.close(); }
}

const DISCOVERY_HOSTS = new Set([...API_HOSTS, 'api.eu.lever.co', 'apply.workable.com', 'api.smartrecruiters.com']);
function discoveryTarget(target) {
  const parsed = new URL(target);
  return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.port &&
    (DISCOVERY_HOSTS.has(parsed.hostname) || TENANT_HOST.test(parsed.hostname));
}
// Hosts with a per-company subdomain: <company>.recruitee.com and Workday's
// <tenant>.wd<N>.myworkdayjobs.com. Like every discovery host, they are checked to
// resolve to public addresses before each request.
const TENANT_HOST = /^[a-z0-9][a-z0-9-]*\.(?:recruitee\.com|wd\d{1,3}\.myworkdayjobs\.com)$/i;
const DISCOVERY_MAX_BYTES = 20 * 1024 * 1024;
// An honest client name. Node's default ("node") is refused by some boards' bot checks;
// Plainhand names itself and never poses as a browser.
export const DISCOVERY_USER_AGENT = 'Mozilla/5.0 (compatible; Plainhand job discovery)';
// Reads a response body up to a size cap, so a board cannot stream without end.
async function cappedText(response, maxBytes = DISCOVERY_MAX_BYTES) {
  const tooLarge = () => new Error('The job source sent more data than Plainhand reads from one board.');
  if (Number(response.headers?.get?.('content-length')) > maxBytes) throw tooLarge();
  if (typeof response.body?.getReader !== 'function') {
    const text = typeof response.text === 'function' ? await response.text() : JSON.stringify(await response.json());
    if (Buffer.byteLength(text) > maxBytes) throw tooLarge();
    return text;
  }
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel().catch(() => {}); throw tooLarge(); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
// Reuse the career-ops provider adapters behind a Plainhand-owned boundary. Adding a
// source and checking it use the same detection, so a board that is accepted can be read.
const BOARD_PROVIDERS = [greenhouse, lever, ashby, workable, smartrecruiters, recruitee, workday];
export const UNSUPPORTED_BOARD = 'Use a company’s own careers page (such as https://company.com/careers) or its Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee or Workday board. Job boards such as LinkedIn and Indeed are not supported.';
const BOARD_SLUG = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const GREENHOUSE_HOSTS = new Map([['boards.greenhouse.io', 'boards.greenhouse.io'], ['job-boards.greenhouse.io', 'job-boards.greenhouse.io'], ['job-boards.eu.greenhouse.io', 'job-boards.eu.greenhouse.io'], ['boards.eu.greenhouse.io', 'job-boards.eu.greenhouse.io']]);
const WORKABLE_RESERVED = new Set(['www', 'apply', 'jobs', 'api', 'help', 'resources', 'careers']);
// Any link people copy from a supported board (the board, one of its postings, an
// embed or the board's public API) becomes that board's root, so the same board is
// saved once and http:// or a missing scheme still works. null for anything else.
export function boardUrl(value) {
  let text = String(value || '').trim();
  if (text && !/^[a-z][a-z0-9+.-]*:/i.test(text)) text = 'https://' + text;
  let url;
  try { url = new URL(text); } catch { return null; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/\.$/, '');
  const [a, b, c] = url.pathname.split('/').filter(Boolean);
  const root = (base, slug) => slug && BOARD_SLUG.test(slug) ? `https://${base}/${slug}` : null;
  if (GREENHOUSE_HOSTS.has(host)) return root(GREENHOUSE_HOSTS.get(host), a === 'embed' ? url.searchParams.get('for') : a);
  if (host === 'boards-api.greenhouse.io') return a === 'v1' && b === 'boards' ? root('job-boards.greenhouse.io', c) : null;
  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') return root(host, a);
  if (host === 'api.lever.co' || host === 'api.eu.lever.co') return a === 'v0' && b === 'postings' ? root(host.replace(/^api\./, 'jobs.'), c) : null;
  if (host === 'jobs.ashbyhq.com') return root(host, a);
  if (host === 'api.ashbyhq.com') return a === 'posting-api' && b === 'job-board' ? root('jobs.ashbyhq.com', c) : null;
  if (host === 'apply.workable.com') return a === 'j' ? null : root(host, a);
  const workable = host.match(/^([a-z0-9][a-z0-9-]*)\.workable\.com$/);
  if (workable && !WORKABLE_RESERVED.has(workable[1])) return root('apply.workable.com', workable[1]);
  if (host === 'careers.smartrecruiters.com' || host === 'jobs.smartrecruiters.com') return root('jobs.smartrecruiters.com', a === 'oneclick-ui' && b === 'company' ? c : a);
  if (host === 'api.smartrecruiters.com') return a === 'v1' && b === 'companies' ? root('jobs.smartrecruiters.com', c) : null;
  if (/^[a-z0-9][a-z0-9-]*\.recruitee\.com$/.test(host) && !/^(www|app|api)\./.test(host)) return `https://${host}/`;
  // Workday: <tenant>.wd<N>.myworkdayjobs.com/<locale?>/<site>, from the list or one posting.
  const wd = workdayBoard(`https://${host}${url.pathname}`);
  if (wd) return wd.root;
  return null;
}
export function boardProvider(name, url) {
  const board = boardUrl(url);
  if (!board) return null;
  try { return BOARD_PROVIDERS.find(p => p.detect({ name, careers_url: board })) || null; } catch { return null; }
}
const MAX_DISCOVERY_REDIRECTS = 3;
// The transport board discovery uses by default: pinnedFetch, which connects only to the
// addresses that passed the public check. CLI tests that run a script end to end hand it
// their fake through this symbol, set by their --import preload.
const TEST_DISCOVERY_FETCH = Symbol.for('plainhand.test.discoveryFetch');
export const discoveryFetch = (target, init) => (globalThis[TEST_DISCOVERY_FETCH] || pinnedFetch)(target, init);
// Board APIs are read with GET. A redirect is followed only to another board API
// endpoint on a public address, checked again at every hop, so a board can move
// without discovery ever reaching an arbitrary or private host. The one POST is a
// Workday board's own job search: a small JSON body to exactly that endpoint, with
// no redirect followed. hostCheck is a test seam; production resolves DNS. The default
// fetcher (discoveryFetch) connects only to the addresses that passed the public check,
// so a name cannot resolve to a private address between the check and the connection.
export async function discoveryRequest(target, { timeoutMs = 30000, fetcher = discoveryFetch, hostCheck = privateHost, method = 'GET', body } = {}) {
  const signal = AbortSignal.timeout(Math.min(timeoutMs || 30000, 30000));
  const post = String(method).toUpperCase() === 'POST';
  if (!post && String(method).toUpperCase() !== 'GET') throw new Error('Unsupported discovery request.');
  if (post) {
    if (!isWorkdaySearchUrl(target) || typeof body !== 'string' || body.length > 2000) throw new Error('Unsupported discovery request.');
    try { JSON.parse(body); } catch { throw new Error('Unsupported discovery request.'); }
  }
  let next = target;
  for (let hop = 0; hop <= MAX_DISCOVERY_REDIRECTS; hop++) {
    if (!discoveryTarget(next) || await hostCheck(new URL(next).hostname)) throw new Error('Unsupported discovery endpoint.');
    const init = post
      ? { method: 'POST', body, redirect: 'manual', signal, headers: { 'user-agent': DISCOVERY_USER_AGENT, accept: 'application/json', 'content-type': 'application/json' } }
      : { redirect: 'manual', signal, headers: { 'user-agent': DISCOVERY_USER_AGENT, accept: 'application/json, text/markdown;q=0.9, */*;q=0.5' } };
    const response = await fetcher(next, init);
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (location) {
      if (post) throw new Error('Unsupported discovery endpoint.');
      next = new URL(location, next).href; continue;
    }
    if (response.status === 404 || response.status === 410) throw Object.assign(new Error('No public board was found at that link. Check the company name in the board link.'), { status: response.status });
    if (!response.ok) throw Object.assign(new Error(`The job source returned HTTP ${response.status}. Retry later.`), { status: response.status, retryAfter: response.headers?.get?.('retry-after'), botCheck: isBotCheck(response) });
    return response;
  }
  throw new Error('The job source redirected too many times.');
}
// options.fetcher replaces fetch (tests); options.render: false skips the browser
// fallback for careers pages (hosted mode).
export async function discover(source, filter = '', location = '', options = {}) {
  const { fetcher = discoveryFetch, hostCheck = privateHost } = options;
  const url = boardUrl(source.url);
  const provider = url && boardProvider(source.name, url);
  // Any other employer page is a careers page (plainhand/careers-page.mjs); a board it
  // embeds or links is read through the same providers below.
  if (!provider) return careersPageJobs(source, filter, location, { ...options, discoverBoard: board => discover({ ...source, url: board }, filter, location, options) });
  const entry = { name: source.name, careers_url: url };
  const terms = filter.toLowerCase().split(/[,\n]/).map(s => s.trim()).filter(Boolean);
  const read = async (target, options = {}) => cappedText(await discoveryRequest(target, { timeoutMs: options.timeoutMs, method: options.method, body: options.body, fetcher, hostCheck }));
  const jobs = await provider.fetch(entry, {
    transport: 'http',
    fetchJson: async (target, options = {}) => JSON.parse(await read(target, options)),
    fetchText: async (target, options = {}) => read(target, options),
    // A provider that searches server side (Workday) looks up each keyword itself.
    ...(provider.searchable ? { searchTerms: terms, schedule: options.workdaySchedule } : {}),
  });
  return jobs.filter(j => j.url && (!terms.length || terms.some(t => j.title.toLowerCase().includes(t))) && (!location || j.location.toLowerCase().includes(location.toLowerCase()))).slice(0, 100);
}

// Public ATS and the job's own portal root can receive browser navigation.
// Writes stay blocked except a scoped approved-resume attachment transfer.
const guardedRoots = new WeakMap();
// The employer's own site a board link redirected to for the same posting joins the
// hosts this browser may read and be interlocked on. Nothing else is widened.
export async function allowPortalRoot(context, root) {
  guardedRoots.get(context)?.add(root);
  await setSubmissionGuard(context, true, [...ATS_HOSTS, root]);
}
export async function guardBrowser(context, root = null) {
  const roots = new Set(root ? [root] : []);
  guardedRoots.set(context, roots);
  await setSubmissionGuard(context, true, [...ATS_HOSTS, ...roots]);
  if (!transfers.has(context)) transfers.set(context, new ResumeTransfers(context));
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (!['https:', 'data:', 'blob:'].includes(url.protocol)) return route.abort();
    if (url.protocol === 'https:' && await privateHost(url.hostname)) return route.abort();
    const challengeHost = url.hostname === 'www.google.com' && url.pathname.startsWith('/recaptcha/') || url.hostname === 'www.recaptcha.net' || url.hostname === 'www.gstatic.com' || url.hostname === 'hcaptcha.com' || url.hostname.endsWith('.hcaptcha.com') || url.hostname === 'challenges.cloudflare.com';
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method()) && !(challengeHost && req.method() === 'POST')) {
      if (ashbySchemaRead(req)) return route.fallback();
      const transfer = await transfers.get(context).allow(req);
      if (transfer) return route.fallback(transfer);
      transfers.get(context).refused(req);
      notifyHeld(req);
      return route.abort();
    }
    const portalHost = [...roots].some(host => url.hostname === host || url.hostname.endsWith('.' + host));
    // Portals load bundles, fonts and images from sibling infrastructure domains
    // (Workday: wd5.myworkday.com). Read-only static resources may come from any
    // HTTPS host; fetch/XHR stay restricted, so page code cannot pull arbitrary
    // endpoints. Writes remain blocked above.
    const staticAsset = ['GET', 'HEAD'].includes(req.method()) && ['script', 'stylesheet', 'font', 'image', 'media', 'manifest', 'texttrack', 'other'].includes(req.resourceType());
    if (url.protocol === 'https:' && !challengeHost && !portalHost && !portalAsset(url) && !staticAsset && ![...ATS_HOSTS, ...API_HOSTS, 'fonts.googleapis.com', 'fonts.gstatic.com', 'cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'ajax.googleapis.com', 'cdn.greenhouse.io', 'boards.cdn.greenhouse.io'].includes(url.hostname)) return route.abort();
    return route.fallback();
  });
}

// Whether the page's heading is this role, for a title the candidate may have edited:
// "Customer Success Manager (Chicago, company link)", "Senior Customer Success Manager",
// "Customer Success Manager, Mid-Market". The role is the words before a bracket, comma
// or dash tail; each of them must be on the page, or the page's whole heading must sit in
// the title. A different role ("Account Executive") still fails.
export function titleMatches(title, pageTitle) {
  const strip = text => String(text || '').toLowerCase().replace(/[(\[][^)\]]*[)\]]/g, ' ');
  const wordsOf = text => text.split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 3);
  const page = strip(pageTitle).replace(/&/g, ' and ');
  const pageWords = wordsOf(page);
  const role = strip(title).split(/\s+[-–—|]\s+|\s*[,;:/|]\s*|\s+@\s+/)[0];
  const core = wordsOf(role);
  if (core.length && core.every(word => page.includes(word))) return true;
  const all = wordsOf(strip(title));
  // The page names a role of two or more words, and all of them are in the title: the
  // candidate added a level or a team ("Senior ...", "... Mid-Market").
  return pageWords.length >= 2 && pageWords.every(word => all.includes(word));
}

export async function verifyJob(job, { launch = options => chromium.launch(options) } = {}) {
  if (isBoardUrl(job.url)) {
    if (!job.applyUrl) return { state: 'unverified', legitimacy: 'job-board', description: job.description || '', checkedAt: new Date().toISOString(), reason: 'Saved from a job board Plainhand does not open automatically. Paste the description to evaluate; add the employer’s application link to apply.' };
    job = { ...job, url: job.applyUrl };
  }
  const root = portalRoot(job.url);
  let browser;
  try {
    browser = await launch({ headless: true });
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await guardBrowser(context, root);
    const page = await context.newPage();
    const response = await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.locator('h1').first().waitFor({ timeout: 6000 }).catch(() => {});
    // Hides rendered-but-invisible text (transparent, tiny, same colour as the background,
    // off-screen) so the captured description is what a person sees on the page.
    const hidden = await page.evaluate(collectHiddenText).catch(() => []);
    const snapshot = await page.evaluate(() => {
      const title = document.querySelector('h1')?.innerText || document.title;
      const apply = [...document.querySelectorAll('a,button,input[type=submit]')].some(e => /apply|submit application/i.test(e.innerText || e.value || ''));
      const fullText = document.body.innerText;
      // Single-page ATS postings (e.g. Greenhouse) embed the full application form and EEO
      // widgets below the job description. Temporarily hide application <form> blocks on the
      // live DOM so document.body.innerText reflects only the rendered job description
      // (excluding scripts/hidden nodes and form-only questions).
      const hiddenForms = [];
      for (const form of document.querySelectorAll('form')) {
        if (form.querySelector('input[type="file"], input[type="email"], input[name*="email" i], input[name*="resume" i], input[id*="email" i], input[id*="resume" i]')) {
          hiddenForms.push([form, form.style.display]);
          form.style.display = 'none';
        }
      }
      let stripped = '';
      try { stripped = (document.body.innerText || '').replace(/\n{3,}/g, '\n\n').trim(); }
      finally { for (const [form, prev] of hiddenForms) form.style.display = prev; }
      const text = stripped.length > 400 ? stripped : fullText;
      return { title, text, fullText, apply };
    });
    const expired = /job (?:is )?no longer available|job (?:has been|is) closed|position (?:has been|is) filled|job not found|opening (?:has been|is) closed/i.test(snapshot.fullText);
    const titleMatch = titleMatches(job.title, snapshot.title);
    const active = response?.ok() && !expired && titleMatch && snapshot.text.length > 400 && snapshot.apply;
    return { state: expired || response?.status() === 404 ? 'closed' : active ? 'active' : 'unconfirmed', legitimacy: active ? 'official-ats-unconfirmed-employer' : 'unconfirmed', reason: active ? 'Title, job description, and application control observed on a supported ATS. Employer identity is not independently verified.' : expired ? 'The posting appears closed.' : 'Could not confirm the exact role and a live application form. Review the original posting.', checkedAt: new Date().toISOString(), title: snapshot.title, ...(active ? { description: snapshot.text.slice(0, 45000), hidden } : {}), url: page.url() };
  } catch (error) { return { state: 'unconfirmed', legitimacy: 'unconfirmed', reason: /Executable|browserType.launch/.test(error.message) ? 'Install Chromium with npx playwright install chromium, then verify again.' : 'Browser verification could not finish. The site may need manual access; retry or paste the description.', checkedAt: new Date().toISOString() }; }
  finally { await browser?.close(); }
}

export function applicationFields(fields) {
  if (fields.some(f => f.type === 'file' || /(?:first|last|full|given|family).?name|e.?mail|phone|resume|résumé|\bcv\b|cover letter|linkedin|portfolio|project|education|university|experience/i.test(f.label))) return fields;
  return fields.every(f => /^(search|filter|keywords?|department|location|office)\b/i.test(f.label)) ? [] : fields;
}

export const populatedField = field => field.attached === true || field.filled === true || Boolean(String(field.value ?? '').trim());

const isListedChoice = field => field.type === 'select-one' || field.type === 'radio' ||
  (field.type === 'combobox' && Array.isArray(field.options) && field.options.length > 0);
// The option this answer is, in the portal's own value: the answer itself, or the one
// option that is the same country ("United States" for "US"), school or degree under
// another spelling. '' when no single option is. A field with no list takes any answer.
export function canonicalChoice(field, answer) {
  if (typeof answer !== 'string' || !answer.trim()) return '';
  if (!isListedChoice(field)) return answer;
  const options = (field.options || []).map(option => typeof option === 'string' ? { value: option, label: option } : { value: option.value, label: option.label ?? option.value });
  if (options.some(option => option.value === answer)) return answer;
  if (!options.length) return '';
  // Radios and selects are "pick the listed one": only a naming difference is forgiven.
  const labels = options.map(option => String(option.label || option.value));
  const index = [pickCountryOption(labels, answer), pickNamedOption(labels, answer), pickDegreeOption(labels, answer)].find(found => found >= 0);
  return index >= 0 ? options[index].value : '';
}
// An answer as the form takes it: a school without its graduation year or degree, a listed
// choice in the portal's own option. '' when the answer cannot be given to this field.
export function plannedAnswer(field, answer) {
  if (typeof answer !== 'string' || !answer.trim()) return '';
  if (SCHOOL_LABEL.test(String(field.label || '').toLowerCase()) && field.type !== 'file') {
    const cleaned = schoolName(answer) || answer.trim();
    return isListedChoice(field) ? canonicalChoice(field, cleaned) : cleaned;
  }
  return canonicalChoice(field, answer);
}
export function validFieldAnswer(field, answer) {
  if (typeof answer !== 'string' || !answer.trim()) return false;
  return !isListedChoice(field) || Boolean(canonicalChoice(field, answer));
}

// "Chicago, IL" as a location picker lists it: "Chicago, Illinois, …" (Ashby).
const US_STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };
// Codes that are both a US state and a country (DE Germany, IN India, IL Israel, CA
// Canada, ...): "Berlin, DE" is not Delaware. They count as a state only with a North
// American phone number, or where a picker's own option text decides (Chicago,
// Illinois).
const STATE_OR_COUNTRY = new Set('AL AR AZ CA CO DE GA ID IL IN LA MA MD ME MN MO MS MT NC NE PA SC SD TN VA'.split(' '));
const NANP_PHONE = /^\s*(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\s*$/;
export function spelledOutPlace(value, { phone, optionText = false } = {}) {
  const match = String(value || '').trim().match(/^(.+?),\s*([A-Za-z]{2})$/);
  const code = match?.[2].toUpperCase();
  const state = match && US_STATES[code];
  if (!state) return '';
  if (STATE_OR_COUNTRY.has(code) && !optionText && !NANP_PHONE.test(String(phone || ''))) return '';
  return `${match[1]}, ${state}`;
}
// "Please select the country where you currently reside", "Country of residence",
// "Which country do you live in?".
const RESIDENCE_COUNTRY = /\bcountry\b.*\b(?:reside|resid(?:es|ing|ence)|live|lives|living|located|based)\b|\b(?:reside|live|living|located|based)\b.*\bcountry\b|\bcountry of residence\b/;
const UNITED_STATES = /^(?:united states(?: of america)?|u\.?s\.?a?\.?|america)$/i;
// The United States, when the profile's location is a US place; '' when it cannot say.
// A listed choice gets the option's own value (Greenhouse lists "United States" or "US").
export function residenceCountry(profile, field = {}) {
  const location = String(profile?.location || '');
  const american = spelledOutPlace(location, { phone: profile?.phone }) || /\b(?:united states|usa|u\.s\.a?\.?)\s*$/i.test(location);
  if (!american) return '';
  const options = (field.options || []).map(option => typeof option === 'string' ? { value: option, label: option } : option);
  if (!options.length) return 'United States';
  const hits = options.filter(option => UNITED_STATES.test(String(option.label || '').trim()) || UNITED_STATES.test(String(option.value || '').trim()));
  return hits.length === 1 ? hits[0].value : '';
}

// "School", "University or school attended", "College / university name".
const SCHOOL_LABEL = /^\W*(?:name of )?(?:your )?(?:school|university|college)(?: name| attended)?\W*$|^\W*(?:university|college|school)(?: or | \/ |\/ ?)(?:university|college|school)(?: name| attended)?\W*$|^\W*school or university\b|^\W*university or school\b/;
const INSTITUTION = /\b(?:university|college|institute(?: of technology)?|polytechnic|school of)\b/i;
// The school the resume's education entry names, when there is exactly one. Several
// schools (or none) stay the candidate's to pick, since a form takes one.
export function schoolFromResume(resume) {
  const lines = String(resume || '').split(/\r?\n/);
  const start = lines.findIndex(line => /^\W*(?:education(?: (?:&|and) training)?|academic background)\W*$/i.test(line.trim()));
  if (start < 0) return '';
  const body = [];
  for (const line of lines.slice(start + 1)) {
    // The next all-caps or heading-like section ends education.
    if (/^\W*(?:experience|work experience|professional experience|employment|skills|projects|certifications?|summary|profile|volunteer\w*|awards|publications|languages|interests)\W*$/i.test(line.trim())) break;
    body.push(line);
  }
  const names = new Set();
  for (const line of body) {
    const text = line.replace(/^[\s*•·\-–—]+/, '').trim();
    if (!text) continue;
    // "Example State University — B.A. Communication, 2015" or "B.A., Example State University (2015)"
    const parts = text.split(/\s+[|—–-]\s+|,\s+(?=[A-Z])|\s*\(|\s*\|\s*/).map(part => part.trim().replace(/[)\s.]+$/, '')).filter(Boolean);
    const found = parts.find(part => INSTITUTION.test(part) && part.length <= 80 && !/\b(?:bachelor|master|degree|diploma|b\.?[as]\.?\b|m\.?[as]\.?\b)/i.test(part.replace(INSTITUTION, '')));
    if (found) names.add(found.replace(/^\W+/, ''));
  }
  return names.size === 1 ? [...names][0] : '';
}

// The suggestion that is this place: "Chicago, Illinois[, …]", never "North Chicago, …".
// Pickers can list the same place twice (Greenhouse); identical texts are one choice.
export function pickPlaceOption(labels, value) {
  const want = canonicalValue(spelledOutPlace(value, { optionText: true }));
  if (!want) return -1;
  const hits = labels.flatMap((label, index) => { const text = canonicalValue(label); return text === want || text.startsWith(want + ',') ? [index] : []; });
  return hits.length && new Set(hits.map(index => canonicalValue(labels[index]))).size === 1 ? hits[0] : -1;
}

// Serialized into the page for both inspection and post-fill readback.
function controlValue(node) {
  if (node.type === 'file') return node.files?.length ? node.files[0].name : '';
  if (node.tagName === 'SELECT') {
    const selected = node.selectedOptions[0];
    if (!selected || selected.disabled || !node.value) return '';
    const label = selected.textContent?.trim() || '';
    const placeholder = /^(?:(?:please\s+)?(?:select|choose)(?:\s+an?\s+(?:item|option))?|none)$/i;
    if (node.selectedIndex === 0 && (/^--+$/.test(label) || placeholder.test(label.replace(/^(?:--+\s*)|(?:\s*--+)$/g, '')))) return '';
    return node.value;
  }
  if (node.getAttribute('role') === 'combobox') {
    const selectedId = node.getAttribute('aria-activedescendant');
    // Greenhouse renders aria-activedescendant="" until an option is focused: an empty
    // id is no element, never the string itself.
    const active = selectedId ? document.getElementById(selectedId) : null;
    const group = node.closest('[class*="select__container"], [class*="field-entry"], [class*="form-group"], [class*="question"], label') || node.parentElement;
    const display = group?.querySelector('[class*="singleValue"], [class*="single-value"], [data-selected-value]');
    const text = !node.querySelector('[role="listbox"], [role="option"]') ? node.textContent?.trim() : '';
    const visibleValue = text && text !== node.getAttribute('aria-placeholder') && !/^(?:select|choose|search|start typing|please select)(?:\s|[.…]|$)/i.test(text) ? text : '';
    return node.getAttribute('aria-valuetext') || display?.textContent ||
      (active?.getAttribute('aria-selected') === 'true' ? active.textContent : '') || node.value || visibleValue || '';
  }
  return node.value ?? node.textContent ?? '';
}

export async function fieldsOn(page) {
  const fields = [];
  let root = null;
  try { root = portalRoot(page.url()); } catch {}
  for (const [frameIndex, frame] of page.frames().entries()) {
    const frameUrl = frame.url() === 'about:blank' ? page.url() : frame.url();
    if (!portalFrame(frameUrl, root)) continue;
    let frameHost = '';
    try { frameHost = new URL(frameUrl).hostname.toLowerCase(); } catch {}
    for (let attempt = 0; attempt < 2; attempt++) {
      // A frame can detach mid-read (reCAPTCHA re-creates its frames): skip it.
      const form = await extractForm(frame).catch(() => null);
      if (!form) break;
      const frameFields = [];
      let stale = false;
      for (const field of form.fields) {
        if (field.type === 'password') continue;
        const selector = `[data-co-field="${field.id}"]`;
        const locator = frame.locator(selector);
        // A required checkbox question (Ashby's yes/no work authorization, Greenhouse's
        // countries list) is listed so the candidate sees it; Plainhand never ticks a
        // box. Optional boxes (marketing opt-ins) stay out of the list, as before.
        if (field.type === 'checkbox') {
          if (!field.required) continue;
          const boxes = await locator.evaluateAll((nodes, allFields) => {
            const all = [...document.querySelectorAll(allFields)];
            return nodes.filter(node => !node.disabled && (node.checkVisibility() || node.parentElement?.checkVisibility())).map(node => ({
              value: node.value, label: node.getAttribute('data-co-option'), index: all.indexOf(node), checked: node.checked, name: node.name,
              // Ashby's yes/no renders Yes/No buttons over a hidden box; the pressed one is the answer.
              pressed: node.parentElement?.querySelector(':scope > button[aria-pressed="true"]')?.textContent?.trim() || '',
            }));
          }, FIELD_SELECTOR).catch(() => null);
          if (boxes === null) { stale = true; if (attempt === 0) break; continue; }
          if (boxes.length) frameFields.push({ ...field, type: 'checkbox', name: boxes[0].name, selector, frameIndex, key: `${frameIndex}:${boxes[0].index}`,
            label: field.label || field.nativeName || 'Unlabelled field', sectionContext: null,
            options: field.options.length ? boxes.map(({ value, label }) => ({ value, label })) : [],
            value: boxes.length === 1 && boxes[0].pressed ? boxes[0].pressed : boxes.filter(box => box.checked).map(box => box.label || box.value).join(', ') });
          continue;
        }
        if (field.type === 'radio') {
          const radios = await locator.evaluateAll(nodes => {
            const all = [...document.querySelectorAll('input[type=radio]')];
            return nodes.filter(node => node.name && node.checkVisibility() && !node.disabled).map(node => ({
              name: node.name, value: node.value, label: node.getAttribute('data-co-option'),
              index: all.indexOf(node), checked: node.checked,
            }));
          });
          if (radios.length) {
            const { name, index } = radios[0];
            const prefix = frameIndex ? `${frameIndex}:` : '';
            const key = `${prefix}native-radio:${name}`;
            frameFields.push({ ...field, key: frameFields.some(f => f.key === key) ? `${key}:${index}` : key,
              name, options: radios.map(({ value, label, index }) => ({ value, label, index })),
              value: radios.find(r => r.checked)?.value || '', native: true, frameIndex });
          }
          continue;
        }
        const metadata = await locator.evaluate((node, allFields) => ({
          index: [...document.querySelectorAll(allFields)].indexOf(node),
          type: node.type || '', name: node.name || '', attached: node.type === 'file' && Boolean(node.files?.length),
          disabled: !!node.disabled || node.getAttribute('aria-disabled') === 'true',
          // Site chrome around an application: a footer newsletter signup, a locale
          // picker, a site search. Never part of the application form.
          chrome: Boolean(node.closest('footer, nav, [role="contentinfo"], [role="navigation"], [role="search"]')),
          hiddenContainer: (() => { for (let parent = node.parentElement; parent; parent = parent.parentElement) { const style = getComputedStyle(parent); if (parent.hidden || style.display === 'none' || style.visibility === 'hidden') return true; } return false; })(),
          options: node.tagName === 'SELECT' ? [...node.options].filter(o => !o.disabled && !o.closest('optgroup[disabled]')).map(o => ({ value: o.value, label: o.text })) : [],
          sectionContext: (() => {
            const section = node.closest('fieldset,[role="group"],[data-section]');
            if (!section) return null;
            const heading = section.querySelector(':scope > legend,:scope > h2,:scope > h3,:scope > h4');
            const label = (section.getAttribute('aria-label') || heading?.textContent || section.getAttribute('data-section') || '').trim().slice(0, 160);
            if (!label) return null;
            const peers = [...document.querySelectorAll('fieldset,[role="group"],[data-section]')].filter(el => {
              const h = el.querySelector(':scope > legend,:scope > h2,:scope > h3,:scope > h4');
              return (el.getAttribute('aria-label') || h?.textContent || el.getAttribute('data-section') || '').trim().slice(0, 160) === label;
            });
            return { label, index: peers.indexOf(section), count: peers.length };
          })(),
        }), FIELD_SELECTOR, { timeout: 1500 }).catch(() => null);
        if (!metadata) { stale = true; if (attempt === 0) break; continue; }
        if (metadata.type === 'password' || metadata.disabled || metadata.hiddenContainer || metadata.chrome) continue;
        const type = field.combobox ? 'combobox' : field.type === 'select' ? 'select-one' : field.type;
        let value = type === 'file' ? '' : await locator.evaluate(controlValue, undefined, { timeout: 1500 }).catch(() => null);
        if (value === null && attempt === 0) { stale = true; break; }
        // A control that is on the page but whose value cannot be read is still a question
        // the candidate must answer: keep it as empty, never drop it from the form.
        if (value === null) value = '';
        frameFields.push({ ...field, ...metadata, type, value, options: field.combobox ? field.options : metadata.options,
          label: field.label || field.nativeName || field.nativeId || 'Unlabelled field', selector, frameIndex, key: `${frameIndex}:${metadata.index}` });
      }
      if (stale && attempt === 0) { await page.waitForTimeout(250); continue; }
      fields.push(...frameFields.map(field => ({ ...field, atsFrame: frameIndex > 0 && ATS_HOSTS.has(frameHost) })));
      break;
    }
  }
  // An employer page that embeds a known ATS form (Greenhouse inside stripe.com): the
  // application is the embedded form. The host page's own controls are not.
  const embedded = fields.some(field => field.atsFrame);
  return applicationFields(fields.filter(field => !embedded || field.atsFrame).map(({ atsFrame, ...field }) => field));
}

// The employer root a Greenhouse board link landed on, when the page is that same posting:
// the board link's job id is the page's gh_jid. '' for a page still on the portal, one that
// names another posting, or a site that is not public HTTPS: those stop as before.
export function redirectedPosting(pageUrl, linkUrl, root) {
  try {
    const key = postingKey(linkUrl);
    const landed = new URL(pageUrl);
    if (!key.startsWith('greenhouse:') || landed.protocol !== 'https:' || portalFrame(pageUrl, root) || PRIVATE_HOST.test(landed.hostname)) return '';
    return landed.searchParams.get('gh_jid') === key.slice('greenhouse:'.length) ? portalRoot(pageUrl) : '';
  } catch { return ''; }
}

// The page shows, or is about to create, the ATS application frame for this posting
// (Greenhouse's embed iframe, or the #grnhse_app container that creates it). A frame
// that names a different job is not this application.
async function embedsAtsForm(page, linkUrl = null) {
  const key = linkUrl ? postingKey(linkUrl) : '';
  const frames = page.frames().filter(frame => { try { return ATS_HOSTS.has(new URL(frame.url()).hostname.toLowerCase()); } catch { return false; } });
  if (frames.length) return !key || frames.some(frame => !postingKey(frame.url()) || postingKey(frame.url()) === key);
  return embedsApplication(page);
}

// True when a non-ATS page embeds a known ATS application frame (or Greenhouse's
// embed container, which creates that frame from script).
async function embedsApplication(page) {
  try {
    if (ATS_HOSTS.has(new URL(page.url()).hostname.toLowerCase())) return false;
    return await page.evaluate(hosts => Boolean(document.querySelector('#grnhse_app')) || [...document.querySelectorAll('iframe[src]')].some(frame => {
      try { return hosts.includes(new URL(frame.src).hostname.toLowerCase()); } catch { return false; }
    }), [...ATS_HOSTS]);
  } catch { return false; }
}

// Inspect actual visible challenges, not merely the presence of an invisible CAPTCHA script.
// linkUrl is the job's own link: a Greenhouse board link whose page is now the employer's
// careers page for the same job (same gh_jid) that embeds the Greenhouse form is still the
// application. Any other page outside the portal stops here.
// A page that shows the employer's confirmation (address, wording, application ID), seen
// after the candidate pressed Submit. Only a suggestion: nothing is recorded until the
// candidate says so. Null when the page still looks like an application.
const onPortalUrl = (url, root) => { try { return ATS_HOSTS.has(new URL(url).hostname.toLowerCase()) || Boolean(root && portalFrame(url, root)); } catch { return false; } };
export async function sentObservation(page, root, read = null, { attempted = false } = {}) {
  read ||= await readSubmitSignals(page, url => onPortalUrl(url, root) || url === page.url(), { attempted }).catch(() => null);
  const found = read?.confirmation;
  const onPortal = url => onPortalUrl(url, root);
  // An employer's own thank-you page, off the portal, needs both its address and its wording.
  if (!found || (!onPortal(page.url()) && found.evidence.length < 2)) return null;
  let where = '';
  try { const url = new URL(read.url); where = url.origin + url.pathname; } catch {}
  return {
    state: 'submitted-detected',
    message: 'This looks like the employer’s confirmation page, so the application was probably already sent. Please don’t apply again. If you sent it yourself, mark it as submitted.',
    evidence: { lines: found.evidence, applicationId: found.applicationId, url: where },
  };
}
// A portal can serve a verification page with no visible text or form controls.
// Track only the current top-level document so a normal reload clears the notice.
const verificationPages = new WeakSet();

export async function browserObservation(page, fields = [], jobRoot = null, linkUrl = null, { detectSent = false, attempted = false } = {}) {
  if (verificationPages.has(page)) {
    return { state: 'challenge', message: 'The employer needs to verify your browser. Open the original posting in your usual browser and continue there. You can copy your answers from Plainhand.' };
  }
  let root = jobRoot || (() => { try { return portalRoot(page.url()); } catch { return null; } })();
  if (detectSent && !fields.length) { const sent = await sentObservation(page, root, null, { attempted }); if (sent) return sent; }
  const left = { state: 'unsupported', message: 'The application left the supported hiring portal.' };
  if (!root) return left;
  if (jobRoot && !portalFrame(page.url(), jobRoot)) {
    const employer = linkUrl ? redirectedPosting(page.url(), linkUrl, jobRoot) : '';
    if (!employer || !await embedsAtsForm(page, linkUrl)) return left;
    root = employer;
  }
  let finalReview = false;
  // Every major verification vendor, not only Google and Cloudflare. A vendor
  // frame is a human-attention state even when its UI renders in a shadow root.
  // Only a vendor frame the candidate can actually see counts. Lever, for one,
  // preloads several invisible hCaptcha frames (1x1 or parked at y=-9999) on
  // every form; treating those as a challenge stalled autofill on a clean page.
  let vendorChallenge = false;
  for (const frame of page.frames()) {
    let host = '';
    try { host = new URL(frame.url()).hostname; } catch { continue; }
    if (!/(^|\.)captcha-delivery\.com$|(^|\.)arkoselabs\.com$|(^|\.)funcaptcha\.com$|(^|\.)hcaptcha\.com$|(^|\.)challenges\.cloudflare\.com$|(^|\.)perimeterx\.net$|(^|\.)px-cdn\.net$/.test(host)) continue;
    if (frame === page.mainFrame()) { vendorChallenge = true; break; }
    const element = await frame.frameElement().catch(() => null);
    if (!element) continue;
    const visible = await element.isVisible().catch(() => false);
    const box = visible ? await element.boundingBox().catch(() => null) : null;
    if (box && box.width >= 20 && box.height >= 20 && box.y + box.height > 0 && box.x + box.width > 0) { vendorChallenge = true; break; }
  }
  // Text checks only read frames the candidate can see: Lever's invisible hCaptcha asset
  // frames carry a large JSON body that includes "sign in with email", which read as a
  // sign-in wall on a public form.
  const seen = async frame => {
    if (frame === page.mainFrame()) return true;
    const element = await frame.frameElement().catch(() => null);
    if (!element || !await element.isVisible().catch(() => false)) return false;
    const box = await element.boundingBox().catch(() => null);
    return Boolean(box && box.width >= 20 && box.height >= 20 && box.y + box.height > 0 && box.x + box.width > 0);
  };
  for (const frame of page.frames()) {
    if (recaptchaFrame(frame.url(), 'anchor') && await frame.locator('#recaptcha-anchor').getAttribute('aria-checked', { timeout: 1000 }).catch(() => 'true') !== 'true') return { state: 'challenge', message: 'reCAPTCHA verification is required.' };
    const challenge = await frame.locator('[data-plainhand-challenge], .h-captcha iframe, iframe[src*="bframe"], iframe[src*="challenges.cloudflare.com"]').filter({ visible: true }).count().catch(() => 0);
    const text = await seen(frame) ? await frame.locator('body').innerText({ timeout: 2000 }).catch(() => '') : '';
    if (challenge || vendorChallenge || /verify (?:that )?you are human|complete the (?:security check|captcha)|checking your browser|unusual traffic|press (?:and|&) hold|are you a robot/i.test(text)) return { state: 'challenge', message: 'A browser verification needs attention. Resolve it in the application browser, then resume here.' };
    if (await frame.locator('input[type="password"]:visible,input[autocomplete="one-time-code"]:visible').count().catch(() => 0)) return { state: 'login', message: 'Sign-in or a verification code is required. Complete it in the application browser, then resume here.' };
    // Workday and similar portals gate the form behind SSO buttons, not a password field.
    if (/sign in with (?:apple|google|email)|welcome! create an account|create an? account to (?:manage|continue)/i.test(text)) return { state: 'login', message: 'Create an account or sign in for this portal, then resume inspection. Filled answers are preserved.' };
    try {
      if (portalFrame(frame.url(), root) && await frame.getByRole('button', { name: /submit application|send application|^submit$/i }).filter({ visible: true }).count()) finalReview = true;
    } catch {}
  }
  if (!fields.length && finalReview) return { state: 'review', message: 'The form is at a review or submission step. Review it in the browser; submission is yours.' };
  if (!fields.length && (await navigationSnapshot(page, url => portalFrame(url, root))).controls.length) return { state: 'navigating', message: 'Application controls found. Autofill can navigate to the form.' };
  return fields.length ? { state: 'ready', message: 'Application fields are ready.' } : { state: 'unsupported', message: 'No supported form fields were found on this page. If you already sent your application, don’t start another one. Otherwise open the original posting and apply by hand.' };
}

// Verification vendors with no local adapter. Detection only; the candidate clears them.
export function vendorVerification(page) {
  for (const frame of page.frames()) {
    try {
      const host = new URL(frame.url()).hostname;
      if (/(^|\.)hcaptcha\.com$/.test(host)) return 'hCaptcha';
      if (/(^|\.)captcha-delivery\.com$/.test(host)) return 'DataDome';
      if (/(^|\.)arkoselabs\.com$|(^|\.)funcaptcha\.com$/.test(host)) return 'Arkose';
      if (/(^|\.)perimeterx\.net$|(^|\.)px-cdn\.net$/.test(host)) return 'PerimeterX';
    } catch {}
  }
  return null;
}
// Cloudflare serves Turnstile from this host (and its subdomains). A string search
// would also match https://challenges.cloudflare.com.attacker.example/, so parse and
// compare the hostname, not the whole URL.
export function isTurnstileFrameUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'challenges.cloudflare.com' || url.hostname.endsWith('.challenges.cloudflare.com'));
  } catch { return false; }
}

export async function solveTurnstile(page) {
  const frame = page.frames().find(f => isTurnstileFrameUrl(f.url()));
  if (!frame) return { state: 'unsupported', message: 'No Cloudflare Turnstile challenge found.' };

  const existingToken = await page.locator('[name="cf-turnstile-response"]').inputValue().catch(() => '');
  if (existingToken && existingToken.length > 20) {
    return { state: 'solved', message: 'Cloudflare Turnstile verified non-interactively.' };
  }

  try {
    const el = await frame.frameElement().catch(() => null);
    if (!el) return { state: 'blocked', message: 'Turnstile challenge frame is not accessible.' };
    const box = await el.boundingBox();
    if (!box) return { state: 'blocked', message: 'Turnstile challenge frame is not visible.' };

    const targetX = box.x + 30;
    const targetY = box.y + box.height / 2;

    await page.mouse.move(box.x, box.y);
    await new Promise(r => setTimeout(r, 60));
    await page.mouse.move(targetX, targetY, { steps: 20 });
    await new Promise(r => setTimeout(r, 100));
    await page.mouse.down();
    await new Promise(r => setTimeout(r, 70));
    await page.mouse.up();

    for (let i = 0; i < 20; i++) {
      const token = await page.locator('[name="cf-turnstile-response"]').inputValue().catch(() => '');
      if (token && token.length > 20) {
        return { state: 'solved', message: 'Cloudflare Turnstile verified via natural interaction.' };
      }
      await new Promise(r => setTimeout(r, 400));
    }
    return { state: 'blocked', message: 'Turnstile interaction did not complete. Complete it in the browser.' };
  } catch (error) {
    return { state: 'blocked', message: `Turnstile resolution error: ${error.message}` };
  }
}

const now = () => new Date().toISOString();
export const HANDED_OVER = 'You have the browser, so Plainhand won’t fill or click anything. Press “Let Plainhand hold the form again” first if you want more help filling.';
const freshSignals = () => ({ confirmation: null, validation: null, submitting: false, attemptAt: 0, baseline: null, lastPost: null });
// The window or its browser is gone: the person closed it, or it crashed.
const closedSession = session => session.page.isClosed() || session.browser?.isConnected?.() === false;
const withTimeout = (promise, ms) => Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(null), ms).unref?.())]);

export class ApplicationBrowser {
  constructor({ launch, storage, solver = storage && process.env.PLAINHAND_CAPTCHA_SOLVER !== 'off' ? new LocalAudioSolver({ root: storage.root }) : null } = {}) {
    this.sessions = new Map();
    this.launch = launch || (options => chromium.launch({
      ...options,
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-sandbox',
        ...(options?.args || []),
      ],
    }));
    this.storage = storage;
    this.solver = solver;
    this.audit = storage ? new AuditLog(storage) : null;
  }
  stateFile(job) {
    return `data/plainhand/browser/${createHash('sha256').update(new URL(job.url).origin).digest('hex').slice(0, 24)}.json`;
  }
  async saveSession(session) {
    if (!this.storage) return;
    // Authentication stays local and out of exports/model context. Never copy the default browser profile.
    const state = await session.context.storageState();
    const file = this.stateFile(session.job);
    await this.storage.write(file, JSON.stringify(state));
    // A small index makes saved portal sessions inspectable without reversing the
    // origin hash. Cookies still live only in the per-origin state file.
    const indexFile = 'data/plainhand/browser/index.json';
    let index = {};
    try { index = JSON.parse(await this.storage.read(indexFile)) || {}; } catch {}
    index[file] = { origin: new URL(session.job.url).origin, savedAt: new Date().toISOString() };
    await this.storage.write(indexFile, JSON.stringify(index));
  }
  async portalSessions() {
    if (!this.storage) return [];
    let index = {};
    try { index = JSON.parse(await this.storage.read('data/plainhand/browser/index.json')) || {}; } catch {}
    return Object.entries(index)
      .map(([file, meta]) => ({ origin: meta?.origin, savedAt: meta?.savedAt, file: file.split('/').pop() }))
      .filter(entry => entry.origin && entry.savedAt)
      .sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
  }
  // rearm: false reads the page and nothing else. After "Take over the browser" the person
  // is submitting; putting the guard back there would silently swallow their Submit click,
  // so the guard returns only when they ask for Plainhand to fill again.
  async inspect(job, { rearm = true } = {}) {
    const session = this.sessions.get(job.id);
    if (!session || closedSession(session)) return this.open(job);
    if (session.handedOff && (rearm || session.handoffKind === 'attention')) await this.rearm(session);
    await this.saveSession(session);
    session.fields = await fieldsOn(session.page);
    session.observation = await browserObservation(session.page, session.fields, session.root, session.job.url, { detectSent: true, attempted: Boolean(session.signals?.attemptAt) });
    this.noteSent(session, session.observation);
    await this.settleHeld(session);
    return session.fields;
  }
  // Clicks Plainhand made itself (a Continue button) are not the person pressing Submit.
  async settleHeld(session) { session.heldBaseline = await this.heldCount(session).catch(() => session.heldBaseline || 0); }
  // Put the guard back: Plainhand is about to read, fill or navigate again.
  async rearm(session) {
    this.stopWatch(session);
    await guardBrowser(session.context, session.root);
    session.handedOff = false; session.handoffKind = null;
    session.heldBaseline = await this.heldCount(session);
  }
  noteSent(session, observation) {
    if (observation?.state !== 'submitted-detected') return;
    const signals = session.signals ||= freshSignals();
    signals.confirmation = { ...signals.confirmation, lines: observation.evidence.lines, applicationId: observation.evidence.applicationId, url: observation.evidence.url, firstSeenAt: signals.confirmation?.firstSeenAt || now(), current: true };
  }
  async heldCount(session) {
    const read = await withTimeout(readSubmitSignals(session.page, url => portalFrame(url, session.root) || url === session.page.url()), 2500);
    return read?.held || 0;
  }
  // What the Apply tab needs to say about the window: still guarded, handed to the person,
  // closed, a blocked Submit click, a confirmation page, or an error after a submit.
  async sessionInfo(id) {
    const session = this.sessions.get(id);
    if (!session) return { state: 'none' };
    const signals = session.signals || freshSignals();
    const confirmation = signals.confirmation ? { lines: signals.confirmation.lines || [], applicationId: signals.confirmation.applicationId || '', url: signals.confirmation.url || '', firstSeenAt: signals.confirmation.firstSeenAt, current: signals.confirmation.current !== false } : null;
    // The moment Plainhand knows the employer accepted a submit, else the first look at the
    // confirmation page. Which one it is, is said to the person and kept with the record.
    const accepted = signals.lastPost && signals.lastPost.status < 400 ? signals.lastPost.at : 0;
    const sent = Boolean(accepted || confirmation);
    const detectedAt = confirmation ? (accepted ? new Date(accepted).toISOString() : confirmation.firstSeenAt) : null;
    const base = { hostname: new URL(session.job.url).hostname, kind: session.handoffKind || null, confirmation: confirmation && { ...confirmation, detectedAt }, sent };
    if (closedSession(session)) return { ...base, state: 'closed', closedAt: session.closedAt || null };
    if (session.handedOff) return { ...base, state: 'handed-off', validation: signals.validation, submitting: Boolean(signals.submitting) };
    const held = await this.heldCount(session).catch(() => 0);
    return { ...base, state: 'open', blockedSubmit: held > (session.heldBaseline || 0) };
  }
  isHandedOver(id) { const session = this.sessions.get(id); return Boolean(session && !closedSession(session) && session.handedOff && session.handoffKind === 'submit'); }
  // The person asks Plainhand to hold the form again (to fill more, or to be safe).
  async hold(id) {
    const session = this.sessions.get(id);
    if (!session || closedSession(session)) throw new Error('The application window was closed, so there is nothing to hold. Press “Open & inspect application” to start again.');
    if (session.handedOff) await this.rearm(session);
    return this.sessionInfo(id);
  }
  // Resume inspection: look at the window that is open now. A closed or missing window is
  // reported, never replaced by a fresh form: a new form could mean a second application.
  async resume(job) {
    const session = this.sessions.get(job.id);
    if (!session || closedSession(session)) return null;
    return this.inspect(job, { rearm: false });
  }
  closedObservation(info) {
    return info.sent
      ? { state: 'closed', sent: true, message: 'The application window was closed after the form sent your answers. If you submitted, press “I submitted this application” and don’t apply again. If you didn’t, press “Open & inspect application” to start again.' }
      : { state: 'closed', message: 'The application window was closed before Plainhand saw anything sent. If you didn’t submit, press “Open & inspect application” to start again. Your reviewed answers are saved.' };
  }
  // After the person has the browser: watch the application page for what happens next.
  // It only reads. Navigation, page changes and a timer all trigger a look, so a form that
  // swaps in place (no new address) and a slow confirmation are both seen.
  startWatch(session) {
    this.stopWatch(session);
    const { page } = session;
    const signals = session.signals = freshSignals();
    const inPortal = url => portalFrame(url, session.root);
    const isPost = request => request.method() === 'POST' && inPortal(request.url());
    const handlers = {
      request: request => { if (isPost(request)) { signals.attemptAt = Date.now(); signals.submitting = true; } },
      response: response => { if (isPost(response.request())) { signals.submitting = false; signals.lastPost = { status: response.status(), at: Date.now(), nav: response.request().isNavigationRequest() }; } },
      requestfailed: request => { if (isPost(request)) signals.submitting = false; },
      framenavigated: () => this.scan(session),
      domcontentloaded: () => this.scan(session),
    };
    for (const [event, handler] of Object.entries(handlers)) page.on(event, handler);
    const timer = setInterval(() => this.scan(session), 1000);
    timer.unref?.();
    session.watch = { timer, handlers, busy: false };
    this.scan(session);
  }
  stopWatch(session) {
    const watch = session?.watch;
    if (!watch) return;
    clearInterval(watch.timer);
    for (const [event, handler] of Object.entries(watch.handlers)) session.page.off(event, handler);
    session.watch = null;
  }
  async scan(session) {
    const watch = session.watch;
    if (!watch || watch.busy) return;
    watch.busy = true;
    try {
      if (closedSession(session)) { this.stopWatch(session); return; }
      const read = await withTimeout(readSubmitSignals(session.page, url => portalFrame(url, session.root) || url === session.page.url(), { attempted: Boolean(session.signals?.attemptAt) }), 3000);
      if (!read || !session.watch) return;
      const signals = session.signals;
      // Messages already on the page when the person took over are not errors from a submit.
      if (!signals.baseline) { signals.baseline = read.alerts; signals.baselineInvalid = read.invalid; }
      if (read.attemptAt > signals.attemptAt) signals.attemptAt = read.attemptAt;
      const sent = read.confirmation && await sentObservation(session.page, session.root, read);
      if (sent) this.noteSent(session, sent);
      else if (signals.confirmation) signals.confirmation.current = false;
      const fresh = read.alerts.filter(text => !signals.baseline.includes(text));
      const refused = signals.lastPost && signals.lastPost.status >= 400 && signals.lastPost.at >= signals.attemptAt - 1000;
      const invalid = Math.max(0, read.invalid - (signals.baselineInvalid || 0));
      if (!sent && signals.attemptAt && !signals.submitting && read.fieldCount && (fresh.length || invalid || (refused && signals.lastPost.nav))) {
        signals.validation = { at: signals.validation?.at || now(), messages: fresh.length ? fresh : [invalid ? `${invalid} ${invalid === 1 ? 'answer needs' : 'answers need'} fixing` : `the site answered with error ${signals.lastPost.status}`] };
      } else if (!signals.submitting) signals.validation = null;
    } catch {} finally { watch.busy = false; }
  }
  async status(id) {
    const session = this.sessions.get(id);
    if (!session || closedSession(session)) return this.closedObservation(await this.sessionInfo(id));
    // The employer's site is still answering the person's Submit: say so without reading a
    // page that is in the middle of changing.
    if (session.handedOff && session.handoffKind === 'submit' && session.signals?.submitting) return session.observation = this.handoverObservation(session, { state: 'ready' });
    const observation = await browserObservation(session.page, await fieldsOn(session.page), session.root, session.job.url, { detectSent: true, attempted: Boolean(session.signals?.attemptAt) });
    this.noteSent(session, observation);
    if (observation.state === 'login' && session.savedSession) {
      Object.assign(observation, {
        expiredSession: true,
        message: `Your saved session for ${new URL(session.job.url).hostname} has expired. Sign in again in the application browser; the refreshed session is saved for this portal.`,
      });
    }
    // The person has the browser for their own submit: say so, and what Plainhand has seen.
    const handed = session.handedOff && session.handoffKind === 'submit' ? this.handoverObservation(session, observation) : null;
    return session.observation = { ...(handed || observation), ...(session.browser.liveUrl ? { liveUrl: session.browser.liveUrl, managed: true } : {}) };
  }
  handoverObservation(session, observation) {
    const signals = session.signals || freshSignals();
    if (observation.state === 'submitted-detected') return observation;
    if (signals.submitting) return { state: 'sending', message: 'The employer’s site is still answering. Wait for its confirmation page. Don’t press Submit again.' };
    if (signals.validation) return { state: 'submit-error', message: `The form wasn’t sent. It shows an error: ${signals.validation.messages.join('; ')}`, errors: signals.validation.messages };
    return { state: 'handed-over', message: 'You have the browser, and Plainhand is not holding the form. Submit it there yourself. Then press “I submitted this application” here.' };
  }
  async resolveChallenge(job) {
    const session = this.sessions.get(job.id);
    if (!session || session.handedOff) throw new Error(HANDED_OVER);
    const current = await this.status(job.id);
    if (current.state !== 'challenge' || verificationPages.has(session.page)) return current;
    const hasTurnstile = session.page.frames().some(f => isTurnstileFrameUrl(f.url()));
    if (hasTurnstile) {
      const turnstileOutcome = await solveTurnstile(session.page);
      await this.saveSession(session);
      if (turnstileOutcome.state === 'solved') {
        await this.audit?.append({ action: 'verify', reason: 'Cloudflare Turnstile resolved locally', jobId: job.id, outcome: turnstileOutcome.state }).catch(() => {});
        return { ...await this.status(job.id), solver: { id: 'turnstile', ...turnstileOutcome } };
      }
    }
    if (this.solver && await this.solver.ready()) {
      const outcome = await this.solver.solve(session.page);
      await this.saveSession(session);
      if (outcome.state !== 'unsupported') return { ...await this.status(job.id), solver: { id: 'local-audio', ...outcome } };
    }
    if (session.browser.managed) return this.waitForChallenge(job);
    const vendor = vendorVerification(session.page);
    if (vendor) return { ...current, solver: { id: 'vendor', state: 'manual', message: `${vendor} has no local adapter. Clear it in the application browser; filled answers are preserved and autofill resumes once it clears.` } };
    return { ...current, solver: { id: 'local-audio', state: 'unavailable', message: 'Install the free local audio solver with npm run setup:captcha.' } };
  }
  async waitForChallenge(job, timeout = 120000) {
    const session = this.sessions.get(job.id);
    if (!session || session.page.isClosed()) return this.status(job.id);
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const status = await this.status(job.id);
      if (status.state !== 'challenge') {
        await this.saveSession(session);
        return status;
      }
      const anchor = session.page.frames().find(f => recaptchaFrame(f.url(), 'anchor'));
      if (anchor) {
        const checked = await anchor.locator('#recaptcha-anchor').getAttribute('aria-checked', { timeout: 300 }).catch(() => '');
        if (checked === 'true') {
          await this.saveSession(session);
          return this.status(job.id);
        }
      }
      const token = await session.page.locator('[name="cf-turnstile-response"]').inputValue().catch(() => '');
      if (token && token.length > 20) {
        await this.saveSession(session);
        return this.status(job.id);
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(1000, deadline - Date.now())));
    }
    return this.status(job.id);
  }
  async navigate(job, planner, { maxTurns = 5, requireTransition = false } = {}) {
    const session = this.sessions.get(job.id);
    if (!session || session.handedOff) throw new Error(HANDED_OVER);
    const trace = [];
    for (let turn = 0; turn < maxTurns; turn++) {
      const fields = await fieldsOn(session.page);
      const observation = await browserObservation(session.page, fields);
      if (['login', 'challenge'].includes(observation.state)) return { ...observation, trace };
      if (!requireTransition && fields.length) return { state: 'ready', trace };
      let snapshot = await navigationSnapshot(session.page, url => portalFrame(url, session.root));
      // Workday and other SPA portals render the next step (often a sign-in wall)
      // a second or two after the click. Let the page settle before concluding.
      for (let attempt = 0; attempt < 12 && !snapshot.controls.length; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 500));
        const settledFields = await fieldsOn(session.page);
        const settled = await browserObservation(session.page, settledFields);
        if (['login', 'challenge'].includes(settled.state)) { await this.inspect(job); return { ...settled, trace }; }
        if (!requireTransition && settledFields.length) { await this.inspect(job); return { state: 'ready', trace }; }
        snapshot = await navigationSnapshot(session.page, url => portalFrame(url, session.root));
      }
      if (!snapshot.controls.length) return { state: 'review', message: 'No supported navigation remains. Review the current application.', trace };
      const before = JSON.stringify(fields.map(f => [f.name, f.label, f.type]));
      const key = createHash('sha256').update(JSON.stringify([session.page.url(), snapshot.fingerprint, before])).digest('hex');
      if (trace.some(item => item.key === key)) return { state: 'paused', message: 'The page did not change after navigation. Your progress is preserved.', trace };
      const action = await planner({ controls: snapshot.controls, turn, previous: trace.map(({ action, result }) => ({ action, result })) });
      if (action?.action === 'stop') return { state: 'paused', message: 'Plainhand stopped to let you look at this page.', trace };
      const result = await executeNavigation(session.page, snapshot, action, url => portalFrame(url, session.root));
      trace.push({ key, action: { action: action?.action, label: snapshot.offered.get(action?.ref)?.label || '' }, result });
      session.navigationTrace = [...session.navigationTrace || [], ...trace.slice(-1)].slice(-30);
      if (!result.performed) return { state: 'paused', message: result.reason, trace };
      for (let attempt = 0; attempt < 15; attempt++) {
        const current = await fieldsOn(session.page);
        if (JSON.stringify(current.map(f => [f.name, f.label, f.type])) !== before) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const updated = await this.inspect(job);
      const after = await this.status(job.id);
      if (['login', 'challenge'].includes(after.state)) return { ...after, trace };
      if (updated.length && (!requireTransition || JSON.stringify(updated.map(f => [f.name, f.label, f.type])) !== before)) return { state: 'ready', trace };
    }
    return { state: 'paused', message: 'Navigation reached its five-action limit. Inspect progress to continue.', trace };
  }
  async attention(id) {
    const session = this.sessions.get(id);
    if (!session || closedSession(session)) throw new Error('Open the application first.');
    await setSubmissionGuard(session.context, false, [...ATS_HOSTS, session.root].filter(Boolean));
    await session.context.unroute('**/*');
    session.handedOff = true; session.handoffKind = 'attention';
    this.startWatch(session);
    // Explicit user action only; background runs never steal desktop focus.
    await session.page.bringToFront();
    await this.audit?.append({ action: 'handoff', reason: 'candidate takes the browser for sign-in or verification', jobId: id, artifact: new URL(session.job.url).hostname }).catch(() => {});
    return { state: 'paused', message: `Sign in to ${new URL(session.job.url).hostname} or complete verification, then use Resume inspection. The portal session is saved locally for next time.` };
  }
  async advance(job) {
    const session = this.sessions.get(job.id);
    if (!session || session.handedOff) throw new Error(HANDED_OVER);
    const observation = await this.status(job.id);
    if (observation.state !== 'ready') return { advanced: false, ...observation };
    // Deliberately narrow: a submit-type button, ambiguous label or handler is never advanced.
    const matches = [];
    const frames = session.page.frames().filter(frame => portalFrame(frame.url() === 'about:blank' ? session.page.url() : frame.url(), session.root));
    for (const frame of frames) {
      const candidates = frame.locator('button[type="button"],input[type="button"]');
      for (let i = 0; i < await candidates.count(); i++) {
        const button = candidates.nth(i);
        const label = (await button.innerText().catch(() => '') || await button.getAttribute('value') || '').trim();
        const facts = await button.evaluate(el => ({ tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || '', inForm: !!el.form || !!el.closest('form'), aria: el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' '), text: el.textContent, value: el.value, title: el.title }));
        if (!isSubmitControl(facts) && /^(next|next step|continue|save and continue)$/i.test(label) && await button.isVisible() && await button.isEnabled()) matches.push({ button, frame });
      }
    }
    if (matches.length !== 1) return { advanced: false, state: 'review', message: 'No unambiguous next-step control. Review the application in its browser.' };
    const before = JSON.stringify((await fieldsOn(session.page)).map(f => [f.name, f.label, f.type]));
    const invalid = await matches[0].frame.locator('input:visible:invalid,textarea:visible:invalid,select:visible:invalid,[aria-invalid="true"]:visible').count();
    if (invalid) return { advanced: false, state: 'needs-answers', message: 'Complete required fields before continuing.' };
    await matches[0].button.click();
    await session.page.waitForLoadState('domcontentloaded');
    await this.settleHeld(session);
    // Client-rendered steps can settle after the click completes.
    for (let attempt = 0; attempt < 10; attempt++) {
      if (before !== JSON.stringify((await fieldsOn(session.page)).map(f => [f.name, f.label, f.type]))) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (before === JSON.stringify((await fieldsOn(session.page)).map(f => [f.name, f.label, f.type]))) return { advanced: false, state: 'review', message: 'The next step did not expose a different form. Review the browser before continuing.' };
    await this.inspect(job);
    return { advanced: true, ...await this.status(job.id) };
  }
  async open(job, headless = false) {
    job = applicationTarget(job);
    let root = portalRoot(job.url);
    const existing = this.sessions.get(job.id);
    if (existing && !closedSession(existing)) return this.inspect(job);
    await this.close(job.id);
    let browser;
    try {
      browser = await this.launch({ headless });
      const saved = this.storage ? await this.storage.read(this.stateFile(job)) : '';
      const context = await browser.newContext({ serviceWorkers: 'block', ...(saved ? { storageState: JSON.parse(saved) } : {}) });
      await context.addInitScript(() => {
        try { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); } catch {}
        try {
          const getParameter = WebGLRenderingContext.prototype.getParameter;
          WebGLRenderingContext.prototype.getParameter = function(param) {
            if (param === 37445) return 'Intel Inc.';
            if (param === 37446) return 'Intel(R) Iris(R) Xe Graphics';
            return getParameter.apply(this, [param]);
          };
          const getParameter2 = WebGL2RenderingContext.prototype.getParameter;
          WebGL2RenderingContext.prototype.getParameter = function(param) {
            if (param === 37445) return 'Intel Inc.';
            if (param === 37446) return 'Intel(R) Iris(R) Xe Graphics';
            return getParameter2.apply(this, [param]);
          };
        } catch {}
      });
      await guardBrowser(context, root);
      const page = await context.newPage();
      page.on('response', response => {
        if (!response.request().isNavigationRequest() || response.frame() !== page.mainFrame()) return;
        if (response.headers()['cf-mitigated'] === 'challenge') verificationPages.add(page);
        else verificationPages.delete(page);
      });
      await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.locator('h1').first().waitFor({ timeout: 5000 }).catch(() => {});
      // A Greenhouse board link the employer redirects to its own careers page for the
      // same posting (job-boards.greenhouse.io → stripe.com/careers/listing/…?gh_jid=…):
      // the application is that page's embedded form, so the session continues there.
      const employerRoot = redirectedPosting(page.url(), job.url, root);
      if (employerRoot) { root = employerRoot; await allowPortalRoot(context, root); }
      // Anywhere else off the portal is a real navigation away: stop now, not after the
      // wait for fields that cannot appear.
      else if (!portalFrame(page.url(), root)) throw new Error(`The application left the supported hiring portal: the link opened ${new URL(page.url()).hostname}. Open the original posting to continue manually.`);
      let fields = await fieldsOn(page);
      // An employer page that embeds a known ATS form (Greenhouse on stripe.com) loads
      // that frame after first paint. Its own footer fields must not stand in for the
      // application, so wait for the embedded form before reading anything.
      for (let attempt = 0; attempt < 16 && !fields.some(field => field.frameIndex > 0) && await embedsApplication(page); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 750));
        fields = await fieldsOn(page);
      }
      if (!fields.length && !verificationPages.has(page)) {
        const applyLinks = await page.locator('a[href]').evaluateAll(nodes => nodes.filter(n => /apply/i.test(n.innerText) && /\/apply(?:[/?#]|$)/.test(n.href)).map(n => n.href));
        const next = applyLinks.find(url => portalFrame(url, root));
        if (next) { await page.goto(next, { waitUntil: 'domcontentloaded', timeout: 30000 }); fields = await fieldsOn(page); }
      }
      let observation = await browserObservation(page, fields, root);
      if (saved && observation.state === 'login') {
        observation = { ...observation, message: `Your saved session for ${new URL(job.url).hostname} has expired. Sign in again in the application browser; the refreshed session is saved for this portal.`, expiredSession: true };
      }
      // Portals such as Workday, Workable and Ashby mount the form or its Apply
      // control after first paint. Keep watching for the full window even when an
      // Apply control is already visible: Ashby has produced its fields after the
      // earlier six-attempt cutoff, which made a ready page look empty.
      // An embedded form (Greenhouse on careers.airbnb.com) can paint its Submit
      // button before its fields, which briefly looks like a review step.
      for (let attempt = 0; attempt < 16 && !fields.length && ['unsupported', 'navigating', 'review'].includes(observation.state); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 750));
        fields = await fieldsOn(page);
        observation = await browserObservation(page, fields, root);
        if (fields.length) break;
      }
      if (!fields.length && !['navigating', 'challenge', 'login'].includes(observation.state)) {
        const navigation = await navigationSnapshot(page, url => portalFrame(url, root));
        if (navigation.controls.length) observation = { state: 'navigating', message: 'Application controls found. Autofill can navigate to the form.' };
      }
      if (!fields.length && observation.state === 'unsupported') throw new Error(observation.message);
      if (!portalFrame(page.url(), root)) throw new Error('The application left the supported portal. Continue manually.');
      if (employerRoot && !await embedsAtsForm(page, job.url)) {
        throw new Error(`This posting moved to ${new URL(page.url()).hostname}, which does not show a Greenhouse application form for it. Open the original posting to continue manually.`);
      }
      const session = { browser, context, page, fields, job, root, observation, handedOff: false, handoffKind: null, savedSession: Boolean(saved), signals: freshSignals(), heldBaseline: 0 };
      page.on('close', () => { session.closedAt ||= now(); });
      this.sessions.set(job.id, session);
      return fields;
    } catch (error) {
      await browser?.close();
      if (/XServer|DISPLAY|headed browser|Executable doesn't exist/.test(error.message)) throw new Error('Filling in a form needs Plainhand to run on your own computer with its browser installed. Open Plainhand on your computer, then try again. If it still fails, open Get help.');
      throw error;
    }
  }
  async fill(job, answers, pdfPath, coverPath = null) {
    const session = this.sessions.get(job.id);
    if (!session || session.handedOff) throw new Error(HANDED_OVER);
    const observation = await this.status(job.id);
    if (observation.state !== 'ready') throw new Error(observation.message);
    // Keys are positions among every control on the page, so a portal widget that adds
    // or drops a hidden helper input (Greenhouse's react-select phone country does on
    // open) renumbers every later field. The same questions in the same order are the
    // same form: each field keeps the key its answer was planned under, and only a real
    // change (a question added, removed or changed) stops the fill.
    const identity = f => JSON.stringify([f.frameIndex, f.type, f.nativeId || '', f.name || '', f.label, f.required, (f.options || []).map(o => typeof o === 'string' ? o : [o.value, o.label]), f.sectionContext]);
    const identityShape = list => JSON.stringify(list.map(identity));
    const fresh = await fieldsOn(session.page);
    // A file control that now shows its file name (Greenhouse) or was re-rendered by
    // an accepted upload is the same form; so is a form whose questions are unchanged.
    // Only an added, removed or reworded question needs a new inspection.
    const nonFiles = list => list.filter(f => f.type !== 'file');
    const sameForm = formShape(fresh) === formShape(session.fields) || identityShape(fresh) === identityShape(session.fields) ||
      identityShape(nonFiles(fresh)) === identityShape(nonFiles(session.fields));
    if (!sameForm) throw new Error('The form changed. Inspect it again before filling.');
    const savedFiles = session.fields.filter(f => f.type === 'file');
    let freshFiles = 0;
    const current = fresh.length === session.fields.length
      ? fresh.map((field, index) => ({ ...field, key: session.fields[index].key }))
      : fresh.flatMap(field => {
        if (field.type !== 'file') return [{ ...field, key: nonFiles(session.fields)[nonFiles(fresh).indexOf(field)].key }];
        const saved = savedFiles[freshFiles++];
        return [{ ...field, key: saved ? saved.key : field.key }];
      });
    const sameQuestions = list => identityShape(list) === identityShape(current);
    const filled = [], skipped = [], failed = [], uploads = [], kept = [];
    // Why a planned answer did not go in, by field key; the candidate is told in plain words.
    const reasons = new Map(), misses = [];
    const miss = (field, why) => {
      if (typeof answers[field.key] !== 'string' || !answers[field.key].trim() || misses.some(item => item.key === field.key)) return;
      misses.push({ key: field.key, label: field.label, why });
    };
    const expected = {}, acceptedUploads = new Set(), selectedUploads = new Set();
    // An accepted upload may relabel or replace its file control (Greenhouse shows the
    // file name instead). With every other question unchanged and no new question, that
    // is not a changed form; fields are then located among the unchanged questions.
    const nonFile = list => list.filter(f => f.type !== 'file');
    // A chosen file that is not yet sent can relabel its control too (Lever appends the
    // file name and its parse status), so a file control is also matched without its label.
    const uploadsOnly = list => (acceptedUploads.size > 0 || selectedUploads.size > 0) && list.length <= current.length && identityShape(nonFile(list)) === identityShape(nonFile(current));
    const fileIdentity = f => JSON.stringify([f.frameIndex, f.type, f.nativeId || '', f.name || '']);
    // undefined: the form really changed. null: this file control is gone.
    const locate = (list, field) => {
      if (sameQuestions(list)) return list[current.indexOf(field)];
      if (!uploadsOnly(list)) return undefined;
      if (field.type !== 'file') return nonFile(list)[nonFile(current).indexOf(field)];
      const exact = list.find(f => f.type === 'file' && identity(f) === identity(field));
      if (exact) return exact;
      const relabeled = list.filter(f => f.type === 'file' && fileIdentity(f) === fileIdentity(field));
      return relabeled.length === 1 ? relabeled[0] : null;
    };
    session.uploads ??= new Map();
    let formChanged = false;
    // Text and choices first, files last: an accepted upload can re-render its file
    // control (Greenhouse shows the file name), which reads as a changed form and ends
    // this pass; answers after it in page order would wait for another pass.
    const ordered = [...current.filter(f => f.type !== 'file'), ...current.filter(f => f.type === 'file')];
    for (const original of ordered) {
      // Conditional fields can be inserted between answers. Match the shape before
      // locating anything by position again.
      const latest = await fieldsOn(session.page);
      const found = locate(latest, original);
      if (found === undefined) { formChanged = true; break; }
      if (found === null) { skipped.push(original.label); miss(original, 'gone'); continue; }
      const field = { ...found, key: original.key };
      const frame = session.page.frames()[field.frameIndex];
      let value = answers[original.key];
      if (typeof value === 'string' && field.type !== 'file') value = value.slice(0, field.maxLength > 0 ? Math.min(field.maxLength, 20000) : 20000);
      const file = field.type === 'file' ? value === '__resume__' ? pdfPath : value === '__cover_letter__' ? coverPath : null : null;
      try {
        // Scope accepted transfers to this control and this approved document.
        const uploadKey = file && JSON.stringify([frame.url(), original.key, field.name, field.label, createHash('sha256').update(await readFile(file)).digest('hex')]);
        if (uploadKey && session.uploads.has(uploadKey)) {
          uploads.push({ label: field.label, state: 'server-accepted', reused: true });
          acceptedUploads.add(original.key);
          filled.push(field.label);
          continue;
        }
        if (populatedField(field)) { kept.push(field.key); skipped.push(field.label); miss(field, 'kept'); continue; }
        // Checkbox questions are listed for the candidate, never ticked.
        if (field.type === 'checkbox') { skipped.push(field.label); miss(field, 'checkbox'); continue; }
        if (field.native) {
          const choices = await fillNativeChoices(frame, [field], answers);
          filled.push(...choices.filled); skipped.push(...choices.skipped); failed.push(...choices.failed);
          if (choices.filled.length) expected[field.key] = value;
          else miss(field, choices.failed.length ? 'not-kept' : 'choice');
          continue;
        }
        const locator = frame.locator(field.selector).first();
        if (field.type === 'file') {
          if (!file) { skipped.push(field.label); miss(field, 'no-file'); continue; }
          const fieldPath = await locator.evaluate(el => el.closest('[data-field-path]')?.getAttribute('data-field-path') || '').catch(() => '');
          const policy = transfers.get(session.context), transfer = await policy.begin(file, frame, { fieldPath });
          let upload;
          try { await locator.setInputFiles(file); }
          finally { upload = await policy.finish(transfer); uploads.push({ label: field.label, ...upload }); }
          if (['failed', 'pending', 'unconfirmed'].includes(upload.state)) { failed.push(field.label); miss(field, 'not-kept'); continue; }
          if (upload.state === 'server-accepted') {
            session.uploads.set(uploadKey, 'server-accepted');
            acceptedUploads.add(original.key);
            filled.push(field.label);
            continue;
          }
          selectedUploads.add(original.key);
          value = file.split(/[\\/]/).at(-1);
        } else if (typeof value !== 'string' || !value.trim()) {
          skipped.push(field.label);
          continue;
        } else if (field.type === 'select-one') {
          const choice = canonicalChoice(field, value);
          if (!choice) { reasons.set(field.key, 'no-match'); throw new Error(`Choose an available option for ${field.label}.`); }
          value = choice;
          await locator.selectOption(value);
        } else if (field.type === 'combobox') {
          await locator.click();
          const { tag, owner } = await locator.evaluate(el => ({
            tag: el.tagName, owner: el.getAttribute('aria-controls') || el.getAttribute('aria-owns'),
          }));
          const menu = owner ? frame.locator(`[id=${JSON.stringify(owner)}]`) : frame;
          const options = menu.getByRole('option').filter({ visible: true });
          const school = SCHOOL_LABEL.test(field.label.toLowerCase());
          // A list that filters as you type may know the answer under another spelling:
          // "United States" is "US", "University of Wisconsin-Milwaukee" is listed as
          // "University of Wisconsin - Milwaukee". Try each spelling, then the open list.
          const queries = tag !== 'INPUT' ? [value] : [school ? schoolName(value) || value : value,
            ...(school ? searchQueries(value) : countryAliases(value)), ''];
          const typed = queries.filter((query, at) => queries.findIndex(other => other.toLowerCase() === query.toLowerCase()) === at).slice(0, 4);
          const negation = /\b(?:not|no|never|non)\b/i;
          let labels = [], option = -1;
          for (const [attempt, query] of typed.entries()) {
            if (tag === 'INPUT') { await locator.fill(query); await frame.waitForTimeout(attempt ? 250 : 0); }
            await options.first().waitFor({ timeout: attempt ? 900 : 2000 }).catch(() => {});
            labels = await options.allTextContents();
            option = pickComboboxOption(labels, value);
            if (option < 0) option = pickPlaceOption(labels, value);
            if (option < 0) option = pickCountryOption(labels, value);
            if (option < 0) option = pickNamedOption(labels, value, { initials: school });
            if (option < 0) option = pickDegreeOption(labels, value);
            if (option >= 0 && canonicalValue(labels[option]) !== canonicalValue(value) &&
                negation.test(labels[option]) !== negation.test(value)) option = -1;
            if (option >= 0) break;
          }
          if (option < 0) {
            if (tag === 'INPUT') await locator.fill('');
            skipped.push(field.label);
            miss(field, 'no-match');
            await locator.press('Escape');
            continue;
          }
          await options.nth(option).click();
          value = labels[option];
          // Some portals show a short form of the chosen option (Greenhouse's phone country
          // shows "+1" for "United States +1"); that is the choice, in the page's words.
          await frame.waitForTimeout(150);
          const shown = String(await locator.evaluate(controlValue).catch(() => '') || '').trim();
          if (shown && canonicalValue(shown) !== canonicalValue(value) && canonicalValue(value).includes(canonicalValue(shown))) value = shown;
        } else if (/^https:\/\/jobs(?:\.eu)?\.lever\.co$/.test(new URL(frame.url()).origin) && field.name === 'location') {
          // Lever keeps a location only when it is picked from its suggestions, which load
          // per keystroke; a filled value is cleared on blur. Type the place, then pick the
          // suggestion that names it. The page's own wording becomes the expected value.
          const place = value.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
          await locator.fill('');
          await locator.pressSequentially(place, { delay: 40 });
          const suggestions = frame.locator('.dropdown-location').filter({ visible: true });
          await suggestions.first().waitFor({ timeout: 4000 }).catch(() => {});
          const labels = (await suggestions.allTextContents()).map(text => text.trim());
          const option = pickComboboxOption(labels, place);
          if (option < 0) { await locator.fill(''); skipped.push(field.label); miss(field, 'no-match'); continue; }
          await suggestions.nth(option).click();
          value = labels[option];
        } else await locator.fill(value);

        if (canonicalValue(await locator.evaluate(controlValue)) === canonicalValue(value)) {
          expected[original.key] = value;
          filled.push(field.label);
        } else { failed.push(field.label); miss(field, 'not-kept'); }
      } catch { failed.push(field.label); miss(field, reasons.get(field.key) || 'not-kept'); }
    }
    await new Promise(resolve => setTimeout(resolve, 200));
    const after = await fieldsOn(session.page);
    const sameAfter = sameQuestions(after);
    if (!sameAfter && !uploadsOnly(after)) formChanged = true;
    const readback = {}, attachments = {};
    for (const field of current) {
      if (field.type === 'file' && acceptedUploads.has(field.key) && !sameAfter) { attachments[field.key] = true; continue; }
      const actual = locate(after, field);
      if (!actual) continue;
      if (field.type !== 'file') {
        readback[field.key] = actual.value;
      } else {
        const selected = actual.attached && (!expected[field.key] ||
          canonicalValue(await session.page.frames()[actual.frameIndex].locator(actual.selector).evaluate(controlValue, undefined, { timeout: 1500 }).catch(() => '')) === canonicalValue(expected[field.key]));
        attachments[field.key] = Boolean(selected || acceptedUploads.has(field.key));
      }
    }
    const validation = [];
    for (const frame of session.page.frames()) {
      try {
        if (!portalFrame(frame.url(), session.root)) continue;
        validation.push(...await frame.locator('[aria-invalid="true"]:visible,[role="alert"]:visible').allTextContents());
      } catch {}
    }
    await this.saveSession(session);
    await this.settleHeld(session);
    await this.audit?.append({ action: 'fill', reason: 'approved packet answers applied to the portal', jobId: job.id, artifact: pdfPath ? pdfPath.split('/').pop() : null, outcome: `${filled.length} filled, ${uploads.length} uploads, ${failed.length} failed` }).catch(() => {});
    return { filled, skipped, failed, uploads, formChanged, kept, misses, expected, readback, attachments, validation: validation.map(text => text.trim().slice(0, 500)).filter(Boolean).slice(0, 20), note: formChanged ? 'The portal changed its questions. Completed answers are preserved; inspect the new fields before continuing.' : 'No buttons were clicked. Attachment status distinguishes local file selection from a server-accepted transfer. Check sensitive fields and required questions in the browser.' };
  }
  async handoff(id) {
    const session = this.sessions.get(id);
    if (!session || closedSession(session)) throw new Error('The application window was closed, so there is nothing to take over. Press “Open & inspect application” to start again.');
    if (session.handedOff) throw new Error('You already have the browser. Submit the application there, then confirm it in Plainhand.');
    await setSubmissionGuard(session.context, false, [...ATS_HOSTS, session.root].filter(Boolean));
    await session.context.unroute('**/*');
    session.handedOff = true; session.handoffKind = 'submit';
    this.startWatch(session);
    await session.page.bringToFront();
  }
  async close(id) { const session = this.sessions.get(id); if (session) { this.stopWatch(session); try { if (!session.page.isClosed()) await this.saveSession(session); } finally { await session.browser.close(); this.sessions.delete(id); } } }
  async closeAll() {
    const results = await Promise.allSettled([...this.sessions.keys()].map(id => this.close(id)));
    const failed = results.filter(result => result.status === 'rejected');
    if (failed.length) throw new Error('Some browser sessions could not close. Check any managed browsers in your provider account.');
  }
}

// The candidate's links by kind, from the free-text links field.
export function profileLinks(profile) {
  const urls = String(profile?.links || '').match(/https?:\/\/[^\s,;]+/gi) || [];
  const of = rx => urls.find(u => rx.test(u)) || '';
  const linkedin = of(/linkedin\.com/i), github = of(/github\.com/i);
  return { linkedin, github, website: urls.find(u => u !== linkedin && u !== github) || '' };
}

// Standard identity fields answered from the profile, with no model call. Name
// variants a person would choose themselves (preferred name, pronunciation,
// pronouns) are left to them; "legal name" is the name, not a legal question.
export function defaultFieldAnswers(fields, profile) {
  const answers = {};
  const links = profileLinks(profile);
  const personal = /prefer|pronunc|pronoun|nick/;
  const thirdParty = /\b(?:references?|referrals?|referees?|supervisors?|managers?|emergency\s*contacts?)\b/i;
  for (const field of fields) {
    const label = field.label.toLowerCase();
    const contactContext = [field.label, field.name, field.nativeName, field.sectionContext?.label].join(' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
    if (populatedField(field) || thirdParty.test(contactContext) || field.type === 'checkbox') continue;
    if (field.sectionContext && /education|employment|experience|project/i.test(field.sectionContext.label)) continue;
    const name = !personal.test(label) && field.type !== 'file';
    // "Legal First and Last Name" (Ashby) asks for the whole name in one box.
    if (name && /\b(?:first|given)\s*(?:and|&|\+|\/)\s*(?:last|family|sur)\s*name/.test(label)) { answers[field.key] = profile.name; continue; }
    if (name && /(first|given) ?name/.test(label)) { answers[field.key] = profile.name.split(' ')[0]; continue; }
    if (name && /(last|family) ?name|surname/.test(label)) { answers[field.key] = profile.name.split(' ').slice(1).join(' '); continue; }
    if (name && /^\W*(full |legal |your )?(full )?name\W*$|^\W*(full|legal) name/.test(label)) { answers[field.key] = profile.name; continue; }
    if (isSensitiveLabel(label)) continue;
    if (field.type === 'file') {
      const fileHint = `${label} ${field.nativeId || ''} ${field.name || ''}`.toLowerCase();
      if (/cover.?letter/.test(fileHint)) answers[field.key] = '__cover_letter__';
      else if (isResumeLabel(fileHint)) answers[field.key] = '__resume__';
    }
    else if (field.type === 'email' || /e.?mail/.test(label)) answers[field.key] = profile.email;
    else if (/phone|mobile/.test(label)) answers[field.key] = profile.phone;
    else if (/linkedin/.test(label)) answers[field.key] = links.linkedin;
    else if (/github/.test(label)) answers[field.key] = links.github;
    else if (/portfolio|website|personal (site|url)/.test(label)) answers[field.key] = links.website;
    else if (/^\W*(current )?(location|city)\b/.test(label) && field.type !== 'select-one') answers[field.key] = profile.location;
    // "If located in the US, in what city and state do you reside?" (Stripe) asks the same.
    else if (/\bcity,? (?:and|&) state\b/.test(label) && !/country/.test(label) && ['text', 'textarea'].includes(field.type) && spelledOutPlace(profile.location, { phone: profile.phone })) answers[field.key] = profile.location;
    // A bare "Country" (Greenhouse's phone and address country) for a profile located
    // in a US "City, ST". Residence or work-eligibility country questions never match.
    else if (/^\W*country\W*$/.test(label) && field.type !== 'select-one' && spelledOutPlace(profile.location, { phone: profile.phone })) answers[field.key] = 'United States';
    // "Country where you currently reside" is a fact the location settles: a US state or
    // city and state means the United States. Where you may work or were born is not.
    else if (RESIDENCE_COUNTRY.test(label) && !/\b(?:work|working|authori[sz]|birth|born|citizen|nationality|sponsor|anticipate|relocat)/.test(label) && field.type !== 'checkbox') {
      const country = residenceCountry(profile, field);
      if (country) answers[field.key] = country;
    }
    // "School" on an application form is the school in the resume's education entry.
    else if (SCHOOL_LABEL.test(label) && !field.sectionContext && field.type !== 'select-one') {
      const school = schoolFromResume(profile?.resume);
      if (school) answers[field.key] = school;
    }
  }
  for (const key of Object.keys(answers)) if (!answers[key]) delete answers[key];
  return answers;
}
