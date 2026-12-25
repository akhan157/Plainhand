// Fit: what the posting asks for, line by line, and what in the candidate's record answers
// it. The model reads; the score, the blockers and every quote are checked here.
import { comparable, digest, quoteIn } from '../text.mjs';
import { UserError } from '../workspace.mjs';
import { factById, isPrivate, isPrivateRole, roleById } from '../evidence/facts.mjs';
import { capture, changed, explainChanges } from '../evidence/deps.mjs';

export const IMPORTANCE = ['must', 'preferred'], STATUS = ['met', 'partial', 'unmet', 'unknown'];
const KINDS = ['skill', 'experience', 'education', 'credential', 'eligibility', 'logistics', 'other'];
const WEIGHT = { must: 3, preferred: 1 }, CREDIT = { met: 1, partial: 0.5, unknown: 0.25, unmet: 0 };

export const EVALUATE = `Compare the job posting with the candidate's record. Return {"summary": string, "requirements": [{"text": string, "quote": string, "importance": "must"|"preferred", "kind": "skill"|"experience"|"education"|"credential"|"eligibility"|"logistics"|"other", "blocker": boolean, "status": "met"|"partial"|"unmet"|"unknown", "factIds": string[], "answerIds": string[], "fromPreferences": boolean, "why": string, "question": string}]}.
List every distinct requirement the posting states, at most 24, most important first. "quote" is copied exactly from the posting. "must" is for what the posting calls required, minimum or must-have, and "preferred" for nice-to-have, bonus or preferred.
"blocker" is true only when the posting makes it impossible to be hired without it: a licence, clearance, legal work authorization, degree or certification it calls mandatory, or a location or schedule it calls non-negotiable. A missing skill or fewer years is not a blocker.
"factIds" lists the ids in INPUT.record that show it, and "answerIds" the ids in INPUT.answers. Use "met" only when they show it directly, "partial" for adjacent or smaller-scale evidence, "unmet" when the record shows the candidate lacks it, and "unknown" when the record is silent. Set "fromPreferences" when INPUT.preferences settles it.
"why" is one plain sentence naming the evidence or the gap. For "unknown" and "partial", "question" asks the candidate one short, specific question that would settle it; otherwise it is "". "summary" is two plain sentences to the candidate ("you") about where they are strong and what is thin.`;

export function candidateData(state) {
  return {
    record: state.facts.filter(f => !isPrivate(state, f)).map(f => ({ id: f.id, kind: f.kind, text: f.text, ...(f.roleId ? { role: roleById(state, f.roleId) && [roleById(state, f.roleId).title, roleById(state, f.roleId).org].filter(Boolean).join(', ') } : {}) })),
    roles: state.roles.filter(r => !isPrivateRole(state, r)).map(({ kind, title, org, location, dates }) => ({ kind, title, org, location, dates })),
    preferences: { livesIn: state.profile.location, places: state.profile.targetPlaces, needsSponsorship: state.profile.needsSponsorship, dealbreakers: state.profile.dealbreakers },
  };
}
export const jobData = job => ({ title: job.title, company: job.company, location: job.location, description: job.description });
export const answersData = job => (job.roleAnswers || []).filter(a => a.answer).map(a => ({ id: a.id, question: a.question, answer: a.answer }));

const text = (value, max = 400) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export const requirementId = quote => `req_${digest(comparable(quote)).slice(0, 12)}`;

export function readEvaluation(state, job, raw) {
  const posting = `${job.title}\n${job.location}\n${job.description}`, seen = new Set(), requirements = [], dropped = [];
  for (const item of Array.isArray(raw?.requirements) ? raw.requirements.slice(0, 40) : []) {
    const quote = text(item?.quote, 600), label = text(item?.text) || quote;
    // A requirement the posting does not state is not a requirement.
    if (!quote || !quoteIn(posting, quote)) { if (label) dropped.push(label); continue; }
    const id = requirementId(quote);
    if (seen.has(id)) continue; seen.add(id);
    const factIds = [...new Set((Array.isArray(item.factIds) ? item.factIds : []).filter(f => { const fact = factById(state, f); return fact && !isPrivate(state, fact); }))];
    const answerIds = [...new Set((Array.isArray(item.answerIds) ? item.answerIds : []).filter(a => job.roleAnswers?.some(r => r.id === a && r.answer)))];
    const fromPreferences = item.fromPreferences === true && ['eligibility', 'logistics'].includes(item.kind);
    let status = STATUS.includes(item.status) ? item.status : 'unknown';
    // "Met" has to point at something.
    if (['met', 'partial'].includes(status) && !factIds.length && !answerIds.length && !fromPreferences) status = 'unknown';
    requirements.push({ id, text: label, quote, importance: IMPORTANCE.includes(item.importance) ? item.importance : 'preferred', kind: KINDS.includes(item.kind) ? item.kind : 'other', blocker: item.blocker === true && item.importance === 'must', status, factIds, answerIds, fromPreferences, why: text(item.why), question: ['unknown', 'partial'].includes(status) ? text(item.question, 240) : '' });
  }
  const used = requirements.flatMap(r => [...r.factIds.map(f => `fact:${f}`), ...r.answerIds.map(a => `answer:${a}`)]);
  return { summary: text(raw?.summary, 700), requirements, dropped, score: scoreOf(requirements), at: new Date().toISOString(), deps: capture(state, job, ['posting', 'preferences', ...used]) };
}
export function scoreOf(requirements) {
  const total = requirements.reduce((n, r) => n + WEIGHT[r.importance], 0);
  return total ? Math.round(100 * requirements.reduce((n, r) => n + WEIGHT[r.importance] * CREDIT[r.status], 0) / total) : null;
}
export const evaluationChanges = (state, job) => job.evaluation ? explainChanges(changed(state, job, job.evaluation.deps)) : [];

