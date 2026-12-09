// PDF reading must work on a computer with no Poppler. pdftotext stays the first choice
// where it exists; a missing one (ENOENT) falls back to the built-in pdfjs reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { deriveFormat, renderResumeHtml, cleanFormat, DEFAULT_FORMAT } from '../plainhand/resume-format.mjs';
import { extractPdfText, atsCheckPdf, INSTALL_HINT } from '../plainhand/ats-check.mjs';
import { pdfjsText, pdfjsLayout, extractText, PdfReadError } from '../plainhand/pdf-text.mjs';

const enoent = async () => { throw Object.assign(new Error('spawn pdftotext ENOENT'), { code: 'ENOENT' }); };
const hasPoppler = !spawnSync('pdftotext', ['-v']).error;

const profile = { name: 'Riley Example', email: 'riley@example.invalid', phone: '+1 617 555 0100', location: 'Boston, MA', links: 'example.invalid/riley' };
const role = (org, title, dates) => ({ org, title, location: 'Boston, MA', dates });
const packet = { resume: [
  { section: 'Experience', heading: role('Example Labs', 'Engineer', 'May 2022 – Present'), text: 'Designed and tested a lightweight chassis for the team over two seasons of work.' },
  { section: 'Experience', heading: role('Example Labs', 'Engineer', 'May 2022 – Present'), text: 'Ran forty bench tests and wrote the procedure the lab still uses today.' },
  { section: 'Education', heading: role('Example University', 'B.S. Mechanical Engineering', '2018 – 2022'), text: '' },
  { section: 'Skills', heading: null, text: 'CAD, Python, bench testing, statistics, technical writing' },
] };
const FORMATS = {
  default: DEFAULT_FORMAT,
  serifCentered: { ...DEFAULT_FORMAT, font: { family: 'serif', name: 'Times New Roman', size: 12, lineHeight: 1.2 }, margins: { top: 1, right: 1, bottom: 1, left: 1 }, name: { size: 26, align: 'center' }, contact: { separator: ' | ', align: 'center' }, headings: { case: 'title', size: 13, rule: false }, entry: { datesRight: false, titleItalic: false }, bullet: '–' },
  a4Compact: { ...DEFAULT_FORMAT, page: 'a4', font: { family: 'sans', name: 'Arial', size: 9.5, lineHeight: 1.5 }, margins: { top: 0.4, right: 0.5, bottom: 0.4, left: 0.5 } },
};

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });
async function pdfOf(format) {
  const page = await browser.newPage();
  try { await page.setContent(renderResumeHtml(cleanFormat(format), profile, packet)); return await page.pdf({ preferCSSPageSize: true }); } finally { await page.close(); }
}
async function pdfOfHtml(html) {
  const page = await browser.newPage();
  try { await page.setContent(html); return await page.pdf(); } finally { await page.close(); }
}

test('deriveFormat reads a real PDF with no Poppler, and matches what Poppler derives', async t => {
  for (const [name, format] of Object.entries(FORMATS)) {
    const pdf = await pdfOf(format);
    const viaPdfjs = await deriveFormat(pdf, { runner: enoent });
    // The format the resume was rendered in comes back (the layout is real, not a default).
    assert.equal(viaPdfjs.source, 'derived');
    assert.equal(viaPdfjs.page, format.page, name);
    assert.equal(viaPdfjs.font.size, format.font.size, name);
    assert.equal(viaPdfjs.font.family, format.font.family, name);
    assert.equal(viaPdfjs.name.size, format.name.size, name);
    assert.equal(viaPdfjs.name.align, format.name.align, name);
    assert.equal(viaPdfjs.margins.left, format.margins.left, name);
    assert.equal(viaPdfjs.entry.datesRight, format.entry.datesRight, name);
    assert.deepEqual(viaPdfjs.sections.map(s => s.toLowerCase()), ['experience', 'education', 'skills'], name);
    assert.ok(!JSON.stringify(viaPdfjs).includes('Riley') && !JSON.stringify(viaPdfjs).includes('617'), 'only style is kept, never the resume text');
    if (hasPoppler) assert.deepEqual(viaPdfjs, await deriveFormat(pdf), `${name}: pdfjs and Poppler derive the same format`);
    else t.diagnostic('pdftotext is not installed here, so the Poppler comparison was skipped');
  }
});

