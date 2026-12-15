// What the master resume missed.
//
// The master resume is the complete record of what the candidate has done, so
// "did the draft keep everything?" is a question about the candidate's own
// resume and stories, not about wording. This module reads the roles,
// credentials, degrees and number-bearing results out of those sources with the
// same deterministic heading parser the scorer uses (parseDates), then asks
// whether each item appears in the master. A present item reports the master
// entry index it was found in; a missing item is named, so the profile can list
// it instead of silently losing it.
//
// Lexical and deterministic by design: no model decides coverage, so the same
// sources and master always produce the same answer. It is a completeness check,
// not a rewrite: a missing item is reported, never invented into the master.

import { parseDates } from './evaluation/roles.mjs';
import { cleanImportedText } from './web/ui/resume-clean.mjs';

const RESUME_SOURCE_IDS = new Set(['cv', 'structured-resume']);
const STORY_SOURCE_IDS = new Set(['interview', 'stories', 'narrative', 'proof-points', 'profile']);
const SEPARATOR = /\s+[—–]\s+|\s+-\s+/;
const GAP_HEADING = /^(?:career break|career gap|family care|parental leave|sabbatical|break|time off|gap)\b/i;
// A degree is named by its own words, never by a word that is also a job level or a
// US state. "Associate" is a degree only as "Associate of/in …" or "Associate's"
// ("Salesforce Certified Associate" is a certification), and a bare "MA", "MS" or "BA"
// only when a field follows ("MS in Statistics"), so "Boston, MA" and "MS Office" are not.
const DEGREE_WORDS_RE = /\b(?:bachelor(?:'s|’s|s)?|master(?:'s|’s|s)\b|master\s+(?:of|in)\b|master(?:'s|’s)?\s+degree|mba|ph\.?d|doctor(?:al|ate)?|associate(?:'s|’s)\s|associate(?:'s|’s|s)?\s+(?:of|in|degree)\b|degree)\b/i;
const DEGREE_ABBREVIATION = /(?<![\w.])(?:B\.S\.|M\.S\.|B\.A\.|M\.A\.|A\.A\.S\.|A\.A\.|A\.S\.|B\.B\.A\.|M\.B\.A\.|B\.Sc\.|M\.Sc\.|B\.Eng\.|M\.Eng\.|B\.E\.|M\.E\.|B\.Tech\.?|M\.Tech\.?|B\.Com\.?|M\.Com\.?|B\.F\.A\.|M\.F\.A\.|B\.S\.N\.|B\.S\.E\.|B\.S\.W\.|M\.S\.W\.|M\.P\.H\.|M\.Ed\.|Ed\.D\.|LL\.B\.|LL\.M\.|B\.Arch\.|M\.Arch\.|B\.Des\.|(?:BS|MS|BA|MA|BSc|MSc)(?=\s+(?:in|of)\b)|(?:BBA|BEng|MEng|BTech|MTech|BCom|BFA|MFA|BSN|MEd|LLB|LLM|BArch|MArch|MPH|MSW)(?![\w]))/;
const DEGREE = { test: text => DEGREE_WORDS_RE.test(String(text ?? '')) || DEGREE_ABBREVIATION.test(String(text ?? '')) };
const CREDENTIAL_HINT = /\b(?:certif\w*|licen[cs]\w*|chartered|six sigma|green belt|accreditation)\b/i;
const CREDENTIAL_SIGNAL = /\b(?:certif\w*|licen[cs]\w*|accreditation)\b/gi;
const CREDENTIAL_TITLE = /\b(?:six sigma|green belt|black belt|chartered)\b/i;
const NOT_AN_ISSUER = new Set(['i', 'my', 'the', 'a', 'an', 'his', 'her', 'their', 'our', 'your', 'this', 'that', 'these', 'those', 'new', 'no', 'any', 'some', 'its', 'and', 'or', 'with', 'for', 'of', 'in', 'a', 'also', 'finished']);
const MONTH_NAMES = /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i;
const DEGREE_WORDS = new Set(['bachelor', 'bachelors', 'master', 'masters', 'doctoral', 'doctor', 'doctorate', 'associate', 'associates', 'philosophy', 'degree', 'major', 'minor']);
const CREDENTIAL_GENERIC = new Set(['certified', 'certification', 'certifications', 'certificate', 'licence', 'licenses', 'license', 'licensed', 'active', 'since', 'earned', 'completed', 'professional', 'the', 'and', 'of', 'in', 'for', 'with', 'year', 'years', 'credential', 'credentials']);
// Contact data is never an accomplishment, even when it carries digits.
const CONTACT = /@|https?:\/\/|\+?\d[\d\s().-]{7,}\d/;
// A bare four-digit year is a date, not a result; "2018 to 2019" alone is not a
// number-bearing result a master must repeat.
const YEAR_ONLY = /^(?:19|20)\d{2}$/;

const clean = value => String(value ?? '').trim();
// Unicode-aware: a Japanese or accented employer name normalizes to itself, not to nothing.
const normalize = value => clean(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
const normalizedLine = value => normalize(value).replace(/\s+/g, ' ');

// Content words: long enough to carry meaning, or a number. Shared with the
// existing lexical coverage check, so the two views agree about what a phrase
// is about.
// Numbers and arrows are normalised so a result reworded as "GRR 88→94" still matches
// "from 88% to 94%": an arrow reads as "to", "%" and "$" do not separate a number from
// its twin, and a fiscal year ("FY23", "FY2023") is one token.
const ARROW = /\s*(?:→|➔|➜|⇒|->|=>)\s*/g;
const FISCAL_YEAR = /\bfy\s?'?(?:20)?(\d{2})\b/gi;
const contentWords = text => (String(text || '').toLowerCase().replace(ARROW, ' to ').replace(FISCAL_YEAR, 'fy$1').match(/[a-z0-9%$&+#.]+/g) || [])
  .map(w => w.replace(/[%$]/g, '').replace(/^\.+|\.+$/g, '')).filter(w => w.length >= 4 || /\d/.test(w));

// Identity words for credentials and degrees: short acronyms and field names
// count, generic credential words and years do not.
function identityTokens(text) {
  return (String(text || '').match(/[A-Za-z][A-Za-z0-9&+#.-]*|\d[\d,]*/g) || [])
    .map(token => token.toLowerCase().replace(/^[.-]+|[.,]+$/g, ''))
    .filter(token => token && token.length >= 2 && !CREDENTIAL_GENERIC.has(token) && !YEAR_ONLY.test(token));
}
const acronymsOf = text => [...new Set([...String(text || '').matchAll(/\b([A-Z]{2,6})\b/g)].map(match => match[1].toLowerCase()))];

// A fiscal-year tag is a date like any other year, not a result the master must repeat.
const withoutFiscalYears = text => String(text || '').replace(FISCAL_YEAR, ' ');
function numbersOf(text) {
  return (withoutFiscalYears(text).match(/\d[\d,]*(?:\.\d+)?/g) || [])
    .map(token => token.replace(/,/g, '').replace(/\.$/, ''))
    .filter(token => !YEAR_ONLY.test(token));
}
const allNumbers = text => new Set((String(text || '').match(/\d[\d,]*(?:\.\d+)?/g) || []).map(token => token.replace(/,/g, '').replace(/\.$/, '')));
const isNumberBearing = text => !CONTACT.test(text) && numbersOf(text).length > 0;

// A line that is only a section label ("Experience", "## Certifications:").
// Japanese, Chinese and Korean resumes head their sections in their own script (職歴, 職務経歴,
// 工作经历, 工作经验, 경력; 学歴, 教育背景, 학력). French and Spanish resumes use Expérience
// (professionnelle) and Experiencia (laboral / profesional).
const SECTION_EXPERIENCE = /^(?:(?:professional |work |relevant |career |employment )?experience|exp[ée]rience(?: professionnelle)?|experiencia(?: laboral| profesional)?|employment(?: history| record)?|work history|career history|professional history|positions held|職歴|職務経歴|職務経歴書|工作经历|工作經歷|工作经验|工作經驗|경력|경력 사항|경력사항)$/u;
const SECTION_EDUCATION = /^(?:学歴|教育背景|教育经历|教育經歷|학력|education|training|education (?:&|and) training|academic (?:qualifications?|background|profile|record)|educational (?:qualifications?|background)|qualifications|education (?:&|and) (?:licen[cs]es?|certifications?|credentials)|education,? (?:certifications?|licen[cs]es?) (?:&|and) [a-z ]+)$/;
const SECTION_CREDENTIALS = /^(?:certifications?|licen[cs]e?s?|licenses? (?:&|and) certifications?|certifications? (?:&|and) licen[cs]es?|certificates?|credentials?|professional (?:certifications?|licen[cs]es?))$/;
// Sections whose lines are results, not roles or degrees: a publications or patents list, awards,
// teaching and service, activities, projects. Their lines can state numbers a master must keep.
const SECTION_OTHER = /^(?:(?:selected|recent|key|peer[- ]reviewed|journal|conference|refereed|representative)\s+)?(?:publications?|papers?|patents?|presentations?|talks|grants?|(?:awards?|honou?rs?)(?:\s*(?:,|and|&)\s*[a-z]+(?:\s+[a-z]+)?)?|(?:selected |academic |personal |side |relevant )?projects?|project experience|volunteer(?:ing)?(?: work| experience)?|leadership(?: experience)?|activities(?:\s*(?:,|and|&)\s*[a-z -]+)?|extracurricular(?: activities)?|teaching(?:\s*(?:,|and|&)?\s*[a-z ,&-]+)?|service|research(?: experience)?|(?:relevant )?coursework)$/;
const SECTION_SKIP = /^(?:summary|profile|(?:professional |career |executive )?summary|(?:professional )?profile|about me|(?:career |professional )?objective|(?:technical |key |core )?skills?|core competenc(?:y|ies)|competenc(?:y|ies)|areas of expertise|interests?|hobbies|languages?|references?|referees|declaration|personal (?:details|information|data|profile))$/;
function sectionOf(line) {
  const value = clean(line).replace(/^[#>\s*•·\-–—▪◦]+/, '').replace(/[:.]+$/, '').trim().toLowerCase();
  if (!value || value.length > 60) return null;
  if (SECTION_EXPERIENCE.test(value)) return 'experience';
  if (SECTION_EDUCATION.test(value)) return 'education';
  if (SECTION_CREDENTIALS.test(value)) return 'credentials';
  if (SECTION_OTHER.test(value)) return 'other';
  if (SECTION_SKIP.test(value)) return 'skip';
  return null;
}

const stripLine = line => clean(line).replace(/^[#>\s*•·\-–—▪◦]+/, '').trim();
const DATE_TOKEN_LEFT = /(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?|(?:19|20)\d{2})$/i;
// "Present" in French and Spanish: aujourd'hui, présent, en cours; actualidad, actual,
// presente, hoy. Read as "Present" before the date parser sees them.
const LOCAL_PRESENT_RE = "(?:aujourd['’]hui|pr[ée]sente?|en cours|actualidad|actualmente|actual|hoy)";
const PRESENT_WORDS = new RegExp(`present|current|now|ongoing|today|${LOCAL_PRESENT_RE}`, 'i');
const LOCAL_PRESENT = new RegExp(`(?<![a-zà-öø-ÿ])${LOCAL_PRESENT_RE}(?![a-zà-öø-ÿ])`, 'gi');
const DATE_TOKEN_RIGHT = new RegExp(`^(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?|(?:19|20)\\d{2}|present|current|now|ongoing|today|${LOCAL_PRESENT_RE})(?![a-zà-öø-ÿ0-9_])`, 'i');
function splitHeading(line) {
  const raw = String(line ?? '');
  const out = [];
  let start = 0;
  for (const match of raw.matchAll(new RegExp(SEPARATOR.source, 'g'))) {
    const left = raw.slice(start, match.index).trim();
    const right = raw.slice(match.index + match[0].length).trim();
    if (DATE_TOKEN_LEFT.test(left) && DATE_TOKEN_RIGHT.test(right)) continue;
    if (left) out.push(left);
    start = match.index + match[0].length;
  }
  const tail = raw.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

// A packed heading keeps the period of its sentence; the date field is the date only.
const dateField = value => String(value ?? '').replace(/[.,;]+$/, '');

// ---------------------------------------------------------------------------
// Role headings. A date range is one unit: it is found first and taken out of the
// line, and only then are the remaining fields (employer, title, location) separated,
// so "Mar 2022 - Jun 2025" is never split at its own dash. The layouts a resume uses:
//   Org, City                 then   Title | Mon YYYY - Mon YYYY
//   Org, Title, Month YYYY – Month YYYY
//   Org  /  Title  /  dates                     (three lines)
//   Org — Title — dates
//   Title at Org (dates)
// A second title under the same employer ("Title | dates" on its own line) keeps that
// employer. A line that cannot be read with confidence is not a role: a heading the
// sources do not clearly state must never become a row the master is required to hold.
// ---------------------------------------------------------------------------
// English, French and Spanish month names and abbreviations ("sept. 2018 – juin 2021",
// "ene 2019 – dic 2021"). The date parser knows English months only, so a heading's
// dates are read through englishMonths() before parseDates sees them; the date field
// itself keeps the words the source used.
// English stems take any ending as before ("Sept", "September", "février" is not one); the
// French and Spanish forms the English stems do not cover are listed whole, so a word that
// merely starts like one ("Abroad 2019", "Main 2019") is not a date.
const MONTH_RE = '(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*|f[ée]vr?(?:ier)?|avr(?:il)?|mai|juin|juil(?:let)?|ao[uû]t|d[ée]c(?:embre)?|ene(?:ro)?|abr(?:il)?|ago(?:sto)?|set(?:iembre)?|dic(?:iembre)?)\\.?';
const LOCAL_MONTH = new RegExp(`(?<![a-zà-öø-ÿ])${MONTH_RE}(?![a-zà-öø-ÿ])`, 'gi');
const MONTH_PREFIXES = [
  [/^(?:jan|ene)/, 'Jan'], [/^(?:feb|f[ée]v)/, 'Feb'], [/^mar/, 'Mar'], [/^(?:apr|avr|abr)/, 'Apr'],
  [/^ma[iy]/, 'May'], [/^(?:juin|jun)/, 'Jun'], [/^(?:juil|jul)/, 'Jul'], [/^(?:aug|ao[uû]|ago)/, 'Aug'],
  [/^(?:sep|set)/, 'Sep'], [/^oct/, 'Oct'], [/^nov/, 'Nov'], [/^(?:dec|d[ée]c|dic)/, 'Dec'],
];
const englishMonth = word => MONTH_PREFIXES.find(([prefix]) => prefix.test(word.toLowerCase()))?.[1] || word;
const englishMonths = text => String(text ?? '').replace(LOCAL_MONTH, englishMonth).replace(LOCAL_PRESENT, 'Present');
const YEAR_RE = '(?:19|20)\\d{2}';
const POINT_RE = `(?:${MONTH_RE}\\s+${YEAR_RE}|(?:0?[1-9]|1[0-2])[/.]${YEAR_RE}|${YEAR_RE})`;
const END_RE = `(?:${POINT_RE}|${LOCAL_PRESENT_RE}|present|current|now|ongoing|today)`;
const JOIN_RE = '(?:\\s*[-–—]\\s*|\\s+(?:to|until|through|thru)\\s+)';
const DATES_RE = new RegExp(`(?<![\\w/])(?:${MONTH_RE}\\s*[-–—]\\s*${MONTH_RE}\\s+${YEAR_RE}|${POINT_RE}(?:${JOIN_RE}${END_RE})?)(?![\\w/])`, 'gi');
const STRONG_SEPARATOR = /\s*\|\s*|\s+[—–-]\s+|\s*—\s*|\s+[·•]\s+/;
const EDGE_PUNCT = /^[\s|,;·•—–-]+|[\s|,;·•—–-]+$/g;
// Trim separator punctuation and unmatched delimiters left when dates sit in "(...)" or
// "[...]", while preserving balanced parenthesized qualifiers such as "Example Motors (Pune)".
function stripEdgeJunk(part) {
  let s = String(part || '').replace(EDGE_PUNCT, '');
  let prev;
  do {
    prev = s;
    s = s.replace(EDGE_PUNCT, '');
    if (s.startsWith(')') || s.startsWith(']')) s = s.slice(1);
    if (s.endsWith('(') || s.endsWith('[')) s = s.slice(0, -1);
    if ((s.startsWith('(') && s.endsWith(')')) || (s.startsWith('[') && s.endsWith(']'))) {
      const open = s[0], close = s[s.length - 1];
      let depth = 0, wrapsAll = true;
      for (let i = 0; i < s.length - 1; i++) {
        if (s[i] === open) depth++;
        else if (s[i] === close) depth--;
        if (depth === 0) { wrapsAll = false; break; }
      }
      if (wrapsAll) s = s.slice(1, -1);
    }
    s = s.replace(EDGE_PUNCT, '');
  } while (s !== prev);
  return s;
}
const TITLE_WORD = /\b(?:manager|director|specialist|consultant|representative|rep|engineer|analyst|associate|coordinator|assistant|officer|developer|designer|intern|scientist|architect|administrator|executive|president|vp|ceo|cto|cfo|coo|founder|co-founder|teacher|instructor|professor|nurse|technician|supervisor|clerk|advisor|adviser|agent|accountant|attorney|lawyer|paralegal|editor|writer|researcher|strategist|recruiter|trainer|auditor|controller|apprentice|volunteer|freelancer|contractor|lead|head|csm|sdr|bdr|tutor|planner|buyer|operator|driver|mechanic|cashier|barista|fellow|postdoctoral|postdoc|lecturer|resident|chair|dean|provost|partner|owner)\b/i;
const bulletLine = raw => /^\s*(?:[•·▪◦‣●■○*]|[-–—]\s)\s*\S/.test(raw);
// Japanese, Chinese and Korean titles carry no word boundaries ("シニアソフトウェアエンジニア").
const CJK_TITLE = /(?:エンジニア|マネージャー|マネジャー|ディレクター|コンサルタント|アナリスト|デザイナー|プログラマー|リーダー|スペシャリスト|アーキテクト|プロデューサー|インターン|開発者|技術者|研究員|部長|課長|係長|主任|社長|取締役|執行役員|工程师|经理|總監|总监|研究员|엔지니어|매니저|개발자|디자이너)/u;
// French and Spanish title words (accented letters are not \\w, so word edges are letters).
const LOCAL_TITLE = /(?<![\p{L}])(?:ing[ée]nieure?|ingenier[oa]|d[ée]veloppeu(?:r|se)|desarrollador(?:a)?|analyste|analista|directeur|directrice|director[a]?|chef de projet|jefe de proyecto|gerente|responsable|consultante?|consultor[a]?|architecte|arquitect[oa]|t[ée]cnico|technicien(?:ne)?|stagiaire|becari[oa]|coordinat(?:eur|rice)|coordinador[a]?|asistente|assistante?|conseill(?:er|[eè]re)|vendeu(?:r|se)|comptable|contador[a]?|profesor[a]?|professeure?|enseignante?|dise[ñn]ador[a]?)(?![\p{L}])/iu;
const titleish = text => TITLE_WORD.test(String(text || '')) || CJK_TITLE.test(String(text || '')) || LOCAL_TITLE.test(String(text || ''));
const wordsOf = text => String(text || '').split(/\s+/).filter(Boolean);
const containsDates = text => [...String(text || '').matchAll(DATES_RE)].some(match => readDates(match[0]));
const SEPARATOR_BEFORE = /[|,;·•—–(\[-]\s*$/;
const SEPARATOR_AFTER = /^\s*[|,;·•—–)\]-]/;

// The date range in a heading line and the text around it. A range may sit at either
// end of the line (even when only spaces set it apart) or between separators; a lone
// year counts only when a separator or parentheses set it apart, so "Won the 2019
// award" is not a date field.
// East Asian dates ("2021年4月 - 現在", "2019年～2021年") read as the month/year forms the
// date parser knows ("4/2021 - Present").
const cjkDates = text => String(text || '')
  .replace(/((?:19|20)\d{2})\s*年\s*(1[0-2]|0?[1-9])\s*月/gu, '$2/$1')
  .replace(/((?:19|20)\d{2})\s*年/gu, '$1')
  .replace(/\s*[～〜~]\s*/gu, ' - ')
  .replace(/(?:現在まで|現在|現職|至今|在職中|현재)/gu, 'Present');
// A heading's date field as the date parser reads it: East Asian and French/Spanish forms in English.
const readDates = value => parseDates(englishMonths(cjkDates(value)));
function splitDates(line) {
  const text = cjkDates(line);
  const found = [...text.matchAll(DATES_RE)].filter(match => readDates(match[0]));
  for (const match of found.reverse()) {
    const before = text.slice(0, match.index), after = text.slice(match.index + match[0].length);
    const ranged = Boolean(readDates(match[0])) && (match[0].match(new RegExp(POINT_RE, 'gi')) || []).length + (PRESENT_WORDS.test(match[0]) ? 1 : 0) >= 2 || /^[a-z]+\.?\s*[-–—]/i.test(match[0]);
    const atEnd = !after.replace(/[\s).,;\]]+/g, ''), atStart = !before.replace(/[\s([]+/g, '');
    const marked = SEPARATOR_BEFORE.test(before) || SEPARATOR_AFTER.test(after);
    if (ranged ? !(atEnd || atStart || marked) : !marked) continue;
    const rest = [before, after].map(stripEdgeJunk).filter(Boolean).join(' | ');
    return { dates: dateField(match[0].trim()), ranged, rest };
  }
  return null;
}

const CONNECTOR = /^(?:of|and|the|for|at|in|on|de|la|du|van|von|&|to|a|an)$/i;
function looksLikeHeadingText(text) {
  const value = clean(text);
  // A line that ends a sentence is not a heading, but an employer ending in its entity
  // suffix ("McKinsey & Co.", "Acme, Inc.") is.
  if (!value || value.length > 110 || (/[.:;!?]$/.test(value) && !(/\.$/.test(value) && ENDS_WITH_ENTITY.test(value))) || CONTACT.test(value) || sectionOf(value)) return false;
  const words = wordsOf(value);
  if (words.length > 12) return false;
  // Unicode-aware: a Japanese employer or title line ("株式会社サンプル") has letters but no case,
  // so an uncased letter counts like a capital; only a lowercase start reads as prose.
  const letters = words.filter(word => /\p{L}/u.test(word) && !CONNECTOR.test(word));
  return letters.length > 0 && letters.filter(word => /^[^\p{L}\p{N}]*[\p{Lu}\p{Lt}\p{Lo}\p{N}]/u.test(word)).length / letters.length >= 0.6;
}

// Comma-separated heading parts, split only at bracket depth zero so "Acme Corp (San
// Francisco, CA)" or "Senior Engineer (Backend, Infra)" stay whole, and with a corporate
// entity suffix kept on its employer: "Engineer, Acme, Inc." is ["Engineer", "Acme, Inc."].
const ENTITY_SUFFIX = /^(?:inc\.?|incorporated|llc|l\.l\.c\.|llp|ltd\.?|limited|corp\.?|co\.|plc|gmbh|ag|s\.a\.?|b\.v\.?|n\.v\.?|pvt\.?\s+ltd\.?|pty\.?\s+ltd\.?)$/i;
export function splitTopLevelCommas(text) {
  const value = String(text ?? '');
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth > 0) depth--;
    else if (ch === ',' && depth === 0) { parts.push(value.slice(start, i)); start = i + 1; }
  }
  parts.push(value.slice(start));
  const out = [];
  for (const part of parts.map(item => item.trim()).filter(Boolean)) {
    if (out.length && ENTITY_SUFFIX.test(part)) out[out.length - 1] = `${out[out.length - 1]}, ${part}`;
    else out.push(part);
  }
  return mergePartnerFirms(out);
}

// A partner firm names its partners with commas: "Smith, Jones & Co.", "Cravath, Swaine &
// Moore LLP", "Skadden, Arps, Slate, Meagher & Flom". The surnames before the "&" part are
// one firm, not a title and an employer. Merged only when a title stays on the line, so
// "Acme, Sales & Marketing" (an employer and its department) is left alone.
const SURNAME = /^\p{Lu}[\p{L}'’-]+$/u;
const FIRM_TAIL = /\s&\s/;
function mergePartnerFirms(parts) {
  const out = [...parts];
  for (let i = out.length - 1; i > 0; i--) {
    if (!FIRM_TAIL.test(out[i]) || titleish(out[i])) continue;
    let start = i;
    while (start > 0 && SURNAME.test(out[start - 1]) && !titleish(out[start - 1]) && !knownPlace(out[start - 1])) start--;
    if (start === i) continue;
    // The title may come before the firm ("Associate, Cravath, Swaine & Moore LLP") or after
    // it ("Cravath, Swaine & Moore LLP, Associate"); either way the firm is never cut into it.
    if (!out.slice(0, start).some(titleish) && !out.slice(i + 1).some(titleish)) continue;
    out.splice(start, i - start + 1, out.slice(start, i + 1).join(', '));
    i = start;
  }
  return out;
}

// Places and work modes a heading states after its employer. A gazetteer, not a guess:
// a team or department in parentheses ("(Security)", "(Payments)") is not a place, and
// a trailing comma field is peeled off as a location only when it is a known place, a
// work mode, a city before a known country, or the field after a corporate entity
// ("Tata Consultancy Services Pvt. Ltd., Pune").
const WORK_MODES = new Set(['remote', 'hybrid', 'on-site', 'onsite', 'on site', 'in-office', 'in office', 'wfh', 'remote-first', 'fully remote', 'distributed']);
const COUNTRIES = new Set(['usa', 'us', 'u.s.', 'u.s.a.', 'united states', 'united states of america', 'uk', 'u.k.', 'united kingdom', 'great britain', 'england', 'scotland', 'wales', 'northern ireland', 'ireland', 'canada', 'mexico', 'brazil', 'argentina', 'chile', 'colombia', 'peru', 'uruguay', 'germany', 'deutschland', 'france', 'spain', 'españa', 'portugal', 'italy', 'italia', 'netherlands', 'the netherlands', 'holland', 'belgium', 'luxembourg', 'switzerland', 'schweiz', 'suisse', 'austria', 'österreich', 'sweden', 'norway', 'denmark', 'finland', 'iceland', 'poland', 'czech republic', 'czechia', 'slovakia', 'hungary', 'romania', 'bulgaria', 'greece', 'croatia', 'serbia', 'slovenia', 'estonia', 'latvia', 'lithuania', 'ukraine', 'turkey', 'türkiye', 'israel', 'uae', 'u.a.e.', 'united arab emirates', 'saudi arabia', 'qatar', 'egypt', 'morocco', 'nigeria', 'kenya', 'ghana', 'south africa', 'india', 'pakistan', 'bangladesh', 'sri lanka', 'nepal', 'china', 'prc', 'hong kong', 'taiwan', 'japan', 'south korea', 'korea', 'singapore', 'malaysia', 'indonesia', 'philippines', 'thailand', 'vietnam', 'viet nam', 'australia', 'new zealand', 'eu', 'europe', 'emea', 'apac', 'latam', 'north america', 'asia', 'africa', 'middle east', '日本', '中国', '韓国', '한국', '台湾',
  // Latin America, the Caribbean, the rest of Europe and Asia, Africa and Oceania, plus local spellings.
  'bolivia', 'ecuador', 'venezuela', 'paraguay', 'costa rica', 'panama', 'panamá', 'guatemala', 'honduras', 'el salvador', 'nicaragua', 'dominican republic', 'república dominicana', 'puerto rico', 'cuba', 'jamaica', 'trinidad and tobago', 'bahamas', 'barbados', 'belize', 'haiti', 'guyana', 'suriname', 'méxico', 'brasil', 'perú', 'cyprus', 'malta', 'monaco', 'liechtenstein', 'andorra', 'albania', 'bosnia and herzegovina', 'montenegro', 'north macedonia', 'kosovo', 'moldova', 'belarus', 'russia', 'russian federation', 'georgia', 'armenia', 'azerbaijan', 'kazakhstan', 'uzbekistan', 'kyrgyzstan', 'mongolia', 'iran', 'iraq', 'lebanon', 'kuwait', 'bahrain', 'oman', 'afghanistan', 'myanmar', 'cambodia', 'laos', 'brunei', 'bhutan', 'maldives', 'papua new guinea', 'fiji', 'algeria', 'tunisia', 'ethiopia', 'tanzania', 'uganda', 'rwanda', 'senegal', 'ivory coast', "côte d'ivoire", 'cameroon', 'zimbabwe', 'zambia', 'botswana', 'namibia', 'mozambique', 'angola', 'madagascar', 'mauritius', 'drc', 'burkina faso', 'benin', 'togo', 'sierra leone', 'liberia', 'malawi', 'gabon', 'suiza', 'svizzera', 'españa', 'deutschland', '香港', '台灣', '新加坡', '美国', '美國', '英国', '대한민국', '미국']);
const CITIES = new Set(['new york', 'new york city', 'nyc', 'sf', 'la', 'dc', 'san francisco', 'bay area', 'sf bay area', 'los angeles', 'chicago', 'boston', 'seattle', 'austin', 'denver', 'atlanta', 'miami', 'dallas', 'houston', 'phoenix', 'philadelphia', 'washington', 'washington dc', 'washington, d.c.', 'san jose', 'san diego', 'mountain view', 'palo alto', 'menlo park', 'sunnyvale', 'cupertino', 'redmond', 'portland', 'minneapolis', 'pittsburgh', 'detroit', 'nashville', 'raleigh', 'salt lake city', 'toronto', 'vancouver', 'montreal', 'montréal', 'ottawa', 'calgary', 'waterloo', 'mexico city', 'são paulo', 'sao paulo', 'rio de janeiro', 'buenos aires', 'santiago', 'bogotá', 'bogota', 'lima', 'london', 'manchester', 'edinburgh', 'glasgow', 'cambridge', 'oxford', 'bristol', 'birmingham', 'leeds', 'belfast', 'dublin', 'cork', 'paris', 'lyon', 'marseille', 'toulouse', 'berlin', 'munich', 'münchen', 'muenchen', 'hamburg', 'frankfurt', 'cologne', 'köln', 'stuttgart', 'düsseldorf', 'dusseldorf', 'amsterdam', 'rotterdam', 'the hague', 'eindhoven', 'utrecht', 'brussels', 'antwerp', 'zurich', 'zürich', 'geneva', 'genève', 'basel', 'lausanne', 'bern', 'vienna', 'wien', 'madrid', 'barcelona', 'valencia', 'lisbon', 'lisboa', 'porto', 'milan', 'milano', 'rome', 'roma', 'turin', 'stockholm', 'gothenburg', 'oslo', 'copenhagen', 'helsinki', 'warsaw', 'kraków', 'krakow', 'wrocław', 'wroclaw', 'prague', 'budapest', 'bucharest', 'athens', 'istanbul', 'kyiv', 'kiev', 'tel aviv', 'jerusalem', 'haifa', 'dubai', 'abu dhabi', 'riyadh', 'doha', 'cairo', 'lagos', 'nairobi', 'cape town', 'johannesburg', 'bangalore', 'bengaluru', 'mumbai', 'bombay', 'delhi', 'new delhi', 'gurgaon', 'gurugram', 'noida', 'hyderabad', 'chennai', 'pune', 'kolkata', 'ahmedabad', 'kochi', 'jaipur', 'chandigarh', 'karachi', 'lahore', 'dhaka', 'colombo', 'beijing', 'shanghai', 'shenzhen', 'guangzhou', 'hangzhou', 'chengdu', 'taipei', 'tokyo', 'osaka', 'kyoto', 'yokohama', 'seoul', 'busan', 'kuala lumpur', 'jakarta', 'manila', 'bangkok', 'ho chi minh city', 'hanoi', 'sydney', 'melbourne', 'brisbane', 'perth', 'adelaide', 'canberra', 'auckland', 'wellington', '東京', '大阪', '京都', '横浜', '名古屋', '福岡', '札幌', '北京', '上海', '深圳', '서울',
  'la paz', 'santa cruz', 'cochabamba', 'quito', 'guayaquil', 'caracas', 'asunción', 'asuncion', 'montevideo', 'medellín', 'medellin', 'cali', 'guadalajara', 'monterrey', 'panama city', 'san josé', 'havana', 'santo domingo', 'san juan', 'valparaíso', 'córdoba', 'cordoba', 'rosario', 'brasília', 'brasilia', 'belo horizonte', 'curitiba', 'porto alegre', 'recife', 'luxembourg city', 'lucerne', 'luzern', 'zug', 'lugano', 'st. gallen', 'winterthur', 'graz', 'salzburg', 'innsbruck', 'linz', 'seville', 'sevilla', 'bilbao', 'málaga', 'malaga', 'nice', 'nantes', 'bordeaux', 'lille', 'strasbourg', 'grenoble', 'montpellier', 'rennes', 'florence', 'firenze', 'naples', 'napoli', 'bologna', 'genoa', 'genova', 'tallinn', 'riga', 'vilnius', 'sofia', 'belgrade', 'zagreb', 'ljubljana', 'bratislava', 'reykjavik', 'moscow', 'saint petersburg', 'st. petersburg', 'tbilisi', 'yerevan', 'baku', 'almaty', 'tashkent', 'beirut', 'amman', 'kuwait city', 'muscat', 'manama', 'tehran', 'accra', 'addis ababa', 'kigali', 'kampala', 'dar es salaam', 'casablanca', 'rabat', 'tunis', 'algiers', 'dakar', 'abidjan', 'harare', 'lusaka', 'durban', 'pretoria', 'kathmandu', 'islamabad', 'chittagong', 'yangon', 'phnom penh', 'cebu', 'penang', 'surabaya', 'bandung', 'hong kong', 'macau', 'kaohsiung', 'taichung', 'incheon', 'daejeon', 'christchurch', 'ソウル', '台北', '香港', '广州', '廣州', '杭州', '成都', '南京', '武汉', '天津', '重庆', '西安', '苏州', '台中', '高雄', '神戸', '仙台', '부산', '인천']);
const US_STATES = new Set(['al', 'ak', 'az', 'ar', 'ca', 'co', 'ct', 'de', 'fl', 'ga', 'hi', 'id', 'il', 'in', 'ia', 'ks', 'ky', 'la', 'me', 'md', 'ma', 'mi', 'mn', 'ms', 'mo', 'mt', 'ne', 'nv', 'nh', 'nj', 'nm', 'ny', 'nc', 'nd', 'oh', 'ok', 'or', 'pa', 'ri', 'sc', 'sd', 'tn', 'tx', 'ut', 'vt', 'va', 'wa', 'wv', 'wi', 'wy', 'dc']);
const placeKey = text => clean(text).toLowerCase().replace(/\s+/g, ' ').replace(/[.]+$/, '');
const isWorkMode = text => WORK_MODES.has(placeKey(text));
const isCountry = text => COUNTRIES.has(placeKey(text)) || COUNTRIES.has(`${placeKey(text)}.`);
const isCity = text => CITIES.has(placeKey(text));
const isUsState = text => /^[A-Z]{2}$/.test(clean(text)) && US_STATES.has(placeKey(text));
function knownPlace(text) { return isWorkMode(text) || isCountry(text) || isCity(text); }
// A corporate entity suffix at the end of a field ("Siemens AG", "Tata Consultancy Services
// Pvt. Ltd.", "Smith, Jones & Co.").
const ENDS_WITH_ENTITY = /(?:^|[\s,])(?:inc\.?|incorporated|llc|l\.l\.c\.|llp|ltd\.?|limited|corp\.?|corporation|co\.|plc|gmbh|ag|se|sas|sarl|s\.a\.?|s\.a\.s\.|s\.r\.l\.|b\.v\.?|n\.v\.?|k\.k\.|pvt\.?\s+ltd\.?|pty\.?\s+ltd\.?|& co\.?|& company|株式会社)$/i;

// Department, team and employment words that a parenthesized qualifier uses: never a place.
const NOT_A_LOCATION = new Set(['enterprise', 'platform', 'cloud', 'core', 'infrastructure', 'infra', 'growth', 'consumer', 'retail', 'global', 'internal', 'product', 'products', 'engineering', 'research', 'finance', 'operations', 'contract', 'contractor', 'part-time', 'full-time', 'internship', 'intern', 'temporary', 'freelance', 'acquired', 'formerly', 'subsidiary', 'division', 'group', 'team', 'unit', 'holdings', 'labs', 'ventures', 'partners', 'security', 'payments', 'ai', 'ml', 'data', 'analytics', 'mobile', 'web', 'backend', 'frontend', 'devops', 'sre', 'sales', 'marketing', 'design', 'legal', 'hr', 'people', 'support', 'services', 'consulting', 'commerce', 'ads', 'search', 'devices', 'hardware', 'software', 'gaming', 'health', 'healthcare', 'media', 'studio', 'studios', 'it', 'risk', 'compliance', 'trust', 'safety', 'identity', 'networking', 'storage', 'compute', 'api', 'apis', 'integrations', 'billing', 'logistics', 'supply', 'chain', 'manufacturing', 'quality', 'qa', 'education', 'learning', 'foundation']);
// A parenthesized qualifier is a location when it names a known place or work mode
// ("(NYC)", "(Remote)", "(München)", "(東京)"), or a "City, Region" pair whose last part is a
// known country or a US state ("(Bengaluru, Karnataka, India)", "(Austin, TX)"). Anything
// else needs positive evidence it does not have, so it stays part of the employer:
// "(Security)" and "(Platform)" are teams, and so is "(Équipe Sécurité)" — accented letters
// alone say nothing about a place.
const PLACE_PART = /^\p{Lu}[\p{L}.'’-]*(?:\s+[\p{L}.'’-]+){0,3}$/u;
function parenIsLocation(inner) {
  const value = clean(inner);
  if (knownPlace(value)) return true;
  if (/^[\p{Lu}0-9&./-]{2,6}$/u.test(value)) return false;
  const parts = value.split(/\s*,\s*/);
  if (parts.length > 3 || !parts.every(part => PLACE_PART.test(part) || knownPlace(part))) return false;
  if (parts.some(part => part.split(/\s+/).some(word => NOT_A_LOCATION.has(word.toLowerCase().replace(/[.'’]+$/, ''))))) return false;
  if (parts.length >= 2) return parts.slice(1).every(part => knownPlace(part) || isUsState(part) || PLACE_PART.test(part)) && (knownPlace(parts.at(-1)) || isUsState(parts.at(-1)) || parts.some(knownPlace));
  return false;
}

// Peel trailing location fields off comma-separated parts: "Siemens AG, Munich, Germany",
// "Shopify, Toronto, Canada", "Goldman Sachs, Remote". A field goes only while an employer
// (a part that is not a job title) remains, so "Engineer, Phoenix" keeps its employer.
function peelLocation(parts) {
  const rest = [...parts];
  const peeled = [];
  const canPeel = () => rest.length >= 2 && rest.slice(0, -1).some(part => !titleish(part));
  let afterCountry = false, cityTaken = false;
  while (canPeel()) {
    const last = rest.at(-1);
    if (titleish(last) || /\d/.test(last)) break;
    if (isWorkMode(last) || isCountry(last)) { peeled.unshift(rest.pop()); afterCountry = isCountry(last); continue; }
    if (!cityTaken && (isCity(last) || (afterCountry && PLACE_PART.test(last)) || ENDS_WITH_ENTITY.test(rest.at(-2)) && PLACE_PART.test(last) && !ENDS_WITH_ENTITY.test(last) && !FIRM_TAIL.test(last))) {
      peeled.unshift(rest.pop()); cityTaken = true; afterCountry = false; continue;
    }
    break;
  }
  return { rest, location: peeled.join(', ') };
}

// "Brightline Payroll, Chicago, IL", "Example Motors (Pune)" or "Siemens AG, Munich,
// Germany" is an employer and its location.
function orgAndLocation(text) {
  const value = clean(text).replace(/^[\s|,;-]+|[\s|,;-]+$/g, '');
  const match = value.match(/^(.+?),\s*((?:[A-Z][\w.'’-]*\s+)*[A-Z][\w.'’-]*,\s*[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?)$/);
  if (match && /[A-Za-z]{3}/.test(match[1])) {
    // "London, UK" is a city and a country like "Chicago, IL"; what is left may still end in
    // a place ("Smith, Jones & Co., London, UK").
    return { org: match[1].trim(), location: match[2].trim() };
  }
  const paren = value.match(/^(.+?)\s*\(([^()]+)\)$/);
  if (paren && /\p{L}{3}/u.test(paren[1]) && parenIsLocation(paren[2])) {
    return { org: paren[1].trim(), location: paren[2].trim() };
  }
  const parts = splitTopLevelCommas(value);
  if (parts.length >= 2) {
    const peeled = peelLocation(parts);
    if (peeled.location) return { org: peeled.rest.join(', '), location: peeled.location };
  }
  return { org: value, location: '' };
}

const sentenceLike = text => /[.!?]\s+\S/.test(clean(text).replace(/\b(?:Inc|Ltd|Co|Corp|LLC|St|Mr|Ms|Dr|Jr|Sr)\./g, '')) || wordsOf(text).length > 14;
function confident({ org, title }) {
  if (!org || org.length > 90 || title.length > 110) return false;
  return [org, title].every(field => !field || (/\p{L}{2}/u.test(field) && !/\|/.test(field) && !sentenceLike(field) && !containsDates(field)));
}

function roleItem({ org, title, location = '', dates, sourceId, line, dateLine, at }) {
  const parsed = readDates(dates);
  if (!parsed) return null;
  if (GAP_HEADING.test(org) || GAP_HEADING.test(title)) return { gap: true, start: parsed.start, end: parsed.end, startMonth: parsed.startMonth, endMonth: parsed.endMonth, ongoing: parsed.ongoing };
  if (!confident({ org, title })) return null;
  return { kind: 'role', org, title, location, dates, start: parsed.start, end: parsed.end, startMonth: parsed.startMonth, endMonth: parsed.endMonth, ongoing: parsed.ongoing, label: [org, title, dates].filter(Boolean).join(' — '), line: line || dateLine, dateLine, sourceId, at };
}

// One dated line, read with up to two undated heading lines directly above it (`above`,
// nearest first) and the employer the previous heading established (`context`, set when
// this line directly follows another heading: a second title under the same employer).
// Returns { org, title, location, used } or null when nothing confident can be said.
function readHeading(found, above, context) {
  const fields = found.rest ? found.rest.split(STRONG_SEPARATOR).map(part => part.trim()).filter(Boolean) : [];
  const [near, far] = above;
  const result = (org, title, location, used = []) => {
    // "Product Manager (Remote)": a work mode or known place after the title is where the job
    // was, not part of the title. A team ("Senior Engineer (Backend)") stays.
    const placed = String(title ?? '').match(/^(.*\S)\s*\(([^()]+)\)$/);
    if (placed && knownPlace(placed[2])) return { org, title: placed[1].trim(), location: location || placed[2].trim(), used };
    return { org, title, location: location || '', used };
  };
  if (fields.length >= 2) {
    let [first, second, ...more] = fields;
    // "Customer Success Manager | Mid-Market | dates" under an employer line.
    if (near && titleish(first) && !titleish(near.text)) { const place = orgAndLocation(near.text); return result(place.org, fields.join(', '), place.location, [near]); }
    // "Title — Org — dates".
    if (titleish(first) && !titleish(second)) [first, second] = [second, first];
    const place = orgAndLocation(first);
    return result(place.org, second, place.location || more.join(', '));
  }
  if (fields.length === 1) {
    const [text] = fields;
    const at = text.match(/^(.+?)\s+(?:at|@)\s+(.+)$/i);
    if (at && titleish(at[1])) { const place = orgAndLocation(at[2]); return result(place.org, at[1].trim(), place.location); }
    if (near) {
      // "Title" above, "Org | dates" below: the title is the line that reads as one.
      if (titleish(near.text) && !titleish(text)) { const place = orgAndLocation(text); return result(place.org, near.text, place.location, [near]); }
      const place = orgAndLocation(near.text);
      return result(place.org, text, place.location, [near]);
    }
    if (context.org) {
      // "Analyst, Acme, Apr 2023 - Jun 2023" right after "Engineer, Acme, …" restates its
      // employer: read it on its own, so the employer is not folded into the title.
      const own = splitTopLevelCommas(text).length >= 2 ? readHeading(found, [], { org: '', location: '' }) : null;
      if (own?.org && own?.title && orgPresent(context.org, own.org) && orgPresent(own.org, context.org)) return own;
      return result(context.org, text, context.location);
    }
    // "Org, Title, dates", "Title, Org, dates", "Title, Org (City), dates" or "Org, City, ST, dates".
    const place = orgAndLocation(text);
    const baseText = place.location ? place.org : text;
    const baseLoc = place.location || '';
    const commas = splitTopLevelCommas(baseText);
    if (commas.length >= 2) {
      const [first, ...rest] = commas;
      // "Principal Engineer, Aerospace Structures, Northwind Aerospace": a title with its
      // team, then the employer last.
      if (titleish(first) && rest.length >= 2 && !titleish(rest.at(-1)) && !orgAndLocation(rest.at(-1)).location) {
        const last = orgAndLocation(rest.at(-1));
        return result(last.org, [first, ...rest.slice(0, -1)].join(', '), baseLoc || last.location);
      }
      if (titleish(first) && !titleish(rest[0])) {
        const tail = orgAndLocation(rest.join(', '));
        return result(tail.org, first, baseLoc || tail.location);
      }
      return result(first, rest.join(', '), baseLoc);
    }
    if (place.location) return result(place.org, '', place.location);
    // A single field is an employer only when a dash set it apart ("Org — 2012 to 2015");
    // a bare title with no employer is not a heading.
    return titleish(text) ? null : result(text, '');
  }
  // Dates alone: the two lines above are the employer and the title, in either order.
  if (near && far) {
    const [orgLine, titleLine] = titleish(far.text) && !titleish(near.text) ? [near, far] : [far, near];
    const place = orgAndLocation(orgLine.text);
    return result(place.org, titleLine.text, place.location, [near, far]);
  }
  if (near) {
    if (titleish(near.text)) {
      if (context.org) return result(context.org, near.text, context.location, [near]);
      // "Title, Org" (or "Title — Org", "Title at Org") on its own line, dates alone below it:
      // a common layout. Read it only when it names both a title and an employer.
      const own = readHeading({ rest: near.text }, [], context);
      return own?.org && own?.title ? { ...own, used: [near] } : null;
    }
    const place = orgAndLocation(near.text);
    return result(place.org, '', place.location, [near]);
  }
  return null;
}

// Every role heading among consecutive lines (blank lines already dropped). Returns
// the heading read at each dated line, and the undated lines those headings used.
function readRoles(lines, sourceId, newline) {
  const roles = new Map();
  const consumed = new Set();
  const dated = lines.map(entry => entry.bullet ? null : splitDates(entry.text));
  let context = { org: '', location: '' };
  let lastHeading = -2;
  lines.forEach((entry, i) => {
    const info = dated[i];
    if (!info) return;
    const above = [];
    for (let j = i - 1; j >= 0 && above.length < 2; j--) {
      if (consumed.has(j) || dated[j] || lines[j].bullet || !looksLikeHeadingText(lines[j].text)) break;
      above.push({ text: lines[j].text, index: j });
    }
    const read = readHeading(info, above, lastHeading === i - 1 ? context : { org: '', location: '' });
    const item = read && roleItem({ org: read.org, title: read.title, location: read.location, dates: info.dates, sourceId, dateLine: entry.raw, at: entry.number,
      line: (() => {
        const first = Math.min(i, ...read.used.map(used => used.index));
        const run = lines.slice(first, i + 1);
        return run.every((line, offset) => line.number === run[0].number + offset) ? run.map(line => line.raw).join(newline) : entry.raw;
      })() });
    if (!item) { roles.set(i, { skipped: true }); context = { org: '', location: '' }; lastHeading = -2; return; }
    if (item.gap) { roles.set(i, item); context = { org: '', location: '' }; lastHeading = i; return; }
    for (const used of read.used) consumed.add(used.index);
    roles.set(i, item);
    context = { org: item.org, location: item.location };
    lastHeading = i;
  });
  return { roles, consumed, dated };
}

// A packed line ("Example University — Master of Science, Molecular Biology — 2012.
// Example Bioinstruments — Applications Scientist — 2025 to 2026.") holds several
// headings. Split it at sentence ends only when a segment reads as a dated heading, so
// ordinary prose is never cut into headings.
function headingSegments(line) {
  const segments = clean(line).split(/(?<=\.)\s+/).map(part => part.trim()).filter(Boolean);
  if (segments.length < 2) return [line];
  const dated = segment => { const found = splitDates(segment); return Boolean(found && found.rest.split(STRONG_SEPARATOR).filter(Boolean).length >= 2); };
  return segments.some(dated) ? segments : [line];
}

// A resume line can pack two results behind a semicolon ("Handled ~60 inbound calls/day;
// 4.8/5 CSAT in 2018"), and a master may well state them in two lines. Each clause that
// carries a number is a result of its own.
function resultClauses(line) {
  const clauses = clean(line).split(/\s*;\s+/).map(part => part.trim()).filter(Boolean);
  return clauses.length > 1 ? clauses.filter(isNumberBearing) : isNumberBearing(line) ? [clean(line)] : [];
}

// Sections that are plain lists of one-line entries; a line of one that the draft dropped is restored as it was written.
const LIST_SECTION = /publication|papers?\b|patents?|awards?|honou?rs?|presentations?|talks|grants?|teaching|service/i;
// "SELECTED PUBLICATIONS" -> "Selected publications": the name a repaired row's section carries.
const sectionTitle = line => {
  const value = stripLine(line).replace(/[:.]+$/, '').trim();
  return value === value.toUpperCase() ? value.charAt(0) + value.slice(1).toLowerCase() : value;
};
// A date alone on a line ("May 2026"), as a school's graduation date is often printed.
const dateOnly = line => { const value = clean(line).replace(/^[(\[]|[)\]]$/g, ''); return Boolean(value) && value.length <= 30 && !/[a-z]{4,}/i.test(value.replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b|present|current|expected|anticipated/gi, '')) && Boolean(parseDates(value.replace(/^(?:expected|anticipated)\s+/i, ''))); };
// The degree itself, without the honors and GPA sentences that follow it on the same line
// ("B.B.A., Marketing, minor in Statistics. GPA 3.6/4.0. Dean's List" is "B.B.A., Marketing, minor in Statistics").
const degreeCore = text => clean(text).split(/(?<=[a-z)]{4})\.\s+(?=[A-Z])/)[0].replace(/[.,;\s]+$/, '');
const trailingYear = text => clean(text).match(/(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(?:19|20)\d{2}(?=[\s).,;]*$)/i)?.[0] || '';

function otherSectionItem(entry, section, sourceId, items, context = {}) {
  if (section === 'other') { for (const clause of resultClauses(entry)) items.results.push({ kind: 'result', text: clause, role: null, sourceId, ...(context.title && LIST_SECTION.test(context.title) ? { sectionTitle: context.title } : {}) }); return; }
  const parts = splitHeading(entry);
  const label = parts.length >= 2 ? parts.join(' — ') : entry;
  // A certifications section is a list of credentials by definition: the section wins
  // over any word in the line ("Salesforce Certified Associate" is not a degree).
  if (section === 'credentials') { items.certifications.push({ kind: 'credential', text: entry, label, sourceId }); return; }
  // A school named on its own line, and a date on its own line, belong to the degree line that follows.
  if (section === 'education' && !DEGREE.test(entry) && !CREDENTIAL_HINT.test(entry)) {
    if (dateOnly(entry)) { context.dates = clean(entry); return; }
    // "University of Texas at Austin    May 2026": a school and its date on one line.
    const columns = entry.split(/\s{2,}|\t+/).map(clean).filter(Boolean);
    const dated = columns.length === 2 && dateOnly(columns[1]);
    const school = dated ? columns[0] : clean(entry);
    if (parts.length < 2 && school && !/[|]/.test(school) && looksLikeHeadingText(school) && !/\d/.test(school)) { context.org = school; context.dates = dated ? columns[1] : ''; return; }
  }
  // An education section may also carry coursework, so only a degree, a stated
  // credential, or an institution — programme — date line is an item.
  if (DEGREE.test(entry)) {
    // The school and dates the line itself does not state come from the lines above it.
    const own = parts.length >= 2 ? parts[0] : '';
    const item = { kind: 'degree', text: entry, label, sourceId, core: degreeCore(entry), ...(!own && context.org ? { org: context.org } : {}), dates: trailingYear(entry) || context.dates || '' };
    if (!own && context.org) item.label = `${context.org} — ${item.core}`;
    items.degrees.push(item);
    context.dates = '';
  }
  else if (CREDENTIAL_HINT.test(entry)) items.certifications.push({ kind: 'credential', text: entry, label, sourceId });
  else if (parts.length >= 2 && parseDates(dateField(parts.at(-1)))) items.degrees.push({ kind: 'degree', text: entry, label, sourceId });
  else if (splitDates(entry)?.rest.split(STRONG_SEPARATOR).filter(Boolean).length >= 2) items.degrees.push({ kind: 'degree', text: entry, label, sourceId });
}

// The roles, credentials, degrees and numbered results the candidate's own resume
// states. Roles are read from dated heading lines (see above); a dated career break is a
// gap, never a job.
function resumeItems(rawText, sourceId, items) {
  const newline = /\r\n/.test(rawText) ? '\r\n' : '\n';
  // A right-aligned date printed on the line above its title reads with that title, and
    // Personal details a CV prints (a date of birth is not a role) are not read as resume lines.
  const text = cleanImportedText(rawText).text;
  let section = '';
  let block = [];
  let schoolContext = {};
  const flush = () => { if (block.length && (section === 'experience' || !section)) readBlock(block, section, sourceId, items, newline); block = []; };
  String(text || '').split(/\r?\n/).forEach((rawLine, number) => {
    const raw = rawLine.trim(), line = stripLine(raw);
    if (!line) return;
    const next = sectionOf(line);
    if (next) { flush(); section = next; schoolContext = { title: sectionTitle(line) }; return; }
    if (section === 'education' || section === 'credentials' || section === 'other') { otherSectionItem(line, section, sourceId, items, schoolContext); return; }
    if (section === 'skip') return;
    // Without a section header, only a dated heading line is readable, and the same
    // line may hold several of them.
    const segments = section ? [line] : headingSegments(line);
    segments.forEach((segment, index) => block.push({ text: segment, raw: segments.length > 1 ? segment : raw, bullet: bulletLine(rawLine), number: segments.length > 1 ? number + index / 100 : number }));
  });
  flush();
}

function readBlock(block, section, sourceId, items, newline) {
  const { roles, consumed } = readRoles(block, sourceId, newline);
  let role = null;
  block.forEach((entry, index) => {
    const read = roles.get(index);
    if (read) {
      role = null;
      if (read.gap) { (items.gaps ||= []).push(read); return; }
      if (read.skipped) return;
      if (!section) {
        // No headers: a dated "institution — degree — year" line is a degree, a dated
        // credential is a credential, a dated "employer — title — dates" line is a role.
        const parts = [read.org, read.title].filter(Boolean);
        if (DEGREE.test(entry.text)) { items.degrees.push({ kind: 'degree', text: entry.text, label: [...parts, read.dates].join(' — '), sourceId }); return; }
        if (CREDENTIAL_HINT.test(entry.text)) { items.certifications.push({ kind: 'credential', text: entry.text, label: entry.text, sourceId }); return; }
      }
      role = read;
      items.roles.push(read);
      return;
    }
    if (!section || consumed.has(index) || !role) return;
    for (const clause of resultClauses(entry.text)) items.results.push({ kind: 'result', text: clause, role: role.label, sourceId });
  });
}

// ---------------------------------------------------------------------------
// Stories and conversation: numbered results and credentials the candidate told the
// app, in their own words. Headings and questions are not claims.
// ---------------------------------------------------------------------------
// A sentence that states a limit is an honest gap, not a result the master must repeat:
// "I can't say how much each piece contributed, so please don't claim the health score
// caused the 94%." and "I've never managed true enterprise accounts; my largest account
// was about $310K ARR." The sentence has to open with the limit, so a result that
// merely contains a negation ("I never missed quota and closed $2M") still counts.
const GAP_LABEL = /^(?:(?:honest )?gaps?|one more result i can(?:'|’)?t put a number on|caveat|to be clear|note)\s*[:—–-]\s*/i;
const GAP_SENTENCE = /^(?:(?:and|but|also|so|honestly|though)[, ]+)?(?:i(?:(?:'|’)ve| have)?\s+never\s+(?:managed|used|worked|done|had|led|owned|run|built|written|handled|supported|sold|trained|supervised|reported|coded|programmed|touched|held)|i\s+(?:can(?:'|’)?t|cannot|could\s?n(?:'|’)?t)\s+(?:say|put|tell|claim|quantify|measure|prove|show|point|attribute|give|promise|debug)|i\s+(?:don(?:'|’)?t|do\s+not)\s+(?:know|have|remember|claim)|i\s+(?:haven(?:'|’)?t|have\s+not|hadn(?:'|’)?t)\s+(?:worked|managed|used|done|had|led|owned|run|built|written|handled|supported|sold|trained|supervised|touched)|i\s+(?:have|had|got)\s+no\s|i(?:'|’)?ve\s+no\s|(?:please\s+)?(?:don(?:'|’)?t|do\s+not)\s+(?:claim|say|state|write|credit|call|describe|imply|present)|no\s+one\s+measured)/i;
const isHonestGap = sentence => GAP_SENTENCE.test(String(sentence || '').replace(GAP_LABEL, '').trim());
// Why the candidate left a job is context, not a result: "I was laid off in June 2025 when
// Brightline cut about 30% of CS." carries a number, but nothing a master must repeat.
// It has to be the candidate's own departure, so "Led a restructuring that cut costs 20%"
// still counts.
const DEPARTURE = /^(?:(?:and|but|so|then|honestly)[, ]+)?(?:(?:left|why i left|reason for leaving)\s*[:—–-]\s*)?(?:(?:i|we)\s+(?:was|were|got|had been|have been|'ve been|’ve been)\s+(?:laid off|let go|made redundant|terminated|furloughed)|(?:i\s+)?lost my (?:job|role|position)|my (?:role|position|job|team)\s+(?:was|got)\s+(?:eliminated|cut|made redundant)|laid off\b|let go\b)/i;
const isDeparture = sentence => DEPARTURE.test(String(sentence || '').trim());
// What the person wants from a next job (travel, where, how big, pay, when they can start) is a
// preference they typed, not a result the master must repeat: "I can travel up to 25%." and
// "I like smaller companies, around 100 to 1000 people." carry numbers but state no result.
// The sentence has to be about the future job: a first-person wish or limit and a topic of work
// terms, so "I travelled 25% of the year to client sites" (a past fact) still counts.
const WISH = /^(?:(?:and|but|also|so|honestly|though|ideally)[, ]+)?(?:i(?:'|’)?d|i would|i(?:'|’)?m|i am|i(?:'|’)?ll|i will|i won(?:'|’)?t|i do(?: not|n(?:'|’)?t)|i can|i could|i prefer|i like|i love|i enjoy|i want|i need|i(?:'|’)?m (?:willing|open|looking|happy|comfortable|available|able)|my (?:preferred|ideal|target|desired|minimum|maximum|notice|salary|availability)|looking for|prefer|ideally)\b/i;
const WISH_TOPIC = /\b(?:travel(?:l?ing)?|relocat\w*|remote(?:ly)?|hybrid|days? (?:a|per) week|on-?site|in[- ]office|commut\w*|salary|compensation|pay|hourly|rate|notice period|start date|start|available|availability|company size|compan(?:y|ies)|startups?|enterprises?|employees|people|team size|hours|shifts?|nights?|weekends?|overtime|visa|sponsor\w*|work authori[sz]ation|time ?zones?|industr(?:y|ies)|locations?|cit(?:y|ies)|culture|environment|roles?|jobs?|positions?|work(?:ing)? with|part[- ]time|full[- ]time|contract|freelance)\b/i;
const isPreference = sentence => { const text = String(sentence || '').trim(); return WISH.test(text) && WISH_TOPIC.test(text); };

const NOT_HELD = /\b(?:studying for|preparing for|planning to|plan to|hope to|hoping to|want to|wanted to|working toward|working towards|thinking about|considering|will (?:take|sit|get)|about to|going to|intend to|looking (?:at|into) (?:getting|taking))\b/i;
const NAMED_BEFORE = /((?:[A-Z][\w&+.’'-]*)(?:\s+(?:[A-Z][\w&+.’'-]*|of|in|and|for|&))*)\s+(?:[Cc]ertified|[Cc]ertification|[Cc]ertificate|[Ll]icen[cs]ed?|[Ll]icen[cs]e)\b/;
const NAMED_AFTER = /\b(?:certified|certificate|certification|licen[cs]ed?|licen[cs]e)\s+(?:in|as|for|from|by|:)\s+(?:an?\s+|the\s+)?([A-Z][\w&+.’'-]*(?:\s+[A-Z][\w&+.’'-]*)*)/;
const SENTENCE_START = new Set(['i', 'it', 'this', 'that', 'my', 'we', 'he', 'she', 'they', 'also', 'after', 'before', 'during', 'since', 'then', 'and', 'but', 'so', 'yes', 'no', 'the', 'a', 'an', 'in', 'on', 'for', 'with', 'as', 'while', 'when', 'if', 'to', 'at', 'by', 'from', 'one']);

// True only when the sentence names the credential: an issuer or title beside the word
// "certified", "certification", "certificate" or "licence" ("Salesforce Certified
// Associate", "a Lean Six Sigma Green Belt certification"), or a known credential title.
// "…described as a career break for family care and certification" names nothing.
export function namesCredential(sentence) {
  const text = String(sentence || '');
  if (!CREDENTIAL_HINT.test(text) || NOT_HELD.test(text)) return false;
  if (CREDENTIAL_TITLE.test(text) && /\b(?:certif\w*|belt|chartered|licen[cs]\w*|earned|completed|holds?|passed)\b/i.test(text)) return true;
  const before = text.match(NAMED_BEFORE);
  if (before) {
    const words = before[1].split(/\s+/).filter(word => /^[A-Z]/.test(word) && !SENTENCE_START.has(word.toLowerCase()) && !MONTH_NAMES.test(word));
    if (words.length) return true;
  }
  const after = text.match(NAMED_AFTER);
  return Boolean(after && !SENTENCE_START.has(after[1].split(/\s+/)[0].toLowerCase()));
}

function storyItems(text, sourceId, items) {
  let section = '';
  for (const raw of String(text || '').split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (/^#{1,6}\s/.test(trimmed)) { section = sectionOf(trimmed) || ''; continue; }
    // A bare label on its own line ("Certifications:") sets the context for the lines below.
    const label = sectionOf(trimmed);
    if (label && !/[a-z]\s+[a-z]+\s+[a-z]/i.test(trimmed)) { section = label; continue; }
    // One conversation message can carry several facts. A sentence is the smallest
    // claim a master line can be expected to repeat.
    for (const sentence of stripLine(raw).split(/(?<=[.!?])\s+/)) {
      const line = sentence.trim();
      if (!line || line.endsWith('?')) continue;
      const gap = isHonestGap(line) || isDeparture(line) || isPreference(line);
      if (!gap) for (const clause of resultClauses(line)) items.results.push({ kind: 'result', text: clause, role: null, sourceId });
      if (CONTACT.test(line) || gap) continue;
      const parts = splitHeading(line);
      const itemLabel = parts.length >= 2 ? parts.join(' — ') : line;
      // Section context wins: a line under CERTIFICATIONS is a certification, and one
      // under EDUCATION a degree. In conversation the words themselves decide, and a
      // credential must be named, not merely mentioned.
      if (section === 'credentials') items.certifications.push({ kind: 'credential', text: line, label: itemLabel, sourceId });
      else if (section === 'education' ? DEGREE.test(line) || !CREDENTIAL_HINT.test(line) : DEGREE.test(line) && !namesCredential(line)) {
        if (DEGREE.test(line)) items.degrees.push({ kind: 'degree', text: line, label: itemLabel, sourceId });
      } else if (namesCredential(line)) items.certifications.push({ kind: 'credential', text: line, label: itemLabel, sourceId });
    }
  }
}

function sourceText(source) {
  if (source?.id === 'profile') {
    try { return clean(JSON.parse(source.text)?.story); } catch { return ''; }
  }
  return clean(source?.text);
}

function unique(items, key) {
  const seen = new Set();
  return items.filter(item => {
    const value = key(item);
    if (!value || seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

function sourceCompletenessItems(sources) {
  const items = { roles: [], certifications: [], degrees: [], results: [] };
  for (const source of Array.isArray(sources) ? sources : []) {
    const text = sourceText(source);
    if (!text) continue;
    if (RESUME_SOURCE_IDS.has(source.id)) resumeItems(text, source.id, items);
    else if (STORY_SOURCE_IDS.has(source.id)) storyItems(text, source.id, items);
  }
  items.roles = unique(items.roles, role => `${normalize(role.org)}|${normalize(role.title)}|${role.start}|${role.end ?? 'present'}|${role.ongoing}`);
  items.certifications = unique(items.certifications, item => normalizedLine(item.text));
  items.degrees = unique(items.degrees, item => normalizedLine(item.text));
  items.results = unique(items.results, item => normalizedLine(item.text));
  return items;
}

// The same credential parser, exposed for the packet check: a certification,
// license or certificate the candidate's own sources state. Degrees are not
// credentials for this check (they are a different master-completeness item).
export function sourceCredentials(sources) {
  return sourceCompletenessItems(sources).certifications;
}

const entryHeading = entry => entry?.heading && typeof entry.heading === 'object' ? entry.heading : {};
const entryText = entry => {
  const heading = entryHeading(entry);
  return [entry?.text, entry?.section, heading.org, heading.title, heading.location, heading.dates].filter(Boolean).join(' ');
};

// A source field appears in a master field when it is equal, or when the master
// adds to it ("Example Health Devices, Inc.", "Senior Platform Engineer, ML
// Infrastructure"). A shorter master field does not count.
function fieldPresent(expected, actual) {
  const want = normalize(expected), have = normalize(actual);
  return Boolean(want && have) && (want === have || have.includes(want));
}
// An employer is also present without the text after its first comma, which is usually
// a location the source line carried ("Brightline Payroll, Chicago").
const orgPresent = (expected, actual) => fieldPresent(expected, actual) || fieldPresent(String(expected ?? '').split(',')[0], actual);

function roleIndex(role, master) {
  return master.findIndex(entry => {
    const heading = entryHeading(entry);
    if (!heading.org && !heading.title) return false;
    // Which side of a comma is the employer is a guess when a title has a team in it
    // ("Research Fellow, Institute of Structural Mechanics"); either reading counts, because
    // the dates below still have to agree.
    const straight = orgPresent(role.org, heading.org) && (!role.title || fieldPresent(role.title, heading.title));
    const swapped = Boolean(role.title) && orgPresent(role.title, heading.org) && fieldPresent(role.org, heading.title);
    if (!straight && !swapped) return false;
    if (role.dates) {
      // Two titles held one after the other at one employer share a heading whose dates are
      // each range, separated by ";" ("Jan 2021 - Feb 2022; Aug 2019 - Dec 2020"): any of them is the role's.
      // Months count when both sides state them: "Apr 2023 - Jun 2023" is not "Jan 2023 - Mar 2023".
      if (!datesAgree(role, heading.dates)) return false;
    }
    return true;
  });
}

// Words of a source line an acronym in the master stands for: "GRR 88→94" states
// "gross revenue retention from 88% to 94%". Only an all-caps token of three to six
// letters counts, and only when the line has consecutive words with those initials.
function acronymCovered(sourceText, masterText) {
  const acronyms = [...new Set(String(masterText || '').match(/\b[A-Z]{3,6}\b/g) || [])].map(token => token.toLowerCase());
  const tokens = String(sourceText || '').toLowerCase().match(/[a-z]+/g) || [];
  const covered = new Set();
  for (const acronym of acronyms) {
    for (let start = 0; start + acronym.length <= tokens.length; start++) {
      if ([...acronym].every((letter, offset) => tokens[start + offset][0] === letter)) tokens.slice(start, start + acronym.length).forEach(token => covered.add(token));
    }
  }
  return covered;
}

// A result is present when the master states its numbers and most of its words in one
// row, or in up to three consecutive rows of the same role (a master may split one
// source line into separate bullets). Every number still has to be there.
function resultIndex(result, master) {
  const need = [...new Set(contentWords(result.text))];
  if (!need.length) return -1;
  const numbers = numbersOf(result.text);
  const headingKey = entry => JSON.stringify(entryHeading(entry));
  for (let start = 0; start < master.length; start++) {
    for (let width = 1; width <= 3 && start + width <= master.length; width++) {
      const group = master.slice(start, start + width);
      if (width > 1 && group.some(entry => headingKey(entry) !== headingKey(group[0]))) break;
      const text = group.map(entryText).join(' '), have = new Set(contentWords(text));
      const stands = acronymCovered(result.text, text);
      const hit = need.filter(word => have.has(word) || stands.has(word)).length / need.length;
      if (hit < 0.6) continue;
      const presentNumbers = allNumbers(text);
      if (numbers.every(number => presentNumbers.has(number))) return start;
    }
  }
  return employerResultIndex(result, master);
}

// A result the candidate told in the interview is a sentence of their own words, which the
// master rewords into short lines ("about 60 calls a day with a 4.8 out of 5 satisfaction
// score" becomes "Handled ~60 inbound calls per day." and "Earned 4.8/5 CSAT in 2018."). Its
// content is present when the sentence names an employer the master has and every key
// number it states is among that employer's lines. A denominator ("out of 5", "/5") is
// part of its score, not a number of its own; a number no line of that employer states is
// still missing.
const DENOMINATOR = /\bout of\s+\d[\d,]*(?:\.\d+)?|(?<=\d)\s*\/\s*\d[\d,]*(?:\.\d+)?/gi;
function employerResultIndex(result, master) {
  if (RESUME_SOURCE_IDS.has(result.sourceId)) return -1;
  const numbers = numbersOf(String(result.text || '').replace(DENOMINATOR, ' '));
  if (!numbers.length) return -1;
  const employers = new Map();
  master.forEach((entry, index) => {
    const org = clean(entryHeading(entry).org);
    if (!org) return;
    const key = normalize(org);
    if (!employers.has(key)) employers.set(key, { names: new Set([key, normalize(org.split(',')[0])]), first: key.split(' ')[0], indexes: [] });
    employers.get(key).indexes.push(index);
  });
  const text = ` ${normalize(result.text)} `;
  const firsts = [...employers.values()].map(item => item.first);
  for (const employer of employers.values()) {
    const named = [...employer.names].some(name => name && text.includes(` ${name} `))
      || (employer.first.length >= 6 && firsts.filter(first => first === employer.first).length === 1 && text.includes(` ${employer.first} `));
    if (!named) continue;
    const have = allNumbers(employer.indexes.map(index => entryText(master[index])).join(' '));
    if (numbers.every(number => have.has(number))) return employer.indexes[0];
  }
  return -1;
}

export function credentialIdentity(text) {
  return { tokens: [...new Set(identityTokens(text))], acronyms: acronymsOf(text) };
}

// The credential's own name in a stated sentence ("I earned a Lean Six Sigma Green
// Belt certification in 2019 after ..." names "Lean Six Sigma Green Belt"), or its
// shortest credential clause. A master entry holding every identity word of that name
// holds the credential, whatever context the sentence adds around it, so the
// deterministic repair's own row always satisfies the item it was added for.
function credentialNameTokens(text) {
  const named = String(text || '').match(CREDENTIAL_NAME);
  const name = named && /^[A-Z0-9]/.test(named[1].trim()) ? named[1].trim() : shortestClause(text);
  return [...new Set(identityTokens(name))];
}
export function credentialIndex(item, master) {
  const acronyms = acronymsOf(item.text);
  const need = [...new Set(identityTokens(item.text))];
  const name = credentialNameTokens(item.text);
  return master.findIndex(entry => {
    const text = entryText(entry), have = new Set(identityTokens(text));
    if (acronyms.length && acronyms.every(acronym => have.has(acronym))) {
      // A short acronym inside a longer credential name ("UX" in "Google UX Design
      // Certificate") must not match an unrelated role title ("UX Research Fellow").
      const acronymIsIdentity = need.length <= acronyms.length + 1;
      const credentialEntry = CREDENTIAL_HINT.test(text) || /educat|certif|licen[cs]|credential/i.test(String(entry?.section ?? ''));
      if (acronymIsIdentity || credentialEntry) return true;
    }
    if (name.length >= 2 && name.every(token => have.has(token))) return true;
    return need.length ? need.filter(token => have.has(token)).length / need.length >= 0.7 : false;
  });
}

// The degree's own name: its abbreviation or its words ("B.B.A." or "Bachelor of Business Administration"),
// found in the master entry's heading or text.
function degreeStated(item, entry) {
  const name = normalize(clean(item.core).split(/\s*,\s*/)[0]).replace(/ /g, '');
  const heading = entryHeading(entry), text = [entry?.text, heading.title, heading.org].filter(Boolean).join(' ');
  return DEGREE.test(text) || Boolean(name && normalize(text).replace(/ /g, '').includes(name));
}
function degreeIndex(item, master) {
  const parts = splitHeading(item.text);
  const org = item.org || (parts.length >= 2 ? parts[0] : '');
  const program = item.org ? item.core : parts.length >= 3 ? parts.slice(1, -1).join(' ') : parts.length === 2 ? parts[1] : (item.core || item.text);
  const fields = [...new Set(identityTokens(program).filter(token => !DEGREE_WORDS.has(token)))];
  return master.findIndex(entry => {
    const text = entryText(entry);
    if (org && !fieldPresent(org, entryHeading(entry).org) && !normalize(text).includes(normalize(org))) return false;
    const have = new Set(identityTokens(text));
    if (!fields.length) return !org || normalize(text).includes(normalize(org));
    // A degree stated by its own name ("B.B.A., Marketing") is not satisfied by a coursework
    // line that happens to say "Marketing": the master has to state the degree itself.
    if (item.core && item.org && !degreeStated(item, entry)) return false;
    const hits = fields.filter(token => have.has(token)).length;
    // A degree is present when its institution and at least one field token are
    // there; without an institution, most of its field words must be.
    return org ? hits >= 1 : hits / fields.length >= 0.6;
  });
}

const outcome = (item, index) => ({ ...item, present: index >= 0, index: index >= 0 ? index : null });

// `sources` is the app's candidate-source list ({id, text}), the same list the
// drafter and reviewer see. `master` is the master draft's resume array.
// The lines of the candidate's resume as the role parser numbers them (a right-aligned date joined to
// its title), and every dated role it reads, each with the line it was read from.
export function sourceRoleLines(sources) {
  const out = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!RESUME_SOURCE_IDS.has(source?.id)) continue;
    const items = { roles: [], certifications: [], degrees: [], results: [] };
    const text = sourceText(source);
    if (!text) continue;
    resumeItems(text, source.id, items);
    out.push({ sourceId: source.id, lines: cleanImportedText(text).text.split(/\r?\n/), roles: items.roles.filter(role => Number.isFinite(role.at)), gaps: items.gaps || [], allRoles: items.roles });
  }
  return out;
}
export { sectionOf };
export function masterCompleteness(sources, master) {
  const entries = Array.isArray(master) ? master : [];
  const source = sourceCompletenessItems(sources);
  const roles = source.roles.map(item => outcome(item, roleIndex(item, entries)));
  const certifications = source.certifications.map(item => outcome(item, credentialIndex(item, entries)));
  const degrees = source.degrees.map(item => outcome(item, degreeIndex(item, entries)));
  const results = source.results.map(item => outcome(item, resultIndex(item, entries)));
  const items = [...roles, ...certifications, ...degrees, ...results];
  const missing = items.filter(item => !item.present).map(item => ({ ...item, label: item.label || item.text }));
  const count = group => ({ total: group.length, present: group.filter(item => item.present).length, missing: group.filter(item => !item.present).length });
  return {
    roles, certifications, degrees, results, items, missing,
    counts: {
      total: items.length,
      present: items.length - missing.length,
      missing: missing.length,
      roles: count(roles),
      certifications: count(certifications),
      degrees: count(degrees),
      results: count(results),
    },
  };
}

// The deterministic last resort after the one retry: a credential the candidate's
// sources state, and a source role heading, are added to the master with their exact
// source sentence. The credential becomes a heading-only row when the sentence names
// the credential and its year in a strict pattern; otherwise its text is the shortest
// clause that names it. A role becomes a heading-only Experience row (the master may
// state a role it has no line for; a packet may not). Nothing is invented: a row is
// only added when a source contains its quote exactly.
const CREDENTIAL_NAME = /\b(?:earned|completed|finished|passed|obtained|received|gained|achieved|holds?|has|have)\s+(?:an?\s+|my\s+|the\s+)?(.+?)\s+(certification|certificate|licen[cs]e)\s+(?:in|since|during)\s+(?:[A-Za-z]+\s+)?((?:19|20)\d{2})\b/i;
const shortestClause = text => {
  const clauses = String(text || '').split(/[,;]|\s+(?:and|but|while|whereas|so)\s+/i).map(clause => clause.trim()).filter(Boolean);
  return clauses.filter(clause => CREDENTIAL_HINT.test(clause)).sort((a, b) => a.length - b.length)[0] || clean(text);
};
function exactQuote(sources, sourceId, candidate) {
  const wanted = clean(candidate);
  if (wanted.length < 8) return null;
  // The workflow's evidence gate checks the raw source text, so only a quote that
  // appears in it exactly can ground an added row.
  const source = (Array.isArray(sources) ? sources : []).find(item => item?.id === sourceId && String(item.text || '').includes(wanted));
  return source ? { sourceId, quote: wanted } : null;
}

// The same sentence may be deduped onto the resume because that source came first; a
// credential the candidate also told the app still counts as stated in a story.
function storyQuote(sources, candidate) {
  const wanted = clean(candidate);
  if (wanted.length < 8) return null;
  const source = (Array.isArray(sources) ? sources : []).find(item => STORY_SOURCE_IDS.has(item?.id) && String(item.text || '').includes(wanted));
  return source ? { sourceId: source.id, quote: wanted } : null;
}

// The duplicate-role safety net. A role the parser reports missing is still held when a
// master entry states the same job: the parser may have split the source line differently
// ("Smith, Jones & Co." read as "Jones & Co."), and injecting a second row would print the
// job twice. "The same job" needs both of:
//   - the same dates, months included whenever both sides state them ("Jan 2023 - Mar 2023"
//     is not "Apr 2023 - Jun 2023"); a year-only side matches a dated side by its years
//     only when the titles agree;
//   - the same role identity: titles that agree, with an employer that agrees or a field
//     named on the source line; or, when one side has no title, the same employer with the
//     exact same dates. Two different titles at one employer are two jobs, never one:
//     an "Engineer" then an "Analyst" at Acme in the same year are both kept.
const tokenIn = (field, line) => {
  const want = normalize(field);
  return want.length >= 2 && ` ${normalize(line)} `.includes(` ${want} `);
};
// 'exact' when start, end and every stated month agree; 'years' when only the years agree
// because one side states no months; '' when the dates differ.
function datesAgree(role, headingDates) {
  const stated = String(headingDates ?? '').split(/\s*;\s*/).map(part => readDates(part)).filter(Boolean);
  let best = '';
  for (const dates of stated) {
    if (dates.start !== role.start) continue;
    if (role.ongoing ? !dates.ongoing : (dates.ongoing || dates.end !== role.end)) continue;
    const roleMonths = role.startMonth != null || (!role.ongoing && role.endMonth != null);
    const headMonths = dates.startMonth != null || (!dates.ongoing && dates.endMonth != null);
    if (roleMonths && headMonths) {
      if ((role.startMonth ?? null) !== (dates.startMonth ?? null)) continue;
      if (!role.ongoing && (role.endMonth ?? null) !== (dates.endMonth ?? null)) continue;
      return 'exact';
    }
    if (!roleMonths && !headMonths) return 'exact';
    best = 'years';
  }
  return best;
}
const titlesAgree = (role, heading, line) => fieldPresent(role.title, heading.title) || fieldPresent(heading.title, role.title) || tokenIn(heading.title, line);
const orgsAgree = (role, heading, line) => orgPresent(role.org, heading.org) || orgPresent(heading.org, role.org)
  || tokenIn(heading.org, line) || tokenIn(String(heading.org ?? '').split(',')[0], line);
export function roleAlreadyHeld(role, master) {
  const line = [role?.line, role?.dateLine].filter(Boolean).join(' ');
  if (!line || !Number.isFinite(role?.start)) return false;
  return (Array.isArray(master) ? master : []).some(entry => {
    const heading = entryHeading(entry);
    if (!heading.org && !heading.title) return false;
    const dates = datesAgree(role, heading.dates);
    if (!dates) return false;
    const roleTitle = clean(role.title), headTitle = clean(heading.title);
    if (roleTitle && headTitle) {
      // Two stated titles: they must name the same job, never only a shared employer.
      if (!titlesAgree(role, heading, line)) return false;
      return orgsAgree(role, heading, line) || tokenIn(heading.title, line);
    }
    // One side has no title: only the same employer with the exact same dates is the same job.
    return dates === 'exact' && orgsAgree(role, heading, line);
  });
}

export function completeMasterResume(sources, master) {
  const entries = Array.isArray(master) ? [...master] : [];
  const report = masterCompleteness(sources, entries);
  const added = [];
  for (const item of report.missing) {
    // An earlier repair in this pass may already state this item (the resume's
    // "Salesforce Certified Associate (2025)" and the same credential told in chat).
    if (item.kind === 'credential' && credentialIndex(item, entries) >= 0) continue;
    if (item.kind === 'credential') {
      // The sentence may be attributed to the resume after dedupe; it is still the
      // candidate's statement, and the exact quote is what makes the row safe.
      const stated = exactQuote(sources, item.sourceId, item.text) || exactQuote(sources, item.sourceId, item.label)
        || storyQuote(sources, item.text) || storyQuote(sources, item.label);
      if (!stated) continue;
      const named = stated.quote.match(CREDENTIAL_NAME);
      // A heading-only row only when the sentence names the credential cleanly: its
      // name starts with a capital, not a leading adjective such as "active".
      const cleanName = named && /^[A-Z0-9]/.test(named[1].trim()) ? named[1].trim() : '';
      const noun = named ? named[2].charAt(0).toUpperCase() + named[2].slice(1).toLowerCase() : '';
      entries.push(cleanName
        ? { section: 'Certifications', heading: { org: cleanName, title: noun, location: '', dates: named[3] }, text: '', evidence: [stated] }
        : { section: 'Certifications', heading: null, text: shortestClause(stated.quote), evidence: [stated] });
      added.push(entries.at(-1));
    } else if (item.kind === 'degree' && item.core) {
      // A degree the sources state goes back in as its own Education row.
      const quote = exactQuote(sources, item.sourceId, item.core) || exactQuote(sources, item.sourceId, item.text);
      if (!quote) continue;
      if (item.org) {
        // The school's lines already sit under a heading with its name and no degree: that heading
        // gets the degree (and the date), so the school is printed once, degree first.
        const sameSchool = entries.map((entry, index) => ({ entry, index })).filter(({ entry }) => /educat|training|school|university|college/i.test(String(entry?.section ?? ''))
          && entry?.heading && typeof entry.heading === 'object' && fieldPresent(item.org, entry.heading.org) && !clean(entry.heading.title));
        if (sameSchool.length) {
          for (const { entry, index } of sameSchool) entries[index] = { ...entry, heading: { ...entry.heading, title: item.core, dates: clean(entry.heading.dates) || item.dates || '' } };
          added.push(entries[sameSchool[0].index]);
          continue;
        }
        const base = { section: 'Education', evidence: [quote] };
        entries.push(item.dates
          ? { ...base, heading: { org: item.org, title: item.core, location: '', dates: item.dates }, text: '' }
          : { ...base, heading: { org: item.org, title: '', location: '', dates: '' }, text: item.core });
        added.push(entries.at(-1));
      } else {
        entries.push({ section: 'Education', heading: null, text: item.core, evidence: [quote] });
        added.push(entries.at(-1));
      }
    } else if (item.kind === 'result' && item.sectionTitle && RESUME_SOURCE_IDS.has(item.sourceId)) {
      // A line of the candidate's own publications, patents, awards or teaching list: the list is
      // part of the master, so a line the draft left out comes back word for word under its section.
      const quote = exactQuote(sources, item.sourceId, item.text);
      if (!quote) continue;
      entries.push({ section: item.sectionTitle, heading: null, text: item.text, evidence: [quote] });
      added.push(entries.at(-1));
    } else if (item.kind === 'role') {
      // A heading must be read with confidence from the source: a role with no employer
      // or no dates is reported, never added as a row the reviewer would reject.
      if (!item.org || !item.dates) continue;
      if (roleAlreadyHeld(item, entries)) continue;
      const stated = exactQuote(sources, item.sourceId, item.line) || exactQuote(sources, item.sourceId, item.dateLine) || exactQuote(sources, item.sourceId, item.label);
      if (!stated) continue;
      entries.push({ section: 'Experience', heading: { org: item.org, title: item.title, location: item.location || '', dates: item.dates }, text: '', evidence: [stated] });
      added.push(entries.at(-1));
    }
  }
  return { resume: entries, added, completeness: masterCompleteness(sources, entries) };
}
