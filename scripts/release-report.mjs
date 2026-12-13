// A successful workflow alone isn't evidence of the right commit or all required jobs.
import { readFileSync, writeFileSync } from 'node:fs';
import { JOURNEYS } from '../benchmarks/lib/release-journeys.mjs';
import { pathToFileURL } from 'node:url';
import { featureEvidence } from './feature-evidence.mjs';

const required = ['plan', 'product-tests', 'readiness', 'clean-install', 'landing', 'desktop', 'android', 'extension', 'apple'];
export function assess({ jobs, plan, review, sha, tag, report }) {
  const checks = required.map(id => [id, jobs[id]?.result || 'missing']);
  const features = featureEvidence(report, jobs, sha);
  const issues = [];
  if (features.blocked) issues.push(features.reason || 'A required feature check failed or did not run.');
  if (checks.some(([, result]) => result !== 'success')) issues.push('One or more required jobs did not pass.');
  if (!/^[0-9a-f]{40}$/.test(sha) || plan?.head !== sha || !review?.split('\n').includes('Candidate `' + sha + '` · ' + JOURNEYS.length + ' journeys in this run')) {
    issues.push('The plan or verification evidence is incomplete or belongs to another commit.');
  }
  if (review?.includes('**Release blocker**')) issues.push('An automated requirement is unresolved.');
  if (tag && (!plan?.changed || !plan?.prepared || tag !== plan.tag || !/^v\d+\.\d+\.\d+$/.test(tag))) issues.push('The approved version does not match the prepared release.');
  const verdict = issues.length ? 'BLOCKED' : !plan.changed || !plan.prepared || !tag ? 'HOLD' : 'GO';
  const store = jobs.readiness?.outputs?.store;
  const browser = store === 'update' ? 'The browser package differs. Review it for a separate store update.'
    : store === 'current' ? 'The published extension matches the package.' : 'Public store comparison unavailable or baseline changed. Review before claiming compatibility.';
  const summary = [
    '# Plainhand release · ' + verdict, '', 'Commit `' + sha + '`', '',
    ...issues.map(issue => '- ' + issue),
    ...(verdict === 'HOLD' ? [!plan.changed ? 'No changes since the public release.' : plan.prepared
      ? 'Review live evidence, known issues and the notes before approving this commit with its version tag.'
      : 'Review the generated release files, commit the approved edits and rerun the candidate checks.'] : []),
    ...(verdict === 'GO' ? ['Tag approved and automated checks passed. Wait for public installer verification before sharing.'] : []),
    '', '| Required job | Result |', '| --- | --- |', ...checks.map(([id, result]) => '| ' + id + ' | ' + result + ' |'),
    '', '## Feature coverage', '',
    'VERIFIED covers the defined checks on this commit. LIMITED means a live check is outstanding. Withhold that support claim even when the automated release decision is GO.',
    '', '| Journey | Evidence | Outstanding checks |', '| --- | --- | --- |',
    ...features.rows.map(r => '| ' + r.id + ' ' + r.title + ' | ' + r.status + ' | ' + [...r.missing, ...r.live].join(', ') + ' |'),
    '', browser, '', 'Upgrade and rollback are covered by the readiness job. If a public install fails, pause distribution, preserve the workspace and review the previous stable release before rollback.',
    '', '## Remaining evidence', '',
    ...(review ? review.split('\n').filter(line => line.startsWith('- **Live verification**') || line.startsWith('- **Release blocker**')) : ['Missing release review.']), '',
  ].join('\n');
  return { verdict, summary, features };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = file => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
  const { verdict, summary, features } = assess({
    report: JSON.parse(read('review/results.json') || 'null'),
    jobs: JSON.parse(process.env.JOBS), plan: JSON.parse(read('plan/plan.json') || 'null'),
    review: read('review/REVIEW.md'), sha: process.env.GITHUB_SHA, tag: process.env.APPROVED_TAG,
  });
  writeFileSync('features.json', JSON.stringify({ commit: process.env.GITHUB_SHA, verdict, ...features }, null, 2));
  writeFileSync('REPORT.md', summary + '\n' + read('plan/RELEASE-PLAN.md'));
  console.log(verdict);
  if (verdict === 'BLOCKED') process.exitCode = 1;
}