test('deriveFormat refuses a PDF with too little text without Poppler, and never says "install Poppler"', async () => {
  const pdf = await pdfOfHtml('<p>hi</p>');
  await assert.rejects(deriveFormat(pdf, { runner: enoent }), /too little text/);
  await assert.rejects(deriveFormat(Buffer.from('not a pdf'), { runner: enoent }), error => !/Poppler/i.test(error.message) && /PDF/.test(error.message));
});

// A Git for Windows pdftotext can be on PATH and still exit with code 99 on every PDF, which
// used to surface as "The agent exited with code 99". Any pdftotext failure now switches to
// the built-in reader; only a PDF that reader cannot read is reported.
test('deriveFormat falls back to pdfjs when pdftotext fails, not only when it is missing', async () => {
  const broken = async () => { throw Object.assign(new Error('The agent exited with code 99. Check its CLI in your terminal, then retry.'), { code: 99 }); };
  const pdf = await pdfOf(FORMATS.default);
  const viaPdfjs = await deriveFormat(pdf, { runner: broken });
  assert.equal(viaPdfjs.source, 'derived');
  assert.deepEqual(viaPdfjs, await deriveFormat(pdf, { runner: enoent }), 'a failing pdftotext reads exactly like a missing one');
  // A PDF pdfjs cannot read either is reported in plain words, never as the tool's exit code.
  await assert.rejects(deriveFormat(Buffer.from('%PDF-1.4 garbage'), { runner: broken }), error => !/code 99|agent|CLI/i.test(error.message));
});

test('extractPdfText falls back to pdfjs when pdftotext is missing, and the text keeps reading order', async () => {
  const pdf = await pdfOf(FORMATS.default);
  const result = await extractPdfText(pdf, { runner: enoent });
  assert.equal(result.unavailable, undefined);
  const lines = result.text.split('\n').map(line => line.trim()).filter(Boolean);
  assert.equal(lines[0], 'Riley Example');
  assert.match(lines[1], /riley@example\.invalid · \+1 617 555 0100/);
  // A bullet reads before its text, as on the page (Chromium draws it after).
  assert.ok(lines.some(line => line.startsWith('• Designed and tested a lightweight chassis')), lines.join('\n'));
  assert.ok(lines.indexOf('EXPERIENCE') < lines.findIndex(l => l.startsWith('Example University')));
  const check = await atsCheckPdf(pdf, { profile, lines: packet.resume.map(e => e.text) }, { extract: p => extractPdfText(p, { runner: enoent }) });
  assert.equal(check.state, 'passed', JSON.stringify(check.checks));
});

test('pdftotext is still the first choice when it runs, and any failure of it falls back to pdfjs', async () => {
  const calls = [];
  const runner = async (command, args) => { calls.push(command); return { stdout: 'text from poppler' }; };
  const pdfjs = async () => { throw new Error('pdfjs must not run'); };
  assert.deepEqual(await extractText(Buffer.from('%PDF-1.4'), { runner, pdfjs }), { text: 'text from poppler', engine: 'pdftotext' });
  assert.deepEqual(calls, ['pdftotext']);
  // Any pdftotext failure, not only a missing one, hands over to the built-in reader.
  const failing = async () => { throw Object.assign(new Error('The agent exited with code 99.'), { code: 99 }); };
  assert.deepEqual(await extractText(Buffer.from('%PDF-1.4'), { runner: failing, pdfjs: async () => 'text from pdfjs' }), { text: 'text from pdfjs', engine: 'pdfjs' });
  // And when the built-in reader fails too, its error (not pdftotext's exit code) is what is reported.
  await assert.rejects(extractText(Buffer.from('%PDF-1.4'), { runner: failing, pdfjs: async () => { throw new PdfReadError('DAMAGED', 'This PDF is damaged or cannot be read.'); } }), /damaged/);
});

