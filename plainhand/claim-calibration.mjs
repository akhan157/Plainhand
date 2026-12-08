// Claim calibration: is each application claim as strong as the candidate's evidence,
// no stronger and no weaker? Every resume entry, answer and cover-letter claim is rated
//   undersold   - says less than the evidence supports (drops a result, number or ownership)
//   balanced    - same strength as the evidence; reframing and emphasis are fine
//   stretched   - stronger verb, scope, level or number than the evidence
//   unsupported - nothing in the sources backs it
// Ratings come from the reviewer model when it gives them, checked against rule-based
// signals that can't be argued with (a number no source contains, "led" from "helped").
// The candidate's line (claim-line.mjs) then marks stretches they chose to keep.
import { applyLine, calibrationFor, KINDS } from './claim-line.mjs';
import { nonFactualSource } from './store.mjs';

export const RATINGS = ['undersold', 'balanced', 'stretched', 'unsupported'];
const SEVERITY = { undersold: -1, balanced: 0, stretched: 1, unsupported: 2 };

// Ownership verbs by strength; a claim may reword within a tier but not climb one.
const VERB_TIERS = [
  ['assisted', 'helped', 'supported', 'contributed', 'participated', 'shadowed', 'observed', 'learned'],
  ['built', 'wrote', 'designed', 'redesigned', 'developed', 'ran', 'tested', 'created', 'implemented', 'analyzed', 'coordinated', 'organized', 'presented', 'fixed', 'machined', 'held'],
  ['led', 'owned', 'managed', 'directed', 'headed', 'spearheaded', 'drove', 'oversaw', 'architected', 'founded', 'supervised'],
];
const LEVEL_TIERS = [
  ['learning', 'familiar', 'exposure', 'basic', 'introductory', 'beginner', 'coursework'],
  ['comfortable', 'proficient', 'experienced', 'skilled'],
  ['expert', 'advanced', 'mastery', 'extensive', 'authority'],
];

