// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Workday provider: reads the public CXS job search that every Workday career site
// (`https://<tenant>.wd<N>.myworkdayjobs.com/<locale?>/<site>`) uses for its own list.
// It is a JSON POST to `/wday/cxs/<tenant>/<site>/jobs` on the same host, returning
// `{ total, jobPostings: [{ title, externalPath, locationsText }] }`. Workday caps a
// page at 20 postings and only reports `total` on the first page.
//
// SSRF defence: the tenant subdomain is the variable part, so the host must match
// `<safe-tenant>.wd<digits>.myworkdayjobs.com` exactly, over HTTPS, with no
// credentials or port, and every request goes to that same host.

const WORKDAY_HOST_RE = /^([a-z0-9][a-z0-9-]{0,62})\.(wd\d{1,3})\.myworkdayjobs\.com$/;
// Workday locales are language-region pairs: en-US, fr-CA, pt-BR, es-419.
const LOCALE_RE = /^[a-z]{2}-(?:[a-z]{2}|\d{3})$/i;
const SITE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
// Path segments Workday itself uses that are never a career site name.
const RESERVED = new Set(['wday', 'job', 'details', 'login', 'apply', 'userhome', 'cxs']);
export const WORKDAY_PAGE_SIZE = 20;     // Workday refuses a larger limit with HTTP 400
export const WORKDAY_MAX_JOBS = 100;     // postings read per search
export const WORKDAY_MAX_SEARCHES = 5;   // keyword searches per board
const MAX_REQUESTS = 25;                 // hard ceiling per board, whatever the inputs
// Workday sits behind Cloudflare, which answers quick runs of requests with HTTP 429
// and a browser challenge. Plainhand never tries to pass a challenge: it spaces its
// requests, waits and asks again a few times, keeps the pages it already read, and
// otherwise reports that the board is busy.
const PAGE_GAP_MS = 750;
const RETRY_DELAYS_MS = [2000, 5000, 10000];
const busy = error => /** @type {any} */ (error)?.status === 429 || /\bHTTP (429|503)\b/.test(String(/** @type {any} */ (error)?.message || ''));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The board a Workday link belongs to, or null. A single-posting link
 * (`/en-US/Site/job/City/Title_JR123`) resolves to the same board as its list page.
 * @param {string} raw
 * @returns {{ host: string, tenant: string, shard: string, locale: string, site: string, root: string, api: string } | null}
 */
export function workdayBoard(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  let parsed;
  try { parsed = new URL(raw); } catch { return null; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return null;
  const host = parsed.hostname.toLowerCase();
  const match = WORKDAY_HOST_RE.exec(host);
  if (!match) return null;
  const segments = parsed.pathname.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch { return ''; } });
  let locale = '';
  if (segments.length > 1 && LOCALE_RE.test(segments[0]) && !RESERVED.has(segments[1].toLowerCase())) locale = segments.shift() || '';
  const site = segments[0] || '';
  // A locale on its own (`/en-US`) names no career site.
  if (!SITE_RE.test(site) || RESERVED.has(site.toLowerCase()) || LOCALE_RE.test(site)) return null;
  const tenant = match[1];
  return {
    host, tenant, shard: match[2], locale, site,
    root: `https://${host}/${locale ? locale + '/' : ''}${site}`,
    api: `https://${host}/wday/cxs/${tenant}/${site}/jobs`,
  };
}

/** True for exactly the CXS job-search endpoint of a Workday board. */
export function isWorkdaySearchUrl(raw) {
  let parsed;
  try { parsed = new URL(raw); } catch { return false; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) return false;
  const match = WORKDAY_HOST_RE.exec(parsed.hostname);
  if (!match) return false;
  const parts = parsed.pathname.split('/');
  return parts.length === 6 && parts[1] === 'wday' && parts[2] === 'cxs' && parts[3] === match[1] && SITE_RE.test(parts[4]) && parts[5] === 'jobs';
}

function assertWorkdayUrl(url) {
  if (!isWorkdaySearchUrl(url)) throw new Error(`workday: untrusted endpoint "${url}" — must be https://<tenant>.wd<N>.myworkdayjobs.com/wday/cxs/<tenant>/<site>/jobs`);
  return url;
}

/**
 * A posting's primary location from its path (`/job/Cedar-Park-TX/...` → "Cedar Park TX").
 * @param {string} externalPath
 */
