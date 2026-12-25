// Wording checks and the humanizer. Rules first, a model only when there is something to fix.
import { quoteIn } from '../text.mjs';
import { keepsFacts, sentences } from '../evidence/claims.mjs';

const STOCK = ['additionally', 'align with', 'aligns with', 'bolster', 'crucial', 'deep dive', 'delve', 'enduring', 'ever-evolving', 'fostering', 'garner', 'game-changer', 'holistic', 'interplay', 'intricate', 'landscape', 'leverage', 'leveraging', 'meticulous', 'moreover', 'pivotal', 'robust', 'seamless', 'seamlessly', 'showcase', 'showcasing', 'spearheaded', 'synergy', 'tapestry', 'testament', 'underscore', 'underscores', 'utilize', 'utilized', 'vibrant', 'passionate about', 'thrilled', 'excited to apply', 'resonates with', 'proven track record', 'results-driven'];
export function tells(text) {
  const t = String(text || ''), out = [];
  if (/\s[—–]\s|\w—\w| -- /.test(t)) out.push('a long dash');
  if (/\bnot (?:just|only|merely|simply)\b[^.]*\bbut\b|\b(?:isn't|is not|it's not)\b[^.]{0,60}[,;—]\s*it(?:'s| is)\b/i.test(t)) out.push('“not just this but that”');
  for (const phrase of STOCK) if (quoteIn(t, phrase)) out.push(`“${phrase}”`);
  if (/\b(?:i hope this helps|let me know if|certainly!|great question|feel free to)\b/i.test(t)) out.push('a chatbot sign-off');
  if (/,\s+(?:highlighting|underscoring|reflecting|demonstrating|showcasing|ensuring|enabling)\b[^.]*\.$/i.test(t)) out.push('a trailing “-ing” claim');
  return out;
}

export const HUMANIZE = `Rewrite each item in INPUT.items so it reads like a specific person wrote it. Return {"items": [{"id": string, "text": string}]} with every id.
Keep every fact, number, name, date and degree of ownership exactly. Add nothing. Keep "no", "not" and "never" where they are.
Use plain verbs and concrete nouns. Vary sentence length. Cut throat-clearing, sales words, lists of three for rhythm, "not just X but Y", em dashes, and trailing "-ing" phrases that claim importance. Do not add slang, jokes or enthusiasm that is not there. Leave an item alone if it already reads well.
Items with "kind": "resume" stay resume lines: no "I", same tense, about the same length. Items with "kind": "letter" are first person and may use contractions. When INPUT.voice is present, it is the candidate's own writing: match its sentence length, formality and habits, and never copy its content.`;

const NEGATION = /\b(?:not|never|no|none|nor|neither|without|cannot)\b|n't\b/gi;
const negations = text => (String(text).replace(/\bnot (?:just|only|merely|simply)\b/gi, ' ').match(NEGATION) || []).length;
// Whether a rewrite may replace the original. It may change any word it likes; it may not
// change a figure, a name, who did it, or a yes into a no.
export function acceptRewrite(before, after) {
  const text = String(after ?? '').trim();
  if (!text) return { ok: false, reason: 'came back empty' };
  if (text.length > before.length * 1.6 + 60) return { ok: false, reason: 'grew too long' };
  if (negations(before) !== negations(text)) return { ok: false, reason: 'changes a “not”' };
  return keepsFacts(before, text);
}
// One bad sentence costs that sentence, not the paragraph and never the letter.
export function mergeRewrite(before, after) {
  const whole = acceptRewrite(before, after);
  if (whole.ok) return { text: String(after).trim(), changed: String(after).trim() !== before, kept: [] };
  const a = sentences(before), b = sentences(after);
  if (a.length < 2 || a.length !== b.length) return { text: before, changed: false, kept: [whole.reason] };
  const kept = [], text = a.map((s, i) => { const r = acceptRewrite(s, b[i]); if (r.ok) return b[i]; kept.push(r.reason); return s; }).join(' ');
  return { text, changed: text !== before, kept };
}

// ---- Letter sentences that only repeat the resume -----------------------------------
const STOP = new Set('a an the and or but nor so yet if then than that this these those i me my we us our you your he she it its they them their to of in on at by for with from as into about over under again is are was were be been being am do does did have has had can could will would shall should may might must not no'.split(' '));
const content = value => (String(value ?? '').toLowerCase().replace(/['’]/g, '').match(/[a-z0-9]+/g) || []).filter(w => !STOP.has(w));
export const MIN_OVERLAP = 8;
function sharedRun(a, b) {
  let best = 0, previous = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) { const row = new Array(b.length + 1).fill(0); for (let j = 1; j <= b.length; j++) if (a[i - 1] === b[j - 1]) best = Math.max(best, row[j] = previous[j - 1] + 1); previous = row; }
  return best;
}
export function repeatsResume(paragraph, resumeLines) {
  const lines = resumeLines.map(content).filter(l => l.length >= MIN_OVERLAP);
  return sentences(paragraph).filter(s => { const w = content(s); return w.length >= MIN_OVERLAP && lines.some(l => sharedRun(w, l) >= MIN_OVERLAP); });
}
