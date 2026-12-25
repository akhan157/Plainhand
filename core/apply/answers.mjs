// The employer's own form, read before the application is approved. Every answer says
// where it came from, and nothing a model wrote is used until the candidate has read it.
import { digest } from '../text.mjs';
import { UserError, id } from '../workspace.mjs';
import { checkClaim } from '../evidence/claims.mjs';
import { recordTexts } from '../evidence/provenance.mjs';
import { factById, isPrivate, isPrivateRole } from '../evidence/facts.mjs';
import { answersData, candidateData, jobData } from '../jobs/evaluate.mjs';
import { answersForFields, cleanFields, findPacketAnswer, normalizeFormQuestion } from './form-matching.mjs';
import { isSensitiveLabel } from './field-policy.mjs';

export const ORIGINS = { profile: 'From your profile', record: 'From your resume', bank: 'From your saved answers', ai: 'Drafted for you', you: 'Written by you' };
const OPEN = new Set(['text', 'textarea']);
export const profileForForms = (state, doc) => ({ ...state.profile, roles: doc ? doc.sections.filter(s => !s.hidden).flatMap(s => s.entries.filter(e => !e.hidden).map(e => ({ kind: s.type, title: e.title, org: e.org, location: e.location, dates: e.dates }))) : state.roles.filter(r => !isPrivateRole(state, r)) });

// fields: from the extension, or typed in by the candidate. Capturing twice merges, so an
// answer already written or reviewed is never lost.
export function captureForm(state, job, { url = '', fields }) {
  const clean = cleanFields(fields).filter(f => f.label !== 'Unlabelled field' || f.type === 'file');
  job.form = { url: String(url).slice(0, 2000), at: new Date().toISOString(), fields: clean.map(({ label, type, required, options, maxLength, sectionContext }) => ({ label, type, required, options, maxLength, sectionContext })) };
  const known = answersForFields(clean, profileForForms(state, job.resume), { bank: state.answers });
  const previous = job.answers || [], next = [];
  for (const field of clean) {
    if (field.type === 'file' || field.sectionContext) continue;
    const label = field.label, question = normalizeFormQuestion(label);
    if (!question || next.some(a => normalizeFormQuestion(a.question) === question)) continue;
    const old = previous.find(a => normalizeFormQuestion(a.question) === question);
    const shape = { type: field.type, required: field.required, options: field.options, maxLength: field.maxLength || null, sensitive: isSensitiveLabel(label) };
    if (old && old.answer) { next.push({ ...old, ...shape }); continue; }
    const found = known[field.key];
    next.push({ id: old?.id || id('ans'), question: label, answer: found?.value || '', origin: found?.from === 'bank' ? 'bank' : found ? 'profile' : null, factIds: [], reviewed: Boolean(found), ...shape });
  }
  // Questions the candidate added by hand stay.
  for (const old of previous) if (old.answer && old.origin === 'you' && !next.some(a => a.id === old.id)) next.push(old);
  job.answers = next;
  return { fields: clean.length, questions: next.length, open: openQuestions(job).length };
}
export const openQuestions = job => (job.answers || []).filter(a => !a.answer && !a.sensitive);
export const unreviewed = job => (job.answers || []).filter(a => a.answer && a.origin === 'ai' && !a.reviewed);

