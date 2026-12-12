// The "Copy a problem report" text on the Get help screen. It is meant to be pasted into
// a GitHub issue by someone who cannot explain what went wrong, so it carries what
// support needs (versions, which AI is connected, what the last tasks did, what the
// server said) and nothing the person would not want public: no resume text, names,
// emails, phone numbers, job contents, links or tokens.
//
// Two layers: what is left out by construction (the report never reads the resume, the
// stories or the job descriptions), and a redaction pass over every free-text line that
// does go in (task errors and server log lines), built from the workspace itself so a
// name or company that slips into an error message is still removed.
import os from 'node:os';

const MAX_LOG_LINES = 200;

// Recent server output, kept in memory only. The server's own console lines and request
// errors are added here; nothing is written to disk.
const lines = [];
export const serverLog = {
  add(text) {
    for (const line of String(text ?? '').split(/\r?\n/)) {
      if (!line.trim()) continue;
      lines.push({ at: new Date().toISOString(), text: line.slice(0, 500) });
      if (lines.length > MAX_LOG_LINES) lines.shift();
    }
  },
  recent(count = 40) { return lines.slice(-count); },
  clear() { lines.length = 0; },
};

// Mirror console output into the log so "recent server lines" has the same text the
// terminal shows. Returns a function that restores the original console.
export function captureConsole() {
  const original = {};
  for (const method of ['log', 'warn', 'error']) {
    original[method] = console[method];
    console[method] = (...args) => {
      try { serverLog.add(args.map(item => typeof item === 'string' ? item : item?.stack || item?.message || String(item)).join(' ')); } catch { /* logging never breaks the app */ }
      return original[method](...args);
    };
  }
  return () => { for (const method of Object.keys(original)) console[method] = original[method]; };
}

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Every string in the workspace that identifies the person or their search. Short words
// are skipped so "AI" or "Inc" does not blank half of every sentence.
function personalTerms(state = {}) {
  const terms = new Set();
  const add = value => {
    const text = String(value ?? '').trim();
    if (text.length >= 3) terms.add(text);
    for (const part of text.split(/[\s,;|/()]+/)) if (part.length >= 4 && /[A-Za-z]/.test(part)) terms.add(part);
  };
  const profile = state.profile || {};
  for (const key of ['name', 'email', 'phone', 'location', 'links', 'roles', 'graduation', 'timezone']) add(profile[key]);
  for (const job of state.jobs || []) for (const key of ['company', 'title', 'url', 'location', 'applyUrl']) add(job[key]);
  for (const source of state.sources || []) { add(source.name); add(source.url); }
  // The long ones first, so "Dana Whitfield" goes before "Dana".
  return [...terms].sort((a, b) => b.length - a.length);
}

