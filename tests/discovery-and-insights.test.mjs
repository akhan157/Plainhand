import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesTitleFilter, matchesLocationFilter, reconcileBoardLifecycle } from '../src/core/discovery.mjs';
import { postingIdentity } from '../src/core/ids.mjs';
import { recordSubmission, revertSubmission, updateOutcome, computeInsights } from '../src/core/insights.mjs';
import { initialState } from '../src/core/store.mjs';

test('discovery uses word-boundary title matching and comma-separated OR location matching', () => {
  assert.equal(matchesTitleFilter('Mechanical Engineering Intern', 'intern'), true);
  assert.equal(matchesTitleFilter('Internal Audit Manager', 'intern'), false);
  assert.equal(matchesTitleFilter('International Sales Lead', 'intern'), false);

  assert.equal(matchesLocationFilter('Boston, MA', 'Boston, remote'), true);
  assert.equal(matchesLocationFilter('Remote (US)', 'Boston, remote'), true);
  assert.equal(matchesLocationFilter('Seattle, WA', 'Boston, remote'), false);
});

test('truncated scans never fabricate Gone or Reposted lifecycle events', () => {
  const board = { id: 'b1', name: 'Acme', url: 'https://boards.greenhouse.io/acme', seenPostingKeys: [], gonePostingKeys: [] };

  // Scan 1: observedComplete=true sees role A and role B
  const r1 = reconcileBoardLifecycle(board, {
    checkedAt: '2026-12-01T00:00:00Z',
    observedComplete: true,
    jobs: [{ postingKey: 'gh:1' }, { postingKey: 'gh:2' }],
  });
  assert.deepEqual(r1.newlyAdded, ['gh:1', 'gh:2']);
  assert.deepEqual(r1.gone, []);

  // Scan 2: truncated slice drops gh:2 (observedComplete=false) -> MUST NOT mark gh:2 gone!
  const r2 = reconcileBoardLifecycle(board, {
    checkedAt: '2026-12-02T00:00:00Z',
    observedComplete: false,
    jobs: [{ postingKey: 'gh:1' }],
  });
  assert.deepEqual(r2.gone, []);
  assert.deepEqual(board.gonePostingKeys, []);

  // Scan 3: gh:2 reappears -> MUST NOT falsely report as reposted!
  const r3 = reconcileBoardLifecycle(board, {
    checkedAt: '2026-12-03T00:00:00Z',
    observedComplete: true,
    jobs: [{ postingKey: 'gh:1' }, { postingKey: 'gh:2' }],
  });
  assert.deepEqual(r3.reposted, []);
});

test('postingIdentity keeps two requisitions with the same company and title completely distinct', () => {
  const id1 = postingIdentity('https://boards.greenhouse.io/acme/jobs/111111', 'Acme', 'Mechanical Engineer');
  const id2 = postingIdentity('https://boards.greenhouse.io/acme/jobs/222222', 'Acme', 'Mechanical Engineer');
  assert.notEqual(id1, id2);
});

test('Insights leads with honest silence-adjusted interview rate and excludes reverted submissions', () => {
  const state = initialState();
  const baseMs = Date.parse('2026-11-01T00:00:00Z');
  const nowMs = Date.parse('2026-12-15T00:00:00Z'); // 44 days later (> 21d silence window)

  // 3 interviews, 3 rejections, 94 silent past window = 100 settled applications
  for (let i = 0; i < 100; i++) {
    const job = { id: `j_${i}`, postingKey: `k_${i}`, company: 'Co', title: 'Eng', evaluation: { score: 4.3, recommendation: 'Apply' } };
    recordSubmission(state, job, { at: new Date(baseMs).toISOString() });
    if (i < 3) updateOutcome(state, job, 'interview');
    else if (i < 6) updateOutcome(state, job, 'rejected');
  }

  // Plus 1 accidental submission that was reverted ("I haven't submitted yet")
  const accidental = { id: 'j_acc', postingKey: 'k_acc', company: 'Co', title: 'Eng' };
  recordSubmission(state, accidental, { at: new Date(baseMs).toISOString() });
  revertSubmission(state, accidental);

  const insights = computeInsights(state, { nowMs, silenceWindowDays: 21 });
  assert.equal(insights.totalSubmitted, 100); // Reverted job excluded!
  assert.equal(insights.silent, 94);
  assert.equal(insights.interviews, 3);
  assert.equal(insights.interviewRatePct, 3); // Honest 3%, NOT 50%!
  assert.equal(insights.observedOnlyInterviewRatePct, 50);
});
