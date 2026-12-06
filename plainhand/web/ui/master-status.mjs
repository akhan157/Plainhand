// Which master-resume failure the Profile page still has to show.
//
// The page shows the newest master task when it failed. That failure is stale once a
// newer master exists: a run that finished after it succeeded, so the banner no longer
// describes anything the person can act on. Pure, so it is tested without a browser.

const time = value => { const at = Date.parse(value ?? ''); return Number.isFinite(at) ? at : null; };

export function failedMasterTask(state) {
  const active = ['queued', 'running'];
  const tasks = (state?.tasks || []).filter(task => task.kind === 'standard');
  // Tasks are stored newest first. A run in progress replaces the banner.
  const last = tasks[0];
  if (!last || active.includes(last.status) || !['failed', 'interrupted'].includes(last.status)) return null;
  // A master written after this task started came from a later successful run.
  const written = time(state?.standard?.createdAt), started = time(last.createdAt);
  if (written !== null && started !== null && written > started) return null;
  return last;
}
