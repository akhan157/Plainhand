// Regressions for the five small findings from the v1.2.1 new-user audit. All data is
// fictional.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { masterCompleteness } from '../plainhand/master-completeness.mjs';
import { breakParts, placeCareerBreaks } from '../plainhand/career-break.mjs';
import { classifyByRules, durationIn, parseProposals } from '../plainhand/features/inbox.mjs';
import { addInterview } from '../plainhand/application-record.mjs';
import { calendarIcs } from '../plainhand/exports.mjs';
import { presubmitCheck, employmentStatus } from '../plainhand/presubmit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── 1. completeness card ────────────────────────────────────────────────────

test('1: why the candidate left a job is not a result the master must repeat', () => {
  const chat = [
    'I was laid off in June 2025 when Brightline cut about 30% of CS.',
    'Left: laid off June 2025 in a restructuring that cut 30% of CS.',
    'My role was eliminated in 2024 along with 12 others.',
    'Led a restructuring that cut support costs 20%.',
    'I raised retention from 88% to 94% on my book of 62 accounts.',
  ].join(' ');
  const results = masterCompleteness([{ id: 'interview', text: chat }], []).results.map(item => item.text);
  assert.deepEqual(results, ['Led a restructuring that cut support costs 20%.', 'I raised retention from 88% to 94% on my book of 62 accounts.']);
});

// ── 2. career break with only a start ───────────────────────────────────────

test('2: a career break that is still going is dated from where it began', () => {
  assert.deepEqual(breakParts('Career break for family care and certification after June 2025; job searching since November.'),
    { dates: 'July 2025 to Present', reason: 'Family care and certification. Job searching since November' });
  assert.equal(breakParts('Career break since March 2024 for caregiving.').dates, 'March 2024 to Present');
  assert.equal(breakParts('Career break for caregiving, Jan 2024 - present.').dates, 'January 2024 to Present');
  assert.equal(breakParts('Career break, Dec 2025 onward.').dates, 'December 2025 to Present');
  assert.equal(breakParts('Career break after December 2024.').dates, 'January 2025 to Present', '"after" rolls into the next year');
  // A closed range keeps its own dates; a month with no year still dates nothing.
  assert.equal(breakParts('Career break for family care, August to October 2025; actively job searching since November 2025.').dates, 'August to October 2025');
  assert.equal(breakParts('Career break since November.').dates, '');
  const placed = placeCareerBreaks([{ section: 'SUMMARY', heading: null, text: 'Career break for family care and certification after June 2025; job searching since November.' }]);
  assert.deepEqual(placed.resume[0].heading, { org: '', title: 'Career break', location: '', dates: 'July 2025 to Present' });
  assert.deepEqual(placed.dropped, []);
});

// ── 3. calendar length ──────────────────────────────────────────────────────

