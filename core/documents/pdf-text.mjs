// Reads a PDF's text and layout with pdfjs-dist, which is a normal npm dependency, so it
// works on every computer. Poppler's pdftotext stays the first choice where it is
// installed (its output is what the checks were calibrated on); these functions are the
// fallback for the many Mac and Windows computers that do not have it.
//
// The pdfjs setup follows plainhand/cloud/resume-import.mjs (Node fake worker, no eval,
// no system fonts).
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { runProcess } from './agents.mjs';

const PASTE = 'Paste your resume text instead.';
const TIMEOUT_MS = 15000;

// An error a caller can show to a person. `code` is one of PDFJS_UNAVAILABLE, PASSWORD,
// TOO_MANY_PAGES, DAMAGED.
export class PdfReadError extends Error {
  constructor(code, message) { super(message); this.name = 'PdfReadError'; this.code = code; }
}

let pdfjs = null;
async function loadPdfjs() {
  if (pdfjs) return pdfjs;
  try {
    const mod = await import('pdfjs-dist/legacy/build/pdf.mjs');
    // Importing the worker module installs its message handler on globalThis, which is how
    // pdfjs runs without a real Worker in Node (and lets serverless tracing include it).
    await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    pdfjs = mod;
    return pdfjs;
  } catch {
    throw new PdfReadError('PDFJS_UNAVAILABLE', 'The built-in PDF reader is not installed. Run npm install, then try again.');
  }
}

// Pages of text runs in PDF user space (origin bottom left), plus real font names.
// Each item: { str, x, y (baseline), width, size, fontName, hasEOL }.
export async function readPdfPages(bytes, { maxPages = Infinity, firstPageOnly = false, readLimit = Infinity, timeout = TIMEOUT_MS } = {}) {
  const { getDocument } = await loadPdfjs();
  const data = new Uint8Array(bytes);
  if (Buffer.from(data.subarray(0, 5)).toString() !== '%PDF-') throw new PdfReadError('DAMAGED', 'This file is not a readable PDF.');
  const task = getDocument({ data, isEvalSupported: false, useSystemFonts: false, disableFontFace: true, useWorkerFetch: false, stopAtErrors: true, fontExtraProperties: true, verbosity: 0 });
  let timer;
  const work = (async () => {
    const pdf = await task.promise;
    if (pdf.numPages > maxPages) throw new PdfReadError('TOO_MANY_PAGES', `This PDF has more than ${maxPages} pages.`);
    const pages = [];
    const last = firstPageOnly ? Math.min(1, pdf.numPages) : Math.min(readLimit, pdf.numPages);
    for (let pageNumber = 1; pageNumber <= last; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      try {
        const [x0, y0, x1, y1] = page.view;
        const { items, styles } = await page.getTextContent();
        // Real font names (as in `pdffonts`) are only resolved once the page's fonts load.
        if (items.length) await page.getOperatorList();
        const names = new Map();
        for (const id of Object.keys(styles)) {
          try { names.set(id, page.commonObjs.get(id)?.name || ''); } catch { names.set(id, ''); }
        }
        pages.push({
          pageNumber, width: x1 - x0, height: y1 - y0, x0, y0,
          items: items.filter(item => typeof item.str === 'string' && item.transform).map(item => ({
            str: item.str,
            x: item.transform[4] - x0,
            y: item.transform[5] - y0,
            width: item.width || 0,
            size: Math.hypot(item.transform[2], item.transform[3]) || item.height || 0,
            fontName: names.get(item.fontName) || '',
            ascent: styles[item.fontName]?.ascent ?? 0.9,
            descent: styles[item.fontName]?.descent ?? -0.2,
            hasEOL: Boolean(item.hasEOL),
          })),
        });
      } finally { page.cleanup(); }
    }
    return pages;
  })();
  try {
    return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new PdfReadError('DAMAGED', 'Reading this PDF took too long.')), timeout); })]);
  } catch (error) {
    work.catch(() => {});
    if (error instanceof PdfReadError) throw error;
    if (error?.name === 'PasswordException') throw new PdfReadError('PASSWORD', 'This PDF is password protected. Export an unlocked copy or paste your resume text instead.');
    throw new PdfReadError('DAMAGED', 'This PDF is damaged or cannot be read. ' + PASTE);
  } finally {
    clearTimeout(timer);
    try { await task.destroy(); } catch { /* already failed; nothing left to release */ }
  }
}

