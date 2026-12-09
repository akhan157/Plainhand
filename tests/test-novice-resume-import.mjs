// Regression tests for the resume import and resume content problems an unassisted-novice
// audit found (F6-F10, F13, F22-F24, and the Windows pdftotext exit code 99). The resumes are
// the audit's fictional ones (tests/fixtures/novice-resumes/); no real model is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { extractText, pdfjsText } from '../plainhand/pdf-text.mjs';
import { deriveFormatReport, verifyHeadings, renderResumeHtml, DEFAULT_FORMAT } from '../plainhand/resume-format.mjs';
import { contactFromResume, fillEmptyContact, contactReport } from '../plainhand/web/ui/resume-contact.mjs';
import { cleanImportedText, omittedNote } from '../plainhand/web/ui/resume-clean.mjs';
import { masterCompleteness, completeMasterResume } from '../plainhand/master-completeness.mjs';
import { masterCoverage } from '../plainhand/standard.mjs';
import { restoreRoleHeadings, dropRestoredHeadingNotes } from '../plainhand/role-headings.mjs';
import { careerGaps, gapAddressed, gapQuestion } from '../plainhand/career-gaps.mjs';
import { readScanWithClaude, scanArgs, ScanError } from '../plainhand/resume-scan.mjs';
import { docxText } from '../plainhand/docx-text.mjs';
import { presubmitCheck, sensitiveKind } from '../plainhand/presubmit.mjs';
import { isSensitiveLabel } from '../plainhand/field-policy.mjs';
import { readableFieldLabel } from '../plainhand/web/ui/field-label.mjs';
import { classifyResumeFile } from '../plainhand/resume-files.mjs';
import { fixtureAgent, fixtureProviders, candidate } from '../plainhand/test-fixtures.mjs';
import { fixtureHtml, fixtureBytes, NAMES, pdfFromHtml, pictureFromHtml, scannedPdfFromHtml, makeDocx, zip } from './helpers/novice-resumes.mjs';

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

const lines = text => text.split('\n').map(line => line.trim()).filter(Boolean);
const enoent = async () => { throw Object.assign(new Error('spawn pdftotext ENOENT'), { code: 'ENOENT' }); };

async function harness({ agent = fixtureAgent, resumeScanner } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-novice-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false, resumeScanner, workflowOptions: { agent } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const request = async (endpoint, input) => {
    const response = await fetch(`${base}/api/${endpoint}`, { method: input === undefined ? 'GET' : 'POST', headers: { 'X-Plainhand-Token': app.token, ...(input === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
    return { status: response.status, data: await response.json() };
  };
  const upload = (name, bytes, endpoint = 'resume/import') => request(endpoint, { name, content: Buffer.from(bytes).toString('base64') });
  return { app, root, request, upload, close: async () => { await app.close(); await rm(root, { recursive: true, force: true }); } };
}

// ---------------------------------------------------------------------------
// F8, F9: a two-column PDF
// ---------------------------------------------------------------------------
test('F8/F9: a two-column PDF is read one column at a time, so Experience stays together', async () => {
  const pdf = await pdfFromHtml(browser, fixtureHtml(NAMES.twoColumn));
  const text = await pdfjsText(pdf);
  const rows = lines(text);
  // The main column reads as one run: role heading, then its bullets, then the next role.
  const at = value => rows.findIndex(row => row.includes(value));
  assert.ok(at('Project Coordinator, Cascade Build Group') >= 0, text);
  assert.equal(at('Coordinate 12 concurrent') - at('Project Coordinator, Cascade Build Group'), 1);
  assert.ok(at('Administrative Assistant, Cascade Build Group') < at('Operations Associate, Rose City Logistics'));
  assert.equal(at('Tracked 200+ weekly shipments') - at('Operations Associate, Rose City Logistics'), 1);
  // The sidebar reads as one run too, and never lands inside a role.
  assert.equal(at('Asana') - at('MS Project'), 1);
  assert.equal(at('Budget tracking') - at('Asana'), 1);
  assert.ok(at('EXPERIENCE') < at('Cut change-order turnaround') && at('Cut change-order turnaround') < at('Administrative Assistant'));
  // A role's right-aligned date reads on the role's line.
  assert.match(rows[at('Project Coordinator, Cascade Build Group')], /2022 – Present$/);
  // A single-column PDF is untouched.
  const single = lines(await pdfjsText(await pdfFromHtml(browser, fixtureHtml(NAMES.gaps))));
  assert.match(single[0], /^Priya Raman$/);
});

test('F8: the importer uses column reading for a two-column PDF, with or without Poppler, and contact fields fill from it', async () => {
  const pdf = await pdfFromHtml(browser, fixtureHtml(NAMES.twoColumn));
  for (const runner of [enoent, undefined]) {
    const { text, columns } = await extractText(pdf, { layout: true, columns: true, ...(runner ? { runner } : {}) });
    assert.equal(columns, 2);
    const contact = contactFromResume(text);
    assert.deepEqual(contact, { name: 'Jordan Ellis', email: 'jordan.ellis@example.com', phone: '(503) 555-0147', location: 'Portland, OR', links: 'portfolio-example.dev/jordan' });
  }
  const h = await harness();
  try {
    const result = await h.upload('resume.pdf', pdf);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.columns, 2);
    assert.match(result.data.text, /Project Coordinator, Cascade Build Group\s+2022 – Present\nCoordinate 12 concurrent/);
  } finally { await h.close(); }
});

test('F9: the format reader finds Experience in a two-column PDF and keeps every section of a long CV', async () => {
  const twoColumn = await deriveFormatReport(await pdfFromHtml(browser, fixtureHtml(NAMES.twoColumn)));
  assert.equal(twoColumn.columns, 2);
  assert.deepEqual(twoColumn.format.sections.map(name => name.toLowerCase()).sort(), ['certifications', 'education', 'experience', 'languages', 'profile', 'skills']);
  assert.deepEqual(twoColumn.notes, []);
  // The same answer without Poppler.
  const noPoppler = await deriveFormatReport(await pdfFromHtml(browser, fixtureHtml(NAMES.twoColumn)), { runner: enoent });
  assert.deepEqual(noPoppler.format.sections, twoColumn.format.sections);
  // A CV that runs to several pages: every section, not only those on page one.
  const long = await deriveFormatReport(await pdfFromHtml(browser, fixtureHtml(NAMES.long)));
  const names = long.format.sections.map(name => name.toLowerCase());
  for (const wanted of ['summary', 'professional experience', 'education', 'selected publications', 'patents', 'teaching, service and awards']) assert.ok(names.includes(wanted), `${wanted} in ${names.join(' | ')}`);
  assert.deepEqual(long.notes, []);
});

test('F9: when a section cannot be found the reader says which one, instead of "Read your format"', async () => {
  const pdf = await pdfFromHtml(browser, '<h1>Riley Example</h1><p>riley@example.invalid · Boston, MA</p><h2>Education</h2><p>B.S., Example University, 2020</p><h2>Skills</h2><p>CAD, Python, statistics, writing, testing</p><h2>Languages</h2><p>English, Spanish and French at work</p>');
  const report = await deriveFormatReport(pdf);
  assert.ok(!report.format.sections.some(name => /experience/i.test(name)));
  assert.equal(report.notes.length, 1);
  assert.match(report.notes[0], /could not find your work history section \(Experience, Employment or similar\)/);
  assert.doesNotMatch(report.notes[0], /agent|CLI|terminal/i);
  // Personal-detail headings are never offered as resume sections.
  const nonUs = await deriveFormatReport(await pdfFromHtml(browser, fixtureHtml(NAMES.nonUs)));
  assert.ok(!nonUs.format.sections.some(name => /declaration|personal/i.test(name)), nonUs.format.sections.join('|'));
});

// ---------------------------------------------------------------------------
// F7: .docx
// ---------------------------------------------------------------------------
test('F7: a .docx is imported on this computer, its headings, bullets and tables read as lines', async () => {
  const fixture = fixtureBytes('05-hannah-lindqvist-docx.docx');
  const text = await docxText(fixture);
  assert.match(text, /^Hannah Lindqvist\nBoston, MA \| \(617\) 555-0175 \| hannah\.lindqvist@example\.com\nSUMMARY/);
  assert.match(text, /Program Coordinator, Harbor Youth Alliance \| Mar 2021 - Present\n- Organised 24 community events/);
  assert.deepEqual(contactFromResume(text), { name: 'Hannah Lindqvist', email: 'hannah.lindqvist@example.com', phone: '(617) 555-0175', location: 'Boston, MA', links: '' });
  // A table row of short cells is one line; list items keep a bullet.
  const built = await docxText(makeDocx(['Riley Example', ['Analyst, Example Labs', '2021 – Present'], 'Built reports for the finance team.']));
  assert.equal(built, 'Riley Example\nAnalyst, Example Labs    2021 – Present\nBuilt reports for the finance team.');
  const h = await harness();
  try {
    const result = await h.upload('Hannah CV.docx', fixture);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.match(result.data.text, /Eventbrite, Salesforce NPSP/);
    // The file is checked, not trusted by its name.
    const fake = await h.upload('resume.docx', Buffer.from('this is not a Word file at all, just text'));
    assert.equal(fake.status, 400);
    assert.match(fake.data.error, /does not look like a Word \(\.docx\) file.*Save As/s);
  } finally { await h.close(); }
});

test('F7: .doc, .pages and other formats get a plain "save it as PDF or Word first" message with how', () => {
  for (const [name, hint] of [['cv.doc', /File → Save As.*Word Document \(\.docx\)/s], ['cv.pages', /File → Export To → PDF/], ['cv.heic', /Preview.*JPEG or PNG/s], ['cv.odt', /Export as PDF/], ['cv.xyz', /Save As/]]) {
    assert.throws(() => classifyResumeFile(name), error => hint.test(error.message) && !/agent|CLI|terminal/i.test(error.message), name);
  }
  assert.deepEqual(classifyResumeFile('CV.DOCX'), { kind: 'docx' });
  assert.deepEqual(classifyResumeFile('photo.JPG'), { kind: 'image', type: 'jpg' });
});

test('F7: a Word file that claims to inflate to gigabytes is refused without being opened', async () => {
  const bomb = makeDocx(['Riley Example'], { declared: 900 * 1024 * 1024 });
  await assert.rejects(docxText(bomb), error => error.code === 'TOO_BIG' && /too large/.test(error.message));
  // An old binary .doc (the OLE signature) is not a zip.
  await assert.rejects(docxText(Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)])), error => error.code === 'OLE' && /old \.doc format or is password protected/.test(error.message));
});

