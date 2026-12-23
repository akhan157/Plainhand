// Company, role, location and description of a public posting, read from the applicant tracking
// system's own public data (Greenhouse and Lever JSON, the Ashby page title), so "Add a
// job" does not need them typed when the link is enough. Read-only: it fetches one
// public page or JSON document from a known ATS host and never sends anything.
//
// Only Greenhouse, Lever and Ashby hosts are read. A link on an employer's own domain is
// resolved through the ATS public API when it names the posting (a Greenhouse gh_jid, a
// Lever posting id, an Ashby ashby_jid); the employer's site itself is never fetched. Any
// other link returns nothing and the person types the company and role as before.

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 2_000_000;
const SLUG = /^[A-Za-z0-9_.-]+$/;
const GREENHOUSE_HOSTS = ['boards.greenhouse.io', 'job-boards.greenhouse.io', 'job-boards.eu.greenhouse.io'];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const ATS_BOARD_HOSTS = new Set([...GREENHOUSE_HOSTS, 'jobs.lever.co', 'jobs.eu.lever.co', 'jobs.ashbyhq.com']);
// Second-level labels under a country code (example.co.uk), so the company label is
// "example", not "co".
const COUNTRY_SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu']);

// The label an employer's board slug most often is: "careers.stripe.com" → "stripe",
// "jobs.example.co.uk" → "example". A guess is only ever tried against the ATS API, which
// answers 404 for a board or posting that is not there.
export function slugCandidates(hostname) {
  const labels = String(hostname || '').toLowerCase().split('.').filter(Boolean);
  if (labels.length < 2) return [];
  const tld = labels.length > 2 && labels.at(-1).length === 2 && COUNTRY_SECOND_LEVEL.has(labels.at(-2)) ? 3 : 2;
  const label = labels.at(-tld);
  return label && SLUG.test(label) ? [label] : [];
}

// The posting a link names, whichever page it points at, or '' when it names none:
// "greenhouse:6558993" for the board link, the employer's careers link with gh_jid, and the
// application page that embeds it. Two links with the same key are one job.
export function postingKey(link) {
  let url;
  try { url = new URL(link); } catch { return ''; }
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  const ghJid = url.searchParams.get('gh_jid');
  if (GREENHOUSE_HOSTS.includes(host)) {
    const embedded = parts[0] === 'embed';
    const id = embedded ? url.searchParams.get('token') : parts[1] === 'jobs' ? parts[2] : ghJid;
    return /^\d+$/.test(id || '') ? `greenhouse:${id}` : '';
  }
  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') return UUID.test(parts[1] || '') ? `lever:${parts[1].toLowerCase()}` : '';
  if (host === 'jobs.ashbyhq.com') return UUID.test(parts[1] || '') ? `ashby:${parts[1].toLowerCase()}` : '';
  if (/^\d+$/.test(ghJid || '')) return `greenhouse:${ghJid}`;
  const ashby = url.searchParams.get('ashby_jid');
  if (UUID.test(ashby || '')) return `ashby:${ashby.toLowerCase()}`;
  // An employer's own page for a Lever posting carries the posting id in its path.
  if (url.searchParams.has('lever-source') || url.searchParams.has('lever-origin') || url.searchParams.has('lever-via')) {
    const id = parts.find(part => UUID.test(part));
    if (id) return `lever:${id.match(UUID)[0].toLowerCase()}`;
  }
  return '';
}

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

