// Master-resume parsing regressions from a new-user audit with a fictional persona.
//
// The master resume check reads roles, credentials, degrees and results out of the
// candidate's own resume and chat. These tests pin the layouts a real resume uses, the
// credential and degree false matches, and the false alarms on the Profile card. All
// data is fictional.
import test from 'node:test';
import assert from 'node:assert/strict';
import { masterCompleteness, completeMasterResume, credentialIndex, namesCredential, sourceRoleLines, splitTopLevelCommas } from '../plainhand/master-completeness.mjs';
import { verifyHeadings } from '../plainhand/resume-format.mjs';
import { headingOnlyRow } from '../plainhand/workflow.mjs';
import { gapAddressed } from '../plainhand/career-gaps.mjs';
import { masterCoverage } from '../plainhand/standard.mjs';
import { titleCaseName, contactFromResume } from '../plainhand/web/ui/resume-contact.mjs';
import { failedMasterTask } from '../plainhand/web/ui/master-status.mjs';

const roles = text => masterCompleteness([{ id: 'cv', text }], []).roles.map(({ org, title, dates }) => ({ org, title, dates }));
const only = (text, expected) => assert.deepEqual(roles(text), [expected], text);
const BRIGHT = { org: 'Brightline Payroll', title: 'Customer Success Manager' };

test('role layout: employer and city on one line, then title | dates (the audit blocker)', () => {
  const found = masterCompleteness([{ id: 'cv', text: 'EXPERIENCE\nBrightline Payroll, Chicago, IL\nCustomer Success Manager | Mar 2022 - Jun 2025' }], []).roles;
  assert.equal(found.length, 1);
  assert.equal(found[0].org, 'Brightline Payroll');
  assert.equal(found[0].title, 'Customer Success Manager');
  assert.equal(found[0].dates, 'Mar 2022 - Jun 2025', 'the date range is one unit, never split at its own dash');
  assert.equal(found[0].start, 2022);
  assert.equal(found[0].end, 2025);
  only('EXPERIENCE\nBrightline Payroll, Chicago, IL\nCustomer Success Manager, Mid-Market | Mar 2022 - Jun 2025', { org: 'Brightline Payroll', title: 'Customer Success Manager, Mid-Market', dates: 'Mar 2022 - Jun 2025' });
});

test('role layout: Org, Title, Month YYYY – Month YYYY on one line', () => {
  only('EXPERIENCE\nBrightline Payroll, Customer Success Manager, March 2022 – June 2025', { ...BRIGHT, dates: 'March 2022 – June 2025' });
  only('EXPERIENCE\nCustomer Success Manager, Brightline Payroll, March 2022 – June 2025', { ...BRIGHT, dates: 'March 2022 – June 2025' });
});

test('role layout: three lines, Org / Title / dates', () => {
  only('EXPERIENCE\nBrightline Payroll\nCustomer Success Manager\nMar 2022 - Jun 2025\n- Ran QBRs for 20 accounts', { ...BRIGHT, dates: 'Mar 2022 - Jun 2025' });
  only('EXPERIENCE\nBrightline Payroll, Chicago, IL\nCustomer Success Manager\nMar 2022 – Jun 2025', { ...BRIGHT, dates: 'Mar 2022 – Jun 2025' });
});

test('role layout: Org — Title — dates with em and en dashes, "to", and hyphens', () => {
  only('EXPERIENCE\nBrightline Payroll — Customer Success Manager — Mar 2022 — Jun 2025', { ...BRIGHT, dates: 'Mar 2022 — Jun 2025' });
  only('EXPERIENCE\nBrightline Payroll – Customer Success Manager – Mar 2022 – Jun 2025', { ...BRIGHT, dates: 'Mar 2022 – Jun 2025' });
  only('EXPERIENCE\nBrightline Payroll — Customer Success Manager — Mar 2022 to Jun 2025', { ...BRIGHT, dates: 'Mar 2022 to Jun 2025' });
  only('EXPERIENCE\nBrightline Payroll - Customer Success Manager - Mar 2022 - Jun 2025', { ...BRIGHT, dates: 'Mar 2022 - Jun 2025' });
  only('EXPERIENCE\nBrightline Payroll | Customer Success Manager | 2022-2025', { ...BRIGHT, dates: '2022-2025' });
});

test('role layout: Title at Org (dates), and Present / Current', () => {
  only('EXPERIENCE\nCustomer Success Manager at Brightline Payroll (Mar 2022 - Jun 2025)', { ...BRIGHT, dates: 'Mar 2022 - Jun 2025' });
  const present = masterCompleteness([{ id: 'cv', text: 'EXPERIENCE\nCustomer Success Manager at Brightline Payroll (Mar 2022 - Present)' }], []).roles[0];
  assert.equal(present.ongoing, true);
  const current = masterCompleteness([{ id: 'cv', text: 'EXPERIENCE\nBrightline Payroll — Customer Success Manager — Mar 2022 – Current' }], []).roles[0];
  assert.equal(current.ongoing, true);
  assert.equal(current.end, null);
});

test('role layout: two titles under one employer keep that employer, and unsectioned headings still read', () => {
  const found = roles('EXPERIENCE\nTallgrass Fleet Software, Milwaukee, WI\nImplementation Consultant | Jan 2021 - Feb 2022\nCustomer Onboarding Specialist | Aug 2019 - Dec 2020\n- Led 34 implementations');
  assert.deepEqual(found, [
    { org: 'Tallgrass Fleet Software', title: 'Implementation Consultant', dates: 'Jan 2021 - Feb 2022' },
    { org: 'Tallgrass Fleet Software', title: 'Customer Onboarding Specialist', dates: 'Aug 2019 - Dec 2020' },
  ]);
  only('Brightline Payroll — Customer Success Manager — 2022 to 2025', { ...BRIGHT, dates: '2022 to 2025' });
});

