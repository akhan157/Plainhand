// Turns the text of a resume into roles and lines, on this computer, without a model.
// It reads structure only: every line it returns is copied from the text, never reworded.
import { comparable, normalizeText } from '../text.mjs';

const SECTIONS = [
  ['summary', /^(?:professional |career |executive )?(?:summary|profile|objective|about(?: me)?)$/],
  ['work', /^(?:(?:work|professional|relevant|selected|other|additional)\s+)*(?:experience|employment)(?: history)?$|^(?:work|career|employment|professional) history$/],
  ['education', /^education(?:(?: and| &) (?:training|certifications?))?$|^academic background$/],
  ['project', /^(?:(?:personal|selected|key|side|technical|academic) )?projects$/],
  ['volunteer', /^(?:volunteer(?:ing)?(?: work| experience)?|community(?: service| involvement)?|leadership(?: experience| and activities)?|activities)$/],
  ['skill', /^(?:(?:technical|core|key|relevant) )?(?:skills|competencies|technologies|tools)(?:(?: and| &) (?:tools|interests|technologies|languages))?$|^languages$/],
  ['credential', /^(?:(?:professional )?(?:certifications?|licen[cs]es?)(?:(?: and| &) (?:certifications?|licen[cs]es?|training))?|awards|honou?rs|publications|awards (?:and|&) honou?rs|honou?rs (?:and|&) awards)$/],
  ['other', /^(?:interests|hobbies|references|personal (?:details|information)|contact(?: details| information)?)$/],
];
const BULLET = /^\s*(?:[•▪◦‣●■○∙·]|[-*–—](?=\s))\s*/;
const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const POINT = `(?:(?:${MONTH}|spring|summer|fall|autumn|winter)\\s*,?\\s+(?:19|20)\\d{2}|\\d{1,2}/(?:19|20)\\d{2}|(?:19|20)\\d{2})`;
const RANGE = new RegExp(`\\(?\\b(?:(?:expected|graduated)\\s+)?${POINT}(?:\\s*(?:-|–|—|to|until)\\s*(?:${POINT}|present|current|now|today))?\\)?\\s*$`, 'i');
const LOCATION = /^(?:[\p{L} .'’-]+,\s*(?:\p{Lu}{2}|[\p{L} ]{4,})|remote|hybrid)(?:\s*\((?:remote|hybrid)\))?$/iu;
const TITLE_WORD = /\b(?:engineer|developer|manager|director|analyst|assistant|associate|coordinator|specialist|consultant|lead|designer|architect|administrator|technician|officer|intern|clerk|representative|supervisor|teacher|nurse|scientist|researcher|editor|writer|accountant|executive|president|founder|owner|operator|tutor|driver|cashier|server|barista|recruiter|planner|buyer|controller|head|chief|fellow|volunteer|mentor|instructor|advisor|agent|producer|strategist|programmer)\b/i;

export const sectionOf = line => {
  const text = normalizeText(line).replace(/[:.]+$/, '').toLowerCase();
  if (!text || text.length > 48 || BULLET.test(line)) return null;
  return SECTIONS.find(([, rx]) => rx.test(text))?.[0] || null;
};
const splitDates = line => {
  const m = line.match(RANGE);
  return m ? { rest: line.slice(0, m.index).replace(/[\s|,(–—-]+$/, '').trim(), dates: m[0].replace(/^[\s(]+|[\s)]+$/g, '') } : { rest: line.trim(), dates: '' };
};
const cells = line => line.split(/\s{3,}|\t+|\s+\|\s+/).map(c => c.trim()).filter(Boolean);

// "Senior Analyst, Example Co" over "Austin, TX    2021 - Present", in any order people use.
function headingOf(lines, kind) {
  const role = { title: '', org: '', location: '', dates: '' };
  const parts = [];
  for (const line of lines) for (const cell of cells(line)) {
    const { rest, dates } = splitDates(cell);
    if (dates && !role.dates) role.dates = dates; else if (dates) { parts.push(cell); continue; }
    if (rest) parts.push(rest);
  }
  const names = [];
  for (const part of parts) {
    if (!role.location && names.length && LOCATION.test(part)) { role.location = part; continue; }
    names.push(part);
  }
  if (names.length === 1) {
    const m = names[0].match(/^(.+?)(?:\s+(?:at|@)\s+|\s+[–—-]\s+|,\s+)(.+)$/);
    if (m && kind !== 'project') names.splice(0, 1, m[1], m[2]);
  }
  let [first = '', second = '', ...more] = names;
  if (kind === 'education' || kind === 'project') { role.org = first; role.title = second; }
  else if (second && TITLE_WORD.test(second) && !TITLE_WORD.test(first)) { role.org = first; role.title = second; }
  else if (!second && !TITLE_WORD.test(first)) role.org = first;
  else { role.title = first; role.org = second; }
  if (kind === 'education' && role.title && /\b(?:university|college|school|institute|academy)\b/i.test(role.title) && !/\b(?:university|college|school|institute|academy)\b/i.test(role.org)) [role.org, role.title] = [role.title, role.org];
  if (role.org && !role.location) {
    const m = role.org.match(/^(.+?),\s+([\p{L} .'’-]+,\s*\p{Lu}{2}|remote)$/iu);
    if (m) { role.org = m[1]; role.location = m[2]; }
  }
  if (more.length) role.title = [role.title, ...more].filter(Boolean).join(', ');
  return role;
}

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u, PHONE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]?\d{3,4}[\s.-]?\d{3,4}/;
const LINK = /(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|me|co|app|ai|edu|info|design|page|tech)(?:\/[^\s|,;•·]*)?/gi;
export function contactOf(lines) {
  const contact = { name: '', email: '', phone: '', location: '', links: [] };
  const text = lines.join('\n');
  contact.email = text.match(EMAIL)?.[0] || '';
  contact.phone = text.replace(EMAIL, ' ').match(PHONE)?.[0].trim() || '';
  contact.links = [...new Set((text.replaceAll(new RegExp(EMAIL, 'gu'), ' ').match(LINK) || []).map(l => l.replace(/[.,)]+$/, '')))].slice(0, 6);
  const first = lines.find(l => l.trim())?.trim() || '';
  const name = cells(first)[0] || '';
  if (name.length <= 60 && !/[@\d]/.test(name) && !sectionOf(name) && name.split(/\s+/).length <= 6) contact.name = name;
  for (const line of lines) for (const part of line.split(/\s{3,}|\s*[|•·◦]\s*/).map(p => p.trim())) if (!contact.location && part !== contact.name && /,/.test(part) && LOCATION.test(part)) contact.location = part;
  return contact;
}

export function parseResume(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/^#{1,6}\s+/, '').replace(/\*\*(.+?)\*\*/g, '$1').trimEnd());
  const starts = lines.findIndex(l => sectionOf(l));
  const contact = contactOf(starts < 0 ? lines.slice(0, 6) : lines.slice(0, starts));
  const roles = [], facts = [];
  if (starts > 0) {
    // A paragraph above the first heading is a summary, unless it is the contact block.
    const intro = lines.slice(1, starts).filter(l => l.trim().split(/\s+/).length >= 12 && !EMAIL.test(l));
    if (intro.length) facts.push({ kind: 'summary', text: intro.join(' ').trim() });
  }
  let at = Math.max(0, starts);
  while (at < lines.length) {
    const section = sectionOf(lines[at]);
    if (!section) { at++; continue; }
    const title = lines[at].trim();
    let end = at + 1;
    while (end < lines.length && !sectionOf(lines[end])) end++;
    const body = lines.slice(at + 1, end);
    if (['work', 'project', 'education', 'volunteer'].includes(section)) readRoles(section, body, roles, facts);
    else if (section === 'skill') readSkills(body, facts, /^languages$/i.test(title) ? 'Languages' : null);
    else if (section === 'summary') { const text = joinWrapped(body).join(' ').trim(); if (text) facts.push({ kind: 'summary', text }); }
    else if (section === 'credential') for (const line of joinWrapped(body)) facts.push({ kind: 'credential', text: line });
    at = end;
  }
  return { contact, roles, facts: facts.filter(f => f.text && comparable(f.text)) };
}

function joinWrapped(body) {
  const out = [];
  for (const raw of body) {
    const line = raw.trim();
    if (!line) continue;
    if (BULLET.test(raw) || !out.length || !/^[\p{Ll}(&]/u.test(line)) out.push(line.replace(BULLET, '')); else out[out.length - 1] += ` ${line}`;
  }
  return out;
}
function readSkills(body, facts, group) {
  for (const line of joinWrapped(body)) {
    const m = line.match(/^([\p{L}\p{N} &/+-]{2,40}):\s*(.+)$/u);
    facts.push({ kind: 'skill', text: m ? m[2] : line, group: m ? m[1].trim() : group });
  }
}
function readRoles(kind, body, roles, facts) {
  let heading = [], role = null, last = null;
  const open = () => { if (!heading.length) return; role = { key: `r${roles.length}`, kind, ...headingOf(heading, kind) }; roles.push(role); heading = []; last = null; };
  const startsRole = (line, next) => RANGE.test(line) || /\s{3,}/.test(line.trim()) || (next !== undefined && !BULLET.test(next) && RANGE.test(next));
  for (let i = 0; i < body.length; i++) {
    const raw = body[i], line = raw.trim();
    if (!line) { if (heading.length && BULLET.test(body.slice(i + 1).find(l => l.trim()) || '')) open(); else if (last) last.closed = true; continue; }
    if (BULLET.test(raw)) { open(); last = { kind: 'bullet', text: line.replace(BULLET, ''), roleKey: role?.key || null }; facts.push(last); continue; }
    const next = body.slice(i + 1).find(l => l.trim());
    if (last && !last.closed && !startsRole(line, next)) {
      // The rest of a bullet that wrapped onto this line.
      if (!/[.!?]$/.test(last.text) || /^\p{Ll}/u.test(line)) { last.text = `${last.text}${/-$/.test(last.text) ? '' : ' '}${line}`; continue; }
    }
    // A long unbulleted sentence under a heading is a line of that role.
    if (!last && heading.length && line.split(/\s+/).length >= 9 && !RANGE.test(line)) { open(); last = { kind: 'bullet', text: line, roleKey: role.key }; facts.push(last); continue; }
    if (heading.length >= 2 && (RANGE.test(line) || RANGE.test(heading.join(' ')) && heading.length >= 3)) open();
    else if (heading.length && kind !== 'work' && RANGE.test(heading.at(-1)) && RANGE.test(line)) open();
    last = null; heading.push(raw);
  }
  open();
  for (const fact of facts) delete fact.closed;
}
