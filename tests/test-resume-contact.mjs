import test from 'node:test';
import assert from 'node:assert/strict';
import { contactFromResume, fillEmptyContact } from '../plainhand/web/ui/resume-contact.mjs';

const RESUME = `Riley Example
Springfield, IL 62701 | (555) 010-0123 | riley.example@example.com
linkedin.com/in/riley-example | https://github.com/riley-example

EXPERIENCE
Test Co, Chicago, IL
Analyst  Jan 2022 - Present
- Built reports at https://example.com/reports and called (555) 010-9999 for references.
`;

test('contact details come from the resume header', () => {
  assert.deepEqual(contactFromResume(RESUME), {
    name: 'Riley Example',
    email: 'riley.example@example.com',
    phone: '(555) 010-0123',
    location: 'Springfield, IL',
    links: 'linkedin.com/in/riley-example, https://github.com/riley-example',
  });
});

test('a name needs the first line to look like one', () => {
  assert.equal(contactFromResume('# Jordan Q. Sample\nPortland, OR').name, 'Jordan Q. Sample');
  assert.equal(contactFromResume('RILEY EXAMPLE\n').name, 'Riley Example', 'an all-caps name is title-cased');
  assert.equal(contactFromResume('Ana de la Cruz\n').name, 'Ana de la Cruz');
  assert.equal(contactFromResume('Riley Example | riley@example.com').name, 'Riley Example');
  for (const first of ['Resume', 'Curriculum Vitae', 'EXPERIENCE', 'Built reports for a finance team.', 'Riley', '2020 Annual Review', 'riley example', 'Riley Example, MBA']) {
    assert.equal(contactFromResume(`${first}\nSpringfield, IL`).name, '', `"${first}" is not taken as a name`);
  }
});

test('a location is a City, ST segment from the header, never an employer line or a job title', () => {
  assert.equal(contactFromResume('Riley Example\nAustin, TX').location, 'Austin, TX');
  assert.equal(contactFromResume('Riley Example\nSan Francisco, CA 94105').location, 'San Francisco, CA');
  assert.equal(contactFromResume('Riley Example\nAnalyst, PM | Boston, MA').location, 'Boston, MA', 'PM is not a state');
  assert.equal(contactFromResume(`Riley Example\n${'Line\n'.repeat(20)}Test Co, Boston, MA`).location, '', 'only the header is read');
  assert.equal(contactFromResume('Riley Example\nRemote').location, '');
});

test('phone numbers and links are read from the header only, and years are never a phone number', () => {
  assert.equal(contactFromResume('Riley Example\n555-010-0123').phone, '555-010-0123');
  assert.equal(contactFromResume('Riley Example\n+1 555 010 0123').phone, '+1 555 010 0123');
  assert.equal(contactFromResume('Riley Example\nAnalyst 2018 2019 2020 2021 2022').phone, '');
  assert.equal(contactFromResume(`Riley Example\n${'Line\n'.repeat(20)}555-010-0123`).phone, '', 'a reference phone far down is not the candidate’s');
  assert.equal(contactFromResume('Riley Example\nriley@example.com').links, '', 'an email domain is not a link');
  assert.equal(contactFromResume('Riley Example\nhttps://riley.example.dev/portfolio.').links, 'https://riley.example.dev/portfolio');
});

test('importing fills only empty fields and never overwrites what was typed', () => {
  const typed = { name: 'Riley E.', email: '', phone: '  ', location: 'Remote', links: '', roles: 'Analyst', resume: 'old' };
  const filled = fillEmptyContact(typed, RESUME);
  assert.equal(filled.name, 'Riley E.', 'typed name kept');
  assert.equal(filled.location, 'Remote', 'typed location kept');
  assert.equal(filled.email, 'riley.example@example.com');
  assert.equal(filled.phone, '(555) 010-0123');
  assert.equal(filled.links, 'linkedin.com/in/riley-example, https://github.com/riley-example');
  assert.equal(filled.roles, 'Analyst', 'fields the import does not own are untouched');
  assert.equal(typed.email, '', 'the input is not mutated');
  assert.deepEqual(fillEmptyContact({ name: 'A', email: 'b@example.com', phone: '1', location: 'C', links: 'd' }, RESUME), { name: 'A', email: 'b@example.com', phone: '1', location: 'C', links: 'd' });
  assert.deepEqual(fillEmptyContact({ name: '' }, 'no contact details here at all'), { name: '' }, 'nothing is invented when the resume states nothing');
});

test('an email that appears only under References is not taken as the candidate’s', () => {
  const text = 'Riley Example\nBoston, MA | 555-010-0100\n\nExperience\nAnalyst at Example Co\n\nReferences\nPat Reference, pat.reference@example.com';
  assert.equal(contactFromResume(text).email, '');
});