test('a full fictional resume yields every role with its title and dates', () => {
  const resume = `DANA EXAMPLE
Springfield, IL | (555) 010-0147 | dana@example.com

EXPERIENCE

Brightline Payroll, Chicago, IL
Customer Success Manager, Mid-Market | Mar 2022 - Jun 2025
- Managed a book of 62 mid-market accounts

Tallgrass Fleet Software, Milwaukee, WI
Implementation Consultant | Jan 2021 - Feb 2022
Customer Onboarding Specialist | Aug 2019 - Dec 2020
- Wrote 14 help-center articles

Harbor Street Bank, Milwaukee, WI
Client Service Representative | Jun 2017 - Jul 2019
- Trained 4 new reps

EDUCATION
B.A. Communication, Example University, 2017

CERTIFICATIONS
Salesforce Certified Associate (2025)`;
  const report = masterCompleteness([{ id: 'cv', text: resume }], []);
  assert.deepEqual(report.roles.map(role => [role.org, role.title, role.dates]), [
    ['Brightline Payroll', 'Customer Success Manager, Mid-Market', 'Mar 2022 - Jun 2025'],
    ['Tallgrass Fleet Software', 'Implementation Consultant', 'Jan 2021 - Feb 2022'],
    ['Tallgrass Fleet Software', 'Customer Onboarding Specialist', 'Aug 2019 - Dec 2020'],
    ['Harbor Street Bank', 'Client Service Representative', 'Jun 2017 - Jul 2019'],
  ]);
  assert.equal(report.certifications.length, 1);
  assert.equal(report.degrees.length, 1);
  assert.equal(report.degrees[0].text, 'B.A. Communication, Example University, 2017');
});

test('a line that cannot be read with confidence is not a role, and prose is never a heading', () => {
  assert.deepEqual(roles('EXPERIENCE\nI led the 2019 migration from March 2019 - June 2019 and trained the whole team afterwards.'), []);
  assert.deepEqual(roles('EXPERIENCE\nCustomer Success Manager | Mar 2022 - Jun 2025'), [], 'a title with no employer anywhere is not a heading');
  assert.deepEqual(roles('EXPERIENCE\n- Won the 2019 regional award for onboarding'), []);
  assert.deepEqual(roles('EXPERIENCE\nCareer break | Aug 2025 - Oct 2025'), [], 'a dated career break is a gap, not a job');
  assert.deepEqual(roles('EXPERIENCE\nCareer break for family care\nAug 2025 - Oct 2025'), []);
});

test('completeMasterResume adds a missing role as a heading that matches its source, never a bogus one', () => {
  const text = 'EXPERIENCE\nBrightline Payroll, Chicago, IL\nCustomer Success Manager | Mar 2022 - Jun 2025\n- Ran QBRs for 20 accounts';
  const sources = [{ id: 'cv', text }];
  const done = completeMasterResume(sources, []);
  assert.equal(done.added.length, 1);
  const [row] = done.added;
  assert.deepEqual(row.heading, { org: 'Brightline Payroll', title: 'Customer Success Manager', location: 'Chicago, IL', dates: 'Mar 2022 - Jun 2025' });
  assert.ok(text.includes(row.evidence[0].quote), 'the evidence quote is exact source text');
  assert.ok(/Brightline Payroll/.test(row.evidence[0].quote) && /Customer Success Manager/.test(row.evidence[0].quote), 'the quote names both employer and title');
  assert.equal(masterCompleteness(sources, done.resume).counts.roles.missing, 0);
  // A role the parser cannot read adds nothing.
  assert.equal(completeMasterResume([{ id: 'cv', text: 'EXPERIENCE\nCustomer Success Manager | Mar 2022 - Jun 2025' }], []).added.length, 0);
});

test('a master that states the role without the city still holds it', () => {
  const sources = [{ id: 'cv', text: 'EXPERIENCE\nBrightline Payroll, Chicago, IL\nCustomer Success Manager | Mar 2022 - Jun 2025' }];
  const master = [{ section: 'Experience', heading: { org: 'Brightline Payroll', title: 'Customer Success Manager', location: '', dates: 'Mar 2022 to Jun 2025' }, text: 'Ran QBRs.' }];
  assert.equal(masterCompleteness(sources, master).counts.roles.missing, 0);
});

// --- Credentials and degrees ------------------------------------------------------

test('a chat sentence that only mentions the word "certification" is not a credential', () => {
  const chat = "I'm comfortable with it being described as a career break for family care and certification, but I'd rather not go into detail.";
  const report = masterCompleteness([{ id: 'interview', text: chat }], []);
  assert.deepEqual(report.certifications, []);
  assert.deepEqual(report.degrees, []);
  assert.equal(completeMasterResume([{ id: 'interview', text: chat }], []).added.length, 0, 'no row is added from it');
  for (const sentence of ['Certification was on my list for next year.', "I'm studying for a certification and plan to take it in spring.", 'My certification plans are still open.', 'That is a licensing question for the lawyer.']) {
    assert.equal(namesCredential(sentence), false, sentence);
  }
});

test('a chat sentence that names a credential is one', () => {
  for (const sentence of [
    'I also finished the Salesforce Certified Associate certification in September 2025.',
    'I earned a Lean Six Sigma Green Belt certification in 2019.',
    'I am PMP certified since 2021.',
    'I hold the Example Cloud Practitioner certificate (2024).',
  ]) {
    assert.equal(namesCredential(sentence), true, sentence);
    const report = masterCompleteness([{ id: 'interview', text: sentence }], []);
    assert.equal(report.certifications.length, 1, sentence);
    assert.equal(report.degrees.length, 0, sentence);
  }
});

test('"Associate" is a degree only in degree context', () => {
  const credential = masterCompleteness([{ id: 'cv', text: 'CERTIFICATIONS\nSalesforce Certified Associate (2025)' }], []);
  assert.deepEqual(credential.certifications.map(item => item.text), ['Salesforce Certified Associate (2025)'], 'section context wins');
  assert.deepEqual(credential.degrees, []);
  const inChat = masterCompleteness([{ id: 'interview', text: 'I hold a Salesforce Certified Associate credential (2025).' }], []);
  assert.equal(inChat.certifications.length, 1);
  assert.equal(inChat.degrees.length, 0);
  for (const degree of ['Associate of Arts, Example College, 2014', 'Associate in Applied Science, Example College, 2014', 'A.A.S. Nursing, Example College, 2014', "Associate's degree, Example College, 2014"]) {
    const report = masterCompleteness([{ id: 'cv', text: `EDUCATION\n${degree}` }], []);
    assert.equal(report.degrees.length, 1, degree);
    assert.equal(report.certifications.length, 0, degree);
  }
  // Not degrees: a state code, a software name, a job level.
  for (const text of ['I live in Boston, MA and work remotely.', 'I use MS Office every day for reports.', 'I was a sales associate at a store.', 'I wrote a master resume with my agent.']) {
    assert.deepEqual(masterCompleteness([{ id: 'interview', text }], []).degrees, [], text);
  }
  assert.equal(masterCompleteness([{ id: 'interview', text: 'I hold an MS in Statistics from Example University.' }], []).degrees.length, 1);
});

