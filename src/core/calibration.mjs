import { normalizeForQuote } from './text.mjs';

const VERB_TIERS = [
  ['assisted', 'helped', 'supported', 'contributed', 'participated', 'shadowed', 'observed', 'learned'],
  ['built', 'wrote', 'designed', 'redesigned', 'developed', 'ran', 'tested', 'created', 'implemented', 'analyzed', 'coordinated', 'organized', 'presented', 'fixed', 'machined', 'fabricated', 'modeled'],
  ['led', 'owned', 'managed', 'directed', 'headed', 'spearheaded', 'drove', 'oversaw', 'architected', 'founded', 'supervised'],
];

const LEVEL_TIERS = [
  ['learning', 'familiar', 'exposure', 'basic', 'introductory', 'beginner', 'coursework'],
  ['comfortable', 'proficient', 'experienced', 'skilled'],
  ['expert', 'advanced', 'mastery', 'extensive', 'authority'],
];

const HEDGE = /(?:about|around|approximately|approx\.?|roughly|nearly|almost|~)\s*\$?\s*$/i;
const EMPLOYER_FRAME = /\b(?:your|the (?:company|team|role|posting|job|organization|unit|plant))\b/i;
const CANDIDATE_SUBJECT = /\b(?:i|we|my|our|me)\b/i;

export function numberOccurrences(text) {
  const value = String(text ?? '');
  return [...value.matchAll(/(?:(\p{Sc}|\bUSD)\s*)?(\d(?:\d|,(?=\d))*(?:\.\d+)?)(?:\s*(%|percent\b|per cent\b|dollars?\b|USD\b))?/giu)]
    .map(match => {
      const [raw, prefix, digits, suffix] = match;
      const num = digits.replace(/,/g, '');
      const percent = /^(?:%|per\s*cent)$/i.test(suffix || '');
      const currency = prefix?.toUpperCase() === 'USD' || (!prefix && suffix && !percent) ? '$' : prefix || '';
      return { raw, value: num + (percent ? '%' : ''), token: currency + num + (percent ? '%' : ''), index: match.index };
    });
}

function tierOf(text, tiers) {
  const words = new Set((normalizeForQuote(text).toLowerCase().match(/[a-z]+/g) || []));
  let best = -1;
  tiers.forEach((list, idx) => {
    if (list.some(w => words.has(w))) best = idx;
  });
  return best;
}

function isEmployerAttributed(text, occurrence, postingTokens) {
  if (!postingTokens.has(occurrence.token)) return false;
  const before = text.slice(Math.max(0, occurrence.index - 55), occurrence.index);
  const clause = before.split(/[.!?;,\n]/).at(-1) || '';
  return EMPLOYER_FRAME.test(clause) && !CANDIDATE_SUBJECT.test(clause);
}

/**
 * Honest, deterministic calibration of a single claim against its cited evidence and
 * all permitted candidate sources. NEVER hardcodes 'balanced' over a stretch!
 */
export function calibrateClaim({ text, evidenceQuotes = [], permittedSourceText = '', jobText = '' }) {
  const claim = String(text ?? '').trim();
  if (!claim) return { rating: 'balanced', signals: [], reason: '' };

  const sourceTokens = new Set(numberOccurrences(permittedSourceText).map(o => o.token));
  const postingTokens = new Set(numberOccurrences(jobText).map(o => o.token));
  const evidenceText = (evidenceQuotes || []).join('\n');
  const evidenceNums = numberOccurrences(evidenceText);

  const signals = [];
  for (const occ of numberOccurrences(claim)) {
    if (/^(?:19|20)\d{2}$/.test(occ.value) && sourceTokens.has(occ.token)) continue;
    if (sourceTokens.has(occ.token) || isEmployerAttributed(claim, occ, postingTokens)) continue;
    const unit = occ.token.replace(/[0-9.]/g, '');
    const near = evidenceNums.find(item =>
      item.token.replace(/[0-9.]/g, '') === unit &&
      Number.parseFloat(item.value) > 0 &&
      Math.abs(Number.parseFloat(occ.value) - Number.parseFloat(item.value)) / Number.parseFloat(item.value) <= 0.25
    );
    if (near) {
      const hedged = HEDGE.test(claim.slice(Math.max(0, occ.index - 24), occ.index));
      signals.push({
        rating: 'stretched',
        code: hedged ? 'number-rounded-stated' : 'number-rounded',
        detail: `${occ.token} rounds source figure ${near.token}${hedged ? ' (hedged)' : ''}.`,
      });
    } else {
      signals.push({
        rating: 'unsupported',
        code: 'number-not-in-sources',
        detail: `${occ.token} does not appear in any permitted candidate source.`,
      });
    }
  }

  if (evidenceText.trim()) {
    const vClaim = tierOf(claim, VERB_TIERS);
    const vEv = tierOf(evidenceText, VERB_TIERS);
    if (vClaim > vEv && vEv >= 0) {
      const strongVerb = VERB_TIERS[vClaim].find(w => new RegExp(`\\b${w}\\b`, 'i').test(claim));
      signals.push({
        rating: 'stretched',
        code: 'ownership-raised',
        detail: `"${strongVerb}" claims higher ownership than the source wording.`,
      });
    }
    const lClaim = tierOf(claim, LEVEL_TIERS);
    const lEv = tierOf(evidenceText, LEVEL_TIERS);
    if (lClaim > lEv && lEv >= 0) {
      signals.push({
        rating: 'stretched',
        code: 'level-raised',
        detail: 'Claims a higher skill proficiency level than the source wording.',
      });
    }
  }

  if (signals.some(s => s.rating === 'unsupported')) {
    return {
      rating: 'unsupported',
      signals: signals.map(s => s.code),
      reason: signals.find(s => s.rating === 'unsupported').detail,
    };
  }
  if (signals.some(s => s.rating === 'stretched')) {
    return {
      rating: 'stretched',
      signals: signals.map(s => s.code),
      reason: signals.find(s => s.rating === 'stretched').detail,
    };
  }
  return { rating: 'balanced', signals: [], reason: '' };
}
