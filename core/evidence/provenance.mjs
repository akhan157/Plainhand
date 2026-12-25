// What Plainhand can honestly say about each line on the page. Computed from the words as
// they are now, every time; nothing stores a badge, so nothing can go stale or be set.
import { sameText } from '../text.mjs';
import { shownNodes, shownSections } from '../documents/template.mjs';
import { confirmationOf, headingText } from '../documents/model.mjs';
import { factById, factStanding, isPrivate, isPrivateRole, roleById } from './facts.mjs';
import { checkClaim } from './claims.mjs';

const PLACEHOLDER = /^New (?:line|paragraph)$/;
export const BADGES = { verified: 'Verified', you: 'Edited by you', check: 'Needs check', reworded: 'Reworded' };

// Everything the candidate has on record that may leave this computer, as plain text.
export function recordTexts(state) {
  const out = [];
  for (const f of state.facts) if (!isPrivate(state, f)) out.push(f.text);
  for (const r of state.roles) if (!isPrivateRole(state, r)) out.push([r.title, r.org, r.location, r.dates].filter(Boolean).join(', '));
  out.push(state.profile.location, state.profile.name);
  return out.filter(Boolean);
}
const factText = (state, fact) => {
  const role = roleById(state, fact.roleId);
  return [fact.text, role && [role.title, role.org, role.location, role.dates].filter(Boolean).join(', ')].filter(Boolean);
};

export function assessNode(state, job, node, { letter = false } = {}) {
  const facts = node.factIds.map(f => factById(state, f)).filter(Boolean);
  const exact = facts.length === 1 && node.factIds.length === 1 && sameText(facts[0].text, node.text) ? facts[0] : null;
  const missing = node.factIds.length - facts.length;
  const linked = facts.map(f => f.text), context = facts.flatMap(f => factText(state, f).slice(1));
  const { rating, signals } = exact ? { rating: 'balanced', signals: [] } : checkClaim(node.text, {
    linked, record: [...recordTexts(state), ...context], posting: job?.description || '', employer: [job?.company, job?.title, job?.location].filter(Boolean), letter,
  });
  const found = [...signals];
  if (exact && factStanding(state, exact) === 'unmatched') found.push({ kind: 'source-changed', rating: 'unsupported', detail: 'The document this came from no longer says this.' });
  if (PLACEHOLDER.test(node.text)) found.push({ kind: 'placeholder', rating: 'unsupported', detail: 'This is still a placeholder. Write over it or delete it.', firm: true });
  if (missing && !facts.length) found.push({ kind: 'record-removed', rating: 'unsupported', detail: 'The record this line rested on was deleted.' });
  if (facts.some(f => isPrivate(state, f))) found.push({ kind: 'private', rating: 'unsupported', detail: 'This rests on something you marked private.', firm: true });
  const worst = found.some(s => s.rating === 'unsupported') ? 'unsupported' : found.some(s => s.rating === 'stretched') ? 'stretched' : rating;
  const confirmed = node.confirmed?.of === confirmationOf(node.text) && !found.some(s => s.firm) ? node.confirmed.at : null;
  const doubtful = worst === 'unsupported' || worst === 'stretched';
  const badge = doubtful && !confirmed ? 'check'
    : exact ? factStanding(state, exact) === 'source' ? 'verified' : 'you'
      : node.origin === 'you' || confirmed ? 'you' : 'reworded';
  return { id: node.id, badge, label: BADGES[badge], rating: worst, signals: found, confirmedAt: confirmed, detail: explain(badge, { state, exact, found, confirmed, doubtful }) };
}
function explain(badge, { state, exact, found, confirmed, doubtful }) {
  if (badge === 'verified') return `Matches ${state.sources.find(s => s.id === exact.sourceId)?.name || 'your record'} word for word.`;
  if (badge === 'check') return found.filter(s => s.rating !== 'balanced')[0]?.detail || 'Check this line against your record.';
  if (confirmed && doubtful) return `You confirmed this yourself. ${found.filter(s => s.rating !== 'balanced')[0]?.detail || ''}`.trim();
  if (badge === 'you') return exact ? 'You added this to your record yourself.' : 'You wrote these words. Nothing in them conflicts with your record.';
  return found[0]?.detail || 'Reworded from your record. The figures and names still match.';
}
function assessEntry(state, entry) {
  const role = roleById(state, entry.roleId);
  const changed = role ? ['title', 'org', 'location', 'dates'].filter(k => entry[k] && !sameText(entry[k], role[k])) : ['title'];
  const confirmed = entry.confirmed?.of === confirmationOf(headingText(entry)) ? entry.confirmed.at : null;
  const badge = !changed.length ? 'verified' : confirmed ? 'you' : 'check';
  const name = { title: 'title', org: 'organisation', location: 'location', dates: 'dates' };
  return { id: entry.id, badge, label: BADGES[badge], rating: changed.length ? 'stretched' : 'balanced', signals: changed.map(k => ({ kind: 'heading-changed', rating: 'stretched', detail: role ? `Your record gives the ${name[k]} as “${role[k] || 'blank'}”.` : 'This position is no longer in your record.' })), confirmedAt: confirmed, detail: !changed.length ? 'Matches your record.' : confirmed ? 'You confirmed this heading yourself.' : role ? `Your record gives the ${name[changed[0]]} as “${role[changed[0]] || 'blank'}”.` : 'This position is no longer in your record.' };
}
export function assessDocument(state, job, doc) {
  if (!doc) return { items: {}, counts: {}, open: [] };
  const list = shownNodes(doc).map(node => assessNode(state, job, node, { letter: doc.kind === 'letter' }));
  if (doc.kind !== 'letter') for (const s of shownSections(doc)) for (const e of s.entries) list.push(assessEntry(state, e));
  const counts = { verified: 0, you: 0, check: 0, reworded: 0 };
  for (const item of list) counts[item.badge]++;
  return { items: Object.fromEntries(list.map(i => [i.id, i])), counts, open: list.filter(i => i.badge === 'check').map(i => i.id) };
}