test('a resume certification ends up in the master', () => {
  const resume = 'EXPERIENCE\nBrightline Payroll — Customer Success Manager — 2022 to 2025\n\nCERTIFICATIONS\nSalesforce Certified Associate (2025)';
  const chat = 'I also finished the Salesforce Certified Associate certification in September 2025.';
  const sources = [{ id: 'cv', text: resume }, { id: 'interview', text: chat }];
  const done = completeMasterResume(sources, []);
  const certifications = done.resume.filter(entry => entry.section === 'Certifications');
  assert.equal(certifications.length, 1, 'the resume line and the same credential told in chat make one row');
  assert.equal(certifications[0].text, 'Salesforce Certified Associate (2025)');
  assert.ok(resume.includes(certifications[0].evidence[0].quote));
  assert.equal(done.completeness.counts.certifications.missing, 0);
});

// --- Card false alarms --------------------------------------------------------------

test('a redacted contact line is not a missing resume line', () => {
  const resume = 'DANA EXAMPLE\nChicago, IL | [phone withheld] | [email withheld]\nCustomer success manager with six years in onboarding and renewals for payroll software.';
  const missing = masterCoverage(resume, [{ section: 'Summary', text: 'Customer success manager with six years in onboarding and renewals for payroll software.' }]).missing;
  assert.deepEqual(missing, []);
  const real = masterCoverage('Chicago, IL | (312) 555-0147 | dana@example.com\nBuilt dashboards for the onboarding team every quarter.', []);
  assert.deepEqual(real.missing, ['Built dashboards for the onboarding team every quarter.'], 'a real omission is still reported');
});

test('honest-gap sentences are not results the master must repeat', () => {
  const chat = [
    "I can't say how much each piece contributed, so please don't claim the health score caused the 94%.",
    "I've never managed true enterprise accounts; my largest account was about $310K ARR.",
    "I don't know the contract value, but it was over 20 seats.",
    'I raised retention from 88% to 94% on my book of 62 accounts.',
    "I never missed a renewal target and closed $2M in expansion.",
  ].join(' ');
  const results = masterCompleteness([{ id: 'interview', text: chat }], []).results.map(item => item.text);
  assert.deepEqual(results, ['I raised retention from 88% to 94% on my book of 62 accounts.', 'I never missed a renewal target and closed $2M in expansion.']);
});

test('a result in reworded form is found, with arrows and percent signs normalised', () => {
  const master = [
    { section: 'Experience', heading: { org: 'Brightline Payroll', title: 'Customer Success Manager', location: '', dates: '2022 to 2025' }, text: 'Increased gross revenue retention on the book from 88% (FY2023) to 94% (FY2024).' },
    { section: 'Experience', heading: { org: 'Brightline Payroll', title: 'Customer Success Manager', location: '', dates: '2022 to 2025' }, text: 'Managed a book of 62 mid-market accounts (~$4.1M ARR).' },
    { section: 'Experience', heading: { org: 'Harbor Street Bank', title: 'Client Service Representative', location: '', dates: '2017 to 2019' }, text: 'Handled ~60 inbound calls/day.' },
    { section: 'Experience', heading: { org: 'Harbor Street Bank', title: 'Client Service Representative', location: '', dates: '2017 to 2019' }, text: 'Earned a 4.8/5 CSAT in 2018.' },
  ];
  for (const text of [
    'GRR 88→94',
    'Increased gross revenue retention from 88% to 94% (FY23 to FY24)',
    'I also raised gross revenue retention on my book of 62 mid-market accounts (about $4.1M ARR) from 88% in FY2023 to 94% in FY2024.',
    'Handled ~60 inbound calls/day; 4.8/5 CSAT in 2018',
  ]) {
    const report = masterCompleteness([{ id: /^Handled/.test(text) ? 'cv' : 'interview', text }], master);
    assert.deepEqual(report.results.filter(item => !item.present).map(item => item.text), [], text);
  }
});

test('a real omission is still reported: a number the master does not state', () => {
  const master = [{ section: 'Experience', heading: { org: 'Brightline Payroll', title: 'Customer Success Manager', location: '', dates: '2022 to 2025' }, text: 'Increased gross revenue retention from 88% to 91%.' }];
  const missing = masterCompleteness([{ id: 'interview', text: 'Increased gross revenue retention from 88% to 94% (FY23 to FY24).' }], master).missing;
  assert.equal(missing.length, 1, 'a different number is not the same result');
  const dropped = masterCompleteness([{ id: 'cv', text: 'EXPERIENCE\nBrightline Payroll — Customer Success Manager — 2022 to 2025\n- Cut time to first payroll from 41 to 26 days' }], master);
  assert.deepEqual(dropped.results.map(item => item.present), [false]);
  assert.equal(dropped.roles[0].present, true);
});

// --- Banner and name -----------------------------------------------------------------

test('the failed-master banner clears once a newer master run succeeded', () => {
  const failed = { kind: 'standard', status: 'failed', createdAt: '2026-12-06T10:00:00.000Z', finishedAt: '2026-12-06T10:05:00.000Z', message: 'The factual review found issues' };
  const complete = { kind: 'standard', status: 'complete', createdAt: '2026-12-06T10:10:00.000Z', finishedAt: '2026-12-06T10:15:00.000Z' };
  assert.equal(failedMasterTask({ tasks: [failed], standard: null })?.message, failed.message, 'a failed first attempt is shown');
  assert.equal(failedMasterTask({ tasks: [complete, failed], standard: { createdAt: '2026-12-06T10:15:00.000Z' } }), null, 'a later success hides it');
  // Order is not trusted: a master written after the failure started also hides it.
  assert.equal(failedMasterTask({ tasks: [failed, complete], standard: { createdAt: '2026-12-06T10:15:00.000Z' } }), null);
  // A failed revision after a good master is still shown: the earlier version is unchanged.
  const revision = { ...failed, createdAt: '2026-12-06T10:20:00.000Z', finishedAt: '2026-12-06T10:25:00.000Z' };
  assert.equal(failedMasterTask({ tasks: [revision, complete, failed], standard: { createdAt: '2026-12-06T10:15:00.000Z' } })?.createdAt, revision.createdAt);
  assert.equal(failedMasterTask({ tasks: [{ ...revision, status: 'running' }, complete], standard: { createdAt: '2026-12-06T10:15:00.000Z' } }), null, 'a run in progress replaces it');
});

