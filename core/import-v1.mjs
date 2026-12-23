// Brings a Plainhand 1 export into this workspace. It adds; it never replaces. Approvals,
// packets, evaluations and connected accounts from version 1 are not carried over: they
// were made under different rules, and this version checks for itself.
import { UserError } from './workspace.mjs';
import { isSensitiveLabel } from './apply/field-policy.mjs';

const text = (value, max = 300) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const STATUS = { applied: 'applied', responded: 'responded', contact: 'responded', interview: 'interview', offer: 'offer', rejected: 'rejected', withdrawn: 'withdrawn', discarded: 'archived', skip: 'archived' };
const OUTCOMES = ['responded', 'interview', 'offer', 'rejected', 'withdrawn'];

export const isV1 = raw => Boolean(raw && typeof raw === 'object' && [1, 2].includes(raw.version) && raw.profile && Array.isArray(raw.jobs));

// Version 1 wrote { from, to, at, reason? }. Taking a submission back ends everything before it.
function journey(job) {
  const all = (Array.isArray(job?.statusHistory) ? job.statusHistory : []).map(h => ({ at: date(h?.at), status: STATUS[text(h?.to).toLowerCase()], back: h?.reason === 'not-submitted' })).filter(h => h.at);
  const steps = all.slice(all.findLastIndex(h => h.back) + 1), status = STATUS[text(job?.status).toLowerCase()] || 'saved';
  const sentAt = date(job?.submittedAt) || steps.find(h => h.status === 'applied')?.at || (OUTCOMES.includes(status) || status === 'applied' ? steps.at(-1)?.at || date(job?.createdAt) : null);
  const outcomes = sentAt ? steps.filter(h => OUTCOMES.includes(h.status)).map(({ at, status }) => ({ at, status })) : [];
  if (sentAt && OUTCOMES.includes(status) && outcomes.at(-1)?.status !== status) outcomes.push({ at: steps.at(-1)?.at || sentAt, status });
  return { status, sentAt, outcomes };
}
// People, interview rounds and the next step were never sent to an AI, and notes are not either.
function notesOf(job) {
  const r = job?.record || {}, list = value => Array.isArray(value) ? value : [], join = (...parts) => parts.map(p => text(p, 4000)).filter(Boolean).join(', ');
  return [
    text(r.nextAction?.text, 1000) && `Next: ${join(r.nextAction.text, r.nextAction.due)}`,
    ...list(r.interviews).map(i => `Interview: ${join(i?.stage, i?.date, i?.time, i?.interviewer, i?.status, i?.preparation, i?.notes)}`),
    ...list(r.contacts).map(c => `Contact: ${join(c?.name, c?.role, c?.type, c?.email, c?.phone, c?.linkedin, c?.notes)}`),
    text(job?.roleAnswers, 4000) && `What you wrote for this job: ${text(job.roleAnswers, 4000)}`,
  ].filter(Boolean).join('\n').slice(0, 5000);
}
export function readV1(raw) {
  if (!isV1(raw)) throw new UserError('This is not a Plainhand export.');
  const p = raw.profile, links = ['linkedin', 'portfolio', 'github', 'website', 'url'].map(k => text(p[k])).concat(Array.isArray(p.links) ? p.links.map(l => text(l?.url ?? l)) : text(p.links, 2000).split(/[\s,;|]+/)).filter(l => /\w\.\w/.test(l)).slice(0, 8);
  const kept = key => new Set(Array.isArray(raw.contextPrefs?.[key]) ? raw.contextPrefs[key] : []), fields = kept('excludedFields'), sources = kept('excludedSources');
  const samples = sources.has('writing-samples') ? '' : (Array.isArray(raw.writingSamples) ? raw.writingSamples : []).map(s => text(s?.text, 8000)).filter(Boolean).join('\n\n');
  return {
    profile: { name: text(p.name), email: text(p.email), phone: text(p.phone), location: text(p.location), targetTitles: text(p.roles, 500), links: [...new Set(links)], voice: samples.slice(0, 12000) },
    resume: text(p.resume, 400000), story: text(p.story, 2000),
    // What the candidate chose to keep from their AI in version 1 stays on this computer.
    keep: { resume: sources.has('cv'), story: fields.has('story') || sources.has('profile'), words: fields.has('location') || sources.has('profile') ? [text(p.location)].filter(Boolean) : [] },
    answers: (Array.isArray(raw.answerBank) ? raw.answerBank : []).map(a => ({ question: text(a?.question, 500), answer: text(a?.answer, 5000) })).filter(a => a.question && a.answer && !isSensitiveLabel(a.question)).slice(0, 200),
    jobs: raw.jobs.map(j => ({
      input: { company: text(j?.company, 160), title: text(j?.title, 200), location: text(j?.location, 200), url: /^https:\/\//i.test(text(j?.url, 2000)) ? text(j.url, 2000) : '', description: text(j?.description, 45000), source: 'Plainhand 1' },
      savedAt: date(j?.createdAt), notes: notesOf(j), ...journey(j),
    })).filter(j => j.input.company && j.input.title),
  };
}
