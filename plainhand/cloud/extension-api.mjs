// The browser extension's side of hosted Plainhand (docs/internal/HOSTED-CONNECTOR-PLAN.md §6).
//
//   POST /api/extension/match      { url }                        → the saved role for this page
//   POST /api/extension/plan       { jobId, fields }              → answers for the page's form
//   GET  /api/extension/file?jobId=&kind=resume|cover             → the approved PDF
//   POST /api/extension/save-job   { company, title, url, description, location? }
//   POST /api/extension/submitted  { jobId }                      → records Applied
//
// The caller (app.mjs) has already verified the extension's OAuth access token and
// passes the one userId and workspace it belongs to. Every route reads and writes only
// that workspace. The extension is the candidate acting in their own signed-in
// browser, so its actions run as the candidate ('ui'), exactly like the local app's
// buttons; chat connectors never reach these routes.
//
// Only field labels, types, options and the page URL arrive here, never page contents
// beyond what "Save this job" sends on purpose. Nothing here fills or submits a form:
// the extension does the filling and the candidate submits.
import { digest } from '../store.mjs';
import { assertPacketFresh, packetIdentity, suggestFormAnswers, normalizeFormQuestion } from '../workflow.mjs';
import { AnswerBank } from '../answer-bank.mjs';
import { employmentStatus, presubmitCheck } from '../presubmit.mjs';
import { isSensitiveLabel } from '../field-policy.mjs';
import { jobUrl, isBoardUrl } from '../jobs.mjs';

export const EXTENSION_PREFIX = '/api/extension/';
const SMALL = 16 * 1024;
const LIMITS = { match: SMALL, plan: 512 * 1024, 'save-job': 256 * 1024, submitted: SMALL, questions: 64 * 1024 };
const MAX_FIELDS = 300;
const FIELD_TYPES = new Set(['text', 'textarea', 'email', 'tel', 'url', 'number', 'date', 'checkbox', 'file', 'select-one', 'combobox', 'radio']);
const TEXT_TYPES = new Set(['text', 'textarea', 'email', 'tel', 'url']);
const SUBMITTED = ['Applied', 'Responded', 'Interview', 'Offer', 'Rejected'];
const RESUME = '__resume__';
const COVER = '__cover_letter__';

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
// A write refused because Plainhand is updating itself (store.mjs WorkspaceFrozenError,
// or the same error passed back through the action registry). It keeps its 409 and its
// code all the way to the response, so the extension can say to wait, never "something
// went wrong" and never a generic conflict.
export const isUpdateInProgress = error => error?.code === 'UPDATE_IN_PROGRESS';
const UPDATING = 'Plainhand is updating right now. Wait a moment and try again.';

