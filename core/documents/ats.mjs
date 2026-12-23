// What an applicant tracking system reads: the text layer of the finished PDF. No model.
import { extractKeywords, hasTerm } from '../jobs/keywords.mjs';

const squash = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const words = value => squash(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const digits = value => String(value ?? '').replace(/\D+/g, '');

// ---- Check 1: contact details as literal text ----
function contactCheck(text, profile) {
  const flat = squash(text).toLowerCase();
  const missing = [];
  const name = squash(profile?.name).toLowerCase();
  if (name && !flat.includes(name) && !words(text).includes(words(name))) missing.push('name');
  const email = squash(profile?.email).toLowerCase().replace(/\s+/g, '');
  if (email && !flat.replace(/\s+/g, '').includes(email)) missing.push('email');
  const phone = digits(profile?.phone);
  if (phone.length >= 7 && !digits(text).includes(phone.slice(-10))) missing.push('phone');
  return missing.length
    ? { id: 'contact', label: 'Contact details', status: 'fail', detail: `Not found as text in the PDF: ${missing.join(', ')}. A tracking system may file your application without them.` }
    : { id: 'contact', label: 'Contact details', status: 'pass', detail: 'Name, email and phone are readable text.' };
}

// ---- Check 2: garbled glyphs ----
function garbledCheck(text) {
  const replacement = (text.match(/�/g) || []).length;
  const privateUse = (text.match(/[-]/g) || []).length;
  const cid = (text.match(/\(cid:\d+\)/g) || []).length;
  const odd = (text.match(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g) || []).length;
  const ratio = text.length ? odd / text.length : 0;
  const problems = [];
  if (replacement) problems.push(`${replacement} replacement character${replacement === 1 ? '' : 's'}`);
  if (privateUse) problems.push(`${privateUse} private-use glyph${privateUse === 1 ? '' : 's'}`);
  if (cid) problems.push(`${cid} unmapped font code${cid === 1 ? '' : 's'}`);
  if (ratio > 0.02) problems.push('many non-printable characters');
  return problems.length
    ? { id: 'garbled', label: 'Readable characters', status: 'fail', detail: `The text layer contains ${problems.join(', ')}. Icons or custom fonts may not survive a parser.` }
    : { id: 'garbled', label: 'Readable characters', status: 'pass', detail: 'No garbled glyphs in the text layer.' };
}

// ---- Check 3: reading order ----
// The first few words of each resume line should be found, mostly in increasing position.
// Multi-column bleed shows up as lines found out of order, or interleaved so they are lost.
function orderCheck(text, lines) {
  const hay = ` ${words(text)} `;
  const probes = lines.map(line => words(line).split(' ').filter(Boolean).slice(0, 6)).filter(w => w.length >= 3).map(w => w.join(' '));
  if (probes.length < 3) return { id: 'order', label: 'Reading order', status: 'skipped', detail: 'Too few lines to compare.' };
  const positions = probes.map(p => hay.indexOf(` ${p} `)).filter(i => i >= 0);
  const foundRatio = positions.length / probes.length;
  let ascending = 0;
  for (let i = 1; i < positions.length; i++) if (positions[i] > positions[i - 1]) ascending++;
  const orderRatio = positions.length > 1 ? ascending / (positions.length - 1) : 1;
  const good = foundRatio >= 0.7 && orderRatio >= 0.85;
  return good
    ? { id: 'order', label: 'Reading order', status: 'pass', detail: 'Lines read top to bottom in the order you wrote them.' }
    : { id: 'order', label: 'Reading order', status: 'fail', detail: `Only ${Math.round(foundRatio * 100)}% of lines were found intact and ${Math.round(orderRatio * 100)}% in order. Columns or tables may be interleaving when a parser reads the PDF.` };
}

// text: extracted from the PDF. lines: what the document says it contains. record: the
// candidate's own words, so a missing keyword is offered only when it is already true.
export function checkResumeText(text, { profile = {}, lines = [], posting = '', record = '' } = {}) {
  const body = String(text ?? ''), keywords = { covered: [], available: [], missing: [] };
  const checks = [squash(body) ? { id: 'text', label: 'Text layer', status: 'pass', detail: 'The PDF contains selectable text.' } : { id: 'text', label: 'Text layer', status: 'fail', detail: 'The PDF has no readable text. A tracking system would see an empty resume.' },
    contactCheck(body, profile), garbledCheck(body), orderCheck(body, lines)];
  for (const term of extractKeywords(posting)) (hasTerm(body, term) ? keywords.covered : hasTerm(record, term) ? keywords.available : keywords.missing).push(term);
  return { ok: !checks.some(c => c.status === 'fail'), checks, keywords };
}
