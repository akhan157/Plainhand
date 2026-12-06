// What saving a role's context form changes, and what the candidate is told next.
// Only the posting text and the candidate's own answers change what the fit
// evaluation rests on (the server clears the evaluation for the first and treats
// the second as new evidence). The reason for pursuing a below-4/5 role records the
// candidate's decision and leaves the fit as it was, so it never asks for a re-run.

export function contextSave(job, draft) {
  const changes = { id: job.id, description: draft.description, overrideReason: draft.overrideReason };
  if (draft.roleAnswers !== (job.roleAnswers || '')) changes.roleAnswers = draft.roleAnswers;
  const changesFit = draft.description !== (job.description || '') || 'roleAnswers' in changes;
  const changesReason = draft.overrideReason !== (job.overrideReason || '');
  const notice = changesFit ? 'Context saved. Re-evaluate with the updated evidence.'
    : changesReason ? 'Your reason is saved. The fit evaluation is unchanged.'
      : 'Nothing changed.';
  return { changes, changesFit, notice };
}
