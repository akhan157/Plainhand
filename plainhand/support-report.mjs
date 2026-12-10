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

// The report as plain text. Inputs are plain values so a test can build one from a
// fictional workspace without a running server.
export function buildProblemReport({ state = {}, version = 'unknown', ai = null, aiVersion = null, platform = process.platform, osRelease = os.release(), nodeVersion = process.versions.node, log = serverLog.recent(40), generatedAt = new Date().toISOString(), home = os.homedir(), restartError = null, update = null } = {}) {
  const clean = value => redact(value, state, { home });
  const tasks = (state.tasks || []).slice(0, 20);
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
