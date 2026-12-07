// A career break the candidate described ("Career break for family care, August to
// October 2025") is an experience entry like a job: a heading with its dates, and the
// reason as its line. The drafter sometimes leaves it as a loose sentence under SUMMARY
// and sometimes under EXPERIENCE with no heading, so the placement is made here, the
// same way every time. A break with no dates cannot be a dated entry; it stays out of the
// resume and the candidate is told, instead of printing a gap with no period.
import { parseDates } from './evaluation/roles.mjs';

const BREAK = /^\s*(career (?:break|gap))\b[\s,:–—-]*([\s\S]*)$/i;
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const POINT = `(?:${MONTH}\\.?\\s+)?(?:19|20)\\d{2}`;
// "August to October 2025", "Aug 2025 – Oct 2025", "2018 to 2019"
const RANGE = new RegExp(`\\b(?:${MONTH}\\.?\\s+)?(?:(?:19|20)\\d{2}\\s+)?(?:to|through|until|[-–—])\\s+${POINT}\\b`, 'i');
const SINGLE = new RegExp(`\\b${MONTH}\\.?\\s+(?:19|20)\\d{2}\\b|\\b(?:19|20)\\d{2}\\b`, 'i');
const EXPERIENCE = /experience|employment|work history|career/i;
// A break still going on states only where it began: "after June 2025", "since July 2025",
// "from Jul 2025", "starting August 2025", "Dec 2025 onward". "Since November" with no
// year dates nothing.
const OPEN_START = new RegExp(`\\b(after|since|from|starting(?: in)?|beginning(?: in)?)\\s+(${MONTH})\\.?\\s+((?:19|20)\\d{2})\\b`, 'i');
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// "after June 2025" begins in July 2025; "since June 2025" begins in June.
const ONWARD = new RegExp(`\\b(${MONTH})\\.?\\s+((?:19|20)\\d{2})\\s*(?:onwards?|(?:to|[-–—])\\s*(?:present|now|today|date))\\b`, 'i');
function openStart(text) {
  const onward = String(text ?? '').match(ONWARD);
  const match = onward ? [onward[0], 'since', onward[1], onward[2]] : String(text ?? '').match(OPEN_START);
  if (!match) return null;
  let month = MONTH_NAMES.findIndex(name => name.slice(0, 3).toLowerCase() === match[2].slice(0, 3).toLowerCase());
  let year = Number(match[3]);
  if (/^after$/i.test(match[1])) { month += 1; if (month > 11) { month = 0; year += 1; } }
  return { match: match[0], dates: `${MONTH_NAMES[month]} ${year} to Present` };
}

const sentenceCase = value => value.charAt(0).toUpperCase() + value.slice(1);
const tidy = value => value.replace(/\s+/g, ' ').replace(/^[\s,;:–—-]+|[\s,;:.–—-]+$/g, '').trim();

// The parts of a break sentence, or null when the row is not one.
export function breakParts(text) {
  const match = String(text ?? '').match(BREAK);
  if (!match) return null;
  let rest = match[2];
  const range = rest.match(RANGE);
  const dates = range && parseDates(range[0].replace(/\./g, '')) ? tidy(range[0]) : '';
  const open = dates ? null : openStart(rest);
  if (dates) rest = rest.replace(range[0], ' ');
  else if (open) {
    rest = rest.replace(open.match, ' ');
    const clauses = rest.split(/;/).map(tidy).filter(Boolean).map(clause => clause.replace(/^for\s+/i, ''));
    return { dates: open.dates, reason: clauses.map(sentenceCase).join('. ') };
  } else if (!SINGLE.test(rest)) return { dates: '', reason: tidy(rest) };
  const clauses = rest.split(/;/).map(tidy).filter(Boolean).map(clause => clause.replace(/^for\s+/i, ''));
  return { dates, reason: clauses.map(sentenceCase).join('. ') };
}

// Rewrites each loose break row as a dated Experience entry in place; rows with no
// dates are removed. Everything else is returned untouched.
export function placeCareerBreaks(resume) {
  const rows = Array.isArray(resume) ? resume : [];
  const section = rows.find(row => EXPERIENCE.test(String(row?.section ?? '')))?.section || 'EXPERIENCE';
  const dropped = [];
  const placed = [];
  const out = rows.flatMap(row => {
    const heading = row?.heading && typeof row.heading === 'object' ? row.heading : null;
    const parts = !heading || !String(heading.title ?? '').trim() ? breakParts(row?.text) : null;
    if (!parts) return [row];
    if (!parts.dates) { dropped.push(String(row.text).trim()); return []; }
    placed.push(parts.dates);
    return [{ ...row, section, heading: { org: '', title: 'Career break', location: '', dates: parts.dates }, text: parts.reason ? `${parts.reason}.` : '' }];
  });
  return { resume: out, placed, dropped };
}
