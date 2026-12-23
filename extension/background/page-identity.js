// Which page is this, and does the page around a form really embed it?

// The page an address names, for telling whether a page moved: its address without a
// plain fragment (#apply), but with a routed one (#/jobs/1, #!/jobs/1/), which a
// single-page careers site uses to name its posting. Same rule as core/apply/posting-match.mjs
// and pageOf in content/fill.js.
export function pageKey(href) {
  let url;
  try { url = new URL(href); } catch { return null; }
  const route = url.hash.match(/^#!?(\/.*)$/)?.[1];
  url.hash = '';
  if (!route) return url.href;
  return `${url.href}#route=${route.replace(/\/+$/, '') || '/'}`;
}
// Application sites that employers embed in their own careers pages.
export const ATS_EMBED_HOST = /(^|\.)(greenhouse\.io|ashbyhq\.com|lever\.co|workable\.com|smartrecruiters\.com|jobvite\.com|icims\.com|myworkdayjobs\.com|bamboohr\.com|recruitee\.com|teamtailor\.com|breezy\.hr)$/i;
// Query parameters through which a page names the posting it is or embeds: the same
// names core/apply/posting-match.mjs reads, plus what employer pages pass to an embed.
const TOP_POSTING_PARAM = /^(?:gh_jid|ashby_jid|lever_?id|job_?id|jid|posting_?id|req_?id|requisition_?id|job|id|opportunity_?id|career_job_req_id|job_?req_?id|pid|token)$/i;
// The posting ids an address names in its query, exactly as written (opaque ids are
// case-sensitive: ABC12 is not abc12). null when it names two different ones, by two
// names or by one name repeated (?job=1&job=2): such an address is no single posting.
export function postingIdsOf(url) {
  const ids = new Set();
  for (const [key, value] of url.searchParams) {
    if (!TOP_POSTING_PARAM.test(key)) continue;
    const id = value.trim();
    if (id) ids.add(id);
  }
  return ids.size > 1 ? null : ids;
}
// The registrable part of a host, roughly: the last two labels, or three for a
// two-letter country code under a short second level (acme.co.uk).
function siteOf(hostname) {
  const labels = hostname.toLowerCase().split('.');
  const keep = labels.length > 2 && labels.at(-1).length === 2 && labels.at(-2).length <= 3 ? 3 : 2;
  return labels.slice(-keep).join('.');
}
// True when the page at topUrl plausibly embeds the application form at frameUrl: the
// same site, or a known application site, and any posting id the page names is the one
// the form's own address names (or, for a form that names none in its query, appears as
// a whole segment of its path). Used only when the page around the form matches no
// saved role.
export function embedsForm(topUrl, frameUrl) {
  let top, frame;
  try { top = new URL(topUrl); frame = new URL(frameUrl); } catch { return false; }
  if (top.protocol !== 'https:' || frame.protocol !== 'https:') return false;
  const named = postingIdsOf(top), own = postingIdsOf(frame);
  if (!named || !own) return false;
  if (named.size) {
    const [id] = named;
    if (own.size) { if (!own.has(id)) return false; }
    else if (!new Set(frame.pathname.split('/').map(part => { try { return decodeURIComponent(part).trim(); } catch { return part.trim(); } })).has(id)) return false;
  }
  if (siteOf(top.hostname) === siteOf(frame.hostname)) return true;
  return ATS_EMBED_HOST.test(frame.hostname);
}

// Frames that hold an application form on a known application site but could not be read.
// Only those are worth asking permission for: a CAPTCHA or analytics frame never is.
export function unreadableForms(reads) {
  const read = new Set(reads.map(r => r.url)), out = new Set();
  for (const href of reads.flatMap(r => r.frames || [])) {
    let url;
    try { url = new URL(href); } catch { continue; }
    if (url.protocol === 'https:' && ATS_EMBED_HOST.test(url.hostname) && !read.has(href)) out.add(`${url.origin}/*`);
  }
  return [...out];
}
