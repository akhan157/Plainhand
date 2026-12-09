// Contact details read from the top of an imported resume, so profile setup does
// not make the candidate retype what the file already says. Deterministic only:
// regexes for email, phone and links, the first line for a name, and a "City, ST"
// segment for the location. Nothing is guessed, and a field the candidate already
// filled is never touched. The candidate still reviews and saves.

const HEADER_LINES = 15;
// Two-letter regions that follow a city: US states, Canadian provinces, Australian states.
const REGIONS = new Set(('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR '
  + 'ON QC BC AB MB SK NS NB NL PE YT NU NSW VIC QLD TAS ACT NT').split(' '));
const COUNTRIES = new Set(('afghanistan argentina australia austria bangladesh belgium brazil bulgaria canada chile china colombia croatia cyprus czechia denmark egypt estonia ethiopia finland france germany ghana greece hungary iceland india indonesia ireland israel italy japan jordan kenya korea kuwait latvia lebanon lithuania luxembourg malaysia malta mexico morocco nepal netherlands "new zealand" nigeria norway oman pakistan peru philippines poland portugal qatar romania russia "saudi arabia" serbia singapore slovakia slovenia "south africa" "south korea" spain "sri lanka" sweden switzerland taiwan thailand turkey türkiye ukraine "united arab emirates" uae "united kingdom" uk england scotland wales "united states" usa "united states of america" vietnam zimbabwe').match(/"[^"]+"|\S+/g).map(word => word.replace(/"/g, '').toLowerCase()));
// A line that only titles the document, or labels the block that follows, is never the name.
const NOT_A_NAME = /^(?:resume|résumé|curriculum vitae|curriculum vitæ|cv|c\.v\.|bio-?data|contact|profile|summary|objective|experience|education|skills|address|personal (?:details|information|data|profile)|(?:my )?(?:resume|cv))$/i;
const TITLE_LINE = /^(?:resume|résumé|curriculum vitae|curriculum vitæ|cv|c\.v\.|bio-?data)(?:\s+of)?$/i;