const lower = text => String(text || '').toLowerCase();
const tierOf = (text, tiers) => {
  const words = new Set(lower(text).match(/[a-z]+/g) || []);
  let tier = -1;
  tiers.forEach((list, i) => { if (list.some(w => words.has(w))) tier = i; });
  return tier;
};
// Numbers as written ("18%", "$2,000", "40", "7075"), normalized; years are dates, not results.
// Each occurrence is kept with its position, because whose number it is depends on
// where it sits, not only on its value.
// A ratio such as "1:many", "3:1" or "many:1" names a shape, never a quantity the
// candidate achieved, so its digits are not numbers to ground.
const RATIO_AFTER = /^:[\p{L}\d]/u;
const RATIO_BEFORE = /[\p{L}\d]:$/u;
export function numberOccurrences(text) {
  const value = String(text || '');
  return [...value.matchAll(/(?:(\p{Sc}|\bUSD)\s*)?(\d(?:\d|,(?=\d))*(?:\.\d+)?)(?:\s*(%|percent\b|per cent\b|dollars?\b|USD\b))?/giu)]
    .filter(match => !RATIO_AFTER.test(value.slice(match.index + match[0].length, match.index + match[0].length + 2)) && !RATIO_BEFORE.test(value.slice(Math.max(0, match.index - 2), match.index)))
    .map(match => {
      const [raw, prefix, digits, suffix] = match;
      const value = digits.replace(/,/g, '');
      const percent = /^(?:%|per\s*cent)$/i.test(suffix || '');
      const currency = prefix?.toUpperCase() === 'USD' || (!prefix && suffix && !percent) ? '$' : prefix || '';
      return { raw, value: value + (percent ? '%' : ''), token: currency + value + (percent ? '%' : ''), index: match.index };
    });
}
export function numbersIn(text) {
  return [...new Set(numberOccurrences(text).map(occurrence => occurrence.value))];
}
const isYear = n => /^(19|20)\d\d$/.test(n);
export function unitNumbersIn(text) {
  return [...new Set(numberOccurrences(text).map(occurrence => occurrence.token))];
}
// Only the candidate's factual sources can support a number: writing samples record
// how they write and the reviewed understanding is the agent's own summary.
export const factualSources = sources => (Array.isArray(sources) ? sources : []).filter(source => source && source.id !== 'job-posting' && !nonFactualSource(source.id));
// A deterministic unsupported finding (a number no factual source states) must be
// resolved before approval; it is never only advice.
export const BLOCKING_SIGNALS = ['number-not-in-sources'];
// A claim the candidate explicitly kept after reading the flag (a fact-check override,
// recorded with its time and the flagged issues) no longer blocks; it stays unsupported
// in the calibration, so it is still shown, never hidden.
export const blockingFindings = calibration => (calibration?.claims || []).filter(claim => claim.rating === 'unsupported' && !claim.factCheckOverridden && (claim.signals || []).some(code => BLOCKING_SIGNALS.includes(code)));
// Marks the claims that block today as kept by the candidate's fact-check override.
export function overrideBlocking(calibration) {
  if (!calibration?.claims) return calibration;
  const ids = new Set(blockingFindings(calibration).map(claim => claim.id));
  return { ...calibration, claims: calibration.claims.map(claim => ids.has(claim.id) ? { ...claim, factCheckOverridden: true } : claim) };
}
// "about 20%", "nearly $2,000", "~40": rounding the reader is told about.
const HEDGE = /(?:about|around|approximately|approx\.?|roughly|nearly|almost|close to|~)\s*\$?\s*$/i;
// Stock phrasing hiring managers name as a sign of generic, AI-written applications.
export const GENERIC_PHRASES = ['results-driven', 'results-oriented', 'proven track record', 'track record of success', 'passionate about', 'team player', 'detail-oriented', 'self-starter', 'go-getter', 'synergy', 'dynamic', 'spearheaded', 'leveraged', 'hard-working', 'hardworking', 'think outside the box', 'fast-paced environment', 'best-in-class', 'cutting-edge', 'excellent communication skills', 'strong work ethic', 'i am writing to express my interest', 'thrilled to', 'delve', 'tapestry', 'wealth of experience', 'unique blend', 'seamlessly'];
export function genericPhrases(text) {
  const lowerText = String(text || '').toLowerCase();
  return GENERIC_PHRASES.filter(p => new RegExp(`(^|[^a-z])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(lowerText));
}

// Whose number is it? A posting number may be repeated only where the employer is
// that number's subject: "your 28-bed unit", "the position's 12-hour shifts",
// "your company operates in 28 countries". A number in an explicit application-
// intent sentence is about the role too ("I am applying to lead your 25
// engineers"). Anywhere else it is the candidate's claim, even with no "I" in
// front of it: "Led your 25 engineers", "Managed your team of 25", "My experience
// includes leading your 25 engineers", "We currently manage your team of 25".
const EMPLOYER_NOUN = '(?:your|yours|the (?:role|position|posting|job|team|unit|department|store|program|programme|organization|organisation|company))';
const EMPLOYER_REF = new RegExp(`\\b${EMPLOYER_NOUN}(?:['\u2019]s)?\\b`, 'gi');
const EMPLOYER_START = new RegExp(`^\\s*(?:(?:at|for|in|with|across|inside|within|joining)\\s+)?${EMPLOYER_NOUN}\\b`, 'i');
const INTENT = /\b(?:applying|application for|writing to apply|hope to|hoping to|excited to|would like to|would love to|want to|keen to|eager to|interested in|looking to)\b/gi;
const CANDIDATE_SUBJECT = /\b(?:i|we|my|our|me)\b/i;
// Past and present accomplishment verbs. A present-tense role verb after "applying
// to" is stripped below, so "I am applying to lead your 25 engineers" stays a role
// fact while "We currently manage your team of 25" does not.
const CLAIM_VERB = /\b(?:led|lead|leads|leading|manag(?:e|es|ed|ing)|build|builds|built|building|ran|run|runs|running|own|owns|owned|owning|direct|directs|directed|directing|head|heads|headed|heading|design|designs|designed|designing|develop|develops|developed|developing|increase|increases|increased|increasing|reduce|reduces|reduced|reducing|cut|cuts|cutting|grow|grows|grew|growing|save|saves|saved|saving|deliver|delivers|delivered|delivering|achiev(?:e|es|ed|ing)|driv(?:e|es|ing)|drove|driven|oversee|oversees|oversaw|overseen|overseeing|supervis(?:e|es|ed|ing)|found|founded|founding|launch(?:es|ed|ing)?|negoti(?:ate|ates|ated|ating)|train(?:s|ed|ing)?|hir(?:e|es|ed|ing)|mentor(?:s|ed|ing)?|coordinat(?:e|es|ed|ing)|creat(?:e|es|ed|ing)|implement(?:s|ed|ing)?|analy(?:ze|zes|zed|zing|se|ses|sed|sing)|test(?:s|ed|ing)?|maintain(?:s|ed|ing)?|support(?:s|ed|ing)?)\b/i;
const MEASURE = /\b(?:by|from)\s*$/i;
// A clause boundary is sentence punctuation, a newline, or a comma that is not
// inside a number ("2,000").
const CLAUSE_BOUNDARY = /(?<!\d)[.;!?,\n](?!\d)/g;
function clauseBefore(text, index) {
  let start = 0;
  for (const match of text.matchAll(CLAUSE_BOUNDARY)) { if (match.index < index) start = match.index + 1; else break; }
  return text.slice(start, index);
}
// The clause after the number, starting after its digits and ending at the next number, so a terminator right after
// it ends the clause. A comma before a relative clause ("25 engineers, whom I
// managed") does not end it. A fresh regex keeps the shared one's state untouched.
function clauseAfter(text, index, length = 0) {
  // Ownership words belong to the nearest number, so the clause also ends at the next one.
  let rest = text.slice(index + length);
  const next = rest.search(/\$?\d/);
  if (next >= 0) rest = rest.slice(0, next);
  for (const match of rest.matchAll(new RegExp(CLAUSE_BOUNDARY.source, 'g'))) {
    if (match.index === 0) return '';
    if (rest[match.index] === ',' && /^\s*(?:whom|who|which|whose|that)\b/i.test(rest.slice(match.index + 1))) continue;
    return rest.slice(0, match.index);
  }
  return rest;
}
// Ownership after the number makes it the candidate's: "the 25 engineers I managed",
// "reports to me", "grew under my leadership", "is my current team". Interest or
// intent is not ownership: "appeals to me", "the team I want to lead", "i.e.".
const OWNERSHIP_VERB = '(?:led|lead|manag(?:e|ed|ing)|built|build|ran|run|own(?:ed)?|oversaw|oversee|direct(?:ed)?|head(?:ed)?|grew|grow(?:ing)?|scal(?:ed)?|hir(?:ed)?|mentor(?:ed)?|supervis(?:ed)?|coach(?:ed)?|inherit(?:ed)?|launch(?:ed)?)';
const CANDIDATE_AFTER = new RegExp(
  `\\b(?:i|we)\\s+(?:['’]?(?:ve|d|m|ll)\\s+)?(?:have\\s+|had\\s+)?${OWNERSHIP_VERB}\\b`
  + '|\\b(?:report(?:s|ed|ing)?|answer(?:s|ed|ing)?|work(?:s|ed|ing)?|belong(?:s|ed)?)\\s+(?:to|for|under|into)\\s+(?:me|us|my|our)\\b'
  + '|\\b(?:under|by)\\s+(?:me|us|my\\s+(?:leadership|direction|management|guidance|supervision|charge))\\b'
  + '|\\b(?:is|are|was|were)\\s+(?:my|our)\\b(?:\\s+\\w+){0,2}\\s+(?:team|org|organization|department|group|reports?|people|staff)\\b', 'i');
function lastEmployerRef(tail) {
  let last = null;
  for (const match of tail.matchAll(EMPLOYER_REF)) last = match;
  return last;
}
// The employer starts the clause and no candidate subject or accomplishment governs it.
function employerFactFrame(tail) {
  return EMPLOYER_START.test(tail) && !CANDIDATE_SUBJECT.test(tail) && !CLAIM_VERB.test(tail);
}
// An application-intent frame: the role verb after the intent is not a claim about
// the candidate's history.
function intentFrame(tail) {
  const intents = [...tail.matchAll(INTENT)];
  const match = intents.at(-1);
  if (!match) return false;
  let rest = tail.slice(match.index + match[0].length);
  rest = /\bto\s*$/i.test(match[0]) ? rest.replace(/^\s+[A-Za-z][A-Za-z'\u2019-]*\b/, '') : rest.replace(/^\s+to\s+[A-Za-z][A-Za-z'\u2019-]*\b/i, '');
  return !CANDIDATE_SUBJECT.test(rest) && !CLAIM_VERB.test(rest) && !MEASURE.test(rest);
}
// A sentence that reports what the posting says ("The posting names Chicago as an
// office and expects at least 50% of each month there"): a posting speaks, and no
// "I", "my" or accomplishment verb makes the number the candidate's own.
const POSTING_SPEAKS = /\b(?:expects?|requires?|requiring|asks?|calls? for|needs?|wants?|offers?|lists?|names?|states?|says?|describes?|seeks?|prefers?|specif(?:y|ies)|mentions?|notes?)\b/i;
const POSTING_SUBJECT = /\b(?:the (?:posting|job description|listing|role|position|team|company|employer|office|job)|this (?:role|position|team|job)|your (?:posting|team|company|office|role)|they)\b/i;
function postingDescribes(text, occurrence) {
  const sentence = sentenceAt(text, occurrence.index);
  if (CANDIDATE_SUBJECT.test(sentence) || CLAIM_VERB.test(sentence)) return false;
  if (CANDIDATE_AFTER.test(clauseAfter(text, occurrence.index, occurrence.raw.length))) return false;
  return POSTING_SUBJECT.test(sentence) && POSTING_SPEAKS.test(sentence);
}
function employerAttributed(text, occurrence, postingNumbers) {
  if (!postingNumbers.has(occurrence.token)) return false;
  if (postingDescribes(text, occurrence)) return true;
  const tail = clauseBefore(text, occurrence.index);
  const ref = lastEmployerRef(tail);
  if (!ref) return false;
  const between = tail.slice(ref.index + ref[0].length);
  if ((between.match(/[A-Za-z0-9'\u2019.-]+/g) || []).length > 3) return false;
  if (CANDIDATE_AFTER.test(clauseAfter(text, occurrence.index, occurrence.raw.length))) return false;
  return employerFactFrame(tail) || intentFrame(tail);
}

// Rule-based signals for one claim against its own evidence quotes and all source text.
export function claimSignals(text, quotes, sourceText, jobText = '') {
  const evidence = quotes.join('\n');
  const signals = [];
  const sourceUnits = new Set(unitNumbersIn(sourceText));
  const postingNumbers = new Set(unitNumbersIn(jobText));
  // A number near one in the claim's own evidence is rounding (stretched); otherwise invented.
  const evidenceNumbers = numberOccurrences(evidence);
  const checked = new Set();
  for (const occurrence of numberOccurrences(text)) {
    const { token, value, index } = occurrence;
    if (sourceUnits.has(token) || employerAttributed(text, occurrence, postingNumbers) || checked.has(token)) continue;
    checked.add(token);
    const unit = token.replace(/[0-9.]/g, '');
    const near = evidenceNumbers.find(item => item.token.replace(/[0-9.]/g, '') === unit
      && Number.parseFloat(item.value) > 0 && Math.abs(Number.parseFloat(value) - Number.parseFloat(item.value)) / Number.parseFloat(item.value) <= 0.25);
    const stated = near && HEDGE.test(text.slice(Math.max(0, index - 24), index));
    signals.push(near
      ? { rating: 'stretched', code: stated ? 'number-rounded-stated' : 'number-rounded', detail: `${token} rounds the evidence's ${near.token}${stated ? ' and is marked as rounding' : ' without saying so'}` }
      : { rating: 'unsupported', code: 'number-not-in-sources', detail: `${token} is not in any factual source${unit && sourceUnits.has(value.replace(/%$/, '')) ? ' (the sources state the number without that unit)' : ''}` });
  }
  if (quotes.length) {
    const claimNumbers = new Set(numbersIn(text));
    const dropped = numbersIn(evidence).filter(n => !isYear(n) && !claimNumbers.has(n));
    if (dropped.length && !claimNumbers.size) signals.push({ rating: 'undersold', code: 'result-dropped', detail: `the evidence gives ${dropped.join(', ')}; the claim leaves it out` });
    const verbClaim = tierOf(text, VERB_TIERS), verbEvidence = tierOf(evidence, VERB_TIERS);
    if (verbClaim > verbEvidence && verbEvidence >= 0) signals.push({ rating: 'stretched', code: 'ownership-raised', detail: `"${VERB_TIERS[verbClaim].find(w => lower(text).match(new RegExp(`\\b${w}\\b`)))}" is stronger than the evidence` });
    if (verbClaim >= 0 && verbClaim < verbEvidence) signals.push({ rating: 'undersold', code: 'ownership-lowered', detail: 'the evidence shows more ownership than the claim' });
    const levelClaim = tierOf(text, LEVEL_TIERS), levelEvidence = tierOf(evidence, LEVEL_TIERS);
    if (levelClaim > levelEvidence && levelEvidence >= 0) signals.push({ rating: 'stretched', code: 'level-raised', detail: 'claims a higher skill level than the evidence' });
  }
  return signals;
}

const claimsOf = packet => [
  ...(packet.resume || []).map((item, i) => ({ id: `resume:${i}`, part: 'resume', label: item.section || 'Resume', text: item.text, quotes: (item.evidence || []).map(e => e.quote) })),
  ...(packet.answers || []).map((item, i) => ({ id: `answer:${i}`, part: 'answer', label: item.question || 'Answer', text: item.answer, quotes: (item.evidence || []).map(e => e.quote) })),
];

// The reviewer's ratings are matched to claims by id ("resume:0", "answer:2") or exact text;
// cover-letter ratings arrive as their own claims.
export function gradePacket(packet, sources, modelRatings = [], line = null, { jobText = '' } = {}) {
  const sourceText = factualSources(sources).map(s => s.text).join('\n');
  const clip = value => typeof value === 'string' ? value.slice(0, 1000) : '';
  const rated = Array.isArray(modelRatings) ? modelRatings.slice(0, 200).filter(r => r && RATINGS.includes(r.rating)).map(r => ({ id: clip(r.id), claim: clip(r.claim), rating: r.rating, kind: KINDS.includes(r.kind) ? r.kind : 'other', reason: clip(r.reason), suggestion: clip(r.suggestion) })) : [];
  const claims = claimsOf(packet).map(claim => ({ ...claim, quotes: claim.quotes.filter(quote => typeof quote === 'string' && sourceText.includes(quote)) }));
  const fromModel = claim => rated.find(r => r.id === claim.id) || rated.find(r => typeof r.claim === 'string' && r.claim.trim() === String(claim.text).trim());
  for (const r of rated) if (/^cover/i.test(String(r.id || '')) && r.claim.trim() && lower(packet.coverLetter).includes(lower(r.claim).trim()))
    claims.push({ id: `cover:${claims.filter(c => c.part === 'cover').length}`, part: 'cover', label: 'Cover letter', text: r.claim, quotes: [] });
  // Numbers in the cover letter are checked even when the reviewer rates nothing there.
  // Each occurrence is judged where it sits: one employer fact does not exempt a
  // second, candidate-owned use of the same number.
  const sourceUnits = new Set(unitNumbersIn(sourceText)), postingNumbers = new Set(unitNumbersIn(jobText));
  for (const occurrence of numberOccurrences(packet.coverLetter)) {
    if (sourceUnits.has(occurrence.token) || employerAttributed(packet.coverLetter, occurrence, postingNumbers)) continue;
    const text = sentenceAt(packet.coverLetter, occurrence.index);
    if (claims.some(claim => claim.part === 'cover' && claim.text === text)) continue;
    claims.push({ id: `cover:${claims.filter(c => c.part === 'cover').length}`, part: 'cover', label: 'Cover letter', text, quotes: [] });
  }

  const results = claims.map(claim => {
    const model = fromModel(claim);
    const signals = claimSignals(claim.text, claim.quotes, sourceText, jobText);
    // Inflation signals always count. Undersell signals count only without a model rating:
    // a skills list or a short answer may rightly leave a number out, which takes judgment.
    const candidates = [model?.rating || 'balanced', ...signals.filter(s => s.rating !== 'undersold' || !model).map(s => s.rating)];
    // The most inflated rating wins; undersold only stands when nothing points the other way.
    const worst = candidates.reduce((a, b) => (SEVERITY[b] > SEVERITY[a] ? b : a), 'balanced');
    let rating = worst !== 'balanced' ? worst : candidates.includes('undersold') ? 'undersold' : 'balanced';
    // Titles, employers, dates, degrees and level are checked by employers: no stretch.
    const verifiable = rating === 'stretched' && model?.kind === 'verifiable' && !signals.some(s => s.rating === 'stretched');
    if (verifiable) rating = 'unsupported';
    return { id: claim.id, part: claim.part, kind: model?.kind || 'other', label: claim.label, text: claim.text, rating, generic: genericPhrases(claim.text), reason: verifiable ? `Titles, employers, dates and degrees must be exact. ${String(model.reason || '')}`.trim() : model?.rating === rating ? String(model.reason || '') : (signals.find(s => s.rating === rating)?.detail || String(model?.reason || '')),
      suggestion: model?.rating === rating && typeof model.suggestion === 'string' ? model.suggestion : '', signals: signals.map(s => s.code), source: model ? (signals.length ? 'model+rules' : 'model') : 'rules' };
  });
  return applyLine({ claims: results, modelRated: rated.length > 0, letterGeneric: genericPhrases(packet.coverLetter) }, line, summarize);
}

export function currentCalibration(state, job) {
  return calibrationFor(state, job, summarize);
}

function sentenceAt(text, index) {
  const value = String(text);
  const before = value.slice(0, index);
  const start = Math.max(before.lastIndexOf('.'), before.lastIndexOf('!'), before.lastIndexOf('?')) + 1;
  const endInSentence = value.slice(index).search(/[.!?]/);
  const end = endInSentence < 0 ? value.length : index + endInSentence + 1;
  return value.slice(start, end).trim() || value;
}

// The band counts only claims outside the candidate's line; unsupported always counts.
export function summarize(results) {
  const count = rating => results.filter(r => r.rating === rating).length;
  const outside = rating => results.filter(r => r.rating === rating && !r.withinLine).length;
  const counts = { ...Object.fromEntries(RATINGS.map(r => [r, count(r)])), withinLine: results.filter(r => r.withinLine).length, generic: results.filter(r => r.generic?.length).length };
  const total = results.length || 1;
  const inflated = counts.unsupported > 0 || (outside('stretched') / total) >= 0.15;
  const modest = (outside('undersold') / total) >= 0.3;
  const band = inflated && modest ? 'mixed' : inflated ? 'inflated' : modest ? 'undersold' : 'balanced';
  return { counts, total: results.length, balancedShare: results.length ? Math.round(counts.balanced / results.length * 100) / 100 : null, band };
}
