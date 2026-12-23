// Company job boards Plainhand can read, and the one bounded way it reads them.
import { isBoardUrl, pinnedFetch, privateHost } from '../net/public-web.mjs';
import greenhouse from '../../providers/greenhouse.mjs';
import lever from '../../providers/lever.mjs';
import ashby from '../../providers/ashby.mjs';
import workable from '../../providers/workable.mjs';
import smartrecruiters from '../../providers/smartrecruiters.mjs';
import recruitee from '../../providers/recruitee.mjs';
import workday, { isWorkdaySearchUrl, workdayBoard } from '../../providers/workday.mjs';
import { isBotCheck } from '../../providers/_http.mjs';

const DISCOVERY_HOSTS = new Set(['boards-api.greenhouse.io', 'api.lever.co', 'api.eu.lever.co', 'api.ashbyhq.com', 'apply.workable.com', 'api.smartrecruiters.com']);
function discoveryTarget(target) {
  const parsed = new URL(target);
  return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.port &&
    (DISCOVERY_HOSTS.has(parsed.hostname) || TENANT_HOST.test(parsed.hostname));
}// Hosts with a per-company subdomain: <company>.recruitee.com and Workday's
// <tenant>.wd<N>.myworkdayjobs.com. Like every discovery host, they are checked to
// resolve to public addresses before each request.
const TENANT_HOST = /^[a-z0-9][a-z0-9-]*\.(?:recruitee\.com|wd\d{1,3}\.myworkdayjobs\.com)$/i;
const DISCOVERY_MAX_BYTES = 20 * 1024 * 1024;
// An honest client name. Node's default ("node") is refused by some boards' bot checks;
// Plainhand names itself and never poses as a browser.
export const DISCOVERY_USER_AGENT = 'Mozilla/5.0 (compatible; Plainhand job discovery)';// Reads a response body up to a size cap, so a board cannot stream without end.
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
}const BOARD_PROVIDERS = [greenhouse, lever, ashby, workable, smartrecruiters, recruitee, workday];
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
}const MAX_DISCOVERY_REDIRECTS = 3;// Board APIs are read with GET. A redirect is followed only to another board API
// endpoint on a public address, checked again at every hop, so a board can move
// without discovery ever reaching an arbitrary or private host. The one POST is a
// Workday board's own job search: a small JSON body to exactly that endpoint, with
// no redirect followed. hostCheck is a test seam; production resolves DNS. The default
// fetcher (pinnedFetch) connects only to the addresses that passed the public check,
// so a name cannot resolve to a private address between the check and the connection.
export async function discoveryRequest(target, { timeoutMs = 30000, fetcher = pinnedFetch, hostCheck = privateHost, method = 'GET', body } = {}) {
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
// The context a provider reads through. disclose() is how a provider says its list is not
// the whole board; nothing downstream may treat such a list as complete.
export function boardContext({ fetcher = pinnedFetch, hostCheck = privateHost, terms = [], workdaySchedule, limits = [] } = {}) {
  const read = async (target, options = {}) => cappedText(await discoveryRequest(target, { timeoutMs: options.timeoutMs, method: options.method, body: options.body, fetcher, hostCheck }));
  return {
    transport: 'http',
    fetchJson: async (target, options) => JSON.parse(await read(target, options)),
    fetchText: (target, options) => read(target, options),
    searchTerms: terms,
    schedule: workdaySchedule,
    disclose: limit => { if (!limits.some(l => l.kind === limit.kind)) limits.push(limit); },
  };
}
export { isBoardUrl };
