import test from 'node:test';
import assert from 'node:assert/strict';
import { createFact } from '../src/core/evidence.mjs';
import { evaluateRequirements, checkSelectionPolicy, displayScore, rankFactsForJob } from '../src/core/requirements.mjs';

test('displayScore never rounds 3.96 across the 4.0 threshold', () => {
  assert.equal(displayScore(3.96), 3.9);
  assert.equal(displayScore(3.99), 3.9);
  assert.equal(displayScore(4.0), 4.0);
  assert.equal(displayScore(4.44), 4.4);
});

test('bogus evidence citations are rejected and downgraded to missing', () => {
  const analystFact = createFact({
    id: 'fact_analyst',
    section: 'Experience',
    heading: { org: 'Acme Corp', title: 'Analyst', dates: '2023-2024' },
    text: 'Prepared weekly retail inventory spreadsheets for Acme Corp.',
    sourceId: 'cv',
  });

  const evaluation = evaluateRequirements({
    permittedFacts: [analystFact],
    requirements: [
      {
        text: '10 years of Kubernetes cluster leadership',
        priority: 'must-have',
        status: 'met',
        evidenceFactIds: ['fact_analyst'],
      },
    ],
  });

  assert.equal(evaluation.requirements[0].evidenceFactIds.length, 0);
  assert.equal(evaluation.requirements[0].status, 'missing');
  assert.equal(evaluation.score, 0);
  assert.equal(evaluation.recommendation, 'Skip');
});

test('hard blockers cap recommendation below Apply and block selection until explicit override', () => {
  const fact = createFact({
    id: 'fact_mech',
    section: 'Experience',
    text: 'Designed fluid manifold assemblies in SolidWorks and ran pressure testing.',
    sourceId: 'cv',
  });

  const evaluation = evaluateRequirements({
    permittedFacts: [fact],
    requirements: [
      { text: 'SolidWorks fluid manifold design and pressure testing', priority: 'must-have', status: 'met', evidenceFactIds: ['fact_mech'] },
    ],
    hardBlockers: ['Active PE engineering license required'],
  });

  assert.notEqual(evaluation.recommendation, 'Apply');
  assert.deepEqual(evaluation.hardBlockers, ['Active PE engineering license required']);

  const jobWithoutOverride = { id: 'j1', evaluation, overrideReason: '' };
  const blocked = checkSelectionPolicy(jobWithoutOverride);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.needsOverride, true);

  const jobWithOverride = { id: 'j1', evaluation, overrideReason: 'Sitting for PE exam next month' };
  const allowed = checkSelectionPolicy(jobWithOverride);
  assert.equal(allowed.allowed, true);
});

test('rankFactsForJob preserves short high-signal terms like SQL, AWS, C++, and CFD', () => {
  const sqlFact = createFact({ id: 'f_sql', section: 'Experience', text: 'Built SQL ETL pipelines on AWS Redshift cutting query time by 40%.', sourceId: 'cv' });
  const unrelated = createFact({ id: 'f_help', section: 'Experience', text: 'Reset student passwords at campus IT helpdesk.', sourceId: 'cv' });
  const ranked = rankFactsForJob(
    [unrelated, sqlFact],
    [{ text: 'Must know SQL and AWS data pipelines', priority: 'must-have' }],
    'Looking for SQL and AWS engineer'
  );
  assert.equal(ranked[0].fact.id, 'f_sql');
  assert.ok(ranked[0].matchedTerms.includes('sql'));
  assert.ok(ranked[0].matchedTerms.includes('aws'));
});
