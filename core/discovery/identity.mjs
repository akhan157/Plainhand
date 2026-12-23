// A posting's durable identity. The same ID is used when a role is found, saved, applied
// to and counted, so a changed URL or a second listing never makes a second application.
import { jobUrl } from '../net/public-web.mjs';
import { digest } from '../text.mjs';
import { postingKey } from './posting-lookup.mjs';

const text = value => String(value ?? '').trim();
export function urlIdentity(link) {
  const known = postingKey(link);
  if (known) return known;
  let url;
  try { url = new URL(jobUrl(link)); } catch { return ''; }
  const host = url.hostname.toLowerCase(), parts = url.pathname.split('/').filter(Boolean);
  if (/^(?:jobs|careers)\.smartrecruiters\.com$/.test(host)) { const id = /^\d+/.exec(parts[1] || '')?.[0]; if (id) return `smartrecruiters:${id}`; }
  if (host === 'apply.workable.com' && parts[1] === 'j' && parts[2]) return `workable:${parts[2].toLowerCase()}`;
  if (/\.myworkdayjobs\.com$/.test(host)) {
    const last = parts[parts.indexOf('job') + 2] || parts.at(-1) || '';
    const requisition = /_([A-Za-z]{0,6}-?\d[\w-]*)$/.exec(last)?.[1];
    if (parts.includes('job') && requisition) return `workday:${host.split('.')[0]}:${requisition.toLowerCase()}`;
  }
  // Job boards name the posting in the query or path.
  const board = url.searchParams.get('jk') || url.searchParams.get('vjk') || url.searchParams.get('currentJobId') || url.searchParams.get('jobListingId') || /\/jobs\/view\/(?:[^/]*-)?(\d+)/.exec(url.pathname)?.[1];
  if (board) return `${host.replace(/^www\./, '')}:${board.toLowerCase()}`;
  url.hash = /^#!?\//.test(url.hash) ? url.hash : '';
  return `url:${digest(`${host}${url.pathname.replace(/\/+$/, '')}${url.search}${url.hash}`).slice(0, 24)}`;
}
export function postingIdentity(job) {
  const postingId = text(job.postingId) || urlIdentity(job.url) || `manual:${digest([text(job.company).toLowerCase(), text(job.title).toLowerCase()]).slice(0, 24)}`;
  return { postingId, requisitionId: text(job.requisitionId) || null };
}
export const sameCompany = (a, b) => text(a).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') === text(b).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
// The saved role a posting already is: the same posting, or the same employer requisition.
export function findSaved(jobs, posting) {
  const id = postingIdentity(posting);
  return jobs.find(job => job.postingId === id.postingId || (job.aliases || []).includes(id.postingId))
    || (id.requisitionId && jobs.find(job => job.requisitionId === id.requisitionId && sameCompany(job.company, posting.company))) || null;
}
