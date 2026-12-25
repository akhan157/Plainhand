// What was sent, when, and what came of it.
import { UserError, id } from '../workspace.mjs';
import { packetText } from './packet.mjs';
import { postingIdentity } from '../discovery/identity.mjs';

export const STATUSES = ['saved', 'applied', 'responded', 'interview', 'offer', 'rejected', 'withdrawn', 'archived'];
const OUTCOMES = ['responded', 'interview', 'offer', 'rejected', 'withdrawn'];
const DAY = 86400000;
export const activeSubmission = (state, job) => state.submissions.findLast(s => s.jobId === job.id && !s.reversedAt) || null;

// Freezes what was sent. The file is written once and never edited: a later change to the
// resume, the profile or the job cannot change what the record says went out.
export async function recordSubmission(state, job, { storage, packet, at = new Date().toISOString(), via = 'you' }) {
  if (activeSubmission(state, job)) throw new UserError('You already marked this as submitted.', { code: 'already' });
  const submissionId = id('sub'), folder = `submissions/${submissionId}`;
  const snapshot = {
    version: 1, id: submissionId, jobId: job.id, at, via,
    job: { company: job.company, title: job.title, location: job.location, url: job.url, applyUrl: job.applyUrl, description: job.description, ...postingIdentity(job) },
    fit: job.evaluation ? { score: job.evaluation.score, overrides: job.overrides || {} } : null,
    contact: { name: state.profile.name, email: state.profile.email, phone: state.profile.phone, location: state.profile.location, links: state.profile.links },
    text: packetText(state, job), answers: (job.answers || []).filter(a => a.answer).map(({ question, answer, origin }) => ({ question, answer, origin })),
    pdfHash: packet?.pdfHash || null, coverPdfHash: packet?.coverPdfHash || null,
  };
  if (packet) { await storage.write(`${folder}/resume.pdf`, packet.resume); if (packet.letter) await storage.write(`${folder}/cover-letter.pdf`, packet.letter); }
  await storage.write(`${folder}/submission.json`, JSON.stringify(snapshot, null, 1));
  state.submissions.push({ id: submissionId, jobId: job.id, at, via, score: job.evaluation?.score ?? null, source: job.source || null, company: job.company, title: job.title, pdfHash: snapshot.pdfHash, coverPdfHash: snapshot.coverPdfHash, reversedAt: null, outcomes: [] });
  job.beforeSubmit = job.status; job.submittedAt = at;
  setStatus(state, job, 'applied', at);
  return state.submissions.at(-1);
}
// "I did not actually submit this." The snapshot stays on disk, marked reversed, and stops
// counting anywhere.
export function reverseSubmission(state, job, at = new Date().toISOString()) {
  const sent = activeSubmission(state, job);
  if (!sent) throw new UserError('This job is not marked as submitted.');
  sent.reversedAt = at; job.submittedAt = null;
  job.history = [...(job.history || []), { at, status: 'reversed' }];
  job.status = job.beforeSubmit || 'saved'; delete job.beforeSubmit;
}
export function setStatus(state, job, status, at = new Date().toISOString()) {
  if (!STATUSES.includes(status)) throw new UserError('Plainhand does not know that status.');
  const sent = activeSubmission(state, job);
  if (OUTCOMES.includes(status) && status !== 'withdrawn' && !sent) throw new UserError('Mark this application as submitted first, so its result counts correctly.');
  if (status === 'saved' && sent) throw new UserError('Use “I did not submit this” to undo a submission.');
  job.status = status; job.history = [...(job.history || []), { at, status }];
  // Setting it back to "applied" takes back an outcome recorded by mistake.
  if (sent) { if (status === 'applied') sent.outcomes = []; else if (OUTCOMES.includes(status)) sent.outcomes.push({ at, status }); }
}

// A rate that treats silence as an answer once enough time has passed, and leaves out
// applications too recent to say anything about.
export function insights(state, { now = Date.now() } = {}) {
  const wait = state.settings.silenceDays * DAY;
  const read = state.submissions.filter(s => !s.reversedAt).map(s => {
    const kinds = s.outcomes.map(o => o.status), replied = kinds.some(k => k !== 'withdrawn');
    const interviewed = kinds.includes('interview') || kinds.includes('offer');
    const state = replied ? 'answered' : kinds.includes('withdrawn') ? 'withdrawn' : now - Date.parse(s.at) >= wait ? 'silent' : 'waiting';
    const first = s.outcomes.find(o => o.status !== 'withdrawn');
    return { ...s, state, interviewed, offered: kinds.includes('offer'), days: first ? Math.max(0, Math.round((Date.parse(first.at) - Date.parse(s.at)) / DAY)) : null };
  });
  const summarise = list => {
    const settled = list.filter(s => s.state === 'answered' || s.state === 'silent'), interviews = settled.filter(s => s.interviewed).length, days = settled.map(s => s.days).filter(d => d !== null).sort((a, b) => a - b);
    return { sent: list.length, settled: settled.length, waiting: list.filter(s => s.state === 'waiting').length, withdrawn: list.filter(s => s.state === 'withdrawn').length, answered: settled.filter(s => s.state === 'answered').length, silent: settled.filter(s => s.state === 'silent').length, interviews, offers: list.filter(s => s.offered).length, rate: settled.length ? interviews / settled.length : null, answerRate: settled.length ? settled.filter(s => s.state === 'answered').length / settled.length : null, medianDays: days.length ? days[Math.floor(days.length / 2)] : null };
  };
  const group = (key, order) => { const map = new Map(); for (const s of read) { const k = key(s); if (k) map.set(k, [...(map.get(k) || []), s]); } return [...map].map(([name, list]) => ({ name, ...summarise(list) })).sort((a, b) => order ? order.indexOf(a.name) - order.indexOf(b.name) : b.sent - a.sent); };
  const bands = ['Strong fit', 'Possible fit', 'Long shot', 'Not checked'];
  const records = [...read]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .map(s => ({ id: s.id, jobId: s.jobId, company: s.company, title: s.title, at: s.at, score: s.score, source: s.source || 'Added by hand', status: s.outcomes.at(-1)?.status || 'applied', state: s.state }));
  return { ...summarise(read), reversed: state.submissions.length - read.length, silenceDays: state.settings.silenceDays, byFit: group(s => s.score === null ? bands[3] : s.score >= 75 ? bands[0] : s.score >= 55 ? bands[1] : bands[2], bands), bySource: group(s => s.source || 'Added by hand'), records };
}
