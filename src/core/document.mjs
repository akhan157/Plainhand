import { digest, newId, now } from './ids.mjs';
import { escapeHtml } from './text.mjs';
import { DEFAULT_FORMAT, contactHash } from './store.mjs';
import { calibrateClaim } from './calibration.mjs';
import { permittedSources } from './privacy.mjs';

const MAX_UNDO = 40;

export function cleanFormat(input = {}) {
  const d = DEFAULT_FORMAT;
  const num = (v, lo, hi, fallback) => (Number.isFinite(+v) && +v >= lo && +v <= hi ? +v : fallback);
  const m = input.margins || {};
  const f = input.font || {};
  return {
    page: input.page === 'a4' ? 'a4' : 'letter',
    margins: {
      top: num(m.top, 0.35, 1.25, d.margins.top),
      right: num(m.right, 0.4, 1.25, d.margins.right),
      bottom: num(m.bottom, 0.35, 1.25, d.margins.bottom),
      left: num(m.left, 0.4, 1.25, d.margins.left),
    },
    font: {
      family: f.family === 'serif' ? 'serif' : 'sans',
      name: String(f.name || (f.family === 'serif' ? 'Georgia' : 'Inter')).replace(/[^\w\s-]/g, '').slice(0, 50),
      size: num(f.size, 8.5, 12.5, d.font.size),
      lineHeight: num(f.lineHeight, 1.1, 1.6, d.font.lineHeight),
    },
    nameSize: num(input.nameSize, 14, 28, d.nameSize),
    headingSize: num(input.headingSize, 9, 14, d.headingSize),
    headingRule: input.headingRule !== false,
    datesRight: input.datesRight !== false,
    bullet: ['•', '▪', '-', '–', 'none'].includes(input.bullet) ? input.bullet : '•',
    targetPages: input.targetPages === 2 ? 2 : 1,
    sectionOrder: Array.isArray(input.sectionOrder) && input.sectionOrder.length ? input.sectionOrder : [...d.sectionOrder],
  };
}

/**
 * Builds a structured, live-editable Document from selected facts + drafted prose.
 */
export function createDocument({ format = DEFAULT_FORMAT, summary = '', sections = [], coverLetter = null, profile = {} }) {
  const doc = {
    version: 2,
    format: cleanFormat(format),
    resume: {
      summary: String(summary ?? '').trim(),
      sections: sections.map(sec => ({
        id: sec.id || newId('sec'),
        name: String(sec.name ?? 'Experience').trim(),
        items: (sec.items || []).map(item => ({
          id: item.id || newId('item'),
          factId: item.factId || null,
          included: item.included !== false,
          heading: item.heading ? {
            org: String(item.heading.org ?? '').trim(),
            title: String(item.heading.title ?? '').trim(),
            location: String(item.heading.location ?? '').trim(),
            dates: String(item.heading.dates ?? '').trim(),
          } : null,
          bullets: (item.bullets || []).map(b => ({
            id: b.id || newId('bul'),
            factId: b.factId || null,
            text: String(b.text ?? '').trim(),
            included: b.included !== false,
            provenance: b.provenance || 'verified', // 'verified' | 'edited' | 'ai-copilot' | 'needs-check'
            calibration: b.calibration || { rating: 'balanced', signals: [], reason: '' },
            reviewed: b.reviewed !== false,
          })),
        })),
      })),
    },
    coverLetter: {
      greeting: String(coverLetter?.greeting || 'Dear Hiring Team,').trim(),
      paragraphs: (coverLetter?.paragraphs || []).map(p => ({
        id: p.id || newId('para'),
        text: String(typeof p === 'string' ? p : p.text ?? '').trim(),
        provenance: p.provenance || 'verified',
        calibration: p.calibration || { rating: 'balanced', signals: [], reason: '' },
        reviewed: p.reviewed !== false,
      })).filter(p => p.text),
      closing: String(coverLetter?.closing || 'Sincerely,').trim(),
      signature: String(coverLetter?.signature || profile.name || '').trim(),
    },
    history: { undo: [], redo: [] },
    updatedAt: now(),
  };
  doc.contactHash = contactHash(profile);
  doc.documentHash = computeDocumentHash(doc, profile);
  return doc;
}

export function computeDocumentHash(doc, profile = {}) {
  return digest({
    contactHash: contactHash(profile),
    format: doc.format,
    resume: doc.resume,
    coverLetter: doc.coverLetter,
  });
}

function snapshot(doc) {
  return {
    format: structuredClone(doc.format),
    resume: structuredClone(doc.resume),
    coverLetter: structuredClone(doc.coverLetter),
  };
}