// ---- Hard blockers -------------------------------------------------------------------
// One list, worked out fresh each time from the posting, the evaluation and the candidate's
// own rules. Every path that chooses, prepares, approves or fills a role asks this.
const NO_SPONSOR = /[^.\n]*\b(?:(?:not|unable to|cannot|can ?not|can't|won't|will not|do not|does not|don't|doesn't)\b[^.\n]{0,60}\bsponsor|without (?:the need for )?(?:\w+ ){0,4}sponsorship|no (?:visa )?sponsorship|sponsorship is not (?:available|offered|provided))[^.\n]*/i;
const PAY = /(?:[$€£]\s?)(\d{2,3}(?:,\d{3})+|\d{2,3}(?:\.\d)?\s?k)\b/gi;
const amount = raw => { const n = Number(raw.replace(/[,\s]|k$/gi, '')); return /k$/i.test(raw) ? n * 1000 : n; };
export function hardBlockers(state, job) {
  const out = [], add = (key, source, label, quote) => { const id = `blk_${digest([source, comparable(key)]).slice(0, 12)}`; if (!out.some(b => b.id === id)) out.push({ id, source, text: label, quote: text(quote, 300), override: job.overrides?.[id] || null }); };
  for (const r of job.evaluation?.requirements || []) if (r.blocker && r.status === 'unmet') add(r.quote, 'posting', r.text, r.quote);
  const { needsSponsorship, minimumSalary, dealbreakers } = state.profile, description = job.description || '';
  if (needsSponsorship === true) { const m = description.match(NO_SPONSOR); if (m) add('sponsorship', 'you', 'You need sponsorship, and this employer says it does not offer it.', m[0].trim()); }
  if (minimumSalary) {
    const pay = [...description.matchAll(PAY)].map(m => ({ n: amount(m[1]), at: m[0] })).filter(p => p.n >= 15000 && p.n <= 2000000);
    const top = pay.sort((a, b) => b.n - a.n)[0];
    if (top && top.n < minimumSalary) add('pay', 'you', `The highest pay in the posting (${top.at}) is below your minimum.`, top.at);
  }
  for (const phrase of dealbreakers || []) if (quoteIn(`${job.title}\n${job.company}\n${job.location}\n${description}`, phrase)) add(phrase, 'you', `You ruled out jobs that mention “${phrase}”.`, phrase);
  return out;
}
export const openBlockers = (state, job) => hardBlockers(state, job).filter(b => !b.override);
export function overrideBlocker(state, job, blockerId, reason) {
  if (!hardBlockers(state, job).some(b => b.id === blockerId)) throw new UserError('That is no longer a blocker for this job.');
  const why = text(reason, 300);
  if (why.length < 3) throw new UserError('Say briefly why you want to go ahead anyway.');
  job.overrides = { ...job.overrides, [blockerId]: { reason: why, at: new Date().toISOString() } };
}
// auto: nobody is watching, so the bar is higher and an unread posting is not good enough.
export function assertCanPursue(state, job, { auto = false } = {}) {
  const open = openBlockers(state, job);
  if (open.length) throw new UserError(`${open[0].text} Remove the job, or say why you want to go ahead anyway.`, { status: 409, code: 'blocked', blockers: open });
  if (!auto) return;
  if (!job.evaluation || evaluationChanges(state, job).length) throw new UserError('This job has not been checked against your record yet.', { status: 409, code: 'unchecked' });
  if (job.evaluation.score === null || job.evaluation.score < state.settings.minimumFit) throw new UserError('This job is below your minimum fit.', { status: 409, code: 'low-fit' });
}
