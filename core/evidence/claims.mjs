// Checks a sentence against the records it rests on. Deterministic and small: it looks
// for the few things that turn a true line into a false one, and names what it found.
import { comparable, escapeRegExp, normalizeText, quoteIn, sameText, stripInlineMarks, words } from '../text.mjs';

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100, dozen: 12 };
const SCALE = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };
const NUMBER = /(?<![\p{L}\p{N}.])([$€£¥]?)\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s?(k|mm|m|bn|b|thousand|million|billion)(?![\p{L}\p{N}]))?\s?(%|percent\b|percentage points?\b|x\b|°[CF]\b|(?:mm|cm|km|kg|mg|ms|kWh|kW|MHz|GHz|kHz|Hz|psi|MPa|kPa|rpm|GB|MB|TB|KB)\b)?(\+)?/giu;
// { raw, value, unit } for each figure, so "$1.2 million" and "$1.2M" are one number and
// "12%" is never supported by "12 people", and "10 ms" never matches "10 kg".
export function numbersIn(text) {
  const source = normalizeText(stripInlineMarks(text)), found = [];
  for (const m of source.matchAll(NUMBER)) {
    const suffix = m[4] || '';
    // Keep "mm" as millimeter when no currency prefix and explicitly lowercase "mm" with a space or unit context,
    // while "$10MM" stays million.
    const isMillimeter = !m[1] && !suffix && m[3] === 'mm';
    const scale = m[3] && !isMillimeter ? SCALE[m[3].toLowerCase()] : 1;
    const value = Number(m[2].replaceAll(',', '')) * scale;
    const unit = m[1] ? 'money'
      : /^(?:%|percent)/i.test(suffix) ? 'percent'
        : /^x$/i.test(suffix) ? 'times'
          : isMillimeter ? 'mm'
            : suffix ? suffix.toLowerCase() : '';
    // C++, S3, ISO 27001-style names are words, not claims of quantity.
    found.push({ raw: m[0].trim(), value, unit, at: m.index });
  }
  for (const m of source.toLowerCase().matchAll(/\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|dozen|hundred)\b/g)) found.push({ raw: m[0], value: WORDS[m[1]], unit: '', at: m.index, word: true });
  return found;
}
const sameNumber = (a, b) => a.value === b.value && (a.unit === b.unit || (a.unit === '' && b.unit === '') );

// 3 owned it, 2 made it, 1 took part. Used only to notice a step up, never to push one.
const TIERS = [
  [3, /\b(?:led|leads?|leading|owned|owns|owning|headed|heads|directed|directs|managed|manages|managing|founded|spearheaded|championed|drove|oversaw|oversees|orchestrated|architected|ran)\b/],
  [2, /\b(?:built|builds|building|created|creates|designed|designs|developed|develops|launched|launches|implemented|implements|wrote|writes|delivered|delivers|established|introduced|produced|automated|negotiated|redesigned|rebuilt)\b/],
  [1, /\b(?:helped|helps|helping|supported|supports|supporting|assisted|assists|assisting|contributed|contributes|participated|worked (?:on|with)|collaborated|partnered|involved in|part of)\b/],
];
export function ownershipTier(text) {
  const t = comparable(text);
  // "Helped lead" is taking part, whatever verb comes after it.
  if (TIERS[2][1].test(t) && t.search(TIERS[2][1]) <= Math.min(...[TIERS[0][1], TIERS[1][1]].map(rx => { const at = t.search(rx); return at < 0 ? Infinity : at; }))) return 1;
  return TIERS.find(([, rx]) => rx.test(t))?.[0] || 0;
}
export const ownershipOf = text => ({ 3: 'led', 2: 'made', 1: 'took part' })[ownershipTier(text)] || null;

