import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeFormQuestion,
  findPacketAnswer,
  matchFieldOption,
  extractStructuredSections,
  suggestFormAnswers,
} from '../plainhand/form-matching.mjs';
import { knownExtensionIds, PUBLISHED_EXTENSION_IDS } from '../plainhand/local-extension.mjs';

const PROFILE = {
  name: 'Alex Morgan',
  email: 'alex@example.invalid',
  phone: '+1 617 555 0142',
  location: 'Boston, MA',
  links: 'https://linkedin.com/in/alexmorgan https://github.com/alexmorgan',
};

const RESUME_ROWS = [
  {
    section: 'Experience',
    heading: { org: 'Northstar Robotics', title: 'Mechanical Engineering Intern', location: 'Boston, MA', dates: 'May 2025 – Aug 2025' },
    text: 'Designed and tested a lightweight chassis bracket.',
  },
  {
    section: 'Experience',
    heading: { org: 'Northstar Robotics', title: 'Mechanical Engineering Intern', location: 'Boston, MA', dates: 'May 2025 – Aug 2025' },
    text: 'Ran thermal cycling tests with two teammates.',
  },
  {
    section: 'Experience',
    heading: { org: 'Harbor Labs', title: 'Manufacturing Co-op', location: 'Cambridge, MA', dates: 'Jan 2024 – Jun 2024' },
    text: 'Built fixture tooling for assembly line.',
  },
  {
    section: 'Education',
    heading: { org: 'Example University', title: 'B.S. Mechanical Engineering', location: 'Boston, MA', dates: 'Sep 2022 – May 2026' },
    text: 'GPA 3.8',
  },
];

test('normalizeFormQuestion strips required markers, optional tags, and trailing punctuation', () => {
  assert.equal(
    normalizeFormQuestion('Why do you want to work at Acme? * (Required)'),
    normalizeFormQuestion('Why do you want to work at Acme'),
  );
  assert.equal(
    normalizeFormQuestion('Cover note (optional):'),
    'cover note',
  );
});

test('findPacketAnswer matches normalized and lightly rephrased prompts but blocks sensitive labels', () => {
  const answers = [
    { question: 'Why are you interested in Northstar Robotics?', answer: 'Because of the chassis test loop work.' },
    { question: 'What distributed systems reliability project are you proudest of?', answer: 'Rebuilt our queue retry pipeline.' },
    { question: 'Expected salary', answer: '$120,000' },
  ];

  // Exact normalized match with employer asterisk + required tag
  const exact = findPacketAnswer(answers, 'Why are you interested in Northstar Robotics? * (Required)');
  assert.equal(exact?.answer, 'Because of the chassis test loop work.');

  // Lightly rephrased open-ended prompt (>=4 content tokens, high overlap)
  const rephrased = findPacketAnswer(answers, 'Tell us what distributed systems reliability project you are proudest of');
  assert.equal(rephrased?.answer, 'Rebuilt our queue retry pipeline.');

  // Different question never falsely matches
  assert.equal(findPacketAnswer(answers, 'Describe your favorite hobby outside of engineering'), null);

  // Sensitive labels are always refused even if present in packet.answers
  assert.equal(findPacketAnswer(answers, 'Expected salary'), null);
});

test('matchFieldOption maps select-one and combobox values only to declared options', () => {
  const options = ['Yes', 'No', 'United States of America', 'Canada'];
  assert.equal(matchFieldOption(options, 'yes'), 'Yes');
  assert.equal(matchFieldOption(options, 'United States'), 'United States of America');
  assert.equal(matchFieldOption(options, 'Germany'), null);
  assert.equal(matchFieldOption([{ value: 'bs', label: 'B.S. Mechanical Engineering' }], 'b.s. mechanical engineering'), 'B.S. Mechanical Engineering');
});

