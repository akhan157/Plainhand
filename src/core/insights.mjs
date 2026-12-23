import { newId, now } from './ids.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Records an immutable submission snapshot so Insights always knows what exact
 * packet, fit score, page count, and source board produced each outcome.
 */
export function recordSubmission(state, job, { at = now(), source = 'user-confirmed' } = {}) {
  const snapshot = {
    id: newId('sub'),
    jobId: job.id,
    postingKey: job.postingKey,
    company: job.company,
    title: job.title,
    sourceBoard: job.sourceBoard || 'manual',
    submittedAt: at,
    source,
    reverted: false,
    revertedAt: null,
    fitScore: job.evaluation?.score ?? null,
    recommendation: job.evaluation?.recommendation ?? null,
    hardBlockersCount: (job.evaluation?.hardBlockers || []).length,
    documentHash: job.approval?.documentHash || job.document?.documentHash || null,
    pdfHash: job.approval?.pdfHash || job.artifacts?.pdfHash || null,
    coverPdfHash: job.approval?.coverPdfHash || job.artifacts?.coverPdfHash || null,
    pageCount: job.artifacts?.pageCount || 1,
    usedFactCount: (job.usedFactIds || []).length,
    outcome: 'pending', // 'pending' | 'responded' | 'interview' | 'offer' | 'rejected'
    outcomeAt: null,
  };
  job.status = 'Applied';
  job.submittedAt = at;
  job.submissionId = snapshot.id;
  state.outcomes = [snapshot, ...(state.outcomes || [])];
  return snapshot;
}

/**
 * Cleanly reverses an accidental submission confirmation so Insights never counts
 * a reverted application as submitted or pending.
 */
export function revertSubmission(state, job, { at = now() } = {}) {
  const snap = (state.outcomes || []).find(o => o.id === job.submissionId && !o.reverted)
    || (state.outcomes || []).find(o => o.jobId === job.id && !o.reverted);
  if (snap) {
    snap.reverted = true;
    snap.revertedAt = at;
  }
  job.submittedAt = null;
  job.submissionId = null;
  job.status = job.approval ? 'Ready' : job.document ? 'Draft' : job.evaluation ? 'Evaluated' : 'Inbox';
  return snap || null;
}

export function updateOutcome(state, job, outcome, { at = now() } = {}) {
  const valid = new Set(['pending', 'responded', 'interview', 'offer', 'rejected']);
  if (!valid.has(outcome)) throw new Error(`Invalid outcome: ${outcome}`);
  const snap = (state.outcomes || []).find(o => o.id === job.submissionId && !o.reverted);
  if (!snap) throw new Error('Confirm submission before recording an outcome.');
  snap.outcome = outcome;
  snap.outcomeAt = at;
  const statusMap = { pending: 'Applied', responded: 'Responded', interview: 'Interview', offer: 'Offer', rejected: 'Rejected' };
  job.status = statusMap[outcome];
  return snap;
}

/**
 * Honest, silence-adjusted Insights:
 * - Excludes reverted submissions completely.
 * - Leads with real interview rate INCLUDING silence past `silenceWindowDays`
 *   (e.g., 3 interviews / 100 settled = 3%, NOT 3 / 6 = 50%!).
 */
export function computeInsights(state, { nowMs = Date.now(), silenceWindowDays = state?.settings?.silenceWindowDays || 21 } = {}) {
  const active = (state.outcomes || []).filter(o => !o.reverted);
  const windowMs = silenceWindowDays * DAY_MS;

  let interviews = 0;
  let offers = 0;
  let responded = 0;
  let rejected = 0;
  let silent = 0;
  let waiting = 0;

  for (const item of active) {
    if (item.outcome === 'offer') { offers++; interviews++; responded++; }
    else if (item.outcome === 'interview') { interviews++; responded++; }
    else if (item.outcome === 'responded') { responded++; }
    else if (item.outcome === 'rejected') { rejected++; }
    else {
      const age = nowMs - Date.parse(item.submittedAt || 0);
      if (Number.isFinite(age) && age >= windowMs) silent++;
      else waiting++;
    }
  }

  const settled = responded + rejected + silent;
  const observedOnly = responded + rejected;
  const pct = (num, den) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);

  const byScoreBand = [
    { label: '4.0–5.0 (Strong fit)', min: 4.0, max: 5.01 },
    { label: '3.0–3.9 (Moderate)', min: 3.0, max: 4.0 },
    { label: '< 3.0 (Weak)', min: 0, max: 3.0 },
  ].map(band => {
    const rows = active.filter(r => typeof r.fitScore === 'number' && r.fitScore >= band.min && r.fitScore < band.max);
    const bandInterviews = rows.filter(r => r.outcome === 'interview' || r.outcome === 'offer').length;
    return { label: band.label, applied: rows.length, interviews: bandInterviews, interviewRatePct: pct(bandInterviews, rows.length) };
  });

  return {
    totalSubmitted: active.length,
    settled,
    waiting,
    silent,
    responded,
    interviews,
    offers,
    rejected,
    silenceWindowDays,
    // Headline rates include silence past the window so numbers are never artificially inflated!
    interviewRatePct: pct(interviews, settled || active.length),
    responseRatePct: pct(responded, settled || active.length),
    observedOnlyInterviewRatePct: pct(interviews, observedOnly),
    byScoreBand,
  };
}
