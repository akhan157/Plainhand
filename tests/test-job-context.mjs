import test from 'node:test';
import assert from 'node:assert/strict';
import { contextSave } from '../plainhand/web/ui/job-context.mjs';

const job = { id: 'j1', description: 'Posting text.', roleAnswers: 'I ran the mill.', overrideReason: '' };
const draft = (overrides = {}) => ({ description: job.description, roleAnswers: job.roleAnswers, overrideReason: job.overrideReason, ...overrides });

test('saving only a reason for pursuing the role does not ask for a re-evaluation', () => {
  const saved = contextSave(job, draft({ overrideReason: 'The team builds the rigs I want to work on.' }));
  assert.equal(saved.changesFit, false);
  assert.match(saved.notice, /fit evaluation is unchanged/);
  assert.doesNotMatch(saved.notice, /Re-evaluate/);
  assert.equal('roleAnswers' in saved.changes, false, 'unchanged answers are not sent again');
  assert.equal(saved.changes.overrideReason, 'The team builds the rigs I want to work on.');
});

test('new posting text or new answers still ask for a re-evaluation', () => {
  for (const change of [{ description: 'A different posting.' }, { roleAnswers: 'I also led the lab.' }, { roleAnswers: '' }, { description: 'Other text.', overrideReason: 'A reason.' }]) {
    const saved = contextSave(job, draft(change));
    assert.equal(saved.changesFit, true, JSON.stringify(change));
    assert.match(saved.notice, /Re-evaluate/);
  }
});

test('saving a form with no change says so instead of asking for a re-run', () => {
  const saved = contextSave({ id: 'j2' }, { description: '', roleAnswers: '', overrideReason: '' });
  assert.equal(saved.changesFit, false);
  assert.equal(saved.notice, 'Nothing changed.');
});
