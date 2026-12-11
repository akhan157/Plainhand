// Smart deterministic form-field matching for Plainhand (Playwright + Chrome extension).
//
// Builds on defaultFieldAnswers() without weakening any safety boundary:
//   - Never answers sensitive fields (pay, authorization, demographics, legal consent).
//   - Never leaks candidate contact details or general packet answers into repeated
//     Employment / Education / Reference blocks.
//   - Normalizes employer punctuation ("*", "(required)", trailing ":") and supports
//     high-confidence token matching for rephrased open-ended questions.
//   - Maps approved structured resume headings (Experience & Education) into matching
//     Workday / ATS repeated section blocks by index.
//   - Matches select-one / combobox fields ONLY when the value unambiguously matches
//     one of the field's declared options.
import { defaultFieldAnswers } from './jobs.mjs';
import { AnswerBank } from './answer-bank.mjs';
import { isSensitiveLabel } from './field-policy.mjs';
import { parseDates } from './evaluation/roles.mjs';

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'for', 'on', 'at', 'by', 'with',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'have',
  'has', 'had', 'you', 'your', 'yours', 'we', 'our', 'us', 'this', 'that', 'these',
  'those', 'what', 'which', 'who', 'how', 'please', 'briefly', 'describe', 'explain',
  'share', 'tell', 'about', 'would', 'could', 'should', 'can', 'will', 'working',
  'work', 'role', 'position', 'job', 'here', 'us', 'any', 'if', 'so', 'as', 'from',
]);

export function normalizeFormQuestion(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[*✱]/g, ' ')
    .replace(/\(\s*(?:required|optional)\s*\)/gi, ' ')
    .replace(/\b(?:required|optional)\s*$/i, ' ')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function contentTokens(value) {
  return normalizeFormQuestion(value)
    .split(' ')
    .filter(token => token.length >= 2 && !STOP_WORDS.has(token));
}

function numericTokens(value) {
  return (normalizeFormQuestion(value).match(/\d+/g) || []).sort().join(',');
}

export function findPacketAnswer(packetAnswers, label) {
  if (!Array.isArray(packetAnswers) || !packetAnswers.length || isSensitiveLabel(label)) return null;
  const targetNorm = normalizeFormQuestion(label);
  if (!targetNorm) return null;

  // 1. Exact normalized match (handles trailing "*", "(required)", punctuation, whitespace).
  for (const item of packetAnswers) {
    if (!item || typeof item.question !== 'string' || typeof item.answer !== 'string' || !item.answer.trim()) continue;
    if (normalizeFormQuestion(item.question) === targetNorm) return item;
  }

  // 2. High-confidence token-overlap match for lightly rephrased open-ended prompts.
  const targetTokens = new Set(contentTokens(label));
  if (targetTokens.size < 4) return null;
  const targetNums = numericTokens(label);
  let best = null;
  let bestScore = 0;
  let tied = false;

  for (const item of packetAnswers) {
    if (!item || typeof item.question !== 'string' || typeof item.answer !== 'string' || !item.answer.trim()) continue;
    if (numericTokens(item.question) !== targetNums) continue;
    const candidateTokens = new Set(contentTokens(item.question));
    if (candidateTokens.size < 4) continue;
    let overlap = 0;
    for (const token of targetTokens) if (candidateTokens.has(token)) overlap++;
    const union = targetTokens.size + candidateTokens.size - overlap;
    const score = union > 0 ? overlap / union : 0;
    if (score >= 0.72) {
      if (score > bestScore) { best = item; bestScore = score; tied = false; }
      else if (score === bestScore) tied = true;
    }
  }
  return tied ? null : best;
}

export function matchFieldOption(options, answer) {
  if (!Array.isArray(options) || !options.length || typeof answer !== 'string') return null;
  const target = normalizeFormQuestion(answer);
  if (!target) return null;
  const pairs = options
    .map(opt => typeof opt === 'string'
      ? { value: opt, label: opt }
      : { value: String(opt?.value ?? opt?.label ?? ''), label: String(opt?.label ?? opt?.value ?? '') })
    .filter(opt => opt.value || opt.label);

  // Exact normalized match on label or value.
  for (const opt of pairs) {
    if (normalizeFormQuestion(opt.label) === target || normalizeFormQuestion(opt.value) === target) {
      return opt.label || opt.value;
    }
  }

  // Unique starts-with match for structured options (e.g., "United States" → "United States of America").
  if (target.length >= 4) {
    const starts = pairs.filter(opt => {
      const nl = normalizeFormQuestion(opt.label);
      return nl.startsWith(`${target} `) || target.startsWith(`${nl} `);
    });
    if (starts.length === 1) return starts[0].label || starts[0].value;
  }
  return null;
}

function formatParsedDate(year, month) {
  if (!year) return '';
  if (month && month >= 1 && month <= 12) return `${String(month).padStart(2, '0')}/${year}`;
  return String(year);
}