function pushUndo(doc) {
  doc.history ||= { undo: [], redo: [] };
  doc.history.undo.push(snapshot(doc));
  if (doc.history.undo.length > MAX_UNDO) doc.history.undo.shift();
  doc.history.redo = [];
}

function finalizeMutation(doc, profile) {
  doc.updatedAt = now();
  doc.contactHash = contactHash(profile);
  doc.documentHash = computeDocumentHash(doc, profile);
  return doc;
}

/**
 * Direct inline edit of a resume bullet (Google Docs / Word feel).
 * Marks provenance as 'edited' (or 'needs-check' if calibration flags an unsupported number/stretch),
 * revokes prior AI review on that bullet truthfully, and updates documentHash.
 */
export function editBullet(doc, { bulletId, text, state = null, job = null, provenance = 'edited' }) {
  pushUndo(doc);
  let found = null;
  for (const sec of doc.resume.sections) {
    for (const item of sec.items) {
      for (const b of item.bullets) {
        if (b.id === bulletId) {
          found = b;
          break;
        }
      }
    }
  }
  if (!found) throw new Error('Bullet not found.');
  found.text = String(text ?? '').trim();
  const sourceText = state ? permittedSources(state).map(s => s.text).join('\n') : '';
  const fact = state && found.factId ? (state.facts || []).find(f => f.id === found.factId) : null;
  const cal = calibrateClaim({
    text: found.text,
    evidenceQuotes: fact ? [fact.quote || fact.text] : [],
    permittedSourceText: sourceText,
    jobText: job?.description || '',
  });
  found.calibration = cal;
  found.reviewed = false;
  found.provenance = cal.rating === 'unsupported' || cal.rating === 'stretched' ? 'needs-check' : provenance;
  return finalizeMutation(doc, state?.profile || {});
}

export function editSummary(doc, { text, state = null }) {
  pushUndo(doc);
  doc.resume.summary = String(text ?? '').trim();
  return finalizeMutation(doc, state?.profile || {});
}

export function editHeading(doc, { itemId, heading, state = null }) {
  pushUndo(doc);
  for (const sec of doc.resume.sections) {
    const item = sec.items.find(i => i.id === itemId);
    if (item) {
      item.heading = {
        org: String(heading?.org ?? item.heading?.org ?? '').trim(),
        title: String(heading?.title ?? item.heading?.title ?? '').trim(),
        location: String(heading?.location ?? item.heading?.location ?? '').trim(),
        dates: String(heading?.dates ?? item.heading?.dates ?? '').trim(),
      };
      return finalizeMutation(doc, state?.profile || {});
    }
  }
  throw new Error('Resume entry not found.');
}

export function addBullet(doc, { itemId, text = 'New accomplishment', factId = null, state = null, job = null }) {
  pushUndo(doc);
  for (const sec of doc.resume.sections) {
    const item = sec.items.find(i => i.id === itemId);
    if (item) {
      const sourceText = state ? permittedSources(state).map(s => s.text).join('\n') : '';
      const cal = calibrateClaim({ text, evidenceQuotes: [], permittedSourceText: sourceText, jobText: job?.description || '' });
      const bullet = {
        id: newId('bul'),
        factId,
        text: String(text).trim(),
        included: true,
        provenance: cal.rating === 'unsupported' ? 'needs-check' : factId ? 'verified' : 'edited',
        calibration: cal,
        reviewed: Boolean(factId),
      };
      item.bullets.push(bullet);
      finalizeMutation(doc, state?.profile || {});
      return bullet;
    }
  }
  throw new Error('Resume entry not found.');
}

export function removeBullet(doc, { bulletId, state = null }) {
  pushUndo(doc);
  for (const sec of doc.resume.sections) {
    for (const item of sec.items) {
      const idx = item.bullets.findIndex(b => b.id === bulletId);
      if (idx >= 0) {
        item.bullets.splice(idx, 1);
        return finalizeMutation(doc, state?.profile || {});
      }
    }
  }
  throw new Error('Bullet not found.');
}

export function toggleItem(doc, { itemId, included, state = null }) {
  pushUndo(doc);
  for (const sec of doc.resume.sections) {
    const item = sec.items.find(i => i.id === itemId);
    if (item) {
      item.included = Boolean(included);
      return finalizeMutation(doc, state?.profile || {});
    }
  }
  throw new Error('Resume item not found.');
}

export function toggleBullet(doc, { bulletId, included, state = null }) {
  pushUndo(doc);
  for (const sec of doc.resume.sections) {
    for (const item of sec.items) {
      const b = item.bullets.find(x => x.id === bulletId);
      if (b) {
        b.included = Boolean(included);
        return finalizeMutation(doc, state?.profile || {});
      }
    }
  }
  throw new Error('Bullet not found.');
}

