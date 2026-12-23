// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// SmartRecruiters provider — hits the public postings API.
// Auto-detects from careers_url pattern
// `https://(careers|jobs).smartrecruiters.com/<slug>`. A tracked_companies
// entry can also set `provider: smartrecruiters` explicitly to bypass
// detection (useful when the public careers URL is a branded custom domain).

const ALLOWED_SMARTRECRUITERS_HOSTS = new Set(['api.smartrecruiters.com']);
const SR_CAREERS_HOSTS = new Set(['careers.smartrecruiters.com', 'jobs.smartrecruiters.com']);
const SR_PAGE_SIZE = 100;
const SR_MAX_PAGES = 50;  // safety cap (5000 postings @ 100/page)

function assertSmartRecruitersUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`smartrecruiters: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`smartrecruiters: URL must use HTTPS: ${url}`);
  if (!ALLOWED_SMARTRECRUITERS_HOSTS.has(parsed.hostname)) {
    throw new Error(`smartrecruiters: untrusted hostname "${parsed.hostname}" — must be one of: ${[...ALLOWED_SMARTRECRUITERS_HOSTS].join(', ')}`);
  }
  return url;
}

function resolveSlug(entry) {
  const raw = typeof entry.careers_url === 'string' ? entry.careers_url : '';
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (!SR_CAREERS_HOSTS.has(parsed.hostname)) return null;
  const slug = parsed.pathname.split('/').filter(Boolean)[0];
  return slug || null;
}

function buildPostingsUrl(slug, offset = 0) {
  return `https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=${SR_PAGE_SIZE}&offset=${offset}&status=PUBLIC`;
}

function resolveApiUrl(entry) {
  const slug = resolveSlug(entry);
  return slug ? buildPostingsUrl(slug, 0) : null;
}

/** @type {Provider} */
export default {
  id: 'smartrecruiters',

  detect(entry) {
    const apiUrl = resolveApiUrl(entry);
    return apiUrl ? { url: apiUrl } : null;
  },

  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) throw new Error(`smartrecruiters: cannot derive API URL for ${entry.name}`);

    const all = [];
    for (let page = 0; page < SR_MAX_PAGES; page++) {
      const apiUrl = buildPostingsUrl(slug, page * SR_PAGE_SIZE);
      assertSmartRecruitersUrl(apiUrl);
      const json = await ctx.fetchJson(apiUrl, { redirect: 'error' });
      const items = Array.isArray(json?.content) ? json.content.length : 0;
      all.push(...parseSmartRecruitersResponse(json, entry.name, slug));
      // Paging follows the raw page size, so postings left out for a missing URL
      // never end the scan early.
      if (items < SR_PAGE_SIZE) break;  // last page (short or empty)
      if (page === SR_MAX_PAGES - 1) ctx.disclose?.({ kind: 'cap', message: `Plainhand reads the first ${SR_MAX_PAGES * SR_PAGE_SIZE} roles on this board.` });
    }
    return all;
  },
};

/**
 * Parse a SmartRecruiters /postings response. Exported for unit tests.
 *
 * SmartRecruiters returns:
 *   { content: [{ id, name, ref, location: { fullLocation?, city?, region?, country?, remote? } }] }
 *
 * - location: prefer `fullLocation`; else assemble from city/region/country
 *   parts (skipping empties); append "Remote" when `location.remote` is true.
 * - url: `j.ref` is an `api.smartrecruiters.com/v1/companies/<slug>/postings/<id>`
 *   URL — rewrite to the public posting page `jobs.smartrecruiters.com/<slug>/<id>`
 *   (the `/postings/` segment exists only on the API; that page path is a 404).
 *   If `ref` is missing, synthesise a URL from the SmartRecruiters company slug
 *   (the careers URL's first path segment) + posting id; the display name is only
 *   a fallback because it often differs from the slug. A posting with no title or
 *   no URL is left out (Job contract, providers/_types.js).
 *
 * @param {any} json
 * @param {string} companyName
 * @param {string} [companySlug]  SmartRecruiters company identifier
 * @returns {Array<{title: string, url: string, company: string, location: string}>}
 */
export function parseSmartRecruitersResponse(json, companyName, companySlug = '') {
  const items = json?.content;
  if (!Array.isArray(items)) return [];
  // A null or non-object posting is skipped rather than failing the whole board.
  return items.filter(j => j && typeof j === 'object').map(j => {
    const loc = j.location || {};
    const fullLocation = loc.fullLocation || [loc.city, loc.region, loc.country].filter(Boolean).join(', ');
    const remote = loc.remote ? 'Remote' : '';
    const location = [fullLocation, remote].filter(Boolean).join(', ');
    const slugified = (j.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    let url = '';
    if (typeof j.ref === 'string') {
      let parsedRef;
      try { parsedRef = new URL(j.ref); } catch { parsedRef = null; }
      if (parsedRef
          && parsedRef.protocol === 'https:'
          && parsedRef.hostname === 'api.smartrecruiters.com'
          && parsedRef.pathname.startsWith('/v1/companies/')) {
        const [refSlug, segment, id] = parsedRef.pathname.slice('/v1/companies/'.length).split('/');
        if (refSlug && segment === 'postings' && id) url = `https://jobs.smartrecruiters.com/${refSlug}/${id}`;
      }
    }
    if (!url && j.id) {
      const slug = companySlug && /^[A-Za-z0-9_-]+$/.test(companySlug)
        ? companySlug
        : (companyName || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      if (slug) {
        url = `https://jobs.smartrecruiters.com/${slug}/${encodeURIComponent(String(j.id))}-${slugified}`;
      }
    }
    return { title: j.name || '', url, location, company: companyName, ...(j.id ? { postingId: `smartrecruiters:${j.id}` } : {}), ...(j.refNumber ? { requisitionId: String(j.refNumber) } : {}), ...(j.releasedDate ? { postedAt: j.releasedDate } : {}) };
  }).filter(job => job.title && job.url);
}
