// Tidies the text of an imported resume before the candidate reviews it. Deterministic,
// no model: it only drops or joins whole lines, never rewrites words.
//
// 1. A date range printed alone on the line above its job title (a right-aligned date
//    whose baseline sits a little higher than the title's, which text extraction reads
//    as its own line) is joined to that title, so a role and its dates read together.
//    Everything downstream (the role parser, heading verification, the master resume)
//    expects the dates on the heading's line.
// 2. Personal details that many non-US CVs carry (date of birth, marital status,
//    nationality, a photo box, a declaration) are left out, and each kind is named so
//    the candidate is told. They are not facts a resume needs, and left in they would
//    flow into the master resume and every application built from it.
//
// Pure functions with no imports, shared by the importer (Node) and the profile screen.

const DATE_POINT = '(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?\\s+)?(?:19|20)\\d{2}|(?:0?[1-9]|1[0-2])/(?:19|20)\\d{2}';
const DATE_ONLY = new RegExp(`^\\(?(?:${DATE_POINT})(?:\\s*(?:-|–|—|to)\\s*(?:${DATE_POINT}|present|current|now|ongoing|today))?\\)?$`, 'i');
const BULLET = /^\s*(?:[•·▪◦‣●■○*]|[-–—]\s)/;
const SECTION_LINE = /^(?:[A-Z][A-Z &/,'’-]{3,60}|(?:professional |work |relevant |technical |core )?(?:experience|skills|summary|profile|objective|education|employment|projects|certifications|licenses|publications|awards|references))$/;

const isDateOnly = line => DATE_ONLY.test(line.trim());
const isSection = line => { const value = line.trim().replace(/[:\s]+$/, ''); return value.length > 2 && value.length <= 60 && (SECTION_LINE.test(value) && value === value.toUpperCase() && !/\d/.test(value)); };

// A date alone on a line, set well in from the left margin as a right-aligned date is,
// directly above a line of heading text, joins that line.
export function mergeDateLines(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], next = lines[i + 1];
    const indented = /^\s{12,}\S/.test(line);
    if (indented && isDateOnly(line) && next !== undefined && next.trim() && !isDateOnly(next) && !BULLET.test(next) && !isSection(next) && !/^\s{12,}\S/.test(next)) {
      out.push(`${next.trimEnd()}    ${line.trim()}`);
      i++;
    } else out.push(line);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Personal details
// ---------------------------------------------------------------------------
const PERSONAL = [
  ['date of birth', /^(?:date of birth|d\.?o\.?b\.?|birth ?date|birth ?day|born(?: on)?)\s*[:\-–—]/i],
  ['marital status', /^(?:marital status|civil status|marital)\s*[:\-–—]/i],
  ['nationality', /^(?:nationality|citizenship|religion|caste|sex|gender|age|father(?:'|’)?s name|mother(?:'|’)?s name|passport(?: (?:no|number))?|visa status|national id|id (?:no|number))\s*[:\-–—]/i],
];
const PHOTO = /^\(?\s*(?:photo(?:graph)?|passport[- ]size(?:d)?(?: photo(?:graph)?)?|stamp[- ]size(?:d)?(?: photo(?:graph)?)?|affix (?:your |a )?photo(?:graph)?(?: here)?|space for photo|recent photo(?:graph)?)\s*\)?$/i;
const SEGMENT = /\s*[|•·●▪◦]\s*|\t+|\s{3,}/;
const DECLARATION_HEAD = /^declaration\s*:?$/i;
const SIGN_LINE = /^(?:place|date|signature|signed)\s*[:\-–—]/i;

function personalKind(segment) {
  const value = segment.trim();
  if (!value) return null;
  for (const [kind, pattern] of PERSONAL) if (pattern.test(value)) return kind;
  return null;
}

// { text, omitted } where omitted names each kind of line left out, in the order met:
// "date of birth", "marital status", "nationality and similar details", "photo box",
// "declaration".
export function cleanImportedText(input) {
  const lines = mergeDateLines(input).split('\n');
  const omitted = [];
  const note = kind => { if (!omitted.includes(kind)) omitted.push(kind); };
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], trimmed = line.trim();
    if (!trimmed) { out.push(line); continue; }
    // A declaration block runs to the next section title or the end of the file.
    if (DECLARATION_HEAD.test(trimmed)) {
      note('declaration');
      i++;
      while (i < lines.length && !(lines[i].trim() && isSection(lines[i]) && !DECLARATION_HEAD.test(lines[i].trim()))) i++;
      i--;
      continue;
    }
    if (/^i hereby declare\b/i.test(trimmed) || (SIGN_LINE.test(trimmed) && /(?:place|date)\s*[:\-–—][\s\S]*(?:date|place)\s*[:\-–—]/i.test(trimmed))) { note('declaration'); continue; }
    if (PHOTO.test(trimmed)) { note('photo box'); continue; }
    const parts = line.split(SEGMENT);
    if (parts.length > 1 || personalKind(trimmed)) {
      let removed = false;
      const keep = parts.filter(part => {
        const kind = personalKind(part);
        if (kind) { note(kind === 'nationality' ? 'nationality and similar details' : kind); removed = true; return false; }
        if (PHOTO.test(part.trim())) { note('photo box'); removed = true; return false; }
        return true;
      });
      if (removed) {
        // Keep the line's own spacing for what is left, so a name stays on its own line.
        const left = keep.map(part => part.trim()).filter(Boolean);
        if (left.length) out.push(left.length === 1 && line.startsWith(left[0]) ? left[0] : left.join(' · '));
        continue;
      }
    }
    out.push(line);
  }
  // Blank lines left where a block was removed collapse to one.
  const text = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, omitted };
}

// "I left out your date of birth, marital status and photo box." or '' when nothing went.
export function omittedNote(omitted) {
  const list = (omitted || []).filter(Boolean);
  if (!list.length) return '';
  const joined = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
  return `I left out your ${joined.replace(/^your /, '')}: they don't belong on a resume and would otherwise end up in your master resume.`;
}
