import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { deriveFormat, cleanFormat, groupEntries, orderSections, renderResumeHtml, renderLetterHtml, verifyHeadings, parseBboxLayout, parseTextSizes, attachFontSizes, formatFromLayout, DEFAULT_FORMAT, normalizeResume, repairMisplacedAccomplishments, orderRolesNewestFirst } from '../plainhand/resume-format.mjs';
import { renderPacket } from '../plainhand/workflow.mjs';
import { createPlainhand } from '../plainhand-server.mjs';

// Two fictional resumes in deliberately different formats, rendered to real PDFs.
const STYLES = {
  classic: { css: "@page{size:Letter;margin:0.5in}body{font-family:'Times New Roman','Liberation Serif',serif;font-size:11pt;line-height:1.15;margin:0}h1{font-size:20pt;text-align:center;margin:0}.c{text-align:center}h2{font-size:11pt;text-transform:uppercase;border-bottom:1px solid #000;margin:8pt 0 2pt}.r{display:flex;justify-content:space-between}ul{margin:0;padding-left:16pt}", headings: ['Education', 'Experience', 'Projects', 'Skills'], sep: ' | ', right: true },
  modern: { css: "@page{size:A4;margin:0.75in}body{font-family:Arial,'Liberation Sans',sans-serif;font-size:10pt;line-height:1.4;margin:0}h1{font-size:24pt;margin:0}h2{font-size:13pt;margin:10pt 0 3pt}ul{list-style:none;margin:0;padding:0}li::before{content:'– '}", headings: ['Work Experience', 'Education', 'Technical Skills'], sep: ' · ', right: false },
};
async function pdfOf(style) {
  const row = (l, r) => style.right ? `<div class="r"><b>${l}</b><span>${r}</span></div>` : `<div><b>${l}</b> (${r})</div>`;
  const sec = h => `<h2>${h}</h2>${row('Example Organization', 'May 2025 – Present')}<ul><li>Designed and tested a lightweight chassis for the team over two seasons of work.</li><li>Ran forty bench tests and wrote the procedure the lab still uses today.</li></ul>`;
  const html = `<html><head><style>${style.css}</style></head><body><h1>Riley Example</h1><div class="c">riley@example.invalid${style.sep}+1 617 555 0100${style.sep}Boston, MA</div>${style.headings.map(sec).join('')}</body></html>`;
  const browser = await chromium.launch();
  try { const page = await browser.newPage(); await page.setContent(html); return await page.pdf({ preferCSSPageSize: true }); } finally { await browser.close(); }
}

test('a classic serif resume: letter, 0.5in, 11pt Times, centered name and contact, uppercase headings, dates at the right', async () => {
  const f = await deriveFormat(await pdfOf(STYLES.classic));
  assert.deepEqual([f.page, f.margins, f.font.family, f.font.size, f.font.lineHeight], ['letter', { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 }, 'serif', 11, 1.15]);
  assert.deepEqual([f.name.size, f.name.align, f.contact.separator, f.contact.align], [20, 'center', ' | ', 'center']);
  assert.deepEqual([f.headings.case, f.headings.size, f.sections], ['upper', 11, ['EDUCATION', 'EXPERIENCE', 'PROJECTS', 'SKILLS']]);
  assert.deepEqual([f.entry.datesRight, f.bullet], [true, '•']);
  assert.equal(f.font.name, 'Liberation Serif', 'font names read as people write them');
});

test('a modern sans resume: A4, 0.75in, 10pt Arial, left name, title-case headings, dates after the title, dash bullets', async () => {
  const f = await deriveFormat(await pdfOf(STYLES.modern));
  assert.deepEqual([f.page, f.margins.left, f.font.family, f.font.size, f.font.lineHeight], ['a4', 0.75, 'sans', 10, 1.4]);
  assert.deepEqual([f.name.size, f.name.align, f.contact.separator], [24, 'left', ' · ']);
  assert.deepEqual([f.headings.case, f.headings.size, f.sections], ['title', 13, ['Work Experience', 'Education', 'Technical Skills']]);
  assert.deepEqual([f.entry.datesRight, f.bullet], [false, '–']);
  assert.ok(!JSON.stringify(f).includes('Riley') && !JSON.stringify(f).includes('617'), 'only style is kept, never the resume text');
});