// Words with their position, top-down (like Poppler's bbox output). A run's width is
// shared out by character count, which places a word to within a character.
function pageWords(page) {
  const words = [];
  for (const item of page.items) {
    if (!item.str.trim() || !(item.size > 0)) continue;
    const chars = [...item.str].length;
    const lead = /^\s/.test(item.str), trail = /\s$/.test(item.str);
    const found = [...item.str.matchAll(/\S+/gu)];
    found.forEach((m, index) => {
      const start = [...item.str.slice(0, m.index)].length;
      const len = [...m[0]].length;
      words.push({
        text: m[0],
        xMin: item.x + item.width * (start / chars),
        xMax: item.x + item.width * ((start + len) / chars),
        baseline: item.y, size: item.size, fontName: item.fontName,
        yMin: page.height - (item.y + item.ascent * item.size),
        yMax: page.height - (item.y + item.descent * item.size),
        open: index === 0 && !lead, close: index === found.length - 1 && !trail,
      });
    });
  }
  return words;
}

// Same baseline = same row, left to right, top to bottom: the reading order of a
// person, not the order the producing program happened to draw in (Chromium draws
// bullets after the text they sit beside). A word split across two runs by kerning is
// joined back together.
function pageRows(page, words = pageWords(page)) {
  const rows = [];
  for (const word of [...words].sort((a, b) => b.baseline - a.baseline || a.xMin - b.xMin)) {
    const row = rows.find(r => Math.abs(r.baseline - word.baseline) <= Math.min(r.size, word.size) * 0.4);
    if (row) row.words.push(word); else rows.push({ baseline: word.baseline, size: word.size, words: [word] });
  }
  for (const row of rows) {
    row.words.sort((a, b) => a.xMin - b.xMin);
    const merged = [];
    for (const word of row.words) {
      const prev = merged.at(-1);
      if (prev && prev.close && word.open && word.xMin - prev.xMax < Math.min(prev.size, word.size) * 0.15) {
        prev.text += word.text; prev.xMax = Math.max(prev.xMax, word.xMax); prev.close = word.close;
        prev.yMin = Math.min(prev.yMin, word.yMin); prev.yMax = Math.max(prev.yMax, word.yMax);
      } else merged.push({ ...word });
    }
    row.words = merged;
  }
  return rows.sort((a, b) => b.baseline - a.baseline);
}

// ---- Columns ----
// A sidebar or two-column resume is read one column at a time, like a person reads it.
// Row-by-row reading ("Project Coordinator" beside the profile paragraph) mixes the
// columns into nonsense. A gutter is a vertical strip that (almost) no word crosses,
// with a real share of the page's words on each side. Words that do cross it (a name
// banner across the top, a footer) belong to a full-width row, which stays whole and
// splits the page into bands: each band is read left column, then right column.
const MIN_GUTTER = 12;
const COLUMN_SHARE = 0.18;
const MAX_CROSSING = 0.05;

// Gutters (sorted left to right) among items that have xMin, xMax and a vertical position
// (yMin or baseline), or [] for a single column.
export function findGutters(items, pageWidth, { minRows = 4 } = {}) {
  const spans = items.filter(item => item.xMax > item.xMin);
  if (spans.length < 12 || !(pageWidth > 0)) return [];
  const lo = Math.floor(pageWidth * 0.1), hi = Math.ceil(pageWidth * 0.9);
  const crossing = [];
  for (let x = lo; x <= hi; x++) crossing[x] = spans.reduce((n, item) => n + (item.xMin < x && item.xMax > x ? 1 : 0), 0);
  const rowsOf = side => new Set(side.map(item => Math.round((item.yMin ?? item.baseline ?? 0) / 4))).size;
  // Strictly empty strips first; a page with a banner (a few words across the gutter)
  // gets a second look that tolerates them.
  for (const allowed of [0, Math.max(1, Math.floor(spans.length * MAX_CROSSING))]) {
    const bands = [];
    let start = -1;
    for (let x = lo; x <= hi + 1; x++) {
      const open = x <= hi && crossing[x] <= allowed;
      if (open && start < 0) start = x;
      if (!open && start >= 0) { if (x - start >= MIN_GUTTER) bands.push({ x0: start, x1: x - 1 }); start = -1; }
    }
    // Keep a band only when each side is a real column: a share of the words and enough rows.
    const found = bands.filter((band, k) => {
      const left = spans.filter(item => item.xMax <= band.x0 + 1 && item.xMin >= (k ? bands[k - 1].x1 : 0) - 1);
      const right = spans.filter(item => item.xMin >= band.x1 - 1 && item.xMax <= (k + 1 < bands.length ? bands[k + 1].x0 : pageWidth) + 1);
      return left.length >= spans.length * COLUMN_SHARE && right.length >= spans.length * COLUMN_SHARE && rowsOf(left) >= minRows && rowsOf(right) >= minRows;
    });
    if (found.length) return found;
  }
  return [];
}
const columnOf = (item, gutters) => gutters.filter(g => (item.xMin + item.xMax) / 2 > (g.x0 + g.x1) / 2).length;
const crosses = (item, gutters) => gutters.some(g => item.xMin < g.x1 - 1 && item.xMax > g.x0 + 1);

