import yaml from 'js-yaml';
import { createHash } from 'node:crypto';
import { nonFactualSource, factualSource } from './store.mjs';
import { isSensitiveLabel } from './field-policy.mjs';

export const ANSWER_BANK_FILE = 'data/answer-bank.yml';
// The candidate's typed form answer. It is assertion provenance: it may fill a later
// form field, but it never grounds a factual claim in a packet.
export const ASSERTION_SOURCE = 'candidate-answer';
const MAX_ANSWER = 5000;
// A saved bank that cannot be read is never treated as empty: saving over it would
// erase the candidate's answers.
export class AnswerBankError extends Error {
  constructor(message) { super(message); this.name = 'AnswerBankError'; this.code = 'answer_bank_unreadable'; }
}
const UNREADABLE = 'Your saved answers file (data/answer-bank.yml) could not be read, so it was left untouched. Fix or remove it, then try again.';
// Whether each quote was found in the candidate's current shared sources when the bank
// was loaded. A symbol, so it never reaches the YAML file, an export or a screen.
const QUOTE_LIVE = Symbol('answer-bank.quoteLive');
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const normalizeQuestion = value => String(value || '').toLowerCase().replace(/\s+/g, ' ').replace(/[*✱]/g, '').trim();

// Provenance follows the evidence, never a caller's label. An entry with any typed
// answer in its evidence contains an assertion and cannot become factual by editing.
export function answerSourceKind(evidence) {
  const items = Array.isArray(evidence) ? evidence : [];
  return items.some(item => item?.sourceId === ASSERTION_SOURCE) ? 'assertion' : 'factual';
}

// Entries saved by 1.1.2 and earlier carry neither `sourceKind` nor `verifiedAt`. Their
// provenance follows from the evidence they already hold, and the review date they were
// saved with was the verification. Filling both on read keeps a saved answer reusable
// across an update without rewriting the candidate's data/answer-bank.yml; an entry that
// records `verifiedAt: null` on purpose still needs re-approval.
export function withProvenance(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  const derived = answerSourceKind(entry.evidence);
  const sourceKind = derived === 'assertion' || entry.sourceKind === 'assertion' ? 'assertion' : 'factual';
  const verifiedAt = entry.sourceKind === undefined && entry.verifiedAt === undefined && typeof entry.reviewedAt === 'string' && DATE.test(entry.reviewedAt) ? entry.reviewedAt : entry.verifiedAt;
  return { ...entry, sourceKind, verifiedAt };
}

// Whether every quote still appears verbatim in a current factual source. This is the
// same test the import hold rule uses, applied at reuse time against the shared sources.
export function quoteInSources(evidence, sources) {
  if (!Array.isArray(evidence) || !evidence.length || !Array.isArray(sources) || !sources.length) return false;
  return evidence.every(item => typeof item?.quote === 'string' && item.quote.trim().length >= 8 && sources.some(source => source?.id === item.sourceId && factualSource(source.id) && String(source.text).includes(item.quote)));
}

// The identity of a scope, so answers to one question for different roles or employers
// are kept apart instead of replacing each other.
function scopeKey(scope) {
  if (!scope || scope === 'global') return 'global';
  const jobs = Array.isArray(scope.jobs) ? [...new Set(scope.jobs.map(String))].sort() : [];
  const companies = Array.isArray(scope.companies) ? [...new Set(scope.companies.map(value => String(value).toLowerCase()))].sort() : [];
  return JSON.stringify({ jobs, companies });
}
// Narrower scope first: a role's own answer beats its employer's, which beats a global one.
const specificity = entry => !entry?.scope || entry.scope === 'global' ? 2 : (Array.isArray(entry.scope.jobs) && entry.scope.jobs.length ? 0 : 1);
const bySpecificity = entries => [...entries].sort((a, b) => specificity(a) - specificity(b));
// Reuse requires a verification date: an edited answer has verifiedAt null until the
// candidate re-approves it or attaches a current quote.
const verified = entry => typeof entry?.verifiedAt === 'string' && DATE.test(entry.verifiedAt);
// Factual evidence must still be in the current sources: from the caller's sources when
// given, else from the check made when the bank was loaded. Typed answers (assertions)
// quote the candidate's own form answer and have no source to check.
function quoteLive(entry, sources) {
  if (entry?.sourceKind === 'assertion') return true;
  if (Array.isArray(sources)) return quoteInSources(entry.evidence, sources);
  return entry?.[QUOTE_LIVE] === true;
}

const scopeMatches = (entry, job) => {
  if (!entry.scope || entry.scope === 'global') return true;
  const jobs = Array.isArray(entry.scope.jobs) ? entry.scope.jobs.map(String) : [];
  const companies = Array.isArray(entry.scope.companies) ? entry.scope.companies.map(value => String(value).toLowerCase()) : [];
  return Boolean(job && (jobs.includes(String(job.id)) || companies.includes(String(job.company || '').toLowerCase())));
};

