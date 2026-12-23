// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Ashby provider — hits the public posting-api endpoint.
// Auto-detects from careers_url pattern `https://jobs.ashbyhq.com/<slug>`.
//
// Ashby's public posting-api carries a ~10s+ server-side latency floor
// (response time is independent of board size) and rate-limits repeated
// unauthenticated hits. The global default timeout (10s, providers/_http.mjs)
// sits right on that floor, so requests race the timeout and abort. We give
// Ashby a longer timeout plus a backoff+jitter retry (the backoff spaces
// requests out to dodge rate-limiting).
// See .planning/codebase/ashby-scan-abort-diagnosis.md.
const ASHBY_TIMEOUT_MS = 30_000;
const ASHBY_RETRIES = 2;

// The host is parsed, so a URL that only mentions jobs.ashbyhq.com in its path or
// query is not Ashby.
function resolveApiUrl(entry) {
  let parsed;
  try { parsed = new URL(entry.careers_url || ''); } catch { return null; }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'jobs.ashbyhq.com') return null;
  const slug = parsed.pathname.split('/').filter(Boolean)[0];
  if (!slug || !/^[A-Za-z0-9_.%-]+$/.test(slug)) return null;
  return `https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`;
}

// Job contract (providers/_types.js): a non-empty title and an absolute http(s) URL.
function isJobUrl(value) {
  try { return ['https:', 'http:'].includes(new URL(value).protocol); } catch { return false; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @type {Provider} */
export default {
  id: 'ashby',

  detect(entry) {
    const apiUrl = resolveApiUrl(entry);
    return apiUrl ? { url: apiUrl } : null;
  },

  async fetch(entry, ctx) {
    const apiUrl = resolveApiUrl(entry);
    if (!apiUrl) throw new Error(`ashby: cannot derive API URL for ${entry.name}`);

    let lastErr;
    for (let attempt = 0; attempt <= ASHBY_RETRIES; attempt++) {
      if (attempt > 0) {
        // exponential backoff + jitter — spaces out retries to dodge Ashby rate-limiting
        const backoff = 1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 500);
        await sleep(backoff);
      }
      try {
        const json = await ctx.fetchJson(apiUrl, { timeoutMs: ASHBY_TIMEOUT_MS });
        const jobs = Array.isArray(json?.jobs) ? json.jobs : [];
        return jobs.filter(j => typeof j?.title === 'string' && j.title.trim() && isJobUrl(j.jobUrl)).map((j) => ({
          title: j.title.trim(),
          url: j.jobUrl,
          company: entry.name,
          location: [j.location, ...(Array.isArray(j.secondaryLocations) ? j.secondaryLocations.map(l => l?.location) : []), j.isRemote ? 'Remote' : ''].filter((v, i, all) => typeof v === 'string' && v && all.indexOf(v) === i).join('; '),
          ...(j.id ? { postingId: `ashby:${String(j.id).toLowerCase()}` } : {}),
          ...(j.publishedAt ? { postedAt: j.publishedAt } : {}),
          ...(typeof j.descriptionPlain === 'string' ? { description: j.descriptionPlain.slice(0, 40000) } : {}),
        }));
      } catch (e) {
        lastErr = e;
        // A missing board (404) or another client error will not change on retry.
        if (e?.status >= 400 && e.status < 500 && e.status !== 429) break;
      }
    }
    throw lastErr;
  },
};
