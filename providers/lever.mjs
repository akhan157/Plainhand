// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Lever provider — hits the public postings endpoint.
// Auto-detects from careers_url `https://jobs.lever.co/<slug>` (US) or
// `https://jobs.eu.lever.co/<slug>` (EU, served by api.eu.lever.co). The host is
// parsed, so a URL that only mentions jobs.lever.co in its path or query is not Lever.

// A Map, so inherited Object properties ("constructor", "__proto__") are never hosts.
const API_HOSTS = new Map([['jobs.lever.co', 'api.lever.co'], ['jobs.eu.lever.co', 'api.eu.lever.co']]);

function resolveApiUrl(entry) {
  let parsed;
  try { parsed = new URL(entry.careers_url || ''); } catch { return null; }
  const apiHost = parsed.protocol === 'https:' ? API_HOSTS.get(parsed.hostname.toLowerCase()) ?? null : null;
  const slug = parsed.pathname.split('/').filter(Boolean)[0];
  if (!apiHost || !slug || !/^[A-Za-z0-9_.-]+$/.test(slug)) return null;
  return `https://${apiHost}/v0/postings/${slug}`;
}

// Job contract (providers/_types.js): a non-empty title and an absolute http(s) URL.
function isJobUrl(value) {
  try { return ['https:', 'http:'].includes(new URL(value).protocol); } catch { return false; }
}

const strip = html => String(html || '').replace(/<\/(?:li|p|div|h\d)>|<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const leverText = j => [j.descriptionPlain, ...(Array.isArray(j.lists) ? j.lists.map(l => `${l?.text || ''}\n${strip(l?.content)}`) : []), j.additionalPlain].filter(Boolean).join('\n\n').slice(0, 40000);

/** @type {Provider} */
export default {
  id: 'lever',

  detect(entry) {
    const apiUrl = resolveApiUrl(entry);
    return apiUrl ? { url: apiUrl } : null;
  },

  async fetch(entry, ctx) {
    const apiUrl = resolveApiUrl(entry);
    if (!apiUrl) throw new Error(`lever: cannot derive API URL for ${entry.name}`);
    const json = await ctx.fetchJson(apiUrl);
    if (!Array.isArray(json)) return [];
    return json.filter(j => j?.text && isJobUrl(j.hostedUrl)).map(j => ({
      title: j.text,
      url: j.hostedUrl,
      company: entry.name,
      location: j.categories?.location || '',
      ...(j.id ? { postingId: `lever:${String(j.id).toLowerCase()}` } : {}),
      ...(Number.isFinite(j.createdAt) ? { postedAt: new Date(j.createdAt).toISOString() } : {}),
      ...(typeof j.descriptionPlain === 'string' ? { description: leverText(j) } : {}),
    }));
  },
};