test('an all-caps name is title-cased on import, and a typed name is left alone', () => {
  assert.equal(titleCaseName('DANA WHITFIELD'), 'Dana Whitfield');
  assert.equal(titleCaseName('JOHN MCDONALD'), 'John McDonald');
  assert.equal(titleCaseName("SINEAD O'NEIL"), "Sinead O'Neil");
  assert.equal(titleCaseName('ANNA SMITH-JONES'), 'Anna Smith-Jones');
  assert.equal(titleCaseName('ANA DE LA CRUZ'), 'Ana de la Cruz');
  assert.equal(titleCaseName('JAMES T. KIRK III'), 'James T. Kirk III');
  for (const typed of ['Dana McDonald', 'DeShawn Wright', "Sinead O'Neil", 'Ana de la Cruz', 'dana whitfield']) assert.equal(titleCaseName(typed), typed);
  assert.equal(contactFromResume('DANA WHITFIELD\nChicago, IL | dana@example.com\n').name, 'Dana Whitfield');
  assert.equal(contactFromResume('Dana McDonald\nChicago, IL\n').name, 'Dana McDonald');
});

test('parenthesized locations on role lines stay balanced and never inject duplicate malformed orgs', () => {
  const cv = [
    'EXPERIENCE',
    'Design Intern, Example Motors (Pune)    May 2025 – Jul 2025',
    '• Built and tested a 3D-printed battery bracket that cut assembly time by 20%.',
    'Software Engineer, Acme Corp (San Francisco, CA) — Jan 2023 – Apr 2025',
    '• Shipped a new API.',
    'Analyst, International Business Machines (IBM) | 2021 – 2022',
    '• Built reports.',
  ].join('\n');
  const sources = [{ id: 'cv', text: cv }];
  const roles = sourceRoleLines(sources)[0].roles;
  assert.equal(roles.length, 3);
  assert.deepEqual(
    roles.map(r => ({ org: r.org, title: r.title, location: r.location, dates: r.dates })),
    [
      { org: 'Example Motors', title: 'Design Intern', location: 'Pune', dates: 'May 2025 – Jul 2025' },
      { org: 'Acme Corp', title: 'Software Engineer', location: 'San Francisco, CA', dates: 'Jan 2023 – Apr 2025' },
      { org: 'International Business Machines (IBM)', title: 'Analyst', location: '', dates: '2021 – 2022' },
    ],
  );
  const draft = [
    { section: 'Experience', heading: { org: 'Example Motors', title: 'Design Intern', location: 'Pune', dates: 'May 2025 – Jul 2025' }, text: 'Built and tested a 3D-printed battery bracket that cut assembly time by 20%.', evidence: [{ sourceId: 'cv', quote: 'Built and tested a 3D-printed battery bracket that cut assembly time by 20%.' }] },
    { section: 'Experience', heading: { org: 'Acme Corp', title: 'Software Engineer', location: 'San Francisco, CA', dates: 'Jan 2023 – Apr 2025' }, text: 'Shipped a new API.', evidence: [{ sourceId: 'cv', quote: 'Shipped a new API.' }] },
    { section: 'Experience', heading: { org: 'International Business Machines (IBM)', title: 'Analyst', location: '', dates: '2021 – 2022' }, text: 'Built reports.', evidence: [{ sourceId: 'cv', quote: 'Built reports.' }] },
  ];
  const completed = completeMasterResume(sources, draft);
  assert.equal(completed.added.length, 0, 'cleanly separated org/location must not trigger a duplicate heading');
  assert.equal(completed.completeness.counts.roles.missing, 0);
});

test('splitTopLevelCommas never splits inside brackets and keeps entity suffixes on the employer', () => {
  assert.deepEqual(splitTopLevelCommas('Software Engineer, Acme Corp (San Francisco, CA)'), ['Software Engineer', 'Acme Corp (San Francisco, CA)']);
  assert.deepEqual(splitTopLevelCommas('Senior Engineer (Backend, Infra), Acme [EU, Remote]'), ['Senior Engineer (Backend, Infra)', 'Acme [EU, Remote]']);
  assert.deepEqual(splitTopLevelCommas('Engineer, Acme, Inc.'), ['Engineer', 'Acme, Inc.']);
  for (const suffix of ['Inc', 'LLC', 'L.L.C.', 'Ltd.', 'Ltd', 'Corp.', 'Corp', 'Co.', 'PLC', 'GmbH', 'S.A.', 'B.V.', 'Pvt. Ltd.', 'Pty Ltd']) {
    assert.deepEqual(splitTopLevelCommas(`Engineer, Acme, ${suffix}`), ['Engineer', `Acme, ${suffix}`], suffix);
  }
});

