// Which saved roles can be cleared from Jobs → Your roles, shared by the server actions
// (jobs.clearDiscovered, jobs.remove) and the screen, so the count the candidate
// confirms is the count the server removes. Dependency-free: it runs in both places.
//
// A role the candidate has worked on is never cleared: chosen, prepared, approved,
// applied, tracked past Evaluated, carrying their own answers, notes, contacts or
// interview rounds, or with a task running. Clearing is for roles nobody has started.

export const SUBMITTED_STATUSES = ['Applied', 'Responded', 'Interview', 'Offer', 'Rejected'];
// Tracker statuses that say nothing about the candidate's own progress.
const IDLE_STATUSES = new Set(['', 'Evaluated', 'SKIP', 'Discarded']);
const IDLE_STAGES = new Set(['', 'inbox', 'evaluated']);
const ACTIVE_TASKS = new Set(['queued', 'running']);
export const CLEAR_SCOPES = ['discovered', 'unstarted'];

// Where a role came from when Plainhand found it: a source check or a campaign run.
export function discoveredFrom(job) {
  if (job?.discovered && typeof job.discovered === 'object') return String(job.discovered.source || 'a job source');
  if (job?.campaign && typeof job.campaign === 'object') return String(job.campaign.name ? `campaign ${job.campaign.name}` : 'a campaign');
  return null;
}

// Why a role must be kept, or null when nothing about it has been started.
export function roleProtection(job, tasks = []) {
  if (!job || typeof job !== 'object') return 'unknown';
  const status = String(job.status || '');
  if (job.submittedAt || job.submittedPacket || SUBMITTED_STATUSES.includes(status) || (Array.isArray(job.statusHistory) && job.statusHistory.some(entry => SUBMITTED_STATUSES.includes(entry?.to)))) return 'applied';
  if (job.selected) return 'chosen';
  if (job.packet || job.approvedHash || job.pdf || job.browserCheckpoint) return 'prepared';
  if (!IDLE_STATUSES.has(status)) return 'tracked';
  if (!IDLE_STAGES.has(String(job.stage || ''))) return 'in progress';
  const record = job.record || {};
  if ((Array.isArray(record.contacts) && record.contacts.length) || (Array.isArray(record.interviews) && record.interviews.length) || record.nextAction || (Array.isArray(job.followups) && job.followups.length)) return 'has your notes';
  if (String(job.roleAnswers || '').trim() || String(job.overrideReason || '').trim() || job.applyUrl) return 'has your answers';
  if ((tasks || []).some(task => task?.jobId === job.id && ACTIVE_TASKS.has(task.status))) return 'being worked on';
  return null;
}

// The roles one clear would remove, and how many matching roles it keeps.
// scope 'discovered': roles found by checking sources or a campaign (the default).
// scope 'unstarted': every untouched role, including ones the candidate saved by hand.
// includeEvaluated: also clear evaluated roles that were never chosen or started.
// source: only roles found from this source name.
export function clearableRoles(state, { scope = 'discovered', includeEvaluated = false, source = '' } = {}) {
  const jobs = Array.isArray(state?.jobs) ? state.jobs : [];
  const tasks = Array.isArray(state?.tasks) ? state.tasks : [];
  const roles = [], kept = [];
  for (const job of jobs) {
    const origin = discoveredFrom(job);
    if (scope === 'discovered' && !origin) continue;
    if (source && origin !== source) continue;
    const reason = roleProtection(job, tasks) || (job.evaluation && !includeEvaluated ? 'evaluated' : null);
    (reason ? kept : roles).push(reason ? { job, reason } : job);
  }
  return { roles, kept };
}

// True when the candidate cleared this role. It matches the way discovery spots a role
// it already has: the same link, or the same company and title (Workday lists one role
// in several places under different links).
export function sameRole(a, b) {
  if (!a || !b) return false;
  if (a.url && a.url === b.url) return true;
  const key = r => `${String(r.company || '').trim().toLowerCase()}\n${String(r.title || '').trim().toLowerCase()}`;
  return Boolean(a.company && a.title) && key(a) === key(b);
}
export function wasCleared(state, role) {
  return (Array.isArray(state?.dismissedRoles) ? state.dismissedRoles : []).some(entry => sameRole(entry, role));
}

// The source names a clear can be narrowed to, with how many roles came from each.
export function discoverySources(state) {
  const counts = new Map();
  for (const job of state?.jobs || []) { const origin = discoveredFrom(job); if (origin) counts.set(origin, (counts.get(origin) || 0) + 1); }
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