// A row that is only a date range, such as a right-aligned "2021 – Present" a little above
// the title it belongs to, joins that title's row so a role and its dates read together.
const DATE_ONLY = /^(?:(?:[A-Za-z]{3,9}\.?\s+)?(?:19|20)\d{2}|\d{1,2}\/(?:19|20)\d{2})(?:\s*(?:-|–|—|to)\s*(?:(?:[A-Za-z]{3,9}\.?\s+)?(?:19|20)\d{2}|\d{1,2}\/(?:19|20)\d{2}|present|current|now))?$/i;
const BULLET_START = /^[•▪◦‣●■○*–—-]$/;
function mergeDateRows(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], next = rows[i + 1];
    const text = row.words.map(word => word.text).join(' ');
    if (next && row.words.length <= 6 && DATE_ONLY.test(text)
      && row.baseline - next.baseline <= Math.max(row.size, next.size) * 1.9
      && next.words[0].xMin < row.words[0].xMin - 10 && !BULLET_START.test(next.words[0].text)
      && !DATE_ONLY.test(next.words.map(word => word.text).join(' '))) {
      out.push({ ...next, words: [...next.words, ...row.words] });
      i++;
    } else out.push(row);
  }
  return out;
}

const rowText = row => row.words.map((word, i) => {
  const prev = row.words[i - 1];
  return !prev ? word.text : (word.xMin - prev.xMax > Math.max(word.size, prev.size) * 3 ? '    ' : ' ') + word.text;
}).join('');

// Rows in reading order for one page, plus how many columns it has.
function readingRows(page) {
  const words = pageWords(page);
  const gutters = findGutters(words, page.width);
  if (!gutters.length) return { rows: mergeDateRows(pageRows(page, words)).map(row => ({ ...row, col: 0 })), columns: 1 };
  // A word on a row that crosses a gutter belongs to a full-width row (a banner or footer).
  const crossing = words.filter(word => crosses(word, gutters));
  const onSpanningRow = word => crossing.some(other => Math.abs(other.baseline - word.baseline) <= Math.min(other.size, word.size) * 0.4);
  const spanning = pageRows(page, words.filter(onSpanningRow));
  const rest = words.filter(word => !onSpanningRow(word));
  const bandOf = word => spanning.filter(row => row.baseline > word.baseline + 0.5).length;
  const rows = [];
  for (let band = 0; band <= spanning.length; band++) {
    for (let column = 0; column <= gutters.length; column++) {
      const inside = rest.filter(word => bandOf(word) === band && columnOf(word, gutters) === column);
      if (inside.length) rows.push(...mergeDateRows(pageRows(page, inside)).map(row => ({ ...row, col: column })));
    }
    if (spanning[band]) rows.push({ ...spanning[band], col: -1 });
  }
  return { rows, columns: gutters.length + 1 };
}

// Plain text, one row per line; a wide gap (a right-aligned date, a column) is kept as
// extra spaces so the two sides do not run together. A page with two or more columns is
// read column by column.
export function pagesToText(pages) {
  return pages.map(page => readingRows(page).rows.map(rowText).join('\n')).join('\n\n');
}

// How many columns the widest page has (1 for an ordinary resume).
export function pageColumns(pages) {
  return Math.max(1, ...pages.map(page => readingRows(page).columns));
}

