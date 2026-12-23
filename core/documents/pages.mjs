// Page count, overflow and "Fit to 1 page". Nothing here estimates: every number comes
// from a PDF rendered by the same engine that makes the final file.
import { linesPerPage, pagesToText, readPdfPages } from './pdf-text.mjs';
import { cleanFormat } from './format.mjs';
import { documentHtml } from './template.mjs';

export async function measurePdf(pdf) {
  const pages = await readPdfPages(pdf), lines = linesPerPage(pages);
  return { pages: pages.length, overflow: lines.slice(1).reduce((a, b) => a + b, 0), lines: lines.reduce((a, b) => a + b, 0), text: pagesToText(pages) };
}
export const pageLabel = m => m.pages <= 1 ? 'Page 1 of 1' : `Overflow: +${m.overflow} line${m.overflow === 1 ? '' : 's'}`;

// The tightest a page may get and still be comfortable to read.
export const FLOOR = { size: 9.5, lineHeight: 1.12, margin: 0.45, spacing: 0.5, name: 16, heading: 10 };
const between = (from, to, t) => from <= to ? from : from + (to - from) * Math.max(0, Math.min(1, t));
// t runs 0 to 1. White space goes first, then margins, then type size.
export function tightened(input, t) {
  const f = cleanFormat(input), r = (n, step) => +(Math.round(n / step) * step).toFixed(3);
  return cleanFormat({
    ...f, source: 'edited',
    spacing: r(between(f.spacing, FLOOR.spacing, t / 0.5), 0.01),
    margins: Object.fromEntries(Object.entries(f.margins).map(([k, v]) => [k, r(between(v, FLOOR.margin, (t - 0.15) / 0.6), 0.01)])),
    font: { ...f.font, lineHeight: r(between(f.font.lineHeight, FLOOR.lineHeight, t / 0.6), 0.01), size: r(between(f.font.size, FLOOR.size, (t - 0.4) / 0.6), 0.1) },
    name: { ...f.name, size: r(between(f.name.size, FLOOR.name, (t - 0.2) / 0.8), 0.5) },
    headings: { ...f.headings, size: r(between(f.headings.size, FLOOR.heading, (t - 0.4) / 0.6), 0.1) },
  });
}
// The least tightening that reaches one page. It only changes style. When the floor still
// overflows, it says by how much, and what stays on the page is the candidate's choice.
export async function fitToOnePage(doc, profile, render) {
  const measure = async t => { const format = t ? tightened(doc.format, t) : cleanFormat(doc.format); return { format, ...await measurePdf(await render(documentHtml({ ...doc, format }, profile))) }; };
  const now = await measure(0);
  if (now.pages <= 1) return { ...now, fits: true, changed: false };
  let best = await measure(1);
  if (best.pages > 1) return { ...best, fits: false, changed: true };
  let lo = 0, hi = 16;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1, tried = await measure(mid / 16);
    if (tried.pages <= 1) { hi = mid; best = tried; } else lo = mid;
  }
  return { ...best, fits: true, changed: true };
}
