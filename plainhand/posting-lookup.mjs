// Company, role and location of a public posting, read from the applicant tracking
// system's own public data (Greenhouse and Lever JSON, the Ashby page title), so "Add a
// job" does not need them typed when the link is enough. Read-only: it fetches one
// public page or JSON document from a known ATS host and never sends anything.
//
// Only Greenhouse, Lever and Ashby hosts are read. Any other link returns nothing and
// the person types the company and role as before.

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 2_000_000;
const SLUG = /^[A-Za-z0-9_.-]+$/;

// "acme-robotics" → "Acme Robotics". Used only when the posting data names no company.
export function companyFromSlug(slug) {
  let text = String(slug || '');
  try { text = decodeURIComponent(text); } catch {}
  return text.split(/[-_.]+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join(' ');
}

const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
const decode = text => String(text || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, name) => {
  const key = name.toLowerCase();
  if (entities[key]) return entities[key];
  const code = key.startsWith('#x') ? parseInt(key.slice(2), 16) : key.startsWith('#') ? parseInt(key.slice(1), 10) : NaN;
  return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : all;
});

async function read(fetchImpl, target, accept) {
  const response = await fetchImpl(target, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept, 'user-agent': 'Mozilla/5.0 (compatible; Plainhand)' } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new Error('Posting page is too large.');
  return text;
}

// "Senior Analyst @ Acme" and "Senior Analyst at Acme" and "Senior Analyst - Acme".
export function splitPageTitle(title) {
  const text = clean(decode(title));
  for (const separator of [' @ ', ' at ', ' | ', ' - ', ' – ', ' — ']) {
    const at = text.lastIndexOf(separator);
    if (at > 0) return { title: text.slice(0, at).trim(), company: text.slice(at + separator.length).trim() };
  }
  return { title: text, company: '' };
}

function pageFacts(html) {
  const meta = name => decode((new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i').exec(html) || new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, 'i').exec(html) || [])[1] || '');
  // schema.org JobPosting, when the page carries one.
  for (const block of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(block[1]);
      const posting = [].concat(data, data?.['@graph'] || []).find(item => item?.['@type'] === 'JobPosting');
      if (posting?.title) {
        const place = [].concat(posting.jobLocation || [])[0]?.address;
        return { title: clean(posting.title), company: clean(posting.hiringOrganization?.name), location: clean([place?.addressLocality, place?.addressRegion].filter(Boolean).join(', ')) };
      }
    } catch {}
  }
  const raw = meta('og:title') || decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');
  return { ...splitPageTitle(raw), location: '' };
}

// Returns { company, title, location } with whatever was found ('' for the rest), or
// null for a link that is not a Greenhouse, Lever or Ashby posting. Throws only for
// network failures, which callers treat as "nothing found".
export async function lookupPosting(link, { fetch: fetchImpl = globalThis.fetch } = {}) {
  let url;
  try { url = new URL(link); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  if (['boards.greenhouse.io', 'job-boards.greenhouse.io', 'job-boards.eu.greenhouse.io'].includes(host)) {
    // /{slug}/jobs/{id}, or the embed form /embed/job_app?for={slug}&token={id}
    const embedded = parts[0] === 'embed';
    const slug = embedded ? url.searchParams.get('for') : parts[0];
    const id = embedded ? url.searchParams.get('token') : parts[1] === 'jobs' ? parts[2] : url.searchParams.get('gh_jid');
    if (!slug || !SLUG.test(slug) || !id || !/^\d+$/.test(id)) return null;
    const data = JSON.parse(await read(fetchImpl, `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs/${id}`, 'application/json'));
    return { company: clean(data.company_name) || companyFromSlug(slug), title: clean(data.title), location: clean(data.location?.name) };
  }

  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
    const [slug, id] = parts;
    if (!slug || !SLUG.test(slug) || !id || !/^[0-9a-f-]{8,}$/i.test(id)) return null;
    const api = host === 'jobs.lever.co' ? 'api.lever.co' : 'api.eu.lever.co';
    const data = JSON.parse(await read(fetchImpl, `https://${api}/v0/postings/${slug}/${id}`, 'application/json'));
    return { company: companyFromSlug(slug), title: clean(data.text), location: clean(data.categories?.location) };
  }

  if (host === 'jobs.ashbyhq.com') {
    const [slug, id] = parts;
    if (!slug || !SLUG.test(slug.replace(/%/g, '')) || !id || !/^[0-9a-f-]{8,}$/i.test(id)) return null;
    const facts = pageFacts(await read(fetchImpl, `https://jobs.ashbyhq.com/${slug}/${id}`, 'text/html'));
    return { company: facts.company || companyFromSlug(slug), title: facts.title, location: facts.location };
  }
  return null;
}
