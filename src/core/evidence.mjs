import { digest, newId, now } from './ids.mjs';
import { normalizeForQuote, quoteInText } from './text.mjs';

const SECTION_PATTERNS = [
  { name: 'Summary', re: /^(?:summary|professional summary|profile|objective|about)$/i },
  { name: 'Experience', re: /^(?:(?:work |professional |relevant )?experience|employment(?: history)?|work history)$/i },
  { name: 'Projects', re: /^(?:projects?|selected projects?|technical projects?|academic projects?|portfolio)$/i },
  { name: 'Education', re: /^(?:education|academic background)$/i },
  { name: 'Skills', re: /^(?:(?:technical |core )?skills|technologies|competencies)$/i },
  { name: 'Certifications', re: /^(?:certifications?|licenses?(?: (?:and|&) certifications?)?|credentials?)$/i },
  { name: 'Publications', re: /^(?:publications?|research|papers?)$/i },
];

const DATE_RANGE = /\b(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(?:19|20)\d{2}\s*(?:[-–—to]+\s*(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(?:(?:19|20)\d{2}|present|current|now))?/i;
const METRIC_RE = /(?:\$|€|£)?\d+(?:,\d{3})*(?:\.\d+)?(?:\s*(?:%|x|k|m|b|ms|s|min|hr|hrs|hours|days|weeks|months|years|psi|kPa|MPa|mm|cm|kg|rpm|GB|MB|TB))?/gi;

export function detectSection(line) {
  const clean = String(line ?? '').replace(/^#+\s*/, '').replace(/:$/, '').trim();
  for (const { name, re } of SECTION_PATTERNS) {
    if (re.test(clean)) return name;
  }
  return null;
}

export function extractMetrics(text) {
  const found = [];
  for (const m of String(text ?? '').matchAll(METRIC_RE)) {
    const val = m[0].trim();
    if (/^(?:19|20)\d{2}$/.test(val)) continue; // years are dates, not metrics
    if (!found.includes(val)) found.push(val);
  }
  return found;
}

export function factHash(fact) {
  return digest({
    section: fact.section,
    heading: fact.heading || null,
    text: normalizeForQuote(fact.text),
    quote: normalizeForQuote(fact.quote),
    sourceId: fact.sourceId,
  });
}

export function createFact({ id, section = 'Experience', heading = null, text, quote, sourceId, tags = [], approved = true }) {
  const cleanText = String(text ?? '').trim();
  const cleanQuote = String(quote ?? cleanText).trim();
  const cleanHeading = heading && typeof heading === 'object'
    ? {
        org: String(heading.org ?? '').trim(),
        title: String(heading.title ?? '').trim(),
        location: String(heading.location ?? '').trim(),
        dates: String(heading.dates ?? '').trim(),
      }
    : null;
  const normalizedHeading = cleanHeading && Object.values(cleanHeading).some(Boolean) ? cleanHeading : null;
  const fact = {
    id: id || newId('fact'),
    section,
    heading: normalizedHeading,
    text: cleanText,
    quote: cleanQuote,
    sourceId: sourceId || 'manual',
    metrics: extractMetrics(cleanText),
    tags: [...new Set((tags || []).map(t => String(t).trim().toLowerCase()).filter(Boolean))],
    approved: Boolean(approved),
    updatedAt: now(),
  };
  fact.hash = factHash(fact);
  return fact;
}

/**
 * Deterministically parses a pasted resume or story source into structured CandidateFact items
 * with stable IDs and exact source quotes (zero AI calls required for initial ingestion).
 */
export function extractFactsFromText(rawText, { sourceId = 'cv', defaultSection = 'Experience' } = {}) {
  const lines = String(rawText ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const facts = [];
  let section = defaultSection;
  let currentHeading = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Skip contact header line on first 3 lines
    if (i < 3 && (/@/.test(line) || /\blinkedin\.com\b/i.test(line))) continue;

    const sec = detectSection(line);
    if (sec) {
      section = sec;
      currentHeading = null;
      continue;
    }

    const isBullet = /^[-•*▪◦‣]\s+/.test(line);
    const cleaned = line.replace(/^[-•*▪◦‣]\s+/, '').trim();
    if (!cleaned) continue;

    // Heading detection for Experience / Projects / Education
    if (!isBullet && ['Experience', 'Projects', 'Education'].includes(section)) {
      const dateMatch = cleaned.match(DATE_RANGE);
      const hasPipeOrDash = /\s[|—–]\s/.test(cleaned);
      if (dateMatch || (hasPipeOrDash && cleaned.length <= 130)) {
        const dates = dateMatch ? dateMatch[0].trim() : '';
        const withoutDates = dates ? cleaned.replace(dates, '').replace(/[|—–,\s]+$/, '').trim() : cleaned;
        const parts = withoutDates.split(/\s*[|—–]\s*|\s+at\s+/i).map(p => p.trim()).filter(Boolean);
        currentHeading = {
          title: parts[0] || '',
          org: parts[1] || (section === 'Education' ? parts[0] : ''),
          location: parts[2] || '',
          dates,
        };
        if (section === 'Education' && parts.length === 1) {
          currentHeading.org = parts[0];
          currentHeading.title = '';
        }
        // For Education/Certifications, a heading-only line is itself a fact
        if (section === 'Education') {
          facts.push(createFact({
            id: `fact_${digest([sourceId, section, currentHeading, cleaned]).slice(0, 12)}`,
            section,
            heading: currentHeading,
            text: cleaned,
            quote: line,
            sourceId,
          }));
        }
        continue;
      }
    }

    if (cleaned.length < 8) continue;
    facts.push(createFact({
      id: `fact_${digest([sourceId, section, currentHeading, cleaned]).slice(0, 12)}`,
      section,
      heading: ['Skills', 'Summary'].includes(section) ? null : currentHeading,
      text: cleaned,
      quote: line,
      sourceId,
    }));
  }
  return facts;
}

/**
 * Verifies that a fact's quote actually appears in its non-excluded source text
 * (with typographic normalization for curly quotes / dashes / whitespace).
 */
export function verifyFactSource(fact, sources = []) {
  const source = sources.find(s => s.id === fact.sourceId && !s.excluded);
  if (!source) return false;
  return quoteInText(fact.quote || fact.text, source.text, 6);
}

/**
 * Fine-grained dependency analysis: when facts change, determine EXACTLY which jobs
 * are genuinely impacted vs. which jobs merely have optional new evidence available.
 * Never nukes unrelated jobs when a candidate adds a new story or hobby!
 */
export function analyzeFactImpact({ jobs = [], changedFactIds = [], removedFactIds = [], addedFacts = [] }) {
  const changed = new Set([...changedFactIds, ...removedFactIds]);
  const invalidatedJobIds = [];
  const opportunityJobIds = [];

  const addedTokens = new Set(
    addedFacts
      .flatMap(f => normalizeForQuote(`${f.text} ${f.heading?.title || ''} ${f.heading?.org || ''}`).toLowerCase().match(/[a-z0-9+#.-]{2,}/g) || [])
      .filter(w => w.length >= 2)
  );

  for (const job of jobs) {
    if (job.submittedAt) continue; // Submitted records are immutable
    const usedIds = new Set([
      ...(job.usedFactIds || []),
      ...((job.document?.resume?.sections || []).flatMap(s =>
        (s.items || []).flatMap(item => [
          item.factId,
          ...(item.bullets || []).map(b => b.factId),
        ])
      ).filter(Boolean)),
    ]);

    const directlyTouched = [...changed].some(id => usedIds.has(id));
    if (directlyTouched) {
      invalidatedJobIds.push(job.id);
      continue;
    }

    // Check if newly added facts match any missing/partial requirement on this job
    if (addedFacts.length > 0 && Array.isArray(job.requirements)) {
      const gapText = job.requirements
        .filter(r => r.status !== 'met')
        .map(r => normalizeForQuote(r.text).toLowerCase())
        .join(' ');
      const gapTokens = (gapText.match(/[a-z0-9+#.-]{2,}/g) || []).filter(w => w.length >= 2 && !STOP.has(w));
      if (gapTokens.some(tok => addedTokens.has(tok))) {
        opportunityJobIds.push(job.id);
      }
    }
  }

  return { invalidatedJobIds, opportunityJobIds };
}

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'have', 'will', 'your', 'into', 'about', 'years', 'experience', 'work', 'team', 'role', 'strong', 'skills', 'ability']);