test('role headings: parenthesized locations, Unicode cities, abbreviations, qualifiers and entity suffixes', () => {
  const cases = [
    ['Design Intern, Example Motors (Pune)    May 2025 – Jul 2025', { org: 'Example Motors', title: 'Design Intern', location: 'Pune' }],
    ['Senior Engineer (Backend), Acme Corp (NYC) — 2022 – 2024', { org: 'Acme Corp', title: 'Senior Engineer (Backend)', location: 'NYC' }],
    ['Data Engineer, Nubank (São Paulo) | 2021 – 2023', { org: 'Nubank', title: 'Data Engineer', location: 'São Paulo' }],
    ['Systems Engineer, Siemens (München) — 2020 – 2022', { org: 'Siemens', title: 'Systems Engineer', location: 'München' }],
    ['Platform Engineer, Example Bank (Zürich) — 2018 – 2020', { org: 'Example Bank', title: 'Platform Engineer', location: 'Zürich' }],
    ['Engineer, Initech (Bengaluru, Karnataka, India) — 2019 – 2020', { org: 'Initech', title: 'Engineer', location: 'Bengaluru, Karnataka, India' }],
    ['Support Engineer, Acme (Remote) — 2019 – 2020', { org: 'Acme', title: 'Support Engineer', location: 'Remote' }],
    ['Account Executive, Acme (Enterprise) — 2022 – 2024', { org: 'Acme (Enterprise)', title: 'Account Executive', location: '' }],
    ['Engineer, Acme (Contract) — 2022 – 2024', { org: 'Acme (Contract)', title: 'Engineer', location: '' }],
    ['Engineer, Acme (Cloud Platform) — 2022 – 2024', { org: 'Acme (Cloud Platform)', title: 'Engineer', location: '' }],
    ['Engineer, Acme, Inc. — 2021 – 2023', { org: 'Acme, Inc.', title: 'Engineer', location: '' }],
    ['Engineer, Acme Holdings, LLC — 2021 – 2023', { org: 'Acme Holdings, LLC', title: 'Engineer', location: '' }],
    ['Analyst, International Business Machines (IBM) | 2021 – 2022', { org: 'International Business Machines (IBM)', title: 'Analyst', location: '' }],
    ['Cloud Architect, Amazon Web Services (AWS) | 2021 – 2022', { org: 'Amazon Web Services (AWS)', title: 'Cloud Architect', location: '' }],
    ['Product Manager, Acme (UK) Ltd — 2021 – 2023', { org: 'Acme (UK) Ltd', title: 'Product Manager', location: '' }],
    ['Senior Engineer (Backend, Infra), Acme Corp (San Francisco, CA) — 2022 – 2024', { org: 'Acme Corp', title: 'Senior Engineer (Backend, Infra)', location: 'San Francisco, CA' }],
  ];
  for (const [line, expected] of cases) {
    const found = sourceRoleLines([{ id: 'cv', text: `EXPERIENCE\n${line}` }])[0].roles.map(({ org, title, location }) => ({ org, title, location }));
    assert.deepEqual(found, [expected], line);
  }
});

// --- Round 2 audit: international headings, partner firms, teams, CJK, duplicate roles ---

const heading = line => sourceRoleLines([{ id: 'cv', text: `EXPERIENCE\n${line}` }])[0].roles.map(({ org, title, location, dates }) => ({ org, title, location, dates }));

test('non-US cities, countries and work modes after the employer are a location, never the employer', () => {
  const cases = [
    ['Engineer, Siemens AG, Munich, Germany, 2010 - 2012', { org: 'Siemens AG', title: 'Engineer', location: 'Munich, Germany', dates: '2010 - 2012' }],
    ['Lead Engineer, Tata Consultancy Services Pvt. Ltd., Pune, 2015 - 2019', { org: 'Tata Consultancy Services Pvt. Ltd.', title: 'Lead Engineer', location: 'Pune', dates: '2015 - 2019' }],
    ['Software Engineer, Shopify, Toronto, Canada, 2019 - 2021', { org: 'Shopify', title: 'Software Engineer', location: 'Toronto, Canada', dates: '2019 - 2021' }],
    ['Analyst, Goldman Sachs, Remote, 2020 - 2022', { org: 'Goldman Sachs', title: 'Analyst', location: 'Remote', dates: '2020 - 2022' }],
    ['Engineer, Acme, Hybrid, 2020 - 2022', { org: 'Acme', title: 'Engineer', location: 'Hybrid', dates: '2020 - 2022' }],
    ['Engineer, Acme, Berlin, Germany — 2020 – 2022', { org: 'Acme', title: 'Engineer', location: 'Berlin, Germany', dates: '2020 – 2022' }],
    ['Engineer, Acme Rockets, Smallville, Germany, 2010 - 2012', { org: 'Acme Rockets', title: 'Engineer', location: 'Smallville, Germany', dates: '2010 - 2012' }],
    ['Engineer, Foo GmbH, Ulm, 2010 - 2012', { org: 'Foo GmbH', title: 'Engineer', location: 'Ulm', dates: '2010 - 2012' }],
  ];
  for (const [line, expected] of cases) assert.deepEqual(heading(line), [expected], line);
  // A known city that is the only possible employer stays the employer field; nothing is peeled away from a bare title.
  assert.deepEqual(heading('Engineer, Germany, 2010 - 2012').map(role => role.title), ['Engineer']);
});

test('comma-containing partner firms stay one employer', () => {
  const cases = [
    ['Manager, Smith, Jones & Co., London, UK, 2018 - 2020', { org: 'Smith, Jones & Co.', title: 'Manager', location: 'London, UK', dates: '2018 - 2020' }],
    ['Manager, Smith, Jones & Co., 2018 - 2020', { org: 'Smith, Jones & Co.', title: 'Manager', location: '', dates: '2018 - 2020' }],
    ['Associate, Cravath, Swaine & Moore LLP, New York, NY, 2015 - 2018', { org: 'Cravath, Swaine & Moore LLP', title: 'Associate', location: 'New York, NY', dates: '2015 - 2018' }],
    ['Associate, Skadden, Arps, Slate, Meagher & Flom, 2012 - 2015', { org: 'Skadden, Arps, Slate, Meagher & Flom', title: 'Associate', location: '', dates: '2012 - 2015' }],
  ];
  for (const [line, expected] of cases) assert.deepEqual(heading(line), [expected], line);
  assert.deepEqual(splitTopLevelCommas('Manager, Smith, Jones & Co.'), ['Manager', 'Smith, Jones & Co.']);
  // Without a title on the line, an employer and its department are not merged into one firm.
  assert.deepEqual(splitTopLevelCommas('Acme, Sales & Marketing'), ['Acme', 'Sales & Marketing']);
});

