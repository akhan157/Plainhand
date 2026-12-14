import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { chromium } from 'playwright';
import yaml from 'js-yaml';
import { digest, hasEvidence, now, syncTracker, requireText } from './store.mjs';
import { executeAgent, INTERVIEW_INSTRUCTION, EVALUATE_INSTRUCTION, PACKET_INSTRUCTION, REVIEW_INSTRUCTION, STANDARD_INSTRUCTION } from './agents.mjs';
import { discover, verifyJob, defaultFieldAnswers, isSensitiveLabel } from './jobs.mjs';
import { wasCleared } from './web/ui/role-cleanup.mjs';
import { UsageLedger } from './usage.mjs';
import { AnswerBank } from './answer-bank.mjs';
import { providerJob } from './application-record.mjs';
import { integrityRecord, providerDescription } from './posting-integrity.mjs';
import { logUnderstanding } from './profile-strength.mjs';
import { prepareMemoryCheck, recordQuestionChecks } from './memory-checks.mjs';
import { gradePacket, blockingFindings, overrideBlocking, factualSources, currentCalibration, summarize } from './claim-calibration.mjs';
import { lineInput, candidateLine, markApplied } from './claim-line.mjs';
import { STANDARD_JOB, standardInput, compareToStandard, autoPrepareDecision, masterCoverage, roleOrderOf, fitScore } from './standard.mjs';
import { masterCompleteness, completeMasterResume } from './master-completeness.mjs';
import { restoreRoleHeadings, dropRestoredHeadingNotes } from './role-headings.mjs';
import { careerGaps, gapAddressed, gapQuestion } from './career-gaps.mjs';
import { answeredTopics, repeatsAnswered } from './profile-coverage.mjs';
import { HUMANIZE_INSTRUCTION, humanizeItems, applyHumanized, aiTells } from './humanize.mjs';
import { voiceTargetOf } from './voice-target.mjs';
import { AgentCache } from './agent-cache.mjs';
import { atsCheckPdf, extractPdfText } from './ats-check.mjs';
import { letterOverlaps, letterRetryFeedback, overlapSuggestion, frameLetter, hiringManagerName } from './letter-checks.mjs';
import { DEFAULT_FORMAT, renderResumeHtml, renderLetterHtml, verifyHeadings, headingLinkedToEvidence, headingKey, normalizeResume, repairMisplacedAccomplishments, orderRolesNewestFirst } from './resume-format.mjs';
import { pluralScopeIssues, scopeRetryFeedback, scopeSuggestions } from './scope-checks.mjs';
import { relevantMissingCredentials, credentialRetryFeedback, credentialSuggestion, credentialName, masterCredentialRows, packetHasCredential } from './credential-relevance.mjs';
import { splitReviewIssues, wordingNote, problemOf, failureMessage, cleanNotes, reconcileNotes } from './packet-notes.mjs';
import { placeCareerBreaks } from './career-break.mjs';
import { bindUnheadedLines, verifiedPlacements } from './line-binding.mjs';
import { relevantMissingExperience, experienceRetryFeedback, experienceSuggestion } from './experience-relevance.mjs';

export const slug = value => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'candidate';
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const list = (value, label, limit = 40) => {
  if (!Array.isArray(value) || value.length > limit) throw new Error(`Plainhand could not read the AI’s ${label}. Press Try again.`);
  return value;
};
// The master resume has no length limit: "nothing is left out for space". There is
// deliberately no entry-count cap here. What bounds memory is the provider's own
// response and the 10,000-character cap on each entry's text below, plus the
// workspace file itself; 200 entries (a long career with projects, education and
// credentials) are ordinary input, not an error.
const MASTER_RESUME_LIMIT = Number.POSITIVE_INFINITY;
const strings = (value, label) => list(value, label).map(v => requireText(v, label, 15000));
const CAREER_BREAK_NOTE = /^Left out the career break because it has no dates\./;
// One pass that makes a resume's structure what a reader sees: a line the conversation ties
// to one employer goes under that employer, a career break is a dated entry in date order
// (or is left out when it has no dates), and roles run newest first when the candidate asks
// for it. `dropped` are the undated career-break lines left out, so the notes can say so.
function settleResume(resume, { conversation = [], sections = [], order = false } = {}) {
  const breaks = placeCareerBreaks(bindUnheadedLines(resume, conversation));
  let rows = normalizeResume(breaks.resume, { sections });
  if (order) rows = orderRolesNewestFirst(rows);
  return { resume: rows, dropped: breaks.dropped };
}
const careerBreakNote = (suggestions, dropped, again = 'prepare again') => [
  ...(Array.isArray(suggestions) ? suggestions : []).filter(note => !CAREER_BREAK_NOTE.test(note)),
  ...(dropped.length ? [`Left out the career break because it has no dates. Add the months or years to your story and ${again} to list it.`] : []),
];
const PACKET_EVIDENCE_ERROR = 'The packet contains a claim without an exact source reference. No packet was approved. Check your evidence and retry.';
// One unsupported claim, written as the line the candidate reads beside the draft.
const claimIssue = claim => `"${String(claim.text || '').slice(0, 200)}": ${claim.reason || 'a number your sources do not state'}`;
const MASTER_EVIDENCE_ERROR = 'The master resume contains a claim without an exact source reference. Check your evidence and retry.';
// The evidence gate's retry feedback: each failing entry by kind and index, its text,
// and the quote the model gave, so the redraft can quote a source exactly or drop it.
const condensed = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
function evidenceRetryFeedback(entries) {
  return ['These entries cite a quote that is not in the sources; quote the source exactly or remove the entry:', ...entries.map(({ kind, index, item }) => {
    const quotes = (Array.isArray(item?.evidence) ? item.evidence : []).map(entry => condensed(entry?.quote, 120)).filter(Boolean);
    const cited = quotes.length ? `cites "${quotes.join('" and "')}", which ${quotes.length === 1 ? 'is' : 'are'} not in the sources` : 'cites no source quote';
    return `${kind} ${index} ("${condensed(item?.text ?? item?.answer, 160)}") ${cited}.`;
  })];
}
// An education or credential heading that carries the school or issuer, the degree or
// credential and the dates states the whole entry, so its text is empty by design and
// the renderer shows the heading alone. Every other blank row is a lost line: drop it
// locally instead of failing the application on a row with nothing to cite.
const CREDENTIAL_SECTION = /educat|certif|licen[cs]/i;
const blankText = entry => typeof entry?.text === 'string' && !entry.text.trim();
export const headingOnlyRow = entry => blankText(entry)
  && CREDENTIAL_SECTION.test(String(entry?.section ?? ''))
  && Boolean(entry?.heading && typeof entry.heading === 'object'
    && String(entry.heading.org ?? '').trim() && String(entry.heading.title ?? '').trim() && String(entry.heading.dates ?? '').trim());
// The master is the complete record, so a role its sources state appears even when no
// line is attached to it yet: an Experience heading-only row is legal there only. A
// packet may never ship one, because a sent resume must say what was done.
const ROLE_SECTION = /experience|employment|work history/i;
export const headingOnlyRoleRow = entry => blankText(entry)
  && ROLE_SECTION.test(String(entry?.section ?? ''))
  && Boolean(entry?.heading && typeof entry.heading === 'object'
    && String(entry.heading.org ?? '').trim() && String(entry.heading.dates ?? '').trim());
