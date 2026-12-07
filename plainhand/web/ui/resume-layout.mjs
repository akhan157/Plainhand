// Where a resume line with no employer heading is shown.
//
// An Experience line stored with `heading: null` used to print straight after the last
// employer's bullets, so a reader credited it to that job. A line the sources do not tie
// to an employer is never shown under another employer's heading: it goes to its own
// "Selected highlights" group at the end of the Experience section.
//
// Pure functions with no imports, so the master preview and the packet preview (browser)
// and the PDF renderer and the packet checks (Node) lay a resume out the same way.

export const HIGHLIGHTS_LABEL = 'Selected highlights';

const EXPERIENCE_SECTION = /experience|employment|work history|career/i;
const FIELDS = ['org', 'title', 'location', 'dates'];

export const hasHeading = entry => Boolean(entry?.heading && typeof entry.heading === 'object'
  && FIELDS.some(key => String(entry.heading[key] ?? '').trim()));
export const isExperienceSection = name => EXPERIENCE_SECTION.test(String(name ?? ''));

// The unheaded entries of every Experience section that also holds a headed entry.
// A section with no heading at all has no employer to be mistaken for.
export function highlightEntries(resume) {
  const entries = Array.isArray(resume) ? resume.filter(entry => entry && typeof entry === 'object') : [];
  const headed = new Set(entries.filter(entry => isExperienceSection(entry.section) && hasHeading(entry)).map(entry => String(entry.section)));
  return new Set(entries.filter(entry => isExperienceSection(entry.section) && !hasHeading(entry) && headed.has(String(entry.section))));
}

// The same entries in the order a reader sees them: inside each Experience section the
// headed entries first, then the highlights. Stable; every other entry keeps its place.
export function arrangeResume(resume) {
  const entries = Array.isArray(resume) ? resume : [];
  const highlights = highlightEntries(entries);
  if (!highlights.size) return entries;
  const result = [...entries];
  for (const name of new Set([...highlights].map(entry => String(entry.section)))) {
    const slots = entries.map((entry, index) => (entry && String(entry.section) === name ? index : -1)).filter(index => index >= 0);
    const ordered = [...slots.map(index => entries[index]).filter(entry => !highlights.has(entry)), ...slots.map(index => entries[index]).filter(entry => highlights.has(entry))];
    slots.forEach((index, at) => { result[index] = ordered[at]; });
  }
  return result;
}

export const HIGHLIGHTS_HEADING = Object.freeze({ org: '', title: HIGHLIGHTS_LABEL, location: '', dates: '' });

// What every renderer shows: the arranged entries, each highlight carrying the
// "Selected highlights" heading so it reads as its own group. The stored resume is
// never changed; a line with no employer stays unheaded in the data.
export function displayResume(resume) {
  const arranged = arrangeResume(resume), highlights = highlightEntries(arranged);
  return highlights.size ? arranged.map(entry => (highlights.has(entry) ? { ...entry, heading: { ...HIGHLIGHTS_HEADING } } : entry)) : arranged;
}
