// A company's own careers page as a job source (https://company.com/careers).
//
// Checking one is read-only and runs in three steps:
//   A. Fetch the page (GET, HTTPS, public hosts only, every redirect re-checked, byte
//      and time caps). If it embeds or links a supported board (Greenhouse, Lever,
//      Ashby, Workable, SmartRecruiters, Recruitee, Workday), read that board instead.
//   B. Otherwise read the postings on the page itself: JSON-LD JobPosting data, then
//      links that look like single postings, skipping navigation and footer links.
//   C. When the page builds its job list with JavaScript and steps A and B found
//      nothing, render it once in a guarded browser (writes blocked, public hosts
//      only) and run A and B again on the result. Hosted mode skips this step.
// Nothing is clicked, typed or submitted, and bot challenges are never touched: a page
// behind one gets a plain explanation instead.
import https from 'node:https';
import { lookup as dnsLookup } from 'node:dns';
import { Readable } from 'node:stream';
import { chromium } from 'playwright';
import { privateHost, privateAddress, isBoardUrl, boardProvider, boardUrl, guardBrowser, portalRoot, jobUrl } from './jobs.mjs';

export const CAREERS_LIMIT = 100;
export const PAGE_BYTES = 4 * 1024 * 1024;
export const MAX_REDIRECTS = 4;
const PAGE_TIMEOUT_MS = 15000;
const RENDER_TIMEOUT_MS = 20000;

export const BLOCKED_SOURCE = 'Plainhand does not read job boards such as LinkedIn, Indeed or Glassdoor. Paste the company’s own careers page (for example https://company.com/careers) or its Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee or Workday board instead.';
const pageError = (message, extra = {}) => Object.assign(new Error(message), extra);

// The address people paste: "company.com/careers" gets https://. Plain http, sign-in
// details in the link, custom ports, private addresses and job boards are refused.
export function careersPageUrl(value) {
  let text = String(value || '').trim();
  if (text && !/^[a-z][a-z0-9+.-]*:/i.test(text)) text = 'https://' + text.replace(/^\/+/, '');
  let url;
  try { url = new URL(text); } catch { throw pageError('Enter the full address of the company’s careers page, such as https://company.com/careers.'); }
  if (url.protocol === 'http:') throw pageError('Use the https:// address of the careers page.');
  if (url.protocol !== 'https:') throw pageError('Enter the full address of the company’s careers page, such as https://company.com/careers.');
  if (url.username || url.password || url.port) throw pageError('Use a careers page address without a sign-in name, password or port number.');
  if (isBoardUrl(url.href)) throw pageError(BLOCKED_SOURCE);
  let href;
  try { href = jobUrl(url.href); } catch { throw pageError('Use a public careers page; local and private network addresses are not supported.'); }
  if (!url.hostname.includes('.')) throw pageError('Enter the full address of the company’s careers page, such as https://company.com/careers.');
  return href;
}

// What sources.add stores: any link on a supported board as that board's root
// (boardUrl), any other employer page as a careers page after the same checks
// discovery makes before it fetches anything.
export async function sourceUrl(name, value) {
  const board = boardUrl(value);
  if (board && boardProvider(name, board)) return { url: board, kind: 'board' };
  const url = careersPageUrl(value);
  if (await privateHost(new URL(url).hostname)) throw pageError('Use a public careers page; local and private network addresses are not supported.');
  return { url, kind: 'careers-page' };
}

async function assertPublic(href) {
  const url = new URL(href);
  if (url.protocol !== 'https:') throw pageError('The careers page redirected to an address that is not HTTPS, so Plainhand stopped.');
  if (url.username || url.password || url.port) throw pageError('The careers page redirected to an address with sign-in details or a custom port, so Plainhand stopped.');
  if (isBoardUrl(href)) throw pageError(`The careers page sent Plainhand to ${url.hostname.replace(/^www\./, '')}, a job board it does not read. Paste the company’s own careers page or board link instead.`);
  if (await privateHost(url.hostname)) throw pageError('The careers page redirected to a private network address, so Plainhand stopped.');
}

