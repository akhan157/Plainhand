// What saving a role's context form changes, and what the candidate is told next.
// Only the posting text changes what the fit evaluation rests on (the server clears the
// evaluation for it). Answers for one role are evidence for that role's packet only. The
// reason for pursuing a below-4/5 role records the candidate's decision and leaves the
// fit as it was, so it never asks for a re-run.

export function contextSave(job, draft) {
  const changes = { id: job.id };
  const answersChanged = draft.roleAnswers !== (job.roleAnswers || '');
  if (answersChanged) changes.roleAnswers = draft.roleAnswers;
  // Only new posting text changes what the fit evaluation rests on. The candidate's
  // answers for this role are evidence for this role's packet: they never touch the profile or
  // any other role, and the fit score stays until the candidate chooses to evaluate again.
  const changesFit = draft.description !== (job.description || '');
  if (changesFit) changes.description = draft.description;
  const changesPacket = answersChanged && !changesFit;
  const changesReason = draft.overrideReason !== (job.overrideReason || '');
  if (changesReason) changes.overrideReason = draft.overrideReason;
  const notice = changesFit ? 'Context saved. Re-evaluate with the updated evidence.'
    : changesPacket ? `Saved for this role only. ${job.packet ? 'Prepare the application again to use it' : 'It is used when you prepare the application'}; evaluate again only if you want the fit score to reflect it.`
      : changesReason ? 'Your reason is saved. The fit evaluation is unchanged.'
        : 'Nothing changed.';
  return { changes, changesFit, changesPacket, notice };
}
