// The candidate's resume format: derived from a PDF of their own resume, edited on the
// profile screen, and used for every resume and cover letter Plainhand renders. Only
// style and section names are kept, never the resume's text.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { runProcess } from './agents.mjs';
import { readPdfPages, pagesToLayout, pageColumns } from './pdf-text.mjs';
import { parseDates, newestFirstOrder, isReversedRange } from './evaluation/roles.mjs';
import { CLOSING } from './letter-checks.mjs';
import { displayResume } from './web/ui/resume-layout.mjs';
import { mergeDateLines } from './web/ui/resume-clean.mjs';

export const DEFAULT_FORMAT = {
  source: 'default',
  page: 'letter',
  margins: { top: 0.6, right: 0.7, bottom: 0.6, left: 0.7 },
  font: { family: 'sans', name: 'Arial', size: 10.5, lineHeight: 1.3 },
  name: { size: 22, align: 'left' },
  contact: { separator: ' · ', align: 'left' },
  headings: { case: 'upper', size: 11, rule: true },
  sections: [],
  entry: { datesRight: true, titleItalic: true },
  bullet: '•',
};
const SERIF = /times|garamond|georgia|cambria|book|serif|palatino|minion|baskerville|caslon|didot|charter|libertin|merriweather/i;
const SECTION_TITLE = /^(summary|profile|professional summary|objective|education|(work |professional |relevant )?experience|employment( history)?|projects|(technical )?skills|certifications?|licen[cs]es?( (and|&) certifications)?|publications|research|volunteer( work| experience)?|awards|honors|leadership|activities|languages|interests)$/i;
const BULLETS = ['•', '▪', '◦', '‣', '–', '-', '*', '●', '■', '○'];
const SEPARATORS = [' | ', ' • ', ' · ', ' ◦ ', ' - ', ' – ', ', '];
const DATE = /\b((jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}|\d{1,2}\/\d{4}|(19|20)\d{2}|present|current)\)?\s*$/i;
const round = (n, step = 0.5) => +(Math.round(n / step) * step).toFixed(2);
const median = values => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const mode = values => { const counts = new Map(); for (const v of values) counts.set(v, (counts.get(v) || 0) + 1); return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]; };
const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
// Decode in one pass: replacing "&amp;" first and then scanning the result again would
// turn an original "&amp;lt;" into "<" even though the PDF only contained "&lt;".
const decode = s => String(s).replace(/&(amp|lt|gt|quot|#39);/g, (entity, name) => HTML_ENTITIES[name] ?? entity);

// pdftotext -bbox-layout lines: text, position and height (≈ the font's line box).
export function parseBboxLayout(xhtml) {
  const page = xhtml.match(/<page width="([\d.]+)" height="([\d.]+)"/);
  const lines = [];
  for (const m of xhtml.matchAll(/<line xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/line>/g)) {
    const words = [...m[5].matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/word>/g)].map(w => ({ xMin: +w[1], xMax: +w[3], height: +w[4] - +w[2], text: decode(w[5]) }));
    if (!words.length) continue;
    lines.push({ xMin: +m[1], yMin: +m[2], xMax: +m[3], yMax: +m[4], height: median(words.map(w => w.height)), words, text: words.map(w => w.text).join(' ') });
  }
  return { width: page ? +page[1] : 612, height: page ? +page[2] : 792, lines: lines.sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin) };
}

// The same, for the pages after the first of a multi-page `pdftotext -bbox-layout` run.
export function parseBboxPages(xhtml) {
  return String(xhtml || '').split(/(?=<page width=)/).filter(part => part.startsWith('<page ')).map(parseBboxLayout);
}

// Line-box height to point size, calibrated on Chromium-rendered PDFs (test-resume-format.mjs).
// It is only an estimate: a box's height depends on the font's own ascent and descent, so
// PDFs from other tools (groff, LaTeX, Type 1 fonts) read a point or more off, and a bold
// heading can come out smaller than the body. When the PDF's real font sizes are known
// (attachFontSizes), they are used instead.
const PT = 1 / 1.12;

// pdftohtml -xml: every text run with its font's size. pdftohtml rounds sizes to whole
// units, so it runs zoomed in; its units per point are measured from the page height
// (pageHeight, in points) rather than assumed, and everything is scaled back to points.
export function parseTextSizes(xml, pageHeight = 0) {
  const text = String(xml || '');
  const page = +(text.match(/<page [^>]*height="([\d.]+)"/)?.[1] || 0);
  const scale = page > 0 && pageHeight > 0 ? page / pageHeight : 1;
  const fonts = new Map([...text.matchAll(/<fontspec id="(\d+)" size="([\d.]+)"/g)].map(m => [m[1], +m[2] / scale]));
  return [...text.matchAll(/<text top="(-?[\d.]+)" left="(-?[\d.]+)" width="([\d.]+)" height="([\d.]+)" font="(\d+)"/g)]
    .map(m => ({ top: +m[1] / scale, left: +m[2] / scale, right: (+m[2] + +m[3]) / scale, size: fonts.get(m[5]) }))
    .filter(t => t.size > 0);
}
// Gives each layout line the real size of the text runs on it (the widest run wins).
export function attachFontSizes(layout, runs) {
  if (!runs?.length) return layout;
  for (const line of layout.lines) {
    const on = runs.filter(r => Math.abs(r.top - line.yMin) <= 2.5 && r.left < line.xMax + 1 && r.right > line.xMin - 1);
    if (!on.length) continue;
    const widths = new Map();
    for (const r of on) widths.set(r.size, (widths.get(r.size) || 0) + (r.right - r.left));
    line.size = [...widths].sort((a, b) => b[1] - a[1])[0][0];
  }
  return layout;
}

// Names of sections that are not resume sections: a sidebar's contact block is read by
// the profile, never named in a draft.
const NOT_A_SECTION = /^(?:contact(?: details| information| info)?|personal (?:details|information|data)|details|links|address|declaration)$/i;
// A resume's work history, under whatever name it uses.
export const WORK_SECTION = /experience|employment|work history|career|professional history|positions held/i;