// Resolves the name once and connects only to the addresses that passed the check, so
// a name cannot look public to privateHost and then resolve to a private address when
// the connection is made (DNS rebinding).
export function publicLookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some(entry => privateAddress(entry.address))) return callback(Object.assign(new Error(`${hostname} resolves to a private network address.`), { code: 'EPRIVATE' }));
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}
const NULL_BODY = new Set([101, 103, 204, 205, 304]);
// HTTPS through publicLookup, returned as a fetch Response. Redirects are not followed
// (callers check each hop) and no compression is requested. GET by default; board
// discovery also sends Workday's one JSON search POST through it.
export function pinnedFetch(target, { headers = {}, signal, method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(String(body));
    const request = https.request(target, { method, headers: payload ? { ...headers, 'content-length': String(payload.length) } : headers, signal, lookup: publicLookup }, res => {
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) for (const item of [].concat(value ?? [])) responseHeaders.append(key, String(item));
      const status = res.statusCode >= 200 && res.statusCode <= 599 ? res.statusCode : 502;
      if (NULL_BODY.has(status)) { res.resume(); return resolve(new Response(null, { status, headers: responseHeaders })); }
      resolve(new Response(Readable.toWeb(res), { status, headers: responseHeaders }));
    });
    request.on('error', reject);
    request.end(payload || undefined);
  });
}

async function readCapped(response, maxBytes) {
  if (!response.body) return { text: await response.text().then(t => t.slice(0, maxBytes)), truncated: false };
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0, truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = maxBytes - size;
    if (value.byteLength >= room) { chunks.push(value.subarray(0, room)); size += room; truncated = true; await reader.cancel().catch(() => {}); break; }
    chunks.push(value); size += value.byteLength;
  }
  return { text: new TextDecoder('utf-8').decode(Buffer.concat(chunks.map(c => Buffer.from(c.buffer, c.byteOffset, c.byteLength)))), truncated };
}

// GET one page with redirects followed by hand, so each hop is checked before it is
// requested. A page larger than maxBytes is cut off there, not read into memory.
export async function fetchPage(target, { fetcher = pinnedFetch, timeoutMs = PAGE_TIMEOUT_MS, maxBytes = PAGE_BYTES, maxRedirects = MAX_REDIRECTS } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  const seen = new Set();
  let next = target;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertPublic(next);
    if (seen.has(next)) throw pageError('The careers page redirects in a loop, so Plainhand could not read it.');
    seen.add(next);
    let response;
    try {
      response = await fetcher(next, { method: 'GET', redirect: 'manual', signal, headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'user-agent': 'Mozilla/5.0 (compatible; Plainhand careers page reader)' } });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw pageError('The careers page took too long to answer. Retry later.');
      if (error?.code === 'EPRIVATE') throw pageError('The careers page address points to a private network address, so Plainhand stopped.');
      throw pageError(`Plainhand could not reach ${new URL(next).hostname}. Check the address and retry.`);
    }
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (location) { await response.body?.cancel().catch(() => {}); next = new URL(location, next).href; continue; }
    const type = response.headers.get('content-type') || '';
    const { text, truncated } = await readCapped(response, maxBytes);
    if (!response.ok) {
      const wall = botWall(text, response.status);
      if (wall) throw pageError(wall, { wall: true });
      if (response.status === 404 || response.status === 410) throw pageError('No page was found at that careers address. Check the link on the company’s website.');
      throw pageError(`The careers page returned HTTP ${response.status}. Retry later.`);
    }
    if (type && !/html|xml|text\/plain/i.test(type)) throw pageError('That link is not a web page. Paste the company’s careers page address.');
    return { url: next, status: response.status, html: text, truncated };
  }
  throw pageError('The careers page redirected too many times, so Plainhand stopped.');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', middot: '·', bull: '•' };
