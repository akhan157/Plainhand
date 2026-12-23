// Terms a posting asks for, read from its own words.
import { escapeRegExp } from '../text.mjs';

// Does the term appear as a whole token (so "C" is not "Cassandra", "Java" is not "JavaScript")?
export function hasTerm(text, term) {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`, 'iu').test(text);
}

const CUES = /\b(?:experience (?:with|in|using)|proficien(?:t|cy) (?:in|with)|familiar(?:ity)? with|knowledge of|skills? in|expertise in|hands-on with|working with|tools? (?:such as|like)|technologies (?:such as|like|including)|such as|including|e\.g\.,?|using)\s+([^.\n;:]{3,160})/gi;
const STOP = new Set(('a an the and or of to in on for with we you our your is are be as at by from this that these those will can may must should have has also etc more other any all new strong good great excellent ability able work team teams role roles job company years year experience skills skill knowledge understanding communication problem solving environment fast paced degree bachelor master students student equal opportunity employer us usa uk eu eeo pto id ok it hr ceo cto vp phd bs ms ba ma mba am pm ai i ii iii iv about what who why how when where while within across using use used such including include includes etc').split(' '));
const SHAPED = [
  /\b[A-Za-z][A-Za-z0-9]*(?:[.+#][A-Za-z0-9+#]+)+/g, // Node.js, C++, ASP.NET
  /\b[A-Za-z]{1,3}(?:\+\+|#)(?![A-Za-z])/g, // C++, C#
  /\b[A-Z]{2,3}\/[A-Z]{2,3}\b/g, // CI/CD, CAD/CAM
  /\b[a-z]+[A-Z][A-Za-z0-9]+\b/g, // iOS-style, camelCase
  /\b[A-Z][a-z]+[A-Z][A-Za-z0-9]*\b/g, // JavaScript, PostgreSQL, SolidWorks
  /\b[A-Z]{2,6}\d?\b/g, // SQL, AWS, CAD, FEA
];
const clean = term => term.replace(/^[\s"'(\[]+|[\s"')\].,]+$/g, '').replace(/\.$/, '');
const plausible = term => {
  if (term.length < 2 || term.length > 40) return false;
  const parts = term.toLowerCase().split(/\s+/);
  if (parts.length > 3 || STOP.has(parts[0]) || STOP.has(parts.at(-1)) || parts.every(p => STOP.has(p))) return false;
  return /\p{L}/u.test(term);
};

export function extractKeywords(posting, { limit = 30 } = {}) {
  const text = String(posting ?? '');
  const seen = new Map();
  const add = raw => { const term = clean(raw); const key = term.toLowerCase(); if (plausible(term) && !seen.has(key)) seen.set(key, term); };
  for (const match of text.matchAll(CUES)) {
    for (const item of match[1].split(/\s+(?:is|are|will|would|can|should|must)\b/i)[0].split(/,|\band\b|\bor\b|\/|\bas well as\b|\(|\)/i)) add(item.trim());
  }
  for (const pattern of SHAPED) for (const match of text.matchAll(pattern)) add(match[0]);
  return [...seen.values()].slice(0, limit);
}
