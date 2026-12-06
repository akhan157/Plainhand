// Contact details read from the top of an imported resume, so profile setup does
// not make the candidate retype what the file already says. Deterministic only:
// regexes for email, phone and links, the first line for a name, and a "City, ST"
// segment for the location. Nothing is guessed, and a field the candidate already
// filled is never touched. The candidate still reviews and saves.

const HEADER_LINES = 15;
const US_STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR'.split(' '));
const NOT_A_NAME = /^(?:resume|résumé|curriculum vitae|cv|contact|profile|summary|objective|experience|education|skills|address)$/i;

const SECTION = /^(?:(?:professional |work |relevant |technical |core )?(?:experience|skills|summary|profile|objective|education|employment|projects|certifications|licenses|publications|research|volunteer(?: work| experience)?|employment history|work history|awards|references|about me))$/i;
const EMAIL =/[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
const PHONE = /(?<![\w@.-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-]?)\d{3}[\s.-]?\d{4}(?![\d-])/;
const URLS = /(?:https?:\/\/|www\.)[^\s<>()|,;]+|(?<![\w@.\/-])(?:[a-z0-9-]+\.)?(?:linkedin\.com|github\.com|gitlab\.com|behance\.net|dribbble\.com|medium\.com)\/[^\s<>()|,;]+/gi;

const clean = value => String(value ?? '').replace(/[​﻿]/g, '').trim();
const segments = line => line.split(/\s*[|•·●▪◦]\s*|\t+|\s{3,}/).map(part => part.replace(/^[\s#*_>-]+|[\s*_]+$/g, '')).filter(Boolean);

const NAME_PARTICLES = /^(?:de|del|della|da|di|van|von|der|den|la|le|bin|al|el)$/i;
const NAME_NUMERAL = /^(?:II|III|IV|VI|VII|VIII)$/;
// A resume that sets the name in capitals ("DANA WHITFIELD") imports as a name, not a
// shout. Only an all-caps name changes; "Dana McDonald" and "DeShawn Wright" stay as typed.
// Each piece after a hyphen or apostrophe is capitalised ("O'NEIL" -> "O'Neil",
// "SMITH-JONES" -> "Smith-Jones"), "Mc" keeps its second capital ("MCDONALD" -> "McDonald"),
// particles stay lower case, and initials and numerals stay as they are.
export function titleCaseName(name) {
  const value = String(name ?? '').trim();
  if (!value || value !== value.toUpperCase() || value === value.toLowerCase()) return value;
  return value.split(/\s+/).map((word, index) => {
    if (NAME_NUMERAL.test(word)) return word;
    if (index > 0 && NAME_PARTICLES.test(word)) return word.toLowerCase();
    return word.split(/([-'’])/).map(piece => {
      if (!/\p{L}/u.test(piece) || /^[-'’]$/.test(piece)) return piece;
      const lower = piece.toLowerCase();
      const cased = lower.charAt(0).toUpperCase() + lower.slice(1);
      return /^Mc[a-z]{3,}/.test(cased) ? 'Mc' + cased.charAt(2).toUpperCase() + cased.slice(3) : cased;
    }).join('');
  }).join(' ');
}

function nameFrom(line) {
  const candidate = segments(line)[0] || '';
  if (!candidate || candidate.length > 60 || /[\d@:/\\,]/.test(candidate) || NOT_A_NAME.test(candidate)) return '';
  const words = candidate.split(/\s+/);
  if (words.length < 2 || words.length > 4) return '';
  // Each word starts with a capital letter (initials such as "J." and particles like
  // "de" or "van" in the middle are fine); a sentence or a section title is not.
  const particle = /^(?:de|del|da|di|van|von|der|den|la|le|bin|al|el|st\.?)$/i;
  const ok = words.every((word, index) => /^\p{Lu}[\p{L}.'’-]*$/u.test(word) || (index > 0 && index < words.length - 1 && particle.test(word)));
  return ok ? titleCaseName(candidate) : '';
}

function locationFrom(lines) {
  for (const line of lines) {
    for (const part of segments(line)) {
      const match = part.match(/^(\p{Lu}[\p{L}.'’-]*(?:\s+\p{Lu}[\p{L}.'’-]*){0,3}),\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?$/u);
      if (match && US_STATES.has(match[2])) return `${match[1]}, ${match[2]}`;
    }
  }
  return '';
}

function linksFrom(lines, email) {
  const found = [];
  for (const line of lines) {
    for (const raw of line.match(URLS) || []) {
      const url = raw.replace(/[.,;:)\]]+$/, '');
      if (email && email.toLowerCase().includes(url.toLowerCase())) continue;
      if (!found.some(item => item.toLowerCase().replace(/^https?:\/\/(?:www\.)?/, '') === url.toLowerCase().replace(/^https?:\/\/(?:www\.)?/, ''))) found.push(url);
    }
  }
  return found.slice(0, 5).join(', ');
}

// The contact details the resume text states, '' for any it does not.
export function contactFromResume(text) {
  const all = String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map(clean);
  const lines = all.filter(Boolean);
  // The header is the lines above the first section title (capped), so a link or a
  // reference's phone number further down is never taken as the candidate's own.
  const sectionAt = lines.findIndex((line, index) => index > 0 && SECTION.test(line.replace(/^[\s#*_]+|[\s*_:]+$/g, '')));
  const header = lines.slice(0, sectionAt > 0 ? Math.min(sectionAt, HEADER_LINES) : HEADER_LINES);
  // The header's email first; a reference's address further down is never the candidate's.
  const email = (header.join('\n').match(EMAIL) || [''])[0];
  return {
    name: lines.length ? nameFrom(lines[0]) : '',
    email,
    phone: (header.join('\n').match(PHONE) || [''])[0].trim(),
    location: locationFrom(header),
    links: linksFrom(header, email),
  };
}

// The profile values with only the empty contact fields filled from the resume text.
// Anything the candidate typed, even one character, stays exactly as typed.
export function fillEmptyContact(values, text) {
  const found = contactFromResume(text);
  const next = { ...values };
  for (const key of Object.keys(found)) if (found[key] && !clean(next[key])) next[key] = found[key];
  return next;
}