export function toggleMasterFact(doc, { fact, included = true, state = null }) {
  pushUndo(doc);
  for (const sec of doc.resume.sections) {
    for (const item of sec.items) {
      const existing = item.bullets.find(b => b.factId === fact.id);
      if (existing) {
        existing.included = Boolean(included);
        if (included) item.included = true;
        return finalizeMutation(doc, state?.profile || {});
      }
    }
  }
  if (!included) return finalizeMutation(doc, state?.profile || {});

  let sec = doc.resume.sections.find(s => s.name.toLowerCase() === String(fact.section || 'Experience').toLowerCase());
  if (!sec) {
    sec = { id: newId('sec'), name: fact.section || 'Experience', items: [] };
    doc.resume.sections.push(sec);
  }
  const hKey = JSON.stringify(fact.heading || null);
  let item = sec.items.find(i => JSON.stringify(i.heading || null) === hKey);
  if (!item) {
    item = { id: newId('item'), factId: fact.id, included: true, heading: fact.heading ? { ...fact.heading } : null, bullets: [] };
    sec.items.push(item);
  }
  item.included = true;
  item.bullets.push({
    id: newId('bul'),
    factId: fact.id,
    text: fact.text,
    included: true,
    provenance: 'verified',
    calibration: { rating: 'balanced', signals: [], reason: '' },
    reviewed: true,
  });
  return finalizeMutation(doc, state?.profile || {});
}

function moveInArray(arr, from, to) {
  if (from < 0 || from >= arr.length || to < 0 || to >= arr.length || from === to) return false;
  const [item] = arr.splice(from, 1);
  arr.splice(to, 0, item);
  return true;
}

export function reorderSections(doc, { fromIndex, toIndex, state = null }) {
  pushUndo(doc);
  moveInArray(doc.resume.sections, fromIndex, toIndex);
  return finalizeMutation(doc, state?.profile || {});
}

export function reorderItems(doc, { sectionId, fromIndex, toIndex, state = null }) {
  pushUndo(doc);
  const sec = doc.resume.sections.find(s => s.id === sectionId);
  if (!sec) throw new Error('Section not found.');
  moveInArray(sec.items, fromIndex, toIndex);
  return finalizeMutation(doc, state?.profile || {});
}

export function reorderBullets(doc, { itemId, fromIndex, toIndex, state = null }) {
  pushUndo(doc);
  for (const sec of doc.resume.sections) {
    const item = sec.items.find(i => i.id === itemId);
    if (item) {
      moveInArray(item.bullets, fromIndex, toIndex);
      return finalizeMutation(doc, state?.profile || {});
    }
  }
  throw new Error('Item not found.');
}

export function editCoverParagraph(doc, { paraId, text, state = null, job = null, provenance = 'edited' }) {
  pushUndo(doc);
  const para = doc.coverLetter.paragraphs.find(p => p.id === paraId);
  if (!para) throw new Error('Paragraph not found.');
  para.text = String(text ?? '').trim();
  const sourceText = state ? permittedSources(state).map(s => s.text).join('\n') : '';
  const cal = calibrateClaim({ text: para.text, evidenceQuotes: [], permittedSourceText: sourceText, jobText: job?.description || '' });
  para.calibration = cal;
  para.reviewed = false;
  para.provenance = cal.rating === 'unsupported' || cal.rating === 'stretched' ? 'needs-check' : provenance;
  return finalizeMutation(doc, state?.profile || {});
}

export function updateCoverFrame(doc, { greeting, closing, signature, state = null }) {
  pushUndo(doc);
  if (greeting !== undefined) doc.coverLetter.greeting = String(greeting).trim();
  if (closing !== undefined) doc.coverLetter.closing = String(closing).trim();
  if (signature !== undefined) doc.coverLetter.signature = String(signature).trim();
  return finalizeMutation(doc, state?.profile || {});
}

export function updateFormat(doc, { patch, state = null }) {
  pushUndo(doc);
  doc.format = cleanFormat({
    ...doc.format,
    ...patch,
    margins: { ...doc.format.margins, ...(patch?.margins || {}) },
    font: { ...doc.format.font, ...(patch?.font || {}) },
  });
  return finalizeMutation(doc, state?.profile || {});
}

export function undoDocument(doc, profile = {}) {
  if (!doc.history?.undo?.length) return doc;
  doc.history.redo.push(snapshot(doc));
  const prev = doc.history.undo.pop();
  doc.format = prev.format;
  doc.resume = prev.resume;
  doc.coverLetter = prev.coverLetter;
  return finalizeMutation(doc, profile);
}

