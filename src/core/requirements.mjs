import { newId } from './ids.mjs';
import { normalizeForQuote } from './text.mjs';

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'with',
  'from', 'as', 'is', 'are', 'be', 'been', 'will', 'can', 'must', 'have', 'has',
  'experience', 'skills', 'skill', 'ability', 'strong', 'knowledge', 'working', 'work',
  'team', 'teams', 'role', 'position', 'company', 'years', 'year', 'using', 'including',
  'preferred', 'required', 'minimum', 'plus', 'bonus', 'related', 'field', 'degree',
]);

// Keep short high-signal technical tokens like SQL, AWS, C++, Go, C#, CAD, FEA, CFD, ML, AI!
export function significantTokens(text) {
  const norm = normalizeForQuote(text).toLowerCase();
  const matches = norm.match(/[a-z0-9][a-z0-9+#./-]{1,}/g) || [];
  const out = new Set();
  for (const raw of matches) {
    const clean = raw.replace(/^[./-]+|[./-]+$/g, '');
    if (!clean || STOPWORDS.has(clean)) continue;
    if (clean.length >= 2) out.add(clean);
    if (clean.includes('-')) {
      for (const part of clean.split('-')) {
        if (part.length >= 2 && !STOPWORDS.has(part)) out.add(part);
      }
    }
  }
  return out;
}

/**
 * Deterministic display score: 1 decimal, NEVER rounding 3.96 up across the 4.0 threshold.
 */
export function displayScore(raw) {
  const clamped = Math.max(0, Math.min(5, Number(raw) || 0));
  const rounded = Math.round(clamped * 10) / 10;
  return clamped < 4.0 && rounded >= 4.0 ? 3.9 : rounded;
}

/**
 * Verifies that each requirement's claimed evidenceFactIds actually exist in permitted facts
 * AND share real topical/term grounding (prevents bogus citations like citing "Acme Corp, Analyst"
 * to claim "10 years of Kubernetes leadership").
 */
export function verifyRequirementSupport(requirement, permittedFacts = []) {
  const byId = new Map(permittedFacts.map(f => [f.id, f]));
  const reqTokens = significantTokens(requirement.text);
  const validFactIds = [];

  for (const id of requirement.evidenceFactIds || []) {
    const fact = byId.get(id);
    if (!fact) continue;
    const factText = `${fact.text} ${fact.heading?.title || ''} ${fact.heading?.org || ''} ${(fact.tags || []).join(' ')}`;
    const factTokens = significantTokens(factText);
    let overlap = 0;
    for (const tok of reqTokens) {
      if (factTokens.has(tok)) {
        overlap++;
        continue;
      }
      // Prefix stem match for >=4-char roots (machining/machined, fabrication/fabricated)
      if (tok.length >= 4) {
        const root = tok.slice(0, Math.min(tok.length - 1, 6));
        if ([...factTokens].some(ft => ft.startsWith(root))) overlap++;
      }
    }
    if (overlap >= 1 || reqTokens.size === 0) {
      validFactIds.push(id);
    }
  }

  let status = requirement.status || 'missing';
  if ((status === 'met' || status === 'partial') && validFactIds.length === 0) {
    status = 'missing';
  }
  return {
    id: requirement.id || newId('req'),
    text: String(requirement.text ?? '').trim(),
    priority: ['must-have', 'preferred', 'blocker'].includes(requirement.priority) ? requirement.priority : 'must-have',
    status: ['met', 'partial', 'missing'].includes(status) ? status : 'missing',
    evidenceFactIds: validFactIds,
    note: String(requirement.note ?? '').trim(),
  };
}

/**
 * Derives fit score, hard blockers, and recommendation deterministically from the
 * verified requirement table. Hard blockers ALWAYS cap recommendation below Apply!
 */
export function evaluateRequirements({ requirements = [], hardBlockers = [], permittedFacts = [], summary = '' }) {
  const verified = (requirements || [])
    .filter(r => r && String(r.text || '').trim())
    .map(r => verifyRequirementSupport(r, permittedFacts));

  const explicitBlockers = [
    ...(Array.isArray(hardBlockers) ? hardBlockers.map(b => String(b).trim()).filter(Boolean) : []),
    ...verified.filter(r => r.priority === 'blocker' && r.status === 'missing').map(r => r.text),
  ];
  const uniqueBlockers = [...new Set(explicitBlockers)];

  const mustHaves = verified.filter(r => r.priority === 'must-have' || r.priority === 'blocker');
  const preferred = verified.filter(r => r.priority === 'preferred');

  const weightOf = status => (status === 'met' ? 1 : status === 'partial' ? 0.5 : 0);
  const mustScore = mustHaves.length
    ? mustHaves.reduce((sum, r) => sum + weightOf(r.status), 0) / mustHaves.length
    : 0;
  const prefScore = preferred.length
    ? preferred.reduce((sum, r) => sum + weightOf(r.status), 0) / preferred.length
    : mustScore;

  const hasAnyEvidence = verified.some(r => r.evidenceFactIds.length > 0);
  const weightedRatio = verified.length ? (mustScore * 0.78 + prefScore * 0.22) : 0;
  const rawScore = hasAnyEvidence ? +(weightedRatio * 5).toFixed(3) : 0;
  const score = displayScore(rawScore);

  let recommendation = 'Skip';
  if (uniqueBlockers.length > 0) {
    recommendation = rawScore >= 3.0 ? 'Investigate' : 'Skip';
  } else if (rawScore >= 4.0 && hasAnyEvidence) {
    recommendation = 'Apply';
  } else if (rawScore >= 2.8 && hasAnyEvidence) {
    recommendation = 'Investigate';
  }

  return {
    summary: String(summary || '').trim(),
    requirements: verified,
    hardBlockers: uniqueBlockers,
    rawScore,
    score,
    recommendation,
    coverage: {
      mustHaveMet: mustHaves.filter(r => r.status === 'met').length,
      mustHaveTotal: mustHaves.length,
      preferredMet: preferred.filter(r => r.status === 'met').length,
      preferredTotal: preferred.length,
    },
  };
}

/**
 * Single unified selection/prepare policy shared by manual UI, actions, and auto-prepare.
 * Hard blockers and sub-4.0 scores ALWAYS require an explicit override reason.
 */
export function checkSelectionPolicy(job) {
  const ev = job?.evaluation;
  if (!ev) return { allowed: false, needsOverride: false, reasons: ['Evaluate this job first.'] };
  const reasons = [];
  if ((ev.hardBlockers || []).length > 0) {
    reasons.push(`Hard blocker(s): ${ev.hardBlockers.join('; ')}`);
  }
  if ((ev.rawScore ?? ev.score ?? 0) < 4.0) {
    reasons.push(`Fit score is ${ev.score}/5 (below 4.0/5).`);
  }
  if (ev.recommendation !== 'Apply' && reasons.length === 0) {
    reasons.push(`Recommendation is ${ev.recommendation}.`);
  }
  if (reasons.length === 0) return { allowed: true, needsOverride: false, reasons: [] };
  const hasOverride = Boolean(String(job?.overrideReason ?? '').trim());
  return { allowed: hasOverride, needsOverride: !hasOverride, reasons };
}

/**
 * Ranks candidate facts against a job's verified requirements for Stage 1 tailoring.
 * Distinguishes Experience/Project accomplishments from bare Skills lists so a skill
 * keyword in Skills never masks a concrete accomplishment!
 */
export function rankFactsForJob(facts = [], requirements = [], jobText = '') {
  const reqTokens = new Map();
  for (const req of requirements || []) {
    const weight = req.priority === 'blocker' ? 4 : req.priority === 'must-have' ? 3 : 1.5;
    for (const tok of significantTokens(req.text)) {
      reqTokens.set(tok, Math.max(reqTokens.get(tok) || 0, weight));
    }
  }
  for (const tok of significantTokens(jobText)) {
    if (!reqTokens.has(tok)) reqTokens.set(tok, 0.5);
  }

  return (facts || []).map(fact => {
    const tokens = significantTokens(`${fact.text} ${fact.heading?.title || ''} ${fact.heading?.org || ''} ${(fact.tags || []).join(' ')}`);
    const matchedTerms = [];
    let score = 0;
    for (const [tok, weight] of reqTokens) {
      if (tokens.has(tok)) {
        matchedTerms.push(tok);
        score += weight;
      } else if (tok.length >= 4) {
        const root = tok.slice(0, Math.min(tok.length - 1, 6));
        if ([...tokens].some(ft => ft.startsWith(root))) {
          matchedTerms.push(tok);
          score += weight * 0.8;
        }
      }
    }
    // Bonus for quantified results and accomplishments (not just Skills lines)
    if ((fact.metrics || []).length > 0 && fact.section !== 'Skills') score += 1.2;
    if (fact.section === 'Certifications' && matchedTerms.length > 0) score += 2.5;
    return { fact, score: +score.toFixed(2), matchedTerms: [...new Set(matchedTerms)] };
  }).sort((a, b) => b.score - a.score);
}