test('Experience leads the supporting sections; a saved candidate format wins over that order', () => {
  const role = { org: 'Example Pensions', title: 'Analyst', location: '', dates: '2020 to 2023' };
  const rows = [
    { section: 'Skills', heading: null, text: 'Excel' },
    { section: 'CFA Progress', heading: null, text: 'Level II candidate' },
    { section: 'Experience', heading: role, text: 'Built the forecast model.' },
    { section: 'Education', heading: { org: 'Example University', title: 'B.S. Finance', location: '', dates: '2020' }, text: '' },
  ];
  assert.deepEqual(normalizeResume(rows).map(entry => entry.section), ['Experience', 'Education', 'CFA Progress', 'Skills'], 'experience first, then the supporting sections');
  assert.deepEqual(normalizeResume(rows, { sections: ['Skills', 'Experience', 'CFA Progress', 'Education'] }).map(entry => entry.section), ['Skills', 'Experience', 'CFA Progress', 'Education'], 'the candidate’s own order is kept');
  // A section invented to explain an unknown employer is Experience, heading null.
  const invented = normalizeResume([{ section: 'Experience — employer and dates not supplied', heading: null, text: 'Built the forecast model.' }]);
  assert.deepEqual(invented.map(entry => [entry.section, entry.heading]), [['Experience', null]]);
  // A real experience section's name is kept and receives the heading-less lines.
  const proper = normalizeResume([{ section: 'Work Experience', heading: role, text: 'Built the model.' }, { section: 'Employment — dates unknown', heading: null, text: 'Ran the close.' }]);
  assert.deepEqual(proper.map(entry => entry.section), ['Work Experience', 'Work Experience']);
});

test('a heading-less accomplishment section moves under the only role; a title repeat is dropped', () => {
  const role = { org: 'Example Bio', title: 'Research Associate II', location: '', dates: '2019 to 2023' };
  const filler = { section: 'Experience', heading: role, text: 'Research Associate II.' };
  const accomplishment = { section: 'Research Accomplishments', heading: null, text: 'Developed a potency assay that cut turnaround from 5 days to 2.' };
  const out = repairMisplacedAccomplishments([filler, accomplishment]);
  assert.deepEqual([out.moved, out.dropped, out.ambiguous], [1, 1, false]);
  assert.deepEqual(out.resume.map(entry => [entry.section, entry.heading?.title, entry.text]), [['Experience', 'Research Associate II', accomplishment.text]]);
  // Two roles: nothing moves, and the caller is told the placement is ambiguous.
  const two = repairMisplacedAccomplishments([filler, { section: 'Experience', heading: { org: 'Example Two', title: 'Scientist', location: '', dates: '2015 to 2019' }, text: 'Ran screens.' }, accomplishment]);
  assert.deepEqual([two.moved, two.ambiguous], [0, true]);
  assert.deepEqual(two.roles.map(heading => heading.org), ['Example Bio', 'Example Two']);
  assert.deepEqual(two.sections, ['Research Accomplishments']);
  // A recognised section (Projects) or a credential-progress section never moves.
  assert.equal(repairMisplacedAccomplishments([filler, { section: 'Projects', heading: null, text: 'Built a dashboard.' }]).moved, 0);
  assert.equal(repairMisplacedAccomplishments([filler, { section: 'CFA Progress', heading: null, text: 'Level II candidate.' }]).moved, 0);
  // An unrecognised section that is not named for accomplishments is its own entry.
  assert.equal(repairMisplacedAccomplishments([filler, { section: 'Selected Projects', heading: null, text: 'Built a dashboard.' }]).moved, 0);
  assert.equal(repairMisplacedAccomplishments([filler, { section: 'Volunteer Leadership', heading: null, text: 'Ran a food bank shift.' }]).moved, 0);
});

test('a scanned or empty PDF is refused clearly', async () => {
  const browser = await chromium.launch();
  let pdf; try { const page = await browser.newPage(); await page.setContent('<p>hi</p>'); pdf = await page.pdf(); } finally { await browser.close(); }
  await assert.rejects(deriveFormat(pdf), /too little text/);
});

test('PDF text entities are decoded once, so an escaped entity stays escaped', () => {
  const word = '&amp;lt;tag&amp;gt; &amp;amp;';
  const xhtml = `<page width="612" height="792"><line xMin="0" yMin="0" xMax="10" yMax="10"><word xMin="0" yMin="0" xMax="10" yMax="10">${word}</word></line></page>`;
  assert.equal(parseBboxLayout(xhtml).lines[0].text, '&lt;tag&gt; &amp;');
});