export const keepResumeRow = entry => !blankText(entry) || headingOnlyRow(entry);
export const keepMasterRow = entry => !blankText(entry) || headingOnlyRow(entry) || headingOnlyRoleRow(entry);
// The same accomplishment written twice under one heading: keep the first line and
// drop a later line whose normalized text equals or sits inside it.
const normalizedLine = value => (String(value ?? '').toLowerCase().match(/[a-z0-9]+/g) || []).join(' ');
export function dedupeResume(resume) {
  const kept = [];
  for (const entry of resume) {
    const text = normalizedLine(entry?.text), key = headingKey(entry?.heading);
    if (text && kept.some(line => line.key === key && line.text && ` ${line.text} `.includes(` ${text} `))) continue;
    kept.push({ key, text, entry });
  }
  return kept.map(({ entry }) => entry);
}
// A suggestion is a note about the packet, not part of it. One that says an item was
// included when neither the resume nor the letter contains it misdescribes what the
// candidate reviews, so it becomes an honest omission instead. Only a leading
// included/added/kept claim whose item has a capitalized or acronym identifier is
// touched: generic phrasing such as "Kept the resume to one page" is left alone.
const SUGGESTION_CLAIM = /^(?:also\s+|then\s+|finally\s+|i\s+|we\s+)?(?:included|added|kept|retained|preserved|reused|carried over)\s+(.+)$/i;
const SUGGESTION_SUBJECT_CLAIM = /^(?:the\s+)?(?:resume|packet|letter|draft|master resume)\s+(?:also\s+)?(?:includes|included|adds|added|keeps|kept|retains|retained|preserves|preserved|reuses|reused)\s+(.+)$/i;
const SUGGESTION_TAIL = /\s+(?:from|in|on|to|into|within|under)\s+(?:the|my|your|their|this|that)?\s*(?:cv|resume|master resume|letter|packet|draft|profile|application|sources?|skills?|summary)\b[\s\S]*$/i;
// "… under CERTIFICATIONS": a section name written in capitals is a place, not part of the name.
const SUGGESTION_SECTION_TAIL = /\s+under\s+(?:the\s+)?[A-Z][A-Z &]{3,}\b[\s\S]*$/;
// Structural words name a place, not an item, so they never prove an inclusion claim.
const SUGGESTION_GENERIC = new Set(['resume', 'cv', 'letter', 'packet', 'draft', 'profile', 'application', 'certificate', 'certification', 'certifications', 'license', 'licensure', 'degree', 'course', 'courses', 'project', 'projects', 'role', 'roles', 'skill', 'skills', 'section', 'summary', 'experience', 'education', 'publication', 'publications', 'award', 'awards', 'line', 'bullet', 'page', 'qualification', 'qualifications', 'credential', 'credentials', 'internship', 'position', 'job', 'company', 'employer', 'work']);
const suggestionText = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// A sentence-opening word is never the name of the thing a note says it kept or left out.
const SUGGESTION_PRONOUN = /^(?:It|It['’]s|This|That|These|Those|There|They|We|You|Your|I|I['’]m|I['’]ve|The|A|An|In|My)$/;
// Two more phrasings the model uses to assert an inclusion: the document as the subject
// ("The master resume includes X", "The resume lists X") and an enumeration ("Every role,
// including X, is listed"). Advice, questions and conditionals ("Consider adding X",
// "If you have X") never match, so they are never rewritten.
const SUGGESTION_DOC_CLAIM = /^(?:the\s+)?(?:master(?:\s+resume)?|resume|packet|letter|cover letter|draft|application)\s+(?:also\s+|now\s+)?(?:includes|included|lists|listed|keeps|kept|adds|added|retains|retained|shows|carries|carried)\s+(.+)$/i;
const SUGGESTION_ENUM_CLAIM = /^(?:every|each|all)\b[^,]*,\s*including\s+(.+?),\s*(?:is|are)\s+(?:listed|included|kept|shown|retained)\b/i;
// The passive form the reviewer saw: "The certification is included with its stated
// year." The named item is the sentence's subject, so a generic credential noun is
// resolved against whether the documents hold any credential at all.
const SUGGESTION_PASSIVE_CLAIM = /^(?:the\s+)?(.+?)\s+(?:is|was|are|were)\s+(?:also\s+|now\s+)?(?:included|listed|kept|retained|preserved|added|shown|carried)\b/i;
const CREDENTIAL_NOUN = /^(?:the\s+)?(?:certificat\w*|licen[cs]\w*|credential\w*)$/i;
const CREDENTIAL_CONTENT = /(?:certif\w*|licen[cs]\w*|credential\w*)/i;
const QUESTION_OR_ADVICE = /^\s*(?:could|would|can|should|consider|if|whether|please|do|does|is|are|will|may|might|confirm)\b|\bwhether\b|\?\s*$/i;
// A note's claim is its first sentence: "Added the AWS Certified Associate (2025) under
// CERTIFICATIONS. The previous packet left it out…" claims one thing, and the rest of the
// note must not be read as part of the item's name.
const firstSentence = value => String(value ?? '').trim().split(/(?<=[.!?])\s+(?=[A-Z“"'])/)[0].replace(/[.!?]+$/, '');
function suggestionItem(suggestion) {
  const text = firstSentence(suggestion);
  // An enumeration ("Every role, including X, is listed") is read first, so its
  // subject is not mistaken for a passive claim. A question or conditional is advice,
  // never an inclusion claim, so the passive form ignores it.
  const enumerated = text.match(SUGGESTION_ENUM_CLAIM);
  const passive = !enumerated && !QUESTION_OR_ADVICE.test(text) ? text.match(SUGGESTION_PASSIVE_CLAIM) : null;
  const match = enumerated || passive || text.match(SUGGESTION_CLAIM) || text.match(SUGGESTION_SUBJECT_CLAIM) || text.match(SUGGESTION_DOC_CLAIM);
  if (!match) return null;
  const item = match[1].replace(SUGGESTION_TAIL, '').replace(SUGGESTION_SECTION_TAIL, '').replace(/[\s.;:!?]+$/, '').replace(/^(?:the|a|an|my|your|their|his|her|our)\s+/i, '').trim();
  if (!item || item.length > 160 || item.split(/\s+/).length > 18) return null;
  // "Added no coursework section" claims an absence, not an item that must appear.
  if (/^(?:no|none|nothing|not|neither|nor)\b/i.test(item)) return null;
  if (passive && CREDENTIAL_NOUN.test(item)) return { item, named: [], credentialNoun: true };
  const named = item.split(/[\s,();:]+/).filter(word => /^[A-Z0-9]/.test(word) && !SUGGESTION_PRONOUN.test(word) && !SUGGESTION_GENERIC.has(suggestionText(word)) && suggestionText(word).length >= 2);
  return named.length ? { item, named } : null;
}
// The lines in a heading-less unknown section cannot be attached to a role when the
// packet has more than one: the retry names the roles, and the final packet records
// the placement as a suggestion instead of guessing an employer.
const headingLabel = heading => [heading?.org, heading?.title, heading?.dates].map(value => String(value ?? '').trim()).filter(Boolean).join(' — ');
export function accomplishmentRetryFeedback({ roles = [], sections = [] } = {}) {
  const where = sections.filter(Boolean).map(name => `"${name}"`).join(', ') || 'a heading-less section';
  return `The resume lines in ${where} are not under any role, and the resume has ${roles.length} Experience roles (${roles.map(headingLabel).join('; ')}), so they cannot be placed automatically. Move each of those lines under the role it belongs to, as lines that share that role's heading.`;
}
// A row the completeness repair added is no longer left out, so a suggestion that says
// it was ("Left out the Green Belt because ...") would now misdescribe the master. Only
// an omission note naming the added row's credential or employer is dropped.
// Row absence only: "missing the issuing body" is advice about a field of the row.
const CARRIED = Symbol('carried credential row');
const entryLine = entry => [entry?.text, entry?.heading?.org, entry?.heading?.title].filter(Boolean).join(' ');
const OMISSION_NOTE = /\b(?:left out|leaves? out|leaving out|omitted|omits?|omission|not included|absent from|excluded|excluding|missing from)\b/i;
export function dropRepairedOmissions(suggestions, added) {
  const names = (Array.isArray(added) ? added : []).flatMap(row => {
    const org = String(row?.heading?.org ?? '').trim();
    const words = (String(row?.text ?? '').match(/[A-Z][A-Za-z0-9&+-]{2,}/g) || []).filter(word => !/^(?:I|The|A|An|In|My)$/.test(word));
    // A credential row is also named by its own abbreviation or written-out name
    // ("PMP, 2021"; "Project Management Professional (PMP)").
    const own = credentialName(entryLine(row));
    return [...(org ? [org.toLowerCase()] : []), ...(words.length >= 2 ? [words.join(' ').toLowerCase()] : []),
      ...own.acronyms.map(acronym => acronym.toLowerCase()), ...(own.phrase ? [own.phrase.toLowerCase()] : [])];
  });
  if (!names.length) return suggestions;
  return (Array.isArray(suggestions) ? suggestions : []).filter(text => {
    const value = String(text ?? '');
    if (!OMISSION_NOTE.test(value)) return true;
    const lower = value.toLowerCase();
    // The full name, or its last two words ("Green Belt" for "Lean Six Sigma Green Belt").
    return !names.some(name => {
      const words = name.split(' ');
      const tail = words.length > 2 ? words.slice(-2) : words;
      return words.every(word => lower.includes(word)) || new RegExp(`\\b${tail.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')}\\b`).test(lower);
    });
  });
}
// When a credential the posting needs is missing from the final resume, a note that
// says a credential was kept or included contradicts the note that says it was left
// out, so it is dropped. Advice and questions are not inclusion claims.
const CREDENTIAL_NOUN_MENTION = /\b(?:certif\w*|licen[cs]\w*|credentials?)\b/i;
// "was not added" reports an omission, not an inclusion.
const NEGATED_INCLUSION = /(?:\b(?:not|never|no longer)|n['’]t)\s+(?:\w+ly\s+)?(?:been\s+)?(?:kept|retained|included|listed|shown|preserved|carried|added)\b|^\s*(?:,\s*)?(?:or|nor)\s/i;
const INCLUSION_VERB = /\b(?:kept|keeps|retain\w*|includ(?:ed|es)|listed|lists|shown|shows|preserved|carried|added|adds)\b/i;
// `missing` holds the missing credentials; a note counts as being about one when it
// uses a credential noun or names one of those credentials' own acronyms or name
// words, never merely because it contains some other acronym (US, SQL).
export function dropCredentialInclusionClaims(suggestions, missing = []) {
  const names = (Array.isArray(missing) ? missing : []).flatMap(item => {
    const { acronyms, phrase } = credentialName(item?.text || item?.label || '');
    return [...acronyms.map(acronym => new RegExp(`\\b${acronym}\\b`, 'i')), ...(phrase ? [new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}\\b`, 'i')] : [])];
  });
  // Read clause by clause: "The CPA is included, but the CFP was not added" still
  // claims the CPA, and "The certificate wasn't added" reports an omission.
  return (Array.isArray(suggestions) ? suggestions : []).filter(text => {
    const value = String(text ?? '');
    if (QUESTION_OR_ADVICE.test(value)) return true;
    return !value.split(/;|,?\s+(?:but|while|whereas|although)\s+/i).some(clause => {
      const about = CREDENTIAL_NOUN_MENTION.test(clause) || names.some(pattern => pattern.test(clause));
      // Each inclusion verb is read with the words since the previous one, so a later
      // "was not added" never masks an earlier "is included".
      const verbs = [...clause.matchAll(new RegExp(INCLUSION_VERB.source, 'gi'))];
      const claims = verbs.some((match, at) => !NEGATED_INCLUSION.test(clause.slice(at ? verbs[at - 1].index + verbs[at - 1][0].length : 0, match.index + match[0].length)));
      return about && claims;
    });
  });
}
export function accomplishmentSuggestion({ roles = [], sections = [] } = {}) {
  const where = sections.filter(Boolean).join(', ') || 'heading-less sections';
  return `Check role placement: the resume has ${roles.length} Experience roles, so the lines in ${where} were left where the draft put them. Move each line under the role it belongs to.`;
}
export function guardSuggestions(suggestions, resume = [], coverLetter = '') {
  const shown = (Array.isArray(resume) ? resume : []).map(entry => [entry?.section, entry?.heading?.org, entry?.heading?.title, entry?.heading?.location, entry?.heading?.dates, entry?.text].filter(Boolean).join(' ')).join(' ');
  const haystack = ` ${suggestionText(`${shown} ${coverLetter}`)} `;
  return (Array.isArray(suggestions) ? suggestions : []).map(suggestion => {
    const claim = suggestionItem(suggestion);
    if (!claim) return suggestion;
    if (claim.credentialNoun) {
      // The documents hold no credential mention at all, so the claim is false.
      if (CREDENTIAL_CONTENT.test(shown)) return suggestion;
      return `Left out: the ${claim.item.toLowerCase()}.`;
    }
    const missing = claim.named.filter(word => !haystack.includes(` ${suggestionText(word)} `));
    if (!missing.length) return suggestion;
    // One named thing written as a phrase ("Salesforce Certified Associate") that the
    // documents lack is reported whole, even when one of its words appears elsewhere.
    const phrase = claim.named.join(' ');
    if (claim.named.length > 1 && claim.item.replace(/[,();:]+/g, ' ').replace(/\s+/g, ' ').includes(phrase) && !haystack.includes(` ${suggestionText(phrase)} `)) return `Left out: ${claim.item}.`;
    // Name only what is actually absent: "includes AWS and Kubernetes" with AWS present
    // becomes "Left out: Kubernetes", never a false omission of AWS.
    if (missing.length < claim.named.length) return `Left out: ${missing.join(' ')}.`;
    const item = claim.item.charAt(0).toUpperCase() + claim.item.slice(1);
    return `Left out: ${item}.`;
  });
}
// A suggestion is optional advice to the candidate, not a factual claim in the resume,
// letter or answers. When the reviewer's only blocking issues target a suggestion or
// note, dropping those notes resolves them without another drafting pass. The test is
// deliberately narrow: an issue that mentions a document fact still goes to the redraft.
const SUGGESTION_ISSUE = /\b(?:suggestions?|notes?)\b/i;
const DOCUMENT_ISSUE = /\b(?:resume|cv|cover letter|letter|answers?|bullets?|claims?|employers?|job titles?|dates?|degrees?|certifications?|licen[cs]es?|numbers?|salary|compensation)\b/i;
// A complaint whose subject is a note ("A suggestion is wrong: it says the certification
// heading uses September 2025…", "Remove or correct that suggestion") names the document
// subject the note talks about, so DOCUMENT_ISSUE alone would treat it as a document
// fact. It is about the note when its first sentence makes the note the subject or asks
// for the note to go, and it cites no resume, letter or answer entry.
const NOTE_SUBJECT = /^\s*(?:(?:the|a|an|one|this|that|its|first|second|last|final)\s+)?(?:[\w'-]+\s+){0,3}?(?:suggestions?|notes?)\b[^.]{0,160}?\b(?:is|are|was|were)\s+(?:wrong|incorrect|inaccurate|mistaken|false|misleading|outdated|stale|contradict\w*|not (?:accurate|correct|true|supported))\b/i;
const NOTE_FIX = /\b(?:remove|drop|delete|correct|fix|revise)\s+(?:or\s+(?:remove|drop|delete|correct|fix|revise)\s+)?(?:that|this|the|those|these)\s+(?:suggestions?|notes?)\b/i;
const DOCUMENT_REF = /\b(?:resume|answer):\s*\d+|\bcover(?:\s*letter)?:\s*\d+/i;
const aboutNote = text => {
  if (DOCUMENT_REF.test(text)) return false;
  const first = text.split(/(?<=[.!?])\s+/)[0] || '';
  return NOTE_SUBJECT.test(first) || (SUGGESTION_ISSUE.test(first) && NOTE_FIX.test(text));
};
export function dropSuggestionIssues(packet, review) {
  if (review.blockingCalibration) return null;
  const issues = Array.isArray(review?.issues) ? review.issues : [];
  const suggestions = Array.isArray(packet?.suggestions) ? packet.suggestions : [];
  if (!issues.length || !suggestions.length) return null;
  const onlySuggestions = issues.every(issue => {
    const text = String(issue || '');
    return SUGGESTION_ISSUE.test(text) && (!DOCUMENT_ISSUE.test(text.replace(SUGGESTION_ISSUE, ' ')) || aboutNote(text));
  });
  if (!onlySuggestions) return null;
  packet.suggestions = [];
  return { dropped: suggestions, reviewerIssues: [...issues] };
}
const GRAFT_WORDS = ['recurring', 'daily', 'weekly', 'monthly', 'quarterly', 'ongoing', 'enterprise-wide', 'company-wide', 'organization-wide', 'organisation-wide', 'firm-wide', 'global', 'end-to-end', 'at scale', 'cross-functional'];
const RELATIVE_DATE = /\b(?:(?:last|this past|this|past|previous) (?:summer|spring|fall|autumn|winter|year|semester|quarter)|recently|a few (?:months|years) ago)\b/gi;
const EMPLOYER_REF = /\b(?:your|at\s+[a-z0-9]|join(?:ing)?\s+(?:your|the)|the\s+(?:company|team|role|position|org|organization|platform|department))\b/gi;
const CANDIDATE_PRONOUN = /\b(?:i|my|me|we|our)\b/i;
const graftText = value => String(value ?? '').toLowerCase();
const phrasePattern = (phrase, flags = '') => new RegExp(`(?:^|[^a-z])(${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/-/g, '[-\\s]')})(?=[^a-z]|$)`, flags);
const hasPhrase = (text, phrase) => phrasePattern(phrase).test(text);
const employerCoverGraft = (text, idx) => {
  const clause = text.slice(Math.max(0, idx - 60), idx).split(/[.!?;:\n]/).at(-1) || '';
  const refs = [...clause.matchAll(EMPLOYER_REF)];
  const lastRef = refs.at(-1);
  return Boolean(lastRef && !CANDIDATE_PRONOUN.test(clause.slice(lastRef.index + lastRef[0].length)));
};
// Deterministic findings for the grounding rules: a posting cadence or scope word on a
// candidate line that no factual source uses, and a relative date no source uses.
export function groundingIssues(packet, { sources = [], jobText = '' } = {}) {
  const factual = graftText(factualSources(sources).map(source => source.text).join('\n'));
  const posting = graftText(jobText);
  const items = [
    ...(packet?.resume || []).map((entry, index) => ({ id: `resume:${index}`, text: entry?.text })),
    ...(packet?.answers || []).map((answer, index) => ({ id: `answer:${index}`, text: answer?.answer })),
    ...(packet?.coverLetter ? [{ id: 'cover', text: packet.coverLetter }] : []),
  ];
  const issues = [];
  for (const item of items) {
    const text = graftText(item.text);
    for (const word of GRAFT_WORDS) {
      if (!hasPhrase(posting, word) || hasPhrase(factual, word)) continue;
      for (const match of text.matchAll(phrasePattern(word, 'g'))) {
        const idx = match.index + match[0].length - match[1].length;
        if (item.id === 'cover' && employerCoverGraft(text, idx)) continue;
        issues.push({ id: item.id, kind: 'posting-graft', word, text: String(item.text ?? '') });
        break;
      }
    }
    for (const match of String(item.text ?? '').matchAll(RELATIVE_DATE)) if (!hasPhrase(factual, match[0].toLowerCase())) issues.push({ id: item.id, kind: 'relative-date', word: match[0], text: String(item.text ?? '') });
  }
  return issues;
}
export const groundingRetryFeedback = issues => issues.map(issue => issue.kind === 'posting-graft'
  ? `${issue.id} ("${condensed(issue.text, 160)}") uses the posting's word "${issue.word}", which no candidate source says about this work. Remove it or use the source's own wording.`
  : `${issue.id} ("${condensed(issue.text, 160)}") says "${issue.word}" where the sources give a concrete date. Use the source's date exactly.`);
export const groundingSuggestions = issues => [...new Set(issues.map(issue => issue.kind === 'posting-graft'
  ? `Check ${issue.id}: "${issue.word}" comes from the posting, not your sources.`
  : `Check ${issue.id}: "${issue.word}" replaces a date your sources state; use the exact date.`))];

// The corrective retry after a failed factual review: the reviewer's issues, the exact
// entries they name (by id, with their heading and text), and the approved master's
// headings with the lines each one holds, so the redraft can put every line back under
// the heading its source gives instead of guessing again.
// Two titles at one employer written above one block of bullets: a bullet under either
// title is bound to its role by the source itself. A reviewer who does not see that
// reports the placement as unsupported; the source's own layout settles it.
const HEADING_ISSUE = /\bheading\b|\bunder the\b|\bplaces?\b|\bbind(?:s|ing)?\b/i;
export function dropSharedTitleIssues(review, packet, sources = []) {
  const issues = Array.isArray(review?.issues) ? review.issues : [];
  const kept = issues.filter(issue => {
    if (!HEADING_ISSUE.test(issue)) return true;
    const indexes = [...String(issue).matchAll(/\bresume\s*[:#]?\s*(\d+)\b/gi)].map(match => Number(match[1]));
    if (!indexes.length) return true;
    return !indexes.every(index => {
      const entry = packet?.resume?.[index];
      return entry?.heading && (entry.evidence || []).some(({ sourceId, quote }) => headingLinkedToEvidence(entry.heading, quote, sources.find(source => source.id === sourceId)?.text));
    });
  });
  return kept.length === issues.length ? review : { ...review, issues: kept, passed: kept.length ? review.passed : true };
}
function enforceCalibration(packet, review, sources, line, jobText = '') {
  const blocking = blockingFindings(gradePacket(packet, sources, review.calibration, line, { jobText }));
  if (!blocking.length) return review;
  const issues = blocking.map(claim => `${claim.id} ("${condensed(claim.text, 160)}"): ${claim.reason} Remove the number or cite a factual source that states it.`);
  return { ...review, passed: false, issues: [...issues, ...review.issues].slice(0, 40), blockingCalibration: blocking.map(claim => claim.id) };
}
const ENTRY_ID = /\b(resume|answer)\s*[:#]?\s*(\d+)\b|\b(cover)(?:\s*letter)?(?::(\d+))?\b/gi;
export function reviewRepair({ review, packet, standard = null, extra = [] } = {}) {
  const issues = [...(Array.isArray(review?.issues) ? review.issues : []), ...extra].map(issue => String(issue));
  const ids = new Set();
  for (const issue of issues) for (const match of issue.matchAll(ENTRY_ID)) ids.add(match[3] ? (match[4] ? `cover:${match[4]}` : 'cover') : `${match[1].toLowerCase()}:${match[2]}`);
  for (const rating of Array.isArray(review?.calibration) ? review.calibration : []) if (['unsupported', 'stretched'].includes(rating?.rating) && typeof rating?.id === 'string' && /^(?:resume|answer):\d+$/.test(rating.id)) ids.add(rating.id);
  if (!ids.size && issues.length) for (let index = 0; index < (packet?.resume?.length || 0); index++) ids.add(`resume:${index}`);
  const entries = [...ids].map(id => {
    if (id === 'cover' || id.startsWith('cover:')) return { id, text: condensed(packet?.coverLetter, 2000) };
    const [kind, index] = id.split(':');
    const item = kind === 'resume' ? packet?.resume?.[Number(index)] : packet?.answers?.[Number(index)];
    if (!item) return null;
    return kind === 'resume' ? { id, section: item.section ?? null, heading: item.heading ?? null, text: item.text ?? '' } : { id, question: item.question ?? '', text: item.answer ?? '' };
  }).filter(Boolean);
  const approvedHeadings = [];
  for (const entry of standard?.resume || []) {
    const key = entry.heading ? headingKey(entry.heading) : `none:${entry.section}`;
    let group = approvedHeadings.find(item => item.key === key);
    if (!group) approvedHeadings.push(group = { key, section: entry.section ?? null, heading: entry.heading ?? null, lines: [] });
    if (group.lines.length < 12) group.lines.push(condensed(entry.text, 200));
  }
  return {
    issues,
    entries,
    approvedHeadings: approvedHeadings.map(({ key, ...rest }) => rest),
    rule: 'Fix each issue in the entry it names. Put every line under the approved heading that holds it in approvedHeadings (a line with heading null there stays unheaded or under its own source heading), keep each heading\'s org, title, location and dates exactly as approved, and remove a claim rather than reattributing it.',
  };
}
// A revision that only concerns the cover letter never touches the resume, headline
// or answers: they stay exactly as the candidate last saw them.
const LETTER_WORDS = /\b(?:cover letter|letter|opening|closing|sign-?off|salutation|paragraphs?)\b/i;
const OTHER_PART_WORDS = /\b(?:resume|cv|headline|answers?|questions?|everything|whole packet|all documents)\b|\b(?:and|also|then)\b[^.!?]*\b(?:bullets?|summary line|skills section|education section|experience section)\b/i;
export const revisionScope = request => LETTER_WORDS.test(String(request || '')) && !OTHER_PART_WORDS.test(String(request || '').replace(/\bcover letter\b/gi, ' ')) ? 'cover-letter' : 'all';
const protectedParts = previous => ({ headline: previous.headline, resume: previous.resume, answers: previous.answers });

// The fit score shown to the candidate: one decimal, never rounded across the 4.0
// threshold (3.96 shows as 3.9, not 4.0). Policy compares the unrounded rawScore.
export const displayScore = raw => {
  const rounded = Math.round(raw * 10) / 10;
  return raw < 4 && rounded >= 4 ? 3.9 : rounded;
};

function ready(state, fallbackProvider, kind) {
  if (!state.provider && !fallbackProvider) throw new Error('Connect an AI first: open Connections and follow its steps.');
  // A first fit check compares one supplied role to the resume. Never infer
  // the candidate's preferred roles or home location from the posting.
  if (kind === 'evaluate') {
    if (!state.profile.name || !state.profile.resume) throw new Error('Save your name and resume in My profile first.');
    return;
  }
  if (!state.profile.name || !state.profile.resume || !state.profile.roles || !state.profile.location) throw new Error('Save your name, resume, target roles, and location in My profile first.');
}
// The fields a task actually changed on its copy of a job. Committing only these keeps
// everything edited while the task ran (record, status history, feature data) intact.
export function taskChanges(before, after) {
  const changes = {};
  for (const key of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    if (JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key])) changes[key] = after[key];
  }
  return changes;
}
// A packet is out of date when the profile changed, the posting changed, or this role's own
// answers changed after it was written. The answers belong to this role alone: changing
// them never marks any other role's packet out of date.
export const answersHash = job => digest(job?.roleAnswers || '');
export const packetIsStale = (job, context) => !!job?.packet && (job.contextHash !== context.hash
  || job.packetJobHash !== digest([job.url, job.company, job.title, job.description])
  || (job.packetAnswersHash !== undefined && job.packetAnswersHash !== answersHash(job)));
export function assertPacketFresh(job, context) {
  if (blockingFindings(job?.calibration).length) throw new Error('Resolve unsupported factual claims before using this packet.');
  // Two different situations, two different next steps: a person who never prepared a
  // packet is not told to "regenerate" one.
  if (!job?.packet) throw new Error('This role has no application packet yet. Choose the role, then press Prepare application.');
  if (packetIsStale(job, context)) throw new Error('This packet needs to be regenerated from the current profile and job.');
}
export function packetIdentity(job) { return digest({ contextHash: job.contextHash, packet: job.packet, pdfHash: job.pdfHash, coverPdfHash: job.coverPdfHash, job: [job.url, job.company, job.title, job.description] }); }
// Both rendered documents still match the hashes recorded when they were written.
export async function verifyPacketFiles(workspace, job) {
  for (const [file, hash, label] of [[job?.pdf, job?.pdfHash, 'resume'], [job?.coverPdf, job?.coverPdfHash, 'cover letter']]) {
    if (!file && !hash) continue;
    if (!file || !hash) throw new Error(`The ${label} file is not recorded. Prepare the application again.`);
    const bytes = await workspace.readBinary(file).catch(() => null);
    if (!bytes) throw new Error(`The ${label} file is missing on this computer. Prepare the application again.`);
    if (digest(bytes) !== hash) throw new Error(`The ${label} file changed after it was written. Prepare the application again.`);
  }
  return true;
}

// U14: the master and the packet can apply the humanizer rules inside the drafting
// call instead of spending a second model call on them. The rules travel in the
// draft's INPUT (humanizeRules), so the instruction text stays the product contract
// the controlled fixture dispatches on, and the old two-call path stays available.
// Default off: a folded draft has no pre-rewrite to check, so safeRewrite (numbers
// and {company}/{role} slots unchanged) cannot run. PLAINHAND_FOLD_HUMANIZE=1/0
// overrides the setting for one harness run without editing the setting in state.
export function foldedHumanize(state) {
  const env = process.env.PLAINHAND_FOLD_HUMANIZE;
  if (env === '1') return true;
  if (env === '0') return false;
  return state?.settings?.foldHumanize === true;
}
const foldInput = folded => folded ? { humanizeRules: HUMANIZE_INSTRUCTION } : {};
// The report the UI and evidence use when no separate rewrite happened. tellsAfter is
// measured on the final text, so a folded draft that still reads like AI prose is
// visible instead of being reported as clean.
const foldedHumanizer = packet => {
  const tellsAfter = [...new Set(humanizeItems(packet).flatMap(item => aiTells(item.text)))];
  return { folded: true, changed: 0, kept: [], tellsBefore: tellsAfter.length, tellsAfter, remaining: [] };
};

export async function renderPacket(workspace, state, job, packet, { renderDocuments } = {}) {
  // Distinct jobs never share a path ("C++ Engineer" and "C# Engineer" slug the same),
  // and a different packet for the same job is a new version: a revision or a failed
  // render never overwrites the documents an earlier packet was approved with.
  const artifactDate = now().slice(0, 10);
  const directory = `output/packets/${digest([job.id, job.url]).slice(0, 12)}/${randomUUID()}`;
  const identity = `${slug(state.profile.name)}-${slug(job.company)}-${slug(job.title)}-${artifactDate}`;
  const resumeBase = `${directory}/cv-${identity}`;
  const letterBase = `${directory}/cover-letter-${identity}`;
  const answersBase = `${directory}/answers-${identity}`;
  // The candidate's own resume format (plainhand/resume-format.mjs), or the default.
  const format = state.resumeFormat || DEFAULT_FORMAT;
  const html = renderResumeHtml(format, state.profile, packet, job.title);
  const letter = renderLetterHtml(format, state.profile, job, packet.coverLetter);
  await workspace.write(resumeBase + '.html', html);
  await workspace.write(letterBase + '.html', letter);
  let browser;
  let pageCount = 1;
  try {
    if (renderDocuments) {
      const [pdf, cover] = await renderDocuments([html, letter]);
      pageCount = Math.max(1, (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length);
      await workspace.write(resumeBase + '.pdf', pdf);
      await workspace.write(letterBase + '.pdf', cover);
    } else {
      browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      await page.setContent(html);
      const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true });
      // Count page objects for metadata without introducing a PDF dependency.
      pageCount = Math.max(1, (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length);
      await workspace.write(resumeBase + '.pdf', pdf);
      await page.setContent(letter);
      await workspace.write(letterBase + '.pdf', await page.pdf({ printBackground: true, preferCSSPageSize: true }));
    }
  } catch (error) { if (renderDocuments) throw error; throw new Error('Plainhand could not make the PDF because its PDF browser is missing. Close Plainhand, open it again with the command plainhand, and press Try again. If it still fails, open Get help. Your profile and job are saved.'); }
  finally { await browser?.close(); }
  await workspace.write(answersBase + '.md', `# ${job.company} — ${job.title}\n\n${packet.answers.map(a => `## ${a.question}\n\n${a.answer}\n\nSources: ${a.evidence.map(e => e.sourceId).join(', ')}`).join('\n\n')}\n`);
  const baseMetadata = { candidate: slug(state.profile.name), company: job.company, company_slug: slug(job.company), role: job.title, role_slug: slug(job.title), artifact_date: artifactDate, generated_at: now(), source_baseline: await workspace.read('data/resume-source.yml') ? 'data/resume-source.yml' : 'cv.md', job_source: job.url, job_source_type: 'url', report_path: job.reportPath, report_id: path.basename(job.reportPath, '.md'), jd_fingerprint: digest(job.description), generator: 'plainhand/workflow.mjs', generator_version: '1', status: 'ready' };
  for (const [base, type, extra] of [[resumeBase, 'resume', { page_count: pageCount, template_id: format.source === 'default' ? 'plainhand-default' : 'candidate-format', format: format.page || 'letter' }], [letterBase, 'cover_letter', { variants: ['html', 'pdf'] }], [answersBase, 'answers', { answer_sources: ['cv.md', 'data/plainhand/workspace.json'] }]]) {
    await workspace.write(base + '.meta.md', `---\n${yaml.dump({ ...baseMetadata, artifact_type: type, content_fingerprint: digest(packet), ...extra })}---\n`);
  }
  return { pdf: resumeBase + '.pdf', pdfHash: digest(await workspace.readBinary(resumeBase + '.pdf')), coverPdf: letterBase + '.pdf', coverPdfHash: digest(await workspace.readBinary(letterBase + '.pdf')), artifacts: [resumeBase + '.pdf', letterBase + '.pdf', answersBase + '.md'] };
}

// Thrown by a deferred agent (plainhand/cloud/steps.mjs) to stop a run at a model call
// that a chat app has not answered yet. The run then records nothing: no failure, no commit.
export class TaskPaused extends Error {}

// A task that was running or waiting when Plainhand closed. Retrying starts it again from
// the beginning (nothing is resumed mid-way), so the wording promises nothing more.
export const STOPPED_MESSAGE = 'Stopped when Plainhand closed. Try again.';

const SUBMITTED_STATUSES = ['Applied', 'Responded', 'Interview', 'Offer', 'Rejected'];
const SUBMITTED_EVALUATION = 'This application was already submitted, so its fit check is kept as it was when you applied.';
// Work that started before the candidate confirmed a submission must not replace what was
// sent: the packet, its documents and the submitted stage stay exactly as they were.
function assertNotSubmitted(job) {
  if (job?.submittedAt || SUBMITTED_STATUSES.includes(job?.status)) throw new Error('You marked this application as submitted while it was being prepared, so the version you sent is kept and nothing was changed.');
}

export class Workflow {
  // defaultProvider: the provider id used when the candidate has not selected one (the
  // hosted connector, where the chat app itself does the model work). null locally.
  // clock returns an ISO timestamp; tests replace it to drive the autonomy day limit.
  constructor(workspace, { agent = executeAgent, verifier = verifyJob, scanner = discover, renderer = renderPacket, textExtractor = extractPdfText, clock = now } = {}) {
    this.workspace = workspace; this.usage = new UsageLedger(workspace);
    this.agent = (...args) => this.usage.track(agent, ...args);
    this.verifier = verifier; this.scanner = scanner; this.renderer = renderer; this.textExtractor = textExtractor; this.clock = clock;
    this.controllers = new Map(); this.queue = Promise.resolve(); this.stopped = false;
    this.handlers = new Map(); this.defaultProvider = null;
  }
  // Feature task kinds (plainhand/features). The handler gets the same tools the built-in
  // tasks use: provider calls through run(), cancellation through check(), progress updates.
  registerTask(kind, { handler, needsProfile = true }) {
    if (['interview', 'evaluate', 'prepare', 'discover', 'standard', 'revise'].includes(kind) || this.handlers.has(kind)) throw new Error(`Task kind "${kind}" is already registered.`);
    this.handlers.set(kind, { handler, needsProfile });
  }
  async recover() {
    await this.usage.recover();
    await this.workspace.mutate(state => { for (const task of state.tasks) if (['queued', 'running'].includes(task.status)) { task.message = STOPPED_MESSAGE; task.status = 'interrupted'; task.finishedAt = now(); } });
  }
  // Closing the app stops the queue: the running call is aborted, and queued work is
  // left for the next start to mark interrupted instead of running after shutdown.
  // Resolves once the aborted task has recorded that it was interrupted, so closing the
  // app does not exit before that note is written.
  stop() {
    this.stopped = true;
    for (const controller of this.controllers.values()) controller.abort();
    return this.queue.catch(() => {});
  }
  async enqueue(kind, jobId, input = {}) {
    const id = randomUUID();
    await this.workspace.mutate(state => {
      if (state.tasks.some(t => ['running', 'queued'].includes(t.status) && t.kind === kind && t.jobId === jobId)) throw new Error('This task is already queued or running.');
      if (state.tasks.filter(t => ['running', 'queued'].includes(t.status)).length >= 20) throw new Error('Let the current queue finish before adding more tasks.');
      if (!['interview', 'evaluate', 'prepare', 'discover', 'standard', 'revise'].includes(kind) && !this.handlers.has(kind)) throw new Error('Unknown task type.');
      if (kind !== 'discover' && this.handlers.get(kind)?.needsProfile !== false) ready(state, this.defaultProvider, kind);
      if (jobId && !state.jobs.some(j => j.id === jobId)) throw new Error('Job not found.');
      if (input.retryOf) {
        const old = state.tasks.find(t => t.id === input.retryOf);
        if (!old || old.kind !== kind || (old.jobId || null) !== (jobId || null) || !['failed', 'interrupted', 'canceled'].includes(old.status)) throw new Error('Only a matching failed, interrupted or canceled task can be retried.');
      }
      state.tasks.unshift({ id, kind, jobId, input, retryOf: input.retryOf || null, status: 'queued', message: 'Waiting to start', createdAt: now() });
      // Retain history while bounding the size of a workspace.
      state.tasks = state.tasks.slice(0, 150);
    });
    this.queue = this.queue.then(() => this.run(id)).catch(() => {});
    return id;
  }
  // The ATS check on the rendered resume PDF. Advisory: it never fails or blocks a task.
  async atsCheck(artifacts, profile, packet, job, context) {
    try {
      const pdf = await this.workspace.readBinary(artifacts.pdf);
      const supportText = [...(context.sources || []).map(s => s.text), profile.resume, profile.story].filter(Boolean).join('\n');
      return await atsCheckPdf(pdf, { profile, lines: packet.resume.map(e => e.text), posting: job.description, supportText }, { extract: pdf => this.textExtractor(pdf) });
    } catch { return { state: 'unavailable', checks: [], keywords: { covered: [], suggested: [], gaps: [] }, hint: 'The resume text check could not run.', checkedAt: now() }; }
  }
  async progress(id, message) { await this.workspace.mutate(state => { const t = state.tasks.find(t => t.id === id); if (t && t.status !== 'canceled') { t.status = 'running'; t.message = message; } }); }
  async cancel(id) {
    this.controllers.get(id)?.abort();
    await this.workspace.mutate(state => { const task = state.tasks.find(t => t.id === id); if (task && ['queued', 'running'].includes(task.status)) { task.status = 'canceled'; task.message = 'Canceled. Saved work is preserved.'; task.finishedAt = now(); } });
  }
  async run(id) {
    if (this.stopped || this.controllers.has(id)) return;
    let state, task;
    const controller = new AbortController(); this.controllers.set(id, controller);
    const check = () => { if (controller.signal.aborted) throw new Error('Task canceled.'); };
    // Everything after the controller is registered runs inside try/finally: a
    // workspace read error while loading the context records a retryable failure and
    // releases the controller, instead of leaving the task queued forever.
    let context, voiceTarget, formatSections, job = null, original = null, originalJobHash = null;
    const assertJob = current => { if (!current || digest([current.url, current.company, current.title, current.description]) !== originalJobHash) throw new Error('The job changed during this task. Retry with the current description.'); };
    const attempts = new Map();
    // Per-purpose, per-attempt recording on the job: a live run's calls can then show
    // whether a preparation needed a second draft (prepare 2 / humanize 2 / review 2)
    // and which purpose caused it. `attempt` is the ordinal within this task.
    const recordCall = (purpose, attempt) => {
      if (!job) return;
      job.callLog = [...(job.callLog || []), { purpose, attempt }].slice(-60);
    };
    const run = async (instruction, extra) => {
      check();
      const purpose = instruction === REVIEW_INSTRUCTION ? 'review' : instruction === HUMANIZE_INSTRUCTION ? 'humanize' : task.kind;
      const attempt = (attempts.get(purpose) || 0) + 1; attempts.set(purpose, attempt);
      recordCall(purpose, attempt);
      const result = await this.agent(state.provider || this.defaultProvider, instruction, { context, ...extra }, { signal: controller.signal, usageContext: { taskId: id, jobId: task.jobId, retryOf: task.retryOf, purpose, attempt } });
      check(); return result;
    };
    // A task may say what it did in place of the generic "Finished" (discovery: how many roles).
    let finished = 'Finished';
    try {
      state = await this.workspace.load();
      task = state.tasks.find(t => t.id === id);
      if (!task || !['queued', 'running'].includes(task.status) || this.stopped) return;
      check();
      // The role's own answers join this task's sources, never the shared fingerprint.
      context = await this.workspace.context(state, { jobId: task.jobId || null });
      // The candidate's own samples set this run's register target. An excluded source
      // never reaches the provider, so it must not shape the letter either.
      const voiceSamples = context.sources.some(source => source.id === 'writing-samples') ? state.writingSamples || [] : [];
      voiceTarget = voiceTargetOf(voiceSamples);
      // The candidate's saved resume format owns the section order when it names one;
      // otherwise normalizeResume applies the conventional resume order.
      formatSections = state.resumeFormat?.sections || [];
      job = task.jobId ? structuredClone(state.jobs.find(j => j.id === task.jobId)) : null;
      original = job ? structuredClone(job) : null; // to commit only what this task changed
      originalJobHash = job ? digest([job.url, job.company, job.title, job.description]) : null;
      await this.progress(id, task.kind === 'discover' ? 'Reading your saved job sources' : 'Assembling your candidate context');
      if (task.kind === 'interview') {
        // The profile conversation stores candidate statements and generated summaries.
        // What was already asked and answered, by topic: the model sees only the candidate's
        // own messages, so without this it cannot know it asked "since November?" last turn.
        const askedBefore = answeredTopics(state.conversation).slice(-8).map(question => condensed(question, 400));
        // The candidate's own notes on earlier summaries ("I did not lead that team") are
        // applied to every rebuild; a rebuild they asked for writes the full summary now.
        const feedback = (state.understandingFeedback || []).slice(-5).map(note => ({ at: note.at, text: condensed(note.text, 4000) }));
        const previousUnderstanding = feedback.length && state.understanding?.result ? (({ summary, strengths, voice, sampleAnswer }) => ({ summary, strengths, voice, sampleAnswer }))(state.understanding.result) : null;
        // Stretches of six months or more between the jobs on the resume that nobody has asked about yet.
        const openGaps = careerGaps(context.sources, { asOf: new Date(now()) }).filter(gap => !gapAddressed(gap, state.conversation, askedBefore)).slice(0, 2);
        const asking = repair => run(INTERVIEW_INSTRUCTION, { conversation: interviewEvidence(state.conversation), ...(askedBefore.length ? { askedBefore } : {}), ...(repair ? { repair } : {}),
          ...(openGaps.length ? { careerGaps: openGaps.map(gap => ({ between: `${gap.fromLabel} to ${gap.toLabel}`, months: gap.months, after: gap.after, before: gap.before })) } : {}),
          ...(feedback.length ? { candidateFeedback: feedback } : {}), ...(previousUnderstanding ? { previousUnderstanding } : {}), ...(task.input?.fromFeedback ? { rebuildFromFeedback: true } : {}) });
        let result = await asking(null);
        const repeats = reply => Array.isArray(reply?.questions) && reply.questions.slice(0, 1).some(question => repeatsAnswered(String(question), askedBefore));
        // A question about a period or topic the candidate already answered is never asked
        // again, whatever its wording: one repair names it, and a second miss drops it.
        if (repeats(result)) {
          await this.progress(id, 'Choosing a question you have not answered yet');
          result = await asking(`Your question "${condensed(result.questions[0], 300)}" asks again about something the candidate already answered (askedBefore). Ask about a different topic, or ask nothing and write the full summary.`);
        }
        requireText(result.summary, 'profile summary'); requireText(result.voice, 'voice'); requireText(result.sampleAnswer, 'sample answer');
        for (const key of ['strengths', 'questions', 'gaps']) result[key] = strings(result[key], key);
        result.questions = repeats(result) ? [] : result.questions.slice(0, 1);
        // A gap is asked about in the first two turns whatever the model chose to ask: the answer
        // may change how the whole story is told, and a person should never discover later that
        // nobody asked. The question is kind and optional (career-gaps.mjs).
        if (openGaps.length && interviewEvidence(state.conversation).length <= 2) {
          const [gap] = openGaps;
          const asksIt = question => new RegExp(`\\b(?:gap|break|time (?:off|away)|between (?:jobs|roles))\\b|${gap.fromYear}|${gap.toYear}`, 'i').test(String(question));
          if (!result.questions.some(asksIt)) result.questions = [gapQuestion(gap)];
        }
        await this.workspace.mutate(async latest => {
          if ((await this.workspace.context(latest)).hash !== context.hash || digest(latest.conversation) !== digest(state.conversation)) throw new Error('Your profile or interview changed. Run the understanding step again.');
          latest.understanding = { result, contextHash: context.baseHash, approved: false, createdAt: now() };
          logUnderstanding(latest, { event: 'built', questions: result.questions.length, gaps: result.gaps.length });
          latest.conversation.push({ role: 'assistant', kind: 'summary', text: result.summary + '\n\n' + result.questions.join('\n'), at: now() });
        });
      } else if (task.kind === 'discover') {
        const sources = state.sources;
        if (!sources.length) throw new Error('Add a company career board under Find jobs first.');
        const found = [], failures = [];
        for (const source of sources) {
          check(); await this.progress(id, `Checking ${source.name}`);
          try { for (const item of await this.scanner(source, task.input.filter || '', task.input.location || '')) found.push({ ...item, discovered: { source: source.name, at: now() } }); }
          catch (error) { failures.push(`${source.name}: ${error.message}`); }
        }
        check();
        let added = 0;
        await this.workspace.mutate(latest => {
          added = 0;
          for (const item of found) {
            if (latest.jobs.some(j => j.url === item.url || (j.company.toLowerCase() === item.company.toLowerCase() && j.title.toLowerCase() === item.title.toLowerCase()))) continue;
            // A role the candidate cleared stays cleared until they save it again.
            if (wasCleared(latest, item)) continue;
            latest.jobs.push({ ...item, id: randomUUID(), stage: 'inbox', createdAt: now(), description: '', selected: false }); added++;
          }
          latest.events.unshift({ at: now(), text: `Discovery added ${added} new roles. ${failures.length ? failures.join(' ') : 'No applications were started.'}` });
        });
        if (failures.length === sources.length) throw new Error(failures.join(' '));
        finished = `${added ? `${added} new role${added === 1 ? '' : 's'} added` : 'No new roles'} from ${sources.length - failures.length} of ${sources.length} source${sources.length === 1 ? '' : 's'}.${failures.length ? ` Could not read ${failures.join(' ')}` : ''}`;
      } else if (task.kind === 'evaluate') {
        // The fit check a submitted application was sent with is part of its record.
        if (job.submittedAt) throw new Error(SUBMITTED_EVALUATION);
        await this.progress(id, 'Opening the posting to verify the exact role');
        job.verification = await this.verifier(job);
        check();
        if (job.verification.description) job.description = job.verification.description;
        if (job.verification.state === 'closed') throw new Error('This posting is closed. Keep it for reference or discard it.');
        if (!job.description || job.description.length < 100) throw new Error('Paste the job description before evaluating. The page could not be read.');
        // Deterministic posting check before any provider sees the text (posting-integrity.mjs).
        // Hidden passages only count when this description is the page the verifier read.
        job.integrity = integrityRecord(job.description, job.verification.description === job.description ? job.verification.hidden : []);
        await this.progress(id, 'Matching the role against your evidence');
        // Re-evaluating the same job against the same profile asks the same question.
        // The profile context hash and the sanitized posting are that question's
        // identity; a hit skips the provider call and keeps the stored, validated result.
        const provider = state.provider || this.defaultProvider;
        const evaluationData = { job: providerJob(job) };
        const cache = new AgentCache(this.workspace);
        // Key on what the judgment actually depends on: the profile context and the
        // sanitized posting. The rest of providerJob is bookkeeping (verification time,
        // stage, the previous evaluation) that this task itself changes, so including it
        // would make an otherwise identical re-evaluation miss its own cache entry.
        const cacheKey = cache.key({ provider, instruction: EVALUATE_INSTRUCTION, data: { contextHash: context.hash, job: { url: job.url, company: job.company, title: job.title, description: providerDescription(job.description || ''), ...(job.roleAnswers ? { answers: job.roleAnswers } : {}) } } });
        const cached = await cache.get(cacheKey);
        const result = cached || await run(EVALUATE_INSTRUCTION, evaluationData);
        if (!Number.isFinite(result.score) || result.score < 0 || result.score > 5 || !['Apply', 'Investigate', 'Skip'].includes(result.recommendation)) throw new Error('Plainhand could not read the AI’s evaluation. Press Try again.');
        requireText(result.summary, 'evaluation summary');
        for (const key of ['gaps', 'questions', 'legitimacyNotes']) result[key] = strings(result[key], key);
        list(result.matches, 'matches');
        if (result.matches.some(m => !hasEvidence(m, context) || !cleanEntry(m.text))) throw new Error('An evaluation claim lacks valid source evidence. Retry after checking your profile.');
        // Policy compares the validated, unrounded score; the shown score is never
        // rounded across the threshold (3.96 stays below 4.0).
        if (result.hardBlockers !== undefined) result.hardBlockers = strings(result.hardBlockers, 'hard blockers');
        result.rawScore = cached ? fitScore(result) : result.score;
        result.score = displayScore(result.rawScore);
        // The stored label is app policy; keep the model's own label for measurement.
        result.modelRecommendation = cached ? result.modelRecommendation ?? result.recommendation : result.recommendation;
        // Apply needs a validated score of at least 4.0 and at least one cited match.
        if (result.recommendation === 'Apply' && (result.rawScore < 4 || !result.matches.length)) result.recommendation = 'Investigate';
        // Only a result that passed every check and policy adjustment is cached, so a
        // malformed reply is retried against the provider, never replayed.
        if (!cached) await cache.put(cacheKey, { provider, purpose: 'evaluate', result });
        job.evaluation = result; job.stage = 'evaluated'; job.status = job.status || 'Evaluated'; job.contextHash = context.hash;
        job.reportPath = `reports/hl-${job.id.slice(0, 8)}-${slug(job.company)}-${now().slice(0, 10)}.md`;
        const report = `# ${job.company} — ${job.title}\n\n**Score:** ${result.score}/5\n**URL:** ${job.url}\n**PDF:** pending\n**Legitimacy:** ${job.verification.legitimacy}\n**Verification:** ${job.verification.state}\n\n## A. Role summary\n${result.summary}\n\n## B. Evidence and fit\n${result.matches.map(m => `- ${m.text}\n  Sources: ${m.evidence.map(e => `${e.sourceId}: “${e.quote}”`).join('; ')}`).join('\n')}\n\n## C. Level and gaps\n${result.gaps.map(s => '- ' + s).join('\n')}\n\n## D. Compensation\nCandidate preference: ${state.profile.compensation || 'Not provided; ask the candidate.'}\n\n## E. Personalization\n${state.profile.roles || 'Target roles not provided.'}\n\n## F. Questions and next action\n${result.recommendation}\n${result.questions.map(s => '- ' + s).join('\n')}\n\n## G. Posting legitimacy\n**Posting check:** ${job.integrity.summary}\n${job.integrity.findings.filter(f => f.severity === 'warn').map(f => `- ${f.detail}`).join('\n')}${job.integrity.findings.some(f => f.severity === 'warn') ? '\n' : ''}\n${job.verification.reason}\n${result.legitimacyNotes.map(s => '- ' + s).join('\n')}\n`;
        await this.workspace.mutate(async latest => {
          await this.assertContext(latest, context);
          const current = latest.jobs.find(j => j.id === job.id);
          assertJob(current);
          if (current.submittedAt) throw new Error(SUBMITTED_EVALUATION);
          Object.assign(current, taskChanges(original, job), { status: current.status || job.status, approvedHash: null, packetJobHash: null });
          await this.workspace.write(job.reportPath, report);
          await syncTracker(this.workspace, latest);
        });
        // Opt-in autonomy: a strong match may be prepared from the approved master resume. Never submitted.
        await this.autoPrepare(job.id, context.hash);
      } else if (task.kind === 'standard') {
        const previous = state.standard?.draft || null, request = task.input.request || '';
        if (request && !previous) throw new Error('Write your master resume before asking for changes.');
        await this.progress(id, request ? 'Revising your master resume as you asked' : 'Writing your master resume and base cover letter');
        const line = lineInput(state, null), lineData = { ...(line ? { candidateLine: line } : {}), ...(state.resumeFormat?.sections?.length ? { format: { sections: state.resumeFormat.sections } } : {}) };
        const folded = foldedHumanize(state);
        let draft, review, humanizer;
        const reviewAttempts = [];
        // The master must cover the candidate's own resume. A first draft that leaves
        // lines out gets one more pass with those lines named; a revision the
        // candidate asked for is not second-guessed.
        const ownResume = context.sources.find(source => source.id === 'cv')?.text || '';
        // The candidate's own resume lines and every role, credential, degree and
        // numbered result in the sources: the two views of what a master must keep.
        const missingItems = entries => [...new Set([
          ...masterCoverage(ownResume, entries).missing,
          ...masterCompleteness(context.sources, entries).missing.map(item => item.label || item.text),
        ])];
        let missing = [], fallback = null, evidencePrompt = [], repairs = [], bindings = [];
        for (let attempt = 0; attempt < 2; attempt++) {
          const base = attempt ? draft : previous;
          try {
            draft = await run(STANDARD_INSTRUCTION, { ...lineData, ...(attempt && review && !review.passed ? { reviewRepair: reviewRepair({ review, packet: draft, standard: standardInput(state, context.hash) }) } : {}), ...foldInput(folded), ...(voiceTarget ? { voiceTarget } : {}), ...(request || attempt ? { previous: base } : {}), ...(request ? { revisionRequest: request } : {}), ...(attempt ? { reviewFeedback: [...evidencePrompt, ...(review?.issues || [])] } : {}), ...(attempt && missing.length ? { missingFromResume: missing } : {}) });
            requireText(draft.headline, 'headline'); requireText(draft.coverLetter, 'cover letter', 25000); list(draft.resume, 'resume', MASTER_RESUME_LIMIT);
            draft.suggestions = strings(draft.suggestions || [], 'optional suggestions');
            draft.resume = normalizeResume(dedupeResume(draft.resume.filter(keepMasterRow)), { sections: formatSections });
            const uncited = draft.resume.filter(item => !hasEvidence(item, context));
            if (!draft.resume.length) throw new Error(MASTER_EVIDENCE_ERROR);
            if (uncited.length) {
              if (attempt === 1) throw new Error(MASTER_EVIDENCE_ERROR);
              // This redraft is happening for the evidence failure; name the completeness
              // gaps in the same pass so they never cost a second retry of their own.
              missing = request ? [] : missingItems(draft.resume);
              evidencePrompt = evidenceRetryFeedback(uncited.map((item, index) => ({ kind: 'Resume entry', index, item })));
              await this.progress(id, 'Correcting claims without an exact source reference');
              continue;
            }
            for (const item of draft.resume) { requireText(item.section, 'resume section', 100); if (!headingOnlyRow(item) && !headingOnlyRoleRow(item)) requireText(item.text, 'resume entry', 10000); }
            verifyHeadings(draft.resume, factualSources(context.sources));
            // Titles and dates the candidate's own resume states for a role (two titles over one block
            // of bullets, say) are given back to lines whose heading carries the employer alone.
            { const restoredHeadings = restoreRoleHeadings(draft.resume, context.sources); draft.resume = restoredHeadings.resume; draft.suggestions = dropRestoredHeadingNotes(draft.suggestions, restoredHeadings.restored); }
            draft.resume = normalizeResume(draft.resume.filter(item => !blankText(item) || Boolean(item?.heading)), { sections: formatSections });
            if (!draft.resume.length) throw new Error(MASTER_EVIDENCE_ERROR);
            // A line whose employer the conversation makes clear goes under that employer; a
            // career break is a dated entry in date order, or is left out with a note.
            const settled = settleResume(draft.resume, { conversation: state.conversation, sections: formatSections, order: !request });
            if (!settled.resume.length) throw new Error(MASTER_EVIDENCE_ERROR);
            draft.resume = settled.resume;
            draft.suggestions = careerBreakNote(draft.suggestions, settled.dropped, 'rewrite your master resume');
            bindings = verifiedPlacements(draft.resume, state.conversation);
            // On the last drafting pass, a stated credential or source role the draft
            // still omits is added from its exact quote before the review, so the
            // reviewer checks the complete master and the suggestions describe it.
            if (attempt === 1 && !request) {
              const completed = completeMasterResume(context.sources, draft.resume);
              repairs = completed.added;
              if (completed.added.length) {
                draft.resume = normalizeResume(completed.resume, { sections: formatSections });
                draft.suggestions = dropRepairedOmissions(draft.suggestions, completed.added);
              }
            }
            // A blank education or credential row is legal; the humanizer rewrites lines,
            // so restore its empty text if a pass added filler the renderer would show.
            const blankRows = draft.resume.map((item, index) => blankText(item) ? index : -1).filter(index => index >= 0);
            if (folded) humanizer = foldedHumanizer({ ...draft, answers: [] });
            else {
              await this.progress(id, 'Removing AI writing patterns');
              ({ packet: draft, report: humanizer } = applyHumanized({ ...draft, answers: [] }, await run(HUMANIZE_INSTRUCTION, { items: humanizeItems({ ...draft, answers: [] }), ...(voiceTarget ? { voiceTarget } : {}) }), { voiceTarget, voiceSamples }));
            }
            for (const index of blankRows) if (draft.resume[index]) draft.resume[index].text = '';
            draft.suggestions = guardSuggestions(draft.suggestions, draft.resume, draft.coverLetter);
            await this.progress(id, 'Checking factual claims against the original sources');
            review = await run(REVIEW_INSTRUCTION, { job: STANDARD_JOB, packet: { ...draft, answers: [] }, ...lineData, ...(bindings.length ? { interviewBindings: bindings } : {}) });
            if (typeof review.passed !== 'boolean') throw new Error('The reviewer returned an invalid result. Retry.');
            review.issues = strings(review.issues, 'review issues');
            review = enforceCalibration(draft, review, context.sources, candidateLine(state));
            reviewAttempts.push({ attempt: attempt + 1, ...review });
            // A note-only finding never redrafts the master; the notes are dropped and
            // the reviewer's original issues stay in reviewAttempts for the record.
            const suggestionOnly = dropSuggestionIssues(draft, review);
            if (suggestionOnly) {
              review = { ...review, passed: true, issues: [], resolved: { kind: 'dropped-suggestions', ...suggestionOnly } };
              break;
            }
          } catch (error) {
            // A redraft that only added missing lines must not lose the reviewed first draft.
            check(); if (!fallback || error instanceof TaskPaused) throw error;
            ({ draft, review, humanizer } = fallback); repairs = []; break;
          }
          const reviewed = review.passed && !review.issues.length;
          if (attempt === 1 && fallback) {
            // Keep the first reviewed draft when the redraft is worse by either
            // measure: the candidate's own resume lines, or the completeness items
            // (roles, credentials, degrees, numbered results) parsed from the sources.
            const coverage = entries => masterCoverage(ownResume, entries).covered;
            const gaps = entries => masterCompleteness(context.sources, entries).counts.missing;
            if (!reviewed || coverage(draft.resume) < coverage(fallback.draft.resume) || gaps(draft.resume) > gaps(fallback.draft.resume)) { ({ draft, review, humanizer } = fallback); repairs = []; break; }
          }
          // The master must also keep every role, credential, degree and numbered
          // result the candidate's own sources state. Missing items join the resume
          // lines in the same one retry, so a dropped credential or old role costs no
          // extra drafting pass and is never silently absent (U03).
          missing = attempt === 0 && !request ? missingItems(draft.resume) : [];
          if (reviewed && !missing.length) break;
          if (reviewed) fallback = { draft, review, humanizer };
          if (attempt === 0) await this.progress(id, reviewed ? 'Adding resume lines the first draft left out' : 'Correcting unsupported claims using the reviewer’s source checks');
        }
        // A draft the factual review flagged is kept with every flagged issue, never thrown
        // away: the candidate reads both and either tries again or explicitly overrides.
        const flagged = !review.passed || review.issues.length > 0;
        // Last resort after the one retry: a credential the candidate stated, or a role
        // the source resume states, is never lost because the draft omitted it. Each
        // added row carries its exact source quote; nothing is invented.
        if (!request) {
          const completed = completeMasterResume(context.sources, draft.resume);
          if (completed.added.length) {
            repairs = [...repairs, ...completed.added];
            draft.resume = normalizeResume(completed.resume, { sections: formatSections });
            draft.suggestions = dropRepairedOmissions(draft.suggestions, completed.added);
          }
        }
        // The master's notes are read against the master as it ships, like a packet's.
        draft.suggestions = reconcileNotes(guardSuggestions(cleanNotes(draft.suggestions), draft.resume, draft.coverLetter), { resume: draft.resume, coverLetter: draft.coverLetter, profile: state.profile, corpus: context.sources.map(source => source.text).join('\n') });
        const clean = { headline: draft.headline, resume: draft.resume.map(({ section, heading, text, evidence }) => ({ section, heading: heading || null, text, evidence })), coverLetter: draft.coverLetter, suggestions: draft.suggestions };
        const calibration = { ...gradePacket({ ...clean, answers: [] }, context.sources, review.calibration, candidateLine(state)), gradedAt: now() };
        const unsupported = blockingFindings(calibration);
        const record = { kind: 'master', draft: clean, review, reviewAttempts, humanizer, calibration, coverage: masterCoverage(ownResume, clean.resume), completeness: masterCompleteness(context.sources, clean.resume), ...(repairs.length ? { repairs: repairs.map(({ section, heading, text }) => ({ section, heading, text })) } : {}), contextHash: context.hash, createdAt: now(), approvedAt: null, approvedHash: null };
        if (flagged || unsupported.length) {
          const issues = flagged ? (review.issues.length ? [...review.issues] : ['The factual review did not pass this draft.']) : unsupported.map(claimIssue);
          await this.workspace.mutate(async latest => {
            check(); await this.assertContext(latest, context);
            latest.standardBlocked = { ...record, issues, ...(request ? { request } : {}) };
            latest.events.unshift({ at: now(), text: 'The factual review flagged your new master resume draft. It is kept with every flagged line for you to read; nothing was approved.' });
          });
          throw new Error(flagged ? `The factual review found issues in your master resume: ${review.issues.slice(0, 3).join(' ')}` : 'Resolve unsupported factual claims in the master resume before approval.');
        }
        await this.workspace.mutate(async latest => {
          check(); await this.assertContext(latest, context);
          latest.standard = record;
          delete latest.standardBlocked;
          if (request) latest.revisions = [...(latest.revisions || []), { at: now(), jobId: null, request }].slice(-200);
          latest.events.unshift({ at: now(), text: request ? 'Master resume revised. Review it before applications use it.' : 'Master resume written. Review it before applications use it.' });
        });
      } else if (task.kind === 'prepare' || task.kind === 'revise') {
        const revising = task.kind === 'revise', request = revising ? String(task.input.request || '') : '';
        if (revising && (!job.packet || !request)) throw new Error('Prepare this application before asking for changes.');
        if (job.submittedAt || ['Applied', 'Responded', 'Interview', 'Offer', 'Rejected'].includes(job.status)) throw new Error('This role already has a submitted application. Its saved packet remains available; no new application will be prepared.');
        if (!job.selected || !job.evaluation) throw new Error('Evaluate this role and choose it before preparing an application.');
        if (fitScore(job.evaluation) < 4 && !job.overrideReason) throw new Error('This role scored below 4/5. Record why you want to pursue it before continuing.');
        if (job.contextHash !== context.hash) throw new Error('Your profile changed. Evaluate this job again first.');
        await this.progress(id, revising ? 'Revising your application as you asked' : 'Writing your resume, cover letter, and answers');
        const standard = standardInput(state, context.hash);
        const folded = foldedHumanize(state);
        let packet, humanizer, memory = null;
        let review, scopeGaps = [], credentialGaps = [], experienceGaps = [], carriedRows = [], bindings = [];
        const reviewAttempts = [];
        let evidencePrompt = [];
        const draftStarted = now(), line = lineInput(state, job.id), lineData = { ...(line ? { candidateLine: line } : {}), ...(state.resumeFormat?.sections?.length ? { format: { sections: state.resumeFormat.sections } } : {}) };
        const jobText = `${job.title}\n${providerDescription(job.description || '')}`;
        // A revision that only concerns the cover letter keeps every other part as it was.
        const scope = revising ? revisionScope(request) : 'all';
        const kept = scope === 'cover-letter' ? protectedParts(job.packet) : null;
        let repair = null, groundingGaps = [];
        // One retry is for deterministic findings before review, one for the review's own
        // findings. When the pre-review retry spent attempt 0, a review that still finds an
        // unsupported claim gets one redraft of its own instead of failing the packet.
        let attempts = 2, draftRetried = false;
        for (let attempt = 0; attempt < attempts; attempt++) {
          carriedRows = [];
          // roleOrder is the candidate's own order for experience; on a revision their request wins over it.
          packet = await run(PACKET_INSTRUCTION, { job: providerJob(job), roleAnswers: job.roleAnswers || '', ...lineData, ...foldInput(folded), ...(voiceTarget ? { voiceTarget } : {}), roleOrder: roleOrderOf(state), ...(standard && !revising ? { master: standard } : {}),
            ...(revising ? { revisionRequest: request, revisionScope: scope, previousPacket: attempt ? packet : job.packet } : attempt ? { previousPacket: packet } : {}), ...(attempt ? { reviewFeedback: [...evidencePrompt, ...(review?.issues || []), ...(review?.softened || [])] } : {}),
            ...(attempt && repair ? { reviewRepair: repair } : {}),
            ...(attempt && credentialGaps.length ? { missingFromResume: credentialGaps.map(item => `Keep the relevant credential: ${item.label || item.text}`) } : {}) });
          if (kept) Object.assign(packet, structuredClone(kept));
          requireText(packet.headline, 'headline'); requireText(packet.coverLetter, 'cover letter', 25000);
          list(packet.resume, 'resume', 60); list(packet.answers, 'answers', 40); packet.questions = strings(packet.questions, 'questions');

          packet.suggestions = strings(packet.suggestions || [], 'optional suggestions');
          // A blank row is a lost line everywhere except an education or credential
          // heading that already states the school or issuer, the credential and the
          // dates; that row is legal and renders as the heading alone. The same
          // accomplishment written twice is dropped before humanize, review and
          // calibration, so their resume:<index> keys stay aligned.
          packet.resume = normalizeResume(dedupeResume(packet.resume.filter(keepResumeRow)), { sections: formatSections });
          const uncited = [
            ...packet.resume.map((item, index) => ({ kind: 'Resume entry', index, item })),
            ...packet.answers.map((item, index) => ({ kind: 'Answer', index, item })),
          ].filter(({ item }) => !hasEvidence(item, context));
          if (!packet.resume.length) throw new Error(PACKET_EVIDENCE_ERROR);
          if (uncited.length) {
            if (attempt >= 1) throw new Error(PACKET_EVIDENCE_ERROR);
            draftRetried = true;
            // One retry carries every deterministic finding, so the letter check adds
            // no model call: the evidence failures and any repeated resume sentences
            // go in the same reviewFeedback.
            evidencePrompt = [...evidenceRetryFeedback(uncited), ...letterRetryFeedback(letterOverlaps(packet.coverLetter, packet.resume))];
            await this.progress(id, 'Correcting claims without an exact source reference');
            continue;
          }
          for (const item of packet.resume) { requireText(item.section, 'resume section', 100); if (!headingOnlyRow(item)) requireText(item.text, 'resume entry', 10000); }
          for (const item of packet.answers) { requireText(item.question, 'question', 2000); requireText(item.answer, 'answer', 15000); }
          verifyHeadings(packet.resume, factualSources(context.sources));
          { const restoredHeadings = restoreRoleHeadings(packet.resume, context.sources); packet.resume = restoredHeadings.resume; packet.suggestions = dropRestoredHeadingNotes(packet.suggestions, restoredHeadings.restored); }
          // A heading the sources cannot confirm may lose fields; keep a blank row only
          // while some part of its heading survives, never as an invisible empty line.
          packet.resume = normalizeResume(packet.resume.filter(item => !blankText(item) || Boolean(item?.heading)), { sections: formatSections });
          if (!packet.resume.length) throw new Error(PACKET_EVIDENCE_ERROR);
          // Move a loose accomplishment only when its evidence binds it to the role.
          const placement = repairMisplacedAccomplishments(packet.resume, {
            canAttach: (entry, heading) => entry.evidence.some(({ sourceId, quote }) =>
              headingLinkedToEvidence(heading, quote, context.sources.find(source => source.id === sourceId)?.text)),
          });
          if (placement.moved || placement.dropped) {
            packet.resume = normalizeResume(dedupeResume(placement.resume.filter(keepResumeRow)), { sections: formatSections });
            if (!packet.resume.length) throw new Error(PACKET_EVIDENCE_ERROR);
          }
          // A career break is a dated experience entry wherever the drafter first put it.
          // One with no dates cannot be dated, so it stays off the resume and a note says so.
          // A line whose employer the conversation makes clear goes under that employer.
          const settled = settleResume(packet.resume, { conversation: state.conversation, sections: formatSections });
          if (!settled.resume.length) throw new Error(PACKET_EVIDENCE_ERROR);
          packet.resume = settled.resume;
          bindings = verifiedPlacements(packet.resume, state.conversation, standard?.resume);
          packet.suggestions = careerBreakNote(packet.suggestions, settled.dropped).slice(0, 40);
          // The candidate's newest-first setting is a rule, not a hope: the roles are
          // put in date order here. "match" order and revisions stay as drafted.
          if (!revising && roleOrderOf(state) === 'recent') packet.resume = orderRolesNewestFirst(packet.resume);
          groundingGaps = groundingIssues(packet, { sources: context.sources, jobText });
          // Deterministic findings ride the existing one retry, before humanize and
          // review so their resume:<index> keys name the entries that will ship:
          // a misplaced accomplishment section, a plural the item's own evidence never
          // uses (scope stretch), and a credential the posting names or relates to that
          // the resume left out.
          scopeGaps = pluralScopeIssues(packet, { sources: context.sources, jobText, numbers: !revising, allowVerbs: revising || (line?.allowedStretches || []).some(kind => ['ownership', 'level', 'scope'].includes(kind)) });
          // On a revision the candidate's request decides what the resume keeps, so a
          // credential they asked to remove is never asked back, carried or noted.
          credentialGaps = revising ? [] : relevantMissingCredentials({ master: standard, sources: context.sources, packet, jobText });
          // Approved master lines the posting asks for that the draft dropped, when no kept
          // line says the same thing (experience-relevance.mjs). The candidate's own revision
          // request decides what a revised resume keeps, so it is never second-guessed.
          experienceGaps = revising ? [] : relevantMissingExperience({ master: standard, packet, jobText });
          if (attempt === 0 && (placement.ambiguous || scopeGaps.length || credentialGaps.length || experienceGaps.length || groundingGaps.length)) {
            evidencePrompt = [
              ...(placement.ambiguous ? [accomplishmentRetryFeedback(placement)] : []),
              ...groundingRetryFeedback(groundingGaps),
              ...scopeRetryFeedback(scopeGaps),
              ...credentialRetryFeedback(credentialGaps),
              ...experienceRetryFeedback(experienceGaps, jobText),
              ...letterRetryFeedback(letterOverlaps(packet.coverLetter, packet.resume)),
            ];
            await this.progress(id, placement.ambiguous ? 'Putting each accomplishment under its role' : credentialGaps.length ? 'Adding the credential this posting needs' : experienceGaps.length ? 'Keeping the experience this posting asks for' : 'Keeping counts exactly as the sources state');
            draftRetried = true;
            continue;
          }
          // No retry is left: a credential the posting needs that the draft still omits
          // is carried from the approved master, row, heading and exact quote as the
          // candidate approved them, rather than shipping a packet without it.
          // A revision is the candidate's own request ("drop the certificate"); it is never
          // overridden by the carry.
          if (credentialGaps.length && standard && !revising) {
            // One row per credential. Rows with a written name go first and claim
            // their name and abbreviations; a row with only an abbreviation is then the
            // same credential when either was claimed ("PMP, 2021" beside "Project
            // Management Professional (PMP), 2021"). Two written names sharing a family
            // code (GCP) are two credentials.
            const candidates = masterCredentialRows(state.standard?.draft?.resume, credentialGaps)
              .filter(row => hasEvidence(row, context))
              .map(({ section, heading, text, evidence }) => ({ section, heading: heading || null, text, evidence }))
              .filter(row => !packetHasCredential({ text: entryLine(row) }, packet.resume))
              .map(row => ({ row, name: credentialName(entryLine(row)) }));
            const seenNames = new Set(), seenAbbr = new Set(), carried = [];
            for (const { row, name } of [...candidates.filter(item => item.name.phrase), ...candidates.filter(item => !item.name.phrase)]) {
              const abbrs = name.acronyms.map(acronym => acronym.toLowerCase());
              if (name.phrase) {
                const key = name.phrase.toLowerCase();
                if (seenNames.has(key)) continue;
                seenNames.add(key);
              } else {
                const line = entryLine(row).toLowerCase();
                if (abbrs.length ? abbrs.some(abbr => seenAbbr.has(abbr)) : seenNames.has(line)) continue;
                if (!abbrs.length) seenNames.add(line);
              }
              for (const abbr of abbrs) seenAbbr.add(abbr);
              carried.push(row);
            }
            carriedRows = carried.map(row => ({ text: row.text, heading: row.heading ? { ...row.heading } : null }));
            carried.forEach((row, index) => { row[CARRIED] = index; });
            if (carried.length) {
              packet.resume = normalizeResume([...packet.resume, ...carried], { sections: formatSections });
              packet.suggestions = dropRepairedOmissions(packet.suggestions, carried);
              credentialGaps = relevantMissingCredentials({ master: standard, sources: context.sources, packet, jobText });
            }
          }
          // Reuse before humanize and review: an approved factual answer whose quote is in
          // the current shared sources replaces the draft and carries its provenance. Held,
          // expired, out-of-scope or unproved entries and every candidate assertion stay out,
          // and the answer records why, so review still sees the sentence that will ship.
          const reusableAnswers = await new AnswerBank(this.workspace).load();
          applyReusableAnswers(packet, { answers: reusableAnswers, job, sources: context.sources, asOf: now().slice(0, 10) });
          // Deterministic memory pre-check: a question the profile, bank or this packet
          // already answers is not asked again, and a contradiction blocks only when this
          // packet cites one of its sources. Excluded sources are compared locally; their
          // text never enters a question.
          memory = prepareMemoryCheck({
            packet,
            sources: (await this.workspace.context({ ...state, contextPrefs: {} }, { jobId: job.id })).sources,
            profile: state.profile,
            decisions: state.conflictReview?.decisions || [],
            excludedSources: state.contextPrefs?.excludedSources || [],
            bank: reusableAnswers, job, asOf: now().slice(0, 10),
          });
          // The humanizer rewrites lines; a heading-only row that was blank before the
          // pass stays blank, so a rewrite cannot turn it into "Graduated." filler.
          const blankRows = packet.resume.map((item, index) => blankText(item) ? index : -1).filter(index => index >= 0);
          if (folded) humanizer = foldedHumanizer(packet);
          else {
            await this.progress(id, 'Removing AI writing patterns');
            ({ packet, report: humanizer } = applyHumanized(packet, await run(HUMANIZE_INSTRUCTION, { items: humanizeItems(packet), ...(voiceTarget ? { voiceTarget } : {}) }), { voiceTarget, voiceSamples }));
          }
          for (const index of blankRows) if (packet.resume[index]) packet.resume[index].text = '';
          // A carried credential keeps the wording the candidate approved in the master;
          // the humanizer has no AI tell to remove there, and a reworded name would read
          // as missing to the final check.
          for (const entry of packet.resume) {
            const index = entry?.[CARRIED];
            if (index === undefined || !carriedRows[index]) continue;
            entry.text = carriedRows[index].text;
            entry.heading = carriedRows[index].heading ? { ...carriedRows[index].heading } : null;
          }
          // A letter-only revision: the humanizer pass never rewrites the protected parts.
          if (kept) Object.assign(packet, structuredClone(kept));
          else {
            // A carried row or a rewrite may have put a career break back without dates. It is
            // settled again before the review, so the review and the notes describe the
            // document that ships.
            const late = placeCareerBreaks(packet.resume);
            if (late.dropped.length || late.placed.length) {
              packet.resume = normalizeResume(late.resume, { sections: formatSections });
              if (!revising && roleOrderOf(state) === 'recent') packet.resume = orderRolesNewestFirst(packet.resume);
              packet.suggestions = careerBreakNote(packet.suggestions, late.dropped);
            }
          }
          // The final attempt never blocks on these quality findings; it records them
          // for the candidate. Recomputed on the rewritten text, so a humanizer pass
          // cannot hide a count or credential finding behind changed wording.
          const finalScope = pluralScopeIssues(packet, { sources: context.sources, jobText, numbers: !revising, allowVerbs: revising || (line?.allowedStretches || []).some(kind => ['ownership', 'level', 'scope'].includes(kind)) });
          const finalCredentials = revising ? [] : relevantMissingCredentials({ master: standard, sources: context.sources, packet, jobText });
          packet.suggestions = guardSuggestions(packet.suggestions, packet.resume, packet.coverLetter);
          if (placement.ambiguous) packet.suggestions = [accomplishmentSuggestion(placement), ...packet.suggestions].slice(0, 40);
          if (finalScope.length) packet.suggestions = [...scopeSuggestions(finalScope), ...packet.suggestions].slice(0, 40);
          const finalGrounding = groundingIssues(packet, { sources: context.sources, jobText });
          if (finalGrounding.length) packet.suggestions = [...groundingSuggestions(finalGrounding), ...packet.suggestions].slice(0, 40);
          if (finalCredentials.length) packet.suggestions = [...finalCredentials.map(credentialSuggestion), ...dropCredentialInclusionClaims(packet.suggestions, finalCredentials)].slice(0, 40);
          const finalExperience = revising || !standard ? [] : relevantMissingExperience({ master: standard, packet, jobText });
          if (finalExperience.length) packet.suggestions = [...finalExperience.map(gap => experienceSuggestion(gap, jobText)), ...packet.suggestions].slice(0, 40);
          await this.progress(id, 'Checking factual claims against the original sources');
          // When the reviewer disputes advice that cites a document entry, spend
          // the existing retry on a fresh review of the unchanged documents.
          // Never waive a factual finding based on the wording of a note.
          let withoutNotes = false;
          for (;;) {
            review = await run(REVIEW_INSTRUCTION, { job: providerJob(job), packet, ...lineData, ...(bindings.length ? { interviewBindings: bindings } : {}) });
            if (typeof review.passed !== 'boolean') throw new Error('The reviewer returned an invalid result. Retry.');
            review.issues = strings(review.issues, 'review issues');
            // A number no factual source states is a deterministic unsupported finding: it
            // must be resolved like a reviewer issue, never left as advice in calibration.
            review = enforceCalibration(packet, dropSharedTitleIssues(review, packet, context.sources), context.sources, candidateLine(state), jobText);
            reviewAttempts.push({ attempt: attempt + 1, ...review, ...(withoutNotes ? { withoutNotes: true } : {}) });
            // Only an unsupported candidate fact fails the packet. A wording concern about a
            // sentence whose facts are sourced becomes a note the candidate reads.
            const wording = splitReviewIssues(review, review.blockingCalibration?.length || 0);
            if (wording.soft.length) review = { ...review, issues: wording.hard, passed: wording.hard.length ? review.passed : true, softened: wording.soft };
            // A review issue that clearly targets a suggestion or note is fixed by
            // dropping the notes, not by spending a full draft+humanize+review cycle.
            // Any issue naming a document fact still goes to the redraft.
            const suggestionOnly = dropSuggestionIssues(packet, review);
            if (suggestionOnly) {
              review = { ...review, passed: true, issues: [], resolved: { kind: 'dropped-suggestions', ...suggestionOnly } };
              break;
            }
            if (withoutNotes || review.blockingCalibration || !packet.suggestions.length ||
                !review.issues.length || !review.issues.every(issue => /^\s*(?:the |a |this )?(?:suggestion|note)\b/i.test(issue))) break;
            if (!(attempt === 0 || (attempt === 1 && draftRetried && attempts === 2))) break;
            packet.suggestions = [];
            withoutNotes = true;
            await this.progress(id, 'Checking the documents again without the disputed writing tips');
          }
          if (withoutNotes) break;
          if (review.passed && !review.issues.length) break;
          const reviewRetry = attempt === 0 || (attempt === 1 && draftRetried && attempts === 2);
          if (reviewRetry && attempt === 1) attempts = 3;
          if (reviewRetry) {
            // The reviewer's own retry already re-runs the drafter; name any repeated
            // resume sentences there too instead of spending another call on them.
            // Letter overlap alone never starts a retry: it rides on this one, and
            // after the loop it becomes a suggestion only.
            evidencePrompt = [...evidencePrompt, ...letterRetryFeedback(letterOverlaps(packet.coverLetter, packet.resume))];
            // The retry gets the exact entries, the issues, and the approved headings.
            repair = reviewRepair({ review, packet, standard });
            await this.progress(id, 'Correcting unsupported claims using the reviewer’s source checks');
          }
        }
        // Quality, never a factual gate: the packet is kept, and the overlap is left in
        // suggestions for the next draft.
        const repeatedInLetter = letterOverlaps(packet.coverLetter, packet.resume);
        if (repeatedInLetter.length) packet.suggestions = [overlapSuggestion(repeatedInLetter), ...packet.suggestions].slice(0, 40);
        // Wording concerns and the reviewer's own notes, written for the candidate, join the
        // drafter's notes. A note that claims something was added is checked against the
        // final resume and letter, and process chatter or another role's text is dropped.
        const reviewNotes = [...(Array.isArray(review.notes) ? review.notes.filter(note => typeof note === 'string') : []), ...(review.softened || []).map(wordingNote)];
        packet.suggestions = reconcileNotes(guardSuggestions(cleanNotes([...reviewNotes, ...packet.suggestions], { company: job.company, otherCompanies: state.jobs.filter(other => other.id !== job.id).map(other => other.company) }), packet.resume, packet.coverLetter), {
          resume: packet.resume, coverLetter: packet.coverLetter, answers: packet.answers, profile: state.profile,
          corpus: [...context.sources.map(source => source.text), job.description || ''].join('\n'),
        }).slice(0, 40);
        const problems = (review.issues || []).map(problemOf);
        review = { ...review, problems };
        job.review = review;
        job.reviewAttempts = reviewAttempts;
        if (!review.passed || review.issues.length) {
          // The flagged draft and its exact issues are kept, never discarded: the candidate
          // reads both, and may explicitly override the fact check (overridePacketFactCheck).
          const factCheck = { packet: structuredClone(packet), review, reviewAttempts, humanizer: humanizer || null, contextHash: context.hash,
            packetJobHash: digest([job.url, job.company, job.title, job.description]), packetAnswersHash: answersHash(job),
            revising, ...(request ? { request } : {}), draftStarted, createdAt: now() };
          await this.workspace.mutate(latest => {
            const current = latest.jobs.find(j => j.id === job.id);
            assertJob(current);
            assertNotSubmitted(current);
            current.factCheck = factCheck;
            if (!current.approvedHash) Object.assign(current, { review, reviewAttempts, stage: 'review-blocked' });
          });
          throw new Error(failureMessage(problems, job.company));
        }
        // How each claim compares with its evidence: undersold, balanced, stretched or unsupported.
        // The saved description is never rewritten; grade against the same sanitized copy the
        // provider sees, so a sentence addressed to AI tools cannot whitelist a number.
        job.calibration = { ...gradePacket(packet, context.sources, review.calibration, candidateLine(state), { jobText }), gradedAt: now(), line: Boolean(line) };
        job.fromStandard = compareToStandard(packet, standard);
        job.humanizer = humanizer;
        // The evaluation runner persists the packet, not the job: carry the call log on
        // the packet so a live run shows which purpose produced a second attempt.
        // The model writes the body; the greeting and sign-off are added here so a
        // forgotten one never reaches the candidate. Done after every check above so
        // none of them judges the frame, and before the documents are rendered, so the
        // PDF, the Packet tab and the manual kit all carry the same letter.
        packet.coverLetter = frameLetter(packet.coverLetter, { name: state.profile.name, manager: hiringManagerName(job, providerDescription(job.description || '')) });
        packet.callLog = job.callLog;
        job.packet = packet; job.packetJobHash = digest([job.url, job.company, job.title, job.description]); job.packetAnswersHash = answersHash(job);
        // A packet that passed replaces any flagged draft and any earlier override.
        job.factCheck = undefined; job.factCheckOverride = undefined;
        await this.progress(id, 'Rendering your application documents');
        // Rendered to new, versioned paths before any state is committed: a failed render
        // or a canceled revision leaves the approved documents and state untouched.
        const artifacts = await this.renderer(this.workspace, state, job, packet);
        check();
        const atsCheck = await this.atsCheck(artifacts, state.profile, packet, job, context);
        // Canceling during the check must not leave a packet that can be approved.
        check();
        await this.workspace.mutate(async latest => {
          check(); await this.assertContext(latest, context);
          const current = latest.jobs.find(j => j.id === job.id);
          assertJob(current);
          assertNotSubmitted(current);
          if (!current.selected) throw new Error('This role is no longer selected.');
          // Legacy resume-only renderers continue to use the existing resume handoff check.
          if (artifacts.coverPdf || artifacts.coverPdfHash) await verifyPacketFiles(this.workspace, artifacts);
          check();
          Object.assign(current, taskChanges(original, job), artifacts, { atsCheck, approvedHash: null, stage: packet.questions.length ? 'awaiting-answer' : 'packet-ready', status: current.status === 'Evaluated' ? 'Apply' : current.status });
          recordQuestionChecks(latest, memory?.settled, { jobId: job.id });
          markApplied(latest, job.id, draftStarted);
          if (revising) latest.revisions = [...(latest.revisions || []), { at: now(), jobId: job.id, request }].slice(-200);
          await this.workspace.write(`output/packet-${job.id}.json`, JSON.stringify({ jobId: job.id, company: job.company, role: job.title, contextHash: context.hash, packet, review, reviewAttempts, calibration: job.calibration, callLog: job.callLog, ...artifacts }, null, 2));
          const report = await this.workspace.read(job.reportPath);
          await this.workspace.write(job.reportPath, report.replace(/^\*\*PDF:\*\* .+$/m, () => '**PDF:** ' + artifacts.pdf));
          await syncTracker(this.workspace, latest);
        });
      } else if (this.handlers.has(task.kind)) {
        await this.handlers.get(task.kind).handler({ task, state, job, context, run, check, assertJob, workspace: this.workspace, signal: controller.signal, progress: message => this.progress(id, message) });
      } else throw new Error('Unknown task type.');
      check();
      await this.workspace.mutate(latest => { const t = latest.tasks.find(t => t.id === id); if (t.status !== 'canceled') Object.assign(t, { status: 'complete', message: finished, finishedAt: now() }); });
    } catch (error) {
      if (error instanceof TaskPaused) return;
      // Closing Plainhand aborts the running call. That is an interruption, not a failure
      // and not something the person canceled. A cancel they asked for says so plainly.
      const aborted = controller.signal.aborted && error?.message === 'Task canceled.';
      const outcome = aborted && this.stopped ? { status: 'interrupted', message: STOPPED_MESSAGE }
        : aborted ? { status: 'canceled', message: 'Canceled. Saved work is preserved.' }
          : { status: 'failed', message: error.message };
      await this.workspace.mutate(latest => {
        const t = latest.tasks.find(t => t.id === id);
        if (t && t.status !== 'canceled') Object.assign(t, { ...outcome, finishedAt: now(), ...(context || outcome.status !== 'failed' ? {} : { retryable: true }) });
        // A failed preparation keeps its call log too: the attempt ordinals are the
        // evidence for why a live run spent a second draft cycle.
        const current = job ? latest.jobs.find(j => j.id === job.id) : null;
        if (current) {
          if (job.callLog) current.callLog = job.callLog;
          if (job.verification) current.verification = job.verification;
        }
      });
    } finally { this.controllers.delete(id); }
  }
  async autoPrepare(jobId, contextHash) {
    let queue = false;
    const at = this.clock();
    await this.workspace.mutate(state => {
      const job = state.jobs.find(j => j.id === jobId);
      const decision = autoPrepareDecision(state, job, contextHash, at.slice(0, 10));
      if (!decision.prepare) {
        // A role refused only because today's limit is used up is recorded, so the
        // candidate can tell why it was left alone.
        if (decision.reason === 'hard blocker') state.events.unshift({ at, text: `Not preparing ${job.company} — ${job.title} on its own: ${decision.blockers.join('; ')}. Nothing was sent.` });
        if (decision.reason === 'daily limit reached') state.events.unshift({ at, text: `Not preparing ${job.company} — ${job.title} on its own: the daily limit is used up (${decision.done} of ${decision.perDay} today). Nothing was sent.` });
        return;
      }
      job.selected = true; job.autoSelectedAt = at; queue = true;
      state.events.unshift({ at, text: `Preparing ${job.company} — ${job.title} on its own (fit ${job.evaluation.score}/5). Nothing is sent; review it when it's ready.` });
    });
    if (queue) await this.enqueue('prepare', jobId).catch(() => {});
  }
  // "Use suggested wording": the reviewer's rewrite of one flagged claim goes into the packet
  // being reviewed. The claim's own evidence is unchanged, the numbers in the new wording are
  // checked against the sources like any other, the documents are rebuilt, and the approval is
  // cleared because the packet is no longer the one that was read. Returns the new text.
  async applySuggestedWording(jobId, claimId) {
    const state = await this.workspace.load();
    const job = state.jobs.find(item => item.id === jobId);
    if (!job?.packet) throw new Error('This role has no packet to change. Prepare the application first.');
    if (job.submittedAt || ['Applied', 'Responded', 'Interview', 'Offer', 'Rejected'].includes(job.status)) throw new Error('This application was already submitted, so its packet is not changed.');
    const claim = currentCalibration(state, job)?.claims.find(item => item.id === claimId);
    if (!claim?.suggestion) throw new Error('There is no suggested wording for this claim.');
    const context = await this.workspace.context(state, { jobId });
    if (packetIsStale(job, context)) throw new Error('This packet is out of date. Prepare the application again before choosing wording.');
    const before = digest(job.packet), packet = structuredClone(job.packet);
    const [kind, position] = String(claimId).split(':'), at = Number(position);
    const replaced = (text, from) => String(text ?? '').trim() === String(from ?? '').trim() ? claim.suggestion : null;
    if (kind === 'resume' && packet.resume[at] && replaced(packet.resume[at].text, claim.text) !== null) packet.resume[at].text = claim.suggestion;
    else if (kind === 'answer' && packet.answers[at] && replaced(packet.answers[at].answer, claim.text) !== null) packet.answers[at].answer = claim.suggestion;
    else if (kind === 'cover' && claim.text && packet.coverLetter.split(claim.text).length === 2) packet.coverLetter = packet.coverLetter.replace(claim.text, () => claim.suggestion);
    else throw new Error('That sentence is no longer in the packet as written. Prepare the application again.');
    const jobText = `${job.title}\n${providerDescription(job.description || '')}`;
    const graded = gradePacket(packet, context.sources, [], candidateLine(state), { jobText });
    const unsupported = blockingFindings(graded).find(item => item.id === claimId || item.text === claim.suggestion);
    if (unsupported) throw new Error(`The suggested wording says something your sources do not (${unsupported.reason || 'a number they do not state'}), so it was not applied. Edit the sentence yourself or keep yours.`);
    const draft = structuredClone(job);
    const artifacts = await this.renderer(this.workspace, state, draft, packet);
    const atsCheck = await this.atsCheck(artifacts, state.profile, packet, draft, context);
    await this.workspace.mutate(async latest => {
      await this.assertContext(latest, context);
      const current = latest.jobs.find(item => item.id === jobId);
      assertNotSubmitted(current);
      if (!current?.packet || packetIsStale(current, context) || digest(current.packet) !== before) throw new Error('The packet changed while the wording was applied. Try again.');
      if (artifacts.coverPdf || artifacts.coverPdfHash) await verifyPacketFiles(this.workspace, artifacts);
      const claims = current.calibration.claims.map(item => item.id === claimId ? { ...item, text: claim.suggestion, rating: 'balanced', reason: '', suggestion: '', signals: [], withinLine: false, decision: null } : item);
      const regraded = { ...current.calibration, claims, ...summarize(claims) };
      Object.assign(current, artifacts, { packet: { ...packet, callLog: current.packet.callLog }, atsCheck, calibration: regraded, approvedHash: null, stage: packet.questions.length ? 'awaiting-answer' : 'packet-ready' });
      current.packetJobHash = digest([current.url, current.company, current.title, current.description]);
      await this.workspace.write(`output/packet-${current.id}.json`, JSON.stringify({ jobId: current.id, company: current.company, role: current.title, contextHash: context.hash, packet: current.packet, review: current.review, reviewAttempts: current.reviewAttempts, calibration: current.calibration, callLog: current.callLog, ...artifacts }, null, 2));
      const report = current.reportPath ? await this.workspace.read(current.reportPath) : null;
      if (report) await this.workspace.write(current.reportPath, report.replace(/^\*\*PDF:\*\* .+$/m, () => '**PDF:** ' + artifacts.pdf));
      latest.events.unshift({ at: now(), text: `Used the suggested wording in the ${current.company} packet. The documents were rebuilt; read them again before approving.` });
      await syncTracker(this.workspace, latest);
    });
    return { text: claim.suggestion, claim };
  }
  // "Override fact check & keep this draft": the candidate read a draft the factual review
  // flagged, checked the flagged lines themselves and keeps it. Nothing is redrafted and no
  // model is called: the kept draft is graded, rendered and saved exactly as it was
  // reviewed, with an auditable record (time, every flagged issue, the candidate's note).
  // It still needs the candidate's own approval, and nothing is ever submitted.
  async overridePacketFactCheck(jobId, { note = '' } = {}) {
    const state = await this.workspace.load();
    const job = state.jobs.find(item => item.id === jobId);
    if (!job) throw new Error('Job not found.');
    const flagged = job.factCheck;
    if (!flagged?.packet) throw new Error('There is no flagged draft for this role. Prepare the application first.');
    if (job.submittedAt || ['Applied', 'Responded', 'Interview', 'Offer', 'Rejected'].includes(job.status)) throw new Error('This application was already submitted, so its packet is not changed.');
    if (!job.selected || !job.evaluation) throw new Error('Evaluate this role and choose it before keeping a draft.');
    if (fitScore(job.evaluation) < 4 && !job.overrideReason) throw new Error('This role scored below 4/5. Record why you want to pursue it before continuing.');
    const context = await this.workspace.context(state, { jobId });
    if (job.contextHash !== context.hash || flagged.contextHash !== context.hash || flagged.packetJobHash !== digest([job.url, job.company, job.title, job.description]) || flagged.packetAnswersHash !== answersHash(job)) throw new Error('Your profile or this role changed since this draft was written. Prepare the application again.');
    const packet = structuredClone(flagged.packet);
    const issues = [...(flagged.review?.issues || [])];
    const override = { factCheckOverridden: true, at: now(), issues, problems: flagged.review?.problems || issues.map(problemOf), note: String(note || '').trim().slice(0, 1000), draftCreatedAt: flagged.createdAt };
    const jobText = `${job.title}\n${providerDescription(job.description || '')}`;
    const draft = structuredClone(job);
    draft.calibration = { ...overrideBlocking(gradePacket(packet, context.sources, flagged.review?.calibration, candidateLine(state), { jobText })), gradedAt: now(), line: Boolean(lineInput(state, job.id)) };
    draft.fromStandard = compareToStandard(packet, standardInput(state, context.hash));
    packet.coverLetter = frameLetter(packet.coverLetter, { name: state.profile.name, manager: hiringManagerName(job, providerDescription(job.description || '')) });
    packet.callLog = job.callLog;
    draft.packet = packet;
    const artifacts = await this.renderer(this.workspace, state, draft, packet);
    const atsCheck = await this.atsCheck(artifacts, state.profile, packet, draft, context);
    const review = { ...flagged.review, overridden: true };
    await this.workspace.mutate(async latest => {
      await this.assertContext(latest, context);
      const current = latest.jobs.find(item => item.id === jobId);
      assertNotSubmitted(current);
      if (!current?.factCheck || current.factCheck.createdAt !== flagged.createdAt || flagged.packetJobHash !== digest([current.url, current.company, current.title, current.description]) || flagged.packetAnswersHash !== answersHash(current)) throw new Error('The flagged draft changed while you were reading it. Read the new one first.');
      if (artifacts.coverPdf || artifacts.coverPdfHash) await verifyPacketFiles(this.workspace, artifacts);
      Object.assign(current, artifacts, { packet, review, reviewAttempts: flagged.reviewAttempts || [], calibration: draft.calibration, fromStandard: draft.fromStandard, humanizer: flagged.humanizer || null,
        packetJobHash: flagged.packetJobHash, packetAnswersHash: flagged.packetAnswersHash, factCheckOverride: override, atsCheck, approvedHash: null,
        stage: packet.questions.length ? 'awaiting-answer' : 'packet-ready', status: current.status === 'Evaluated' ? 'Apply' : current.status });
      delete current.factCheck;
      markApplied(latest, jobId, flagged.draftStarted || flagged.createdAt);
      if (flagged.revising && flagged.request) latest.revisions = [...(latest.revisions || []), { at: now(), jobId, request: flagged.request }].slice(-200);
      await this.workspace.write(`output/packet-${jobId}.json`, JSON.stringify({ jobId, company: current.company, role: current.title, contextHash: context.hash, packet, review, reviewAttempts: current.reviewAttempts, calibration: current.calibration, factCheckOverride: override, callLog: current.callLog, ...artifacts }, null, 2));
      const report = current.reportPath ? await this.workspace.read(current.reportPath) : null;
      if (report) await this.workspace.write(current.reportPath, report.replace(/^\*\*PDF:\*\* .+$/m, () => '**PDF:** ' + artifacts.pdf));
      latest.events.unshift({ at: now(), text: `You overrode the fact check for ${current.company} — ${current.title} and kept the flagged draft (${issues.length} flagged ${issues.length === 1 ? 'issue' : 'issues'}). Read it again before approving. Nothing was sent.` });
      await syncTracker(this.workspace, latest);
    });
    return { override };
  }
  async assertContext(state, context) { if ((await this.workspace.context(state)).hash !== context.hash) throw new Error('Your profile changed during this task. Retry with the current profile.'); }
}
// Older workspaces contain untagged assistant summaries too.
export const interviewEvidence = conversation => (conversation || []).filter(message => message?.role === 'user');
function cleanEntry(value) { return typeof value === 'string' && value.length > 0 && value.length < 20000; }

// Reuses candidate-approved answers in a new packet. Only a factual entry whose quote is
// in the current shared sources and whose scope, expiry and review state still hold may
// replace a drafted answer; assertions are never packet evidence. A matching entry that
// cannot be used leaves a reason on the answer instead of silently falling back.
export function applyReusableAnswers(packet, { answers = [], job = null, sources = [], asOf } = {}) {
  let reused = 0, notReused = 0;
  for (const item of packet.answers || []) {
    const { entry, reason } = AnswerBank.reuse(answers, { label: item.question, job, asOf, sources });
    if (entry) {
      item.answer = entry.answer;
      item.evidence = entry.evidence.map(({ sourceId, quote }) => ({ sourceId, quote }));
      item.reuse = { kind: 'reusable-answer', id: entry.id, reviewedAt: entry.reviewedAt };
      delete item.notReused;
      reused++;
    } else if (reason) {
      item.notReused = { kind: 'reusable-answer', reason };
      notReused++;
    }
  }
  return { reused, notReused };
}

export { suggestFormAnswers, normalizeFormQuestion, findPacketAnswer, matchFieldOption, extractStructuredSections, fillStructuredSectionField } from './form-matching.mjs';
