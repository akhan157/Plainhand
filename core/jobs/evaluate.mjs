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

// ---- Offline local comparison & manual evidence mapping ------------------------------
// Lets a candidate compare a posting and map evidence with zero AI connected.
const LOCAL_STOP = new Set('a an the and or of to in on at by for with from as is are be been will can may must should have has had you your our we this that these those who what where when how into over per via using include including experience skill skills ability strong good great knowledge working work team teams role position company years year minimum required preferred bonus plus desired related field degree equivalent strong'.split(' '));
const SHORT_TECH = new Set(['sql', 'aws', 'gcp', 'c++', 'c#', 'go', 'cad', 'fea', 'cfd', 'ml', 'ai', 'ui', 'ux', 'ts', 'js', 'ci', 'cd', 'qa', 'pm', 'bi', 'et', 'r', 'c', 'db', 'os', 'ip', 'api', 'sdk', 'llm', 'nlp', 'erp', 'crm', 'seo', 'etl', 'k8s', 'css', 'php', 'ios', 'plc', 'cnc', 'pcb']);
function significantTokens(raw) {
  const out = new Set();
  const matches = comparable(raw).match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu) || [];
  for (const token of matches) {
    const clean = token.replace(/[.-]+$/, '');
    if (!clean || LOCAL_STOP.has(clean)) continue;
    if (clean.length >= 3 || SHORT_TECH.has(clean)) out.add(clean);
  }
  return out;
}
function localMatches(reqTokens, factTokens) {
  let hits = 0;
  for (const tok of reqTokens) {
    if (factTokens.has(tok)) { hits++; continue; }
    if (tok.length >= 4) {
      const root = tok.slice(0, Math.min(tok.length - 1, 6));
      if ([...factTokens].some(ft => ft.startsWith(root))) hits++;
    }
  }
  return hits;
}
const BOILERPLATE = /^(?:about (?:us|the company|this role)|who we are|what we offer|benefits|perks|compensation|equal opportunity|eeo|diversity|how to apply|apply now)\b/i;
const BLOCKER_CUE = /^(?:blocker|hard blocker)\s*:|\b(?:active (?:secret|top secret|security) clearance|must (?:be a )?u\.?s\.? citizen|must hold (?:an active )?(?:pe|cpa|rn|md|bar) licen[sc]e)\b/i;
const PREF_CUE = /\b(?:preferred|nice to have|bonus|a plus|ideally|desired|advantageous)\b/i;

export function evaluateLocally(state, job) {
  const description = String(job.description || '').trim();
  if (description.length < 20) throw new UserError('Paste the job description first, so there is something to compare with.');
  const visibleFacts = state.facts.filter(f => !isPrivate(state, f));
  if (!visibleFacts.length) throw new UserError('Add your resume first, so there is something to compare with.');
  const indexed = visibleFacts.map(f => {
    const role = f.roleId ? roleById(state, f.roleId) : null;
    const label = role ? [role.title, role.org].filter(Boolean).join(' ') : '';
    return { fact: f, tokens: significantTokens(`${f.text} ${label}`) };
  });
  const chunks = description
    .split(/\n+/)
    .flatMap(line => line.length > 260 ? line.split(/(?<=[.!?])\s+/) : [line])
    .map(raw => raw.replace(/^[\s•*▪◦‣–—-]+/, '').trim())
    .filter(raw => raw.length >= 12 && !BOILERPLATE.test(raw));
  const seen = new Set(), requirements = [];
  for (const raw of chunks) {
    if (requirements.length >= 20) break;
    const reqTokens = significantTokens(raw);
    if (!reqTokens.size) continue;
    const id = requirementId(raw);
    if (seen.has(id)) continue;
    seen.add(id);
    const hits = indexed
      .map(({ fact, tokens }) => ({ id: fact.id, hits: localMatches(reqTokens, tokens) }))
      .filter(h => h.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 3);
    const best = hits[0]?.hits || 0;
    const ratio = best / Math.max(1, reqTokens.size);
    const blocker = BLOCKER_CUE.test(raw);
    const importance = !blocker && PREF_CUE.test(raw) ? 'preferred' : 'must';
    const status = best >= 2 || (best >= 1 && ratio >= 0.45) ? 'met' : best > 0 ? 'partial' : blocker ? 'unmet' : 'unknown';
    const why = hits.length
      ? `Matched ${hits.length} ${hits.length === 1 ? 'line' : 'lines'} in your record by keywords.`
      : 'No keyword match in your record yet. Map evidence or connect an AI to check.';
    requirements.push({
      id, text: text(raw, 280), quote: text(raw, 600), importance, kind: blocker ? 'eligibility' : 'skill',
      blocker, status, factIds: hits.map(h => h.id), answerIds: [], fromPreferences: false, why,
      question: status === 'unknown' || status === 'partial' ? 'Add a line or map evidence from your record if you have this.' : '',
    });
  }
  if (!requirements.length) throw new UserError('Could not read any requirements from that description. Paste the full job posting.');
  const used = requirements.flatMap(r => r.factIds.map(f => `fact:${f}`));
  const metCount = requirements.filter(r => r.status === 'met').length;
  return {
    mode: 'local',
    summary: `Local keyword comparison matched ${metCount} of ${requirements.length} lines. Map evidence by hand or connect an AI for deeper reading.`,
    requirements, dropped: [], score: scoreOf(requirements), at: new Date().toISOString(),
    deps: capture(state, job, ['posting', 'preferences', ...used]),
  };
}

export function mapRequirementEvidence(state, job, requirementId, { factIds, importance, blocker, status } = {}) {
  if (!job.evaluation?.requirements?.length) throw new UserError('Compare this job with your record first.');
  const req = job.evaluation.requirements.find(r => r.id === requirementId);
  if (!req) throw new UserError('Plainhand could not find that requirement.');
  if (Array.isArray(factIds)) {
    req.factIds = [...new Set(factIds.filter(f => { const fact = factById(state, f); return fact && !isPrivate(state, fact); }))];
  }
  if (importance && IMPORTANCE.includes(importance)) req.importance = importance;
  if (blocker !== undefined) {
    req.blocker = Boolean(blocker);
    if (req.blocker) req.importance = 'must';
  }
  if (status && STATUS.includes(status)) {
    req.status = status;
  } else if (Array.isArray(factIds)) {
    req.status = req.factIds.length ? 'met' : req.blocker ? 'unmet' : 'unknown';
  }
  if (['met', 'partial'].includes(req.status) && !req.factIds.length && !req.answerIds?.length && !req.fromPreferences) {
    req.why = 'Marked by you.';
  } else if (req.factIds.length) {
    req.why = `Mapped by you to ${req.factIds.length} ${req.factIds.length === 1 ? 'line' : 'lines'} in your record.`;
  } else if (req.status === 'unmet') {
    req.why = req.blocker ? 'Marked as an unmet hard blocker.' : 'Marked as not met.';
  }
  req.manual = true;
  if (req.status === 'met') req.question = '';
  const used = job.evaluation.requirements.flatMap(r => [...(r.factIds || []).map(f => `fact:${f}`), ...(r.answerIds || []).map(a => `answer:${a}`)]);
  job.evaluation.score = scoreOf(job.evaluation.requirements);
  job.evaluation.deps = capture(state, job, ['posting', 'preferences', ...used]);
  return req;
}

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