const LEVELS = /\b(?:senior|principal|staff|director|head of|vice president|vp|chief|executive|expert|mastery|world-class|extensive|deep expertise|proven track record|decades?|years of experience)\b/g;
const COMMON = new Set('i my me we our the a an and or of to in on at by for with from as into over per via is are was were be been has have had this that these those it its their they he she you your not no new more most best while when where which who what how also than then so if but each every all both other such only own same up out off down about after before between during through under'.split(' '));
// Named things a line leans on: tools, products, employers, certifications.
export function namesIn(text) {
  const source = normalizeText(stripInlineMarks(text)), names = new Set();
  for (const m of source.matchAll(/(?<![\p{L}\p{N}])[\p{L}][\p{L}\p{N}]*(?:[.+#/&-][\p{L}\p{N}+#]+|[+#]+)*/gu)) {
    const word = m[0], before = source.slice(0, m.index).trimEnd();
    const starts = !before || /[.!?:;"(]$/.test(before);
    const shouty = /^(?=.*\p{Lu}.*\p{Lu})|[+#]|\p{L}\d|\p{Ll}\p{Lu}/u.test(word);
    if (shouty || (/^\p{Lu}/u.test(word) && !starts)) if (!COMMON.has(word.toLowerCase())) names.add(word);
  }
  return [...names];
}
const inEvidence = (name, evidence) => evidence.some(text => quoteIn(text, name) || quoteIn(text.replace(/[-/]/g, ' '), name.replace(/[-/]/g, ' ')));

const FIRST_PERSON = /\b(?:i|i've|i'd|i'm|my|me|we|our)\b/i;
const GENERIC = ['results-driven', 'results driven', 'team player', 'proven track record', 'passionate about', 'dynamic professional', 'detail-oriented', 'hard-working', 'self-starter', 'go-getter', 'think outside the box', 'synergy', 'leverage my skills', 'fast-paced environment', 'i am excited to apply', 'perfect fit'];

export const RATINGS = ['balanced', 'undersold', 'stretched', 'unsupported'];
const worse = (a, b) => RATINGS.indexOf(a) > RATINGS.indexOf(b) ? a : b;

// claim: the sentence. linked: the records it says it rests on. record: every other
// non-private record. posting: the job text, whose own facts may be repeated about the
// employer but never claimed by the candidate. letter: allows naming the employer.
export function checkClaim(claim, { linked = [], record = [], posting = '', employer = [], letter = false } = {}) {
  const signals = [];
  const add = (kind, rating, detail) => { if (!signals.some(s => s.kind === kind && s.detail === detail)) signals.push({ kind, rating, detail }); };
  if (linked.some(text => sameText(text, claim))) return { rating: 'balanced', signals };
  const basis = linked.length ? linked : record;
  const own = basis.flatMap(numbersIn), all = record.flatMap(numbersIn), job = numbersIn(posting);
  for (const sentence of sentences(claim)) {
    const aboutEmployer = letter && !FIRST_PERSON.test(sentence.replace(/\b(?:your|yours)\b/gi, '')) ;
    for (const n of numbersIn(sentence)) {
      if (own.some(o => sameNumber(o, n))) continue;
      // "how your two yards plan the day" is about them, even in a sentence that starts with "I".
      const theirs = letter && (aboutEmployer || new RegExp(`\\b(?:your|you|${employer.flatMap(e => words(e)).filter(w => w.length > 3).map(escapeRegExp).join('|') || 'your'})\\b[^,;.]{0,30}$`, 'i').test(normalizeText(sentence).slice(0, n.at)));
      if (theirs && job.some(o => sameNumber(o, n))) continue;
      if (n.word && !own.length) { if (basis.some(text => quoteIn(text, n.raw))) continue; }
      if (all.some(o => sameNumber(o, n))) add('number-moved', 'stretched', `“${n.raw}” belongs to a different line in your record.`);
      else {
        const near = own.find(o => o.unit === n.unit && o.value > 0 && Math.abs(o.value - n.value) / o.value <= 0.25);
        add('number-unknown', 'unsupported', near ? `“${n.raw}” is not in your record (your record says “${near.raw}”).` : `“${n.raw}” is not in your record.`);
      }
    }
    for (const name of namesIn(sentence)) {
      if (inEvidence(name, basis) || inEvidence(name, record)) continue;
      if (employer.some(text => quoteIn(text, name))) continue;
      if (aboutEmployer && quoteIn(posting, name)) continue;
      if (quoteIn(posting, name)) add('from-posting', 'unsupported', `“${name}” is in the job posting but not in your record.`);
      else if (!letter) add('name-unknown', 'unsupported', `“${name}” is not in your record.`);
    }
  }
  if (linked.length) {
    const tier = ownershipTier(claim), stated = Math.max(...linked.map(ownershipTier));
    // Within one role a letter may join two lines; the strongest one sets the ceiling.
    if (tier > stated && stated > 0 && tier > 1) add('ownership-raised', 'stretched', `Says you ${tier === 3 ? 'led' : 'built'} it; your record says you ${stated === 1 ? 'took part' : 'built it'}.`);
    const levels = comparable(claim).match(LEVELS) || [];
    for (const level of levels) if (!record.some(text => quoteIn(text, level))) add('level-raised', 'stretched', `“${level}” is not in your record.`);
    if (!letter && linked.length === 1 && own.length && !numbersIn(claim).length) add('result-dropped', 'undersold', `Leaves out ${own.slice(0, 2).map(n => `“${n.raw}”`).join(' and ')} from your record.`);
  }
  for (const phrase of GENERIC) if (quoteIn(claim, phrase)) add('generic', 'balanced', `“${phrase}” could describe anyone.`);
  return { rating: signals.reduce((r, s) => worse(r, s.rating), 'balanced'), signals };
}
export const sentences = text => normalizeSentences(text).filter(Boolean);
const normalizeSentences = text => String(text ?? '').split(/\n+/).flatMap(p => p.split(/(?<=[.!?])\s+(?=["'“‘(]?\p{Lu}|\d)/u)).map(s => s.trim());

// A rewrite keeps the facts when no figure or name appears, vanishes or changes. Word
// choice, order, length and punctuation are free to change: that is what a rewrite is.
export function keepsFacts(before, after) {
  const a = numbersIn(before), b = numbersIn(after);
  const lost = a.filter(n => !b.some(m => sameNumber(n, m))), gained = b.filter(n => !a.some(m => sameNumber(n, m)));
  if (lost.length) return { ok: false, reason: `drops ${lost[0].raw}` };
  if (gained.length) return { ok: false, reason: `adds ${gained[0].raw}` };
  const newName = namesIn(after).find(name => !quoteIn(before, name) && !words(before).includes(comparable(name)));
  if (newName) return { ok: false, reason: `adds ${newName}` };
  if (ownershipTier(after) > ownershipTier(before) && ownershipTier(before) > 0) return { ok: false, reason: 'claims more ownership' };
  return { ok: true };
}
