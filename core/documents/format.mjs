// Page style for a resume or letter: page size, margins, type, headings, spacing. It can be
// read from a PDF of the candidate's own resume; only style and section names are kept.
import { readPdfPages, pagesToLayout } from './pdf-text.mjs';

export const DEFAULT_FORMAT = {
  source: 'default',
  template: 'classic',
  page: 'letter',
  margins: { top: 0.6, right: 0.7, bottom: 0.6, left: 0.7 },
  font: { family: 'sans', name: 'Arial', size: 10.5, lineHeight: 1.3 },
  name: { size: 22, align: 'left' },
  contact: { separator: ' · ', align: 'left' },
  headings: { case: 'upper', size: 11, rule: true },
  sections: [],
  entry: { datesRight: true, titleItalic: true },
  bullet: '•',
  spacing: 1,
};
export const TEMPLATES = {
  classic: { label: 'Classic', patch: { template: 'classic', font: { family: 'sans', name: 'Arial' }, name: { align: 'left' }, contact: { align: 'left' }, headings: { case: 'upper', rule: true }, entry: { datesRight: true, titleItalic: true } } },
  modern: { label: 'Modern', patch: { template: 'modern', font: { family: 'sans', name: 'Helvetica' }, name: { align: 'left' }, contact: { align: 'left' }, headings: { case: 'title', rule: false }, entry: { datesRight: true, titleItalic: false } } },
  executive: { label: 'Executive', patch: { template: 'executive', font: { family: 'serif', name: 'Georgia' }, name: { align: 'center' }, contact: { align: 'center' }, headings: { case: 'upper', rule: true }, entry: { datesRight: true, titleItalic: true } } },
};
const SERIF = /times|garamond|georgia|cambria|book|serif|palatino|minion|baskerville|caslon|didot|charter|libertin|merriweather/i;
const SECTION_TITLE = /^(summary|profile|professional summary|objective|education|(work |professional |relevant )?experience|employment( history)?|projects|(technical )?skills|certifications?|licen[cs]es?( (and|&) certifications)?|publications|research|volunteer( work| experience)?|awards|honors|leadership|activities|languages|interests)$/i;
const BULLETS = ['•', '▪', '◦', '‣', '–', '-', '*', '●', '■', '○'];
const SEPARATORS = [' | ', ' • ', ' · ', ' ◦ ', ' - ', ' – ', ', '];
const DATE = /\b((jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}|\d{1,2}\/\d{4}|(19|20)\d{2}|present|current)\)?\s*$/i;
const round = (n, step = 0.5) => +(Math.round(n / step) * step).toFixed(2);
const median = values => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const mode = values => { const counts = new Map(); for (const v of values) counts.set(v, (counts.get(v) || 0) + 1); return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]; };
// Names of sections that are not resume sections: a sidebar's contact block is read by
// the profile, never named in a draft.
const NOT_A_SECTION = /^(?:contact(?: details| information| info)?|personal (?:details|information|data)|details|links|address|declaration)$/i;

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
  if (lines.length < 5) throw new Error('This PDF has too little text to read a format from. It may be a scan or a photo. Use a PDF saved from Word or Google Docs, or set the format by hand.');
  const pt = l => l.size;
  const ptOf = l => l.size > 0 ? l.size : null;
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
    spacing: 1,
  };
}

// Validates an edited format; anything unknown falls back to the default.
export function cleanFormat(input = {}) {
  const num = (v, lo, hi, d) => (Number.isFinite(+v) && +v >= lo && +v <= hi ? +v : d);
  const d = DEFAULT_FORMAT;
  const m = input.margins || {};
  return {
    source: ['derived', 'edited', 'default'].includes(input.source) ? input.source : 'edited',
    template: ['classic', 'modern', 'executive'].includes(input.template) ? input.template : 'classic',
    page: input.page === 'a4' ? 'a4' : 'letter',
    margins: Object.fromEntries(['top', 'right', 'bottom', 'left'].map(k => [k, num(m[k], 0.3, 1.5, d.margins[k])])),
    font: { family: input.font?.family === 'serif' ? 'serif' : 'sans', name: String(input.font?.name || (input.font?.family === 'serif' ? 'Times New Roman' : 'Arial')).replace(/[^\w\s-]/g, '').slice(0, 60), size: num(input.font?.size, 8, 13, d.font.size), lineHeight: num(input.font?.lineHeight, 1, 1.8, d.font.lineHeight) },
    name: { size: num(input.name?.size, 12, 36, d.name.size), align: input.name?.align === 'center' ? 'center' : 'left' },
    contact: { separator: SEPARATORS.includes(input.contact?.separator) ? input.contact.separator : d.contact.separator, align: input.contact?.align === 'center' ? 'center' : 'left' },
    headings: { case: ['upper', 'title', 'as-is'].includes(input.headings?.case) ? input.headings.case : 'upper', size: num(input.headings?.size, 8, 18, d.headings.size), rule: input.headings?.rule !== false },
    sections: (Array.isArray(input.sections) ? input.sections : []).map(s => String(s).trim().slice(0, 60)).filter(Boolean).slice(0, 12),
    entry: { datesRight: input.entry?.datesRight !== false, titleItalic: input.entry?.titleItalic !== false },
    bullet: [...BULLETS, 'none'].includes(input.bullet) ? input.bullet : '•',
    spacing: num(input.spacing, 0.4, 1.6, 1),
  };
}

export async function deriveFormat(pdf) {
  const layout = pagesToLayout(await readPdfPages(pdf, { readLimit: 12 }));
  return cleanFormat(formatFromLayout(layout, [layout.fontNames.find(n => !/bold|italic|oblique|symbol/i.test(n)) || layout.fontNames[0]]));
}

// Which kind of section each heading in the candidate's own resume is, in their order.
export function sectionPlan(format, sectionOf) {
  return (format?.sections || []).map(title => ({ title, type: sectionOf(title) })).filter(s => s.type && s.type !== 'other');
}
