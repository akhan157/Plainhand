import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrateClaim } from '../src/core/calibration.mjs';
import { buildProviderPayload, assertPayloadSafe } from '../src/core/privacy.mjs';
import { safeRewrite, applyHumanizedItems, aiTells } from '../src/core/humanizer.mjs';
import { initialState } from '../src/core/store.mjs';
import { createFact } from '../src/core/evidence.mjs';

test('calibrateClaim truthfully catches ownership inflation and invented numbers', () => {
  const stretched = calibrateClaim({
    text: 'Led the billing migration across 5 teams.',
    evidenceQuotes: ['Helped test the billing migration across 5 teams.'],
    permittedSourceText: 'Helped test the billing migration across 5 teams.',
  });
  assert.equal(stretched.rating, 'stretched');
  assert.ok(stretched.signals.includes('ownership-raised'));

  const unsupported = calibrateClaim({
    text: 'Increased revenue by 42% using new tooling.',
    evidenceQuotes: ['Improved internal reporting workflow.'],
    permittedSourceText: 'Improved internal reporting workflow.',
  });
  assert.equal(unsupported.rating, 'unsupported');
  assert.ok(unsupported.signals.includes('number-not-in-sources'));
});

test('privacy firewall prevents excluded sources, private email/phone, and prior evaluations from leaking', () => {
  const state = initialState();
  state.profile = { ...state.profile, name: 'Jordan Lee', email: 'jordan.private@example.com', phone: '617-555-0148', location: 'Boston' };
  state.sources = [
    { id: 'cv', label: 'CV', text: 'Built telemetry firmware at OrbitLabs.', excluded: false },
    { id: 'secret-story', label: 'Private Note', text: 'Confidential startup negotiation regarding medical leave in 2024.', excluded: true },
  ];
  state.privacy.excludedSourceIds = ['secret-story'];
  state.facts = [
    createFact({ id: 'f1', text: 'Built telemetry firmware at OrbitLabs.', sourceId: 'cv' }),
    createFact({ id: 'f2', text: 'Confidential startup negotiation regarding medical leave in 2024.', sourceId: 'secret-story' }),
  ];

  const job = {
    id: 'job_1',
    company: 'RocketCo',
    title: 'Embedded Engineer',
    description: 'Build embedded telemetry firmware.',
    // Even if old evaluation held an excluded snippet, buildProviderPayload MUST NOT send it!
    evaluation: { summary: 'Confidential startup negotiation regarding medical leave in 2024.' },
  };

  const payload = buildProviderPayload({ state, job, includeFacts: true });
  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes('jordan.private@example.com'), false);
  assert.equal(serialized.includes('617-555-0148'), false);
  assert.equal(serialized.includes('medical leave'), false);
  assert.equal(payload.facts.length, 1);

  // Direct leak attempt is caught by assertPayloadSafe
  assert.throws(() => {
    assertPayloadSafe({ leaked: 'Confidential startup negotiation regarding medical leave in 2024.' }, state);
  }, /Privacy firewall blocked/);
});

test('humanizer allows reordering sentences with numbers while still blocking factual mutation', () => {
  const orig = 'I built 3 prototypes in 2024. The final rig cut cycle time by 18%.';
  const reordered = 'The final rig cut cycle time by 18% after I built 3 prototypes in 2024.';
  assert.equal(safeRewrite(orig, reordered), null);

  const alteredNum = 'The final rig cut cycle time by 25% after I built 3 prototypes in 2024.';
  assert.equal(safeRewrite(orig, alteredNum), 'numbers changed');

  const droppedNeg = 'I never managed payroll.';
  assert.equal(safeRewrite(droppedNeg, 'I managed payroll.'), 'negation dropped');

  const applied = applyHumanizedItems(
    [{ id: 'p1', text: 'Additionally, I spearheaded a robust 18% speedup — not just fast, but reliable.' }],
    [{ id: 'p1', text: 'I built an 18% speedup that stayed reliable in production.' }]
  );
  assert.equal(applied.report.changed, 1);
  assert.ok(applied.report.tellsBefore >= 3);
  assert.equal(aiTells(applied.items[0].text).length, 0);
});