// Why an approved entry cannot replace a packet answer now, or null when it can. The
// first failing gate is the reason recorded on the packet, so it names the real blocker.
export function reuseProblem(raw, { job = null, label = null, asOf = null, sources = null } = {}) {
  if (!raw || typeof raw !== 'object') return 'not found';
  const entry = withProvenance(raw);
  if (typeof entry.answer !== 'string' || !entry.answer.trim()) return 'missing an answer';
  if (label != null && normalizeQuestion(entry.question) !== normalizeQuestion(label)) return 'question does not match';
  if (entry.status === 'needs-review' || entry.needsReview) return 'needs review';
  if (!verified(entry)) return 'not verified since it was edited';
  if (entry.sourceKind !== 'factual') return 'candidate assertion, not factual evidence';
  const today = asOf || new Date().toISOString().slice(0, 10);
  if (entry.reviewBy && String(entry.reviewBy) < today) return 'expired';
  if (isSensitiveLabel(entry.question)) return 'sensitive question';
  if (!scopeMatches(entry, job)) return 'scope does not match this role';
  if (evidenceProblem(entry.evidence)) return 'missing an exact source quote';
  if (!quoteLive(entry, sources)) return 'quote is not in the current sources';
  return null;
}

// Why an evidence list is unusable, or null when it is usable. A reusable answer
// may keep an assertion source ("candidate-answer", typed by the candidate) until
// the provenance packet, but it can never cite a writing sample or the agent's
// reviewed summary as fact.
export function evidenceProblem(evidence) {
  if (!Array.isArray(evidence) || !evidence.length) return 'an exact source quote of at least 8 characters';
  for (const item of evidence) {
    if (!item || typeof item.sourceId !== 'string' || !item.sourceId.trim()) return 'an exact source quote of at least 8 characters';
    const kind = nonFactualSource(item.sourceId);
    if (kind) return kind;
    if (typeof item.quote !== 'string' || item.quote.trim().length < 8) return 'an exact source quote of at least 8 characters';
  }
  return null;
}

export function validEvidence(evidence) {
  return evidenceProblem(evidence) === null;
}

// Reusable, candidate-approved answers. Each entry carries provenance and a
// review date; nothing is reused once it expires, and sensitive questions are
// never answered from here.
export class AnswerBank {
  constructor(workspace) { this.workspace = workspace; }

  async load() {
    return this.markLive(await this.readAnswers());
  }

  async readAnswers() {
    const raw = await this.workspace.read(ANSWER_BANK_FILE, null);
    if (raw === null) return [];
    let document;
    try { document = yaml.load(raw); } catch { throw new AnswerBankError(UNREADABLE); }
    if (!Array.isArray(document?.answers) || document.answers.some(entry =>
      !entry || typeof entry !== 'object' || Array.isArray(entry))) throw new AnswerBankError(UNREADABLE);
    // Older banks may contain incomplete records. Preserve them for export and
    // reject them at reuse time, where the remaining eligible answers still work.
    return document.answers.map(withProvenance);
  }

  // Marks each factual entry with whether its quotes are in the current shared sources,
  // so every reuse path (form fill, packets, question suppression) applies the same test.
  async markLive(answers) {
    if (!answers.length || typeof this.workspace.context !== 'function' || typeof this.workspace.load !== 'function') return answers;
    let sources = null;
    try { sources = (await this.workspace.context(await this.workspace.load())).sources; } catch { sources = null; }
    for (const entry of answers) {
      if (!entry || typeof entry !== 'object' || entry.sourceKind === 'assertion') continue;
      entry[QUOTE_LIVE] = Array.isArray(sources) ? quoteInSources(entry.evidence, sources) : false;
    }
    return answers;
  }

  async save(answers) {
    await this.mutate(() => this.writeAnswers(answers));
  }

  async writeAnswers(answers) {
    await this.workspace.write(ANSWER_BANK_FILE, yaml.dump({ version: 1, answers }, { noRefs: true, lineWidth: 120 }));
  }

  mutate(fn) {
    return this.workspace.exclusive(async () => fn(await this.readAnswers()));
  }

