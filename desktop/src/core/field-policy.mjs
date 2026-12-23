// One policy for questions a machine must never answer on the candidate's behalf.
export function isSensitiveLabel(label) {
  // Large-employer portals also ask for age, national identifiers, conviction
  // history and pay rate in their own words; those are the candidate's to answer too.
  return /sponsor|authoriz|eligible|gender|race|veteran|disabil|salary|compens|consent|agree|legal|citizen|relocat|privacy|ethnic|\bcountry\s+of\s+birth\b|\bnationality\b|\b(?:hispanic|latin[oa]|latinx)\b|\bright\s+to\s+work\b|\bvisa\s+support\b|\bwork\s+permit\b|\bage\b|years of age|date of birth|birth ?date|\bdob\b|\bssn\b|social security|convict|felony|criminal|background check|desired pay|pay rate|pay expectation|\bwages?\b|hourly rate/i.test(
    String(label || ''),
  )
}