test('a parenthesized team or department is part of the employer, a parenthesized place is a location', () => {
  for (const team of ['Security', 'Platform', 'Cloud', 'Payments', 'Infra', 'AI', 'Contract', 'Data']) {
    assert.deepEqual(heading(`Engineer, Acme (${team}), 2020 - 2022`), [{ org: `Acme (${team})`, title: 'Engineer', location: '', dates: '2020 - 2022' }], team);
    assert.deepEqual(heading(`Engineer, Acme (${team}) — 2020 – 2022`).map(role => role.location), [''], team);
  }
  for (const place of ['Remote', 'NYC', 'San Francisco, CA', 'London, UK', 'Pune', 'Tokyo']) {
    assert.deepEqual(heading(`Engineer, Acme (${place}) — 2020 – 2022`), [{ org: 'Acme', title: 'Engineer', location: place, dates: '2020 – 2022' }], place);
  }
});

test('Japanese role headings read with Unicode-aware confidence and East Asian dates', () => {
  assert.deepEqual(heading('シニアソフトウェアエンジニア | 株式会社サンプル | 2021年4月 - 現在'), [{ org: '株式会社サンプル', title: 'シニアソフトウェアエンジニア', location: '', dates: '4/2021 - Present' }]);
  assert.deepEqual(heading('ソフトウェアエンジニア, 株式会社テック, 東京, 2020 - 2023'), [{ org: '株式会社テック', title: 'ソフトウェアエンジニア', location: '東京', dates: '2020 - 2023' }]);
  const [role] = masterCompleteness([{ id: 'cv', text: 'EXPERIENCE\nシニアソフトウェアエンジニア | 株式会社サンプル | 2021年4月 - 現在' }], []).roles;
  assert.equal(role.start, 2021);
  assert.equal(role.ongoing, true);
  // The completed master holds the role it added, with its exact source line as evidence.
  const sources = [{ id: 'cv', text: 'EXPERIENCE\nシニアソフトウェアエンジニア | 株式会社サンプル | 2021年4月 - 現在' }];
  const done = completeMasterResume(sources, []);
  assert.equal(done.added.length, 1);
  assert.ok(sources[0].text.includes(done.added[0].evidence[0].quote));
  assert.equal(done.completeness.counts.roles.missing, 0);
});

test('duplicate-role safety net: a master row with the same dates and an employer or title on the source line is not duplicated', () => {
  // "Smallville" is an unknown place the parser cannot tell from an employer, so it reads the
  // line differently from the master; the master still states the job.
  const sources = [{ id: 'cv', text: 'EXPERIENCE\nEngineer, Acme Rockets, Smallville, 2010 - 2012' }];
  const master = [{ section: 'Experience', heading: { org: 'Acme Rockets', title: 'Engineer', location: 'Smallville', dates: '2010 - 2012' }, text: 'Built engines.' }];
  assert.equal(masterCompleteness(sources, master).counts.roles.missing, 1, 'the parser reads the heading differently from the master');
  const done = completeMasterResume(sources, master);
  assert.equal(done.added.length, 0, 'no second row for a role the master already holds');
  assert.equal(done.resume.length, 1);
  // Title match with the same dates counts too.
  const byTitle = [{ section: 'Experience', heading: { org: 'Acme Rocket Co', title: 'Engineer', location: '', dates: '2010 – 2012' }, text: '' }];
  assert.equal(completeMasterResume(sources, byTitle).added.length, 0);
  // Different dates: the role is genuinely missing and still added.
  const otherDates = [{ section: 'Experience', heading: { org: 'Acme Rockets', title: 'Engineer', location: '', dates: '2014 - 2016' }, text: '' }];
  assert.equal(completeMasterResume(sources, otherDates).added.length, 1);
  // Same dates, but neither employer nor title appears on the source line: still added.
  const unrelated = [{ section: 'Experience', heading: { org: 'Globex', title: 'Accountant', location: '', dates: '2010 - 2012' }, text: '' }];
  assert.equal(completeMasterResume(sources, unrelated).added.length, 1);
});

// --- Round 3 audit: sequential same-year roles, CJK layouts, partner firms, places, months ---

test('duplicate-role safety net keeps sequential same-year roles at one employer', () => {
  const sources = [{ id: 'cv', text: 'EXPERIENCE\nEngineer, Acme, Jan 2023 - Mar 2023\nAnalyst, Acme, Apr 2023 - Jun 2023' }];
  const master = [{ section: 'Experience', heading: { org: 'Acme', title: 'Engineer', location: '', dates: 'Jan 2023 - Mar 2023' }, text: '' }];
  const report = masterCompleteness(sources, master);
  assert.deepEqual(report.missing.filter(item => item.kind === 'role').map(item => item.title), ['Analyst']);
  const done = completeMasterResume(sources, master);
  assert.deepEqual(done.added.map(row => row.heading.title), ['Analyst'], 'the later role is added, not swallowed by the earlier one');
  assert.equal(done.added[0].heading.dates, 'Apr 2023 - Jun 2023');
  assert.equal(done.completeness.counts.roles.missing, 0);
  // Different titles at one employer stay two jobs even when the years and the months agree.
  const sameDatesOtherTitle = [{ section: 'Experience', heading: { org: 'Acme', title: 'Intern', location: '', dates: 'Apr 2023 - Jun 2023' }, text: '' }];
  assert.equal(completeMasterResume([{ id: 'cv', text: 'EXPERIENCE\nSoftware Engineer, Acme, Apr 2023 - Jun 2023' }], sameDatesOtherTitle).added.length, 1);
  // Different months with the same title are different stints, too.
  const otherMonths = [{ section: 'Experience', heading: { org: 'Acme', title: 'Analyst', location: '', dates: 'Jan 2023 - Mar 2023' }, text: '' }];
  assert.equal(completeMasterResume([{ id: 'cv', text: 'EXPERIENCE\nAnalyst, Acme, Apr 2023 - Jun 2023' }], otherMonths).added.length, 1);
});

test('duplicate-role safety net still suppresses the same job written with another location format', () => {
  const sources = [{ id: 'cv', text: 'EXPERIENCE\nEngineer, Acme Rockets, Smallville, Jan 2023 - Mar 2023' }];
  const master = [{ section: 'Experience', heading: { org: 'Acme Rockets', title: 'Engineer', location: 'Smallville, Kansas', dates: 'Jan 2023 – Mar 2023' }, text: '' }];
  assert.equal(completeMasterResume(sources, master).added.length, 0);
  // A year-only master row is the same job only when the titles agree.
  const yearOnly = [{ section: 'Experience', heading: { org: 'Acme Rockets', title: 'Engineer', location: '', dates: '2023' }, text: '' }];
  assert.equal(completeMasterResume(sources, yearOnly).added.length, 0);
  const yearOnlyUntitled = [{ section: 'Experience', heading: { org: 'Acme Rockets', title: '', location: '', dates: '2023' }, text: '' }];
  assert.equal(completeMasterResume(sources, yearOnlyUntitled).added.length, 1, 'an untitled row needs the exact same dates');
});