export function decodeEntities(text) {
  return String(text || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, code) => {
    if (code[0] === '#') { const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10); try { return String.fromCodePoint(n); } catch { return all; } }
    return ENTITIES[code.toLowerCase()] ?? all;
  });
}
const clean = text => decodeEntities(String(text || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// ── Step A: a supported board behind the page ──────────────────────────────
// Board links, iframes, embed scripts and public API calls all name the board; each
// becomes the board's own address, which the board providers know how to read.
const BOARD_PATTERNS = [
  [/https?:\/\/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/embed\/job_board(?:\/js)?\?(?:[^"'\s<>]*&)?for=([A-Za-z0-9_-]+)/g, s => `https://boards.greenhouse.io/${s}`],
  [/https?:\/\/(boards|job-boards|job-boards\.eu)\.greenhouse\.io\/([A-Za-z0-9_-]+)/g, (host, s) => s === 'embed' || s === 'ai_opt_out_request' ? null : `https://${host === 'boards' ? 'boards' : host}.greenhouse.io/${s}`],
  [/https?:\/\/boards-api\.greenhouse\.io\/v1\/boards\/([A-Za-z0-9_-]+)/g, s => `https://boards.greenhouse.io/${s}`],
  [/https?:\/\/jobs\.(eu\.)?lever\.co\/([A-Za-z0-9_.-]+)/g, (eu, s) => `https://jobs.${eu || ''}lever.co/${s}`],
  [/https?:\/\/api\.(eu\.)?lever\.co\/v0\/postings\/([A-Za-z0-9_.-]+)/g, (eu, s) => `https://jobs.${eu || ''}lever.co/${s}`],
  [/https?:\/\/jobs\.ashbyhq\.com\/([A-Za-z0-9_.%-]+)/g, s => ['api', 'embed'].includes(s) ? null : `https://jobs.ashbyhq.com/${s}`],
  [/https?:\/\/api\.ashbyhq\.com\/posting-api\/job-board\/([A-Za-z0-9_.%-]+)/g, s => `https://jobs.ashbyhq.com/${s}`],
  [/https?:\/\/apply\.workable\.com\/(?:api\/v[13]\/accounts\/)?([A-Za-z0-9_-]+)/g, s => ['j', 'api'].includes(s) ? null : `https://apply.workable.com/${s}`],
  [/https?:\/\/(?:jobs|careers)\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/g, s => s === 'oneclick-ui' ? null : `https://jobs.smartrecruiters.com/${s}`],
  [/https?:\/\/([a-z0-9][a-z0-9-]*\.wd\d{1,3}\.myworkdayjobs\.com\/(?:[a-z]{2}-(?:[a-z]{2}|\d{3})\/)?[A-Za-z0-9][A-Za-z0-9_-]*)/gi, s => `https://${s}`],
  [/https?:\/\/([a-z0-9][a-z0-9-]*)\.recruitee\.com\b/g, s => ['www', 'app', 'api', 'cdn', 'assets'].includes(s) ? null : `https://${s}.recruitee.com/`],
];
// Most-mentioned first: a page that links its own board many times and a partner's
// once reads its own board.
export function detectBoards(html, name = '') {
  const text = String(html || '').replace(/\\u002[fF]|\\\/|&#x2F;|&#47;|&amp;/gi, m => m.toLowerCase() === '&amp;' ? '&' : '/');
  const counts = new Map();
  for (const [pattern, build] of BOARD_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const built = build(...match.slice(1));
      const board = built && boardUrl(built);
      if (board && boardProvider(name, board)) counts.set(board, (counts.get(board) || 0) + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([board]) => board);
}

// ── Step B: postings on the page itself ────────────────────────────────────
const asArray = value => Array.isArray(value) ? value : value == null ? [] : [value];
const typeOf = node => asArray(node?.['@type']).map(String);
function placeText(job) {
  const parts = [];
  for (const place of asArray(job.jobLocation)) {
    const address = place?.address || place;
    const text = typeof address === 'string' ? address : [address?.addressLocality, address?.addressRegion, address?.addressCountry?.name || address?.addressCountry].filter(v => typeof v === 'string' && v.trim()).join(', ');
    if (text && !parts.includes(text)) parts.push(text);
  }
  if (/telecommute/i.test(String(job.jobLocationType || '')) && !parts.some(p => /remote/i.test(p))) parts.push('Remote');
  return clean(parts.join('; '));
}
export function jsonLdJobs(html, baseUrl, company = '') {
  const jobs = [];
  const visit = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) { node.forEach(n => visit(n, depth + 1)); return; }
    const types = typeOf(node);
    if (types.includes('JobPosting')) {
      const title = clean(node.title || node.name);
      let url = null;
      try { url = new URL(String(node.url || node.sameAs || ''), baseUrl).href; } catch {}
      if (title && url && url !== new URL(baseUrl).href) jobs.push({ title, url, company: clean(node.hiringOrganization?.name) || company, location: placeText(node) });
      return;
    }
    if (types.includes('ItemList')) for (const item of asArray(node.itemListElement)) visit(item.item || item, depth + 1);
    if (node['@graph']) visit(node['@graph'], depth + 1);
    if (types.includes('ListItem') && node.item) visit(node.item, depth + 1);
  };
  for (const match of String(html || '').matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(match[1].trim())); } catch {}
  }
  return jobs;
}

// Hosts whose links are single postings on an applicant tracking system.
const POSTING_HOSTS = [
  [/^(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io$/, p => /\/jobs\/\d+/.test(p)],
  [/^jobs\.(?:eu\.)?lever\.co$/, p => /^\/[^/]+\/[0-9a-f-]{20,}/i.test(p)],
  [/^jobs\.ashbyhq\.com$/, p => /^\/[^/]+\/[0-9a-f-]{20,}/i.test(p)],
  [/^apply\.workable\.com$/, p => /\/j\/[A-Z0-9]+/i.test(p)],
  [/^(?:jobs|careers)\.smartrecruiters\.com$/, p => /^\/[^/]+\/\d+/.test(p)],
  [/\.recruitee\.com$/, p => /^\/o\/[^/]+/.test(p)],
  [/\.myworkdayjobs\.com$/, p => /\/job\//.test(p)],
  [/\.bamboohr\.com$/, p => /\/careers\/\d+|\/jobs\/view\.php/.test(p)],
  [/\.icims\.com$/, p => /\/jobs\/\d+/.test(p)],
  [/^jobs\.jobvite\.com$/, p => /\/job\//.test(p)],
  [/\.teamtailor\.com$/, p => /\/jobs\/\d+/.test(p)],
  [/\.jobs\.personio\.(?:de|com)$/, p => /\/job\/\d+/.test(p)],
  [/\.breezy\.hr$/, p => /^\/p\//.test(p)],
  [/^ats\.rippling\.com$/, p => /\/jobs\/[0-9a-f-]{8,}/i.test(p)],
  [/\.pinpointhq\.com$/, p => /\/postings\//.test(p)],
  [/\.applytojob\.com$/, p => /\/apply\/[^/]+/.test(p)],
  [/^app\.dover\.com$/, p => /\/apply\/[^/]+\/[0-9a-f-]{8,}/i.test(p)],
];
const JOB_SEGMENTS = new Set(['jobs', 'job', 'careers', 'career', 'positions', 'position', 'openings', 'opening', 'roles', 'role', 'vacancies', 'vacancy', 'listing', 'listings', 'postings', 'posting', 'opportunities', 'opportunity', 'open-positions', 'open-roles', 'join-us', 'stellenangebote', 'offres', 'empleos', 'vacatures']);
// Pages that sit under /careers but are not postings.
const NOT_POSTING = /^(search|all|index|benefits|perks|culture|life|life-at-.*|values|teams?|departments?|locations?|offices?|students?|university|graduates?|interns?|internships|early-careers?|emerging-talent|compatibility|faq|faqs|about|about-us|privacy.*|terms.*|cookies?.*|legal|login|log-in|signin|sign-in|sign-up|register|account|alerts?|job-alerts?|saved(-jobs)?|talent-community|talent-network|how-we-hire|hiring-process|interview(ing)?(-process)?|diversity.*|inclusion|dei|events?|blog|news|press|rss|feed|apply|page|candidate-privacy.*|accessibility|recruitment-fraud.*|job-scam.*|scam.*|fraud.*|our-.*|why-.*|working-at-.*|work-with-us|people|team-.*|engineering-culture)$/i;
const CTA = /^(learn more|read more|more|details|see details|view( details| job| role| position| opening)?|see (job|role|position)|apply( now| here| for this (job|role|position))?|open|explore|discover more|find out more|go|continue)$/i;
const NOT_TITLE = /^(about( us)?|privacy( policy)?|terms( of (service|use))?|cookies?( policy| settings)?|log ?in|sign ?in|sign ?up|careers?|jobs|open (roles|positions|jobs)|all (jobs|roles|positions|openings)|(view|see|browse|explore|search) (all|open|more|our)\b.*|next|previous|prev|back|home|menu|contact( us)?|blog|press|news|faq|benefits|life at .*|our (team|values|culture)|job alerts?|talent community|share|twitter|linkedin|facebook|instagram|youtube|github|x|tiktok|glassdoor|email|copy link)$/i;
const ACRONYMS = new Set(['ai', 'ml', 'qa', 'ux', 'ui', 'it', 'hr', 'sre', 'api', 'gtm', 'cto', 'cfo', 'ceo', 'vp', 'emea', 'apac', 'amer', 'us', 'uk', 'eu', 'smb', 'saas', 'llm', 'ios', 'seo', 'bi', 'sql', 'sdr', 'bdr', 'pr', 'gpu', 'nyc', 'sf']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sameSite(a, b) { try { return portalRoot(a) === portalRoot(b); } catch { return false; } }
// Whether a link is one posting: a known applicant-tracking posting, a ?gh_jid= link, or
// a same-site path with a posting-like last segment below /jobs, /careers and the like.
export function postingLink(href, pageUrl) {
  let url;
  try { url = new URL(href); } catch { return false; }
  if (url.protocol !== 'https:' || isBoardUrl(url.href)) return false;
  const host = url.hostname.toLowerCase(), path = url.pathname;
  const ats = POSTING_HOSTS.find(([pattern]) => pattern.test(host));
  if (ats) return ats[1](path);
  if (!sameSite(url.href, pageUrl)) return false;
  if (url.searchParams.has('gh_jid')) return true;
  const page = new URL(pageUrl);
  if (url.hostname === page.hostname && url.pathname.replace(/\/$/, '') === page.pathname.replace(/\/$/, '')) return false;
  const segments = path.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s).toLowerCase(); } catch { return s.toLowerCase(); } });
  const at = segments.findIndex(s => JOB_SEGMENTS.has(s));
  if (at < 0 || at === segments.length - 1) return false;
  const last = segments[segments.length - 1].replace(/\.html?$/, '');
  if (JOB_SEGMENTS.has(last) || NOT_POSTING.test(last)) return false;
  // A posting ends in an id, a UUID or a slug of two or more words.
  return /\d/.test(last) || UUID.test(last) || /^[\p{L}\p{N}]+(?:[-_+][\p{L}\p{N}]+)+$/u.test(last);
}

function titleFromSlug(href) {
  const last = new URL(href).pathname.split('/').filter(Boolean).pop() || '';
  let slug;
  try { slug = decodeURIComponent(last); } catch { slug = last; }
  const words = slug.replace(/\.html?$/, '').split(/[-_+]+/).filter(w => w && !/^\d+$/.test(w) && !/^[0-9a-f]{6,}$/i.test(w));
  if (words.length < 2 || UUID.test(slug)) return '';
  return words.map(w => ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

const BLOCK_TAGS = new Set(['div', 'p', 'li', 'ul', 'ol', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'td', 'tr', 'dd', 'dt', 'dl', 'header', 'footer', 'table', 'figure', 'button']);
const VOID_TAGS = new Set(['br', 'img', 'input', 'hr', 'meta', 'link', 'source', 'wbr']);
// The visible text pieces inside a link, split at block boundaries, each marked when an
// enclosing element says it is a location (class="location", data-testid="...-locations").
function textChunks(inner) {
  const chunks = [];
  const stack = [];
  let current = '', currentLocation = false;
  const flush = () => { const text = clean(current); if (text) chunks.push({ text, location: currentLocation }); current = ''; };
  for (const match of inner.matchAll(/<(\/?)([a-z][a-z0-9-]*)\b([^>]*)>|([^<]+)/gi)) {
    if (match[4] !== undefined) {
      const inLocation = stack.some(e => e.location);
      if (inLocation !== currentLocation) { flush(); currentLocation = inLocation; }
      current += match[4];
      continue;
    }
    const [, closing, rawTag, attrs = ''] = match;
    const tag = rawTag.toLowerCase();
    if (closing) {
      const i = stack.map(e => e.tag).lastIndexOf(tag);
      if (BLOCK_TAGS.has(tag) || (i >= 0 && stack[i].location)) flush();
      if (i >= 0) stack.splice(i);
      continue;
    }
    const location = /location/i.test(attrs);
    if (BLOCK_TAGS.has(tag) || location) flush();
    if (!VOID_TAGS.has(tag) && !/\/\s*$/.test(attrs)) stack.push({ tag, location });
  }
  flush();
  return chunks;
}
const attribute = (attrs, name) => {
  const match = String(attrs || '').match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3]) : null;
};
const plainChunk = text => text.replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const goodTitle = text => text.length >= 3 && text.length <= 150 && /\p{L}/u.test(text) && !CTA.test(plainChunk(text)) && !NOT_TITLE.test(plainChunk(text));
const LOCATIONISH = /\b(remote|hybrid|on-?site|anywhere)\b/i;

// The region of the page that is navigation or footer, where postings do not live.
function chromeRanges(html) {
  const ranges = [];
  for (const match of html.matchAll(/<(nav|footer)\b[\s\S]*?<\/\1\s*>/gi)) ranges.push([match.index, match.index + match[0].length]);
  for (const match of html.matchAll(/<[a-z]+\b[^>]*\brole\s*=\s*["'](?:navigation|contentinfo)["'][^>]*>/gi)) {
    const tag = match[0].match(/^<([a-z]+)/i)[1];
    const end = html.indexOf(`</${tag}`, match.index);
    if (end > 0 && end - match.index < 50000) ranges.push([match.index, end]);
  }
  return ranges;
}

export function linkJobs(html, pageUrl, company = '') {
  const source = String(html || '').replace(/<(script|style|svg|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, m => ' '.repeat(m.length)).replace(/<!--[\s\S]*?-->/g, m => ' '.repeat(m.length));
  const base = (() => { const href = source.match(/<base\b[^>]*href\s*=\s*["']([^"']+)["']/i)?.[1]; try { return href ? new URL(decodeEntities(href), pageUrl).href : pageUrl; } catch { return pageUrl; } })();
  const chrome = chromeRanges(source);
  const inChrome = index => chrome.some(([start, end]) => index >= start && index < end);
  const jobs = [];
  for (const match of source.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    if (inChrome(match.index)) continue;
    const rawHref = attribute(match[1], 'href');
    if (!rawHref || /^(#|mailto:|tel:|javascript:)/i.test(rawHref.trim())) continue;
    let href;
    try { href = new URL(rawHref.trim(), base).href; } catch { continue; }
    if (!postingLink(href, pageUrl)) continue;
    const chunks = textChunks(match[2]);
    const titled = chunks.filter(c => !c.location && goodTitle(c.text));
    let title = titled[0]?.text || '';
    if (!title) { const label = clean(attribute(match[1], 'aria-label') || attribute(match[1], 'title') || ''); if (goodTitle(label)) title = label.replace(/^(apply for|view|read more about|learn more about)\s+/i, ''); }
    if (!title && chunks.every(c => !goodTitle(c.text))) title = titleFromSlug(href);
    if (!title) continue;
    let location = chunks.find(c => c.location)?.text || chunks.find(c => c !== titled[0] && LOCATIONISH.test(c.text) && c.text.length <= 80)?.text || '';
    if (!location) {
      // Location shown next to the link (Stripe puts it in a sibling block).
      const after = source.slice(match.index + match[0].length, match.index + match[0].length + 1500);
      const window = after.slice(0, (after.search(/<a\b/i) + 1 || after.length + 1) - 1);
      const near = window.match(/<([a-z][a-z0-9]*)\b[^>]*(?:class|data-[a-z-]+|itemprop)\s*=\s*["'][^"']*location[^"']*["'][^>]*>([\s\S]*?)<\/\1\s*>/i);
      if (near) location = clean(near[2]).slice(0, 120);
    }
    jobs.push({ title: title.slice(0, 200), url: href, company, location: location.slice(0, 200) });
  }
  return jobs;
}

const urlKey = href => {
  try {
    const url = new URL(href);
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (/^utm_|^ref$|^source$|^src$/i.test(key)) url.searchParams.delete(key);
    url.hostname = url.hostname.toLowerCase();
    return url.href.replace(/\/$/, '');
  } catch { return href; }
};
export function pageJobs(html, pageUrl, company = '') {
  const seen = new Map();
  for (const job of [...jsonLdJobs(html, pageUrl, company), ...linkJobs(html, pageUrl, company)]) {
    let url;
    try { url = jobUrl(job.url); } catch { continue; }
    const key = urlKey(url);
    const existing = seen.get(key);
    if (!existing) seen.set(key, { ...job, url, company: company || job.company });
    else if (!existing.location && job.location) existing.location = job.location;
  }
  return [...seen.values()];
}

// ── Bot challenges and sign-in walls ───────────────────────────────────────
const CHALLENGES = [
  /cf-chl-|challenge-platform|cf_chl_opt|<title>\s*just a moment\.\.\.\s*<\/title>|attention required! \| cloudflare/i,
  /_incapsula_resource|incap_ses_|imperva/i,
  /datadome|captcha-delivery\.com/i,
  /px-captcha|perimeterx|_pxhd/i,
  /akamai.*access denied|<title>\s*access denied\s*<\/title>/i,
  /please verify you are (a )?human|are you a robot|unusual traffic from your (computer )?network/i,
];
// A captcha widget alone is often a newsletter or contact form. It counts as a wall only
// on an error response or a near-empty page, so a normal page still gets rendered.
const CAPTCHA_WIDGET = /\bg-recaptcha\b|hcaptcha\.com\/1\/api|class=["'][^"']*h-captcha|challenges\.cloudflare\.com\/turnstile/i;
// A plain-language reason the page could not be read, or null. Only used when the page
// had no postings, so a careers page with a newsletter captcha still reads normally.
export function botWall(html, status = 200) {
  const text = String(html || '').slice(0, 300000);
  if (CHALLENGES.some(pattern => pattern.test(text)) || (CAPTCHA_WIDGET.test(text) && (status >= 400 || text.length < 30000))) return 'This careers page shows a bot check (a CAPTCHA or security challenge) before its job list. Plainhand does not get past those. Open the page yourself and add the roles you want with Add a job, or use the company’s Greenhouse, Lever or Ashby board link if it has one.';
  if (/<input\b[^>]*type\s*=\s*["']?password/i.test(text) || status === 401) return 'This careers page asks you to sign in before it shows jobs. Plainhand does not sign in to company sites. Add the roles you want with Add a job, or use the company’s public board link if it has one.';
  if (status === 403 || status === 429) return `The careers site refused automated reading (HTTP ${status}). Open the page yourself and add the roles you want with Add a job.`;
  return null;
}

// ── Step C: read-only render for script-built job lists ─────────────────────
export async function renderPage(target, { launch = options => chromium.launch(options), timeoutMs = RENDER_TIMEOUT_MS, maxBytes = PAGE_BYTES } = {}) {
  let browser;
  const requests = [];
  try {
    browser = await launch({ headless: true, timeout: 10000 });
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    await guardBrowser(context, portalRoot(target));
    context.on?.('request', request => { if (requests.length < 500) requests.push(request.url()); });
    const page = await context.newPage();
    page.setDefaultTimeout?.(timeoutMs);
    const response = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await assertPublic(page.url());
    // Job lists usually arrive with the first data requests; wait for quiet, briefly.
    await page.waitForLoadState('networkidle', { timeout: Math.min(8000, timeoutMs) }).catch(() => {});
    const frames = (page.frames?.() || []).map(frame => frame.url()).filter(u => /^https:/.test(u));
    const html = String(await page.content()).slice(0, maxBytes);
    return { url: page.url(), status: response?.status?.() ?? 200, html, extra: [...requests, ...frames].join('\n') };
  } finally {
    await browser?.close().catch(() => {});
  }
}

function filterJobs(jobs, filter, location) {
  const terms = String(filter || '').toLowerCase().split(/[,\n]/).map(s => s.trim()).filter(Boolean);
  const place = String(location || '').toLowerCase();
  return jobs.filter(j => j.url && (!terms.length || terms.some(t => j.title.toLowerCase().includes(t))) && (!place || String(j.location || '').toLowerCase().includes(place))).slice(0, CAREERS_LIMIT);
}

// A careers-page source checked the way a board is: jobs for discovery, or an Error
// whose message tells the candidate what to do next.
export async function careersPageJobs(source, filter = '', location = '', { fetcher = pinnedFetch, render = true, launch, renderer = renderPage, discoverBoard } = {}) {
  const url = careersPageUrl(source.url);
  const name = String(source.name || '');
  const page = await fetchPage(url, { fetcher });
  const viaBoard = async text => {
    if (!discoverBoard) return null;
    for (const board of detectBoards(text, name).slice(0, 2)) {
      try { return await discoverBoard(board); } catch {}
    }
    return null;
  };
  const fromBoard = await viaBoard(page.html);
  if (fromBoard) return filterJobs(fromBoard, filter, location);
  let jobs = pageJobs(page.html, page.url, name);
  if (jobs.length) return filterJobs(jobs, filter, location);
  const wall = botWall(page.html, page.status);
  if (wall) throw pageError(wall, { wall: true });
  let rendered = null;
  if (render) {
    try { rendered = await renderer(page.url, { launch }); } catch { rendered = null; }
    if (rendered) {
      const renderedBoard = await viaBoard(rendered.html + '\n' + rendered.extra);
      if (renderedBoard) return filterJobs(renderedBoard, filter, location);
      jobs = pageJobs(rendered.html, rendered.url, name);
      if (jobs.length) return filterJobs(jobs, filter, location);
      const renderedWall = botWall(rendered.html, rendered.status);
      if (renderedWall) throw pageError(renderedWall, { wall: true });
    }
  }
  const host = new URL(page.url).hostname.replace(/^www\./, '');
  throw pageError(render
    ? `Plainhand read ${host} but found no job postings on it. The page may load its jobs in a way Plainhand cannot read, or have no openings right now. Add roles you find there with Add a job, or follow the company’s Greenhouse, Lever or Ashby board if it has one.`
    : `Plainhand read ${host} but found no job postings in the page itself. Its list may be built by scripts, which the hosted app does not run. Add roles you find there with Add a job, check it from Plainhand on your computer, or follow the company’s Greenhouse, Lever or Ashby board if it has one.`, { empty: true });
}
