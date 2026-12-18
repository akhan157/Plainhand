// Nightly Real-sites check issue notifier.
//
// Called by .github/workflows/real-sites-check.yml on scheduled runs:
//   - On failure: opens a single tracking issue (or comments on the existing open
//     one) only when the previous completed scheduled run also failed (2+ in a row),
//     so transient one-day site blips never spam the issue tracker.
//   - On success: if an open tracking issue exists, posts a recovery comment and
//     closes it automatically.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ISSUE_TITLE = '[Real-sites check] Nightly ATS canary failed (2+ consecutive runs)';
export const ISSUE_MARKER = '<!-- plainhand-real-sites-canary-issue -->';
const MAX_SUMMARY_CHARS = 10000;

function trimSummary(summary) {
  const text = String(summary || '').trim();
  if (!text) return '';
  if (text.length <= MAX_SUMMARY_CHARS) return text;
  return `${text.slice(0, MAX_SUMMARY_CHARS)}\n\n…(truncated; see the \`real-sites-evidence\` workflow artifact for the full report)`;
}

function formatFailureBody({ runUrl, previousRunUrl, summary }) {
  const lines = [
    ISSUE_MARKER,
    'The nightly **Real-sites check** workflow has failed **2+ consecutive checks**. Blocked access and transient errors leave coverage unverified. Only rows marked regression indicate a detected functional failure.',
    '',
    `- **Latest failing run:** ${runUrl}`,
  ];
  if (previousRunUrl) lines.push(`- **Previous failing run:** ${previousRunUrl}`);
  lines.push('- **Evidence artifact:** `real-sites-evidence` on the workflow run');
  const trimmed = trimSummary(summary);
  if (trimmed) {
    lines.push('', '<details>', '<summary>Canary summary (<code>output/qa-layer2-canaries.md</code>)</summary>', '', trimmed, '', '</details>');
  }
  return lines.join('\n');
}

function formatCommentBody({ runUrl, summary }) {
  const lines = [
    `Nightly **Real-sites check** failed again: ${runUrl}`,
  ];
  const trimmed = trimSummary(summary);
  if (trimmed) {
    lines.push('', '<details>', '<summary>Canary summary</summary>', '', trimmed, '', '</details>');
  }
  return lines.join('\n');
}

function formatRecoveryBody({ runUrl }) {
  return `Nightly **Real-sites check** recovered and passed: ${runUrl}\n\nClosing automatically.`;
}

export function decideAction({ outcome, previousCompletedRuns = [], existingIssue = null, runUrl = '', summary = '', report }) {
  if (outcome === 'success') {
    if (report?.canaries?.some(c => c.id.endsWith('.workday') && !['pass', 'expected-gate'].includes(c.status))) return { action: 'noop', reason: 'workday-unverified' };
    if (!existingIssue) return { action: 'noop', reason: 'healthy' };
    return {
      action: 'close',
      issueNumber: existingIssue.number,
      body: formatRecoveryBody({ runUrl }),
    };
  }
  if (outcome !== 'failure') {
    return { action: 'noop', reason: `ignored-outcome:${outcome || 'unknown'}` };
  }
  const previous = report?.previousWorkdayFailure
    ? { conclusion: 'failure', html_url: report.previousWorkdayFailure }
    : previousCompletedRuns[0] || null;
  if (!previous || previous.conclusion !== 'failure') {
    return { action: 'noop', reason: 'first-failure' };
  }
  if (existingIssue) {
    return {
      action: 'comment',
      issueNumber: existingIssue.number,
      body: formatCommentBody({ runUrl, summary }),
    };
  }
  return {
    action: 'create',
    title: ISSUE_TITLE,
    body: formatFailureBody({ runUrl, previousRunUrl: previous.html_url || '', summary }),
  };
}

export async function runRealSitesIssue({
  token,
  repo,
  workflowFile = 'real-sites-check.yml',
  runId,
  runUrl,
  outcome,
  summaryPath = '',
  apiBase = 'https://api.github.com',
  fetchImpl = fetch,
}) {
  if (!token) throw new Error('GITHUB_TOKEN is required');
  if (!repo || !repo.includes('/')) throw new Error('GITHUB_REPOSITORY (owner/repo) is required');

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'plainhand-real-sites-canary',
  };

  async function gh(method, apiPath, body) {
    const res = await fetchImpl(`${apiBase}${apiPath}`, {
      method,
      headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`GitHub API ${method} ${apiPath} failed (${res.status}): ${detail.slice(0, 300)}`);
    }
    return res.json();
  }

  let summary = '';
  if (summaryPath) {
    try { summary = await readFile(summaryPath, 'utf8'); } catch { /* summary optional if an earlier step failed */ }
  }

  let report;
  if (summaryPath.endsWith('.md')) {
    try { report = JSON.parse(await readFile(summaryPath.slice(0, -3) + '.json', 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  const currentId = Number(runId) || 0;
  let previousCompletedRuns = [];
  if (outcome === 'failure') {
    const runsData = await gh('GET', `/repos/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?event=schedule&per_page=10`);
    previousCompletedRuns = (runsData.workflow_runs || [])
      .filter(r => r.id !== currentId && r.status === 'completed')
      .sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
  }

  const issues = await gh('GET', `/repos/${repo}/issues?state=open&per_page=100`);
  const existingIssue = (Array.isArray(issues) ? issues : []).find(
    issue => !issue.pull_request && (String(issue.body || '').includes(ISSUE_MARKER) || issue.title === ISSUE_TITLE),
  ) || null;

  const decision = decideAction({ outcome, previousCompletedRuns, existingIssue, runUrl, summary, report });

  if (decision.action === 'create') {
    const created = await gh('POST', `/repos/${repo}/issues`, { title: decision.title, body: decision.body });
    return { ...decision, issueNumber: created.number, issueUrl: created.html_url };
  }
  if (decision.action === 'comment') {
    await gh('POST', `/repos/${repo}/issues/${decision.issueNumber}/comments`, { body: decision.body });
    return decision;
  }
  if (decision.action === 'close') {
    await gh('POST', `/repos/${repo}/issues/${decision.issueNumber}/comments`, { body: decision.body });
    await gh('PATCH', `/repos/${repo}/issues/${decision.issueNumber}`, { state: 'closed', state_reason: 'completed' });
    return decision;
  }
  return decision;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repo = process.env.GITHUB_REPOSITORY || '';
  const runId = process.env.GITHUB_RUN_ID || '';
  const serverUrl = (process.env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/$/, '');
  const runUrl = process.env.CANARY_RUN_URL || (repo && runId ? `${serverUrl}/${repo}/actions/runs/${runId}` : '');
  const result = await runRealSitesIssue({
    token: process.env.GITHUB_TOKEN || '',
    repo,
    workflowFile: process.env.CANARY_WORKFLOW_FILE || 'real-sites-check.yml',
    runId,
    runUrl,
    outcome: process.env.CANARY_OUTCOME || '',
    summaryPath: process.env.CANARY_SUMMARY_PATH || '',
    apiBase: process.env.GITHUB_API_URL || 'https://api.github.com',
  });
  console.log(`real-sites-issue: ${result.action}${result.issueNumber ? ` #${result.issueNumber}` : ''}${result.reason ? ` (${result.reason})` : ''}`);
}
