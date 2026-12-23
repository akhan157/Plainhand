// Brings a Plainhand 1 export into this workspace. It adds; it never replaces. Approvals,
// packets, evaluations and connected accounts from version 1 are not carried over: they
// were made under different rules, and this version checks for itself.
import { UserError } from './workspace.mjs';
import { isSensitiveLabel } from './apply/field-policy.mjs';

const text = (value, max = 300) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const STATUS = { applied: 'applied', responded: 'responded', contact: 'responded', interview: 'interview', offer: 'offer', rejected: 'rejected', withdrawn: 'withdrawn', discarded: 'archived', skip: 'archived' };

export const isV1 = raw => Boolean(raw && typeof raw === 'object' && [1, 2].includes(raw.version) && raw.profile && Array.isArray(raw.jobs));

export function readV1(raw) {
  if (!isV1(raw)) throw new UserError('This is not a Plainhand export.');
  const p = raw.profile, links = ['linkedin', 'portfolio', 'github', 'website', 'url'].map(k => text(p[k])).concat(Array.isArray(p.links) ? p.links.map(l => text(l?.url ?? l)) : text(p.links, 2000).split(/[\s,;|]+/)).filter(l => /\w\.\w/.test(l)).slice(0, 8);
  return {
    profile: { name: text(p.name), email: text(p.email), phone: text(p.phone), location: text(p.location), links: [...new Set(links)], voice: text(p.voice, 12000) },
    resume: text(p.resume, 400000),
    answers: (Array.isArray(raw.answerBank) ? raw.answerBank : []).map(a => ({ question: text(a?.question, 500), answer: text(a?.answer, 5000) })).filter(a => a.question && a.answer && !isSensitiveLabel(a.question)).slice(0, 200),
    jobs: raw.jobs.map(j => {
      const status = STATUS[text(j?.status).toLowerCase()] || 'saved', history = (Array.isArray(j?.statusHistory) ? j.statusHistory : []).map(h => ({ at: date(h?.at), status: STATUS[text(h?.status).toLowerCase()] })).filter(h => h.at);
      const sentAt = date(j?.submittedAt) || history.find(h => h.status === 'applied')?.at || null;
      return {
        input: { company: text(j?.company, 160), title: text(j?.title, 200), location: text(j?.location, 200), url: /^https:\/\//i.test(text(j?.url, 2000)) ? text(j.url, 2000) : '', description: text(j?.description, 45000), source: 'Plainhand 1' },
        status, savedAt: date(j?.createdAt), sentAt: ['saved', 'archived'].includes(status) ? sentAt : sentAt || history.at(-1)?.at || date(j?.updatedAt) || date(j?.createdAt),
        outcomeAt: history.at(-1)?.at || null,
      };
    }).filter(j => j.input.company && j.input.title),
  };
}
