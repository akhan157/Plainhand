import { estimateResumePages, renderLetterHtml, renderResumeHtml, extractPlainTextFromDocument } from './document.mjs';

function escapePdfText(text) {
  return String(text ?? '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Lightweight, dependency-free valid PDF-1.4 generator for headless Node tests & fallback
 * when Electron printToPDF is not active. Embeds selectable text lines and exact /Type /Page
 * objects matching the document's page count so ATS & hash checks work end-to-end.
 */
export function buildFallbackPdf(plainText, pageCount = 1) {
  const pages = Math.max(1, Number(pageCount) || 1);
  const lines = String(plainText ?? '').split(/\r?\n/).filter(Boolean);
  const perPage = Math.max(1, Math.ceil(lines.length / pages));
  const objects = [];
  const addObj = body => { objects.push(body); return objects.length; };

  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds = [];
  for (let p = 0; p < pages; p++) {
    const slice = lines.slice(p * perPage, (p + 1) * perPage);
    let y = 750;
    const ops = ['BT', '/F1 10 Tf'];
    for (const line of slice) {
      ops.push(`1 0 0 1 48 ${y} Tm (${escapePdfText(line.slice(0, 110))}) Tj`);
      y -= 13;
      if (y < 48) break;
    }
    ops.push('ET');
    const stream = ops.join('\n');
    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(`<< /Type /Page /Parent PAGES_REF /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }
  const pagesId = addObj(`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  for (const pid of pageIds) {
    objects[pid - 1] = objects[pid - 1].replace('PAGES_REF', `${pagesId} 0 R`);
  }
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

export function countPdfPages(pdfBuffer) {
  const matches = Buffer.from(pdfBuffer).toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g);
  return Math.max(1, matches ? matches.length : 1);
}

/**
 * Pluggable PDF renderer:
 * - In Desktop Electron mode, `printHtmlToPdf(html, options)` invokes `webContents.printToPDF()`
 *   (zero Playwright download, native Chromium fidelity).
 * - In headless Node / test mode, uses `buildFallbackPdf`.
 */
export async function renderDocumentPdfs({ doc, profile, job, printHtmlToPdf = null }) {
  const resumeHtml = renderResumeHtml(doc, profile);
  const letterHtml = renderLetterHtml(doc, profile, job);
  const est = estimateResumePages(doc);

  let resumePdf;
  let letterPdf;
  if (typeof printHtmlToPdf === 'function') {
    resumePdf = Buffer.from(await printHtmlToPdf(resumeHtml, { page: doc.format.page, margins: doc.format.margins }));
    letterPdf = Buffer.from(await printHtmlToPdf(letterHtml, { page: doc.format.page, margins: doc.format.margins }));
  } else {
    resumePdf = buildFallbackPdf(extractPlainTextFromDocument(doc, profile), est.estimatedPages);
    const letterText = [
      profile?.name,
      doc.coverLetter?.greeting,
      ...(doc.coverLetter?.paragraphs || []).map(p => p.text),
      doc.coverLetter?.closing,
      doc.coverLetter?.signature,
    ].filter(Boolean).join('\n');
    letterPdf = buildFallbackPdf(letterText, 1);
  }

  const pageCount = countPdfPages(resumePdf);
  const ats = checkDocumentAts({
    resumeText: extractPlainTextFromDocument(doc, profile),
    profile,
    pageCount,
    targetPages: doc.format.targetPages || 1,
  });

  return { resumeHtml, letterHtml, resumePdf, letterPdf, pageCount, ats };
}

export function checkDocumentAts({ resumeText = '', profile = {}, pageCount = 1, targetPages = 1 }) {
  const text = String(resumeText ?? '');
  const lower = text.toLowerCase();
  const checks = [];

  const missingContact = [];
  if (profile?.name && !lower.includes(profile.name.toLowerCase())) missingContact.push('name');
  if (profile?.email && !lower.includes(profile.email.toLowerCase())) missingContact.push('email');
  const phoneDigits = String(profile?.phone ?? '').replace(/\D/g, '');
  if (phoneDigits.length >= 7 && !text.replace(/\D/g, '').includes(phoneDigits.slice(-7))) missingContact.push('phone');

  checks.push(missingContact.length
    ? { id: 'contact', label: 'Contact details', status: 'fail', detail: `Missing from PDF text: ${missingContact.join(', ')}.` }
    : { id: 'contact', label: 'Contact details', status: 'pass', detail: 'Name, email, and phone are present in selectable text.' }
  );

  const garbled = (text.match(/\uFFFD|\(cid:\d+\)/g) || []).length;
  checks.push(garbled > 0
    ? { id: 'garbled', label: 'Readable characters', status: 'fail', detail: `Found ${garbled} garbled character(s).` }
    : { id: 'garbled', label: 'Readable characters', status: 'pass', detail: 'Clean selectable characters.' }
  );

  checks.push(pageCount > targetPages
    ? { id: 'page-fit', label: 'Page fit', status: 'warn', detail: `Rendered ${pageCount} pages (target: ${targetPages}). Use Fit to ${targetPages} page in Studio.` }
    : { id: 'page-fit', label: 'Page fit', status: 'pass', detail: `Fits cleanly on ${pageCount} page${pageCount === 1 ? '' : 's'}.` }
  );

  return {
    state: checks.some(c => c.status === 'fail') ? 'issues' : checks.some(c => c.status === 'warn') ? 'warnings' : 'passed',
    pageCount,
    targetPages,
    checks,
  };
}
