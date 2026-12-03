import test from 'node:test';
import assert from 'node:assert/strict';
import { relevantMissingExperience, requirementText, experienceRetryFeedback, experienceSuggestion, stem } from '../plainhand/experience-relevance.mjs';

// Shaped on the live Anduril posting and a real early-career master (2026-12-03).
const posting = `2026 Early Career Mechanical Engineer
Anduril Industries is a defense technology company. As the world enters an era of strategic competition, Anduril brings autonomy to the military.
WHAT YOU'LL DO
Design & build prototypes, analyze failures, and transition successful projects into production.
Present design reviews, run analysis, visit vendors, design & execute hardware test plans.
REQUIRED QUALIFICATIONS
Demonstrated hands-on fabrication or laboratory skills.
CAD skills (any platform) and ability to make high quality engineering drawings.
PREFERRED QUALIFICATIONS
Experience with machining, sheet metal, injection molding, and/or 3D printing.
Benefits
Our benefits support you in health, recovery, and whatever comes next.
Protecting Yourself from Recruitment Scams
Scammers often attempt to extract payment or personal information from commercial data sources.`;

const master = { resume: [
  { section: 'Experience', heading: { org: 'City Water Department', title: 'Engineering Intern' }, text: 'Investigated chronic infrastructure failures using field surveys.' },
  { section: 'Experience', heading: { org: 'University', title: 'Student Information Assistant' }, text: 'Fielded 30+ daily inquiries from students and visitors.' },
  { section: 'Projects', heading: { org: 'Rocketry Team', title: 'Dual Recovery Rocket System, Project Lead' }, text: 'Fabricated recovery bay components using precision machining.' },
  { section: 'Projects', heading: { org: 'Rocketry Team', title: 'Dual Recovery Rocket System, Project Lead' }, text: 'Assembled ejection hardware.' },
  { section: 'Projects', heading: { org: 'Rocketry Team', title: 'Range Finder' }, text: 'Researched how to extract positional data from commercial GPS systems.' },
  { section: 'Skills', text: 'Fabrication: MIG/TIG Welding, 3D Printing' },
  { section: 'Certifications', heading: { org: 'OSHA', title: 'OSHA 10' }, text: 'OSHA 10 general industry safety' },
] };
const without = (...titles) => ({ resume: master.resume.filter(entry => !titles.includes(entry.heading?.title)) });

test('stems join the forms a posting and a resume use for one word', () => {
  assert.equal(stem('machining'), stem('machine'));
  assert.equal(stem('fabrication'), stem('fabricated'));
  assert.equal(stem('fabricate'), stem('Fabrication'));
  assert.equal(stem('CAD'), '', 'short words never count');
});

test('a dropped line that takes a requirement off the page is reported, with the requirement', () => {
  const gaps = relevantMissingExperience({ master, packet: without('Dual Recovery Rocket System, Project Lead', 'Range Finder'), jobText: posting });
  assert.deepEqual(gaps.map(gap => gap.text), ['Fabricated recovery bay components using precision machining.', 'Assembled ejection hardware.']);
  assert.deepEqual(gaps[0].terms, [stem('machining')]);
  assert.equal(gaps[0].label, 'Dual Recovery Rocket System, Project Lead');
  const feedback = experienceRetryFeedback(gaps, posting);
  assert.match(feedback[0], /The posting asks for "machining"/);
  assert.match(feedback[0], /Fabricated recovery bay components using precision machining\./);
  assert.match(experienceSuggestion(gaps[0], posting), /^Left out "Fabricated recovery bay components/);
});

test('a requirement another kept line already covers does not count', () => {
  // "fabrication" stays on the page through the skills line, so only machining and hardware are missing.
  const gaps = relevantMissingExperience({ master, packet: without('Dual Recovery Rocket System, Project Lead'), jobText: posting });
  assert.ok(gaps.every(gap => !gap.terms.includes(stem('fabrication'))));
  assert.deepEqual(relevantMissingExperience({ master, packet: master, jobText: posting }), [], 'a complete packet has no gaps');
});

test('benefits, scam warnings and company blurbs are not requirements', () => {
  const text = requirementText(posting);
  assert.match(text, /machining, sheet metal/);
  assert.doesNotMatch(text, /recovery|extract payment|commercial|competition/i);
  // The range finder line shares "extract" and "commercial" only with the scam warning.
  const gaps = relevantMissingExperience({ master, packet: without('Range Finder'), jobText: posting });
  assert.deepEqual(gaps, []);
});

test('a posting without requirement headings is read line by line, without long boilerplate paragraphs', () => {
  const plain = 'We need someone with machining experience.\n' + 'Our generous benefits include health, recovery and wellness days. '.repeat(3);
  const text = requirementText(plain);
  assert.match(text, /machining/);
  assert.doesNotMatch(text, /recovery/);
});

test('credential rows are left to the credential check, and the list is capped', () => {
  const gaps = relevantMissingExperience({ master, packet: { resume: [] }, jobText: posting, limit: 1 });
  assert.equal(gaps.length, 1);
  assert.ok(!gaps.some(gap => /OSHA/.test(gap.text)));
  assert.deepEqual(relevantMissingExperience({ master: null, packet: { resume: [] }, jobText: posting }), []);
  assert.deepEqual(relevantMissingExperience({ master, packet: { resume: [] }, jobText: '' }), []);
});