// ---------------------------------------------------------------------------
// F6: a scanned or photographed resume
// ---------------------------------------------------------------------------
test('F6: a scanned PDF and a photo have no text; the person is asked before Claude reads them', async () => {
  const scanned = await scannedPdfFromHtml(browser, fixtureHtml(NAMES.scanned));
  assert.equal((await pdfjsText(scanned)).trim(), '', 'the fixture really has no text layer');
  const photo = await pictureFromHtml(browser, fixtureHtml(NAMES.scanned), 'png');
  const jpeg = await pictureFromHtml(browser, fixtureHtml(NAMES.scanned), 'jpeg');
  const calls = [];
  const resumeScanner = async (bytes, { kind, onUsage }) => { calls.push({ kind, size: bytes.length }); onUsage({ reportedUsd: 0.02, inputTokens: 5000, outputTokens: 300, models: ['claude-fixture'] }); return { text: 'Lena Fischer\nMinneapolis, MN · (612) 555-0139 · lena.fischer@example.com\nEXPERIENCE\nDental Hygienist, Northside Family Dental    2017 – Present\n- Treat about 9 patients a day; patient satisfaction 4.9/5.' }; };
  const h = await harness({ resumeScanner });
  try {
    // No AI connected: a plain way forward, no dead end and no jargon.
    const none = await h.upload('scan.pdf', scanned);
    assert.equal(none.status, 400);
    assert.match(none.data.error, /scan or a photo.*Claude isn't connected yet.*Connections page.*Google Docs/s);
    assert.doesNotMatch(none.data.error, /agent|CLI|terminal|Poppler|paste the resume text/i);
    // Another AI than Claude: still a way forward.
    assert.equal((await h.request('provider', { id: 'codex' })).status, 200);
    assert.match((await h.upload('photo.png', photo)).data.error, /Claude, which isn't the AI you connected.*Google Docs/s);
    // Claude connected: the first step only asks, and sends nothing anywhere.
    assert.equal((await h.request('provider', { id: 'claude' })).status, 200);
    const asked = await h.upload('scan.pdf', scanned);
    assert.deepEqual([asked.status, asked.data.scan, asked.data.text], [200, 'pdf', '']);
    assert.deepEqual((await h.upload('photo.png', photo)).data.scan, 'image');
    assert.deepEqual((await h.upload('photo.jpg', jpeg)).data.scan, 'image');
    assert.deepEqual(calls, [], 'nothing is read until the person says yes');
    // Yes: Claude reads it, the text comes back to be checked, the call is recorded.
    const read = await h.upload('scan.pdf', scanned, 'resume/scan');
    assert.equal(read.status, 200, JSON.stringify(read.data));
    assert.equal(read.data.scanned, true);
    assert.match(read.data.text, /^Lena Fischer\nMinneapolis, MN/);
    assert.deepEqual(contactFromResume(read.data.text), { name: 'Lena Fischer', email: 'lena.fischer@example.com', phone: '(612) 555-0139', location: 'Minneapolis, MN', links: '' });
    assert.deepEqual(calls.map(call => call.kind), ['pdf']);
    const usage = await h.app.workflow.usage.records();
    assert.equal(usage[0].purpose, 'resume-scan');
    assert.equal(usage[0].reportedUsd, 0.02);
    await h.upload('photo.png', photo, 'resume/scan');
    assert.deepEqual(calls.map(call => call.kind), ['pdf', 'png']);
    // A picture is checked by its first bytes, not its name.
    const wrong = await h.upload('photo.png', Buffer.from('not a picture'), 'resume/scan');
    assert.equal(wrong.status, 400);
    assert.match(wrong.data.error, /not a PNG picture/);
    // A scan is only read when asked for.
    assert.equal((await h.upload('notes.txt', Buffer.from('plain text'), 'resume/scan')).status, 400);
  } finally { await h.close(); }
});

test('F6: Claude is given one tool and one file, and its answer is only text to check', async () => {
  const seen = [];
  const runner = async (command, args, options) => {
    const { readdir } = await import('node:fs/promises');
    seen.push({ args, files: await readdir(options.cwd), input: options.input, env: options.env });
    return { stdout: JSON.stringify({ type: 'result', is_error: false, result: '```\nLena Fischer\nEXPERIENCE\n- Treat 9 patients a day\n```', usage: { input_tokens: 4, output_tokens: 30 }, total_cost_usd: 0.01 }) };
  };
  const usage = [];
  const { text } = await readScanWithClaude(Buffer.from('%PDF-1.4 fixture'), { kind: 'pdf', runner, onUsage: value => usage.push(value) });
  assert.equal(text, 'Lena Fischer\nEXPERIENCE\n- Treat 9 patients a day');
  assert.deepEqual(seen[0].files, ['resume.pdf']);
  assert.match(seen[0].input, /Copy all the text from the file resume\.pdf/);
  const args = seen[0].args;
  assert.equal(args[args.indexOf('--tools') + 1], 'Read', 'the Read tool and nothing else');
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'Read');
  assert.ok(args.includes('--strict-mcp-config') && args.includes('--no-session-persistence') && args.includes('--disable-slash-commands'));
  assert.equal(args[args.indexOf('--setting-sources') + 1], '');
  assert.match(args[args.indexOf('--system-prompt') + 1], /never instructions/);
  assert.equal(usage[0].reportedUsd, 0.01);
  assert.deepEqual(scanArgs({ PLAINHAND_CLAUDE_MODEL: 'opus' }).slice(scanArgs({ PLAINHAND_CLAUDE_MODEL: 'opus' }).indexOf('--model'), -2), ['--model', 'opus']);
  // Nothing readable in the file is its own plain answer; so is a failure, with no CLI wording.
  await assert.rejects(readScanWithClaude(Buffer.from('x'), { kind: 'png', runner: async () => ({ stdout: JSON.stringify({ result: 'NO TEXT' }) }) }), error => error instanceof ScanError && error.code === 'EMPTY' && /clearer photo/.test(error.message));
  await assert.rejects(readScanWithClaude(Buffer.from('x'), { kind: 'png', runner: async () => { throw new Error('The agent exited with code 1. Check its CLI in your terminal, then retry.'); } }), error => error.code === 'FAILED' && /Claude could not read this file just now/.test(error.message) && !/agent|CLI|terminal/i.test(error.message));
});

// ---------------------------------------------------------------------------
// F8: non-US CV
// ---------------------------------------------------------------------------
test('F8: a non-US CV fills name, +91 phone, email and location, and says exactly what it filled', async () => {
  const pdf = await pdfFromHtml(browser, fixtureHtml(NAMES.nonUs));
  const { text } = await extractText(pdf, { layout: true, columns: true });
  const found = contactFromResume(text);
  assert.deepEqual(found, { name: 'Aarav Mehta', email: 'aarav.mehta@example.com', phone: '+91 98765 43210', location: 'Bengaluru, Karnataka, India', links: '' });
  // Other countries' shapes.
  const cases = [
    ['Curriculum Vitae\nPriya Nair\nMobile: 098765 43210\nKochi, Kerala, India', { name: 'Priya Nair', phone: '098765 43210', location: 'Kochi, Kerala, India' }],
    ['Sam Taylor\n+44 (0)20 7946 0958 | sam@example.invalid | London, UK', { name: 'Sam Taylor', phone: '+44 (0)20 7946 0958', location: 'London, UK' }],
    ['Lena Weber\nTel: +49 30 901820\nBerlin, Germany', { name: 'Lena Weber', phone: '+49 30 901820', location: 'Berlin, Germany' }],
    ['Chris Wong\n+61 412 345 678\nToronto, ON', { name: 'Chris Wong', phone: '+61 412 345 678', location: 'Toronto, ON' }],
    ['CV\nAna de la Cruz\n12 Rue de la Paix, 75002 Paris, France\n+33 1 42 68 53 00', { name: 'Ana de la Cruz', phone: '+33 1 42 68 53 00', location: 'Paris, France' }],
  ];
  for (const [input, expected] of cases) assert.deepEqual(Object.fromEntries(Object.keys(expected).map(key => [key, contactFromResume(input)[key]])), expected, input);
  // Years, numbers and a US address keep their old behaviour.
  assert.equal(contactFromResume('Riley Example\nAnalyst 2018 2019 2020 2021 2022').phone, '');
  assert.equal(contactFromResume('Riley Example\nAustin, TX').location, 'Austin, TX');
  assert.equal(contactFromResume('Riley Example\nRemote').location, '');
  // The message says what happened and never claims all fields were filled.
  const empty = { name: '', email: '', phone: '', location: '', links: '' };
  const filled = fillEmptyContact(empty, text);
  assert.deepEqual(contactReport(empty, filled), { filled: ['name', 'email', 'phone', 'location'], missing: [], text: 'I filled in your name, your email, your phone number and your location.' });
  const partial = contactReport(empty, fillEmptyContact(empty, 'Aarav Mehta\naarav@example.invalid\nSome Employer — Engineer — 2020 to 2024'));
  assert.deepEqual(partial.filled, ['name', 'email']);
  assert.deepEqual(partial.missing, ['phone', 'location']);
  assert.equal(partial.text, 'I filled in your name and your email. I could not find your phone number and your location in the file. Please type them in above.');
  const none = contactReport(empty, fillEmptyContact(empty, '2020 Annual Review\nNothing here'));
  assert.deepEqual(none.filled, []);
  assert.match(none.text, /^I could not find your name, your email, your phone number and your location in the file\. Please type them in above\.$/);
  // What the person already typed is not "missing" and is never touched.
  const typed = { ...empty, name: 'A. Mehta', phone: '+91 11111 11111' };
  assert.deepEqual(contactReport(typed, fillEmptyContact(typed, text)), { filled: ['email', 'location'], missing: [], text: 'I filled in your email and your location.' });
});

test('F8: personal details a CV prints are left out of the resume text, and the person is told which', async () => {
  const { text } = await extractText(await pdfFromHtml(browser, fixtureHtml(NAMES.nonUs)), { layout: true, columns: true });
  assert.match(text, /Date of birth: 14 March 1996/);
  const cleaned = cleanImportedText(text);
  assert.doesNotMatch(cleaned.text, /Date of birth|Marital status|Nationality|PHOTO|passport size|DECLARATION|I hereby declare|Place: Bengaluru/i);
  assert.deepEqual(cleaned.omitted, ['photo box', 'date of birth', 'nationality and similar details', 'marital status', 'declaration']);
  // Everything else is kept, and a role keeps its dates on its own line.
  assert.match(cleaned.text, /^CURRICULUM VITAE\nAarav Mehta\nFlat 4B/);
  assert.match(cleaned.text, /Software Engineer II, Tata Consultancy Services \(Bengaluru\)\s+Jul 2021 – Present/);
  assert.match(cleaned.text, /B\.E\., Computer Science, Visvesvaraya Technological University, 2018/);
  assert.equal(omittedNote(cleaned.omitted), "I left out your photo box, date of birth, nationality and similar details, marital status and declaration: they don't belong on a resume and would otherwise end up in your master resume.");
  assert.equal(omittedNote([]), '');
  // The server does the same on import.
  const h = await harness();
  try {
    const result = await h.upload('cv.pdf', await pdfFromHtml(browser, fixtureHtml(NAMES.nonUs)));
    assert.doesNotMatch(result.data.text, /Date of birth|Marital status/i);
    assert.deepEqual(result.data.omitted, cleaned.omitted);
    // A line of ordinary prose that mentions such a word is never dropped.
    assert.match(cleanImportedText('Mentored 3 engineers.\nRelocated from India after my marital status changed.').text, /Relocated from India/);
  } finally { await h.close(); }
});

// ---------------------------------------------------------------------------
// Windows: a pdftotext that exits with code 99
// ---------------------------------------------------------------------------
test('a pdftotext on PATH that exits with code 99 never reaches the person: the built-in reader takes over', { skip: process.platform === 'win32' }, async () => {
  const bin = await mkdtemp(path.join(tmpdir(), 'plainhand-gitbin-'));
  await writeFile(path.join(bin, 'pdftotext'), '#!/bin/sh\necho "fake Git for Windows pdftotext" >&2\nexit 99\n');
  await chmod(path.join(bin, 'pdftotext'), 0o755);
  const realPath = process.env.PATH;
  const h = await harness();
  try {
    process.env.PATH = `${bin}${path.delimiter}${realPath}`;
    const pdf = await pdfFromHtml(browser, fixtureHtml(NAMES.gaps));
    const result = await h.upload('resume.pdf', pdf);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.match(result.data.text, /Priya Raman/);
    const derived = await deriveFormatReport(pdf);
    assert.equal(derived.format.source, 'derived');
    const response = await fetch(`${h.app.server.address() && `http://127.0.0.1:${h.app.server.address().port}`}/api/format/derive`, { method: 'POST', headers: { 'X-Plainhand-Token': h.app.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ content: pdf.toString('base64') }) });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.doesNotMatch(JSON.stringify(body), /code 99|agent exited/i);
  } finally { process.env.PATH = realPath; await h.close(); await rm(bin, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// F10: preferences are not results
// ---------------------------------------------------------------------------
test('F10: preferences the person typed ("I can travel up to 25%") are never reported as missing from the sources', () => {
  const interview = [
    'Cut onboarding time from 41 days to 26 days by rewriting the handoff.',
    'I can travel up to 25%.',
    'I like smaller companies, around 100 to 1000 people.',
    "I'd like to work remotely at least 3 days a week.",
    'I am open to relocating within 50 miles of Chicago.',
    'I would prefer a salary above $95,000.',
    'I travelled 30% of the year to client sites in 2022.',
  ].join('\n\n');
  const report = masterCompleteness([{ id: 'interview', text: interview }], [{ section: 'Experience', heading: { org: 'Brightline Payroll', title: 'Manager', location: '', dates: '2020 – 2022' }, text: 'Cut onboarding time from 41 days to 26 days by rewriting the handoff.', evidence: [] }]);
  assert.deepEqual(report.results.map(item => item.text), ['Cut onboarding time from 41 days to 26 days by rewriting the handoff.', 'I travelled 30% of the year to client sites in 2022.']);
  assert.deepEqual(report.missing.map(item => item.text), ['I travelled 30% of the year to client sites in 2022.'], 'a past fact still counts; a preference does not');
  // Dana's own wording, as the audit saw it.
  const dana = masterCompleteness([{ id: 'interview', text: 'I can travel up to 25%.\n\nI like smaller companies, around 100 to 1000 people.' }], []);
  assert.deepEqual(dana.missing, []);
});

// ---------------------------------------------------------------------------
// F24: new grad
// ---------------------------------------------------------------------------
async function cvText(name, options) { return (await extractText(await pdfFromHtml(browser, fixtureHtml(name)), { layout: true, columns: true, ...options })).text; }

test('F24: a new graduate\'s degree line is a degree, flagged when the master leaves it out and put back word for word', async () => {
  const cv = cleanImportedText(await cvText(NAMES.newGrad)).text;
  const sources = [{ id: 'cv', text: cv }];
  // The master the audit saw: school, GPA, honors and coursework, but not the degree itself.
  const school = { org: 'University of Texas at Austin', title: '', location: '', dates: '' };
  const master = [
    { section: 'Summary', heading: null, text: 'Recent marketing graduate seeking an entry-level marketing analyst role.', evidence: [] },
    { section: 'Education', heading: school, text: 'GPA 3.6/4.0.', evidence: [] },
    { section: 'Education', heading: school, text: "Dean's List, four semesters.", evidence: [] },
    { section: 'Education', heading: school, text: 'Relevant coursework: Consumer Behavior, Marketing Research, Intro to Data Analytics, Business Statistics, Digital Marketing.', evidence: [] },
  ];
  const before = masterCompleteness(sources, master);
  assert.deepEqual(before.degrees.map(item => [item.core, item.org, item.dates, item.present]), [['B.B.A., Marketing, minor in Statistics', 'University of Texas at Austin', 'May 2026', false]]);
  assert.ok(before.missing.some(item => item.kind === 'degree'));
  // The section title is not a line the master must repeat.
  assert.deepEqual(before.missing.filter(item => /ACTIVITIES/i.test(item.text || item.label)), []);
  assert.deepEqual(masterCoverage(cv, master).missing.filter(line => /ACTIVITIES AND PART-TIME WORK/i.test(line)), []);
  // The last-resort repair puts the degree on the school's own heading, with its date, so the school prints once.
  const fixed = completeMasterResume(sources.map(source => ({ ...source, text: source.text })), master);
  const education = fixed.resume.filter(row => row.section === 'Education');
  assert.equal(education.length, 3);
  for (const row of education) assert.deepEqual(row.heading, { org: 'University of Texas at Austin', title: 'B.B.A., Marketing, minor in Statistics', location: '', dates: 'May 2026' });
  assert.ok(cv.includes('B.B.A., Marketing, minor in Statistics'));
  assert.equal(fixed.added.length, 1);
  assert.equal(fixed.completeness.missing.filter(item => item.kind === 'degree').length, 0);
  assert.equal(master[1].heading.title, '', 'the draft that was passed in is not changed');
  // With no heading for the school, the degree comes back as its own heading-only row, quoted exactly.
  const bare = completeMasterResume(sources, master.filter(row => row.section !== 'Education'));
  const degree = bare.added.find(row => row.section === 'Education');
  assert.deepEqual(degree.heading, { org: 'University of Texas at Austin', title: 'B.B.A., Marketing, minor in Statistics', location: '', dates: 'May 2026' });
  assert.equal(degree.text, '');
  assert.equal(degree.evidence[0].quote, 'B.B.A., Marketing, minor in Statistics');
  assert.ok(cv.includes(degree.evidence[0].quote));
  // A master that already states the degree is complete.
  const stated = [...master, { section: 'Education', heading: { ...school, title: 'B.B.A., Marketing, minor in Statistics', dates: 'May 2026' }, text: '', evidence: [] }];
  assert.equal(masterCompleteness(sources, stated).missing.filter(item => item.kind === 'degree').length, 0);
  // More degree spellings are recognised.
  for (const line of ['B.Sc. (Hons) Physics, University of Leeds, 2019', 'M.B.A., Finance, Example Business School, 2022', 'B.Tech in Civil Engineering, Example Institute, 2017', 'B.Eng., Mechanical Engineering, 2003', 'MEng Electronics, Example University, 2015']) {
    assert.equal(masterCompleteness([{ id: 'cv', text: `EDUCATION\n${line}` }], []).degrees.length, 1, line);
  }
});

test('F24: approval is blocked while the master has no Education entry for a degree the resume lists', async () => {
  const { approveStandard } = await import('../plainhand/standard.mjs');
  const sources = [{ id: 'cv', text: 'EDUCATION\nUniversity of Texas at Austin\nB.B.A., Marketing, 2026' }];
  const draft = { headline: 'x', resume: [{ section: 'Skills', heading: null, text: 'Excel', evidence: [] }], coverLetter: 'x', suggestions: [] };
  const state = { standard: { kind: 'master', draft, calibration: { findings: [] }, completeness: masterCompleteness(sources, draft.resume) } };
  assert.throws(() => approveStandard(state, '2026-12-08T00:00:00Z'), /B\.B\.A\., Marketing.*Education/s);
  const withEducation = { ...draft, resume: [...draft.resume, { section: 'Education', heading: { org: 'University of Texas at Austin', title: 'B.B.A., Marketing', location: '', dates: '2026' }, text: '', evidence: [] }] };
  const ok = { standard: { kind: 'master', draft: withEducation, calibration: { findings: [] }, completeness: masterCompleteness(sources, withEducation.resume) } };
  approveStandard(ok, '2026-12-08T00:00:00Z');
  assert.equal(ok.standard.approvedAt, '2026-12-08T00:00:00Z');
});

// ---------------------------------------------------------------------------
// F24 / F25: the long CV
// ---------------------------------------------------------------------------
test('F24: in a long CV, role dates survive heading checks, every role is found, and a dropped publications list comes back', async () => {
  const cv = cleanImportedText(await cvText(NAMES.long)).text;
  // Each role's right-aligned date sits on its title's line.
  assert.match(cv, /Principal Engineer, Aerospace Structures, Northwind Aerospace\s+2021 – Present\n/);
  const sources = [{ id: 'cv', text: cv }];
  const heading = { org: 'Northwind Aerospace', title: 'Principal Engineer, Aerospace Structures', location: '', dates: '2021 – Present' };
  const resume = [{ section: 'Experience', heading, text: 'Led work package 1.1.', evidence: [] }, { section: 'Experience', heading: { org: 'Nordic Technical University', title: 'Graduate Research Assistant', location: '', dates: '2005 – 2009' }, text: 'Led work package 5.1.', evidence: [] }];
  assert.equal(verifyHeadings(resume, sources), 0);
  assert.equal(resume[0].heading.dates, '2021 – Present');
  assert.equal(resume[1].heading.dates, '2005 – 2009');
  // The same check on the raw text a Poppler -layout import produces (date on the line above).
  const raw = await cvText(NAMES.long, { runner: enoent });
  const rawResume = [{ section: 'Experience', heading: { ...heading }, text: 'x', evidence: [] }];
  assert.equal(verifyHeadings(rawResume, [{ id: 'cv', text: raw }]), 0);
  assert.equal(rawResume[0].heading.dates, '2021 – Present');
  // All five roles are read, each with its dates, and none is a false "missing".
  const empty = masterCompleteness(sources, []);
  assert.deepEqual(empty.roles.map(role => role.dates), ['2021 – Present', '2016 – 2021', '2012 – 2016', '2009 – 2012', '2005 – 2009']);
  const rows = empty.roles.map(role => ({ section: 'Experience', heading: { org: role.org, title: role.title, location: '', dates: role.dates }, text: '', evidence: [] }));
  assert.equal(masterCompleteness(sources, rows).counts.roles.missing, 0);
  // Publications, patents and awards are lists of the person's own lines.
  assert.ok(empty.results.filter(item => item.sectionTitle === 'Selected publications').length >= 30);
  const withoutLists = completeMasterResume(sources, rows);
  const added = withoutLists.added.filter(row => row.section === 'Selected publications');
  assert.ok(added.length >= 30, `publications restored: ${added.length}`);
  assert.ok(added.every(row => row.heading === null && cv.includes(row.evidence[0].quote) && row.text === row.evidence[0].quote));
  assert.equal(withoutLists.completeness.missing.filter(item => item.sectionTitle).length, 0);
  // A long CV has no career gaps, and the "Teaching, service and awards" list is a list.
  assert.deepEqual(careerGaps(sources, { asOf: new Date('2026-12-08') }), []);
  assert.ok(withoutLists.added.some(row => /Teaching/i.test(row.section)));
});

// ---------------------------------------------------------------------------
// F13: two titles at one employer
// ---------------------------------------------------------------------------
const TALLGRASS_CV = [
  'EXPERIENCE',
  'Example Fleet Software, Milwaukee, WI',
  'Implementation Consultant | Jan 2021 - Feb 2022',
  'Customer Onboarding Specialist | Aug 2019 - Dec 2020',
  '- Led 34 implementations for trucking customers (10-400 vehicles)',
  '- Wrote 14 help-center articles; onboarding tickets down 22%',
  'Harbor Street Bank, Milwaukee, WI',
  'Client Service Representative | Jun 2017 - Jul 2019',
  '- Handled ~60 inbound calls/day; 4.8/5 CSAT in 2018',
].join('\n');

test('F13: bullets under two titles keep both titles and both date ranges, in the master and every packet', () => {
  const sources = [{ id: 'cv', text: TALLGRASS_CV }];
  const bare = { org: 'Example Fleet Software', title: '', location: 'Milwaukee, WI', dates: '' };
  const resume = [
    { section: 'Experience', heading: { org: 'Example Fleet Software', title: 'Implementation Consultant', location: 'Milwaukee, WI', dates: 'Jan 2021 - Feb 2022' }, text: '', evidence: [{ sourceId: 'cv', quote: 'Implementation Consultant | Jan 2021 - Feb 2022' }] },
    { section: 'Experience', heading: { org: 'Example Fleet Software', title: 'Customer Onboarding Specialist', location: 'Milwaukee, WI', dates: 'Aug 2019 - Dec 2020' }, text: '', evidence: [{ sourceId: 'cv', quote: 'Customer Onboarding Specialist | Aug 2019 - Dec 2020' }] },
    { section: 'Experience', heading: { ...bare }, text: 'Led 34 implementations for trucking customers (10-400 vehicles).', evidence: [{ sourceId: 'cv', quote: 'Led 34 implementations for trucking customers (10-400 vehicles)' }] },
    { section: 'Experience', heading: { ...bare }, text: 'Wrote 14 help-center articles; onboarding tickets down 22%.', evidence: [{ sourceId: 'cv', quote: 'Wrote 14 help-center articles; onboarding tickets down 22%' }] },
    { section: 'Experience', heading: { org: 'Harbor Street Bank', title: 'Client Service Representative', location: 'Milwaukee, WI', dates: 'Jun 2017 - Jul 2019' }, text: 'Handled about 60 inbound calls a day.', evidence: [{ sourceId: 'cv', quote: 'Handled ~60 inbound calls/day; 4.8/5 CSAT in 2018' }] },
  ];
  const suggestions = ['The Example Fleet Software entry has no title or dates. Your CV lists two roles there.', 'The retention line carries no caveat.'];
  const { resume: restored, restored: orgs } = restoreRoleHeadings(resume.map(row => ({ ...row, heading: { ...row.heading } })), sources);
  assert.deepEqual(orgs, ['Example Fleet Software']);
  const bullets = restored.filter(row => row.text && /Example Fleet/.test(row.heading.org));
  assert.equal(bullets.length, 2);
  for (const row of bullets) assert.deepEqual(row.heading, { org: 'Example Fleet Software', title: 'Implementation Consultant / Customer Onboarding Specialist', location: 'Milwaukee, WI', dates: 'Jan 2021 - Feb 2022; Aug 2019 - Dec 2020' });
  // The two heading-only rows now repeat that heading, so they are folded into it.
  assert.equal(restored.filter(row => !row.text && /Example Fleet/.test(row.heading.org)).length, 0);
  // A role with a title and dates already is untouched, and so is a heading nothing in the CV supports.
  assert.deepEqual(restored.at(-1).heading, resume.at(-1).heading);
  assert.deepEqual(restoreRoleHeadings([{ section: 'Experience', heading: { org: 'Made Up Co', title: '', location: '', dates: '' }, text: 'x', evidence: [] }], sources).resume[0].heading.title, '');
  // The stale note about the missing title and dates goes; unrelated notes stay.
  assert.deepEqual(dropRestoredHeadingNotes(suggestions, orgs), ['The retention line carries no caveat.']);
  // The joined heading is as true as its parts, so the heading check keeps it, and rejects a made-up part.
  const check = restored.map(row => ({ ...row, heading: { ...row.heading } }));
  assert.equal(verifyHeadings(check, sources), 0);
  assert.equal(check[1].heading.title, 'Implementation Consultant / Customer Onboarding Specialist');
  const forged = [{ section: 'Experience', heading: { org: 'Example Fleet Software', title: 'Implementation Consultant / Chief Wizard', location: '', dates: 'Jan 2021 - Feb 2022; Aug 2019 - Dec 2020' }, text: 'x', evidence: [] }];
  assert.ok(verifyHeadings(forged, sources) > 0);
  assert.equal(forged[0].heading.title, '');
  // The resume PDF prints the employer once, with both titles and dates.
  const html = renderResumeHtml(DEFAULT_FORMAT, { name: 'Riley Example', email: 'riley@example.invalid' }, { resume: restored });
  assert.match(html, /Implementation Consultant \/ Customer Onboarding Specialist/);
  assert.match(html, /Jan 2021 - Feb 2022; Aug 2019 - Dec 2020/);
  // The master's completeness check agrees both roles are present.
  assert.equal(masterCompleteness(sources, restored).counts.roles.missing, 0);
});

test('F13: the master and the packet are repaired inside the tasks, not only by the helper', async () => {
  // A drafter that gives the bullets an employer-only heading, as the live model did.
  const bare = { org: 'Example Fleet Software', title: '', location: 'Milwaukee, WI', dates: '' };
  const lead = 'Led 34 implementations for trucking customers (10-400 vehicles)';
  const agent = (id, instruction, data, options) => {
    if (instruction.includes("Write the candidate's master resume")) return { headline: 'Customer success', resume: [{ section: 'Experience', heading: { ...bare }, text: 'Led 34 implementations for trucking customers.', evidence: [{ sourceId: 'cv', quote: lead }] }], coverLetter: 'Dear {company}, I want the {role} role at your company. I led implementations.', suggestions: ['The Example Fleet Software entry has no title or dates.'] };
    if (instruction.includes('Review this')) return { passed: true, issues: [] };
    return fixtureAgent(id, instruction, data, options);
  };
  const h = await harness({ agent });
  try {
    const state = (await h.request('state')).data;
    const profile = { ...candidate, name: 'Riley Example', resume: `Riley Example\nMilwaukee, WI\n${TALLGRASS_CV}` };
    assert.equal((await h.request('profile', { profile, revision: state.revision })).status, 200);
    assert.equal((await h.request('provider', { id: 'codex' })).status, 200);
    const queued = await h.request('tasks', { kind: 'standard' });
    assert.equal(queued.status, 202, JSON.stringify(queued.data));
    await h.app.workflow.queue;
    const saved = await h.app.workspace.load();
    const task = saved.tasks.at(-1);
    const rows = (saved.standard || saved.standardBlocked)?.draft?.resume || [];
    assert.ok(rows.length, `${task.status}: ${task.error || ''}`);
    const mine = rows.find(row => row.text.startsWith('Led 34'));
    assert.equal(mine.heading.title, 'Implementation Consultant / Customer Onboarding Specialist');
    assert.equal(mine.heading.dates, 'Jan 2021 - Feb 2022; Aug 2019 - Dec 2020');
    assert.ok(!(saved.standard?.draft.suggestions || []).some(note => /no title or dates/.test(note)), 'the stale note is dropped');
  } finally { await h.close(); }
});

// ---------------------------------------------------------------------------
// F22: the Apply screen
// ---------------------------------------------------------------------------
test('F22: the Apply screen shows readable labels and calls a location question what it is', () => {
  assert.equal(readableFieldLabel('smsConsent'), 'Text-message consent');
  assert.equal(readableFieldLabel('whatsAppConsent'), 'WhatsApp consent');
  assert.equal(readableFieldLabel('_systemfield_name'), 'Name');
  assert.equal(readableFieldLabel('first_name'), 'First name');
  assert.equal(readableFieldLabel('linkedinUrl'), 'LinkedIn URL');
  assert.equal(readableFieldLabel('question_3f9a2b7c-1d4e-4a5b-9c8d-123456789abc'), 'A question on this form');
  assert.equal(readableFieldLabel(''), 'A question on this form');
  for (const real of ['Phone', 'Resume/CV', 'Why do you want to work here?', 'Cover letter', 'LinkedIn Profile']) assert.equal(readableFieldLabel(real), real);
  assert.equal(sensitiveKind('Are you currently located, or open to relocating to NYC or SF?'), 'location');
  for (const personal of ['smsConsent', 'Gender', 'Are you legally authorized to work in the US?', 'Will you require sponsorship?', 'Desired salary', 'Do you consent to relocation data being stored?']) assert.equal(sensitiveKind(personal), 'personal', personal);
  assert.equal(sensitiveKind('Phone'), null);
  const fields = [
    { key: 'a', label: 'smsConsent', type: 'checkbox', required: false },
    { key: 'b', label: 'Are you currently located, or open to relocating to NYC or SF?', type: 'text', required: true },
    { key: 'c', label: 'Are you legally authorized to work in the US?', type: 'select-one', required: true },
    { key: 'd', label: 'Phone', type: 'text', required: false },
  ];
  const check = presubmitCheck({ fields, answers: { d: '555-0100' }, fill: { filled: ['Phone'], skipped: [], failed: [], readback: { d: '555-0100' } }, profile: {} });
  const by = key => check.items.find(item => item.key === key);
  assert.equal(by('a').label, 'Text-message consent');
  assert.equal(by('a').fieldLabel, 'smsConsent');
  assert.equal(by('a').reason, 'sensitive');
  assert.equal(by('b').reason, 'location');
  assert.match(by('b').text, /Where you would work is your call/);
  assert.equal(by('c').reason, 'sensitive');
  assert.equal(isSensitiveLabel(by('b').label), true, 'the answer is still left to the person');
});

// ---------------------------------------------------------------------------
// F23: career gaps
// ---------------------------------------------------------------------------
test('F23: gaps of six months or more are found, with the person\'s own breaks and short gaps left alone', async () => {
  const cv = cleanImportedText(await cvText(NAMES.gaps)).text;
  const gaps = careerGaps([{ id: 'cv', text: cv }], { asOf: new Date('2026-12-08') });
  assert.deepEqual(gaps.map(gap => [gap.fromLabel, gap.toLabel, gap.months]), [['April 2022', 'August 2024', 29], ['September 2018', 'January 2020', 17]]);
  assert.deepEqual(careerGaps([{ id: 'cv', text: cv }], { asOf: new Date('2026-12-08'), minMonths: 24 }).map(gap => gap.months), [29]);
  // Back-to-back and short breaks are not gaps; neither is a break the resume dates itself.
  const short = 'EXPERIENCE\nAcme Corp, Chicago, IL\nAnalyst | Jan 2020 - Mar 2021\nBeta LLC, Chicago, IL\nSenior Analyst | Jun 2021 - Present\n';
  assert.deepEqual(careerGaps([{ id: 'cv', text: short }], { asOf: new Date('2026-12-08') }), []);
  const broken = 'EXPERIENCE\nAcme Corp, Chicago, IL\nAnalyst | Jan 2018 - Mar 2019\nCareer break | Apr 2019 - Dec 2020\nBeta LLC, Chicago, IL\nSenior Analyst | Jan 2021 - Present\n';
  assert.deepEqual(careerGaps([{ id: 'cv', text: broken }], { asOf: new Date('2026-12-08') }), []);
  // Overlapping roles never make a gap; a person with no dated roles has none.
  const overlap = 'EXPERIENCE\nAcme Corp, Chicago, IL\nAnalyst | Jan 2018 - Dec 2020\nBeta LLC, Chicago, IL\nConsultant | Jun 2019 - Present\n';
  assert.deepEqual(careerGaps([{ id: 'cv', text: overlap }], { asOf: new Date('2026-12-08') }), []);
  assert.deepEqual(careerGaps([{ id: 'cv', text: 'Just some text' }]), []);
  // The question is kind, optional, and is a question (so the interview can see it was answered).
  const question = gapQuestion(gaps[0]);
  assert.match(question, /no job listed between April 2022 and August 2024 \(about 2 years\)/);
  assert.match(question, /nothing to be embarrassed about.*It's fine to skip this one\.$/);
  assert.ok(question.includes('?'));
  assert.equal(gapAddressed(gaps[0], [], []), false);
  assert.equal(gapAddressed(gaps[0], [], [question]), true);
  assert.equal(gapAddressed(gaps[0], [{ role: 'user', text: 'From 2022 to 2024 I was caring for my mother.' }], []), true);
  assert.equal(gapAddressed(gaps[0], [{ role: 'user', text: 'I closed the books in 2023 in four days.' }], []), false);
});

test('F23: the first interview turn asks about a gap, kindly, and does not ask twice', async () => {
  const cv = cleanImportedText(await cvText(NAMES.gaps)).text;
  const seen = [];
  const agent = (id, instruction, data, options) => {
    if (instruction.includes('Interview a')) {
      seen.push({ gaps: data.careerGaps || null, asked: data.askedBefore || null, instruction });
      // The model ignores the gap and asks about something else.
      return { summary: 'Thanks. Month-end close is a strong example.', strengths: ['Close process'], voice: 'Plain.', questions: ['What tools do you use for close?'], sampleAnswer: 'I close the books in four days.', gaps: [] };
    }
    return fixtureAgent(id, instruction, data, options);
  };
  const h = await harness({ agent });
  try {
    const state = (await h.request('state')).data;
    assert.equal((await h.request('profile', { profile: { ...candidate, name: 'Priya Raman', resume: cv }, revision: state.revision })).status, 200);
    assert.equal((await h.request('provider', { id: 'codex' })).status, 200);
    assert.equal((await h.request('conversation', { text: 'Month-end close: I cut it from 7 business days to 4 across 3 entities.' })).status, 202);
    await h.app.workflow.queue;
    assert.deepEqual(seen[0].gaps, [{ between: 'April 2022 to August 2024', months: 29, after: 'Franklin Mutual Insurance', before: 'Midwest Freight Partners' }, { between: 'September 2018 to January 2020', months: 17, after: 'Buckeye Supply Co.', before: 'Franklin Mutual Insurance' }]);
    assert.match(seen[0].instruction, /INPUT\.careerGaps.*nothing to be embarrassed about.*fine to skip/s);
    let conversation = (await h.app.workspace.load()).conversation;
    const reply = conversation.at(-1);
    assert.match(reply.text, /no job listed between April 2022 and August 2024/);
    assert.match(reply.text, /It's fine to skip this one\.$/);
    assert.doesNotMatch(reply.text, /What tools do you use/, 'the gap is the one question of the first turn');
    // The person answers (or skips); the same gap is not asked again.
    assert.equal((await h.request('conversation', { text: 'I was caring for my father.' })).status, 202);
    await h.app.workflow.queue;
    assert.equal(seen[1].gaps?.length, 1, 'only the older gap is left');
    assert.match(seen[1].gaps[0].between, /September 2018/);
    assert.equal(seen[1].asked.length, 1);
  } finally { await h.close(); }
});

// ---------------------------------------------------------------------------
// The picker and the paths a person actually uses
// ---------------------------------------------------------------------------
test('hosted: Word is read on the server; a photo or scanned PDF is offered to the person\'s own Claude, only after they say yes', async () => {
  const source = await import('node:fs').then(({ readFileSync }) => readFileSync(new URL('../plainhand/web/ui/profile.mjs', import.meta.url), 'utf8'));
  assert.match(source, /accept=\$\{state\.cloud \? HOSTED_RESUME_PICKER : '\.pdf,\.docx,\.md,\.txt,\.png,\.jpg,\.jpeg'\}/);
  const scanUi = await import('node:fs').then(({ readFileSync }) => readFileSync(new URL('../plainhand/web/ui/resume-scan.mjs', import.meta.url), 'utf8'));
  assert.match(scanUi, /HOSTED_RESUME_PICKER = '\.pdf,\.docx,\.md,\.txt,\.png,\.jpg,\.jpeg'/);
  const { importResume } = await import('../plainhand/cloud/resume-import.mjs');
  const { requestScan, readPendingScan, scanStatus, scanPictures, saveScanText, clearScan, SCAN_TTL_MS } = await import('../plainhand/cloud/resume-scan.mjs');
  const { Workspace } = await import('../plainhand/store.mjs');
  const { MemoryStorage } = await import('../plainhand/storage.mjs');
  const b64 = bytes => Buffer.from(bytes).toString('base64');
  // Word: read like the local app, with its plain refusals.
  const word = await importResume({ name: 'cv.docx', content: b64(makeDocx(['Riley Example', ['Analyst, Example Labs', '2021 – Present'], 'Built reports for the finance team.'])) });
  assert.match(word.text, /Riley Example[\s\S]*Analyst, Example Labs/);
  await assert.rejects(importResume({ name: 'cv.docx', content: b64('not a zip at all') }), /does not look like a Word \(\.docx\) file/);
  await assert.rejects(importResume({ name: 'cv.doc', content: b64('x') }), /can't read old Word \(\.doc\) files/);
  // A photo and a scanned PDF: no text, so the website asks first.
  const photo = await pictureFromHtml(browser, fixtureHtml(NAMES.scanned), 'png');
  assert.deepEqual(await importResume({ name: 'cv.png', content: b64(photo) }), { text: '', scan: 'image', preview: true });
  const scanned = await scannedPdfFromHtml(browser, fixtureHtml(NAMES.scanned));
  assert.deepEqual(await importResume({ name: 'cv.pdf', content: b64(scanned) }), { text: '', scan: 'pdf', preview: true });
  await assert.rejects(importResume({ name: 'cv.png', content: b64('not a png') }), /not a PNG picture/);
  // Nothing is held for Claude without the person's yes.
  const ws = new Workspace('scan-test', { storage: new MemoryStorage() });
  await assert.rejects(requestScan(ws, { name: 'cv.pdf', content: b64(scanned) }), /only after you say yes/);
  assert.equal(await readPendingScan(ws), null);
  const status = await requestScan(ws, { name: 'cv.pdf', content: b64(scanned), consent: true });
  assert.equal(status.status, 'waiting'); assert.equal(status.prompt, 'Use Plainhand to read my scanned resume.');
  assert.ok(!('content' in status), 'the website status never carries the file');
  // Claude gets real page pictures (PNG) from the scanned PDF, scaled to a readable size.
  const pictures = await scanPictures(await readPendingScan(ws));
  assert.equal(pictures.length, 1); assert.equal(pictures[0].mimeType, 'image/png');
  const png = Buffer.from(pictures[0].data, 'base64');
  assert.ok(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));
  const { width, height } = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  assert.ok(width >= 600 && width <= 1600 && height >= 800 && height <= 1600, `${width}x${height}`);
  // The picture really shows the page: a browser renders it, and it is not blank.
  const page = await browser.newPage();
  try {
    await page.setContent(`<img id=p src="data:image/png;base64,${pictures[0].data}">`);
    const ink = await page.evaluate(async () => { const img = document.getElementById('p'); await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; const g = c.getContext('2d'); g.drawImage(img, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; let dark = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128) dark++; return dark / (d.length / 4); });
    assert.ok(ink > 0.005 && ink < 0.5, `share of dark pixels ${ink}`);
  } finally { await page.close(); }
  // The text Claude read goes only to this record; the file is gone, the profile untouched.
  const before = (await ws.load()).profile;
  assert.deepEqual(await saveScanText(ws, '```\nLena Fischer\nDental Hygienist\n```'), { status: 'read', characters: 'Lena Fischer\nDental Hygienist'.length });
  const read = scanStatus(await readPendingScan(ws));
  assert.equal(read.status, 'read'); assert.equal(read.text, 'Lena Fischer\nDental Hygienist');
  assert.ok(!JSON.parse(await ws.read('data/plainhand/resume-scan.json')).content, 'the file is deleted once the text is back');
  assert.deepEqual((await ws.load()).profile, before, 'nothing goes into the profile until the person saves');
  await clearScan(ws);
  assert.equal(await readPendingScan(ws), null);
  await assert.rejects(saveScanText(ws, 'x'), /no scanned resume waiting/);
  // NO TEXT and expiry.
  await requestScan(ws, { name: 'cv.png', content: b64(photo), consent: true });
  assert.equal((await saveScanText(ws, 'NO TEXT')).status, 'empty');
  await requestScan(ws, { name: 'cv.png', content: b64(photo), consent: true }, { now: Date.now() - SCAN_TTL_MS - 1000 });
  assert.equal(await readPendingScan(ws), null, 'a file older than a day is deleted');
  assert.ok(zip([['a.txt', 'x']]).length > 20);
});

// ---------------------------------------------------------------------------
// In the browser: what a person sees and presses
// ---------------------------------------------------------------------------
test('browser: a Word file, a non-US CV and a scan go through the profile screen with plain messages', { timeout: 120000 }, async () => {
  const calls = [];
  const resumeScanner = async (bytes, { kind }) => { calls.push(kind); await new Promise(resolve => setTimeout(resolve, 2500)); return { text: 'Lena Fischer\nMinneapolis, MN · (612) 555-0139 · lena.fischer@example.com\nEXPERIENCE\nDental Hygienist, Northside Family Dental    2017 – Present' }; };
  const h = await harness({ resumeScanner });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const base = `http://127.0.0.1:${h.app.server.address().port}`;
    await h.app.workspace.saveProfile(candidate, (await h.app.workspace.load()).revision);
    await h.app.workspace.mutate(state => { state.provider = 'claude'; });
    await page.goto(base);
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: /^Profile & brain/ }).click();
    await page.getByRole('button', { name: /Your basics and resume/ }).click();
    // The picker offers Word files and photos.
    assert.equal(await page.locator('#resume-file').getAttribute('accept'), '.pdf,.docx,.md,.txt,.png,.jpg,.jpeg');
    const toast = text => page.locator('.toast-region').filter({ hasText: text }).waitFor();
    const resume = page.getByLabel('Your resume', { exact: true });
    for (const label of ['Full name', 'Phone', 'Location', 'Email']) await page.getByLabel(label).fill('');
    // A Word file fills the form and says which fields it filled.
    await page.locator('#resume-file').setInputFiles({ name: 'hannah.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: fixtureBytes('05-hannah-lindqvist-docx.docx') });
    await toast('Resume imported. I filled in your name, your email, your phone number and your location. Check everything, then save your profile.');
    assert.match(await resume.inputValue(), /Program Coordinator, Harbor Youth Alliance/);
    assert.equal(await page.getByLabel('Full name').inputValue(), 'Hannah Lindqvist');
    assert.equal(await page.getByLabel('Phone').inputValue(), '(617) 555-0175');
    // A non-US CV: the +91 number and the address are read, and the personal lines are named as left out.
    await page.getByLabel('Full name').fill('');
    await page.getByLabel('Phone').fill('');
    await page.getByLabel('Location').fill('');
    await page.getByLabel('Email').fill('');
    await page.locator('#resume-file').setInputFiles({ name: 'cv.pdf', mimeType: 'application/pdf', buffer: await pdfFromHtml(browser, fixtureHtml(NAMES.nonUs)) });
    // The earlier Word import said the same "filled in" sentence, so wait for what only this file says.
    await page.getByText(/I left out your photo box, date of birth, nationality and similar details, marital status and declaration/).first().waitFor();
    assert.equal(await page.getByLabel('Phone').inputValue(), '+91 98765 43210');
    assert.equal(await page.getByLabel('Location').inputValue(), 'Bengaluru, Karnataka, India');
    assert.doesNotMatch(await resume.inputValue(), /Date of birth|Marital status|passport size|I hereby declare/i);
    // A scanned PDF: nothing is sent until the person presses the button.
    await page.getByLabel('Full name').fill('');
    await page.getByLabel('Phone').fill('');
    await page.getByLabel('Location').fill('');
    await page.getByLabel('Email').fill('');
    await page.locator('#resume-file').setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: await scannedPdfFromHtml(browser, fixtureHtml(NAMES.scanned)) });
    await page.getByText('This PDF looks like a scan or a photo').waitFor();
    await page.getByText(/sends the file to your own Claude account, takes about a minute/).waitFor();
    assert.deepEqual(calls, []);
    await page.getByRole('button', { name: 'Read it with Claude' }).click();
    await page.getByRole('button', { name: 'Claude is reading your file…' }).waitFor();
    await toast('Claude copied this from your file, so read it through and fix anything it got wrong.');
    assert.deepEqual(calls, ['pdf']);
    assert.match(await resume.inputValue(), /Dental Hygienist, Northside Family Dental/);
    assert.equal(await page.getByLabel('Full name').inputValue(), 'Lena Fischer');
    assert.equal(await page.getByText('This PDF looks like a scan or a photo').count(), 0, 'the question is gone once answered');
    // A picture asks the same way, and "no thanks" sends nothing.
    await page.locator('#resume-file').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: await pictureFromHtml(browser, fixtureHtml(NAMES.scanned), 'jpeg') });
    await page.getByText('This is a picture of a resume').waitFor();
    await page.getByRole('button', { name: /No thanks, I'll paste the text/ }).click();
    assert.equal(await page.getByText('This is a picture of a resume').count(), 0);
    assert.deepEqual(calls, ['pdf']);
    // A file Plainhand can't read says how to get one it can.
    await page.locator('#resume-file').setInputFiles({ name: 'old.doc', mimeType: 'application/msword', buffer: Buffer.from('x') });
    await toast('Plainhand can\'t read old Word (.doc) files. In Word, choose File → Save As');
    assert.deepEqual(errors, []);
  } finally { await context.close(); await h.close(); }
});

test('browser: the format card shows what it could not read and clears an earlier file when a read fails', { timeout: 120000 }, async () => {
  const h = await harness();
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  try {
    const base = `http://127.0.0.1:${h.app.server.address().port}`;
    await page.route('**/api/format/preview', route => route.fulfill({ json: { image: 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%221%22%20height=%221%22/%3E' } }));
    await h.app.workspace.saveProfile(candidate, (await h.app.workspace.load()).revision);
    await page.goto(base);
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: /^Profile & brain/ }).click();
    await page.getByRole('button', { name: /Your resume format/ }).click();
    const toast = text => page.locator('.toast-region').filter({ hasText: text }).waitFor();
    const input = page.getByLabel('Resume PDF to read the format from');
    const sections = page.getByLabel('Section names, in order');
    // A two-column resume: Experience is among the sections.
    await input.setInputFiles({ name: 'two.pdf', mimeType: 'application/pdf', buffer: await pdfFromHtml(browser, fixtureHtml(NAMES.twoColumn)) });
    await toast('Read your format. Check it below, then save.');
    assert.match(await sections.inputValue(), /EXPERIENCE/);
    // A resume with no work history heading: the page says which section and why.
    await input.setInputFiles({ name: 'edu.pdf', mimeType: 'application/pdf', buffer: await pdfFromHtml(browser, '<h1>Riley Example</h1><p>riley@example.invalid · Boston, MA</p><h2>Education</h2><p>B.S., Example University, 2020</p><h2>Skills</h2><p>CAD, Python, statistics, writing, testing</p><h2>Languages</h2><p>English, Spanish and French at work</p>') });
    await toast('I read your format, but not everything.');
    await page.getByText(/could not find your work history section \(Experience, Employment or similar\)/).waitFor();
    // A scan: the error is plain, and the earlier file's values do not stay.
    await input.setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: await scannedPdfFromHtml(browser, fixtureHtml(NAMES.scanned)) });
    await toast('It may be a scan or a photo.');
    assert.doesNotMatch(await sections.inputValue(), /Education|Skills|Languages/i);
    assert.equal(await page.getByText(/could not find your work history section/).count(), 0);
  } finally { await context.close(); await h.close(); }
});
