// The pre-submit check: one list per application page, so the candidate's final
// review is quick. Every field is filled (and from what), flagged with the reason
// Plainhand left it to them, or mismatched (the page did not keep the value, or the
// attached resume is not the approved one). Nothing here clicks or submits.
import { isSensitiveLabel } from './field-policy.mjs';
import { readableFieldLabel } from './web/ui/field-label.mjs';
import { documentChecks } from './ats-check.mjs';
import { parseDates } from './evaluation/roles.mjs';

const RESUME = '__resume__';

// Why a sensitive question is left to the candidate. Consent, legal, demographic and pay questions are
// personal or legal. A question that only asks where the candidate would work ("open to relocating to
// NYC or SF?") is a choice about their own life, not a legal one: Plainhand still never answers it,
// but it is not called legal.
export function sensitiveKind(label) {
  if (!isSensitiveLabel(label)) return null;
  const text = String(label || '');
  return /relocat/i.test(text) && !isSensitiveLabel(text.replace(/relocat\w*/gi, ' ')) ? 'location' : 'personal';
}
export const canonicalValue = value => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const norm = canonicalValue;

function sourceOf(value, profile) {
  if (value === RESUME) return 'your approved resume';
  const v = norm(value);
  if (!v) return null;
  if (['name', 'email', 'phone', 'location'].some(key => norm(profile?.[key]) === v || (key === 'name' && norm(profile?.name).split(' ').includes(v))) || (v.length > 8 && norm(profile?.links).includes(v))) return 'your profile';
  return 'your application materials';
}

// Radio buttons whose options carry the same form value (Ashby's are all "on") cannot be
// told apart by the page's values, so Plainhand cannot pick one.
export function indistinctChoices(field) {
  if (!['radio', 'checkbox'].includes(field.type) || !field.options?.length) return false;
  const values = field.options.map(o => typeof o === 'string' ? o : o.value);
  return new Set(values).size !== values.length;
}

// Whether the candidate has a job now, read from the role dates in their resume rows:
// 'employed' when a role is ongoing, 'between' when every dated role has ended (or an
// ongoing career break is the latest entry), null when no role states dates.
export function employmentStatus(rows) {
  let dated = false;
  for (const row of Array.isArray(rows) ? rows : []) {
    const heading = row?.heading;
    if (!heading || typeof heading !== 'object') continue;
    const dates = parseDates(heading.dates);
    if (!dates) continue;
    const isBreak = /^career (?:break|gap)\b/i.test(String(heading.title ?? '')) && !String(heading.org ?? '').trim();
    if (dates.ongoing && !isBreak) return 'employed';
    dated = true;
  }
  return dated ? 'between' : null;
}
const CURRENT_EMPLOYER = /\bcurrent(?:ly)?\s+(?:company|employer|organi[sz]ation|workplace)\b|\bcurrent(?:ly)?\s+employed\s+(?:at|by)\b/i;

function flagReason(field, question, employment) {
  if (isSensitiveLabel(field.label)) {
    // Where the candidate would work is their own call, not a legal or personal-record question.
    if (sensitiveKind(field.label) === 'location') return { reason: 'location', text: 'Where you would work is your call. Answer this yourself; Plainhand never does.' };
    return { reason: 'sensitive', text: 'Answer this yourself; Plainhand never does.' };
  }
  if (indistinctChoices(field)) return { reason: 'choice', text: 'Choose one of these yourself; Plainhand can’t tell the options apart.' };
  // Between jobs, "Current company" has no answer to find: say so instead of "not in your profile".
  if (employment === 'between' && CURRENT_EMPLOYER.test(String(field.label ?? '')) && !['file', 'radio', 'checkbox'].includes(field.type))
    return { reason: 'between-jobs', text: field.required ? 'You’re between jobs, and this form requires an answer. Enter what fits, such as your most recent employer.' : 'You’re between jobs, so there’s no current company to give. Leave it empty.' };
  if (question) return { reason: 'no-information', text: question.question };
  if (field.type === 'file') return { reason: 'document', text: 'Attach this document yourself.' };
  if (['select-one', 'combobox', 'radio', 'checkbox'].includes(field.type)) return { reason: 'choice', text: 'Choose the option that applies to you.' };
  return { reason: 'no-information', text: 'Plainhand has nothing in your profile for this.' };
}

