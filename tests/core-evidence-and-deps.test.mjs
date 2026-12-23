import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeForQuote, quoteInText } from '../src/core/text.mjs';
import { extractFactsFromText, createFact, verifyFactSource, analyzeFactImpact } from '../src/core/evidence.mjs';
import { contactHash } from '../src/core/store.mjs';

test('typographic quote normalization handles curly quotes, en-dashes, and whitespace', () => {
  const source = 'Led team’s 3-month CFD study — reduced drag by 14% across 2024–2025.';
  assert.equal(normalizeForQuote("team's"), normalizeForQuote('team’s'));
  assert.equal(quoteInText("Led team's 3-month CFD study - reduced drag by 14%", source), true);
  assert.equal(quoteInText('2024-2025', source), true);
  assert.equal(quoteInText('short', source), false); // under 8 non-space chars
});

test('extractFactsFromText parses structured sections, headings, metrics, and verifiable quotes', () => {
  const resume = `Alex Rivera
alex@example.com · 555-019-2834

EXPERIENCE
Mechanical Engineering Intern | AeroWorks | Boston, MA | Jun 2025 – Aug 2025
- Built a 300 psi hydrostatic pressure tester for carbon recovery tubes using CNC machining.
- Reduced CAD assembly interference defects by 28% across 14 sub-assemblies.

PROJECTS
Formula SAE Suspension | Lead Chassis Member | 2024 – 2025
- Analyzed carbon-fiber wishbone loads in SolidWorks FEA and validated 12% weight savings.

SKILLS
SolidWorks, ANSYS CFD, SQL, AWS, C++, Python`;

  const facts = extractFactsFromText(resume, { sourceId: 'cv' });
  assert.ok(facts.length >= 4);
  const exp = facts.find(f => f.text.includes('300 psi'));
  assert.equal(exp.section, 'Experience');
  assert.equal(exp.heading.org, 'AeroWorks');
  assert.ok(exp.metrics.some(m => m.includes('300')));
  assert.equal(verifyFactSource(exp, [{ id: 'cv', text: resume, excluded: false }]), true);
});

test('fine-grained dependency tracking: adding an unrelated fact never invalidates existing jobs', () => {
  const factA = createFact({ id: 'fact_a', section: 'Experience', text: 'Built CNC fixture for 300 psi test.', sourceId: 'cv' });
  const unrelatedNew = createFact({ id: 'fact_hobby', section: 'Projects', text: 'Volunteered at neighborhood food bank on Saturdays.', sourceId: 'story' });
  const relevantNew = createFact({ id: 'fact_cfd', section: 'Projects', text: 'Ran ANSYS CFD thermal flow simulation for nozzle.', sourceId: 'story' });

  const jobs = [
    {
      id: 'job_1',
      usedFactIds: ['fact_a'],
      requirements: [{ text: 'Experience with ANSYS CFD thermal analysis', priority: 'must-have', status: 'missing', evidenceFactIds: [] }],
    },
  ];

  // Adding unrelated food-bank fact: zero invalidations, zero spurious refreshes
  const imp1 = analyzeFactImpact({ jobs, addedFacts: [unrelatedNew] });
  assert.deepEqual(imp1.invalidatedJobIds, []);
  assert.deepEqual(imp1.opportunityJobIds, []);

  // Adding CFD fact: still does NOT invalidate job_1, surfaces it as an optional opportunity!
  const imp2 = analyzeFactImpact({ jobs, addedFacts: [relevantNew] });
  assert.deepEqual(imp2.invalidatedJobIds, []);
  assert.deepEqual(imp2.opportunityJobIds, ['job_1']);

  // Editing fact_a (actually used by job_1): invalidates ONLY job_1
  const imp3 = analyzeFactImpact({ jobs, changedFactIds: [factA.id] });
  assert.deepEqual(imp3.invalidatedJobIds, ['job_1']);
});

test('contactHash includes phone, email, name, location, and links', () => {
  const base = { name: 'Alex Rivera', email: 'alex@example.com', phone: '555-111-2222', location: 'Boston, MA', links: 'github.com/alex' };
  const changedPhone = { ...base, phone: '555-999-8888' };
  const changedEmail = { ...base, email: 'alex.new@example.com' };
  assert.notEqual(contactHash(base), contactHash(changedPhone));
  assert.notEqual(contactHash(base), contactHash(changedEmail));
});
