// Which of the candidate's own details belong in which form field. Deterministic, and
// deliberately timid: a field it is not sure of is left for the candidate.
//   - Sensitive questions (pay, work authorization, demographics, consent) are never answered.
//   - Contact details never land in a reference's, manager's or school's fields.
//   - A choice field is answered only with one of its own listed options.
import { isSensitiveLabel } from './field-policy.mjs';
import { isResumeLabel } from './upstream/resume-label.mjs';
import { pickCountryOption, pickDegreeOption, pickNamedOption, schoolName } from './option-names.mjs';
import { parseDates } from '../dates.mjs';
import { UserError } from '../workspace.mjs';

export const RESUME = '__resume__', COVER = '__cover_letter__';
const FIELD_TYPES = new Set(['text', 'textarea', 'email', 'tel', 'url', 'number', 'date', 'checkbox', 'file', 'select-one', 'combobox', 'radio']);
const MAX_FIELDS = 300;

// Field labels, types and options as the extension read them; anything else is refused.
export function cleanFields(raw) {
  if (!Array.isArray(raw) || !raw.length) throw new UserError('No form fields were found on this page.');
  if (raw.length > MAX_FIELDS) throw new UserError('This page has too many fields to fill at once.');
  const seen = new Set();
  return raw.map(field => {
    if (!field || typeof field !== 'object') throw new UserError('A form field was not readable.');
    const key = typeof field.key === 'string' && /^[\w:.-]{1,80}$/.test(field.key) ? field.key : null;
    if (!key || seen.has(key)) throw new UserError('A form field was not readable.');
    seen.add(key);
    if (!FIELD_TYPES.has(field.type)) throw new UserError('A form field had an unknown type.');
    const label = typeof field.label === 'string' ? field.label.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    const options = Array.isArray(field.options) ? field.options.filter(o => typeof o === 'string').slice(0, 200).map(o => o.slice(0, 200)) : [];
    const maxLength = Number.isInteger(field.maxLength) && field.maxLength > 0 ? field.maxLength : undefined;
    const context = field.sectionContext;
    const sectionLabel = typeof context?.label === 'string' ? context.label.trim().slice(0, 160) : '';
    const sectionContext = sectionLabel && Number.isInteger(context.index) && Number.isInteger(context.count) &&
      context.index >= 0 && context.index < context.count ? { label: sectionLabel, index: context.index, count: context.count } : null;
    return { key, label: label || 'Unlabelled field', type: field.type, required: field.required === true, options: field.type === 'select-one' ? options.map(o => ({ value: o, label: o })) : options, maxLength, sectionContext };
  });
}

// The candidate's links by kind.
export function profileLinks(profile) {
  const urls = (profile?.links || []).map(l => String(l.url || l)).map(u => /^https?:/i.test(u) ? u : `https://${u}`);
  const of = rx => urls.find(u => rx.test(u)) || '';
  const linkedin = of(/linkedin\.com/i), github = of(/github\.com/i);
  return { linkedin, github, website: urls.find(u => u !== linkedin && u !== github) || '' };
}

export const populatedField = field => field.attached === true || field.filled === true || Boolean(String(field.value ?? '').trim());

const isListedChoice = field => field.type === 'select-one' || field.type === 'radio' ||
  (field.type === 'combobox' && Array.isArray(field.options) && field.options.length > 0);
// "Cambridge, MA" is a place, not a master's degree, unless the field asks about education.
const PLACE = /^[^,]+,\s*[A-Z]{2}(?:,?\s*(?:\d{5}|USA?|United States))?$/;
const asksForDegree = field => /\b(?:degree|education|qualification|diploma)/i.test(String(field.label || ''));
// The option this answer is, in the portal's own value: the answer itself, or the one
// option that is the same country ("United States" for "US"), school or degree under
// another spelling. '' when no single option is. A field with no list takes any answer.
export function canonicalChoice(field, answer) {
  if (typeof answer !== 'string' || !answer.trim()) return '';
  if (!isListedChoice(field)) return answer;
  const options = (field.options || []).map(option => typeof option === 'string' ? { value: option, label: option } : { value: option.value, label: option.label ?? option.value });
  if (options.some(option => option.value === answer)) return answer;
  if (!options.length) return '';
  // Radios and selects are "pick the listed one": only a naming difference is forgiven.
  const labels = options.map(option => String(option.label || option.value));
  const index = [pickCountryOption(labels, answer), pickNamedOption(labels, answer), PLACE.test(answer.trim()) && !asksForDegree(field) ? -1 : pickDegreeOption(labels, answer)].find(found => found >= 0);
  return index >= 0 ? options[index].value : matchFieldOption(field.options, answer) || '';
}
// An answer as the form takes it: a school without its graduation year or degree, a listed
// choice in the portal's own option. '' when the answer cannot be given to this field.
export function plannedAnswer(field, answer) {
  if (typeof answer !== 'string' || !answer.trim()) return '';
  if (SCHOOL_LABEL.test(String(field.label || '').toLowerCase()) && field.type !== 'file') {
    const cleaned = schoolName(answer) || answer.trim();
    return isListedChoice(field) ? canonicalChoice(field, cleaned) : cleaned;
  }
  return canonicalChoice(field, answer);
}
export function validFieldAnswer(field, answer) {
  if (typeof answer !== 'string' || !answer.trim()) return false;
  return !isListedChoice(field) || Boolean(canonicalChoice(field, answer));
}

