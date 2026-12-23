import { createHash, randomUUID } from 'node:crypto';

export const now = () => new Date().toISOString();
export const newId = (prefix = '') => (prefix ? `${prefix}_${randomUUID().slice(0, 12)}` : randomUUID());

export function digest(value) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return createHash('sha256').update(raw).digest('hex');
}

export function slug(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'item';
}

export function normalizeUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new Error('Enter a valid HTTPS job URL.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new Error('Use a public HTTPS URL without credentials or custom ports.');
  }
  if (!/^#!?\/./.test(url.hash)) url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_|ref$|source$|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

/**
 * Durable requisition/posting identity so two distinct requisitions with the same
 * company and title never collide across discovery, tracking, or insights.
 */
export function postingIdentity(rawUrl, company = '', title = '') {
  try {
    const url = new URL(String(rawUrl ?? '').trim());
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const path = url.pathname.replace(/\/+$/, '');
    const ghJid = url.searchParams.get('gh_jid');
    if (ghJid) return `greenhouse:${ghJid}`;

    if (host.includes('greenhouse.io')) {
      const m = path.match(/\/([^/]+)\/jobs\/([A-Za-z0-9_-]+)/);
      if (m) return `greenhouse:${m[1].toLowerCase()}:${m[2]}`;
    }
    if (host.includes('lever.co')) {
      const m = path.match(/\/([^/]+)\/([0-9a-f-]{16,})/i);
      if (m) return `lever:${m[1].toLowerCase()}:${m[2].toLowerCase()}`;
    }
    if (host.includes('ashbyhq.com')) {
      const m = path.match(/\/([^/]+)\/([0-9a-f-]{16,})/i);
      if (m) return `ashby:${m[1].toLowerCase()}:${m[2].toLowerCase()}`;
    }
    if (host.includes('myworkdayjobs.com')) {
      const m = path.match(/\/job\/[^/]+\/([^/]+)/i) || path.match(/_([A-Z0-9-]{4,})$/);
      if (m) return `workday:${host}:${m[1].toLowerCase()}`;
    }
    if (host.includes('smartrecruiters.com')) {
      const m = path.match(/\/([^/]+)\/(\d{6,})/);
      if (m) return `smartrecruiters:${m[1].toLowerCase()}:${m[2]}`;
    }
    if (host.includes('workable.com')) {
      const m = path.match(/\/j\/([A-Za-z0-9]+)/);
      if (m) return `workable:${m[1].toUpperCase()}`;
    }
    if (host.includes('recruitee.com')) {
      const m = path.match(/\/o\/([^/]+)/);
      if (m) return `recruitee:${host}:${m[1].toLowerCase()}`;
    }
    for (const param of ['jk', 'vjk', 'currentJobId', 'jobListingId', 'jobId']) {
      const v = url.searchParams.get(param);
      if (v) return `board:${host}:${v}`;
    }
    const liMatch = host.includes('linkedin.com') && path.match(/\/jobs\/view\/(\d+)/);
    if (liMatch) return `board:linkedin.com:${liMatch[1]}`;

    return `url:${digest(`${host}${path}${url.search}`).slice(0, 20)}`;
  } catch {
    return `fallback:${digest(`${company.toLowerCase().trim()}|${title.toLowerCase().trim()}`).slice(0, 20)}`;
  }
}