export function extractStructuredSections(resumeRows) {
  const experience = [];
  const education = [];
  const seenExp = new Set();
  const seenEdu = new Set();

  for (const row of Array.isArray(resumeRows) ? resumeRows : []) {
    const heading = row?.heading;
    if (!heading || typeof heading !== 'object') continue;
    const section = String(row.section || '').trim();
    const org = String(heading.org || '').trim();
    const title = String(heading.title || '').trim();
    const location = String(heading.location || '').trim();
    const dates = parseDates(heading.dates);
    const start = dates ? formatParsedDate(dates.start, dates.startMonth) : '';
    const end = dates && !dates.ongoing ? formatParsedDate(dates.end, dates.endMonth) : '';

    if (/\b(?:experience|employment|work)\b/i.test(section)) {
      const isBreak = /^career (?:break|gap)\b/i.test(title) && !org;
      if (isBreak || (!org && !title)) continue;
      const key = `${org.toLowerCase()}|${title.toLowerCase()}|${String(heading.dates || '').toLowerCase()}`;
      if (seenExp.has(key)) continue;
      seenExp.add(key);
      experience.push({ company: org, title, location, start, end, ongoing: Boolean(dates?.ongoing) });
    } else if (/\beducation\b/i.test(section)) {
      if (!org && !title) continue;
      const key = `${org.toLowerCase()}|${title.toLowerCase()}|${String(heading.dates || '').toLowerCase()}`;
      if (seenEdu.has(key)) continue;
      seenEdu.add(key);
      education.push({ school: org, degree: title, location, start, end });
    }
  }
  return { experience, education };
}

const GROUP_SKIP = /education|employment|experience|project|\breferences?\b/i;
const SECTION_EXP = /^(?:work\s+)?(?:experience|employment)\b/i;
const SECTION_EDU = /^education\b/i;
const SECTION_BLOCKED_LABEL = /\b(?:reference|referral|supervisor|manager|emergency|e-?mail|phone|mobile|full\s*name|first\s*name|last\s*name|given\s*name|family\s*name|surname)\b/i;

export function fillStructuredSectionField(field, sections) {
  if (!field?.sectionContext || !sections) return null;
  if (field.type === 'file' || field.type === 'checkbox' || field.type === 'radio' || field.type === 'date') return null;
  const label = String(field.label || '').trim();
  if (!label || isSensitiveLabel(label) || SECTION_BLOCKED_LABEL.test(label)) return null;

  const sectionLabel = String(field.sectionContext.label || '').trim();
  const index = field.sectionContext.index;
  if (!Number.isInteger(index) || index < 0) return null;

  let candidate = '';
  if (SECTION_EXP.test(sectionLabel)) {
    const entry = sections.experience?.[index];
    if (!entry) return null;
    if (/^\W*(?:job\s*|position\s*|role\s*)?title\b|^\W*role\W*$/i.test(label)) candidate = entry.title;
    else if (/^\W*(?:company|employer|organi[sz]ation)(?:\s*name)?\b/i.test(label)) candidate = entry.company;
    else if (/^\W*(?:location|city)\b/i.test(label)) candidate = entry.location;
    else if (/^\W*(?:from|start(?:\s*date)?)\b/i.test(label)) candidate = entry.start;
    else if (/^\W*(?:to|end(?:\s*date)?)\b/i.test(label) && !entry.ongoing) candidate = entry.end;
  } else if (SECTION_EDU.test(sectionLabel)) {
    const entry = sections.education?.[index];
    if (!entry) return null;
    if (/^\W*(?:school|university|college|institution)(?:\s*name)?\b/i.test(label)) candidate = entry.school;
    else if (/^\W*degree\b/i.test(label)) candidate = entry.degree;
    else if (/^\W*(?:location|city)\b/i.test(label)) candidate = entry.location;
    else if (/^\W*(?:from|start(?:\s*date)?)\b/i.test(label)) candidate = entry.start;
    else if (/^\W*(?:to|end(?:\s*date)?|graduation(?:\s*date|\s*year)?)\b/i.test(label)) candidate = entry.end;
  }

  if (!candidate) return null;
  if (field.type === 'select-one' || field.type === 'combobox') {
    return matchFieldOption(field.options, candidate);
  }
  return candidate;
}

export function suggestFormAnswers(fields, profile, packet, options = {}) {
  const answers = defaultFieldAnswers(fields, profile);
  const resumeRows = options.resumeRows || packet?.resume || null;
  const sections = resumeRows ? extractStructuredSections(resumeRows) : null;

  for (const field of fields) {
    if (field.type === 'file' || Object.hasOwn(answers, field.key)) continue;

    // Structured Experience / Education section blocks (Workday, Ashby, custom portals):
    // fill ONLY explicit role/school fields from approved structured resume rows.
    if (field.sectionContext && GROUP_SKIP.test(field.sectionContext.label)) {
      const structured = fillStructuredSectionField(field, sections);
      if (structured) answers[field.key] = structured;
      continue;
    }

    if (isSensitiveLabel(field.label)) continue;

    const match = findPacketAnswer(packet?.answers || [], field.label);
    let candidate = match?.answer || null;
    if (!candidate) {
      const reusable = AnswerBank.match(options.bank || [], { label: field.label, job: options.job, asOf: options.asOf });
      candidate = reusable?.answer || null;
    }
    if (!candidate) continue;

    if (field.type === 'select-one' || field.type === 'combobox') {
      const chosen = matchFieldOption(field.options, candidate);
      if (chosen) answers[field.key] = chosen;
      continue;
    }
    answers[field.key] = candidate;
  }
  return answers;
}