  async add(entry, { id } = {}) {
    const question = String(entry?.question || '').trim();
    const answer = String(entry?.answer || '').trim();
    if (!question || !answer) throw new Error('A reusable answer needs a question and an answer.');
    if (answer.length > MAX_ANSWER) throw new Error('That answer is too long to store.');
    const problem = evidenceProblem(entry.evidence);
    if (problem) throw new Error(`A reusable answer needs ${problem}.`);
    if (isSensitiveLabel(question)) throw new Error('Sensitive or legally meaningful questions cannot be stored as reusable answers.');
    const reviewedAt = entry.reviewedAt || new Date().toISOString().slice(0, 10);
    if (!DATE.test(reviewedAt)) throw new Error('Record the review date as YYYY-MM-DD.');
    const reviewBy = entry.reviewBy ? String(entry.reviewBy) : null;
    if (reviewBy && !DATE.test(reviewBy)) throw new Error('Record the expiry date as YYYY-MM-DD.');
    const sourceKind = answerSourceKind(entry.evidence);
    if (entry.sourceKind && entry.sourceKind !== sourceKind) throw new Error('An answer’s provenance follows its evidence.');
    // A content edit clears the verification until the candidate re-approves or attaches
    // a current quote; an unchanged answer keeps the date it was verified on.
    const verifiedAt = entry.verifiedAt === null ? null : DATE.test(entry.verifiedAt || '') ? entry.verifiedAt : reviewedAt;
    const scope = entry.scope === 'global' || entry.scope == null ? 'global' : {
      jobs: Array.isArray(entry.scope.jobs) ? entry.scope.jobs.map(String) : [],
      companies: Array.isArray(entry.scope.companies) ? entry.scope.companies.map(value => String(value).toLowerCase()) : [],
    };
    const normalized = normalizeQuestion(question), key = scopeKey(scope);
    const matches = item => normalizeQuestion(item.question) === normalized && scopeKey(item.scope) === key;
    const slug = normalized.replace(/[^a-z0-9]+/g, '-').slice(0, 60);
    const suffix = createHash('sha256').update(JSON.stringify([normalized, key])).digest('hex').slice(0, 16);
    const values = {
      question, answer,
      evidence: entry.evidence.map(({ sourceId, quote }) => ({ sourceId, quote })),
      sourceKind, scope, reviewedAt, reviewBy, verifiedAt,
      ...(entry.needsReview ? { needsReview: true } : {}),
      // An imported entry stays held until the candidate's review, even through an edit.
      ...(entry.status === 'needs-review' ? { status: 'needs-review' } : {}),
      ...(typeof entry.importedAt === 'string' ? { importedAt: entry.importedAt } : {}),
    };
    // One entry per (question, scope) and per id: an edit replaces itself, and a
    // different role's answer to the same question is kept beside it.
    return this.mutate(async current => {
      const record = { id: id || current.find(matches)?.id || `answer-${slug}-${suffix}`, ...values };
      const answers = current.filter(item => item.id !== record.id && !matches(item));
      answers.push(record);
      await this.writeAnswers(answers);
      return record;
    });
  }

  async remove(id) {
    return this.mutate(async answers => {
      const next = answers.filter(item => item.id !== id);
      if (next.length === answers.length) return false;
      await this.writeAnswers(next);
      return true;
    });
  }

  // A match must be unexpired, unscoped-safe and provable. Held entries and entries
  // awaiting re-verification fall through to the normal packet path or to the candidate.
  // Form fill accepts an approved assertion; packet reuse uses reuse() below, which
  // requires factual provenance and a quote still present in the shared sources.
  static match(answers, { label, job, asOf, sources } = {}) {
    const question = normalizeQuestion(label);
    if (!question || isSensitiveLabel(label)) return null;
    const today = asOf || new Date().toISOString().slice(0, 10);
    for (const raw of bySpecificity((answers || []).filter(item => item && typeof item === 'object'))) {
      const entry = withProvenance(raw);
      if (normalizeQuestion(entry?.question) !== question) continue;
      if (typeof entry.answer !== 'string' || !entry.answer.trim()) continue;
      // An imported answer whose quote is not in the current sources is held for the
      // candidate's review and never fills an application field.
      if (entry.status === 'needs-review' || entry.needsReview) continue;
      if (entry.reviewBy && String(entry.reviewBy) < today) continue;
      if (!verified(entry)) continue;
      if (!validEvidence(entry.evidence)) continue;
      if (!scopeMatches(entry, job)) continue;
      if (!quoteLive(entry, sources)) continue;
      return raw;
    }
    return null;
  }

  // The reusable answer for one packet question, with the reason when none may be
  // injected. A question with no bank entry returns no reason: nothing was proposed.
  static reuse(answers, { label, job, asOf, sources } = {}) {
    const question = normalizeQuestion(label);
    const matching = bySpecificity((answers || []).filter(entry => question && normalizeQuestion(entry?.question) === question));
    if (!matching.length) return { entry: null, reason: null };
    let reason = null;
    for (const entry of matching) {
      const problem = reuseProblem(entry, { label, job, asOf, sources });
      if (!problem) return { entry, reason: null };
      reason ||= problem;
    }
    return { entry: null, reason: reason || 'no usable answer' };
  }
}
