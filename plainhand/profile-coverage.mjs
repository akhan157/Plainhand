// Profile interview coverage: which areas an onboarding conversation still has to ask
// about. It is decided from the candidate's own statements and the profile fields they
// confirmed, never from how many stories were saved, so the interview keeps going
// instead of offering to summarize after two or three answers.
//
// The labels are fixed text and reach the agent digest, so nothing here can echo
// candidate, resume or posting text.

import { candidateStatements } from './profile-strength.mjs';

const NUMBER = /\d/;
const RESULT_VERB = /\b(built|led|ran|own|owned|wrote|cut|reduced|increased|improved|saved|grew|shipped|delivered|managed|designed|tested|launched|automated|migrated|trained|closed|cleared|passed)\b/i;
const any = (texts, pattern) => texts.some(text => pattern.test(String(text || '')));
const filled = (value) => Boolean(String(value || '').trim());

// Role dates: a year range ("2016 to 2020", "2016-present") or an explicit start year
// ("from 2016", "since 2016", "joined ... in 2016"). A bare year is not a date here, so
// graduation years and result numbers never read as role dates.
const YEAR = '(?:19|20)\\d{2}';
const ROLE_DATES = new RegExp(`\\b${YEAR}\\s*(?:-|–|—|to|until|through|thru)\\s*(?:${YEAR}|present|now|current|today)\\b|\\b(?:since|from)\\s+(?:in\\s+)?${YEAR}\\b|\\b(?:starting|started|start|joined|began)\\b[^.;\\n]{0,40}?\\b${YEAR}\\b`, 'i');
// An employer-like phrase is two or more capitalised words in a row ("Fictional
// Biotech"), the shape an employer, school or dated project takes in the candidate's
// own sentence or on a resume line. Deliberately shallow and deterministic. Limits: a
// one-word employer ("Pfizer") or a lower-case mention ("at a startup") is not read, so
// the interview asks again, and asked-and-answered then moves it on; a place or school
// after "at" and a dated project title can read as an employer; a month before a year
// ("May 2024 to August 2025") is not read yet. A wrong guess only stops one question
// early; it never invents an employer or a date for any document.
const EMPLOYER_LIKE = /\b[A-Z][\w&'’.+-]*(?:\s+(?:[A-Z][\w&'’.+-]*|of|&|and))+/;
// A resume the candidate uploaded or pasted counts once a line reads as a role heading:
// an employer-like name and role dates on the same line.
const datedRoleLines = resume => String(resume || '').split('\n').some(line => EMPLOYER_LIKE.test(line) && ROLE_DATES.test(line));
// The employer and title a dated role heading names. A seeded resume can pack several
// headings into one line ("... 2012. Example Bioinstruments — Applications Scientist —
// 2025 to 2026."), so each sentence is read on its own; only a segment ending in role
// dates is a heading, which keeps a bare graduation year out.
const resumeRoleNames = resume => String(resume || '').split('\n')
  .flatMap(line => line.split(/(?<=\.)\s+/))
  .flatMap(segment => {
    const parts = segment.split(/\s+[—–]\s+|\s+-\s+/).map(part => part.trim()).filter(Boolean);
    if (parts.length < 2 || !ROLE_DATES.test(parts.at(-1))) return [];
    return [parts[0], parts.length >= 3 ? parts[1] : ''].filter(Boolean);
  });
// Results the conversation states but cannot place: each bears a number and a result
// verb but names no employer or organisation at all, and none of the resume's dated
// role names. Seeded headings alone are not an answer to "where did that happen?"; the
// interview has to ask before it can attach an older story to a role.
const unplacedResults = (texts, profile) => {
  const roles = resumeRoleNames(profile.resume);
  return texts.filter(text => {
    const value = String(text || '');
    if (!NUMBER.test(value) || !RESULT_VERB.test(value)) return false;
    if (EMPLOYER_LIKE.test(value)) return false;
    return !roles.some(role => value.toLowerCase().includes(role.toLowerCase()));
  });
};

