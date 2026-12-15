// Stretches of six months or more between the jobs a resume lists, so the profile interview
// can ask about them early and kindly instead of leaving them to be found later (novice audit F23).
//
// Deterministic: the dated roles come from the same role parser the master-resume checks use,
// overlapping roles are merged, and a stretch is a gap only when it is at least `minMonths`
// long. A dated career break the resume already lists is not a gap. The reasons are the
// candidate's to give; nothing here guesses at them.
import { sourceRoleLines } from './master-completeness.mjs';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const index = (year, month) => year * 12 + (month - 1);
const label = at => `${MONTHS[at % 12]} ${Math.floor(at / 12)}`;

// A role's span in month indexes. A year with no month starts in January and ends in December.
const span = (role, asOf) => {
  const start = index(role.start, role.startMonth || 1);
  const end = role.ongoing || role.end === null ? index(asOf.getUTCFullYear(), asOf.getUTCMonth() + 1) : index(role.end, role.endMonth || 12);
  return end >= start ? { start, end } : null;
};

export function careerGaps(sources, { minMonths = 6, asOf = new Date() } = {}) {
  const day = asOf instanceof Date ? asOf : new Date(asOf);
  const spans = [];
  const covered = [];
  for (const { allRoles, gaps } of sourceRoleLines(sources)) {
    for (const role of allRoles) { const range = span(role, day); if (range) spans.push({ ...range, org: role.org }); }
    for (const gap of gaps) { const range = span(gap, day); if (range) covered.push(range); }
  }
  if (spans.length < 2) return [];
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  // Merge overlapping or touching roles; a stretch between two merged blocks is a candidate gap.
  const blocks = [];
  for (const range of spans) {
    const last = blocks.at(-1);
    if (last && range.start <= last.end + 1) { if (range.end > last.end) { last.end = range.end; last.after = range.org; } }
    else blocks.push({ ...range, before: range.org, after: range.org });
  }
  const gaps = [];
  for (let i = 1; i < blocks.length; i++) {
    const from = blocks[i - 1].end + 1, to = blocks[i].start - 1;
    const months = to - from + 1;
    if (months < minMonths) continue;
    // A career break the resume itself dates and names fills it.
    if (covered.some(range => range.start <= from + 1 && range.end >= to - 1)) continue;
    gaps.push({ from, to, months, fromLabel: label(from), toLabel: label(to), fromYear: Math.floor(from / 12), toYear: Math.floor(to / 12), after: blocks[i - 1].after, before: blocks[i].before });
  }
  // Newest first: the gap an employer sees first is the one to ask about first.
  return gaps.sort((a, b) => b.from - a.from);
}

const GAP_WORDS = /\b(?:gaps?|breaks?|time (?:off|away)|between (?:jobs|roles)|sabbatical|laid off|let go|unemployed|job search(?:ing)?|searching|maternity|parental|caregiv\w*|car(?:e|ing|ed)|family|health|illness|surgery|mother|father|parents?|child(?:ren)?|kids|baby|pregnan\w*|moved|studying|school|travel\w*|freelanc\w*|contract\w*)\b/i;

// True when the conversation already covers this gap: a question that was asked about it, or
// the candidate's own words naming a year inside it next to a word about time away.
export function gapAddressed(gap, conversation = [], askedBefore = []) {
  const years = new Set();
  for (let year = gap.fromYear; year <= gap.toYear; year++) years.add(String(year));
  const mentionsYears = text => [...String(text || '').matchAll(/\b(?:19|20)\d{2}\b/g)].some(match => years.has(match[0]));
  // A question that names this gap's own period (or a year in it, next to a word about time away) covers it; a question about another gap does not.
  if (askedBefore.some(block => (block.includes(gap.fromLabel) && block.includes(gap.toLabel)) || (mentionsYears(block) && (GAP_WORDS.test(block) || /no job listed between/i.test(block))))) return true;
  return conversation.some(message => GAP_WORDS.test(String(message?.text || '')) && mentionsYears(message.text) && (message.role === 'user' || /\?/.test(message.text)));
}

// The question, kindly worded and plainly optional.
export function gapQuestion(gap) {
  const months = gap.months;
  const long = months >= 24 ? `about ${Math.round(months / 12)} years` : months >= 12 ? 'about a year' : `${months} months`;
  return `I noticed your resume has no job listed between ${gap.fromLabel} and ${gap.toLabel} (${long}). Gaps are common and nothing to be embarrassed about. Would you like to tell me, in a sentence or two, what that time was (study, caring for family, health, travel, a job search, a project, anything)? I'll describe it in your own words. It's fine to skip this one.`;
}
