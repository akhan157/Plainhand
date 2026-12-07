// Matching an answer to the option a portal lists for it, when the two name the same
// thing differently: "United States" and "US", "University of Wisconsin-Milwaukee, 2017"
// and "University of Wisconsin - Milwaukee", "UWM". Every function returns the index of
// the one option that is this answer, or -1 to leave the field for the candidate: an
// ambiguous answer is never guessed.

// ISO 3166 alpha-2 code → every spelling a portal or a person uses.
const COUNTRIES = {
  US: ['united states', 'united states of america', 'usa', 'u s', 'u s a', 'us', 'america', 'the united states'],
  GB: ['united kingdom', 'uk', 'u k', 'great britain', 'gb', 'gbr', 'britain', 'england', 'the united kingdom'],
  CA: ['canada', 'ca', 'can'], AU: ['australia', 'au', 'aus'], NZ: ['new zealand', 'nz', 'nzl'],
  IE: ['ireland', 'ie', 'irl', 'republic of ireland'], DE: ['germany', 'de', 'deu', 'deutschland'],
  FR: ['france', 'fr', 'fra'], ES: ['spain', 'es', 'esp'], IT: ['italy', 'it', 'ita'], PT: ['portugal', 'pt', 'prt'],
  NL: ['netherlands', 'the netherlands', 'nl', 'nld', 'holland'], BE: ['belgium', 'be', 'bel'], LU: ['luxembourg', 'lu', 'lux'],
  CH: ['switzerland', 'ch', 'che'], AT: ['austria', 'at', 'aut'], SE: ['sweden', 'se', 'swe'], NO: ['norway', 'no', 'nor'],
  DK: ['denmark', 'dk', 'dnk'], FI: ['finland', 'fi', 'fin'], PL: ['poland', 'pl', 'pol'], RO: ['romania', 'ro', 'rou'],
  CZ: ['czech republic', 'czechia', 'cz', 'cze'], UA: ['ukraine', 'ua', 'ukr'], TR: ['turkey', 'turkiye', 'tr', 'tur'],
  IL: ['israel', 'il', 'isr'], AE: ['united arab emirates', 'uae', 'u a e', 'ae', 'are'], SA: ['saudi arabia', 'sa', 'sau'],
  EG: ['egypt', 'eg', 'egy'], ZA: ['south africa', 'za', 'zaf'], NG: ['nigeria', 'ng', 'nga'], KE: ['kenya', 'ke', 'ken'],
  IN: ['india', 'in', 'ind'], PK: ['pakistan', 'pk', 'pak'], BD: ['bangladesh', 'bd', 'bgd'], ID: ['indonesia', 'id', 'idn'],
  MY: ['malaysia', 'my', 'mys'], SG: ['singapore', 'sg', 'sgp'], TH: ['thailand', 'th', 'tha'], VN: ['vietnam', 'viet nam', 'vn', 'vnm'],
  PH: ['philippines', 'the philippines', 'ph', 'phl'], JP: ['japan', 'jp', 'jpn'], KR: ['south korea', 'korea', 'republic of korea', 'kr', 'kor'],
  CN: ['china', 'cn', 'chn', 'people s republic of china'], TW: ['taiwan', 'tw', 'twn'], HK: ['hong kong', 'hk', 'hkg'],
  MX: ['mexico', 'mx', 'mex'], BR: ['brazil', 'br', 'bra', 'brasil'], AR: ['argentina', 'ar', 'arg'], CL: ['chile', 'cl', 'chl'],
  CO: ['colombia', 'co', 'col'], RU: ['russia', 'russian federation', 'ru', 'rus'],
};
const COUNTRY_OF = new Map();
for (const [code, names] of Object.entries(COUNTRIES)) for (const name of names) if (!COUNTRY_OF.has(name)) COUNTRY_OF.set(name, code);

// Lower-case words: no accents or punctuation, "&" as "and", "univ" as "university".
export function fold(text) {
  return String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}+]+/gu, ' ')
    .replace(/\buniv\b/g, 'university').replace(/\s+/g, ' ').trim();
}

// "United States +1" and "US (United States)" are the United States; "Canada" is CA.
// '' for a text that is not a country in the table.
export function countryCode(text) {
  const folded = fold(String(text ?? '').replace(/\([^)]*\)/g, ' ').replace(/\+\s*\d+/g, ' '));
  return COUNTRY_OF.get(folded) || '';
}

// Other ways a portal may list this country, to type into a search box: "US" for
// "United States". The two-letter code first, then the full name.
export function countryAliases(text) {
  const code = countryCode(text);
  return code ? [code, COUNTRIES[code][0]] : [];
}

// A country the answer names, in the option that lists it (US, USA, United States of America).
export function pickCountryOption(optionTexts, value) {
  const code = countryCode(value);
  if (!code) return -1;
  const codes = optionTexts.map(countryCode);
  // "No" is Norway's code too: a short answer is a country only in a list of countries.
  if (fold(value).length < 3 && codes.filter(Boolean).length < 3) return -1;
  const hits = codes.flatMap((found, index) => found === code ? [index] : []);
  return hits.length === 1 ? hits[0] : -1;
}