const SECTION = /^(?:(?:professional |work |relevant |technical |core |key )?(?:experience|skills|summary|profile|objective|education|employment|projects|certifications|licenses|publications|research|volunteer(?: work| experience)?|employment history|work history|awards|references|about me)|career (?:objective|summary|profile)|academic (?:qualifications|background|profile)|professional (?:summary|profile)|declaration)$/i;
const EMAIL =/[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
// A US-style number, or an international one: "+91 98765 43210", "+44 (0)20 7946 0958",
// "+49 30 901820", "+61 4xx xxx xxx", or a number set after a label ("Mobile: 07700 900123").
const PHONE = /(?<![\w@.-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-]?)\d{3}[\s.-]?\d{4}(?![\d-])/;
const PHONE_INTL = /(?<![\w@.-])\+\d{1,3}[\s.-]?(?:\(0?\d{1,4}\)[\s.-]?)?\d(?:[\s.-]?\d){6,12}(?![\d-])/;
const PHONE_LABELLED = /(?:\b(?:mobile|mob|phone|ph|tel|telephone|cell|contact(?: no\.?| number)?|whats ?app)\b\.?\s*(?:no\.?|number)?\s*[:\-–]?\s*)(\+?\(?\d[\d\s().-]{6,18}\d)(?![\d-])/i;
const digitCount = value => (String(value).match(/\d/g) || []).length;
const URLS = /(?:https?:\/\/|www\.)[^\s<>()|,;]+|(?<![\w@.\/-])(?:[a-z0-9-]+\.)?(?:linkedin\.com|github\.com|gitlab\.com|behance\.net|dribbble\.com|medium\.com)\/[^\s<>()|,;]+|(?<![\w@.\/-])(?:[a-z0-9-]+\.)+(?:dev|io|me|app|design|studio|xyz|ai|page|site|online|com|net|org|co)\/[^\s<>()|,;]+/gi;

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

const POSTAL = /\s+(?:\d{4,6}(?:-\d{4})?|[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})$/;
const STREETISH = /\d|\b(?:flat|apt|apartment|suite|ste|floor|road|rd|street|st|avenue|ave|lane|ln|cross|main|block|sector|phase|colony|residency|apartments?|building|bldg|house|plot|po box)\b/i;
const placeWords = '\\p{Lu}[\\p{L}.\'’-]*(?:\\s+\\p{Lu}[\\p{L}.\'’-]*){0,3}';
const asPlace = part => String(part ?? '').replace(POSTAL, '').replace(/^(?:\d{4,6}|[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\s+(?=\p{L})/u, '').trim();

// "City, ST" (US, Canada, Australia), "City, Country", or an address that ends in a
// region and country ("…, Bengaluru 560038, Karnataka, India" is "Bengaluru, Karnataka, India").
function locationFrom(lines) {
  for (const line of lines) {
    for (const part of segments(line)) {
      const match = part.match(new RegExp(`^(${placeWords}),\\s*([A-Z]{2,3})(?:\\s+(?:\\d{5}(?:-\\d{4})?|[A-Z]\\d[A-Z]\\s*\\d[A-Z]\\d|\\d{4}))?$`, 'u'));
      if (match && REGIONS.has(match[2])) return `${match[1]}, ${match[2]}`;
      // Everything between the commas, with postal codes dropped from each piece.
      const raw = part.split(/\s*,\s*/).filter(Boolean);
      const pieces = raw.map(asPlace).filter(Boolean);
      if (pieces.length < 2 || pieces.length !== raw.length) continue;
      const country = pieces.at(-1);
      if (!COUNTRIES.has(country.toLowerCase())) continue;
      const rest = pieces.slice(0, -1);
      // A piece that carried a postal code is the city ("Bengaluru 560038", "75002 Paris").
      const postalAt = raw.slice(0, -1).findIndex((value, i) => value !== rest[i]);
      let city, region = '';
      if (postalAt >= 0) { city = rest[postalAt]; region = rest.slice(postalAt + 1).find(piece => !STREETISH.test(piece)) || ''; }
      else {
        const names = rest.filter(piece => !STREETISH.test(piece));
        if (!names.length) continue;
        [city, region] = names.length >= 2 ? [names.at(-2), names.at(-1)] : [names[0], ''];
      }
      if (!city || STREETISH.test(city) || city.length > 40) continue;
      return [city, region, country].filter(Boolean).join(', ');
    }
  }
  return '';
}

function phoneFrom(header) {
  const text = header.join('\n');
  const plain = (text.match(PHONE) || [''])[0].trim();
  if (plain) return plain;
  const international = (text.match(PHONE_INTL) || [''])[0].trim();
  if (international && digitCount(international) >= 8 && digitCount(international) <= 15) return international;
  const labelled = text.match(PHONE_LABELLED)?.[1]?.trim().replace(/[\s.-]+$/, '');
  return labelled && digitCount(labelled) >= 8 && digitCount(labelled) <= 15 ? labelled : '';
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

// The name is the first line that is not a document title ("Curriculum Vitae", "Resume")
// or a bare label, read among the first few lines.
function nameFromTop(lines) {
  for (const line of lines.slice(0, 6)) {
    const first = segments(line)[0] || '';
    if (TITLE_LINE.test(first) || /^(?:resume|curriculum vitae|cv)\s*[:\-–—]/i.test(first) || !/\p{L}/u.test(first)) continue;
    return nameFrom(line);
  }
  return '';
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
    name: nameFromTop(lines),
    email,
    phone: phoneFrom(header),
    location: locationFrom(header),
    links: linksFrom(header, email),
  };
}

// What an import did to the contact fields, in plain words, so the message never claims
// more than happened: which were filled from the file, which the person had already typed,
// and which are still empty and need typing.
const FIELD_NAMES = { name: 'your name', email: 'your email', phone: 'your phone number', location: 'your location', links: 'your links' };
const JOIN = list => list.length <= 1 ? (list[0] || '') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
export function contactReport(before, after) {
  const empty = value => !clean(value);
  const keys = Object.keys(FIELD_NAMES);
  const filled = keys.filter(key => empty(before?.[key]) && !empty(after?.[key]));
  const missing = ['name', 'email', 'phone', 'location'].filter(key => empty(after?.[key]));
  const sentences = [];
  if (filled.length) sentences.push(`I filled in ${JOIN(filled.map(key => FIELD_NAMES[key]))}.`);
  if (missing.length) sentences.push(`I could not find ${JOIN(missing.map(key => FIELD_NAMES[key]))} in the file. Please type ${missing.length === 1 ? 'it' : 'them'} in above.`);
  return { filled, missing, text: sentences.join(' ') };
}

// The profile values with only the empty contact fields filled from the resume text.
// Anything the candidate typed, even one character, stays exactly as typed.
export function fillEmptyContact(values, text) {
  const found = contactFromResume(text);
  const next = { ...values };
  for (const key of Object.keys(found)) if (found[key] && !clean(next[key])) next[key] = found[key];
  return next;
}