function pathLocation(externalPath) {
  const segment = String(externalPath || '').split('/').filter(Boolean)[1] || '';
  let text = '';
  try { text = decodeURIComponent(segment); } catch { return ''; }
  return text.replace(/-+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Parse one CXS search page. Exported for unit tests.
 *
 * - url: the board root plus the posting's `externalPath` (`/job/...`). A path that
 *   is not a plain `/job/` path on the same board is left out.
 * - location: `locationsText` when it names a place. Workday writes "3 Locations"
 *   for a role open in several places; the posting path still names the first one,
 *   so that becomes "Briggs TX and 2 other locations".
 *
 * @param {any} json
 * @param {string} companyName
 * @param {{ root: string, host: string }} board
 * @returns {Array<{title: string, url: string, company: string, location: string}>}
 */
export function parseWorkdayResponse(json, companyName, board) {
  const items = json?.jobPostings;
  if (!Array.isArray(items)) return [];
  return items.filter(j => j && typeof j === 'object').map(j => {
    const title = typeof j.title === 'string' ? j.title.replace(/\s+/g, ' ').trim() : '';
    const path = typeof j.externalPath === 'string' ? j.externalPath : '';
    let url = '';
    if (/^\/job\/[^?#]+$/.test(path) && !path.includes('..') && !path.includes('//')) {
      try {
        const parsed = new URL(board.root + path);
        if (parsed.protocol === 'https:' && parsed.hostname === board.host && parsed.pathname.startsWith(new URL(board.root).pathname + '/job/')) url = parsed.href;
      } catch { url = ''; }
    }
    const text = typeof j.locationsText === 'string' ? j.locationsText.trim() : '';
    const several = /^(\d+)\s+locations?$/i.exec(text);
    const primary = pathLocation(path);
    const location = several ? (primary ? `${primary} and ${Number(several[1]) - 1} other location${Number(several[1]) - 1 === 1 ? '' : 's'}` : text) : text;
    return { title, url, location, company: companyName };
  }).filter(job => job.title && job.url);
}

/** @type {Provider & { searchable: true }} */
export default {
  id: 'workday',
  // Workday searches server side, so a keyword filter can reach past the first page.
  searchable: true,

  detect(entry) {
    const board = workdayBoard(typeof entry.careers_url === 'string' ? entry.careers_url : '');
    return board ? { url: board.api } : null;
  },

  /**
   * @param {import('./_types.js').PortalEntry} entry
   * @param {import('./_types.js').Context & { searchTerms?: string[], sleep?: (ms: number) => Promise<void> }} ctx
   */
  async fetch(entry, ctx) {
    const board = workdayBoard(typeof entry.careers_url === 'string' ? entry.careers_url : '');
    if (!board) throw new Error(`workday: cannot derive the job search for ${entry.name}`);
    assertWorkdayUrl(board.api);
    const terms = [...new Set((Array.isArray(ctx.searchTerms) ? ctx.searchTerms : []).map(t => String(t).trim().slice(0, 100)).filter(Boolean))].slice(0, WORKDAY_MAX_SEARCHES);
    const searches = terms.length ? terms : [''];
    const seen = new Set(), jobs = [];
    const sleep = ctx.sleep || pause;
    let requests = 0;
    for (const searchText of searches) {
      let total = Infinity;
      for (let offset = 0; offset < Math.min(total, WORKDAY_MAX_JOBS) && requests < MAX_REQUESTS; offset += WORKDAY_PAGE_SIZE) {
        if (requests++) await sleep(PAGE_GAP_MS);
        const body = JSON.stringify({ appliedFacets: {}, limit: WORKDAY_PAGE_SIZE, offset, searchText });
        let json;
        for (let attempt = 0; ; attempt++) {
          try {
            json = await ctx.fetchJson(board.api, { method: 'POST', redirect: 'error', headers: { accept: 'application/json', 'content-type': 'application/json' }, body });
            break;
          } catch (error) {
            const message = String(/** @type {any} */ (error)?.message || error);
            if (busy(error) && attempt < RETRY_DELAYS_MS.length) { await sleep(RETRY_DELAYS_MS[attempt]); continue; }
            if ([404, 410, 422].includes(/** @type {any} */ (error)?.status) || /\bHTTP (404|410|422)\b/.test(message)) throw new Error(`workday: no career site "${board.site}" at ${board.host}. Copy the link from the company's Workday job list.`);
            if (busy(error)) {
              // Roles already read are still real postings; a busy board ends the read early.
              if (jobs.length) return jobs;
              throw new Error('workday: the board is busy right now. Check sources again in a few minutes.');
            }
            throw error;
          }
        }
        if (offset === 0 && Number.isFinite(json?.total)) total = json.total;
        const page = Array.isArray(json?.jobPostings) ? json.jobPostings.length : 0;
        for (const job of parseWorkdayResponse(json, entry.name, board)) if (!seen.has(job.url)) { seen.add(job.url); jobs.push(job); }
        if (page < WORKDAY_PAGE_SIZE) break;
      }
    }
    return jobs;
  },
};
