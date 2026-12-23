import { redactPrivateText, sanitizePosting, normalizeForQuote } from './text.mjs';

const ALWAYS_PRIVATE_FIELDS = new Set(['email', 'phone']);

export function excludedSourceSet(state) {
  const set = new Set(state?.privacy?.excludedSourceIds || []);
  for (const s of state?.sources || []) {
    if (s.excluded) set.add(s.id);
  }
  for (const w of state?.writingSamples || []) {
    if (w.excluded) set.add(w.id);
  }
  return set;
}

export function permittedSources(state) {
  const excluded = excludedSourceSet(state);
  return (state?.sources || []).filter(s => !excluded.has(s.id));
}

export function permittedFacts(state) {
  const excluded = excludedSourceSet(state);
  return (state?.facts || []).filter(f => !excluded.has(f.sourceId));
}

export function permittedWritingSamples(state) {
  const excluded = excludedSourceSet(state);
  return (state?.writingSamples || []).filter(w => !excluded.has(w.id));
}

export function permittedProfile(state) {
  const profile = state?.profile || {};
  const excludedFields = new Set([...ALWAYS_PRIVATE_FIELDS, ...(state?.privacy?.excludedProfileFields || [])]);
  const out = {};
  for (const [key, value] of Object.entries(profile)) {
    if (excludedFields.has(key)) continue;
    out[key] = typeof value === 'string' ? redactPrivateText(value, profile) : value;
  }
  return out;
}

/**
 * Constructs an EXPLICIT, task-specific provider payload from permitted inputs only.
 * Never dumps raw job history, prior evaluations, or excluded role answers into the request.
 */
export function buildProviderPayload({ state, job = null, includeFacts = true, includeSamples = false, includeRoleAnswers = true, extra = {} }) {
  const profile = state?.profile || {};
  const excluded = excludedSourceSet(state);
  const redact = value => {
    if (typeof value === 'string') return redactPrivateText(value, profile);
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]));
    }
    return value;
  };

  const payload = {
    profile: permittedProfile(state),
  };

  if (includeFacts) {
    payload.facts = permittedFacts(state).map(f => ({
      id: f.id,
      section: f.section,
      heading: f.heading,
      text: redact(f.text),
      quote: redact(f.quote),
      sourceId: f.sourceId,
      metrics: f.metrics || [],
    }));
  }

  if (includeSamples) {
    payload.writingSamples = permittedWritingSamples(state).map(w => ({
      label: w.label,
      text: redact(w.text),
    }));
  }

  if (job) {
    const cleanPost = sanitizePosting(job.description || '');
    payload.job = {
      id: job.id,
      company: job.company,
      title: job.title,
      location: job.location || '',
      url: job.url || '',
      description: cleanPost.sanitized,
    };
    if (includeRoleAnswers && job.roleAnswers && !excluded.has('role-answers')) {
      payload.job.roleAnswers = redact(job.roleAnswers);
    }
  }

  if (extra && typeof extra === 'object') {
    for (const [k, v] of Object.entries(extra)) {
      payload[k] = redact(v);
    }
  }

  assertPayloadSafe(payload, state);
  return payload;
}

/**
 * Runtime privacy firewall: guarantees that neither private contact info nor any
 * distinctive snippet from an excluded source is present in the serialized payload.
 */
export function assertPayloadSafe(payload, state) {
  const serialized = JSON.stringify(payload);
  const normSerialized = normalizeForQuote(serialized).toLowerCase();
  const profile = state?.profile || {};

  const email = String(profile.email ?? '').trim().toLowerCase();
  if (email.length >= 5 && normSerialized.includes(email)) {
    throw new Error('Privacy firewall blocked request: private email appeared in provider payload.');
  }

  const phoneDigits = String(profile.phone ?? '').replace(/\D/g, '');
  if (phoneDigits.length >= 7) {
    const tail = phoneDigits.slice(-7);
    const digitsOnly = serialized.replace(/\D/g, '');
    if (digitsOnly.includes(tail)) {
      throw new Error('Privacy firewall blocked request: private phone number appeared in provider payload.');
    }
  }

  const excluded = excludedSourceSet(state);
  const permittedText = normalizeForQuote(
    permittedSources(state).map(s => s.text).join('\n')
  ).toLowerCase();

  for (const source of [...(state?.sources || []), ...(state?.writingSamples || [])]) {
    if (!excluded.has(source.id)) continue;
    const lines = String(source.text ?? '')
      .split(/\r?\n/)
      .map(l => normalizeForQuote(l))
      .filter(l => l.length >= 24);
    for (const line of lines) {
      const lower = line.toLowerCase();
      if (permittedText.includes(lower)) continue; // Also present in a non-excluded source
      if (normSerialized.includes(lower)) {
        throw new Error(`Privacy firewall blocked request: excluded source "${source.label || source.id}" leaked into payload.`);
      }
    }
  }
  return true;
}