test('headings are verified against the sources; unverifiable parts are left out', () => {
  const resume = [{ section: 'Experience', heading: { org: 'Example Pumps', title: 'Senior Engineer', location: 'Boston', dates: 'Summer 2026' }, text: 'x' }, { section: 'Skills', heading: 'nonsense', text: 'y' }];
  const dropped = verifyHeadings(resume, 'Intern, Example Pumps (summer 2026), Boston. Engineer.');
  assert.equal(dropped, 1, 'Senior is not in the sources');
  assert.deepEqual(resume[0].heading, { org: 'Example Pumps', title: '', location: 'Boston', dates: 'Summer 2026' });
  assert.equal(resume[1].heading, null);
});

test('lines group under their heading, sections follow the candidate’s order, and the HTML follows the format', () => {
  const h = { org: 'Example Pumps', title: 'Engineering Intern', location: 'Boston, MA', dates: 'Summer 2026' };
  const resume = [{ section: 'Skills', heading: null, text: 'SolidWorks' }, { section: 'Experience', heading: h, text: 'Wrote a test procedure' }, { section: 'Experience', heading: h, text: 'Ran 40 tests' }];
  const sections = groupEntries(resume);
  assert.deepEqual(sections.map(s => [s.name, s.blocks.length, s.blocks[0].lines.length]), [['Skills', 1, 1], ['Experience', 1, 2]]);
  const format = cleanFormat({ font: { family: 'serif', name: 'Garamond', size: 11 }, headings: { case: 'upper' }, sections: ['Experience', 'Skills'], entry: { datesRight: true }, bullet: '▪', page: 'a4' });
  assert.deepEqual(orderSections(sections, format).map(s => s.name), ['Experience', 'Skills']);
  const html = renderResumeHtml(format, { name: 'Riley Example', email: 'r@example.invalid', phone: '+1 617 555 0100', location: 'Boston' }, { resume });
  assert.match(html, /size:A4/); assert.match(html, /'Garamond', 'Times New Roman'/); assert.match(html, /content:"▪"/);
  assert.ok(html.includes('r@example.invalid') && html.includes('+1 617 555 0100'), 'the contact header renders email and phone locally');
  assert.ok(html.indexOf('EXPERIENCE') < html.indexOf('SKILLS'));
  assert.match(html, /<span class="title">Engineering Intern<\/span><span class="dates">Summer 2026<\/span>/);
  assert.equal((html.match(/<li>/g) || []).length, 2);
  const letter = renderLetterHtml(format, { name: 'Riley Example' }, { title: 'Engineer' }, 'Dear team,\n\nI build test rigs.');
  assert.equal((letter.match(/<p>/g) || []).length, 2);
  assert.deepEqual(cleanFormat({ bullet: '<script>', font: { size: 99 } }).bullet, '•');
  assert.equal(cleanFormat({ font: { size: 99 } }).font.size, DEFAULT_FORMAT.font.size);
});

