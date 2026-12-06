// What the candidate reads after a prepare: the factual review's verdict and the notes
// that sit beside the packet.
//
// The reviewer's issues are free text. Two kinds exist and they must not be treated alike:
//   hard  - an invented or unsupported candidate fact (a number, employer, date, title,
//           credential, or an unsourced claim). The packet does not ship with one.
//   soft  - a wording concern about a sentence whose facts are all sourced: a letter
//           phrase that reads as plural, a bullet under one of two titles the CV lists
//           above one block of bullets, a letter line that pairs the candidate's work
//           with a posting duty. These become notes the candidate reads; they never
//           fail the packet.
// Only text the app generated about itself ever reaches the candidate, so reviewer and
// drafter chatter ("fixed from the last review", "cited evidence") is removed here, and a
// note that claims something was added is checked against the final packet.

const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const ID = /^\s*(resume|answer):\s*(\d+)\b|^\s*(cover)(?:\s*letter)?(?::\s*(\d+))?\b/i;

// "cover:13 ("One of our clients…"): reason" -> where, the sentence, and the reason.
export function describeIssue(issue) {
  const text = clean(issue);
  const match = text.match(ID);
  let where = null, rest = text;
  if (match) {
    where = match[3] ? 'cover letter' : match[1].toLowerCase() === 'resume' ? 'resume line' : 'answer';
    rest = text.slice(match[0].length).replace(/^\s*[:,-]?\s*/, '');
  }
  const quoted = rest.match(/^\(\s*["“]([^"”]{3,400})["”]\s*\)\s*:?\s*/);
  const sentence = quoted ? quoted[1] : null;
  if (quoted) rest = rest.slice(quoted[0].length);
  return { where, sentence, reason: rest.replace(/\s*(?:Remove the number or cite a factual source that states it\.|Add missing evidence before retrying\.)\s*$/i, '').trim() };
}

// Wording concerns. Each pattern names a specific kind of wording issue, never a missing fact.
const PLURAL_READING = /\b(?:implies?|suggests?|reads? as|presents?)\b[^.]{0,100}\b(?:more than one|several|multiple|many|plural)\b|\b(?:plural|singular)\b/i;
const SHARED_TITLES = /\bheading\b[^.]*\b(?:both|two|combined|shared|several|multiple|one block|one set|same employer)\b|\b(?:both|two) (?:titles|roles)\b[^.]*\b(?:one block|one set|same|share|above|after)\b|\bone block\b[^.]*\b(?:both|titles)\b/i;
const POSTING_PAIRING = /\b(?:presents?|frames?|pairs?|follows|reads as)\b[^.]{0,120}\b(?:as meeting|as matching|as covering|as fulfilling|that (?:duty|requirement|responsibility))\b|\bscope stretch\b|\bdifferent (?:audience|scope|setting)\b/i;
// A word that makes an issue about a missing or invented fact, whatever else it says.
const INVENTED = /\b(?:invent\w*|fabricat\w*|made up|not in any (?:factual )?source|no source (?:states|says|gives|supports)|nothing in the sources|unsupported (?:claim|number|credential|employer|date|degree))\b/i;

export function isSoftIssue(issue) {
  const text = clean(issue);
  if (!text || INVENTED.test(text)) return false;
  return PLURAL_READING.test(text) || SHARED_TITLES.test(text) || POSTING_PAIRING.test(text);
}

// Issues the app itself produced from a deterministic check (a number no source states)
// are always hard; `calibrationIssues` is how many of them lead the list.
export function splitReviewIssues(review, calibrationIssues = 0) {
  const issues = Array.isArray(review?.issues) ? review.issues : [];
  const hard = [], soft = [];
  issues.forEach((issue, index) => (index >= calibrationIssues && isSoftIssue(issue) ? soft : hard).push(issue));
  return { hard, soft };
}

// The reviewer's wording concerns, reworded for the candidate and without internal names.
const INTERNAL = /\bINPUT\.|\bcandidateLine\b|\ballowedStretches\b|\breviewRepair\b|\bcited evidence\b|\bthe reviewer\b/i;
export function wordingNote(issue) {
  const { where, sentence, reason } = describeIssue(issue);
  const kept = reason.split(/(?<=[.!?])\s+/).filter(part => part && !INTERNAL.test(part)).join(' ').trim();
  const lead = `Check the wording${where ? ` in the ${where}` : ''}${sentence ? `: “${sentence}”` : ''}.`;
  return kept ? `${lead} ${kept}` : lead;
}

// One failed sentence, for the candidate: which sentence, why, and what they can do.
export function problemOf(issue) {
  const { where, sentence, reason } = describeIssue(issue);
  return { where, sentence, reason };
}
export function failureMessage(problems, company = '') {
  const named = company ? `the ${company} packet` : 'this packet';
  if (!problems.length) return `The factual review found issues in ${named} but named no sentence, so Plainhand stopped. Prepare again; if it stops again, add the facts it needs under “Your answers or corrections” on this role’s Fit tab.`;
  const shown = problems.slice(0, 3).map(({ where, sentence, reason }) => [where ? `In the ${where},` : '', sentence ? `“${sentence}”` : '', reason ? `${sentence || where ? '— ' : ''}${reason.replace(/[.\s]+$/, '')}.` : ''].filter(Boolean).join(' '));
  return `The factual review found issues in ${named}, so Plainhand stopped: ${shown.join(' ')} `
    + 'If it is true, add it under “Your answers or corrections” on this role’s Fit tab, then prepare again. If it is not, or you can do without it, prepare again and the next draft is written without it.';
}

// ── notes ──────────────────────────────────────────────────────────────────

// Drafting process the candidate never saw, or a reviewer's check wording.
const PROCESS_NOTE = [
  /^\s*Scope check\b/i,
  /^\s*Fixed from\b/i,
  /\b(?:earlier|previous|last|prior|first) (?:draft|packet|version|attempt|review|pass)\b/i,
  /\breview(?:er)?'?s? (?:feedback|issues?|notes?)\b/i,
  /\bINPUT\.|\bcandidateLine\b|\bcited evidence\b/i,
  /^\s*(?:Changed|Rewrote|Reworded|Replaced|Fixed|Corrected)\b[^.]*["“][^"”]+["”]\s+(?:to|with|into)\s+["“]/i,
];
export const isProcessNote = note => PROCESS_NOTE.some(pattern => pattern.test(String(note ?? '')));

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// "…for the Stripe packet" written into a different company's notes came from another
// role's answers; a note never speaks about another application.
function namesOtherApplication(note, { company, otherCompanies = [] }) {
  const lower = clean(company).toLowerCase();
  return otherCompanies.some(other => {
    const name = clean(other);
    if (name.length < 3 || name.toLowerCase() === lower || lower.includes(name.toLowerCase())) return false;
    return new RegExp(`\\b(?:for|in|on|to)\\s+(?:the\\s+|your\\s+)?${escape(name)}\\s+(?:packet|application|role|resume|letter)\\b`, 'i').test(note);
  });
}

// Notes that survive: not process chatter, not about another application, and no claim
// that something was added when the final packet does not have it (see guardSuggestions).
export function cleanNotes(notes, { company = '', otherCompanies = [] } = {}) {
  const seen = new Set();
  return (Array.isArray(notes) ? notes : []).map(note => clean(note)).filter(note => {
    if (!note || isProcessNote(note) || namesOtherApplication(note, { company, otherCompanies })) return false;
    const key = note.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