// Every heading among `lines`: a short line with no digits or end punctuation that is
// capitals, a known section title, or set larger than the body text.
function headingLines(lines, { base, ptOf, skip = [] }) {
  return lines.filter(l => {
    if (skip.includes(l)) return false;
    const text = l.text.trim(), words = text.split(/\s+/);
    if (words.length > 4 || /[.,;:]$/.test(text) || /\d/.test(text) || BULLETS.includes(words[0])) return false;
    const caps = text === text.toUpperCase() && /[A-Z]{3}/.test(text);
    const size = ptOf(l);
    return caps || SECTION_TITLE.test(text) || (size != null && size >= base + 0.75);
  });
}

export function formatFromLayout(layout, fontNames = []) {
  const { width, height, lines } = layout;
  if (lines.length < 5) throw new Error('This PDF has too little text to read a format from. It may be a scan or a photo. Use a PDF saved from Word or Google Docs, or set the format by hand below.');
  // The real size when the PDF says it on every line, otherwise the line-box estimate for all
  // lines, so the two scales are never mixed.
  const exact = lines.every(l => l.size > 0);
  const pt = l => exact ? l.size : l.height * PT;
  // Later pages are read on the same scale: a line without a real size on an exact page is not sized.
  const ptOf = l => exact ? (l.size > 0 ? l.size : null) : l.height * PT;
  const base = mode(lines.map(l => round(pt(l))));
  const columned = layout.columns > 1;
  // The name is the largest of the first lines, but never a section heading: with the name
  // and contact details on one body-size line, a larger first heading ("EDUCATION") must not
  // be taken for the name (and so dropped from the sections).
  const firstSection = lines.slice(0, 3).findIndex(l => SECTION_TITLE.test(l.text.trim()));
  const top = lines.slice(0, firstSection > 0 ? firstSection : 3);
  const nameLine = top.reduce((a, b) => (pt(b) > pt(a) ? b : a));
  const center = l => Math.abs((l.xMin + l.xMax) / 2 - width / 2) < width * 0.04;
  const contactTest = /@|\+?\d[\d\s().-]{7,}|linkedin|https?:/i;
  const contactLine = lines.find(l => l !== nameLine && l.yMin > nameLine.yMin && contactTest.test(l.text));
  const separator = contactLine ? (SEPARATORS.map(s => [s, contactLine.text.split(s).length - 1]).sort((a, b) => b[1] - a[1])[0]?.[1] ? SEPARATORS.map(s => [s, contactLine.text.split(s).length - 1]).sort((a, b) => b[1] - a[1])[0][0] : ' · ') : ' · ';
  const headerLine = contactLine || nameLine;
  // Tight single-spaced PDFs can overlap the contact line's descender box by <1pt with the
  // first section heading (e.g. EDUCATION); treat any distinct line below the header's
  // midline and within a small bbox tolerance of its bottom as body content.
  // A page with columns is already in reading order and its sidebar can hold the contact
  // block beside a main column that starts higher: everything but the name and contact
  // lines is body.
  const afterHeader = columned
    ? lines.filter(l => l !== nameLine && l !== headerLine && !(contactTest.test(l.text) && l.words.length <= 6 && l.col === headerLine.col))
    : lines.filter(l => l !== nameLine && l !== headerLine
      && l.yMin > headerLine.yMin + (headerLine.height || 0) * 0.4
      && l.yMin >= headerLine.yMax - Math.min(2, (headerLine.height || 0) * 0.25));
  const isHeading = l => headingLines([l], { base, ptOf: pt }).length > 0;
  const headings = afterHeader.filter(isHeading);
  const caseOf = t => t === t.toUpperCase() ? 'upper' : t.split(/\s+/).every(w => /^[A-Z&]/.test(w) || w.length <= 3) ? 'title' : 'as-is';
  const right = Math.max(...lines.map(l => l.xMax));
  const dated = afterHeader.filter(l => DATE.test(l.text) && !isHeading(l));
  // A date at the right margin, either split from its line by a wide gap or its own line on the right.
  const rightDated = dated.filter(l => right - l.xMax < 6 && (l.xMin > width * 0.55 || (l.words.length > 1 && (l.words.at(-1).xMin - l.words.at(-2).xMax > 18 || (l.words.length > 2 && l.words.at(-2).xMin - l.words.at(-3).xMax > 18)))));
  const bullets = afterHeader.map(l => l.words[0].text).filter(t => BULLETS.includes(t) || /^[•▪◦‣●■○]/.test(t)).map(t => t[0] === '-' || t[0] === '*' || t[0] === '–' ? t[0] : t[0]);
  const body = afterHeader.filter(l => Math.abs(pt(l) - base) < 0.6);
  const gaps = body.slice(1).map((l, i) => l.yMin - body[i].yMin).filter(g => g > 0 && g < base * 2.2);
  const family = fontNames.find(Boolean) || '';
  const sizes = { letter: Math.abs(width - 612) < 8 && Math.abs(height - 792) < 8, a4: Math.abs(width - 595) < 8 && Math.abs(height - 842) < 8 };
  const inch = pt => Math.max(0.25, Math.min(1.5, round(pt / 72, 0.05)));
  // Section names, in the order a person reads them: with columns the wider text column
  // (the resume's body) comes before the sidebar; later pages follow the first.
  let ordered = headings;
  if (columned) {
    const weight = new Map();
    for (const l of afterHeader) if (l.col >= 0) weight.set(l.col, (weight.get(l.col) || 0) + l.text.length);
    const main = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0];
    const rank = l => l.col === -1 ? 0 : l.col === main ? 1 : 2;
    ordered = headings.map((l, i) => ({ l, i })).sort((a, b) => rank(a.l) - rank(b.l) || a.i - b.i).map(x => x.l);
  }
  const later = (layout.later || []).flatMap(page => headingLines(page.lines, { base, ptOf }));
  const sections = [...new Set([...ordered, ...later].map(h => h.text.trim()).filter(text => !NOT_A_SECTION.test(text)))].slice(0, 16);
  return {
    source: 'derived',
    page: sizes.a4 ? 'a4' : 'letter',
    // A short or ragged page says nothing about its bottom or right margin: mirror the top and left.
    margins: (() => { const t = inch(Math.min(...lines.map(l => l.yMin))), l = inch(Math.min(...lines.map(x => x.xMin))), b = height - Math.max(...lines.map(x => x.yMax)), r = width - right;
      return { top: t, bottom: b > 2 * 72 ? t : inch(b), left: l, right: r > l * 72 + 36 ? l : inch(r) }; })(),
    font: { family: SERIF.test(family) ? 'serif' : 'sans', name: family.replace(/^[A-Z]{6}\+/, '').replace(/[-,](Bold|Italic|Regular|Roman|PSMT|MT|BoldMT|ItalicMT).*$/i, '').replace(/PSMT|MT$/, '').replace(/([a-z])([A-Z])/g, '$1 $2') || (SERIF.test(family) ? 'Times New Roman' : 'Arial'), size: base, lineHeight: gaps.length ? Math.max(1, Math.min(1.8, round(median(gaps) / base, 0.05))) : 1.2 },
    name: { size: round(pt(nameLine)), align: center(nameLine) ? 'center' : 'left' },
    contact: { separator, align: contactLine && center(contactLine) ? 'center' : 'left' },
    headings: { case: headings.length ? mode(headings.map(h => caseOf(h.text))) : 'upper', size: headings.length ? round(median(headings.map(h => pt(h)))) : base, rule: true },
    sections,
    entry: { datesRight: dated.length ? rightDated.length >= dated.length / 2 : true, titleItalic: true },
    bullet: bullets.length ? mode(bullets) : '•',
  };
}