test('Japanese three-line roles and CJK section headings read like inline ones', () => {
  for (const section of ['職歴', '職務経歴', '工作经历', '工作经验', '경력']) {
    const text = `${section}\n株式会社サンプル\nシニアソフトウェアエンジニア\n2021年4月 - 現在\n- 決済APIのレイテンシを40%削減`;
    const [found] = sourceRoleLines([{ id: 'cv', text }]);
    assert.deepEqual(found.roles.map(({ org, title, dates }) => ({ org, title, dates })), [{ org: '株式会社サンプル', title: 'シニアソフトウェアエンジニア', dates: '4/2021 - Present' }], section);
    // Under a recognized experience heading, the bullet is a result of that role.
    assert.ok(masterCompleteness([{ id: 'cv', text }], []).results.some(item => item.text.includes('40%')), section);
  }
});

test('employer-first partner firms and a firm on its own line stay one employer', () => {
  assert.deepEqual(heading('Cravath, Swaine & Moore LLP, Associate, 2019 - 2022'), [{ org: 'Cravath, Swaine & Moore LLP', title: 'Associate', location: '', dates: '2019 - 2022' }]);
  assert.deepEqual(heading('McKinsey & Co.\nBusiness Analyst\nJan 2017 - Jun 2019'), [{ org: 'McKinsey & Co.', title: 'Business Analyst', location: '', dates: 'Jan 2017 - Jun 2019' }]);
  // Without a title on the line, an employer and its department are still not merged.
  assert.deepEqual(splitTopLevelCommas('Acme, Sales & Marketing'), ['Acme', 'Sales & Marketing']);
});

test('a parenthesized phrase is a location only with positive evidence; a work mode after a title is a location', () => {
  assert.deepEqual(heading('Engineer, Acme (Équipe Sécurité), 2020 - 2022'), [{ org: 'Acme (Équipe Sécurité)', title: 'Engineer', location: '', dates: '2020 - 2022' }]);
  assert.deepEqual(heading('Engineer, Acme (Équipe Sécurité) — 2020 – 2022').map(role => role.location), ['']);
  for (const place of ['東京', '大阪', '京都', '北京', '上海', '深圳', 'ソウル', '台北', '香港', 'São Paulo', 'München']) {
    assert.deepEqual(heading(`Engineer, Acme (${place}) — 2020 – 2022`).map(role => role.location), [place], place);
  }
  assert.deepEqual(heading('Product Manager (Remote), Acme, 2020 - 2022'), [{ org: 'Acme', title: 'Product Manager', location: 'Remote', dates: '2020 - 2022' }]);
  assert.deepEqual(heading('Acme\nProduct Manager (Hybrid)\n2020 - 2022'), [{ org: 'Acme', title: 'Product Manager', location: 'Hybrid', dates: '2020 - 2022' }]);
  assert.deepEqual(heading('Senior Engineer (Backend), Acme, 2020 - 2022').map(role => role.title), ['Senior Engineer (Backend)'], 'a team after a title stays');
});

test('international City, Country locations are peeled off the employer', () => {
  assert.deepEqual(heading('Engineer, Acme, La Paz, Bolivia, 2020 - 2022'), [{ org: 'Acme', title: 'Engineer', location: 'La Paz, Bolivia', dates: '2020 - 2022' }]);
  assert.deepEqual(heading('Engineer, Acme, Lausanne, Switzerland, 2020 - 2022'), [{ org: 'Acme', title: 'Engineer', location: 'Lausanne, Switzerland', dates: '2020 - 2022' }]);
  assert.deepEqual(heading('Engineer, Acme (La Paz, Bolivia) — 2020 – 2022'), [{ org: 'Acme', title: 'Engineer', location: 'La Paz, Bolivia', dates: '2020 – 2022' }]);
  assert.deepEqual(heading('Engineer, Acme, Lausanne, 2020 - 2022'), [{ org: 'Acme', title: 'Engineer', location: 'Lausanne', dates: '2020 - 2022' }]);
});

test('French and Spanish month names read as dates', () => {
  const month = text => masterCompleteness([{ id: 'cv', text: `EXPERIENCE\n${text}` }], []).roles.map(({ org, title, dates, start, startMonth, end, endMonth }) => ({ org, title, dates, start, startMonth, end, endMonth }));
  assert.deepEqual(month('Engineer, Acme, sept. 2018 – juin 2021'), [{ org: 'Acme', title: 'Engineer', dates: 'sept. 2018 – juin 2021', start: 2018, startMonth: 9, end: 2021, endMonth: 6 }]);
  assert.deepEqual(month('Engineer, Acme, ene 2019 – dic 2021'), [{ org: 'Acme', title: 'Engineer', dates: 'ene 2019 – dic 2021', start: 2019, startMonth: 1, end: 2021, endMonth: 12 }]);
  for (const [text, startMonth, endMonth] of [['févr. 2018 – août 2021', 2, 8], ['janv. 2018 – juil. 2021', 1, 7], ['avr 2018 – mai 2021', 4, 5], ['abr 2018 – ago 2021', 4, 8], ['mars 2018 – déc. 2021', 3, 12]]) {
    assert.deepEqual(month(`Engineer, Acme, ${text}`).map(role => [role.startMonth, role.endMonth]), [[startMonth, endMonth]], text);
  }
  // The master row keeps the source's own words and still satisfies the role.
  const sources = [{ id: 'cv', text: 'EXPERIENCE\nEngineer, Acme, sept. 2018 – juin 2021' }];
  const done = completeMasterResume(sources, []);
  assert.equal(done.added[0].heading.dates, 'sept. 2018 – juin 2021');
  assert.equal(done.completeness.counts.roles.missing, 0);
});

