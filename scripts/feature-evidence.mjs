// Reconcile automated, CI-only and live checks for exactly one release run.
import { JOURNEYS } from '../benchmarks/lib/release-journeys.mjs';

const sources = {
  'ci:clean-machine-journey:macOS': 'clean-install',
  'ci:clean-machine-journey:Windows': 'clean-install',
  'ci:installer-check:windows': 'clean-install',
  'ci:test:cloud': 'product-tests',
  'ci:apple:browser': 'apple',
};

export function featureEvidence(report, jobs, sha) {
  const candidate = report?.versions?.candidate;
  if (!candidate || candidate.archived !== sha || candidate.head !== sha || candidate.dirty !== false ||
      !Array.isArray(report.journeys) || report.journeys.length !== JOURNEYS.length ||
      !Array.isArray(report.extraFailures) || report.extraFailures.length || !['pass', 'unverified'].includes(report.status)) {
    return { blocked: true, rows: [], reason: 'Missing, stale, partial or failed benchmark evidence.' };
  }
  const rows = JOURNEYS.map(({ id, title, requirements }) => {
    const actual = report.journeys.find(j => j.id === id);
    const missing = [], live = [];
    for (const requirement of requirements) {
      const recorded = actual?.requirements?.find(r => r.text === requirement.text);
      for (const check of requirement.checks) {
        const result = recorded?.checks?.find(c => c.id === check);
        if (!result || !['pass', 'unverified'].includes(result.status)) missing.push(check);
        else if (check.startsWith('live:')) live.push(check);
        else if (check.startsWith('ci:')) {
          if (jobs[sources[check]]?.result !== 'success') missing.push(check);
        } else if (result.status !== 'pass') missing.push(check);
      }
    }
    const status = missing.length ? 'BLOCKED' : live.length ? 'LIMITED' : 'VERIFIED';
    return { id, title, status, missing, live };
  });
  return { blocked: rows.some(r => r.status === 'BLOCKED'), rows };
}