// Years, degrees and campus qualifiers a school answer can carry but a school list lacks:
// "University of Wisconsin-Milwaukee, 2017" → "University of Wisconsin-Milwaukee".
export function schoolName(value) {
  let text = String(value ?? '').replace(/\s+/g, ' ').trim();
  text = text.replace(/\((?:[^)]*\b(?:19|20)\d{2}\b[^)]*|class of[^)]*)\)/gi, ' ');
  text = text.replace(/[,;–—-]?\s*\b(?:class of\s*)?(?:19|20)\d{2}\b(?:\s*[-–]\s*(?:(?:19|20)\d{2}|present))?/gi, ' ');
  // "…, B.A. Communication" / "— Bachelor of Science": degree text after the name.
  text = text.replace(/\s*[,;–—|-]\s*(?:b\.?\s?[as]\.?(?:\s|$)|b\.?sc?\.?|m\.?\s?[as]\.?(?:\s|$)|m\.?b\.?a\.?|ph\.?d\.?|bachelor|master|associate|doctor|diploma|degree|major|minor|gpa)[\s\S]*$/i, '');
  // "B.A., Example State University": degree text before the name.
  text = text.replace(/^\s*(?:b\.?\s?[as]\.?|b\.?sc?\.?|m\.?\s?[as]\.?|m\.?b\.?a\.?|ph\.?d\.?|bachelor[^,;]*|master[^,;]*|associate[^,;]*)\s*[,;–—|-]\s*/i, '');
  return text.replace(/\s+/g, ' ').replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, '').trim();
}

// What to type into a search-as-you-type list, most specific first: the answer as given,
// the same with the page's "A - B" spacing, then the part before the campus dash or comma
// ("University of Wisconsin"), which lists "…- Milwaukee" however the dash is spaced.
// Initials people write for a school, to the name a list spells out.
const SCHOOL_ABBREVIATIONS = {
  uwm: 'University of Wisconsin - Milwaukee', uiuc: 'University of Illinois Urbana-Champaign', ucla: 'University of California, Los Angeles',
  ucsd: 'University of California, San Diego', ucb: 'University of California, Berkeley', nyu: 'New York University',
  usc: 'University of Southern California', mit: 'Massachusetts Institute of Technology', cmu: 'Carnegie Mellon University',
  umich: 'University of Michigan', psu: 'Pennsylvania State University', asu: 'Arizona State University', rpi: 'Rensselaer Polytechnic Institute',
  gatech: 'Georgia Institute of Technology', bu: 'Boston University', bc: 'Boston College',
};
export function searchQueries(value) {
  const entered = schoolName(value) || String(value ?? '').trim();
  const spelled = SCHOOL_ABBREVIATIONS[fold(entered).replace(/ /g, '')];
  const full = spelled || entered;
  const spaced = full.replace(/\s*[-–—]\s*/g, ' - ');
  const head = full.split(/\s*[-–—,]\s*/)[0].trim();
  return [...new Set([entered, full, spaced, head].filter(query => query.length >= 3))];
}

const STOP = new Set(['of', 'the', 'at', 'and', 'in', 'for', 'a', 'an']);
const words = text => fold(text).split(' ').filter(Boolean);
const significant = text => words(text).filter(word => !STOP.has(word));

// A school or other named option: the same words however the dashes, commas and spaces
// fall ("Wisconsin-Milwaukee" and "Wisconsin - Milwaukee"), or the initials of its
// significant words ("UWM" is University of Wisconsin - Milwaukee, "MIT" is Massachusetts
// Institute of Technology) when exactly one option has them.
export function pickNamedOption(optionTexts, value, { initials: allowInitials = false } = {}) {
  const want = fold(schoolName(value) || value);
  if (!want) return -1;
  const folded = optionTexts.map(fold);
  const same = folded.flatMap((text, index) => text === want ? [index] : []);
  if (same.length === 1) return same[0];
  if (same.length > 1) return -1;
  const spelled = SCHOOL_ABBREVIATIONS[want.replace(/ /g, '')];
  const compact = want.replace(/ /g, '');
  if (allowInitials && spelled) { const hit = pickNamedOption(optionTexts, spelled); if (hit >= 0) return hit; }
  // The list spells it as initials ("UWM") and the answer spells it out.
  if (allowInitials && want.includes(' ')) {
    const mine = significant(want).map(word => word[0]).join('');
    const hits = folded.flatMap((text, index) => text === mine ? [index] : []);
    if (hits.length === 1) return hits[0];
  }
  if (allowInitials && /^[a-z]{2,6}$/.test(compact) && !want.includes(' ')) {
    const initials = optionTexts.flatMap((text, index) => significant(text).map(word => word[0]).join('') === compact ? [index] : []);
    if (initials.length === 1) return initials[0];
  }
  // Every word of the answer, and only stop words besides, in one option.
  const need = significant(want);
  if (need.length >= 2) {
    const hits = folded.flatMap((text, index) => {
      const have = significant(text);
      return need.every(word => have.includes(word)) && have.length === need.length ? [index] : [];
    });
    if (hits.length === 1) return hits[0];
  }
  return -1;
}

// "B.A. Communication", "Bachelor of Arts" and "Bachelor's Degree" are a bachelor's degree.
export function degreeLevel(text) {
  const t = fold(text);
  if (/\b(?:ph d|phd|doctorate|doctoral|doctor of)\b/.test(t)) return 'doctorate';
  if (/\b(?:mba|master|masters|m s|ms|m a|ma|msc)\b/.test(t)) return 'master';
  if (/\b(?:bachelor|bachelors|b a|ba|b s|bs|bsc|b sc|undergraduate degree)\b/.test(t)) return 'bachelor';
  if (/\b(?:associate|associates|a a|aa|a s|as)\b/.test(t)) return 'associate';
  if (/\b(?:high school|ged|secondary)\b/.test(t)) return 'high-school';
  return '';
}
export function pickDegreeOption(optionTexts, value) {
  const level = degreeLevel(value);
  if (!level) return -1;
  const hits = optionTexts.flatMap((text, index) => degreeLevel(text) === level ? [index] : []);
  return hits.length === 1 ? hits[0] : -1;
}
