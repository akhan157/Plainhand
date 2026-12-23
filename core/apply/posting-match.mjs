// Which saved role a page belongs to. Filling the wrong role's application is worse than
// asking, so anything ambiguous or contradictory matches nothing.
import { isBoardUrl, jobUrl } from '../net/public-web.mjs';

// Two URLs are the same posting when they normalise to the same page, ignoring a
// trailing slash and the /apply step (Lever, Ashby), or carry the same Greenhouse
// job id (employer pages embed Greenhouse with ?gh_jid=). A job board is different:
// its paths are shared list and search routes, and the posting is identified by an
// id in the query (?jk=, ?vjk=, ?currentJobId=, ?jobListingId=) or in a path segment
// (/jobs/view/<id>). A board page with no id, or with two different ids, matches
// nothing: guessing would offer the wrong role's application.
const POSTING_ID_PARAM = /^(?:jk|vjk|currentjobid|joblistingid|jl|jobid|job_id|jid)$/i;
const POSTING_ID_VALUE = /^[a-z0-9_-]{4,64}$/i;
// Indeed serves the same product on country domains. The key is host-scoped, so this
// only decides whether path-only keys are allowed; they never are on a board.
const REGIONAL_BOARD_HOST = /(^|\.)indeed\.(?:[a-z]{2,3}|com\.[a-z]{2}|co\.[a-z]{2})$/i;
const boardHost = hostname => REGIONAL_BOARD_HOST.test(hostname) || isBoardUrl(`https://${hostname}/`);
const boardId = url => {
  const ids = new Set();
  if (/(^|\.)linkedin\.com$/i.test(url.hostname)) {
    const fromPath = url.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d{6,})(?:\/|$)/)?.[1];
    if (fromPath) ids.add(fromPath);
  }
  for (const [key, value] of url.searchParams) if (POSTING_ID_PARAM.test(key) && POSTING_ID_VALUE.test(value)) ids.add(value);
  return ids.size === 1 ? [...ids][0].toLowerCase() : null;   // none, or contradictory ids
};
// An employer or ATS page that names its posting in the query (?gh_jid=, ?job_id=,
// ?postingId=, Taleo's ?job=, SuccessFactors' ?career_job_req_id=, UltiPro's
// ?opportunityId=, a generic ?id=, ...) is that posting and no other: the page's path
// is often a shared listing (/openings, /careers, /jobdetail.ftl) that every role on
// the site lives under.
const QUERY_POSTING_ID = /^(?:gh_jid|job_?id|jid|posting_?id|req_?id|requisition_?id|job|id|opportunity_?id|career_job_req_id|job_?req_?id|pid)$/i;
// Query parameters that say how someone arrived, which language they read in, or how an
// application site is being shown (Lever's ?lever-via=, LinkedIn's ?trk=, Workday's
// ?from=, Ashby's ?embed=, iCIMS' ?in_iframe= and ?mode=, ?iis=), never which posting it
// is. Every other parameter is part of the page's identity: two addresses on one path
// that disagree about any of them are not one posting.
const TRACKING_PARAM = /^(?:utm_.*|source|src|ref|referrer|gh_src|lever-source|lever-origin|lever-via|trk|fbclid|gclid|mc_cid|mc_eid|lang|locale|hl|in_iframe|embed|from|mode|iis)$/i;
const GREENHOUSE_HOST = /(^|\.)greenhouse\.io$/i;
const GREENHOUSE_ID = /^\d{4,20}$/;
const EMPTY = Object.freeze({ keys: [], ghId: null, ghSlug: null, postingId: null, base: null, params: null, host: null, route: null });
// A single-page careers site that routes by fragment (/careers#/jobs/1, /careers#!/jobs/1)
// names its posting there, so the route is part of the posting's identity. Any other
// fragment (#apply, #section-2) is a place on the page and is ignored.
function hashRoute(value) {
  let hash;
  try { hash = new URL(value).hash; } catch { return null; }
  const route = hash.match(/^#!?(\/.*)$/)?.[1];
  if (!route) return null;
  const clean = route.replace(/\/+$/, '');
  return clean || '/';
}
export function postingKeys(value) {
  let href;
  try { href = jobUrl(value); } catch { return { ...EMPTY }; }
  const url = new URL(href);
  const host = url.hostname.toLowerCase();
  const path = url.pathname.replace(/\/+$/, '');
  if (boardHost(url.hostname)) {
    const id = boardId(url);
    return { ...EMPTY, keys: id ? [`${host.replace(/^www\./, '')}:${id}`] : [], host };
  }
  const route = hashRoute(value);
  const stepless = path.replace(/\/(apply|application)$/i, '');
  const base = url.origin + stepless;
  // Greenhouse ids only where they are Greenhouse's: ?gh_jid= on any site (an employer
  // page embedding Greenhouse), and on Greenhouse itself the embedded form's ?token=
  // and the board's /<company>/jobs/<id>. Another site's /jobs/<n> is its own numbering.
  const greenhouse = GREENHOUSE_HOST.test(host);
  const embed = greenhouse && /^\/embed\/job_app$/i.test(path);
  const boardPath = greenhouse ? stepless.match(/^\/([^/]+)\/jobs\/(\d{4,20})$/) : null;
  const ghIds = new Set();
  const queryIds = new Set();
  // Every non-tracking parameter, by name exactly as written, with its value(s) exactly
  // as written: an opaque posting id or token is case-sensitive (?token=ABC12 is not
  // ?token=abc12). A name repeated with different values (?for=acme&for=beta,
  // ?job=1&job=2) names two things at once, and such an address is no single posting.
  const params = new Map();
  let repeated = false;
  for (const [key, raw] of url.searchParams) {
    const id = raw.trim();
    const name = key.toLowerCase();
    if (!TRACKING_PARAM.test(key)) {
      const seen = params.get(key);
      if (seen && seen !== id) repeated = true;
      params.set(key, id);
    }
    if (!id) continue;
    if (QUERY_POSTING_ID.test(key) || (embed && name === 'token')) {
      queryIds.add(id);
      if ((name === 'gh_jid' || name === 'token') && GREENHOUSE_ID.test(id)) ghIds.add(id);
    }
  }
  if (repeated) return { ...EMPTY, host, contradictory: true };
  const slugs = embed ? url.searchParams.getAll('for').map(slug => slug.trim().toLowerCase()).filter(Boolean) : [];
  if (new Set(slugs).size > 1) return { ...EMPTY, host, contradictory: true };
  // A company slug is a name, not an opaque id: Greenhouse treats it case-insensitively.
  const ghSlug = (embed ? slugs[0] : boardPath && boardPath[1].toLowerCase() !== 'embed' ? boardPath[1] : null)?.toLowerCase() || null;
  if (boardPath) ghIds.add(boardPath[2]);
  const ids = new Set([...ghIds, ...queryIds]);
  // Two different ids in one address are not one posting: match nothing.
  if (ids.size > 1) return { ...EMPTY, host, contradictory: true };
  const postingId = ids.size ? [...ids][0] : null;
  const ghId = ghIds.size ? [...ghIds][0] : null;
  // With an id in the query, the queryless path names every posting on the site, so
  // it is never a key: only the whole address and the id under this page are.
  let keys = queryIds.size ? [href, `${base}#posting=${postingId}`] : [href, url.origin + path, base];
  // A routed fragment is part of every key: /careers#/jobs/1 is not /careers#/jobs/2.
  if (route) keys = keys.map(key => `${key}#route=${route}`);
  return { keys, ghId, ghSlug, postingId, queryId: queryIds.size > 0, base, params, host, greenhouse, route };
}
// A Greenhouse company slug and an employer's own host agree when the slug is one of the
// host's whole labels, or one whole hyphen-separated part of a label ("acme" and
// acme.example, careers.acme.example, acme-inc.example), or the same letters and digits
// as a whole label ("acme-robotics" and acmerobotics.example). A shorter piece of a
// label ("ac" in careers.acme.example) is not the employer's name.
const alnum = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const GENERIC_LABEL = new Set(['www', 'com', 'jobs', 'job', 'careers', 'career', 'boards', 'apply', 'example', 'inc', 'co', 'net', 'org', 'io']);
function slugFitsHost(slug, host) {
  const name = alnum(slug);
  if (name.length < 2 || GENERIC_LABEL.has(name)) return false;
  return String(host || '').toLowerCase().split('.').some(label => alnum(label) === name || label.split('-').some(part => alnum(part) === name));
}
// A Greenhouse job id says which saved role a page is only when both addresses carry a
// real Greenhouse id and Greenhouse itself serves the page, or the page is on the saved
// role's own site (an employer careers page that embeds Greenhouse with ?gh_jid=). Any
// other site can put any number in its address, and must never be offered a saved
// role's approved answers because of it. Two Greenhouse boards for different companies
// number their jobs independently, so their company names must agree too, and a
// Greenhouse address that names its company must name the employer site it is matched
// with.
function ghIdTrusted(page, known) {
  if (!(page.ghId && known.ghId && page.ghId === known.ghId)) return false;
  if (page.host === known.host) return true;
  if (!page.greenhouse) return false;
  // page is Greenhouse; known is Greenhouse (slugs compared in samePosting) or the employer's own page.
  if (known.greenhouse) return true;
  return !page.ghSlug || slugFitsHost(page.ghSlug, known.host);
}
// Two addresses on the same path whose non-tracking query parameters disagree: a
// parameter both carry with different values, or one only one of them carries
// (?token=ABC12 against the bare path, ?posting=aa against bare /apply), or whose
// fragment routes differ (/careers#/jobs/1 against #/jobs/2, or against no route).
function queryContradiction(page, known) {
  if (!page.params || !known.params || !page.base || page.base !== known.base) return false;
  if ((page.route || null) !== (known.route || null)) return true;
  if (page.params.size !== known.params.size) return true;
  for (const [name, value] of page.params) {
    if (!known.params.has(name) || known.params.get(name) !== value) return true;
  }
  return false;
}
// 'match', 'conflict' (the same site or Greenhouse posting family, contradicting ids,
// parameters or company), or 'none'.
function relation(page, known) {
  // Explicit ids first: two addresses naming different postings never match, whatever
  // their paths share.
  const related = page.base === known.base || page.host === known.host || (page.greenhouse && known.greenhouse);
  if (page.postingId && known.postingId && page.postingId !== known.postingId) return related ? 'conflict' : 'none';
  if (page.ghId && known.ghId && page.ghId !== known.ghId) return related ? 'conflict' : 'none';
  if (page.ghSlug && known.ghSlug && page.ghSlug !== known.ghSlug) return page.ghId && page.ghId === known.ghId ? 'conflict' : 'none';
  if (queryContradiction(page, known)) return 'conflict';
  if (known.keys.some(key => page.keys.includes(key)) || ghIdTrusted(page, known)) return 'match';
  // A Greenhouse address and an employer page carrying the same Greenhouse id whose
  // company does not fit the employer: the same id claimed by two companies.
  if (page.ghId && page.ghId === known.ghId && (page.greenhouse || known.greenhouse) && page.host !== known.host) {
    const gh = page.greenhouse ? page : known, other = page.greenhouse ? known : page;
    if (!other.greenhouse && gh.ghSlug && !slugFitsHost(gh.ghSlug, other.host)) return 'conflict';
  }
  return 'none';
}
// { job, reason }: reason is 'matched' (exactly one saved role), 'ambiguous' (more than
// one), 'conflict' (no saved role, but a saved one on the same site or Greenhouse
// posting names a contradicting posting id, parameter or company) or 'unmatched'.
export function matchJobResult(jobs, pageUrl) {
  const page = postingKeys(pageUrl);
  // An address naming two different postings at once contradicts itself.
  if (!page.keys.length) return { job: null, reason: page.contradictory ? 'conflict' : 'unmatched' };
  const hits = new Map();
  let conflict = false;
  for (const job of jobs || []) {
    for (const saved of [job.url, job.applyUrl].filter(Boolean)) {
      const known = postingKeys(saved);
      if (!known.keys.length) continue;
      const found = relation(page, known);
      if (found === 'match') hits.set(job.id, job);
      else if (found === 'conflict') conflict = true;
    }
  }
  // One saved role, or nothing. More than one means the identity is ambiguous, and
  // filling the wrong role's packet is worse than asking the candidate.
  if (hits.size === 1) return { job: [...hits.values()][0], reason: 'matched' };
  if (hits.size > 1) return { job: null, reason: 'ambiguous' };
  return { job: null, reason: conflict ? 'conflict' : 'unmatched' };
}
export function matchJob(jobs, pageUrl) {
  return matchJobResult(jobs, pageUrl).job;
}