// Browser extensions call from their own origin with a bearer token, never a cookie,
// so echoing an extension origin is safe. Web pages get no CORS access.
const EXTENSION_ORIGIN = /^(chrome-extension|moz-extension|safari-web-extension):\/\/[a-z0-9-]+$/i;
export function extensionCors(req, res) {
  const origin = req.headers?.origin;
  if (origin && EXTENSION_ORIGIN.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

async function readJson(req, limit) {
  if (req.body !== undefined && req.body !== null && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    if (JSON.stringify(req.body).length > limit) throw new HttpError(413, 'That request is too large.');
    return req.body;
  }
  const declared = Number(req.headers?.['content-length'] || 0);
  if (declared > limit) throw new HttpError(413, 'That request is too large.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'That request is too large.');
    chunks.push(Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8');
  let value;
  try { value = JSON.parse(text || '{}'); } catch { throw new HttpError(400, 'The request was not valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'The request was not valid JSON.');
  return value;
}

const str = (value, max, name) => {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `Missing ${name}.`);
  if (value.length > max) throw new HttpError(400, `The ${name} is too long.`);
  return value.trim();
};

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

async function packetState(workspace, state, job) {
  if (job.submittedAt || SUBMITTED.includes(job.status)) return { packet: 'submitted', text: 'You marked this application as submitted.' };
  if (!job.packet) return { packet: 'none', text: 'No application written yet. Ask Plainhand to write it first.' };
  try { assertPacketFresh(job, await workspace.context(state)); } catch { return { packet: 'stale', text: 'Your profile or this job changed. Ask Plainhand to write the application again.' }; }
  if (!job.approvedHash || job.approvedHash !== packetIdentity(job)) return { packet: 'needs-approval', text: 'Read and approve your application on the Plainhand website first.' };
  return { packet: 'approved', text: 'Approved and ready to fill.' };
}

function findJob(state, jobId) {
  if (typeof jobId !== 'string' || !jobId || jobId.length > 100) throw new HttpError(400, 'Missing jobId.');
  const job = state.jobs.find(j => j.id === jobId);
  if (!job) throw new HttpError(404, 'That role is not in your Plainhand workspace.');
  return job;
}

// The same gate as the local app's form filling: an approved, current packet whose
// resume file is the one approved, for a role not already submitted.
async function approvedJob(workspace, state, jobId) {
  const job = findJob(state, jobId);
  const status = await packetState(workspace, state, job);
  if (status.packet !== 'approved') throw new HttpError(409, status.text);
  if (!job.selected) throw new HttpError(409, 'Choose this role for application on the Plainhand website first.');
  if (job.evaluation?.score < 4 && !job.overrideReason) throw new HttpError(409, 'Record your reason for pursuing this role below 4/5 first.');
  const pdf = job.pdf ? await workspace.readBinary(job.pdf) : null;
  if (!pdf || digest(pdf) !== job.pdfHash) throw new HttpError(409, 'The resume file changed. Ask Plainhand to write the application again, then approve it.');
  return job;
}

const MATCH_TEXT = {
  unmatched: 'This page is not one of your saved roles.',
  ambiguous: 'This page matches more than one of your saved roles, so Plainhand will not guess. Open the role\u2019s own application page and try again.',
  conflict: 'This page names a different posting from your saved role on this site, so Plainhand will not fill it. Open the role\u2019s own application page and try again.',
};

const coverFile = job => (job.artifacts || []).find(file => /cover-letter.*\.pdf$/.test(file)) || null;

function cleanFields(raw) {
  if (!Array.isArray(raw) || !raw.length) throw new HttpError(400, 'No form fields were found on this page.');
  if (raw.length > MAX_FIELDS) throw new HttpError(413, 'This page has too many fields to fill at once.');
  const seen = new Set();
  return raw.map(field => {
    if (!field || typeof field !== 'object') throw new HttpError(400, 'A form field was not readable.');
    const key = typeof field.key === 'string' && /^[\w:.-]{1,80}$/.test(field.key) ? field.key : null;
    if (!key || seen.has(key)) throw new HttpError(400, 'A form field was not readable.');
    seen.add(key);
    if (!FIELD_TYPES.has(field.type)) throw new HttpError(400, 'A form field had an unknown type.');
    const label = typeof field.label === 'string' ? field.label.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    const options = Array.isArray(field.options) ? field.options.filter(o => typeof o === 'string').slice(0, 200).map(o => o.slice(0, 200)) : [];
    const maxLength = Number.isInteger(field.maxLength) && field.maxLength > 0 ? field.maxLength : undefined;
    const context = field.sectionContext;
    const sectionLabel = typeof context?.label === 'string' ? context.label.trim().slice(0, 160) : '';
    const sectionContext = sectionLabel && Number.isInteger(context.index) && Number.isInteger(context.count) &&
      context.index >= 0 && context.index < context.count ? { label: sectionLabel, index: context.index, count: context.count } : null;
    return { key, label: label || 'Unlabelled field', type: field.type, required: field.required === true, options: field.type === 'select-one' ? options.map(o => ({ value: o, label: o })) : options, maxLength, sectionContext };
  });
}

async function plan(workspace, input) {
  const state = await workspace.load();
  const job = await approvedJob(workspace, state, input.jobId);
  const fields = cleanFields(input.fields);
  const resumeRows = job.packet?.resume?.length ? job.packet.resume : state.standard?.draft?.resume;
  const suggested = suggestFormAnswers(fields, state.profile, job.packet, { bank: await new AnswerBank(workspace).load(), job, resumeRows });
  const cover = coverFile(job);
  const answers = {}, identity = [];
  for (const field of fields) {
    let value = suggested[field.key];
    if (typeof value !== 'string' || !value.trim()) continue;
    if (value === COVER && !cover) continue;
    if ((value === RESUME || value === COVER) !== (field.type === 'file')) continue;
    if (isSensitiveLabel(field.label)) {
      // Only the name rules answer a field whose label has a sensitive word
      // ("Legal name"); every choice and every other answer is the candidate's.
      if (!TEXT_TYPES.has(field.type)) continue;
      identity.push(field.key);
    }
    if (field.type !== 'file') value = value.slice(0, field.maxLength ? Math.min(field.maxLength, 20000) : 20000);
    answers[field.key] = value;
  }
  const check = presubmitCheck({ fields, answers, questions: [], profile: state.profile, employment: employmentStatus(state.standard?.draft?.resume) });
  const left = check.items.filter(item => item.status === 'flagged').map(({ key, label, required, reason, text }) => ({ key, label, required, reason, text }));
  return {
    jobId: job.id, company: job.company, title: job.title,
    answers, identity,
    files: { resume: Object.values(answers).includes(RESUME), cover: Object.values(answers).includes(COVER) },
    check, left,
    note: 'Check every answer on the page, answer what is left, then submit it yourself.',
  };
}

async function file(workspace, url) {
  const kind = url.searchParams.get('kind');
  if (!['resume', 'cover'].includes(kind)) throw new HttpError(400, 'Ask for the resume or the cover letter.');
  const state = await workspace.load();
  const job = await approvedJob(workspace, state, url.searchParams.get('jobId') || '');
  const path = kind === 'resume' ? job.pdf : coverFile(job);
  if (!path) throw new HttpError(404, 'This application has no cover letter.');
  const bytes = await workspace.readBinary(path);
  if (!bytes) throw new HttpError(404, 'That file is missing. Ask Plainhand to write the application again.');
  return { bytes, name: path.split('/').pop() };
}

async function saveJob(workspace, registry, input) {
  const company = str(input.company, 200, 'company');
  const title = str(input.title, 300, 'job title');
  const url = str(input.url, 2000, 'page address');
  const description = typeof input.description === 'string' ? input.description.slice(0, 45000) : '';
  const location = typeof input.location === 'string' ? input.location.slice(0, 300) : undefined;
  let normalised;
  try { normalised = jobUrl(url); } catch (error) { throw new HttpError(400, error.message); }
  const state = await workspace.load();
  const existing = matchJob(state.jobs, normalised);
  if (existing) return { status: 200, body: { saved: false, jobId: existing.id, company: existing.company, title: existing.title, message: 'This job is already in Plainhand.' } };
  try {
    const { result } = await registry.run('jobs.add', { company, title, url: normalised, description, ...(location ? { location } : {}) }, { actor: 'ui' });
    const message = isBoardUrl(normalised) ? 'Saved. Add the employer’s own application link in Plainhand before applying.' : 'Saved to Plainhand.';
    return { status: 201, body: { saved: true, jobId: result.id, company, title, message } };
  } catch (error) {
    if (isUpdateInProgress(error)) throw error;
    throw new HttpError(409, error.message || 'Plainhand could not save this job.');
  }
}

async function submitted(workspace, registry, input) {
  const state = await workspace.load();
  const job = findJob(state, input.jobId);
  if (job.submittedAt) return { status: 'Applied', already: true };
  try { await registry.run('jobs.confirmSubmitted', { jobId: job.id }, { actor: 'ui' }); }
  catch (error) { if (isUpdateInProgress(error)) throw error; throw new HttpError(409, error.message || 'Plainhand could not record this.'); }
  return { status: 'Applied', already: false };
}

async function saveQuestions(workspace, input) {
  const jobId = str(input.jobId, 120, 'job ID');
  const raw = Array.isArray(input.questions) ? input.questions : null;
  if (!raw || !raw.length || raw.length > 50) throw new HttpError(400, 'Send between 1 and 50 unanswered questions.');
  const cleaned = [];
  const seen = new Set();
  for (const item of raw) {
    const label = typeof item?.label === 'string' ? item.label.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    const norm = normalizeFormQuestion(label);
    if (!label || !norm || seen.has(norm) || isSensitiveLabel(label)) continue;
    seen.add(norm);
    cleaned.push({
      label,
      required: item.required === true,
      maxLength: Number.isInteger(item.maxLength) && item.maxLength > 0 ? item.maxLength : undefined,
      addedAt: new Date().toISOString(),
    });
  }
  if (!cleaned.length) throw new HttpError(400, 'No non-sensitive unanswered questions to save.');
  let added = 0;
  let total = 0;
  await workspace.mutate(state => {
    const job = findJob(state, jobId);
    const existing = Array.isArray(job.portalQuestions) ? job.portalQuestions : [];
    const existingNorms = new Set(existing.map(q => normalizeFormQuestion(q.label)));
    const next = [...existing];
    for (const q of cleaned) {
      const norm = normalizeFormQuestion(q.label);
      if (existingNorms.has(norm) || next.length >= 25) continue;
      existingNorms.add(norm);
      next.push(q);
      added++;
    }
    job.portalQuestions = next;
    total = next.length;
  });
  return { jobId, added, total };
}

async function refused(guard, route, req, res) {
  if (typeof guard !== 'function') return false;
  const refusal = await guard(route, req.method);
  if (!refusal) return false;
  send(res, refusal.status, refusal.body);
  return true;
}

// Returns true when it served the request (any path under /api/extension/).
//
// guard(route, method), optional: runs once the request (and its body) has been read and
// right before the protected read or write. Local Plainhand uses it to confirm the
// browser is still connected and that no update started while the body was arriving.
// It returns null to go on, or { status, body } to answer instead.
export async function handleExtensionApi(req, res, { userId, workspace, registry, guard = null } = {}) {
  const url = new URL(req.url, 'http://extension.invalid');
  if (!url.pathname.startsWith(EXTENSION_PREFIX)) return false;
  extensionCors(req, res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return true; }
  const route = url.pathname.slice(EXTENSION_PREFIX.length);
  try {
    if (!userId || !workspace) throw new HttpError(401, 'Sign in to Plainhand in the extension.');
    if (route === 'file') {
      if (req.method !== 'GET') throw new HttpError(405, 'Use GET for files.');
      if (await refused(guard, route, req, res)) return true;
      const { bytes, name } = await file(workspace, url);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.end(bytes);
      return true;
    }
    if (!Object.hasOwn(LIMITS, route)) throw new HttpError(404, 'Unknown extension request.');
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST for this request.');
    const input = await readJson(req, LIMITS[route]);
    if (await refused(guard, route, req, res)) return true;
    if (route === 'match') {
      const pageUrl = str(input.url, 4000, 'page address');
      const state = await workspace.load();
      const { job, reason } = matchJobResult(state.jobs, pageUrl);
      if (!job) { send(res, 200, { match: null, reason, text: MATCH_TEXT[reason] || MATCH_TEXT.unmatched }); return true; }
      const status = await packetState(workspace, state, job);
      send(res, 200, { reason, match: { jobId: job.id, company: job.company, title: job.title, status: job.status || null, submittedAt: job.submittedAt || null, ...status } });
      return true;
    }
    if (route === 'plan') { send(res, 200, await plan(workspace, input)); return true; }
    if (route === 'save-job') { const { status, body } = await saveJob(workspace, registry, input); send(res, status, body); return true; }
    if (route === 'submitted') { send(res, 200, await submitted(workspace, registry, input)); return true; }
    if (route === 'questions') { send(res, 200, await saveQuestions(workspace, input)); return true; }
  } catch (error) {
    if (isUpdateInProgress(error)) { send(res, 409, { error: UPDATING, code: 'UPDATE_IN_PROGRESS' }); return true; }
    if (error instanceof HttpError) { send(res, error.status, { error: error.message }); return true; }
    send(res, 500, { error: 'Something went wrong in Plainhand. Try again.' });
    return true;
  }
  return true;
}