// "Chicago, IL" as a location picker lists it: "Chicago, Illinois, …" (Ashby).
const US_STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };
// Codes that are both a US state and a country (DE Germany, IN India, IL Israel, CA
// Canada, ...): "Berlin, DE" is not Delaware. They count as a state only with a North
// American phone number, or where a picker's own option text decides (Chicago,
// Illinois).
const STATE_OR_COUNTRY = new Set('AL AR AZ CA CO DE GA ID IL IN LA MA MD ME MN MO MS MT NC NE PA SC SD TN VA'.split(' '));
const NANP_PHONE = /^\s*(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\s*$/;
export function spelledOutPlace(value, { phone, optionText = false } = {}) {
  const match = String(value || '').trim().match(/^(.+?),\s*([A-Za-z]{2})$/);
  const code = match?.[2].toUpperCase();
  const state = match && US_STATES[code];
  if (!state) return '';
  if (STATE_OR_COUNTRY.has(code) && !optionText && !NANP_PHONE.test(String(phone || ''))) return '';
  return `${match[1]}, ${state}`;
}
// "Please select the country where you currently reside", "Country of residence",
// "Which country do you live in?".
const RESIDENCE_COUNTRY = /\bcountry\b.*\b(?:reside|resid(?:es|ing|ence)|live|lives|living|located|based)\b|\b(?:reside|live|living|located|based)\b.*\bcountry\b|\bcountry of residence\b/;
const UNITED_STATES = /^(?:united states(?: of america)?|u\.?s\.?a?\.?|america)$/i;
// The United States, when the profile's location is a US place; '' when it cannot say.
// A listed choice gets the option's own value (Greenhouse lists "United States" or "US").
export function residenceCountry(profile, field = {}) {
  const location = String(profile?.location || '');
  const american = spelledOutPlace(location, { phone: profile?.phone }) || /\b(?:united states|usa|u\.s\.a?\.?)\s*$/i.test(location);
  if (!american) return '';
  const options = (field.options || []).map(option => typeof option === 'string' ? { value: option, label: option } : option);
  if (!options.length) return 'United States';
  const hits = options.filter(option => UNITED_STATES.test(String(option.label || '').trim()) || UNITED_STATES.test(String(option.value || '').trim()));
  return hits.length === 1 ? hits[0].value : '';
}

// "School", "University or school attended", "College / university name".
const SCHOOL_LABEL = /^\W*(?:name of )?(?:your )?(?:school|university|college)(?: name| attended)?\W*$|^\W*(?:university|college|school)(?: or | \/ |\/ ?)(?:university|college|school)(?: name| attended)?\W*$|^\W*school or university\b|^\W*university or school\b/;
// Standard identity fields answered from the profile, with no model call. Name
// variants a person would choose themselves (preferred name, pronunciation,
// pronouns) are left to them; "legal name" is the name, not a legal question.
// A question that only mentions a phone, email or site ("experience with mobile development",
// "GitHub Actions") is about work. Left open, it is asked; filled, it would be wrong.
const ABOUT_WORK = /\b(?:experiences?|experienced|describe|explain|tell (?:us|me)|years?|proficien\w*|familiar\w*|skills?|knowledge|develop\w*|marketing|campaigns?|github (?:actions|copilot)|manag(?:e|ed|ing|ement)|how (?:did|do|have|many|much|often|would))\b/;
export function defaultFieldAnswers(fields, profile) {
  const answers = {};
  const links = profileLinks(profile), roles = profile.roles || [];
  const personal = /prefer|pronunc|pronoun|nick/;
  const thirdParty = /\b(?:references?|referrals?|referees?|supervisors?|managers?|emergency\s*contacts?)\b/i;
  for (const field of fields) {
    const label = field.label.toLowerCase();
    const contactContext = [field.label, field.name, field.nativeName, field.sectionContext?.label].join(' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
    if (populatedField(field) || thirdParty.test(contactContext) || field.type === 'checkbox') continue;
    if (field.sectionContext && /education|employment|experience|project/i.test(field.sectionContext.label)) continue;
    const name = !personal.test(label) && field.type !== 'file';
    // "Legal First and Last Name" (Ashby) asks for the whole name in one box.
    if (name && /\b(?:first|given)\s*(?:and|&|\+|\/)\s*(?:last|family|sur)\s*name/.test(label)) { answers[field.key] = profile.name; continue; }
    if (name && /(first|given) ?name/.test(label)) { answers[field.key] = profile.name.split(' ')[0]; continue; }
    if (name && /(last|family) ?name|surname/.test(label)) { answers[field.key] = profile.name.split(' ').slice(1).join(' '); continue; }
    if (name && /^\W*(full |legal |your )?(full )?name\W*$|^\W*(full|legal) name/.test(label)) { answers[field.key] = profile.name; continue; }
    if (isSensitiveLabel(label)) continue;
    if (field.type === 'file') {
      const fileHint = `${label} ${field.nativeId || ''} ${field.name || ''}`.toLowerCase();
      if (/cover.?letter/.test(fileHint)) answers[field.key] = '__cover_letter__';
      else if (isResumeLabel(fileHint)) answers[field.key] = '__resume__';
    }
    else if (field.type !== 'email' && field.type !== 'tel' && ABOUT_WORK.test(label)) continue;
    else if (field.type === 'email' || /e.?mail/.test(label)) answers[field.key] = profile.email;
    else if (/phone|mobile/.test(label)) answers[field.key] = profile.phone;
    else if (/linkedin/.test(label)) answers[field.key] = links.linkedin;
    else if (/github/.test(label)) answers[field.key] = links.github;
    else if (/portfolio|website|personal (site|url)/.test(label)) answers[field.key] = links.website;
    else if (/^\W*(current )?(location|city)\b/.test(label) && field.type !== 'select-one') answers[field.key] = profile.location;
    // "If located in the US, in what city and state do you reside?" (Stripe) asks the same.
    else if (/\bcity,? (?:and|&) state\b/.test(label) && !/country/.test(label) && ['text', 'textarea'].includes(field.type) && spelledOutPlace(profile.location, { phone: profile.phone })) answers[field.key] = profile.location;
    // A bare "Country" (Greenhouse's phone and address country) for a profile located
    // in a US "City, ST". Residence or work-eligibility country questions never match.
    else if (/^\W*country\W*$/.test(label) && field.type !== 'select-one' && spelledOutPlace(profile.location, { phone: profile.phone })) answers[field.key] = 'United States';
    // "Country where you currently reside" is a fact the location settles: a US state or
    // city and state means the United States. Where you may work or were born is not.
    else if (RESIDENCE_COUNTRY.test(label) && !/\b(?:work|working|authori[sz]|birth|born|citizen|nationality|sponsor|anticipate|relocat)/.test(label) && field.type !== 'checkbox') {
      const country = residenceCountry(profile, field);
      if (country) answers[field.key] = country;
    }
    // "School" on an application form is the school in the resume's education entry.
    else if (SCHOOL_LABEL.test(label) && !field.sectionContext && field.type !== 'select-one') {
      const schools = [...new Set(roles.filter(r => r.kind === 'education' && !r.private && r.org).map(r => r.org))], school = schools.length === 1 ? schools[0] : '';
      if (school) answers[field.key] = school;
    }
  }
  for (const key of Object.keys(answers)) if (!answers[key]) delete answers[key];
  return answers;
}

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

// Work and education entries for repeated "Employment 1, Employment 2" form blocks.
export function structuredSections(roles = []) {
  const rows = kind => roles.filter(r => r.kind === kind && !r.private && (r.org || r.title)).map(r => {
    const dates = parseDates(r.dates), from = dates ? formatParsedDate(dates.start, dates.startMonth) : '', to = dates && !dates.ongoing ? formatParsedDate(dates.end, dates.endMonth) : '';
    return { company: r.org, school: r.org, title: r.title, degree: r.title, location: r.location, start: from, end: to, ongoing: Boolean(dates?.ongoing) };
  });
  return { experience: rows('work'), education: rows('education') };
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

// answers: reviewed answers for this job; bank: the candidate's saved reusable answers.
// Returns { key: { value, from } } for every field that has a safe answer.
export function answersForFields(fields, profile, { answers = [], bank = [] } = {}) {
  const basics = defaultFieldAnswers(fields, profile), sections = structuredSections(profile.roles), out = {};
  for (const field of fields) {
    const give = (value, from) => { const fitted = field.type === 'file' ? value : plannedAnswer(field, value); if (fitted) out[field.key] = { value: fitted, from }; };
    if (field.sectionContext && GROUP_SKIP.test(field.sectionContext.label)) { const value = fillStructuredSectionField(field, sections); if (value) give(value, 'record'); continue; }
    if (field.type === 'file') { if (basics[field.key]) give(basics[field.key], 'file'); continue; }
    if (!isSensitiveLabel(field.label)) {
      const own = findPacketAnswer(answers, field.label);
      if (own) { give(own.answer, 'reviewed'); continue; }
    }
    if (basics[field.key]) { give(basics[field.key], 'profile'); continue; }
    if (isSensitiveLabel(field.label)) continue;
    const saved = findPacketAnswer(bank, field.label);
    if (saved) give(saved.answer, 'bank');
  }
  return out;
}
