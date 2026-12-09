// Gives a role's lines back the title and dates the candidate's own resume states for it.
//
// Why this exists (novice audit F13). When a CV lists two titles at one employer above one
// block of bullets ("Implementation Consultant | Jan 2021 - Feb 2022" and "Customer
// Onboarding Specialist | Aug 2019 - Dec 2020"), the drafter has no single title to give the
// bullets. It left the title and dates empty, the master kept the bullets under an employer
// with neither, and every packet built from it printed "Tallgrass Fleet Software" and nothing
// else. The resume itself states exactly what belongs there, so the app reads it back
// deterministically: no model decides it, and nothing is invented.
//
//   one title above the bullets      -> that title and its dates
//   two or more titles, stacked      -> the titles joined with " / " and each date range
//                                       joined with "; ", in the order the resume lists them
//
// A line is matched to its role by its own source quote, found among the bullets under that
// role in the resume; failing that, by its employer when the resume has only one role there.
// A heading that already has a title and dates is never changed.
import { sourceRoleLines } from './master-completeness.mjs';

const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const norm = value => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const sameOrg = (a, b) => { const x = norm(String(a).split(',')[0]), y = norm(String(b).split(',')[0]); return Boolean(x && y) && (x === y || x.includes(y) || y.includes(x)); };
const isBullet = line => /^\s*(?:[•·▪◦‣●■○*]|[-–—]\s)\s*\S/.test(line);

// Groups of dated headings on consecutive lines at one employer, each with the lines under it.
function roleGroups(sources) {
  const groups = [];
  for (const { lines, roles } of sourceRoleLines(sources)) {
    const sorted = [...roles].sort((a, b) => a.at - b.at);
    let current = null;
    for (const role of sorted) {
      if (current && role.at === current.last + 1 && sameOrg(role.org, current.org)) { current.roles.push(role); current.last = role.at; continue; }
      current = { org: role.org, location: role.location, roles: [role], last: role.at, lines };
      groups.push(current);
    }
  }
  // The body of a group: the lines after its last heading up to the next heading or section.
  for (const group of groups) {
    const next = groups.filter(other => other.lines === group.lines && other.roles[0].at > group.last).map(other => other.roles[0].at).sort((a, b) => a - b)[0] ?? group.lines.length;
    group.body = [];
    for (let at = group.last + 1; at < next; at++) {
      const line = group.lines[at];
      if (!clean(line)) { if (group.body.length) break; continue; }
      if (/^[A-Z][A-Z &/,'’-]{3,}$/.test(clean(line)) && !isBullet(line)) break;
      group.body.push(clean(line).replace(/^[•·▪◦‣●■○*–—-]\s*/, ''));
    }
  }
  return groups;
}

const fits = (group, entry) => (entry.evidence || []).some(({ quote }) => {
  const wanted = clean(quote).replace(/^[•·▪◦‣●■○*–—-]\s*/, '');
  return wanted.length >= 8 && group.body.some(line => line.includes(wanted) || wanted.includes(line) && line.length >= 12);
});

// resume: the draft's entries. Returns { resume, restored } with the entries that were filled in.
export function restoreRoleHeadings(resume, sources) {
  const entries = Array.isArray(resume) ? resume : [];
  const groups = roleGroups(sources);
  if (!groups.length) return { resume: entries, restored: [] };
  const restored = [];
  const rows = entries.map(entry => {
    const heading = entry?.heading;
    if (!heading || typeof heading !== 'object' || !clean(heading.org) || clean(heading.title) && clean(heading.dates)) return entry;
    if (!/experience|employment|work history|career/i.test(String(entry.section ?? ''))) return entry;
    const here = groups.filter(group => sameOrg(group.org, heading.org));
    if (!here.length) return entry;
    // The role the line's own quote sits under, or the employer's only role.
    const group = here.find(item => fits(item, entry)) || (here.length === 1 ? here[0] : null);
    if (!group) return entry;
    const titles = group.roles.map(role => clean(role.title)).filter(Boolean);
    const dates = group.roles.map(role => clean(role.dates)).filter(Boolean);
    const filled = {
      ...heading,
      title: clean(heading.title) || [...new Set(titles)].join(' / '),
      dates: clean(heading.dates) || dates.join('; '),
      location: clean(heading.location) || clean(group.location),
    };
    if (filled.title === clean(heading.title) && filled.dates === clean(heading.dates) && filled.location === clean(heading.location)) return entry;
    restored.push(entry);
    return { ...entry, heading: filled };
  });
  if (!restored.length) return { resume: entries, restored };
  // A heading-only row for a role the restored heading now names is a duplicate of it.
  const joined = rows.filter(entry => restored.some(done => done === entries[rows.indexOf(entry)]));
  const covered = row => joined.some(entry => {
    const h = entry.heading, r = row.heading;
    return sameOrg(h.org, r.org) && clean(r.title) && norm(h.title).includes(norm(r.title)) && (!clean(r.dates) || norm(h.dates).includes(norm(r.dates)));
  });
  const next = rows.filter(row => !(!clean(row.text) && /experience|employment|work history|career/i.test(String(row.section ?? '')) && row.heading && !joined.includes(row) && covered(row)));
  return { resume: next, restored: [...new Set(restored.map(entry => clean(entry.heading.org)))] };
}

// A note the drafter wrote about a heading that has since been filled in ("The Tallgrass Fleet
// Software entry has no title or dates") is no longer true, so it is dropped.
export function dropRestoredHeadingNotes(notes, orgs) {
  const list = (Array.isArray(notes) ? notes : []);
  const names = (orgs || []).map(name => norm(String(name).split(',')[0])).filter(Boolean);
  if (!names.length) return list;
  return list.filter(note => {
    const text = norm(note);
    return !(names.some(name => text.includes(name)) && /\b(?:no|without|lacks?|leaves? out|left out|missing|omits?|omitted|drops?|dropped|doesn t carry|does not carry|not carry)\b.{0,80}\b(?:titles?|dates?)\b|\b(?:titles?|dates?)\b.{0,60}\b(?:missing|left out|omitted|not shown|are not|is not)\b/.test(text));
  });
}
