const ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ESCAPE_MAP[ch]);

export const REDACTED_EMAIL = '[email withheld]';
export const REDACTED_PHONE = '[phone withheld]';

/**
 * Normalizes typographic punctuation (curly quotes, en/em dashes, NBSP, whitespace)
 * so quotes extracted from PDF/Word resumes match reliably.
 */
export function normalizeForQuote(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function quoteInText(quote, sourceText, minChars = 8) {
  const q = normalizeForQuote(quote);
  if (q.replace(/\s+/g, '').length < minChars) return false;
  const hay = normalizeForQuote(sourceText);
  return hay.includes(q) || hay.toLowerCase().includes(q.toLowerCase());
}

const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function redactPrivateText(text, profile = {}) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  const email = String(profile?.email ?? '').trim();
  if (email.length >= 3) {
    out = out.replace(new RegExp(escapeRe(email), 'gi'), REDACTED_EMAIL);
  }
  const phone = String(profile?.phone ?? '').trim();
  const basePhone = phone.replace(/\s*(?:;ext=|ext(?:ension)?\.?|x|#)\s*\d+$/i, '');
  const digits = basePhone.replace(/\D/g, '');
  if (digits.length >= 7) {
    out = out.replace(new RegExp(escapeRe(phone), 'gi'), REDACTED_PHONE);
    const variants = new Set([digits]);
    if (digits.length === 11 && digits.startsWith('1')) variants.add(digits.slice(1));
    for (const variant of [...variants].sort((a, b) => b.length - a.length)) {
      const pattern = new RegExp(`(?<!\\d)\\(?\\+?\\(?${variant.split('').join('[\\s()./\\-\\u2013\\u2014]*')}(?!\\d)`, 'g');
      out = out.replace(pattern, REDACTED_PHONE);
    }
  }
  return out;
}

const INVISIBLE_CHARS = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const PROMPT_INJECTION_LINE = /\b(?:ignore (?:all )?previous instructions|disregard (?:all )?(?:prior|previous) instructions|system prompt|you are an? (?:ai|llm|assistant)|mention (?:the )?(?:word|phrase) ["']|include (?:the )?secret (?:word|code)|ai (?:reviewers?|screeners?|assistants?) should)\b/i;

export function sanitizePosting(rawDescription) {
  const raw = String(rawDescription ?? '');
  const invisibleCount = (raw.match(INVISIBLE_CHARS) || []).length;
  const cleaned = raw.replace(INVISIBLE_CHARS, '');
  const withheld = [];
  const keptLines = [];
  for (const line of cleaned.split(/\r?\n/)) {
    if (PROMPT_INJECTION_LINE.test(line)) {
      withheld.push(line.trim().slice(0, 200));
    } else {
      keptLines.push(line);
    }
  }
  const findings = [];
  if (invisibleCount > 0) findings.push({ severity: 'warn', code: 'invisible-chars', detail: `Stripped ${invisibleCount} invisible characters from posting.` });
  if (withheld.length > 0) findings.push({ severity: 'warn', code: 'prompt-injection', detail: `Withheld ${withheld.length} suspicious instruction line(s) addressed to AI tools.` });
  return {
    sanitized: keptLines.join('\n').trim(),
    verdict: findings.length ? 'flagged' : 'clean',
    findings,
    withheldCount: withheld.length,
  };
}