// Remove anything personal from one line of text.
export function redact(text, state = {}, { home = os.homedir() } = {}) {
  let out = String(text ?? '');
  // Quoted text is how errors repeat resume lines, job text and field values back.
  out = out.replace(/"[^"\n]{3,}"|“[^”\n]{3,}”|‘[^’\n]{3,}’/g, '[quoted text removed]');
  for (const term of personalTerms(state)) out = out.replace(new RegExp(escapeRegExp(term), 'gi'), '[removed]');
  out = out
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
    .replace(/\bhttps?:\/\/[^\s)"'<>]+/gi, '[link]')
    .replace(/\bwww\.[^\s)"'<>]+/gi, '[link]')
    .replace(/(?:Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '[token]')
    .replace(/\b(?:sk|pk|ghp|gho|xox[abp]|eyJ)[\w.-]{8,}/g, '[token]')
    .replace(/\+?\d[\d\s().-]{6,}\d/g, '[number]')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '[removed]');
  if (home) out = out.split(home).join('~').split(home.replace(/\\/g, '/')).join('~');
  out = out.replace(/([\\/](?:Users|home)[\\/])[^\\/\s]+/g, '$1you');
  return out.slice(0, 400);
}

const FAILED = new Set(['failed', 'interrupted', 'canceled']);
const SUBMITTED_STATUSES = new Set(['Applied', 'Responded', 'Interview', 'Offer', 'Rejected']);

// Strictly allowlisted codes for local diagnostic context. Never read or emit free text,
// resume content, names, emails, companies, titles, URLs or user notes.
export const JOURNEY_STEPS = new Set([
  'no_profile_or_job',
  'needs_job',
  'needs_resume',
  'needs_ai',
  'needs_evaluation',
  'low_fit_decision',
  'review_fit',
  'needs_profile_preferences',
  'needs_re_evaluation',
  'ready_to_prepare',
  'packet_review',
  'ready_to_apply',
  'submitted_active',
]);

export const TASK_ERROR_CODES = new Set([
  'none',
  'task_interrupted',
  'task_canceled',
  'ai_not_connected',
  'ai_auth_needed',
  'ai_rate_limit',
  'ai_overloaded',
  'network_error',
  'evidence_validation_failed',
  'profile_incomplete',
  'posting_unreachable',
  'task_failed',
]);

function classifyTaskErrorCode(task) {
  if (!task || !FAILED.has(task.status)) return 'none';
  if (task.status === 'interrupted') return 'task_interrupted';
  if (task.status === 'canceled') return 'task_canceled';
  const msg = String(task.message || '').toLowerCase();
  if (/connect an ai|no ai|not connected/.test(msg)) return 'ai_not_connected';
  if (/not signed in|sign in|auth|unauthorized|401/.test(msg)) return 'ai_auth_needed';
  if (/usage limit|rate limit|quota|too many requests|429/.test(msg)) return 'ai_rate_limit';
  if (/overloaded|busy|503|temporarily unavailable/.test(msg)) return 'ai_overloaded';
  if (/internet|network|econnrefused|enotfound|timed? out|timeout/.test(msg)) return 'network_error';
  if (/source evidence|claim|citation|factual/.test(msg)) return 'evidence_validation_failed';
  if (/profile|target roles|location|resume/.test(msg)) return 'profile_incomplete';
  if (/posting|could not read|unreachable|closed/.test(msg)) return 'posting_unreachable';
  return 'task_failed';
}

export function diagnosticContext(state = {}, { ai = null } = {}) {
  const profile = state?.profile || {};
  const jobs = Array.isArray(state?.jobs) ? state.jobs : [];
  const tasks = Array.isArray(state?.tasks) ? state.tasks : [];
  const sources = Array.isArray(state?.sources) ? state.sources : [];

  const hasName = Boolean(String(profile.name || '').trim());
  const hasResume = Boolean(String(profile.resume || '').trim());
  const hasLocation = Boolean(String(profile.location || '').trim());
  const hasRoles = Boolean(String(profile.roles || '').trim());
  const hasAi = Boolean(ai || state?.provider);

  const missingSetup = [];
  if (!hasName) missingSetup.push('name');
  if (!hasResume) missingSetup.push('resume');
  if (!hasLocation) missingSetup.push('location');
  if (!hasRoles) missingSetup.push('roles');
  if (!hasAi) missingSetup.push('ai_provider');

  const isSubmitted = j => Boolean(j?.submittedAt) || SUBMITTED_STATUSES.has(j?.status);
  const isStale = j => Boolean(j?.fitStale) || Boolean(j?.evaluation && j?.contextHash && state?.contextHash && j.contextHash !== state.contextHash);

  const activeJobs = jobs.filter(j => !isSubmitted(j));
  const counts = {
    jobs: jobs.length,
    evaluated: jobs.filter(j => Boolean(j?.evaluation)).length,
    lowFit: activeJobs.filter(j => j?.evaluation && Number(j.evaluation.score) < 4).length,
    selected: activeJobs.filter(j => Boolean(j?.selected)).length,
    prepared: activeJobs.filter(j => Boolean(j?.packet)).length,
    approved: activeJobs.filter(j => Boolean(j?.packet && j?.approvedHash && !j?.stale)).length,
    submitted: jobs.filter(isSubmitted).length,
    sources: sources.length,
  };

  let journeyStep = 'no_profile_or_job';
  if (counts.submitted > 0 && activeJobs.length === 0) journeyStep = 'submitted_active';
  else if (!hasResume && jobs.length === 0) journeyStep = 'no_profile_or_job';
  else if (hasResume && jobs.length === 0) journeyStep = 'needs_job';
  else if ((!hasResume || !hasName) && jobs.length > 0) journeyStep = 'needs_resume';
  else if (!hasAi) journeyStep = 'needs_ai';
  else if (activeJobs.some(j => j?.packet && j?.approvedHash && !j?.stale)) journeyStep = 'ready_to_apply';
  else if (activeJobs.some(j => j?.packet && (!j?.approvedHash || j?.stale || j?.packet?.questions?.length))) journeyStep = 'packet_review';
  else if (activeJobs.some(j => j?.selected && j?.evaluation) && (!hasLocation || !hasRoles)) journeyStep = 'needs_profile_preferences';
  else if (activeJobs.some(j => j?.selected && isStale(j))) journeyStep = 'needs_re_evaluation';
  else if (activeJobs.some(j => j?.selected && j?.evaluation)) journeyStep = 'ready_to_prepare';
  else if (activeJobs.some(j => j?.evaluation && Number(j.evaluation.score) < 4 && !j?.selected)) journeyStep = 'low_fit_decision';
  else if (activeJobs.some(j => !j?.evaluation)) journeyStep = 'needs_evaluation';
  else if (activeJobs.length) journeyStep = 'review_fit';
  else if (counts.submitted > 0) journeyStep = 'submitted_active';

  const latestFailed = tasks.find(t => FAILED.has(t?.status));
  const lastTaskErrorCode = classifyTaskErrorCode(latestFailed);

  return {
    journeyStep: JOURNEY_STEPS.has(journeyStep) ? journeyStep : 'no_profile_or_job',
    missingSetup,
    counts,
    lastTaskErrorCode: TASK_ERROR_CODES.has(lastTaskErrorCode) ? lastTaskErrorCode : 'task_failed',
  };
}

// The report as plain text. Inputs are plain values so a test can build one from a
// fictional workspace without a running server.
export function buildProblemReport({ state = {}, version = 'unknown', ai = null, aiVersion = null, platform = process.platform, osRelease = os.release(), nodeVersion = process.versions.node, log = serverLog.recent(40), generatedAt = new Date().toISOString(), home = os.homedir(), restartError = null, update = null } = {}) {
  const clean = value => redact(value, state, { home });
  const tasks = (state.tasks || []).slice(0, 20);
  const diag = diagnosticContext(state, { ai });
  const out = [];
  out.push('Plainhand problem report');
  out.push('This report has no resume text, names, emails, phone numbers, job details, links or passwords.');
  out.push('');
  out.push(`Created: ${generatedAt}`);
  out.push(`Plainhand version: ${version}`);
  out.push(`Computer: ${platform} ${osRelease}`);
  out.push(`Node.js: ${nodeVersion}`);
  out.push(`Connected AI: ${ai ? `${ai}${aiVersion ? ` (version ${clean(aiVersion)})` : ''}` : 'none connected'}`);
  // The in-app update, and what the last restart reported (restart-error.json).
  if (update?.state && update.state !== 'idle') {
    out.push(`Last update: ${String(update.state).replace(/[^\w-]/g, '')}${update.error ? ` - ${clean(update.error)}` : ''}`);
  }
  if (restartError?.error) {
    const when = String(restartError.at || '').slice(0, 19).replace('T', ' ');
    out.push(`Last restart ${restartError.kind === 'warning' ? 'warning' : 'error'}${when ? ` (${when})` : ''}: ${clean(restartError.error)}`);
  }
  out.push('');
  out.push('Local diagnostic context (allowlisted codes only):');
  out.push(`  Journey step: ${diag.journeyStep}`);
  out.push(`  Missing setup fields: ${diag.missingSetup.length ? diag.missingSetup.join(', ') : 'none'}`);
  out.push(`  Role counts: total=${diag.counts.jobs} evaluated=${diag.counts.evaluated} low_fit=${diag.counts.lowFit} selected=${diag.counts.selected} prepared=${diag.counts.prepared} approved=${diag.counts.approved} submitted=${diag.counts.submitted} sources=${diag.counts.sources}`);
  out.push(`  Last task error code: ${diag.lastTaskErrorCode}`);
  out.push('');
  out.push(`Last ${tasks.length} AI tasks (newest first):`);
  if (!tasks.length) out.push('  none yet');
  for (const task of tasks) {
    const when = String(task.finishedAt || task.createdAt || '').slice(0, 19).replace('T', ' ');
    const detail = FAILED.has(task.status) && task.message ? ` - ${clean(task.message)}` : '';
    out.push(`  ${when} ${String(task.kind || 'task').replace(/[^\w-]/g, '')} ${String(task.status || '').replace(/[^\w-]/g, '')}${detail}`);
  }
  out.push('');
  out.push('Recent Plainhand messages:');
  if (!log.length) out.push('  none');
  for (const line of log) out.push(`  ${String(line.at).slice(11, 19)} ${clean(line.text)}`);
  return out.join('\n') + '\n';
}