test('the install hint is the last resort: only when pdfjs itself cannot run', async () => {
  const pdf = await pdfOf(FORMATS.default);
  const noPdfjs = async () => { throw new PdfReadError('PDFJS_UNAVAILABLE', 'missing'); };
  assert.equal((await extractPdfText(pdf, { runner: enoent, pdfjs: noPdfjs })).unavailable, INSTALL_HINT);
  assert.match(INSTALL_HINT, /Poppler/);
  // A PDF pdfjs cannot parse is a read failure, not an install problem.
  const damaged = await extractPdfText(Buffer.from('%PDF-1.4 garbage'), { runner: enoent });
  assert.match(damaged.unavailable, /could not read the text layer/);
  assert.notEqual(damaged.unavailable, INSTALL_HINT);
  // The cross-check that wants Poppler's own reading is told it is missing, not given pdfjs text.
  const strict = await extractPdfText(pdf, { runner: enoent, fallback: false });
  assert.equal(strict.text, undefined);
  assert.match(strict.unavailable, /pdftotext\) is not installed/);
});

test('pdfjs reads the layout and the text of a real PDF', async () => {
  const pdf = await pdfOf(FORMATS.default);
  const layout = await pdfjsLayout(pdf);
  assert.deepEqual([layout.width, layout.height], [612, 792]);
  assert.ok(layout.lines.length >= 8);
  assert.ok(layout.lines.every(line => line.size > 0 && line.words.length && line.yMax > line.yMin));
  assert.ok(layout.lines.every((line, i) => !i || line.yMin >= layout.lines[i - 1].yMin), 'lines run top to bottom');
  assert.equal(layout.lines[0].text, 'Riley Example');
  assert.match(await pdfjsText(pdf), /Example Labs {2,}Boston, MA/, 'a right-aligned part stays apart from the left');
});

test('a PDF with no selectable text, or a page-limit breach, is a clear error', async () => {
  assert.equal((await pdfjsText(await pdfOfHtml('<div></div>'))).trim(), '');
  await assert.rejects(pdfjsText(await pdfOfHtml('<p>one</p><p style="break-before:page">two</p>'), { maxPages: 1 }), error => error.code === 'TOO_MANY_PAGES');
  await assert.rejects(pdfjsText(Buffer.from('plain text')), error => error.code === 'DAMAGED');
});

test('resume upload works with no Poppler on PATH', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-nopoppler-'));
  const emptyBin = await mkdtemp(path.join(tmpdir(), 'plainhand-emptybin-'));
  const app = await createPlainhand({ root, startFeatures: false });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const upload = async (name, bytes) => {
    const response = await fetch(`${base}/api/resume/import`, { method: 'POST', headers: { 'X-Plainhand-Token': app.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ name, content: Buffer.from(bytes).toString('base64') }) });
    return { status: response.status, body: await response.json() };
  };
  const realPath = process.env.PATH;
  try {
    const pdf = await pdfOf(FORMATS.default);
    process.env.PATH = emptyBin; // no pdftotext anywhere: spawn fails with ENOENT
    assert.ok(spawnSync('pdftotext', ['-v']).error, 'the simulation really hides pdftotext');
    const ok = await upload('resume.pdf', pdf);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.match(ok.body.text, /Riley Example/);
    assert.match(ok.body.text, /Designed and tested a lightweight chassis/);
    assert.doesNotMatch(JSON.stringify(ok.body), /Poppler/i);
    // The "no readable text" check still applies.
    const blank = await upload('scan.pdf', await pdfOfHtml('<div></div>'));
    assert.equal(blank.status, 400);
    assert.match(blank.body.error, /scan or a photo/i);
    assert.doesNotMatch(blank.body.error, /Poppler/i);
    // A damaged PDF gives a plain error, not an install instruction.
    const damaged = await upload('resume.pdf', Buffer.from('%PDF-1.4 this is not really a pdf'));
    assert.equal(damaged.status, 400);
    assert.doesNotMatch(damaged.body.error, /Poppler/i);
  } finally {
    process.env.PATH = realPath;
    await app.close();
    await rm(root, { recursive: true, force: true });
    await rm(emptyBin, { recursive: true, force: true });
  }
});
