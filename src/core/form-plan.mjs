import { normalizeForQuote } from './text.mjs';

const SENSITIVE_PATTERNS = [
  /\b(?:salary|compensation|desired pay|expected pay|pay expectation|hourly rate|base pay|ote)\b/i,
  /\b(?:work authori[sz]ation|sponsorship|visa|citizen(?:ship)?|green card|legally authorized|eligible to work|right to work|security clearance)\b/i,
  /\b(?:gender|sex|race|ethnicity|hispanic|latino|veteran|military|disability|disabled|pronouns?|sexual orientation|lgbtq|eeo|equal employment|demographic|voluntary self[- ]?id)\b/i,
  /\b(?:criminal|felony|conviction|background check|drug test|non[- ]?compete|consent|attest|certify that|signature|acknowledge|terms of service|privacy policy|age 18|over 18|date of birth|ssn|social security)\b/i,
];

export function isSensitiveLabel(label) {
  const text = String(label ?? '');
  return SENSITIVE_PATTERNS.some(re => re.test(text));
}

export function normalizeQuestion(value) {
  return normalizeForQuote(value)
    .toLowerCase()
    .replace(/[*✱]/g, ' ')
    .replace(/\(\s*(?:required|optional)\s*\)/gi, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractStructuredHistory(doc) {
  const experience = [];
  const education = [];
  for (const sec of doc?.resume?.sections || []) {
    for (const item of (sec.items || []).filter(i => i.included !== false && i.heading)) {
      const h = item.heading;
      if (/experience|employment|work/i.test(sec.name)) {
        experience.push({ company: h.org, title: h.title, location: h.location, dates: h.dates });
      } else if (/education/i.test(sec.name)) {
        education.push({ school: h.org, degree: h.title, location: h.location, dates: h.dates });
      }
    }
  }
  return { experience, education };
}

/**
 * Builds a deterministic, safe form-fill plan for the Chrome/Edge extension:
 * - Never fills sensitive fields (pay, authorization, demographics, legal consent).
 * - Always reads contact details from the live profile.
 * - Flags any `newlyDrafted` answers that have not yet been approved by the user.
 * - Attaches BOTH resume and cover-letter descriptors with verified hashes.
 */
export function buildFillPlan({ job, profile, fields = [], answerBank = [] }) {
  const answers = {};
  const skipped = [];
  const unreviewed = [];
  const history = extractStructuredHistory(job?.document);
  const fullName = String(profile?.name ?? '').trim();
  const [firstName = '', ...restName] = fullName.split(/\s+/);
  const lastName = restName.join(' ');
  const jobAnswers = job?.formAnswers || [];

  for (const field of fields) {
    const key = field.key || field.id;
    const label = String(field.label ?? '');
    if (!key) continue;

    if (isSensitiveLabel(label)) {
      skipped.push({ key, label, reason: 'Sensitive field — always left for you.' });
      continue;
    }

    if (field.type === 'file') {
      const isCover = /cover\s*letter/i.test(label);
      answers[key] = {
        kind: isCover ? 'cover-letter' : 'resume',
        expectedHash: isCover ? job?.approval?.coverPdfHash || null : job?.approval?.pdfHash || null,
      };
      continue;
    }

    // Repeated Employment / Education blocks
    if (field.sectionContext && Number.isInteger(field.sectionContext.index)) {
      const idx = field.sectionContext.index;
      if (/experience|employment/i.test(field.sectionContext.label || '')) {
        const exp = history.experience[idx];
        if (exp) {
          if (/company|employer/i.test(label)) { answers[key] = exp.company; continue; }
          if (/title|role|position/i.test(label)) { answers[key] = exp.title; continue; }
          if (/location|city/i.test(label)) { answers[key] = exp.location; continue; }
        }
      } else if (/education/i.test(field.sectionContext.label || '')) {
        const edu = history.education[idx];
        if (edu) {
          if (/school|university|college/i.test(label)) { answers[key] = edu.school; continue; }
          if (/degree/i.test(label)) { answers[key] = edu.degree; continue; }
        }
      }
      skipped.push({ key, label, reason: 'Structured history field left for review.' });
      continue;
    }

    // Contact fields from live profile
    if (/\bfirst\s*name\b|\bgiven\s*name\b/i.test(label) && firstName) { answers[key] = firstName; continue; }
    if (/\blast\s*name\b|\bfamily\s*name\b|\bsurname\b/i.test(label) && lastName) { answers[key] = lastName; continue; }
    if (/\bfull\s*name\b|^name$/i.test(label.trim()) && fullName) { answers[key] = fullName; continue; }
    if (field.type === 'email' || /\be-?mail\b/i.test(label)) { if (profile?.email) { answers[key] = profile.email; continue; } }
    if (field.type === 'tel' || /\bphone\b|\bmobile\b/i.test(label)) { if (profile?.phone) { answers[key] = profile.phone; continue; } }
    if (/\blocation\b|\bcity\b/i.test(label) && profile?.location) { answers[key] = profile.location; continue; }
    if (/\blinkedin\b|\bgithub\b|\bportfolio\b|\bwebsite\b/i.test(label) && profile?.links) { answers[key] = profile.links; continue; }

    // Approved job form answers (pre-captured or drafted)
    const normLabel = normalizeQuestion(label);
    const matchedJobAns = jobAnswers.find(a => a.fieldKey === key || normalizeQuestion(a.question) === normLabel);
    if (matchedJobAns) {
      if (matchedJobAns.newlyDrafted && !matchedJobAns.approved) {
        unreviewed.push({ key, label, draft: matchedJobAns.answer, reason: 'Newly drafted answer — review and approve in Plainhand before filling.' });
        continue;
      }
      answers[key] = matchedJobAns.answer;
      continue;
    }

    // Reusable answer bank
    const bankHit = (answerBank || []).find(a => !a.sensitive && normalizeQuestion(a.question) === normLabel);
    if (bankHit) {
      answers[key] = bankHit.answer;
      continue;
    }

    skipped.push({ key, label, reason: 'No approved answer yet — capture to Plainhand to draft & approve.' });
  }

  return {
    answers,
    skipped,
    unreviewed,
    files: {
      resumeHash: job?.approval?.pdfHash || null,
      coverPdfHash: job?.approval?.coverPdfHash || null,
    },
  };
}
