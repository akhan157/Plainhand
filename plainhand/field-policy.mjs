// One policy for questions a machine must never answer on the candidate's behalf.
export function isSensitiveLabel(label) {
  // Large-employer portals also ask for age, national identifiers, conviction
  // history and pay rate in their own words; those are the candidate's to answer too.
  return /sponsor|authoriz|eligible|gender|race|veteran|disabil|salary|compens|consent|agree|legal|citizen|relocat|privacy|ethnic|\bcountry\s+of\s+birth\b|\bnationality\b|\b(?:hispanic|latin[oa]|latinx)\b|\bright\s+to\s+work\b|\bvisa\s+support\b|\bwork\s+permit\b|\bage\b|years of age|date of birth|birth ?date|\bdob\b|\bssn\b|social security|convict|felony|criminal|background check|desired pay|pay rate|pay expectation|\bwages?\b|hourly rate/i.test(String(label || ''));
}

// Why a sensitive question is left to the candidate, in the words the Apply screen uses.
// Consent, legal, demographic and pay questions are personal or legal. A question that only asks
// where the candidate would work ("open to relocating to NYC or SF?") is a choice about their
// own life, not a legal one: Plainhand still never answers it, but it is not called legal.
export function sensitiveKind(label) {
  if (!isSensitiveLabel(label)) return null;
  const text = String(label || '');
  return /relocat/i.test(text) && !isSensitiveLabel(text.replace(/relocat\w*/gi, ' ')) ? 'location' : 'personal';
}

export { readableFieldLabel } from './web/ui/field-label.mjs';