// Posting HTML as the plain text a person would paste, one line per block or list item.
export function htmlText(html) {
  return decode(String(html || '').replace(/<(script|style|template)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<li\b[^>]*>/gi, '\n- ').replace(/<(?:br|\/p|\/div|\/h[1-6]|\/ul|\/ol|\/tr)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, ''))
    .replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 40000);
}
// Greenhouse sends its HTML entity-encoded; Lever splits the text into named lists.
const greenhouseText = data => htmlText(decode(data.content));
const leverText = data => [data.descriptionPlain, ...(Array.isArray(data.lists) ? data.lists.map(l => `${l?.text || ''}\n${htmlText(l?.content)}`) : []), data.additionalPlain].filter(Boolean).join('\n\n').slice(0, 40000);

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
        return { title: clean(posting.title), company: clean(posting.hiringOrganization?.name), location: clean([place?.addressLocality, place?.addressRegion].filter(Boolean).join(', ')), description: htmlText(posting.description) };
      }
    } catch {}
  }
  const raw = meta('og:title') || decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');
  return { ...splitPageTitle(raw), location: '' };
}

// Returns { company, title, location, description } with whatever was found ('' for the rest), or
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
    return { company: clean(data.company_name) || companyFromSlug(slug), title: clean(data.title), location: clean(data.location?.name), description: greenhouseText(data) };
  }

  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
    const [slug, id] = parts;
    if (!slug || !SLUG.test(slug) || !id || !/^[0-9a-f-]{8,}$/i.test(id)) return null;
    const api = host === 'jobs.lever.co' ? 'api.lever.co' : 'api.eu.lever.co';
    const data = JSON.parse(await read(fetchImpl, `https://${api}/v0/postings/${slug}/${id}`, 'application/json'));
    return { company: companyFromSlug(slug), title: clean(data.text), location: clean(data.categories?.location), description: leverText(data) };
  }

  if (host === 'jobs.ashbyhq.com') {
    const [slug, id] = parts;
    if (!slug || !SLUG.test(slug.replace(/%/g, '')) || !id || !/^[0-9a-f-]{8,}$/i.test(id)) return null;
    const facts = pageFacts(await read(fetchImpl, `https://jobs.ashbyhq.com/${slug}/${id}`, 'text/html'));
    return { company: facts.company || companyFromSlug(slug), title: facts.title, location: facts.location, description: facts.description || '' };
  }
  if (ATS_BOARD_HOSTS.has(host)) return null;
  return employerPosting(url, parts, fetchImpl);
}

// An employer's own careers link that names an ATS posting. The slug is the company's
// domain label, tried only against the ATS public API; the first board that really holds
// that posting answers. Nothing on the employer's site is fetched.
async function employerPosting(url, parts, fetchImpl) {
  const key = postingKey(url.href);
  if (!key) return null;
  const [kind, id] = key.split(':');
  const slugs = [url.searchParams.get('for'), ...slugCandidates(url.hostname)].filter(slug => slug && SLUG.test(slug));
  for (const slug of [...new Set(slugs)]) {
    try {
      if (kind === 'greenhouse') {
        const data = JSON.parse(await read(fetchImpl, `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs/${id}`, 'application/json'));
        if (data?.id !== undefined && String(data.id) !== id) continue;
        if (!clean(data.title)) continue;
        return { company: clean(data.company_name) || companyFromSlug(slug), title: clean(data.title), location: clean(data.location?.name), description: greenhouseText(data) };
      }
      if (kind === 'lever') {
        const data = JSON.parse(await read(fetchImpl, `https://api.lever.co/v0/postings/${slug}/${id}`, 'application/json'));
        if (!clean(data.text)) continue;
        return { company: companyFromSlug(slug), title: clean(data.text), location: clean(data.categories?.location), description: leverText(data) };
      }
      if (kind === 'ashby') {
        const board = JSON.parse(await read(fetchImpl, `https://api.ashbyhq.com/posting-api/job-board/${slug}`, 'application/json'));
        const posting = (board?.jobs || []).find(job => String(job.id).toLowerCase() === id);
        if (!posting || !clean(posting.title)) continue;
        return { company: companyFromSlug(slug), title: clean(posting.title), location: clean(posting.location), description: String(posting.descriptionPlain || '').slice(0, 40000) };
      }
    } catch {}
  }
  return null;
}
