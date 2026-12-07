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

import { displayResume, isExperienceSection } from './web/ui/resume-layout.mjs';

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
// "presents her book as the posting's high-volume book", "equates it to the posting's book":
// the candidate's sourced work set beside the posting's words.
const POSTING_EQUATING = /\b(?:presents?|frames?|treats?|casts?|positions?)\b[^.]{0,120}\bas (?:the|a|an) (?:posting|role|job)(?:'s|’s)\b|\bequat\w*\b[^.]{0,80}\b(?:to|with) (?:the|a) (?:posting|role|job)(?:'s|’s)\b/i;
const POSTING_PAIRING = /\b(?:presents?|frames?|pairs?|follows|reads as)\b[^.]{0,120}\b(?:as meeting|as matching|as covering|as fulfilling|that (?:duty|requirement|responsibility))\b|\bscope stretch\b|\bdifferent (?:audience|scope|setting)\b/i;
// A word that makes an issue about a missing or invented fact, whatever else it says.
const INVENTED = /\b(?:invent\w*|fabricat\w*|made up|not in any (?:factual )?source|no source (?:states|says|gives|supports)|nothing in the sources|unsupported (?:claim|number|credential|employer|date|degree))\b/i;

export function isSoftIssue(issue) {
  const text = clean(issue);
  if (!text || INVENTED.test(text)) return false;
  return PLURAL_READING.test(text) || SHARED_TITLES.test(text) || POSTING_PAIRING.test(text) || POSTING_EQUATING.test(text);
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

// ── checks against the final text ──────────────────────────────────────────
// A note is free model text. Before it reaches the candidate it is read against what the
// packet finally contains, so a note never contradicts the document beside it, never
// argues with another note, and never exposes the reviewing process.

// A note that comments on another note, on advice, or on the reviewer's own earlier
// finding ("that suggestion should be disregarded", "the advice … is mistaken").
const SELF_CORRECTION = [
  /\b(?:disregard|ignore|retract|withdraw)\w*\b[^.]{0,60}\b(?:suggestion|advice|note|comment|finding|that)\b/i,
  /\b(?:suggestion|advice|note|comment|finding)s?\b[^.]{0,80}\b(?:disregarded|ignored|retracted|withdrawn|should be (?:disregarded|ignored|dropped|removed))\b/i,
  /\b(?:advice|suggestion|note|comment|finding|recommendation|concern|flag)\b[^.]{0,120}\b(?:is|are|was|were)\s+(?:mistaken|incorrect|wrong|inaccurate|unfounded|in error)\b/i,
  /\b(?:the|that|this)\s+(?:final|last|first|earlier|previous|other|above|same)\s+(?:suggestion|advice|note|comment|finding|recommendation)s?\b/i,
  /^\s*(?:the|that|this)\s+(?:advice|suggestion|note|comment|recommendation)\b/i,
  /\b(?:on (?:second|closer|further) (?:look|reading|review|thought)|upon (?:review|reflection)|i (?:was|am) (?:wrong|mistaken)|correction:)/i,
];
export const isSelfCorrection = note => SELF_CORRECTION.some(pattern => pattern.test(String(note ?? '')));

const GENERIC = new Set('the a an and or of to in on at for with your you this that these those line lines entry entries role roles bullet bullets master resume packet letter left out because from has have had was were are is it its one two three page section sections more less over under into than then also only just kept keep'.split(' '));
const stem = word => word.slice(0, 5);
const wordsOf = value => (String(value ?? '').toLowerCase().replace(/[‘’]/g, "'").match(/[a-z0-9][a-z0-9'+#.%$-]*/g) || []).map(word => word.replace(/^[.'-]+|[.'-]+$/g, '')).filter(Boolean);
const distinctive = value => [...new Set(wordsOf(value).filter(word => word.length >= 3 && !GENERIC.has(word)).map(stem))];

// The packet's final text, split into units a note's subject can be found in: each resume
// line with its heading, each sentence of the letter, each answer.
function finalUnits({ resume = [], coverLetter = '', answers = [] } = {}) {
  const rows = displayResume(resume).map(entry => ({
    section: String(entry?.section ?? ''),
    text: [entry?.heading?.org, entry?.heading?.title, entry?.heading?.dates, entry?.text].filter(Boolean).join(' '),
  }));
  const letter = String(coverLetter ?? '').split(/(?<=[.!?])\s+|\n+/).map(clean).filter(Boolean);
  const replies = (Array.isArray(answers) ? answers : []).map(answer => clean(answer?.answer)).filter(Boolean);
  return { rows, units: [...rows.map(row => row.text), ...letter, ...replies], letterText: clean(coverLetter), allText: [...rows.map(row => row.text), clean(coverLetter), ...replies].join(' ') };
}
const unitHolds = (units, needed) => needed.length > 0 && units.some(unit => { const have = new Set(distinctive(unit)); return needed.every(word => have.has(word)); });

// "Left out X" / "Omitted X": false when the final packet holds X.
const OMISSION_HEAD = /^\s*(?:i\s+)?(?:left out|leave out|omitted|dropped|removed|did not include|didn['’]t include|excluded)\b[:\s]*/i;
const QUOTED = /[“"‘]([^”"’]{3,160})[”"’]|'([^']{3,160})'/g;
function omissionIsFalse(note, units) {
  if (!OMISSION_HEAD.test(note)) return false;
  const body = note.replace(OMISSION_HEAD, '');
  const quoted = [...body.matchAll(QUOTED)].map(match => match[1] || match[2]);
  if (quoted.length) return quoted.every(item => unitHolds(units, distinctive(item)));
  const subject = body.split(/\s+(?:because|since|as|to keep|so that|so the)\b|[.;:,]/i)[0];
  if (/\b(?:and|or)\b/i.test(subject) || wordsOf(subject).length > 6) return false;
  return unitHolds(units, distinctive(subject));
}

// "The career break line sits at the top of Experience": true only for the row's real place.
const POSITION = /\b(top|bottom|start|beginning|end)\s+of\s+(?:the\s+|your\s+)?(?:experience|resume|work history|employment)|\b(first|last)\s+(?:line|entry|item|role|bullet)\s+(?:in|of|under)\s+(?:the\s+|your\s+)?(?:experience|resume|work history|employment)|\b(?:sits?|placed|appears?|listed|comes?)\s+(?:at\s+)?the\s+(top|bottom)\b/i;
const POSITION_VERB = /\s+(?:sits?|is placed|was placed|is listed|appears?|comes?|runs?|is kept|is shown|is first|is last)\b/i;
function positionIsFalse(note, { rows }) {
  const match = note.match(POSITION);
  if (!match) return false;
  const where = (match[1] || match[2] || match[3] || '').toLowerCase();
  const subject = note.split(POSITION_VERB)[0];
  const needed = POSITION_VERB.test(note) ? distinctive(subject) : [];
  const experience = rows.filter(row => isExperienceSection(row.section));
  if (!needed.length) return false;
  const at = experience.findIndex(row => { const have = new Set(distinctive(row.text)); return needed.every(word => have.has(word)); });
  // A career break the packet does not hold cannot sit anywhere; any other subject that
  // cannot be found is unverifiable, and an unverifiable note is kept.
  if (at < 0) return needed.includes(stem('break')) && needed.includes(stem('career'));
  const top = ['top', 'start', 'beginning', 'first'].includes(where);
  return top ? at !== 0 : at !== experience.length - 1;
}

// "it says “offices” where your sources say “office”": false when the sources do say the first.
const VARIANT = /\bsays?\s+[“"‘']([^”"’']{2,60})[”"’']\s+where\s+(?:your\s+|the\s+)?(?:sources?|posting|cv|resume)\s+(?:say|says|state|states|have|has|use|uses|read|reads)\s+[“"‘']([^”"’']{2,60})[”"’']/i;
function variantIsFalse(note, corpus) {
  const match = note.match(VARIANT);
  if (!match || !corpus) return false;
  return ` ${wordsOf(corpus).join(' ')} `.includes(` ${wordsOf(match[1]).join(' ')} `);
}

// "Your sources don't give your email, phone": false when the profile has them.
const CONTACT_WORD = /\b(e-?mail|phone|telephone)\b/gi;
const OTHER_FIELD = /\b(?:linkedin|github|portfolio|website|address|salary|sponsorship|authori[sz]ation|pronouns?|resume|cover letter)\b/i;
const MISSING_CLAIM = /\b(?:don['’]t|do not|doesn['’]t|does not|not)\s+(?:give|state|say|list|include|have|contain|provide|show|hold)\b|\bfill (?:these|this|it|them) in yourself|\b(?:no|without)\s+(?:e-?mail|phone)\b/i;
function contactIsFalse(note, profile = {}) {
  if (!MISSING_CLAIM.test(note)) return false;
  const mentioned = [...new Set([...note.matchAll(CONTACT_WORD)].map(match => (/mail/i.test(match[1]) ? 'email' : 'phone')))];
  if (!mentioned.length || OTHER_FIELD.test(note)) return false;
  return mentioned.every(field => clean(profile?.[field]));
}

// The sentence a note is about: the longest quoted passage of 25+ characters.
function quotedSentence(note) {
  return [...note.matchAll(QUOTED)].map(match => clean(match[1] || match[2])).filter(text => text.length >= 25).sort((a, b) => b.length - a.length)[0] || '';
}
const squash = value => wordsOf(value).join(' ');

// Notes that survive the checks above, once each sentence has at most one note.
// `corpus` is the candidate's sources and the posting, as one text.
export function reconcileNotes(notes, { resume = [], coverLetter = '', answers = [], profile = {}, corpus = '' } = {}) {
  const final = finalUnits({ resume, coverLetter, answers });
  const kept = (Array.isArray(notes) ? notes : []).map(clean).filter(note => note
    && !isSelfCorrection(note) && !omissionIsFalse(note, final.units) && !positionIsFalse(note, final)
    && !variantIsFalse(note, corpus) && !contactIsFalse(note, profile));
  const aboutSentence = new Set(), out = [];
  const text = ` ${squash(final.allText)} `;
  for (const note of kept) {
    const sentence = squash(quotedSentence(note));
    if (sentence) {
      // A sentence the final text no longer has was fixed; a second note about the same sentence only argues.
      if (!text.includes(` ${sentence} `) && !text.includes(` ${sentence.split(' ').slice(0, 8).join(' ')} `)) continue;
      if (aboutSentence.has(sentence)) continue;
      aboutSentence.add(sentence);
    }
    out.push(note);
  }
  return out;
}
