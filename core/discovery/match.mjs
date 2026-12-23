// Does a posting match what the candidate is looking for? Whole words only, so "intern"
// never finds "Internal Audit" and "art" never finds "Smart".
import { comparable, escapeRegExp } from '../text.mjs';

export const STATES = { al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california', co: 'colorado', ct: 'connecticut', de: 'delaware', dc: 'district of columbia', fl: 'florida', ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana', ia: 'iowa', ks: 'kansas', ky: 'kentucky', la: 'louisiana', me: 'maine', md: 'maryland', ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi', mo: 'missouri', mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'new hampshire', nj: 'new jersey', nm: 'new mexico', ny: 'new york', nc: 'north carolina', nd: 'north dakota', oh: 'ohio', ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania', ri: 'rhode island', sc: 'south carolina', sd: 'south dakota', tn: 'tennessee', tx: 'texas', ut: 'utah', vt: 'vermont', va: 'virginia', wa: 'washington', wv: 'west virginia', wi: 'wisconsin', wy: 'wyoming' };
const REMOTE = /\b(?:remote|anywhere|work from home|wfh|distributed)\b/;

const list = value => (Array.isArray(value) ? value : String(value || '').split(/[,;\n|]/)).map(v => comparable(v)).filter(Boolean);
const phrase = term => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term).replace(/(?:\\? |-)+/g, '[\\s\\-/,]+')}(?:e?s)?(?![\\p{L}\\p{N}])`, 'u');

// "product manager, -intern": any wanted phrase, and none of the excluded ones. The minus
// is read before normalising, which would take it for a bullet.
function titleTerms(filter) {
  const raw = (Array.isArray(filter) ? filter : String(filter || '').split(/[,;\n|]/)).map(v => String(v).trim());
  const excluded = v => /^[-\u2013\u2212]\s*\S/.test(v);
  return { unwanted: list(raw.filter(excluded)), wanted: list(raw.filter(v => !excluded(v))) };
}
export function titleMatches(title, filter) {
  const text = comparable(title), { wanted, unwanted } = titleTerms(filter);
  if (unwanted.some(t => phrase(t).test(text))) return false;
  return !wanted.length || wanted.some(t => phrase(t).test(text));
}
export const searchTerms = filter => titleTerms(filter).wanted;

// "Boston, remote" is two acceptable places. "Boston, MA, remote" is also two: a state
// code belongs to the city before it.
export function parsePlaces(value) {
  const places = [];
  for (const token of list(value).flatMap(v => v.split(/\s+or\s+/)).map(v => v.trim()).filter(Boolean)) {
    const previous = places.at(-1);
    if (STATES[token] && previous?.city && !previous.state) { previous.state = token; continue; }
    if (REMOTE.test(token)) places.push({ remote: true });
    else if (STATES[token]) places.push({ region: token });
    else places.push({ city: token });
  }
  return places;
}
// A two-letter code counts after a comma, on its own, or as the last word: "Austin, TX",
// "TX", "Cedar Park TX". Never as an ordinary word: "work in Paris" is not Indiana.
const code = (text, c) => new RegExp(`(?:^|[,(/-]\\s*)${c}(?=$|[,\\s);/-])|\\s${c}$`).test(text);
const namesState = (text, state) => code(text, state) || phrase(STATES[state]).test(text);
export function locationMatches(location, wanted) {
  const places = parsePlaces(wanted);
  if (!places.length) return { match: true, unknown: false };
  const text = comparable(location);
  // A posting that states no place cannot be ruled out; the caller shows it as unknown.
  if (!text) return { match: true, unknown: true };
  // A posting open in several places matches when any one of them does.
  const parts = text.split(/\s*[;|]\s*|\s+or\s+/).filter(Boolean);
  const match = places.some(place => parts.some(part => {
    if (place.remote) return REMOTE.test(part);
    if (place.region) return namesState(part, place.region);
    if (!phrase(place.city).test(part)) return false;
    if (!place.state || namesState(part, place.state)) return true;
    // "Portland, ME" does not match "Portland, OR"; "Portland" alone still might.
    return !Object.keys(STATES).some(state => state !== place.state && code(part, state) && !comparable(place.city).split(/\W+/).includes(state));
  }));
  return { match, unknown: false };
}