test('French and Spanish section headings, "present" words and title-first lines read as roles', () => {
  const read = text => masterCompleteness([{ id: 'cv', text }], []).roles.map(({ org, title, dates, start, end, ongoing }) => ({ org, title, dates, start, end, ongoing }));
  // The section label is never an employer.
  assert.deepEqual(read('EXPÉRIENCE PROFESSIONNELLE\nIngénieur, Acme, octobre 2018 – novembre 2021'), [{ org: 'Acme', title: 'Ingénieur', dates: 'octobre 2018 – novembre 2021', start: 2018, end: 2021, ongoing: false }]);
  assert.deepEqual(read('EXPERIENCIA LABORAL\nIngeniero, Acme, septiembre 2018 – actualidad'), [{ org: 'Acme', title: 'Ingeniero', dates: 'septiembre 2018 – actualidad', start: 2018, end: null, ongoing: true }]);
  assert.deepEqual(read('Expérience\nDéveloppeuse, Acme, janvier 2019 – aujourd’hui'), [{ org: 'Acme', title: 'Développeuse', dates: 'janvier 2019 – aujourd’hui', start: 2019, end: null, ongoing: true }]);
  assert.deepEqual(read("EXPERIENCIA PROFESIONAL\nAcme, Gerente de ventas, enero 2019 – presente"), [{ org: 'Acme', title: 'Gerente de ventas', dates: 'enero 2019 – presente', start: 2019, end: null, ongoing: true }]);
  assert.deepEqual(read('EXPERIENCIA\nAnalista, Acme, marzo 2016 – hoy'), [{ org: 'Acme', title: 'Analista', dates: 'marzo 2016 – hoy', start: 2016, end: null, ongoing: true }]);
  assert.deepEqual(read('EXPÉRIENCE\nChef de projet, Acme, mars 2017 – en cours'), [{ org: 'Acme', title: 'Chef de projet', dates: 'mars 2017 – en cours', start: 2017, end: null, ongoing: true }]);
  assert.deepEqual(read("EXPÉRIENCE\nDirectrice, Acme, mai 2015 – aujourd'hui"), [{ org: 'Acme', title: 'Directrice', dates: "mai 2015 – aujourd'hui", start: 2015, end: null, ongoing: true }]);
  // Three-line layout, and an employer whose name merely contains one of the words.
  assert.deepEqual(read('EXPERIENCIA LABORAL\nAcme\nIngeniero\nseptiembre 2018 – actualidad'), [{ org: 'Acme', title: 'Ingeniero', dates: 'septiembre 2018 – actualidad', start: 2018, end: null, ongoing: true }]);
  assert.deepEqual(read('EXPERIENCE\nActual Systems, Engineer, 2018 – 2020'), [{ org: 'Actual Systems', title: 'Engineer', dates: '2018 – 2020', start: 2018, end: 2020, ongoing: false }]);
  for (const heading of ['EXPÉRIENCE PROFESSIONNELLE', 'EXPÉRIENCE', 'EXPERIENCIA LABORAL', 'EXPERIENCIA PROFESIONAL', 'EXPERIENCIA']) {
    assert.ok(read(`${heading}\nIngénieur, Acme, 2018 – 2020`).every(role => role.org !== heading), `${heading} is a section label`);
  }
});

test('issuer-less credentials, acronym-overlapping role titles, single-line degrees, and plural gap wording stay accurate', () => {
  // A certificate with no separate issuer keeps its heading-only Education/Certifications row.
  assert.equal(headingOnlyRow({ section: 'Education', heading: { org: '', title: 'Google UX Design Certificate', location: '', dates: '2024' }, text: '' }), true);
  assert.equal(headingOnlyRow({ section: 'Education', heading: { org: '', title: 'Google UX Design Certificate', location: '', dates: '' }, text: '' }), false);

  // An Experience title containing "UX" must not falsely satisfy "Google UX Design Certificate".
  const uxRoleOnly = [{ section: 'Experience', heading: { org: 'Lakeshore Design Collective', title: 'UX Research Fellow', location: '', dates: 'Mar 2025 – Present' }, text: '' }];
  assert.equal(credentialIndex({ text: 'Google UX Design Certificate, 2024' }, uxRoleOnly), -1);

  // completeMasterResume repairs both the certificate and a single-line comma-separated degree.
  const cv = [
    'EXPERIENCE',
    'UX Research Fellow, Lakeshore Design Collective',
    'Mar 2025 – Present',
    'EDUCATION',
    'Google UX Design Certificate, 2024',
    'B.S. Biology, Example College, 2016.',
  ].join('\n');
  const done = completeMasterResume([{ id: 'cv', text: cv }], uxRoleOnly);
  assert.equal(done.completeness.counts.certifications.missing, 0);
  assert.equal(done.completeness.counts.degrees.missing, 0);
  assert.ok(done.added.some(row => /Google UX Design Certificate/i.test(`${row.text} ${row.heading?.title || ''} ${row.heading?.org || ''}`)));
  assert.ok(done.added.some(row => /B\.S\. Biology/i.test(`${row.text} ${row.heading?.title || ''}`)));

  // Plural "Gaps" in an assistant question counts as addressing the gap.
  const gap = { fromLabel: 'January 2024', toLabel: 'February 2025', fromYear: 2024, toYear: 2025 };
  assert.equal(gapAddressed(gap, [{ role: 'assistant', text: 'Gaps like this between 2024 and 2025 are common — want to share what that time was?' }], []), true);

  // verifyHeadings keeps multi-letter degree abbreviations (M.Sc., B.Tech., B.Sc., Sr.).
  const eduRows = [
    { section: 'Education', heading: { org: 'Technische Universität Berlin', title: 'M.Sc. Informatik', location: '', dates: '2017' }, text: '' },
    { section: 'Education', heading: { org: 'Example Institute of Technology', title: 'B.Tech. Mechanical Engineering', location: '', dates: '2026' }, text: '' },
  ];
  const dropped = verifyHeadings(eduRows, 'M.Sc. Informatik, Technische Universität Berlin, 2017.\nB.Tech. Mechanical Engineering, Example Institute of Technology, 2026.');
  assert.equal(dropped, 0);
  assert.equal(eduRows[0].heading.title, 'M.Sc. Informatik');
  assert.equal(eduRows[1].heading.title, 'B.Tech. Mechanical Engineering');
});
