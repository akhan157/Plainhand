// Binding an Experience line that has no employer to the role its conversation is about.
//
// A story the candidate tells without naming an employer is drafted with `heading: null`,
// and such a line is shown apart from every employer ("Selected highlights"). When the
// conversation itself makes the employer clear, the line belongs to that role, with the
// citation it already carries, and is bound here, deterministically:
//   1. the candidate's own answer names exactly one employer from the resume;
//   2. the answer names none, and the question it answers names exactly one;
//   3. every month the answer states falls inside exactly one role's dates.
// Anything less clear stays unheaded. Nothing is invented: the heading is copied from a
// role the resume already has, and the line, its quote and its wording are untouched.
import { parseDates } from './evaluation/roles.mjs';
import { hasHeading, isExperienceSection } from './web/ui/resume-layout.mjs';

export const BOUND = Symbol('line bound to its role by the conversation');
const CAREER_BREAK = /^\s*career (?:break|gap)\b/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_YEAR = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+((?:19|20)\d{2})\b/gi;

const words = value => ` ${String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
const squash = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const headingKey = heading => ['org', 'title', 'location', 'dates'].map(key => squash(heading?.[key]).toLowerCase()).join('|');

// Each employer the resume has: its normalized names, and every distinct heading it appears under.
// People say "Brightline", not "Brightline Payroll": the first word of a name counts too, when
// it is long enough to be a name and no other employer starts with it.
const COMMON_FIRST = new Set(['the', 'american', 'national', 'united', 'global', 'international', 'general', 'first', 'new', 'city', 'state', 'county', 'university', 'college', 'school']);
function employers(resume) {
  const byOrg = new Map();
  for (const entry of resume) {
    if (!entry || !isExperienceSection(entry.section) || !hasHeading(entry) || !squash(entry.heading.org)) continue;
    const full = words(entry.heading.org).trim(), first = words(String(entry.heading.org).split(',')[0]).trim();
    const known = byOrg.get(full) || { org: squash(entry.heading.org), names: [...new Set([full, first].filter(name => name.length >= 3))], headings: new Map() };
    known.headings.set(headingKey(entry.heading), entry.heading);
    byOrg.set(full, known);
  }
  const list = [...byOrg.values()];
  for (const item of list) {
    const lead = item.names[0].split(' ')[0];
    if (lead.length >= 6 && !COMMON_FIRST.has(lead) && list.filter(other => other.names[0].split(' ')[0] === lead).length === 1) item.names.push(lead);
  }
  return list;
}
const named = (text, list) => list.filter(item => item.names.some(name => words(text).includes(` ${name} `)));

const pointOf = (month, year) => Number(year) * 12 + MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
const rangeOf = heading => {
  const dates = parseDates(heading?.dates);
  if (!dates) return null;
  return { from: dates.start * 12 + (dates.startMonth || 1), to: dates.ongoing ? Infinity : dates.end * 12 + (dates.endMonth || 12) };
};
// The employer whose dates hold every month the text states, when exactly one does.
function byDates(text, list) {
  const points = [...String(text ?? '').matchAll(MONTH_YEAR)].map(match => pointOf(match[1], match[2]));
  if (!points.length) return [];
  return list.filter(item => [...item.headings.values()].some(heading => {
    const range = rangeOf(heading);
    return range && points.every(point => point >= range.from && point <= range.to);
  }));
}

// The sentence of a message that holds the quote: a date elsewhere in the message (an
// unrelated "after June 2025") says nothing about when this line's work happened.
function sentenceOf(text, quote) {
  const probe = squash(quote).slice(0, 40);
  const sentence = String(text ?? '').split(/(?<=[.!?])\s+/).find(part => squash(part).includes(probe));
  return sentence || String(text ?? '');
}

// The conversation message a line's interview quote came from, and its index.
function messageOf(entry, conversation) {
  const quotes = (Array.isArray(entry?.evidence) ? entry.evidence : []).filter(item => item?.sourceId === 'interview').map(item => squash(item.quote)).filter(Boolean);
  if (!quotes.length) return -1;
  return conversation.findIndex(message => message?.role === 'user' && quotes.some(quote => squash(message.text).includes(quote)));
}

// The one employer the conversation ties an interview-cited line to, or null, with the reason.
function inferEmployer(entry, list, talk) {
  const at = messageOf(entry, talk);
  if (at < 0) return null;
  const answer = talk[at].text, quoted = (entry.evidence.find(item => item?.sourceId === 'interview') || {}).quote, asked = talk[at - 1]?.role === 'assistant' ? talk[at - 1].text : '';
  let found = named(answer, list), because = 'the candidate named the employer in this answer';
  if (!found.length && asked) { found = named(asked, list); because = 'the question this answer replies to is about that employer'; }
  if (!found.length) { found = byDates(sentenceOf(answer, quoted), list); because = 'every date in this answer falls within that role'; }
  return found.length === 1 && found[0].headings.size === 1 ? { employer: found[0], because } : null;
}
const unheadedLine = entry => entry && isExperienceSection(entry.section) && !hasHeading(entry) && squash(entry.text) && !CAREER_BREAK.test(entry.text);

// Returns the resume with each line the conversation ties to one employer moved under
// that role's heading. The row carries BOUND with the reason; the stored data is the same
// shape as any other row.
export function bindUnheadedLines(resume, conversation) {
  const rows = Array.isArray(resume) ? resume : [];
  const talk = Array.isArray(conversation) ? conversation : [];
  const list = employers(rows);
  if (!list.length || !talk.length) return rows;
  return rows.map(entry => {
    if (!unheadedLine(entry)) return entry;
    const found = inferEmployer(entry, list, talk);
    if (!found) return entry;
    const [heading] = found.employer.headings.values();
    return Object.assign({ ...entry, heading: { ...heading } }, { [BOUND]: `${found.employer.org}: ${found.because}` });
  });
}

// Every interview-cited Experience line whose employer is verified, as the reviewer is told
// about them (each by its interview quote, which survives rewording and reordering): the
// conversation ties it to that employer by the rules above, or the candidate already approved
// that exact line under that employer in their master resume. The reviewer cannot see the
// question a candidate answered, nor the master, so without this it flags a placement the app
// has already checked.
export function verifiedPlacements(resume, conversation, approved = []) {
  const rows = Array.isArray(resume) ? resume : [];
  const talk = Array.isArray(conversation) ? conversation : [];
  const list = employers(rows);
  const approvedKeys = new Set((Array.isArray(approved) ? approved : []).filter(hasHeading).map(entry => `${headingKey(entry.heading)}\u0000${squash(entry.text).toLowerCase()}`));
  return rows.flatMap(entry => {
    const quote = (Array.isArray(entry?.evidence) ? entry.evidence : []).find(item => item?.sourceId === 'interview')?.quote;
    if (!quote || !entry || !isExperienceSection(entry.section) || !hasHeading(entry) || !squash(entry.heading.org) || !squash(entry.text)) return [];
    if (approvedKeys.has(`${headingKey(entry.heading)}\u0000${squash(entry.text).toLowerCase()}`)) return [{ quote: squash(quote), employer: entry.heading.org, because: 'the candidate approved this line under that employer in their master resume' }];
    const found = list.length && talk.length ? inferEmployer(entry, list, talk) : null;
    return found && headingKey(found.employer.headings.values().next().value) === headingKey(entry.heading) ? [{ quote: squash(quote), employer: entry.heading.org, because: found.because }] : [];
  });
}