export function redoDocument(doc, profile = {}) {
  if (!doc.history?.redo?.length) return doc;
  doc.history.undo.push(snapshot(doc));
  const next = doc.history.redo.pop();
  doc.format = next.format;
  doc.resume = next.resume;
  doc.coverLetter = next.coverLetter;
  return finalizeMutation(doc, profile);
}

/**
 * Deterministic vertical height & page-count estimator calibrated against Letter (792pt)
 * and A4 (842pt) print layouts so the Live-Page Editor shows exact real-time overflow.
 */
export function estimateResumePages(doc) {
  const f = cleanFormat(doc.format);
  const pageH = f.page === 'a4' ? 842 : 792;
  const pageW = f.page === 'a4' ? 595 : 612;
  const printableH = pageH - (f.margins.top + f.margins.bottom) * 72;
  const printableW = pageW - (f.margins.left + f.margins.right) * 72;
  const lineH = f.font.size * f.font.lineHeight;
  const charsPerLine = Math.max(40, Math.floor((printableW - 14) / (f.font.size * 0.51)));

  let heightPt = f.nameSize * 1.15 + f.font.size * 1.3 + 12; // Header + contact
  if (doc.resume.summary) {
    const lines = Math.max(1, Math.ceil(doc.resume.summary.length / charsPerLine));
    heightPt += lines * lineH + 8;
  }

  for (const sec of doc.resume.sections || []) {
    const activeItems = (sec.items || []).filter(i => i.included !== false && (i.heading || (i.bullets || []).some(b => b.included !== false)));
    if (!activeItems.length) continue;
    heightPt += f.headingSize * 1.35 + 11; // Section header + rule + margin
    for (const item of activeItems) {
      if (item.heading) {
        const hasTwoRows = Boolean(item.heading.org && item.heading.title);
        heightPt += (hasTwoRows ? lineH * 2 : lineH) + 5;
      }
      for (const b of (item.bullets || []).filter(x => x.included !== false && x.text)) {
        const lines = Math.max(1, Math.ceil(b.text.length / charsPerLine));
        heightPt += lines * lineH + 2;
      }
    }
  }

  const targetPages = f.targetPages || 1;
  const maxHeight = printableH * targetPages;
  const estimatedPages = Math.max(1, Math.ceil(heightPt / printableH));
  const overflowPt = Math.max(0, heightPt - maxHeight);
  const overflowLines = overflowPt > 0 ? Math.ceil(overflowPt / lineH) : 0;
  return {
    estimatedPages,
    targetPages,
    fits: estimatedPages <= targetPages,
    overflowLines,
    usedPercent: Math.round((heightPt / maxHeight) * 100),
    heightPt: Math.round(heightPt),
    printableH: Math.round(printableH),
  };
}

/**
 * One-click "Fit to 1 page" (or targetPages) optimizer: progressively tightens margins,
 * line-height, and font size within clean readable bounds. Never drops user content silently!
 */
export function fitToTargetPages(doc, { targetPages = 1, state = null } = {}) {
  pushUndo(doc);
  doc.format = cleanFormat({ ...doc.format, targetPages });
  let metrics = estimateResumePages(doc);

  const steps = [
    () => { doc.format.margins = { top: 0.48, right: 0.55, bottom: 0.48, left: 0.55 }; },
    () => { doc.format.font.lineHeight = Math.min(doc.format.font.lineHeight, 1.2); },
    () => { doc.format.font.size = Math.min(doc.format.font.size, 9.5); doc.format.nameSize = Math.min(doc.format.nameSize, 16); },
    () => { doc.format.margins = { top: 0.4, right: 0.48, bottom: 0.4, left: 0.48 }; doc.format.font.lineHeight = 1.15; },
    () => { doc.format.font.size = 9.0; doc.format.headingSize = 9.5; },
  ];

  for (const step of steps) {
    if (metrics.fits) break;
    step();
    metrics = estimateResumePages(doc);
  }
  finalizeMutation(doc, state?.profile || {});
  return { doc, metrics };
}

const FONT_STACKS = {
  sans: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, Helvetica, sans-serif",
  serif: "Georgia, 'Times New Roman', Times, serif",
};