// Order matters only for what the interview asks first: the work itself comes before
// the details around it, and each role's employer, title and dates come straight after
// the results so the heading is attached to the story while it is still fresh. The role
// facts are not first because a new candidate's opening answer is usually about a
// project, not a job, and a role question lands oddly before any work has been told.
export const PROFILE_AREAS = [
  { id: 'results', asked: /\b(responsib\w*|results?|achiev\w*|accomplish\w*|impact)\b/i, label: 'what each role was responsible for and the results, with numbers', covered: texts => texts.some(text => NUMBER.test(text) && RESULT_VERB.test(text)) },
  { id: 'roles', asked: /\b(employers?|compan(?:y|ies)|organi[sz]ations?|job titles?|official titles?|dates?|date ranges?|start(?:ing|ed)? (?:and|to) end\w*)\b/i, label: "each role's employer, official job title and dates", covered: (texts, profile) => texts.some(text => EMPLOYER_LIKE.test(text) && ROLE_DATES.test(text))
    || (datedRoleLines(profile.resume) && unplacedResults(texts, profile).length === 0) },
  { id: 'tools', asked: /\b(tools?|software|systems?|platforms?)\b/i, label: 'the tools, software and systems they use', covered: texts => any(texts, /\b(tools?|software|systems?|platforms?|excel|spreadsheets?|sql|python|pandas|tableau|power ?bi|power query|netsuite|quickbooks|sap|cad|solidworks|ansys|matlab|labview|figma|jira|salesforce|typescript|javascript|java|aws|azure|docker|git|sas|stata|rstudio|rmarkdown)\b/i) },
  { id: 'credentials', asked: /\b(certificat\w*|licen[cs]\w*|credential\w*)\b/i, label: 'certifications and licences', covered: texts => any(texts, /\b(certificat\w*|licen[cs]e[ds]?|certified|credential\w*|cpa|cfa|pmp|exam|registered for|series \d)\b/i) },
  { id: 'education', asked: /\b(education|degree|studied|study|training|school|university|college)\b/i, label: 'education and training', covered: (texts, profile) => filled(profile.graduation) || any(texts, /\b(degree|b\.?s\.?|m\.?s\.?|bachelor\w*|master'?s?|ph\.?d|doctorate|university|college|graduat\w*|diploma|coursework|minor|gpa|school|apprentice\w*|bootcamp)\b/i) },
  { id: 'projects', asked: /\bprojects?\b/i, label: 'projects they built or led', covered: texts => any(texts, /\b(project|built|portfolio|prototype|thesis|hackathon|capstone|volunteer\w*)\b/i) },
  { id: 'leadership', asked: /\b(lead|led|leading|mentor\w*|coordinat\w*|manag\w*|supervis\w*)\b/i, label: 'leading, mentoring or coordinating people', covered: texts => any(texts, /\b(led|lead|leader|managed|manager|supervis\w*|mentor\w*|coordinat\w*|coached|team of|direct reports?|chaired)\b/i) },
  { id: 'regulated', asked: /\b(sops?|audits?|controls?|compliance|regulat\w*|quality)\b/i, label: 'regulated or quality work such as SOPs, audits or controls', covered: texts => any(texts, /\b(sops?|standard operating|audit\w*|compliance|regulat\w*|quality (?:assurance|control|system|management)|qa|qc|internal controls?|controls? testing|sox|gmp|glp|iso \d|hipaa|fda|inspection|validat\w*)\b/i) },
  { id: 'targets', asked: /\b(next role|roles? (?:you|do you)|looking for|want next|kind of (?:role|job))\b/i, label: 'the roles they want next', covered: (texts, profile) => filled(profile.roles) || any(texts, /\b(looking for|i want|i'd like|i would like|next role|aiming for|interested in|move into|apply for)\b/i) },
];

// How far the interview has got, in the shape the agent digest sends and the engine
// enforces. `uncovered` is the list the next question should come from.
// The last question in a reply: the text after the final sentence end, up to the
// final question mark. Empty when the reply asks no question. The engine uses this
// to check the question against the first uncovered area, and askedAndAnswered uses
// it so both read a reply's question the same way.
export function finalQuestion(text = '') {
  const value = String(text || '');
  const end = value.lastIndexOf('?');
  if (end < 0) return '';
  const start = Math.max(value.lastIndexOf('.', end - 1), value.lastIndexOf('!', end - 1), value.lastIndexOf('?', end - 1));
  return value.slice(start + 1, end).trim();
}

// An area also counts once the assistant asked about it and the candidate answered,
// even with "no" or "I don't have any": a candidate without a licence must not be asked
// about licences forever. `history` is the agent conversation ({role, text}).
export function askedAndAnswered(history = []) {
  const done = new Set();
  history.forEach((message, index) => {
    if (message?.role !== 'assistant' || !history.slice(index + 1).some(next => next?.role === 'user')) return;
    const question = finalQuestion(message.text);
    if (!question) return;
    for (const area of PROFILE_AREAS) if (area.asked.test(question)) done.add(area.id);
  });
  return done;
}

// Questions the assistant already asked that the candidate then answered (any answer,
// including "no"), oldest first, as the short question text. The interview must not
// ask these again, even when the topic is not one of the fixed areas (a gap between
// jobs, a date range).
export function answeredQuestions(history = []) {
  const seen = [];
  history.forEach((message, index) => {
    if (message?.role !== 'assistant' || !history.slice(index + 1).some(next => next?.role === 'user')) return;
    const question = finalQuestion(message.text);
    if (question && !seen.includes(question)) seen.push(question);
  });
  return seen;
}

const STOP_WORDS = new Set('the a an and or of to in on at for with your you did do does was were is are have had has what which when where how who why about any other that this it as be from by into than then there their they them can could would should tell me us more also still else between during through whole time now today yet been being want like such only just'.split(' '));
const contentWords = text => new Set(String(text || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").match(/[a-z0-9][a-z0-9'+#-]*/g)?.filter(word => word.length > 1 && !STOP_WORDS.has(word)) || []);

// A question's topic, not its wording: the months and years it names, and the stems of
// the words it is about ("searching" and "search", "coursework" and "courses" are one
// topic word), so the same question put differently is still the same question.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_YEAR = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+((?:19|20)\d{2})\b/gi;
const YEAR_TOKEN = /\b(?:19|20)\d{2}\b/g;
const ALIASES = { coursework: 'course', courses: 'course', class: 'course', classes: 'course', training: 'course', freelancing: 'freelance', contracting: 'contract', volunteering: 'volunteer', volunteered: 'volunteer', searching: 'search', searched: 'search', jobs: 'job' };
const stemOf = word => {
  const aliased = ALIASES[word] || word;
  return aliased.length > 5 ? aliased.replace(/(?:ing|ed|es|s)$/, '') : aliased.replace(/s$/, '');
};
export function questionTopic(text) {
  const value = String(text || '');
  const dates = new Set([...value.matchAll(MONTH_YEAR)].map(match => `${match[2]}-${String(MONTHS.indexOf(match[1].toLowerCase().slice(0, 3)) + 1).padStart(2, '0')}`));
  const years = new Set([...value.replace(MONTH_YEAR, ' ').matchAll(YEAR_TOKEN)].map(match => match[0]));
  const MONTH_WORD = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/;
  const concepts = new Set([...contentWords(value)].filter(word => !/^\d+$/.test(word) && !MONTH_WORD.test(word)).map(stemOf).filter(word => word.length > 2));
  return { dates, years, concepts };
}
const sharedCount = (a, b) => { let n = 0; for (const item of a) if (b.has(item)) n++; return n; };

// The question block of a reply: its last paragraph that asks something, with the lead-in
// that sets the period ("Your search started in November 2025 ... During that time, ...?").
// finalQuestion alone keeps only the last sentence, so "Or has it been job searching only?"
// looked like a different question from the full one it ended.
export function questionBlock(text = '') {
  const paragraphs = String(text || '').split(/\n\s*\n/).map(part => part.trim()).filter(Boolean);
  return paragraphs.findLast(part => part.includes('?')) || '';
}

// The questions the candidate has answered, each as its whole block, oldest first.
export function answeredTopics(history = []) {
  const seen = [];
  history.forEach((message, index) => {
    if (message?.role !== 'assistant' || !history.slice(index + 1).some(next => next?.role === 'user')) return;
    const block = questionBlock(message.text) || finalQuestion(message.text);
    if (block && !seen.includes(block)) seen.push(block);
  });
  return seen;
}

// True when `question` asks again what an answered question already asked: most of its
// meaningful words (months, years, names) appear in one earlier question, or it is about
// the same period and the same things (what the person did between two dates) however it
// is worded.
export function repeatsAnswered(question, answered = []) {
  const words = contentWords(question);
  if (words.size < 2) return false;
  const now = questionTopic(question);
  return answered.some(earlier => {
    const before = contentWords(earlier);
    let shared = 0;
    for (const word of words) if (before.has(word)) shared++;
    // Most of the new question is the old one, or the old one is wholly contained in it
    // (the same question with something added).
    if ((shared / words.size >= 0.7 && shared / (before.size || 1) >= 0.5) || (shared >= 3 && shared / (before.size || 1) >= 0.8)) return true;
    const then = questionTopic(earlier);
    const common = sharedCount(now.concepts, then.concepts), smaller = Math.min(now.concepts.size, then.concepts.size) || 1;
    const samePeriod = sharedCount(now.dates, then.dates) > 0 || (!now.dates.size && !then.dates.size && sharedCount(now.years, then.years) > 0);
    return (samePeriod && common >= 3 && common / smaller >= 0.4) || (common >= 4 && common / smaller >= 0.6);
  });
}

export function uncoveredAreas(state = {}, history = []) {
  const profile = state.profile || {};
  const texts = candidateStatements(state);
  const asked = askedAndAnswered(history);
  return PROFILE_AREAS.filter(area => !asked.has(area.id) && !area.covered(texts, profile));
}

export function profileCoverage(state = {}, history = []) {
  const uncovered = uncoveredAreas(state, history);
  return { covered: PROFILE_AREAS.length - uncovered.length, total: PROFILE_AREAS.length, complete: uncovered.length === 0, uncovered: uncovered.map(area => area.label), answeredQuestions: answeredQuestions(history).slice(-12) };
}

// The candidate can ask for the summary at any point; the assistant may only offer it
// once the areas are covered or the candidate says they are done.
const CANDIDATE_ASKS = /(\bsummary\b|\bsummar(?:ise|ize)\b|\bunderstanding\b|\brebuild\b|\bbuild my profile\b|\bupdate (?:my|the) profile\b|\bi(?:'m| am) done\b|\ball done\b|\bfinished\b|\bthat's (?:all|everything)\b|\bnothing (?:else|more)\b|\bno more\b)/i;

export function canOfferSummary(state, message = '', history = []) {
  return profileCoverage(state, history).complete || CANDIDATE_ASKS.test(String(message || '').replace(/[\u2018\u2019]/g, "'"));
}
