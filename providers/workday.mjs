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
// Serialize public searches across concurrent boards in this process. Long server
// cooldowns fail fast instead of keeping a discovery task asleep for minutes.
export const WORKDAY_GAP_MS = 15_000;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export function retryAfterMs(value, now = Date.now()) {
  const raw = String(value ?? '').trim();
  if (/^\d+$/.test(raw)) {
    const ms = Number(raw) * 1000;
    return Number.isSafeInteger(ms) && ms + now <= 8.64e15 ? ms : 0;
  }
  const date = /GMT$/i.test(raw) ? Date.parse(raw) : NaN;
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

export function workdayRestriction(error) {
  return [403, 429, 503].find(status => error?.status === status ||
    (!error?.status && new RegExp('(?:HTTP |→ )' + status + '\\b').test(error?.message)));
}

// Workday's bot check comes and goes, so a later search may work. Adding the job by hand does not need it.
const BOT_CHECK_MESSAGE = 'workday: a bot check stopped this search. Try again later, or open the company’s job page in your usual browser and add the job here with its link and description.';

export function createWorkdayPacer({ now = Date.now, sleep = pause } = {}) {
  let next = 0, blockedUntil = 0, status = 0, botCheck = false;
  let tail = Promise.resolve();
  const busy = () => Object.assign(new Error(botCheck ? BOT_CHECK_MESSAGE : status === 403 ? 'workday: the board restricted access. Try again later.' : 'workday: the board is busy right now. Try again later.'), { status, botCheck, retryAt: blockedUntil });
  return function schedule(request) {
    const task = tail.then(async () => {
      if (blockedUntil > now()) throw busy();
      const wait = next - now();
      if (wait > 0) await sleep(wait);
      try {
        return await request();
      } catch (error) {
        const code = workdayRestriction(error);
        if (!code) throw error;
        status = code;
        botCheck = /** @type {any} */ (error).botCheck === true;
        blockedUntil = now() + Math.max(WORKDAY_GAP_MS, retryAfterMs(/** @type {any} */ (error).retryAfter, now()) || 300_000);
        throw busy();
      } finally {
        next = now() + WORKDAY_GAP_MS;
      }
    });
    tail = task.then(() => {}, () => {});
    return task;
  };
}
const scheduleSearch = createWorkdayPacer();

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
    // Workday ends a posting path with its requisition: /job/City/Title_JR-10293.
    const requisition = url ? /_([A-Za-z]{0,6}-?\d[\w-]*)$/.exec(new URL(url).pathname)?.[1] : '';
    return { title, url, location, company: companyName, ...(requisition ? { postingId: `workday:${board.host.split('.')[0]}:${requisition.toLowerCase()}`, requisitionId: requisition } : {}) };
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
   * @param {import('./_types.js').Context & { searchTerms?: string[], schedule?: typeof scheduleSearch, disclose?: (limit: { kind: string, message: string }) => void, firstPageOnly?: boolean }} ctx
   */
  async fetch(entry, ctx) {
    const board = workdayBoard(typeof entry.careers_url === 'string' ? entry.careers_url : '');
    if (!board) throw new Error(`workday: cannot derive the job search for ${entry.name}`);
    assertWorkdayUrl(board.api);
    const terms = [...new Set((Array.isArray(ctx.searchTerms) ? ctx.searchTerms : []).map(t => String(t).trim().slice(0, 100)).filter(Boolean))].slice(0, WORKDAY_MAX_SEARCHES);
    const searches = terms.length ? terms : [''];
    if (terms.length) ctx.disclose?.({ kind: 'search', message: 'Workday returned only roles matching your titles, not the whole board.' });
    const seen = new Set(), jobs = [];
    const schedule = ctx.schedule || scheduleSearch;
    let requests = 0;
    for (const searchText of searches) {
      let total = Infinity;
      for (let offset = 0; offset < Math.min(total, WORKDAY_MAX_JOBS) && requests < MAX_REQUESTS; offset += WORKDAY_PAGE_SIZE) {
        requests++;
        const body = JSON.stringify({ appliedFacets: {}, limit: WORKDAY_PAGE_SIZE, offset, searchText });
        let json;
        try {
          json = await schedule(() => ctx.fetchJson(board.api, { method: 'POST', redirect: 'error', headers: { accept: 'application/json', 'content-type': 'application/json' }, body }));
        } catch (error) {
          const message = String(/** @type {any} */ (error)?.message || error);
          if ([404, 410, 422].includes(/** @type {any} */ (error)?.status) || /\bHTTP (404|410|422)\b/.test(message)) throw new Error(`workday: no career site "${board.site}" at ${board.host}. Copy the link from the company's Workday job list.`);
          if (jobs.length && workdayRestriction(error)) {
            ctx.disclose?.({ kind: 'interrupted', message: 'Workday stopped the search part way, so some roles are missing. Check this board again later.' });
            return jobs;
          }
          throw error;
        }
        if (offset === 0 && Number.isFinite(json?.total)) total = json.total;
        if (offset === 0 && total !== Infinity && total > WORKDAY_MAX_JOBS) ctx.disclose?.({ kind: 'cap', message: `Workday lists ${total} roles${searchText ? ` for “${searchText}”` : ''}; Plainhand read the first ${WORKDAY_MAX_JOBS}.` });
        const page = Array.isArray(json?.jobPostings) ? json.jobPostings.length : 0;
        for (const job of parseWorkdayResponse(json, entry.name, board)) if (!seen.has(job.url)) { seen.add(job.url); jobs.push(job); }
        if (ctx.firstPageOnly) return jobs;
        if (page < WORKDAY_PAGE_SIZE) break;
      }
    }
    return jobs;
  },
};