export function setAnswer(job, answerId, value, { remember = false } = {}, state = null) {
  const item = (job.answers || []).find(a => a.id === answerId);
  if (!item) throw new UserError('That question is no longer here.', { status: 404 });
  const answer = String(value ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 20000);
  if (item.options?.length && answer && !item.options.some(o => (o.label ?? o) === answer || (o.value ?? o) === answer)) throw new UserError('Choose one of the options on the form.');
  if (answer !== item.answer) { item.answer = answer; item.origin = answer ? 'you' : null; }
  // Saving a draft unchanged is not reading it: only 'I read this' or new words review it.
  item.reviewed = Boolean(answer) && (item.origin !== 'ai' || item.reviewed);
  if (remember && answer && !item.reviewed) throw new UserError('Read this answer first, then choose to remember it.');
  if (remember && answer && !item.sensitive && state) saveToBank(state, item.question, answer);
  return item;
}
export function addQuestion(job, question) {
  const label = String(question ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (label.length < 3) throw new UserError('Paste the question first.');
  job.answers ||= [];
  if (job.answers.some(a => normalizeFormQuestion(a.question) === normalizeFormQuestion(label))) throw new UserError('That question is already here.');
  const item = { id: id('ans'), question: label, answer: '', origin: null, factIds: [], reviewed: false, type: 'textarea', required: false, options: [], maxLength: null, sensitive: isSensitiveLabel(label), added: true };
  job.answers.push(item);
  return item;
}
export function saveToBank(state, question, answer) {
  const same = state.answers.find(a => normalizeFormQuestion(a.question) === normalizeFormQuestion(question));
  if (same) Object.assign(same, { answer, at: new Date().toISOString() }); else state.answers.push({ id: id('bank'), question, answer, at: new Date().toISOString() });
}

export const ANSWER = `Draft answers to an employer's application questions for this candidate. Return {"answers": [{"id": string, "text": string, "factIds": string[], "missing": string}]} for every item in INPUT.questions. First person, plain and specific, using only INPUT.record and INPUT.answers, and stay under "limit" characters when given. Do not repeat a resume line word for word. When the record does not say, return "text": "" and use "missing" to ask the candidate the one thing needed. For a question with "options", return one option exactly, and only when the record settles it. Never answer about pay, work authorization, demographics, health, criminal history or consent.`;
export async function draftAnswers(state, job, { ask, signal, ids = null }) {
  const targets = (job.answers || []).filter(a => !a.sensitive && !a.answer && (ids ? ids.includes(a.id) : OPEN.has(a.type) || a.options?.length));
  if (!targets.length) return [];
  const reply = await ask('answers', ANSWER, { job: jobData(job), ...candidateData(state), answers: answersData(job), voice: state.profile.voice || undefined, questions: targets.map(a => ({ id: a.id, question: a.question, ...(a.options?.length ? { options: a.options.map(o => o.label ?? o) } : {}), ...(a.maxLength ? { limit: a.maxLength } : {}) })) }, { signal });
  const out = [];
  for (const target of targets) {
    const item = (reply?.answers || []).find(a => a?.id === target.id), text = String(item?.text ?? '').trim().slice(0, target.maxLength || 20000);
    if (!item) continue;
    if (!text) { out.push({ id: target.id, missing: String(item.missing || '').replace(/\s+/g, ' ').trim().slice(0, 240) }); continue; }
    if (target.options?.length && !target.options.some(o => (o.label ?? o) === text)) continue;
    const factIds = [...new Set((Array.isArray(item.factIds) ? item.factIds : []).filter(f => { const x = factById(state, f); return x && !isPrivate(state, x); }))];
    const check = checkClaim(text, { linked: factIds.map(f => factById(state, f).text), record: [...recordTexts(state), ...answersData(job).map(a => a.answer)], posting: job.description, employer: [job.company, job.title, job.location].filter(Boolean), letter: true });
    out.push({ id: target.id, answer: text, factIds, check: check.rating === 'balanced' || check.rating === 'undersold' ? null : check.signals.find(s => s.rating === check.rating)?.detail || null });
  }
  return out;
}
export function applyDrafts(job, drafts) {
  for (const d of drafts) {
    const item = (job.answers || []).find(a => a.id === d.id);
    // Written by hand in the meantime: the candidate's words win.
    if (!item || item.answer) continue;
    if (d.answer) Object.assign(item, { answer: d.answer, origin: 'ai', reviewed: false, factIds: d.factIds, check: d.check, missing: null }); else item.missing = d.missing || null;
  }
}
export const answersHash = job => digest((job.answers || []).filter(a => a.answer).map(a => [normalizeFormQuestion(a.question), a.answer])).slice(0, 24);

// What goes in each field of the page in front of the candidate, from the approved packet.
export function planForForm(state, job, rawFields, { hasCover }) {
  const fields = cleanFields(rawFields), found = answersForFields(fields, profileForForms(state, job.resume), { answers: (job.answers || []).filter(a => a.answer && a.reviewed), bank: state.answers });
  const answers = {}, identity = [], left = [];
  for (const field of fields) {
    const hit = found[field.key];
    if (hit && !(hit.value === '__cover_letter__' && !hasCover) && (field.type === 'file') === /^__\w+__$/.test(hit.value)) {
      if (isSensitiveLabel(field.label)) { if (!['text', 'textarea'].includes(field.type)) { left.push(leftOver(field, 'yours')); continue; } identity.push(field.key); }
      answers[field.key] = field.maxLength && field.type !== 'file' ? hit.value.slice(0, field.maxLength) : hit.value;
    } else if (field.required || OPEN.has(field.type)) left.push(leftOver(field, isSensitiveLabel(field.label) ? 'yours' : 'unanswered'));
  }
  return { answers, identity, left };
}
const leftOver = (field, reason) => ({ key: field.key, label: field.label, required: field.required, reason, text: reason === 'yours' ? 'Only you can answer this one.' : 'Plainhand has no reviewed answer for this.' });
export const answerFor = (job, label) => findPacketAnswer((job.answers || []).filter(a => a.reviewed), label);