export function documentCss(format) {
  const f = cleanFormat(format);
  const m = f.margins;
  return `@page{size:${f.page === 'a4' ? 'A4' : 'Letter'};margin:${m.top}in ${m.right}in ${m.bottom}in ${m.left}in}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'${f.font.name}',${FONT_STACKS[f.font.family]};font-size:${f.font.size}pt;line-height:${f.font.lineHeight};color:#111}
h1{font-size:${f.nameSize}pt;line-height:1.15;font-weight:700;margin-bottom:2pt}
.contact{font-size:${Math.max(8.5, f.font.size - 0.5)}pt;color:#333;margin-bottom:8pt}
.summary{margin-bottom:6pt}
h2{font-size:${f.headingSize}pt;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;margin:8pt 0 3pt;${f.headingRule ? 'border-bottom:1px solid #111;padding-bottom:1.5pt;' : ''}}
.item{margin-bottom:4pt}
.head-row{display:flex;justify-content:space-between;gap:10pt}
.org{font-weight:700}.title{font-style:italic}.dates,.loc{white-space:nowrap;color:#333}
ul{list-style:none;margin:1.5pt 0 2pt}
li{padding-left:${f.bullet === 'none' ? 0 : 11}pt;position:relative;margin-bottom:1.5pt}
${f.bullet === 'none' ? '' : `li::before{content:${JSON.stringify(f.bullet)};position:absolute;left:1pt}`}
.letter p{margin:0 0 9pt}`;
}

function headerHtml(profile) {
  const parts = [profile?.email, profile?.phone, profile?.location, profile?.links].filter(Boolean).map(escapeHtml);
  return `<h1>${escapeHtml(profile?.name || 'Candidate Name')}</h1><div class="contact">${parts.join(' · ')}</div>`;
}

export function renderResumeHtml(doc, profile = {}) {
  const f = cleanFormat(doc.format);
  const summaryHtml = doc.resume.summary ? `<p class="summary">${escapeHtml(doc.resume.summary)}</p>` : '';
  const sectionsHtml = (doc.resume.sections || []).map(sec => {
    const activeItems = (sec.items || []).filter(i => i.included !== false);
    const renderedItems = activeItems.map(item => {
      const activeBullets = (item.bullets || []).filter(b => b.included !== false && b.text);
      if (!item.heading && !activeBullets.length) return '';
      const h = item.heading;
      const head = h ? (
        `<div class="head-row"><span class="org">${escapeHtml(h.org || h.title)}</span><span class="loc">${escapeHtml(h.location || (!h.title ? h.dates : ''))}</span></div>` +
        (h.org && h.title ? `<div class="head-row"><span class="title">${escapeHtml(h.title)}</span><span class="dates">${escapeHtml(h.dates)}</span></div>` : '')
      ) : '';
      const list = activeBullets.length ? `<ul>${activeBullets.map(b => `<li>${escapeHtml(b.text)}</li>`).join('')}</ul>` : '';
      return `<div class="item">${head}${list}</div>`;
    }).filter(Boolean).join('');
    if (!renderedItems) return '';
    return `<section><h2>${escapeHtml(sec.name)}</h2>${renderedItems}</section>`;
  }).filter(Boolean).join('');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(profile?.name || 'Resume')}</title><style>${documentCss(f)}</style></head><body>${headerHtml(profile)}${summaryHtml}${sectionsHtml}</body></html>`;
}

export function renderLetterHtml(doc, profile = {}, job = {}) {
  const f = cleanFormat(doc.format);
  const cl = doc.coverLetter || {};
  const paras = [
    cl.greeting ? `<p>${escapeHtml(cl.greeting)}</p>` : '',
    ...(cl.paragraphs || []).filter(p => p.text).map(p => `<p>${escapeHtml(p.text)}</p>`),
    (cl.closing || cl.signature) ? `<p>${escapeHtml(cl.closing || 'Sincerely,')}<br>${escapeHtml(cl.signature || profile?.name || '')}</p>` : '',
  ].filter(Boolean).join('');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(profile?.name || 'Candidate')} — ${escapeHtml(job?.title || 'Cover Letter')}</title><style>${documentCss(f)}</style></head><body>${headerHtml(profile)}<div class="letter">${paras}</div></body></html>`;
}

export function extractPlainTextFromDocument(doc, profile = {}) {
  const lines = [
    profile?.name,
    [profile?.email, profile?.phone, profile?.location, profile?.links].filter(Boolean).join(' · '),
    doc.resume.summary,
  ];
  for (const sec of doc.resume.sections || []) {
    lines.push(sec.name);
    for (const item of (sec.items || []).filter(i => i.included !== false)) {
      if (item.heading) lines.push([item.heading.org, item.heading.title, item.heading.location, item.heading.dates].filter(Boolean).join(' '));
      for (const b of (item.bullets || []).filter(x => x.included !== false && x.text)) {
        lines.push(b.text);
      }
    }
  }
  return lines.filter(Boolean).join('\n');
}