// What to tell the candidate after a format was read: plain notes about anything the
// reader could not find, so "Read your format" is never said over a half-read page.
export function formatNotes(format, layout = {}) {
  const notes = [];
  const sections = format?.sections || [];
  if (!sections.length) notes.push('I could not find any section headings in this PDF, so no section names or order were read. Type them in below, or use the default.');
  else if (!sections.some(name => WORK_SECTION.test(name))) {
    const why = layout.columns > 1 ? 'The page has columns, and its work history heading was not readable as a heading' : layout.later?.length ? 'No heading for it was found on any page I read' : 'No heading for it was found on the first page';
    notes.push(`I could not find your work history section (Experience, Employment or similar) in this PDF. ${why}. If your resume has one, add its name to the section list below, or your drafts may leave it out. If you haven’t had a job yet, that’s fine: leave the list as it is.`);
  }
  return notes;
}

// Reads a format from the candidate's own resume PDF, locally, and says what it could not
// read. Poppler's tools are the first choice for a single-column PDF; the built-in pdfjs
// reader builds the same layout (with the fonts' real sizes straight from the PDF) when
// Poppler is not installed, when any Poppler tool fails (a Git for Windows pdftotext exits
// with code 99, for one), and for a page with columns, which it reads one column at a
// time. Section names come from every page up to twelve, not just the first.
export async function deriveFormatReport(pdf, { runner = runProcess } = {}) {
  const fromPdfjs = async pages => {
    const layout = pagesToLayout(pages);
    return { format: formatFromLayout(layout, [layout.fontNames.find(n => !/bold|italic|oblique|symbol/i.test(n)) || layout.fontNames[0]]), layout };
  };
  let pages = null, pdfjsError = null;
  try { pages = await readPdfPages(pdf, { readLimit: 12 }); }
  catch (error) { pdfjsError = error; }
  let result = null;
  // A page with columns is read by pdfjs: Poppler's boxes carry no reading order.
  if (pages && pageColumns(pages) > 1) result = await fromPdfjs(pages);
  if (!result) {
    const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-format-'));
    try {
      const file = path.join(dir, 'resume.pdf');
      await writeFile(file, pdf, { mode: 0o600 });
      try {
        const xhtml = (await runner('pdftotext', ['-bbox-layout', '-l', '1', file, '-'], { timeout: 15000 })).stdout;
        let fonts = '';
        try { fonts = (await runner('pdffonts', ['-l', '1', file], { timeout: 15000 })).stdout; } catch {}
        // pdffonts: two header lines, then "name type encoding ..." rows; the most used is listed first often enough.
        const names = fonts.split('\n').slice(2).map(l => l.trim().split(/\s+/)[0]).filter(Boolean);
        const regular = names.find(n => !/bold|italic|oblique|symbol/i.test(n)) || names[0];
        // Real font sizes, when Poppler's pdftohtml is present; the estimate stands in otherwise.
        const layout = parseBboxLayout(xhtml);
        let runs = [];
        try { runs = parseTextSizes((await runner('pdftohtml', ['-xml', '-i', '-stdout', '-q', '-f', '1', '-l', '1', '-zoom', '4', file], { timeout: 15000 })).stdout, layout.height); } catch {}
        // The pages after the first only name the sections that start on them.
        let later = [];
        try { later = parseBboxPages((await runner('pdftotext', ['-bbox-layout', '-f', '2', '-l', '12', file, '-'], { timeout: 15000 })).stdout); } catch {}
        const attached = attachFontSizes(layout, runs);
        result = { format: formatFromLayout({ ...attached, columns: 1, later }, [regular]), layout: { ...attached, columns: 1, later } };
      } catch (error) {
        // pdftotext is missing, or fails on this computer: the built-in reader takes over,
        // and only its own failure is reported.
        if (error?.message?.startsWith('This PDF has too little text')) throw error;
        if (!pages) throw new Error(pdfjsError?.code === 'PDFJS_UNAVAILABLE' ? 'Plainhand could not start its PDF reader to read your resume format. Run npm install, or install Poppler (pdftotext).' : pdfjsError?.message || 'This PDF could not be read.');
        result = await fromPdfjs(pages);
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  return { format: result.format, notes: formatNotes(result.format, result.layout), columns: result.layout.columns || 1 };
}
export async function deriveFormat(pdf, options = {}) { return (await deriveFormatReport(pdf, options)).format; }

// Validates an edited format; anything unknown falls back to the default.
export function cleanFormat(input = {}) {
  const num = (v, lo, hi, d) => (Number.isFinite(+v) && +v >= lo && +v <= hi ? +v : d);
  const d = DEFAULT_FORMAT;
  const m = input.margins || {};
  return {
    source: ['derived', 'edited', 'default'].includes(input.source) ? input.source : 'edited',
    page: input.page === 'a4' ? 'a4' : 'letter',
    margins: Object.fromEntries(['top', 'right', 'bottom', 'left'].map(k => [k, num(m[k], 0.25, 1.5, d.margins[k])])),
    font: { family: input.font?.family === 'serif' ? 'serif' : 'sans', name: String(input.font?.name || (input.font?.family === 'serif' ? 'Times New Roman' : 'Arial')).replace(/[^\w\s-]/g, '').slice(0, 60), size: num(input.font?.size, 8, 13, d.font.size), lineHeight: num(input.font?.lineHeight, 1, 1.8, d.font.lineHeight) },
    name: { size: num(input.name?.size, 12, 36, d.name.size), align: input.name?.align === 'center' ? 'center' : 'left' },
    contact: { separator: SEPARATORS.includes(input.contact?.separator) ? input.contact.separator : d.contact.separator, align: input.contact?.align === 'center' ? 'center' : 'left' },
    headings: { case: ['upper', 'title', 'as-is'].includes(input.headings?.case) ? input.headings.case : 'upper', size: num(input.headings?.size, 8, 18, d.headings.size), rule: input.headings?.rule !== false },
    sections: (Array.isArray(input.sections) ? input.sections : []).map(s => String(s).trim().slice(0, 60)).filter(Boolean).slice(0, 12),
    entry: { datesRight: input.entry?.datesRight !== false, titleItalic: input.entry?.titleItalic !== false },
    bullet: [...BULLETS, 'none'].includes(input.bullet) ? input.bullet : '•',
  };
}

const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const STACKS = { serif: "'Times New Roman', Times, 'Liberation Serif', 'DejaVu Serif', serif", sans: "Arial, Helvetica, 'Liberation Sans', 'DejaVu Sans', sans-serif" };
const fontStack = f => `'${f.name.replace(/'/g, '')}', ${STACKS[f.family]}`;
const headingText = (text, format) => format.headings.case === 'upper' ? text.toUpperCase() : format.headings.case === 'title' ? text.replace(/\b([a-z])/g, c => c.toUpperCase()) : text;

export function formatCss(format) {
  const f = cleanFormat(format), m = f.margins;
  return `@page{size:${f.page === 'a4' ? 'A4' : 'Letter'};margin:${m.top}in ${m.right}in ${m.bottom}in ${m.left}in}*{box-sizing:border-box;margin:0;padding:0}.nobreak{white-space:nowrap}
body{font-family:${fontStack(f.font)};font-size:${f.font.size}pt;line-height:${f.font.lineHeight};color:#000}
h1{font-size:${f.name.size}pt;line-height:1.1;text-align:${f.name.align};margin-bottom:2pt}
.contact{text-align:${f.contact.align};margin-bottom:6pt}
h2{font-size:${f.headings.size}pt;font-weight:700;margin:8pt 0 3pt;${f.headings.rule ? 'border-bottom:1px solid #000;padding-bottom:1pt;' : ''}}
.head{display:flex;justify-content:space-between;gap:12pt;margin-top:4pt}.head .org{font-weight:700}.title{${f.entry.titleItalic ? 'font-style:italic;' : ''}}
.dates,.where{white-space:nowrap}
ul{list-style:none;margin:1pt 0 2pt}li{padding-left:${f.bullet === 'none' ? 0 : 12}pt;position:relative}${f.bullet === 'none' ? '' : `li::before{content:${JSON.stringify(f.bullet)};position:absolute;left:2pt}`}
p.line{margin:1pt 0}.letter p{margin:0 0 9pt}`;
}

// The model may re-type a role's heading for its next line; case and spacing alone do
// not make it a different role. Every field a heading carries is compared, so two
// different roles never merge.
export const headingKey = heading => {
  if (!heading || typeof heading !== 'object') return 'null';
  const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const fields = ['org', 'title', 'location', 'dates'].map(key => norm(heading[key]));
  return fields.some(Boolean) ? JSON.stringify(fields) : 'null';
};

// Consecutive entries of a section under the same heading form one block.
// An Experience line with no employer is never printed under another employer's
// heading: it is grouped last in its section, under "Selected highlights" (see
// web/ui/resume-layout.mjs, shared with the previews).
export function groupEntries(resume) {
  const sections = [];
  for (const entry of displayResume(resume)) {
    let section = sections.find(s => s.name === entry.section);
    if (!section) sections.push(section = { name: entry.section, blocks: [] });
    const key = headingKey(entry.heading), last = section.blocks.at(-1);
    if (last && last.key === key) last.lines.push(entry.text);
    else section.blocks.push({ key, heading: key === 'null' ? null : entry.heading, lines: [entry.text] });
  }
  return sections;
}

// A heading whose only non-empty fields are structural words ("Experience",
// "Role") is a placeholder: it repeats the section label instead of naming an
// employer or title. It is dropped when the same section already has a real
// heading, because the section heading already says where the line belongs.
const STRUCTURAL_HEADING = new Set([
  'experience', 'work experience', 'professional experience', 'relevant experience',
  'employment', 'employment history', 'work history', 'career', 'career history',
  'role', 'roles', 'position', 'positions', 'job', 'jobs', 'work',
  'project', 'projects', 'education', 'training', 'education and training',
  'certification', 'certifications', 'certificate', 'certificates', 'license',
  'licenses', 'licence', 'licences', 'licenses and certifications',
  'skills', 'publication', 'publications', 'summary', 'profile', 'volunteer',
  'volunteering', 'research', 'award', 'awards', 'honor', 'honors', 'honour',
  'honours', 'interest', 'interests', 'language', 'languages', 'reference', 'references',
]);
const headingValue = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const genericHeadingField = value => STRUCTURAL_HEADING.has(headingValue(value));
const realHeadingField = value => Boolean(String(value ?? '').trim()) && !genericHeadingField(value);
const HEADING_FIELDS = ['org', 'title', 'location', 'dates'];
const realHeading = heading => Boolean(heading && typeof heading === 'object' && HEADING_FIELDS.some(key => realHeadingField(heading[key])));
const placeholderHeading = (heading, sectionHasRealHeading) => {
  if (!heading || typeof heading !== 'object' || !sectionHasRealHeading) return heading;
  if (HEADING_FIELDS.some(key => key !== 'org' && key !== 'title' && String(heading[key] ?? '').trim())) return heading;
  if (!genericHeadingField(heading.org) && !genericHeadingField(heading.title)) return heading;
  const next = { ...heading };
  if (genericHeadingField(next.org)) next.org = '';
  if (genericHeadingField(next.title)) next.title = '';
  return HEADING_FIELDS.some(key => String(next[key] ?? '').trim()) ? next : null;
};

// Where a section belongs when the draft's own array order disagrees. The observed
// defect was Skills and a credential-progress section leading the resume. Only the
// positions every resume convention agrees on are enforced: contact/summary, then
// Experience, then the supporting sections. Education and Projects share a tier and
// keep the draft's own order, because their preferred order differs by field (a new
// graduate leads with education, a designer with projects) and the drafter already
// follows the field's convention. The candidate's saved format replaces all of it.
const CONVENTIONAL_SECTIONS = [
  { rank: 0, pattern: /^(?:contact|summary|profile|objective|headline|about|overview)$/ },
  { rank: 100, pattern: /^(?:experience|work experience|professional experience|relevant experience|employment(?: history)?|work history|career(?: history)?)$/ },
  { rank: 200, pattern: /^(?:education|training|education (?:&|and) training|projects?|project experience|portfolio)$/ },
  { rank: 300, pattern: /^(?:certifications?|licen[cs]es?|licensure|credentials?|certifications? (?:&|and) licen[cs]es?|licenses? (?:&|and) certifications?|professional development)$/ },
  { rank: 400, pattern: /^(?:skills?|technical skills|core competenc(?:y|ies)|competenc(?:y|ies)|areas of expertise)$/ },
  { rank: 600, pattern: /^(?:publications?|papers?|presentations?|research(?: experience)?)$/ },
  { rank: 700, pattern: /^(?:awards?|honou?rs?|achievements?)$/ },
  { rank: 800, pattern: /^(?:volunteer(?:ing)?|community(?: service)?|service)$/ },
  { rank: 900, pattern: /^(?:languages?)$/ },
  { rank: 1000, pattern: /^(?:interests?|hobbies|activities)$/ },
  { rank: 1100, pattern: /^(?:references?)$/ },
];
// An unrecognised section ("CFA Progress", "Research Accomplishments") sits after the
// supporting sections and before skills, so it never leads the resume.
const UNKNOWN_SECTION_RANK = 350;
const sectionName = value => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const conventionalRank = name => CONVENTIONAL_SECTIONS.find(entry => entry.pattern.test(sectionName(name)))?.rank ?? UNKNOWN_SECTION_RANK;
// The candidate's saved format wins for the sections it names; anything it does not
// name follows that section's conventional rank after them.
function orderedSectionNames(names, formatSections) {
  const listed = (Array.isArray(formatSections) ? formatSections : []).map(sectionName).filter(Boolean);
  const rank = listed.length
    ? name => {
      const own = sectionName(name);
      const at = listed.findIndex(item => item === own || own.includes(item) || item.includes(own));
      return at >= 0 ? at * 10 : 100000 + conventionalRank(name);
    }
    : conventionalRank;
  return names.map((name, index) => ({ name, index })).sort((a, b) => rank(a.name) - rank(b.name) || a.index - b.index).map(({ name }) => name);
}

// An accomplishment cannot be attached to a role the draft never names. With exactly
// one Experience role, heading-less lines in a section whose name is none of the other
// resume categories sit under that role, and a line that only repeats the role's title
// is dropped. With more than one role nothing moves: the draft is asked to place them.
const EXPERIENCE_LIKE = /experience|employment|work history|career/i;
// Section names like "Project Experience", "Research Experience", "Volunteer Experience",
// or "Leadership Experience" are distinct non-employment categories and must never be
// collapsed into Professional/Work Experience.
const NON_EMPLOYMENT_EXPERIENCE = /\b(?:project|research|volunteer(?:ing)?|leadership|academic|clinical|teaching|community|extracurricular|campus|student|club|course|lab(?:oratory)?)\s+experience\b/i;
const isEmploymentSection = name => EXPERIENCE_LIKE.test(sectionName(name))
  && !NON_EMPLOYMENT_EXPERIENCE.test(sectionName(name))
  && (conventionalRank(name) === 100 || conventionalRank(name) === UNKNOWN_SECTION_RANK);
// Only a section named for accomplishments is read as a role's lines; "Selected
// Projects" or "Volunteer Leadership" is its own entry and never moved under a job.
const ACCOMPLISHMENT_SECTION = /accomplishments?|achievements?|responsibilit|highlights?|key results?|contributions?/i;
const OTHER_CATEGORY = /contact|progress|exam|course|study|studies|membership|affiliation/i;
const repeatOfTitle = entry => Boolean(entry?.heading && typeof entry.heading === 'object' && String(entry.heading.title || '').trim())
  && headingValue(entry.text) === headingValue(entry.heading.title);
export function repairMisplacedAccomplishments(resume, { canAttach = () => true } = {}) {
  const entries = Array.isArray(resume) ? resume.filter(entry => entry && typeof entry === 'object') : [];
  const experience = entries.filter(entry => isEmploymentSection(entry.section));
  const roles = [], seen = new Set();
  for (const entry of experience) {
    if (!entry.heading || typeof entry.heading !== 'object') continue;
    const key = headingKey(entry.heading);
    if (key === 'null' || seen.has(key)) continue;
    seen.add(key);
    roles.push(entry.heading);
  }
  const loose = entries.filter(entry => !(entry.heading && typeof entry.heading === 'object')
    && !isEmploymentSection(entry.section)
    && conventionalRank(entry.section) === UNKNOWN_SECTION_RANK
    && ACCOMPLISHMENT_SECTION.test(sectionName(entry.section))
    && !OTHER_CATEGORY.test(sectionName(entry.section)));
  if (roles.length > 1) return { resume: entries, moved: 0, dropped: 0, ambiguous: loose.length > 0, roles, sections: [...new Set(loose.map(entry => String(entry?.section ?? '')))] };
  if (!roles.length || (!loose.length && !experience.some(repeatOfTitle))) return { resume: entries, moved: 0, dropped: 0, ambiguous: false, roles, sections: [] };
  const heading = roles[0];
  const linked = loose.filter(entry => canAttach(entry, heading));
  const moved = linked.map(entry => ({ ...entry, section: experience[0].section, heading }));
  const dropped = experience.filter(repeatOfTitle);
  return {
    resume: [...entries.filter(entry => !linked.includes(entry) && !dropped.includes(entry)), ...moved],
    moved: moved.length, dropped: dropped.length, ambiguous: linked.length < loose.length, roles, sections: [...new Set(loose.map(entry => String(entry?.section ?? '')))],
  };
}

// The renderer groups entries by section, but the packet is reviewed and indexed
// in its own array order. Make the array match what a reader sees: one contiguous
// run per section (first appearance wins), and one block per heading inside it, so
// a heading repeated around an intervening entry cannot split or repeat.
// Stable throughout; null headings keep their own position instead of being
// collected across a real heading. Call before humanize and review: their
// resume:<index> keys then name the same entries the candidate sees.
// `sections` is the candidate's saved format section order, when it has one.
export function normalizeResume(resume, { sections = [] } = {}) {
  const raw = Array.isArray(resume) ? resume.filter(entry => entry && typeof entry === 'object') : [];
  // A section name the model invents to explain an unknown employer ("Experience —
  // employer and dates not supplied") is not a section at all: those lines go under
  // Experience with heading null, which is what the draft meant. A real experience
  // section (the conventional name) and a career break are left alone.
  const properExperience = raw.map(entry => String(entry.section ?? '')).find(name => conventionalRank(name) === 100);
  const entries = raw.map(entry => {
    const name = String(entry?.section ?? '');
    return /experience|employment|work history/i.test(name)
      && conventionalRank(name) === UNKNOWN_SECTION_RANK
      && !NON_EMPLOYMENT_EXPERIENCE.test(name)
      ? { ...entry, section: properExperience || 'Experience' }
      : entry;
  });
  const sectionOrder = [];
  const bySection = new Map();
  for (const entry of entries) {
    const name = String(entry.section ?? '');
    if (!bySection.has(name)) { bySection.set(name, []); sectionOrder.push(name); }
    bySection.get(name).push(entry);
  }
  const ordered = [];
  for (const name of orderedSectionNames(sectionOrder, sections)) {
    const section = bySection.get(name);
    const hasRealHeading = section.some(entry => realHeading(entry.heading));
    const groups = new Map();
    let nullGroup = 0;
    for (const entry of section) {
      const heading = placeholderHeading(entry.heading, hasRealHeading);
      const next = heading === entry.heading ? entry : { ...entry, heading };
      const key = heading ? headingKey(heading) : `\u0000null:${nullGroup++}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(next);
    }
    for (const group of groups.values()) ordered.push(...group);
  }
  return ordered;
}

// Sections in the candidate's order, matched by name; others keep their draft order.
export function orderSections(sections, format) {
  const order = (format.sections || []).map(s => s.toLowerCase());
  const rank = name => { const i = order.findIndex(o => o === name.toLowerCase() || o.includes(name.toLowerCase()) || name.toLowerCase().includes(o)); return i < 0 ? 100 : i; };
  return sections.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s.name) - rank(b.s.name) || a.i - b.i).map(x => x.s);
}

function header(profile, format) {
  const f = cleanFormat(format);
  const contact = [profile.email, profile.phone, profile.location, profile.links].filter(Boolean).map(esc).join(esc(f.contact.separator));
  return `<h1>${esc(profile.name)}</h1><div class="contact">${contact}</div>`;
}

// A hyphenated word ("liquid-handling", "three-statement") never breaks across lines:
// a text extractor or an ATS reads a break at its hyphen as "liquid- handling" or
// "liquidhandling", so the line no longer matches what the candidate approved.
const HYPHENATED = /[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+/g;
const prose = text => esc(text).replace(HYPHENATED, word => `<span class="nobreak">${word}</span>`);
// Newest role first, by start date at month precision when both roles name a month,
// the definition the rest of Plainhand uses (two roles that start at the same stated
// point may go either way). A draft already in that order
// is left exactly as drafted. Otherwise dated roles are sorted among the slots dated
// roles occupy; a role whose dates cannot be read keeps its slot; a line with no
// heading travels with the role above it. Every employment section counts
// ("Experience", "Work History", "Professional Roles"); they are one section.
// Employment sections only. "Volunteer Roles", "Teaching Positions", "Board
// Appointments", Projects and Research are their own sections, never merged into
// Experience; a role-like name counts only when it says professional.
const EXPERIENCE_NAME = /^(?:(?:relevant |professional |work |industry )?experience|employment(?: history)?|work history|career(?: history| roles)?|(?:professional )?(?:history|roles|positions|appointments))$/i;
export function orderRolesNewestFirst(resume) {
  const entries = Array.isArray(resume) ? resume : [];
  const isExperience = entry => EXPERIENCE_NAME.test(String(entry?.section ?? '').trim());
  const slots = entries.map((entry, index) => (isExperience(entry) ? index : -1)).filter(index => index >= 0);
  if (!slots.length) return entries;
  // A resume has one experience section; a draft that drifts to a second name
  // ("Experience" then "Work History") is one section under the first name, and all
  // its roles are ordered together, as the scorer reads them.
  // Employment sections apart from each other (Education between them) keep their
  // own place: each is ordered where it stands, and nothing is moved across.
  const contiguous = slots.every((index, at) => !at || index === slots[at - 1] + 1);
  if (!contiguous) {
    let out = [...entries];
    for (const name of [...new Set(slots.map(index => entries[index].section))]) {
      const own = out.map((entry, index) => (entry.section === name ? index : -1)).filter(index => index >= 0);
      const ordered = orderRolesNewestFirst(own.map(index => out[index]));
      own.forEach((index, at) => { out[index] = ordered[at]; });
    }
    return out;
  }
  const sectionName = entries[slots[0]].section;
  const run = slots.map(index => ({ ...entries[index], section: sectionName }));
  const groups = [];
  for (const entry of run) {
    const key = entry?.heading && typeof entry.heading === 'object' ? headingKey(entry.heading) : null;
    const existing = key && groups.find(group => group.key === key);
    if (existing) existing.rows.push(entry);
    else if (!key && groups.length) groups.at(-1).rows.push(entry);
    else groups.push({ key, rows: [entry], dates: key ? parseDates(entry.heading.dates) : null });
  }
  const dated = groups.filter(group => group.dates && Number.isFinite(Number(group.dates.start)));
  const inOrder = newestFirstOrder(dated.map(group => group.dates));
  const sameSection = slots.every(index => entries[index].section === sectionName);
  if (inOrder && sameSection) return entries;
  const endKey = dates => dates.ongoing ? Infinity : Number(dates.end ?? dates.start) * 12 + (dates.endMonth || 0);
  const sorted = inOrder ? dated : [...dated].sort((a, b) => b.dates.start - a.dates.start
    || (b.dates.startMonth || 0) - (a.dates.startMonth || 0) || endKey(b.dates) - endKey(a.dates));
  let next = 0;
  const ordered = groups.map(group => (dated.includes(group) ? sorted[next++] : group)).flatMap(group => group.rows);
  const out = entries.filter((entry, index) => !slots.includes(index));
  out.splice(slots[0], 0, ...ordered);
  return out;
}

export function renderResumeHtml(format, profile, packet, title = 'Resume') {
  const f = cleanFormat(format);
  const blocks = orderSections(groupEntries(packet.resume), f).map(section => `<h2>${esc(headingText(section.name, f))}</h2>` + section.blocks.map(block => {
    const h = block.heading;
    const head = h ? (f.entry.datesRight
      ? `<div class="head"><span class="org">${esc(h.org || h.title || '')}</span><span class="where">${esc(h.location || '')}</span></div>${h.org && h.title ? `<div class="head"><span class="title">${esc(h.title)}</span><span class="dates">${esc(h.dates || '')}</span></div>` : h.dates ? `<div class="head"><span></span><span class="dates">${esc(h.dates)}</span></div>` : ''}`
      : `<div class="head"><span>${[h.org ? `<span class="org">${esc(h.org)}</span>` : '', h.title ? `<span class="title">${esc(h.title)}</span>` : '', h.location ? esc(h.location) : ''].filter(Boolean).join(', ')}${h.dates ? `${h.org || h.title || h.location ? ' ' : ''}(${esc(h.dates)})` : ''}</span></div>`) : '';
    // A heading-only entry (an education or credential row whose heading carries the
    // school or issuer, the credential and the dates) has no line to bullet.
    const lines = block.lines.filter(line => String(line ?? '').trim());
    const body = !lines.length ? '' : (h || lines.length > 1 ? `<ul>${lines.map(l => `<li>${prose(l)}</li>`).join('')}</ul>` : `<p class="line">${prose(lines[0])}</p>`);
    return head + body;
  }).join('')).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(profile.name)} — ${esc(title)}</title><style>${formatCss(f)}</style></head><body>${header(profile, f)}${blocks}</body></html>`;
}

export function renderLetterHtml(format, profile, job, letter) {
  const f = cleanFormat(format);
  const parts = String(letter).split(/\n\s*\n|\n/).map(p => p.trim()).filter(Boolean);
  // A closing line ("Sincerely,") and the name under it are one block, not two paragraphs.
  const paragraphs = parts.map((p, i) => CLOSING.test(p) && i === parts.length - 2 ? `<p>${prose(p)}<br>${prose(parts[i + 1])}</p>` : (CLOSING.test(parts[i - 1] || '') && i === parts.length - 1 ? '' : `<p>${prose(p)}</p>`)).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(profile.name)} — ${esc(job.title)}</title><style>${formatCss(f)}</style></head><body>${header(profile, f)}<div class="letter">${paragraphs}</div></body></html>`;
}

// A heading's organization, title, location and dates are verifiable facts: each must
// appear (word for word, any case, any script) in the candidate's sources, or it is
// left out. They must also appear together: employer, title, dates and location are
// bound to one source record (a line and the few lines after it, never across a
// Markdown heading), so a title from one role is never recombined with another role's
// employer. When no record holds every field, the record that keeps the most (the
// employer first) wins and the rest are dropped. A reversed date range ("2026 to
// 2024") is never a heading.
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const headingWords = value => (String(value ?? '').normalize('NFKC').toLowerCase().match(WORD) || []).join(' ');
const RECORD_BREAK = /^(?:#{1,6}\s|[-*•]\s)|\s[—–|]\s/;
// A role/degree/project line often carries its title on the left and its dates at the right
// (especially after pdftotext -layout), including abbreviated months and semicolon-separated
// returning-internship ranges.
const TRAILING_DATES = /\b(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(?:19|20)\d{2}\s*(?:[-–—]\s*(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(?:(?:19|20)\d{2}|present|current|now)|$)|\b(?:present|current)\s*$/i;
const looksLikeOrgHeader = (rawLine, line) => {
  if (!line || RECORD_BREAK.test(line) || SECTION_TITLE.test(line) || TRAILING_DATES.test(line)) return false;
  if (/^\s{2,}/.test(rawLine)) return false;
  if (/[.:;]$/.test(line) || /^[a-z]/.test(line)) return false;
  return line.split(/\s+/).length <= 16;
};
function sourceRecords(sources) {
  const records = [];
  for (const source of Array.isArray(sources) ? sources : [{ text: sources }]) {
    let record = null, dated = false, orgHeader = null;
    const start = lines => { record = lines; records.push(record); dated = false; };
    // A right-aligned date the PDF text put on the line above its title reads with that title.
    // Do not split inside degree, title, place-prefix, or abbreviated-month forms (M.Sc. Informatik,
    // B.Tech. Mechanical Engineering, Sr. Engineer, St. Louis, Sept. 2021).
    for (const rawLine of mergeDateLines(String(source.text ?? '')).split(/\r?\n|(?<!\b\p{Lu}\.)(?<!\b(?:Sc|Eng|Tech|Com|Ed|Arch|Des|Phil|Med|Mus|Dr|Mr|Mrs|Ms|Sr|Jr|St|Prof|Rev|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.)(?<=\.)\s+(?=\p{Lu})/u)) {
      const line = rawLine.trim();
      if (!line) { record = null; orgHeader = null; continue; }
      if (SECTION_TITLE.test(line) || /^#{1,6}\s/.test(line)) { orgHeader = null; start([line]); continue; }
      const metadata = /^(?:title|role|position|location|dates?|start(?:_date)?|end(?:_date)?)\s*:/i.test(line)
        || (!RECORD_BREAK.test(line) && (!!parseDates(line) || (!/^\s{2,}/.test(rawLine) && TRAILING_DATES.test(line))))
        || /^[\p{L}\p{M}\s,.]+\s+\|\s+\d/u.test(line)
        // "Employer, City" then "Title | Mar 2022 - Jun 2025": a short line that ends in
        // dates completes a role whose record has no dates yet. A second dated line
        // starts the next role, so two roles are never merged.
        || (!dated && line.length <= 120 && !/^(?:#{1,6}\s|[-*•]\s)/.test(line) && !!parseDates(line.split(/\s[—–|]\s|,\s+/).at(-1)));
      if (record && metadata) record.push(line);
      // A dated line under a bare employer header ("Acme Corp" then "Engineer  2021 - 2023")
      // starts a new role record that keeps the employer.
      else if (orgHeader && metadata) start([orgHeader, line]);
      else if (looksLikeOrgHeader(rawLine, line)) { orgHeader = line; start([line]); }
      else if (/^[-*•]\s|^\s{2,}/.test(rawLine)) { record = null; records.push([line]); }
      else {
        if (RECORD_BREAK.test(line) || TRAILING_DATES.test(line)) orgHeader = null;
        start([line]);
      }
      if (record && parseDates(line)) dated = true;
    }
  }
  return records.map(record => record.map(line => ` ${headingWords(line)} `));
}
const VERIFIED_FIELDS = ['org', 'title', 'dates', 'location'];
export function headingLinkedToEvidence(heading, quote, sourceText) {
  const org = headingWords(heading?.org), title = headingWords(heading?.title);
  if (!org || !title || !quote) return false;
  const includes = (text, field) => ` ${headingWords(text)} `.includes(` ${field} `);
  const namesRole = line => includes(line, org) && includes(line, title);
  if (namesRole(quote)) return true;
  const dates = headingWords(heading?.dates);
  if (!dates) return false;
  // A quoted line is linked when it sits inside an explicitly headed source block.
  // Blank lines, section headings, and new dated role lines end that block.
  // Two dated role lines at one employer stacked above one block of bullets (a promotion,
  // or two titles held in a row) share that block: a line is linked to either title.
  let inRole = false, stacked = false;
  for (const line of mergeDateLines(String(sourceText || '')).split(/\r?\n/)) {
    const dated = /(?:\s[—–|]\s|,\s+)(?:[a-z]{3,9}\s+)?(?:19|20)\d{2}\b/i.test(line);
    if (namesRole(line) && includes(line, dates)) { inRole = true; stacked = true; }
    else if (!line.trim() || /^\s*#{1,6}\s/.test(line)) { inRole = false; stacked = false; }
    else if (dated) {
      // Another dated line of the same employer straight under a matching one keeps the block open.
      stacked = stacked && includes(line, org);
      if (!stacked) inRole = false;
    } else stacked = false;
    if (inRole && line.includes(quote)) return true;
  }
  return false;
}
export function verifyHeadings(resume, sourceText) {
  const records = sourceRecords(sourceText);
  const inLine = (record, value) => { const need = headingWords(value); return Boolean(need) && record.some(line => line.includes(` ${need} `)); };
  // Two titles held one after the other at one employer share a heading: "Title A / Title B" with
  // "Range A; Range B". It is as true as its parts, so each part has to be in the same record.
  const inRecord = (record, value) => inLine(record, value) || (/ \/ |;/.test(String(value)) && String(value).split(/\s+\/\s+|\s*;\s*/).filter(Boolean).length > 1 && String(value).split(/\s+\/\s+|\s*;\s*/).filter(Boolean).every(part => inLine(record, part)));
  let dropped = 0;
  for (const entry of resume) {
    const h = entry.heading;
    if (!h || typeof h !== 'object') { entry.heading = null; continue; }
    const values = {};
    for (const key of VERIFIED_FIELDS) {
      const value = typeof h[key] === 'string' ? h[key].trim().slice(0, 200) : '';
      if (!value) { values[key] = ''; continue; }
      if (key === 'dates' && isReversedRange(parseDates(value, { allowReversed: true }))) { dropped++; values[key] = ''; continue; }
      values[key] = value;
    }
    const present = VERIFIED_FIELDS.filter(key => values[key]);
    // The record that holds the most fields, preferring the employer, then the title.
    let best = [];
    const anchored = values.org && records.some(record => inRecord(record, values.org));
    for (const record of records) {
      if (anchored && !inRecord(record, values.org)) continue;
      const kept = present.filter(key => inRecord(record, values[key]));
      const rank = list => list.length * 10 + (list.includes('org') ? 2 : 0) + (list.includes('title') ? 1 : 0);
      if (rank(kept) > rank(best)) best = kept;
      if (best.length === present.length) break;
    }
    const clean = {};
    for (const key of VERIFIED_FIELDS) {
      if (values[key] && !best.includes(key)) { dropped++; clean[key] = ''; } else clean[key] = values[key];
    }
    entry.heading = Object.values(clean).some(Boolean) ? { org: clean.org || '', title: clean.title || '', location: clean.location || '', dates: clean.dates || '' } : null;
  }
  return dropped;
}
