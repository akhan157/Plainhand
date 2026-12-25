// One normaliser for every place Plainhand compares words with a source.
// Curly quotes, en and em dashes, odd spaces, ligatures and line-wrap hyphens are
// typography, not content: a quote that differs only in those is still the same quote.
import { createHash } from 'node:crypto';

const SINGLE = /[\u2018\u2019\u201A\u201B\u2032\u02BC\uFF07`\u00B4]/g;
const DOUBLE = /[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB\uFF02]/g;
const DASH = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;
const INVISIBLE = /[\u00AD\u200B-\u200D\u2060\uFEFF]/g;

export function stripInlineMarks(value) {
  return String(value ?? '')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/(?<!\*)\*([^*\s\n](?:[^*\n]*?[^*\s\n])?)\*(?!\*)/g, '$1');
}

export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .replace(SINGLE, "'").replace(DOUBLE, '"').replace(DASH, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

// For comparison only: case, inline bold/italic marks, spacing around dashes, list
// markers and a closing full stop carry no meaning.
export function comparable(value) {
  return normalizeText(stripInlineMarks(value))
    .toLowerCase()
    .replace(/^[-*\u2022\u25AA\u25E6\u00B7]\s*/, '')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+([,.;:!?%)])/g, '$1')
    .replace(/[.;,]+$/, '')
    .trim();
}
export const sameText = (a, b) => comparable(a) === comparable(b);

const wordChar = c => c !== undefined && /[\p{L}\p{N}]/u.test(c);
// Whether a source really contains a quote, as whole words: "grew sales 1" is not in
// "grew sales 12%", and "$1" is not in "$1.5M".
export function quoteIn(source, quote) {
  const hay = comparable(source), needle = comparable(quote);
  if (needle.length < 2) return false;
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
    const before = hay[at - 1], first = needle[0], last = needle.at(-1), after = hay[at + needle.length], next = hay[at + needle.length + 1];
    if (wordChar(before) && wordChar(first)) continue;
    if (wordChar(after) && wordChar(last)) continue;
    if (/\d/.test(last) && /[.,]/.test(after || '') && /\d/.test(next || '')) continue;
    if (/\d/.test(first) && /[.,]/.test(before || '') && /\d/.test(hay[at - 2] || '')) continue;
    return true;
  }
  return false;
}

export const words = value => comparable(value).match(/[\p{L}\p{N}][\p{L}\p{N}+#./]*[\p{L}\p{N}+#]|[\p{L}\p{N}]/gu) || [];

export const escapeRegExp = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Stable content hash: object keys sorted, undefined dropped, bytes hashed as they are.
export function digest(value) {
  const hash = createHash('sha256');
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return hash.update(value).digest('hex');
  return hash.update(typeof value === 'string' ? value : stable(value)).digest('hex');
}
function stable(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
}