// The same shape as parseBboxLayout (resume-format.mjs) builds from `pdftotext
// -bbox-layout`: lines with position (top-down, in points), a line-box height, and
// words. Each line also carries `size`, the font's real point size, which pdfjs knows
// exactly (Poppler needs a second tool for it). `columns` is how many text columns the
// page has; with more than one, `lines` are in reading order (column by column) instead
// of top to bottom.
function pageLayout(page) {
  const { rows, columns } = readingRows(page);
  const lines = [];
  // A gap of more than three em starts a separate line, as Poppler does for a
  // right-aligned date.
  for (const row of rows) {
    let group = [];
    const flush = () => {
      if (!group.length) return;
      const sizes = new Map();
      for (const w of group) sizes.set(w.size, (sizes.get(w.size) || 0) + (w.xMax - w.xMin));
      const heights = group.map(w => w.yMax - w.yMin).sort((a, b) => a - b);
      lines.push({
        xMin: group[0].xMin, xMax: Math.max(...group.map(w => w.xMax)),
        yMin: Math.min(...group.map(w => w.yMin)), yMax: Math.max(...group.map(w => w.yMax)),
        height: heights[Math.floor(heights.length / 2)],
        size: [...sizes].sort((a, b) => b[1] - a[1])[0][0],
        words: group.map(w => ({ xMin: w.xMin, xMax: w.xMax, height: w.yMax - w.yMin, text: w.text })),
        text: group.map(w => w.text).join(' '),
        col: row.col ?? 0,
      });
      group = [];
    };
    for (const word of row.words) {
      if (group.length && word.xMin - group.at(-1).xMax > Math.max(word.size, group.at(-1).size) * 3) flush();
      group.push(word);
    }
    flush();
  }
  // Font usage by characters, so the body font (not a bold heading) is the family.
  const usage = new Map();
  for (const row of rows) for (const w of row.words) if (w.fontName) usage.set(w.fontName, (usage.get(w.fontName) || 0) + w.text.length);
  const fontNames = [...usage].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  return { width: page.width, height: page.height, columns, lines: columns > 1 ? lines : lines.sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin), fontNames };
}

// Page 1's layout, with the layouts of the pages after it in `later` (a long resume keeps
// its later sections there).
export function pagesToLayout(pages) {
  if (!pages.length) return { width: 612, height: 792, columns: 1, lines: [], fontNames: [], later: [] };
  return { ...pageLayout(pages[0]), later: pages.slice(1).map(pageLayout) };
}

export async function pdfjsText(bytes, options = {}) {
  return pagesToText(await readPdfPages(bytes, options));
}
export async function pdfjsLayout(bytes, options = {}) {
  return pagesToLayout(await readPdfPages(bytes, { readLimit: 12, ...options }));
}

// Reading a PDF's text: pdftotext when it is installed and works, the built-in pdfjs
// reader otherwise. Any pdftotext failure (not installed, or a build that exits with an
// error, such as the code 99 some Git for Windows copies give) falls back to pdfjs, so a
// person is never stopped by a tool they did not know they had.
// `layout` keeps physical columns (-layout), as the resume importer wants.
// `columns` (the importer) first looks for a sidebar or two-column page: pdftotext's
// -layout puts such a page's columns side by side on every line, so a page with columns
// is read by pdfjs, one column at a time.
export async function extractText(bytes, { layout = false, columns = false, runner = runProcess, pdfjs: viaPdfjs = pdfjsText, maxPages = 50 } = {}) {
  if (columns) {
    try {
      const pages = await readPdfPages(bytes, { maxPages });
      if (pageColumns(pages) > 1) return { text: pagesToText(pages), engine: 'pdfjs', columns: pageColumns(pages) };
    } catch (error) {
      // A password or page limit is the same answer either way; anything else is retried below.
      if (['PASSWORD', 'TOO_MANY_PAGES'].includes(error?.code)) throw error;
    }
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-pdf-'));
  try {
    const file = path.join(dir, 'resume.pdf');
    await writeFile(file, bytes, { mode: 0o600 });
    try {
      const args = layout ? ['-layout', '-enc', 'UTF-8', file, '-'] : ['-enc', 'UTF-8', file, '-'];
      return { text: (await runner('pdftotext', args, { timeout: TIMEOUT_MS })).stdout, engine: 'pdftotext' };
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
    }
    return { text: await viaPdfjs(bytes, { maxPages }), engine: 'pdfjs' };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