// fields: the page's inspected fields. answers: what Plainhand planned to enter (key → value).
// questions: what it asked the candidate. fill: the last fill result (filled, skipped, failed
// labels). readback: current values read from the page (key → value), when available.
// resume: { attached, approved } file hashes, when known. employment: employmentStatus() of
// the candidate's resume rows, so a "Current company" field reads right between jobs.
export function presubmitCheck({ fields = [], answers = {}, questions = [], fill = null, readback = null, profile = {}, resume = null, atsCheck = null, employment = null } = {}) {
  const asked = new Map(questions.map(q => [q.key, q]));
  const failed = new Set(fill?.failed || []);
  const skipped = new Set(fill?.skipped || []);
  const confirmed = new Set(fill?.filled || []);
  const kept = new Set(fill?.kept || []);
  const actual = readback ?? fill?.readback;
  const items = fields.map(field => {
    const planned = answers[field.key];
    // `label` is what the candidate reads; the page's own label (matched against fill results) stays in `fieldLabel`.
    const base = { key: field.key, label: readableFieldLabel(field.label), fieldLabel: field.label, required: Boolean(field.required), type: field.type };
    const isFile = field.type === 'file';
    const observed = actual && Object.hasOwn(actual, field.key);
    const fileValue = observed && norm(actual[field.key]);
    const attached = fill?.attachments ? fill.attachments[field.key] === true :
      Boolean((fileValue && !['__resume__', '__cover_letter__'].includes(fileValue)) || (!fill && field.attached) || (planned === RESUME && resume?.attached));
    const occupied = isFile ? attached : Boolean(observed ? norm(actual[field.key]) : !fill && (norm(field.value) || field.filled));
    const byCandidate = { ...base, status: 'filled', reason: 'kept-yours', source: 'you, on the page' };
    const proposal = { ...base, status: 'planned', source: sourceOf(planned, profile) };
    const flagged = { ...base, status: 'flagged', ...flagReason(field, asked.get(field.key), employment) };
    if (kept.has(field.key) && occupied) return byCandidate;
    if (planned === RESUME && resume?.attached && resume.approved && resume.attached !== resume.approved)
      return { ...base, status: 'mismatch', reason: 'resume-changed', text: 'The attached resume is not the one you approved.' };
    if (!norm(planned) || (!fill && !observed && occupied)) return occupied ? byCandidate : flagged;

    const expected = fill?.expected?.[field.key];
    const attempted = expected !== undefined || (!fill?.expected && confirmed.has(field.label) && !skipped.has(field.label));
    if (!attempted && failed.has(field.label))
      return { ...base, status: 'mismatch', reason: 'not-kept', text: 'The page did not keep this answer. Check it before submitting.' };
    if (isFile && attached && (attempted || resume?.attached || observed || fill?.attachments?.[field.key]))
      return { ...proposal, status: 'filled' };
    if (!isFile && observed && (attempted || !fill || !fill.expected && !skipped.has(field.label))) {
      if (norm(actual[field.key]) === norm(expected ?? planned)) return { ...proposal, status: 'filled' };
      if (occupied || attempted) return { ...base, status: 'mismatch', reason: 'changed-on-page', text: 'The page now shows something different from what Plainhand entered.' };
    }
    if (failed.has(field.label) || (attempted && (isFile || actual)))
      return { ...base, status: 'mismatch', reason: 'not-kept', text: 'The page did not keep this answer. Check it before submitting.' };
    if (!isFile && attempted) return { ...proposal, status: 'filled' };
    return fill || observed ? flagged : proposal;
  });
  const count = pred => items.filter(pred).length;
  const summary = {
    total: items.length,
    filled: count(i => i.status === 'filled'),
    // Before any fill: answers Plainhand has ready and will enter when asked.
    planned: count(i => i.status === 'planned'),
    flagged: count(i => i.status === 'flagged'),
    mismatched: count(i => i.status === 'mismatch'),
    requiredFlagged: count(i => (i.status === 'flagged' || i.status === 'planned') && i.required),
  };
  // Ready means nothing required is left and nothing disagrees; the candidate still checks and submits.
  // Resume PDF problems found by plainhand/ats-check.mjs; advisory, they do not change ready.
  return { items, summary, documentChecks: documentChecks(atsCheck), ready: !fill?.formChanged && summary.requiredFlagged === 0 && summary.mismatched === 0 };
}