test('the format is the candidate’s to save; packets render in it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-format-'));
  const app = await createPlainhand({ root });
  try {
    await assert.rejects(app.registry.run('format.save', { format: { font: { family: 'serif' } } }, { actor: 'agent', confirmed: true }), e => e.code === 'candidate_only');
    await app.registry.run('format.save', { format: { font: { family: 'serif', name: 'Georgia', size: 11 }, sections: ['Experience'], page: 'a4' } }, { actor: 'ui' });
    const state = await app.workspace.load();
    assert.equal(state.resumeFormat.font.name, 'Georgia');
    state.profile = { ...state.profile, name: 'Riley Example', email: 'r@example.invalid' };
    const job = { id: 'j1', company: 'Acme', title: 'Engineer', url: 'https://jobs.lever.co/acme/1', description: 'Role.', reportPath: 'reports/hl-test.md' };
    const packet = { resume: [{ section: 'Experience', heading: { org: 'Example Pumps', title: 'Intern', location: '', dates: '2026' }, text: 'Ran 40 tests', evidence: [] }], coverLetter: 'Hello.', answers: [] };
    const out = await renderPacket(app.workspace, state, job, packet);
    const html = await app.workspace.read(out.pdf.replace(/\.pdf$/, '.html'));
    assert.match(html, /'Georgia'/); assert.match(html, /size:A4/);
    await app.registry.run('format.save', { reset: true }, { actor: 'ui' });
    assert.equal((await app.workspace.load()).resumeFormat, undefined);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('newest-first ordering moves whole roles by date and keeps everything else in place', () => {
  const role = (org, dates) => ({ org, title: 'Scientist', location: '', dates });
  const resume = [
    { section: 'Summary', heading: null, text: 'Summary line.' },
    { section: 'Experience', heading: role('Genomics', '2016 to 2023'), text: 'G1.' },
    { section: 'Experience', heading: role('Genomics', '2016 to 2023'), text: 'G2.' },
    { section: 'Experience', heading: role('Bioinstruments', '2025 to 2026'), text: 'B1.' },
    { section: 'Experience', heading: role('Cell', '2012 to 2016'), text: 'C1.' },
    { section: 'Experience', heading: role('Startup', '2024 to present'), text: 'S1.' },
    { section: 'Education', heading: role('University', '2012'), text: '' },
  ];
  assert.deepEqual(orderRolesNewestFirst(resume).map(entry => entry.text || entry.section), ['Summary line.', 'B1.', 'S1.', 'G1.', 'G2.', 'C1.', 'Education']);
});

test('hyphenated words render unbroken so extractors read them whole', () => {
  const html = renderResumeHtml({}, { name: 'A' }, { resume: [{ section: 'Summary', heading: null, text: 'Built liquid-handling automation & cell-based assays.' }] });
  assert.match(html, /<span class="nobreak">liquid-handling<\/span>/);
  assert.match(html, /&amp;/);
  assert.match(html, /\.nobreak\{white-space:nowrap\}/);
});

test('review 23931b5: newest first by start date; passing drafts, undated roles and loose lines stay put', () => {
  const role = (org, dates) => ({ org, title: 'T', location: '', dates });
  const row = (org, dates, text, section = 'Experience') => ({ section, heading: org ? role(org, dates) : null, text });
  const order = rows => orderRolesNewestFirst(rows).map(entry => entry.text);
  // Already newest first by start: untouched, even with an ongoing older role or overlap.
  assert.deepEqual(order([row('A', '2020 to 2023', 'a'), row('B', '2018 to present', 'b')]), ['a', 'b']);
  assert.deepEqual(order([row('A', '2020 to 2021', 'a'), row('B', '2016 to 2023', 'b')]), ['a', 'b']);
  // An undated role keeps its slot.
  assert.deepEqual(order([row('Cur', 'Summer 2025', 'cur'), row('Old', '2016 to 2023', 'old'), row('New', '2024 to 2025', 'new')]), ['cur', 'new', 'old']);
  // The candidate's own section name counts.
  assert.deepEqual(order([row('Old', '2016 to 2023', 'old', 'Professional History'), row('New', '2025 to 2026', 'new', 'Professional History')]), ['new', 'old']);
  // A heading-less line travels with the role above it.
  assert.deepEqual(order([row('Old', '2016 to 2023', 'old'), row(null, '', 'loose'), row('New', '2025 to 2026', 'new')]), ['new', 'old', 'loose']);
});

test('review 97f3a7e: roles are ordered across experience sections, and candidate names like Professional Roles count', () => {
  const role = (org, dates) => ({ org, title: 'T', location: '', dates });
  const row = (org, dates, text, section = 'Experience') => ({ section, heading: role(org, dates), text });
  const out = orderRolesNewestFirst([{ section: 'Summary', heading: null, text: 's' }, row('A', '2016 to 2020', 'a'), row('B', '2025 to 2026', 'b'), row('C', '2019 to 2021', 'c', 'Work History')]);
  assert.deepEqual(out.map(entry => `${entry.text}:${entry.section}`), ['s:Summary', 'b:Experience', 'c:Experience', 'a:Experience']);
  assert.deepEqual(orderRolesNewestFirst([row('Old', '2016 to 2020', 'old', 'Professional Roles'), row('New', '2025 to 2026', 'new', 'Professional Roles')]).map(entry => entry.text), ['new', 'old']);
});

test('review 983c762: volunteer and board sections are never merged; apart employment sections stay in place', () => {
  const role = (org, dates) => ({ org, title: 'T', location: '', dates });
  const out = orderRolesNewestFirst([{ section: 'Experience', heading: role('Acme', '2016 to 2020'), text: 'a' }, { section: 'Volunteer Roles', heading: role('Food bank', '2025 to present'), text: 'v' }]);
  assert.deepEqual(out.map(entry => `${entry.text}:${entry.section}`), ['a:Experience', 'v:Volunteer Roles']);
  const apart = orderRolesNewestFirst([{ section: 'Summary', heading: null, text: 's' }, { section: 'Experience', heading: role('A', '2016 to 2020'), text: 'a' }, { section: 'Education', heading: role('U', '2012'), text: 'u' }, { section: 'Professional Roles', heading: role('B', '2025 to 2026'), text: 'b' }]);
  assert.deepEqual(apart.map(entry => `${entry.text}:${entry.section}`), ['s:Summary', 'a:Experience', 'u:Education', 'b:Professional Roles']);
});

test('review d2a6000: a bare Roles or Positions section is ordered newest first', () => {
  const role = (org, dates) => ({ org, title: 'T', location: '', dates });
  assert.deepEqual(orderRolesNewestFirst(normalizeResume([{ section: 'Roles', heading: role('Old', '2015 to 2018'), text: 'old' }, { section: 'Roles', heading: role('New', '2024 to 2025'), text: 'new' }])).map(entry => entry.text), ['new', 'old']);
});

// E2E finding 11: a groff/PostScript PDF (Type 1 Times) read as text 9, heading 7 and name 9,
// and lost EDUCATION, its first heading, to the name. Line-box heights are a Chromium-calibrated
// estimate; the PDF's real font sizes (pdftohtml) replace them when present.
test('real font sizes replace the line-box estimate, and a heading is never taken for the name', () => {
  // A groff-like page: box heights that read small, true sizes 10 body, 11 headings, name and
  // contact on one body-size line. pdftohtml ran zoomed (3 units per point here).
  const line = (y, x, text, h) => `<line xMin="${x}" yMin="${y}" xMax="${x + 6 * text.length}" yMax="${y + h}">${text.split(' ').map((w, i) => `<word xMin="${x + 40 * i}" yMin="${y}" xMax="${x + 40 * i + 30}" yMax="${y + h}">${w}</word>`).join('')}</line>`;
  const rows = [[72, 'Jordan Avery | jordan.avery@example.invalid | (555) 010-0199', 9, 10], [96, 'EDUCATION', 7.9, 11], [108, 'Example University, B.S. Finance', 9, 10], [132, 'EXPERIENCE', 7.9, 11], [144, 'Northwind Capital, Analyst Intern', 9, 10], [156, '• Built a monthly variance model.', 9, 10], [168, '• Reconciled vendor invoices weekly.', 9, 10], [192, 'SKILLS', 7.9, 11], [204, 'Excel, SQL, Python', 9, 10]];
  const xhtml = `<page width="595.000000" height="842.000000">${rows.map(([y, t, h]) => line(y, 54, t, h)).join('')}</page>`;
  const xml = `<page number="1" height="2526" width="1785"><fontspec id="0" size="30" family="Times"/><fontspec id="1" size="33" family="Times"/>${rows.map(([y, t, , size]) => `<text top="${y * 3}" left="162" width="${18 * t.length}" height="30" font="${size === 11 ? 1 : 0}">${t}</text>`).join('')}</page>`;
  const estimate = formatFromLayout(parseBboxLayout(xhtml), ['Times-Roman']);
  assert.ok(estimate.headings.size < estimate.font.size + 0.5, 'the box estimate alone misreads this page (the defect)');
  const runs = parseTextSizes(xml, 842);
  assert.deepEqual([runs[0].size, runs[1].size, runs[1].top], [10, 11, 96], 'sizes and positions scale back to points');
  const format = formatFromLayout(attachFontSizes(parseBboxLayout(xhtml), runs), ['Times-Roman']);
  assert.deepEqual([format.font.size, format.headings.size, format.name.size, format.font.lineHeight], [10, 11, 10, 1.2]);
  assert.deepEqual(format.sections, ['EDUCATION', 'EXPERIENCE', 'SKILLS'], 'the first heading is a section, not the name');
  // Without pdftohtml output nothing changes: the estimate is used for every line.
  assert.deepEqual(formatFromLayout(attachFontSizes(parseBboxLayout(xhtml), []), ['Times-Roman']), estimate);
});

test('heading verification binds employer, title, dates and location to one source record', () => {
  const source = '## Experience\n### Acme Corp — Data Analyst\nBoston | 2021 to 2023\n- Built reports.\n- Ran audits.\n- Trained staff.\n### Globex — Senior Director\nChicago | 2023 to 2026\n- Ran budgets.';
  const mixed = [{ section: 'Experience', heading: { org: 'Acme Corp', title: 'Senior Director', location: 'Boston', dates: '2021 to 2023' }, text: 'Built reports.' }];
  assert.equal(verifyHeadings(mixed, source), 1);
  assert.deepEqual(mixed[0].heading, { org: 'Acme Corp', title: '', location: 'Boston', dates: '2021 to 2023' });
  const honest = [{ section: 'Experience', heading: { org: 'Globex', title: 'Senior Director', location: 'Chicago', dates: '2023 to 2026' }, text: 'Ran budgets.' }];
  assert.equal(verifyHeadings(honest, source), 0);
});

test('heading verification rejects reversed date ranges and unverified non-Latin values', () => {
  const reversed = [{ section: 'Experience', heading: { org: 'Acme Corp', title: 'Data Analyst', location: '', dates: '2023 to 2021' }, text: 'x' }];
  assert.equal(verifyHeadings(reversed, 'Acme Corp, Data Analyst, 2021 to 2023 and 2023 to 2021'), 1);
  assert.equal(reversed[0].heading.dates, '');
  const monthReversed = [{ section: 'Experience', heading: { org: 'Acme Corp', title: '', location: '', dates: 'Dec 2024 – Jan 2024' }, text: 'x' }];
  verifyHeadings(monthReversed, 'Acme Corp Dec 2024 Jan 2024');
  assert.equal(monthReversed[0].heading.dates, '');
  const numeric = [{ heading: { org: 'Acme Corp', dates: '2024-12–2024-01' } }];
  assert.equal(verifyHeadings(numeric, 'Acme Corp, 2024-12–2024-01'), 1);
  assert.equal(numeric[0].heading.dates, '');
  const nonLatin = [{ section: 'Experience', heading: { org: 'Acme Corp', title: '', location: '東京', dates: '' }, text: 'x' }];
  assert.equal(verifyHeadings(nonLatin, 'Acme Corp, Osaka'), 1, 'a non-Latin location the sources never state is dropped');
  assert.equal(nonLatin[0].heading.location, '');
  const stated = [{ section: 'Experience', heading: { org: 'Acme Corp', title: '', location: '東京', dates: '' }, text: 'x' }];
  assert.equal(verifyHeadings(stated, 'Acme Corp, 東京'), 0);
  assert.equal(stated[0].heading.location, '東京');
});

test('roles starting in January and December of the same year never tie', () => {
  const resume = [
    { section: 'Experience', heading: { org: 'Early', title: 'Analyst', location: '', dates: 'Jan 2024 to Nov 2024' }, text: 'a' },
    { section: 'Experience', heading: { org: 'Late', title: 'Analyst', location: '', dates: 'Dec 2024 to Present' }, text: 'b' },
  ];
  assert.deepEqual(orderRolesNewestFirst(resume).map(entry => entry.heading.org), ['Late', 'Early']);
});

test('consecutive plain-text roles and distinct factual sources cannot supply each other’s headings', () => {
  const row = () => ({ text: 'Work sample', heading: { org: 'Acme', title: 'Director', dates: '2021 to 2023', location: '東京' } });
  for (const source of [
    'Acme — Analyst — 2021 to 2023\nOther — Director — 2024 to 2025 — 東京',
    [{ id: 'cv', text: 'Acme — Analyst — 2021 to 2023' }, { id: 'story', text: 'Director\nLocation: 東京' }],
  ]) {
    const entry = row();
    assert.equal(verifyHeadings([entry], source), 2);
    assert.deepEqual(entry.heading, { org: 'Acme', title: '', dates: '2021 to 2023', location: '' });
  }
});

test('heading verification keeps a title and dates written on the line under the employer', () => {
  // A common layout: "Employer, City" then "Title | Mon YYYY - Mon YYYY". The audit's
  // imported resume lost every title and date to this.
  const source = 'EXPERIENCE\nNorthwind Payroll, Chicago, IL\nAccount Manager, Mid-Market | Mar 2022 - Jun 2025\n  • Managed 40 accounts.\nContoso Fleet, Milwaukee, WI\nImplementation Consultant | Jan 2021 - Feb 2022\n  • Ran 12 rollouts.';
  const resume = [
    { section: 'Experience', heading: { org: 'Northwind Payroll', title: 'Account Manager, Mid-Market', location: 'Chicago, IL', dates: 'Mar 2022 - Jun 2025' }, text: 'Managed 40 accounts.' },
    { section: 'Experience', heading: { org: 'Contoso Fleet', title: 'Implementation Consultant', location: 'Milwaukee, WI', dates: 'Jan 2021 - Feb 2022' }, text: 'Ran 12 rollouts.' },
  ];
  assert.equal(verifyHeadings(resume, source), 0);
  assert.equal(resume[0].heading.title, 'Account Manager, Mid-Market');
  assert.equal(resume[1].heading.dates, 'Jan 2021 - Feb 2022');
  // One role's title is still never recombined with the other role's employer and dates.
  const mixed = [{ section: 'Experience', heading: { org: 'Northwind Payroll', title: 'Implementation Consultant', location: 'Chicago, IL', dates: 'Mar 2022 - Jun 2025' }, text: 'Managed 40 accounts.' }];
  assert.equal(verifyHeadings(mixed, source), 1);
  assert.equal(mixed[0].heading.title, '');
});

// The visible text of rendered markup (test-only; the HTML is Plainhand's own output).
const textOf = markup => markup.split(/<[^>]*>/).join('');

test('a heading with an empty employer never starts with a comma, in either layout', () => {
  const entry = heading => ({ section: 'Experience', heading, text: 'Cared for a family member full time.' });
  for (const datesRight of [false, true]) {
    const format = cleanFormat({ entry: { datesRight } });
    const html = renderResumeHtml(format, { name: 'Riley Example' }, { resume: [
      entry({ org: '', title: 'Career break', location: '', dates: '2021 to 2023' }),
      entry({ org: '', title: 'Career break', location: 'Boston, MA', dates: '' }),
    ] });
    const heads = [...html.matchAll(/<div class="head">([\s\S]*?)<\/div>/g)].map(match => textOf(match[1]));
    assert.ok(heads.length >= 2);
    for (const text of heads) assert.doesNotMatch(text.trim(), /^[,;]|,\s*,|\(\s*\)/, `datesRight=${datesRight}: "${text}"`);
    if (!datesRight) assert.deepEqual(heads.map(text => text.trim()), ['Career break (2021 to 2023)', 'Career break, Boston, MA']);
  }
  const full = renderResumeHtml(cleanFormat({ entry: { datesRight: false } }), { name: 'Riley Example' }, { resume: [entry({ org: 'Example Co', title: 'Analyst', location: 'Boston', dates: '2020 to 2021' })] });
  assert.match(textOf(full), /Example Co, Analyst, Boston \(2020 to 2021\)/, 'a full heading is unchanged');
});

test('a letter’s closing line and the name under it render as one block', () => {
  const html = renderLetterHtml(cleanFormat({}), { name: 'Riley Example' }, { title: 'Engineer' }, 'Dear Hiring Team,\n\nI build test rigs.\n\nSincerely,\nRiley Example');
  assert.match(html, /<p>Sincerely,<br>Riley Example<\/p>/);
  assert.equal((html.match(/<p>/g) || []).length, 3, 'greeting, body and one closing block');
});

test('tight single-spaced PDF keeps the first section heading when its bbox touches the contact line', () => {
  const line = (yMin, yMax, x, text) => `<line xMin="${x}" yMin="${yMin}" xMax="${x + 6 * text.length}" yMax="${yMax}">${text.split(' ').map((w, i) => `<word xMin="${x + 30 * i}" yMin="${yMin}" xMax="${x + 30 * i + 25}" yMax="${yMax}">${w}</word>`).join('')}</line>`;
  const xhtml = `<page width="612" height="792">${[
    line(22.4, 46.8, 250, 'Jordan Example'),
    line(47.48, 57.45, 110, 'Queens, NY | (555) 010-0199 | jordan@example.invalid'),
    line(57.39, 69.02, 36, 'EDUCATION'),
    line(70.14, 81.77, 36, 'Example University, B.S. Mechanical Engineering'),
    line(96.0, 107.6, 36, 'PROFESSIONAL EXPERIENCE'),
    line(108.5, 120.1, 36, '• Designed sewer plans in AutoCAD.'),
    line(134.0, 145.6, 36, 'PROJECT EXPERIENCE'),
    line(146.5, 158.1, 36, '• Built a pressure test fixture.'),
    line(172.0, 183.6, 36, 'TECHNICAL SKILLS'),
    line(184.5, 196.1, 36, 'SOLIDWORKS, AutoCAD, MATLAB'),
  ].join('')}</page>`;
  const format = formatFromLayout(parseBboxLayout(xhtml), ['TimesNewRomanPSMT']);
  assert.deepEqual(format.sections, ['EDUCATION', 'PROFESSIONAL EXPERIENCE', 'PROJECT EXPERIENCE', 'TECHNICAL SKILLS']);
});

test('Project Experience, Research Experience, Volunteer Experience, and Leadership Experience stay distinct from Professional Experience', () => {
  const job = { org: 'Municipal Water Dept', title: 'Engineering Intern', location: 'Queens, NY', dates: 'May 2025 – Aug 2025' };
  const project = { org: 'Student Rocketry Team', title: 'Project Lead', location: 'Binghamton, NY', dates: 'Jan 2025 – Present' };
  const research = { org: 'Materials Lab', title: 'Undergraduate Researcher', location: 'Binghamton, NY', dates: '2024 – 2025' };
  const rows = [
    { section: 'EDUCATION', heading: { org: 'Example University', title: 'B.S. Mechanical Engineering', location: '', dates: 'May 2026' }, text: '' },
    { section: 'PROFESSIONAL EXPERIENCE', heading: job, text: 'Designed sewer infrastructure plans in AutoCAD.' },
    { section: 'PROJECT EXPERIENCE', heading: project, text: 'Built a dual-deploy recovery simulation tool.' },
    { section: 'RESEARCH EXPERIENCE', heading: research, text: 'Tested composite coupons under ASTM D3039.' },
    { section: 'VOLUNTEER EXPERIENCE', heading: { org: 'Robotics Club', title: 'Mentor', location: '', dates: '2024' }, text: 'Mentored high school teams.' },
    { section: 'LEADERSHIP EXPERIENCE', heading: { org: 'ASME Chapter', title: 'Treasurer', location: '', dates: '2024' }, text: 'Managed club workshop budget.' },
  ];
  const normalized = normalizeResume(rows, { sections: ['EDUCATION', 'PROFESSIONAL EXPERIENCE', 'PROJECT EXPERIENCE', 'RESEARCH EXPERIENCE', 'VOLUNTEER EXPERIENCE', 'LEADERSHIP EXPERIENCE'] });
  assert.deepEqual(normalized.map(e => e.section), [
    'EDUCATION',
    'PROFESSIONAL EXPERIENCE',
    'PROJECT EXPERIENCE',
    'RESEARCH EXPERIENCE',
    'VOLUNTEER EXPERIENCE',
    'LEADERSHIP EXPERIENCE',
  ]);
  const repaired = repairMisplacedAccomplishments([
    { section: 'PROFESSIONAL EXPERIENCE', heading: job, text: 'Designed sewer plans.' },
    { section: 'PROJECT EXPERIENCE', heading: project, text: 'Built a simulation tool.' },
    { section: 'Key Accomplishments', heading: null, text: 'Audited contractor job costs.' },
  ]);
  assert.equal(repaired.ambiguous, false, 'a student project under Project Experience is not a second employment role');
  assert.equal(repaired.moved, 1);
  assert.equal(repaired.resume.find(e => e.text === 'Built a simulation tool.').section, 'PROJECT EXPERIENCE');
});

test('heading verification preserves two-line PDF roles, returning-intern date ranges, and sub-projects under one org while still blocking cross-org spoofs', () => {
  const cv = [
    'PROFESSIONAL EXPERIENCE',
    'Municipal Water Authority                                                 Queens, NY',
    'Mechanical Engineering Intern              May 2024 - Aug. 2024; May 2025 - Aug. 2025',
    '   Designed sewer plans in AutoCAD.',
    'PROJECT EXPERIENCE',
    'University Rocketry Team                                              Binghamton, NY',
    'Recovery Simulation Tool                                        Jan. 2025 - Present',
    '   Built a browser-based simulator.',
    'Hydrostatic Pressure Tester                                        Jan. - May 2025',
    '   Conducted FEA stress analysis.',
    'Formula SAE                                                           Binghamton, NY',
    'Suspension Team Intern                                             Aug. - Dec. 2022',
    '   Designed suspension components.',
  ].join('\n');
  const entries = [
    { heading: { org: 'Municipal Water Authority', title: 'Mechanical Engineering Intern', location: 'Queens, NY', dates: 'May 2024 - Aug. 2024; May 2025 - Aug. 2025' } },
    { heading: { org: 'University Rocketry Team', title: 'Recovery Simulation Tool', location: 'Binghamton, NY', dates: 'Jan. 2025 - Present' } },
    { heading: { org: 'University Rocketry Team', title: 'Hydrostatic Pressure Tester', location: 'Binghamton, NY', dates: 'Jan. - May 2025' } },
    { heading: { org: 'Formula SAE', title: 'Suspension Team Intern', location: 'Binghamton, NY', dates: 'Aug. - Dec. 2022' } },
    { heading: { org: 'Formula SAE', title: 'Mechanical Engineering Intern', location: 'Queens, NY', dates: 'May 2024 - Aug. 2024; May 2025 - Aug. 2025' } },
  ];
  const dropped = verifyHeadings(entries, [{ id: 'cv', text: cv }]);
  assert.equal(dropped, 3, 'only the cross-org spoof drops fields');
  assert.deepEqual(entries[0].heading, { org: 'Municipal Water Authority', title: 'Mechanical Engineering Intern', location: 'Queens, NY', dates: 'May 2024 - Aug. 2024; May 2025 - Aug. 2025' });
  assert.deepEqual(entries[2].heading, { org: 'University Rocketry Team', title: 'Hydrostatic Pressure Tester', location: 'Binghamton, NY', dates: 'Jan. - May 2025' });
  assert.deepEqual(entries[4].heading, { org: 'Formula SAE', title: '', location: '', dates: '' });
});