test('suggestFormAnswers fills structured Work Experience and Education blocks by index while blocking contact/reference leaks', () => {
  const sections = extractStructuredSections(RESUME_ROWS);
  assert.equal(sections.experience.length, 2);
  assert.equal(sections.education.length, 1);

  const fields = [
    // Candidate top-level
    { key: 'name', label: 'Full Name', type: 'text' },
    // Work Experience #1 (index 0)
    { key: 'exp0_title', label: 'Job Title *', type: 'text', sectionContext: { label: 'Work Experience', index: 0, count: 2 } },
    { key: 'exp0_company', label: 'Company', type: 'text', sectionContext: { label: 'Work Experience', index: 0, count: 2 } },
    { key: 'exp0_loc', label: 'Location', type: 'text', sectionContext: { label: 'Work Experience', index: 0, count: 2 } },
    { key: 'exp0_start', label: 'From', type: 'text', sectionContext: { label: 'Work Experience', index: 0, count: 2 } },
    { key: 'exp0_end', label: 'To', type: 'text', sectionContext: { label: 'Work Experience', index: 0, count: 2 } },
    // Work Experience #2 (index 1)
    { key: 'exp1_title', label: 'Role', type: 'text', sectionContext: { label: 'Work Experience', index: 1, count: 2 } },
    { key: 'exp1_company', label: 'Employer Name', type: 'text', sectionContext: { label: 'Work Experience', index: 1, count: 2 } },
    // Blocked fields inside Work Experience & Reference
    { key: 'exp0_mgr_name', label: 'Full Name', type: 'text', sectionContext: { label: 'Work Experience', index: 0, count: 2 } },
    { key: 'exp0_mgr_email', label: 'Email', type: 'email', sectionContext: { label: 'Work Experience', index: 0, count: 2 } },
    { key: 'exp0_salary', label: 'Salary', type: 'text', sectionContext: { label: 'Work Experience', index: 0, count: 2 } },
    { key: 'ref_company', label: 'Company', type: 'text', sectionContext: { label: 'Reference', index: 0, count: 1 } },
    // Education #1 (index 0)
    { key: 'edu0_school', label: 'School or University *', type: 'text', sectionContext: { label: 'Education', index: 0, count: 1 } },
    { key: 'edu0_degree', label: 'Degree', type: 'select-one', options: ['B.A.', 'B.S. Mechanical Engineering', 'M.S.'], sectionContext: { label: 'Education', index: 0, count: 1 } },
    { key: 'edu0_end', label: 'Graduation Date', type: 'text', sectionContext: { label: 'Education', index: 0, count: 1 } },
    // Select-one custom question from packet
    { key: 'heard', label: 'How did you hear about this role? *', type: 'select-one', options: ['Company careers page', 'Referral', 'Other'] },
  ];

  const packet = {
    resume: RESUME_ROWS,
    answers: [
      { question: 'How did you hear about this role?', answer: 'Company careers page' },
    ],
  };

  const answers = suggestFormAnswers(fields, PROFILE, packet, { resumeRows: RESUME_ROWS });
  assert.equal(answers.name, 'Alex Morgan');
  assert.equal(answers.exp0_title, 'Mechanical Engineering Intern');
  assert.equal(answers.exp0_company, 'Northstar Robotics');
  assert.equal(answers.exp0_loc, 'Boston, MA');
  assert.equal(answers.exp0_start, '05/2025');
  assert.equal(answers.exp0_end, '08/2025');
  assert.equal(answers.exp1_title, 'Manufacturing Co-op');
  assert.equal(answers.exp1_company, 'Harbor Labs');
  assert.equal(answers.edu0_school, 'Example University');
  assert.equal(answers.edu0_degree, 'B.S. Mechanical Engineering');
  assert.equal(answers.edu0_end, '05/2026');
  assert.equal(answers.heard, 'Company careers page');

  // Strict safety invariants: never leak candidate contact details, salary, or references
  assert.equal(answers.exp0_mgr_name, undefined);
  assert.equal(answers.exp0_mgr_email, undefined);
  assert.equal(answers.exp0_salary, undefined);
  assert.equal(answers.ref_company, undefined);
});

test('knownExtensionIds defaults to the published Chrome Web Store ID while still honoring explicit empty override', () => {
  assert.ok(knownExtensionIds(undefined).has(PUBLISHED_EXTENSION_IDS));
  assert.equal(knownExtensionIds('').size, 0);
});
