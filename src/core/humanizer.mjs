import { readFileSync } from 'node:fs';
import { numberOccurrences } from './calibration.mjs';

const RULES_PATH = new URL('./humanizer-rules.md', import.meta.url);
let cachedRules = null;
let cachedVersion = null;

export function humanizerRules() {
  if (cachedRules === null) {
    const raw = readFileSync(RULES_PATH, 'utf8');
    cachedVersion = raw.match(/version:\s*["']?([^"'\n]+)["']?/i)?.[1]?.trim() || 'unknown';
    cachedRules = raw.replace(/^---[\s\S]*?---\s*/, '').trim();
  }
  return { version: cachedVersion, rules: cachedRules };
}

const AI_WORDS = [
  'additionally', 'align with', 'bolstered', 'crucial', 'deep dive', 'delve', 'enduring',
  'enhance', 'garner', 'interplay', 'intricate', 'landscape', 'meticulous', 'pivotal',
  'robust', 'showcase', 'showcasing', 'tapestry', 'testament', 'underscore', 'vibrant',
  'fostering', 'leveraging', 'seamless', 'spearheaded', 'passionate about', 'thrilled',
];

export function aiTells(text) {
  const t = String(text ?? '');
  const lower = t.toLowerCase();
  const tells = [];
  if (/[—–]| -- /.test(t)) tells.push('dash');
  if (/\bnot (?:just|only|merely)\b[^.]*\bbut\b|\bit'?s not\b[^.]*,\s*it'?s\b/i.test(t)) tells.push('not-x-but-y');
  for (const w of AI_WORDS) {
    if (new RegExp(`(^|[^a-z])${w}([^a-z]|$)`, 'i').test(lower)) tells.push(`word:${w}`);
  }
  if (/\b(?:i hope this helps|let me know if|certainly!|great question|feel free to)\b/i.test(t)) tells.push('chatbot');
  return tells;
}

const MEASUREMENT_UNIT = /^\s*(mm|cm|km|m²|m³|kg|mg|g|mL|L|kWh|kW|MHz|GHz|kHz|Hz|psi|MPa|kPa|Pa|rpm|°[CF]|°)(?![\p{L}\p{N}])/u;
const numericMultiset = text => numberOccurrences(text)
  .map(n => {
    const unit = MEASUREMENT_UNIT.exec(text.slice(n.index + n.raw.length))?.[1] || '';
    return `${n.token}${unit}`;
  })
  .sort()
  .join('|');

const NEGATION = /\b(?:not|never|no|none|nor|neither|without|cannot)\b|n['’]t\b/gi;
const slotsOf = text => (String(text).match(/\{(company|role)\}/g) || []).sort().join(',');

/**
 * Fact-preserving rewrite guard:
 * - Compares MULTISET of unit-bearing numbers so reordering sentences for better flow
 *   does NOT silently discard the humanizer pass.
 * - Preserves {company}/{role} slots and prevents dropping a real factual negation.
 */
export function safeRewrite(original, rewritten) {
  if (typeof rewritten !== 'string' || !rewritten.trim()) return 'empty';
  if (numericMultiset(original) !== numericMultiset(rewritten)) return 'numbers changed';
  if (slotsOf(original) !== slotsOf(rewritten)) return 'slots changed';
  const origNeg = (String(original).replace(/\bnot (?:just|only|merely)\b/gi, ' ').match(NEGATION) || []).length;
  const newNeg = (String(rewritten).replace(/\bnot (?:just|only|merely)\b/gi, ' ').match(NEGATION) || []).length;
  if (origNeg > 0 && newNeg === 0) return 'negation dropped';
  if (origNeg === 0 && newNeg > 0) return 'negation added';
  if (rewritten.length > original.length * 1.55 + 100) return 'grew too long';
  return null;
}

export function applyHumanizedItems(items, rewrittenList = []) {
  const byId = new Map();
  for (const r of Array.isArray(rewrittenList) ? rewrittenList : []) {
    if (r && typeof r.id === 'string' && typeof r.text === 'string' && !byId.has(r.id)) {
      byId.set(r.id, r.text.trim());
    }
  }
  const results = [];
  let changed = 0;
  const kept = [];
  for (const item of items) {
    const next = byId.get(item.id);
    if (!next) {
      results.push({ ...item });
      kept.push({ id: item.id, reason: 'not returned' });
      continue;
    }
    const problem = safeRewrite(item.text, next);
    if (problem) {
      results.push({ ...item });
      kept.push({ id: item.id, reason: problem });
      continue;
    }
    if (next !== item.text) changed++;
    results.push({ ...item, text: next });
  }
  return {
    items: results,
    report: {
      version: humanizerRules().version,
      changed,
      kept,
      tellsBefore: items.flatMap(i => aiTells(i.text)).length,
      tellsAfter: [...new Set(results.flatMap(i => aiTells(i.text)))],
    },
  };
}
