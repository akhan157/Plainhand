import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JOURNEYS } from '../benchmarks/lib/release-journeys.mjs';
import { assess } from '../scripts/release-report.mjs';

const sha = 'a'.repeat(40);
const tag = 'v1.4.4';
const jobs = Object.fromEntries(['plan', 'product-tests', 'readiness', 'clean-install', 'desktop', 'android', 'extension', 'landing'].map(key => [key, { result: 'success' }]));
const plan = { changed: true, prepared: true, head: sha, tag };
const review = 'Candidate `' + sha + '` · ' + JOURNEYS.length + ' journeys in this run\n- **Live verification** · Workday';
const good = { sha, tag, jobs, plan, review };

test('only a prepared, tagged commit can get a GO, and it retains live gaps', () => {
  const { verdict, summary } = assess(good);
  assert.equal(verdict, 'GO');
  assert.match(summary, /Workday/);
  assert.match(summary, /comparison unavailable/);
  for (const prepared of [true, false]) assert.equal(assess({ ...good, tag: '', plan: { ...plan, prepared } }).verdict, 'HOLD');
  for (const patch of [{ review: '' }, { review: review.replace(' journeys', ' partial journeys') }, { review: review + '**Release blocker**' }, { plan: null }, { plan: { ...plan, prepared: false } }, { sha: 'b'.repeat(40) }, { tag: 'v1.4.5' }]) {
    assert.equal(assess({ ...good, ...patch }).verdict, 'BLOCKED');
  }
});

test('every required job blocks publication on failure, cancellation, skip or absence', () => {
  for (const key of Object.keys(jobs)) for (const result of ['failure', 'cancelled', 'skipped', undefined]) {
    const actual = { ...jobs, [key]: result && { result } };
    assert.equal(assess({ ...good, jobs: actual }).verdict, 'BLOCKED', key);
  }
});

test('weekly and manual reviews cannot publish, even from a tag', () => {
  const workflow = readFileSync(new URL('../.github/workflows/github-release.yml', import.meta.url), 'utf8');
  assert.ok(workflow.includes("if: github.event_name == 'push' && github.ref_type == 'tag' && needs.report.outputs.verdict == 'GO'"));
  assert.ok(workflow.includes('test "$GITHUB_ACTOR" = "$GITHUB_REPOSITORY_OWNER"'));
  assert.ok(workflow.includes('git merge-base --is-ancestor HEAD origin/main'));
  assert.ok(workflow.includes('needs: [' + Object.keys(jobs).join(', ') + ']'));
  assert.equal(workflow.match(/needs: public-download/g).length, 2);
});
