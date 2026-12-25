// What may leave this computer. Every request to every AI provider passes through here:
// the whole payload is cleaned as a tree, then serialized, then the finished text is
// checked again. If anything private is still in it, nothing is sent.
import { comparable, escapeRegExp, normalizeText, words } from '../text.mjs';
import { numbersIn } from '../evidence/claims.mjs';
import { isPrivate, isPrivateRole } from '../evidence/facts.mjs';
import { UserError } from '../workspace.mjs';

export const REMOVED = '[private]';
const RUN = 5;
const phraseRx = phrase => {
  const body = escapeRegExp(comparable(phrase)).replace(/\\?-/g, '[-\\s]?').replace(/ /g, '\\s+').replace(/'/g, "'?");
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'giu');
};
const runsOf = text => { const w = words(text), out = []; for (let i = 0; i + RUN <= w.length; i++) out.push(w.slice(i, i + RUN).join(' ')); return out; };

// A phone number however it is written: with or without its country code, trunk 0 or extension.
const GAP = '[^\\p{L}\\p{N}]{0,3}';
function phonePatterns(phone) {
  const main = String(phone || '').replace(/(?:x|ext\.?|extension|#)\s*\d+\s*$/i, '').replace(/\(0\)/g, ''), digits = main.replace(/\D/g, '');
  const cores = new Set([digits, digits.replace(/^0+/, '')]);
  if (digits.length > 10) cores.add(digits.slice(-10));
  if (/^\s*(?:\+|00)/.test(main)) for (const n of [1, 2, 3]) cores.add(digits.replace(/^00/, '').slice(n));
  return [...cores].filter(core => core.length >= 7).sort((a, b) => b.length - a.length)
    .map(core => new RegExp(`(?<!\\d)(?:\\+?\\d{1,3}${GAP})?(?:0${GAP})?${[...core].join(GAP)}(?!\\d)`, 'giu'));
}

export function createGuard(state) {
  const patterns = [], runs = new Set(), figures = [];
  const allowedText = [...state.facts.filter(f => !isPrivate(state, f)).map(f => f.text), ...state.roles.filter(r => !isPrivateRole(state, r)).map(r => [r.title, r.org].join(' '))];
  const allowedRuns = new Set(allowedText.flatMap(runsOf)), allowed = allowedText.map(comparable);
  const allowedNumbers = new Set(allowedText.flatMap(numbersIn).map(n => `${n.value}${n.unit}`));
  const phrase = value => { if (comparable(value).length > 1) patterns.push(phraseRx(value)); };
  const passage = value => {
    const text = normalizeText(value);
    if (!text) return;
    const found = runsOf(text).filter(r => !allowedRuns.has(r));
    for (const run of found) runs.add(run);
    if (words(text).length < RUN && !allowed.some(a => a.includes(comparable(text)))) phrase(text);
    // A private amount is private in any wording around it.
    for (const n of numbersIn(text)) if (!n.word && !allowedNumbers.has(`${n.value}${n.unit}`) && (n.unit === 'money' || n.value >= 1000 && !(n.value >= 1950 && n.value <= 2100))) figures.push(n);
  };
  const { email, phone } = state.profile;
  if (email) phrase(email);
  patterns.push(...phonePatterns(phone));
  for (const value of state.privacy.neverSend) phrase(value);
  for (const fact of state.facts) if (isPrivate(state, fact)) { passage(fact.text); if (fact.quote) passage(fact.quote); }
  for (const role of state.roles) if (isPrivateRole(state, role)) for (const value of [role.org, role.title && role.org ? `${role.title} ${role.org}` : '']) if (value && !allowed.some(a => a.includes(comparable(value)))) phrase(value);
  for (const source of state.sources) if (source.private) for (const line of source.text.split('\n')) if (words(line).length >= RUN) passage(line);

  const hasRun = text => runs.size > 0 && runsOf(text).some(r => runs.has(r));
  const hasFigure = text => figures.length > 0 && numbersIn(text).some(n => figures.some(f => f.value === n.value && (f.unit === n.unit || !f.unit || !n.unit)));
  const cleanText = value => {
    // Compare in one typography, so a curly quote or a long dash cannot hide a match.
    let text = normalizeLines(value);
    for (const rx of patterns) text = text.replace(rx, REMOVED);
    if (hasRun(text) || hasFigure(text)) text = text.split(/(?<=[.!?;])\s+|\n/).map(s => hasRun(s) || hasFigure(s) ? REMOVED : s).join('\n');
    return hasRun(text) ? REMOVED : text;
  };
  const clean = value => typeof value === 'string' ? cleanText(value)
    : Array.isArray(value) ? value.map(clean)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [cleanText(k), clean(v)])) : value;
  return {
    clean,
    // Reasons, never the private text itself.
    leaks(text) {
      const flat = normalizeText(String(text).replace(/\\n|\\t|\\"/g, ' ')), found = [];
      if (patterns.some(rx => { rx.lastIndex = 0; return rx.test(flat); })) found.push('a private detail');
      if (hasRun(flat)) found.push('a passage you marked private');
      if (hasFigure(flat)) found.push('a private figure');
      return found;
    },
    assert(text) { const found = this.leaks(text); if (found.length) throw new UserError(`Plainhand stopped this request because it still contained ${found[0]}. Nothing was sent.`, { code: 'private' }); return text; },
  };
}
const normalizeLines = value => String(value).split('\n').map(normalizeText).join('\n');