test('3: an interview length in the email reaches the calendar file', () => {
  for (const [text, minutes] of [['a 45-minute video call', 45], ['30 min phone screen', 30], ['It will last one hour.', 60], ['about 1.5 hours', 90], ['an hour and a half onsite', 90], ['a half hour chat', 30], ['nothing about length', null], ['Reply within 48 hours.', null]])
    assert.equal(durationIn(text), minutes, text);

  const ref = new Date('2026-12-01T12:00:00Z');
  const email = { subject: 'Interview with Rivermark', body: 'We would like to schedule a phone screen with you on December 9 at 2:00pm CT. It will be a 45-minute video call with the hiring manager.' };
  const proposal = classifyByRules(email, { ref }).proposals.find(p => p.kind === 'interview');
  assert.equal(proposal.value.time, '14:00');
  assert.equal(proposal.value.durationMinutes, 45);

  // The agent's proposal keeps a stated length, and drops a nonsense one.
  const item = { subject: email.subject, excerpt: email.body };
  const quote = 'phone screen with you on December 9 at 2:00pm CT';
  const parsed = parseProposals({ proposals: [{ kind: 'interview', value: { stage: 'Phone screen', date: '2026-12-09', time: '14:00', timeZone: 'America/Chicago', durationMinutes: 45 }, quote }] }, item);
  assert.equal(parsed[0].value.durationMinutes, 45);
  const silly = parseProposals({ proposals: [{ kind: 'interview', value: { stage: 'Phone screen', date: '2026-12-09', time: '14:00', timeZone: 'America/Chicago', durationMinutes: 9000 }, quote }] }, item);
  assert.equal(silly[0].value.durationMinutes, undefined);

  const job = { id: 'j1', company: 'Rivermark', title: 'CSM', status: 'Interview' };
  addInterview(job, { stage: 'Phone screen', date: '2026-12-09', time: '14:00', timeZone: 'America/Chicago', durationMinutes: 45 }, { id: 'r1', at: '2026-12-01T00:00:00Z' });
  addInterview(job, { stage: 'Onsite', date: '2026-12-16', time: '10:00', timeZone: 'America/Chicago' }, { id: 'r2', at: '2026-12-01T00:00:00Z' });
  assert.throws(() => addInterview(job, { stage: 'Bad', date: '2026-12-20', time: '10:00', durationMinutes: 2 }), /between 5 and 480/);
  const ics = calendarIcs({ jobs: [job], profile: { timezone: 'America/Chicago' } }, { now: ref });
  const events = ics.split('BEGIN:VEVENT').slice(1);
  assert.match(events[0], /DTSTART:20261209T200000Z/);
  assert.match(events[0], /DTEND:20261209T204500Z/, 'the 45-minute round ends 45 minutes later');
  assert.match(events[1], /DTSTART:20261216T160000Z/);
  assert.match(events[1], /DTEND:20261216T170000Z/, 'a round with no stated length keeps one hour');
});

// ── 4. plainhand --version ──────────────────────────────────────────────────

test('4: plainhand --version and -v print the version and exit', () => {
  const version = readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim().split(/\s+/)[0];
  const temp = mkdtempSync(path.join(os.tmpdir(), 'ph-version-'));
  try {
    for (const flag of ['--version', '-v']) {
      const result = spawnSync(process.execPath, [path.join(ROOT, 'bin/plainhand.mjs'), flag, '--data-root', temp], { encoding: 'utf8', timeout: 15000, env: { ...process.env, PLAINHAND_PORT: '0' } });
      assert.equal(result.status, 0, `${flag}: ${result.stderr}`);
      assert.equal(result.stdout.trim(), version, flag);
    }
  } finally { rmSync(temp, { recursive: true, force: true }); }
  assert.match(readFileSync(path.join(ROOT, 'bin/plainhand.mjs'), 'utf8'), /--version, -v\s+Print the installed version/);
});

// ── 5. Current company, between jobs ────────────────────────────────────────

test('5: "Current company" between jobs says so, instead of "nothing in your profile"', () => {
  const role = (dates, title = 'Customer Success Manager', org = 'Brightline Payroll') => ({ section: 'EXPERIENCE', heading: { org, title, location: '', dates }, text: 'Managed 62 accounts.' });
  const between = [role('July 2025 to Present', 'Career break', ''), role('Mar 2022 to Jun 2025')];
  assert.equal(employmentStatus(between), 'between');
  assert.equal(employmentStatus([role('Mar 2022 to Present')]), 'employed');
  assert.equal(employmentStatus([{ section: 'SUMMARY', heading: null, text: 'Hello.' }]), null);

  const fields = [{ key: 'org', label: 'Current company', type: 'text', required: false }, { key: 'q', label: 'Anything else?', type: 'textarea', required: false }];
  const flagged = presubmitCheck({ fields, answers: {}, employment: 'between' }).items;
  assert.equal(flagged[0].reason, 'between-jobs');
  assert.match(flagged[0].text, /between jobs.*Leave it empty/);
  assert.doesNotMatch(flagged[0].text, /nothing in your profile/);
  assert.match(flagged[1].text, /nothing in your profile/, 'other empty fields keep the usual reason');
  const required = presubmitCheck({ fields: [{ ...fields[0], required: true }], answers: {}, employment: 'between' }).items[0];
  assert.match(required.text, /requires an answer/);
  // Without the employment status the wording is unchanged.
  assert.equal(presubmitCheck({ fields, answers: {} }).items[0].reason, 'no-information');
});
