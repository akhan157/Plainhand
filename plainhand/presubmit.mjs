// The pre-submit check: one list per application page, so the candidate's final
// review is quick. Every field is filled (and from what), flagged with the reason
// Plainhand left it to them, or mismatched (the page did not keep the value, or the
// attached resume is not the approved one). Nothing here clicks or submits.
import { isSensitiveLabel } from './field-policy.mjs';
import { documentChecks } from './ats-check.mjs';

const RESUME = '__resume__';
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

function flagReason(field, question) {
  if (isSensitiveLabel(field.label)) return { reason: 'sensitive', text: 'Answer this yourself; Plainhand never does.' };
  if (indistinctChoices(field)) return { reason: 'choice', text: 'Choose one of these yourself; Plainhand can’t tell the options apart.' };
  if (question) return { reason: 'no-information', text: question.question };
  if (field.type === 'file') return { reason: 'document', text: 'Attach this document yourself.' };
  if (['select-one', 'combobox', 'radio', 'checkbox'].includes(field.type)) return { reason: 'choice', text: 'Choose the option that applies to you.' };
  return { reason: 'no-information', text: 'Plainhand has nothing in your profile for this.' };
}

// fields: the page's inspected fields. answers: what Plainhand planned to enter (key → value).
// questions: what it asked the candidate. fill: the last fill result (filled, skipped, failed
// labels). readback: current values read from the page (key → value), when available.
// resume: { attached, approved } file hashes, when known.
export function presubmitCheck({ fields = [], answers = {}, questions = [], fill = null, readback = null, profile = {}, resume = null, atsCheck = null } = {}) {
  const asked = new Map(questions.map(q => [q.key, q]));
  const failed = new Set(fill?.failed || []);
  const skipped = new Set(fill?.skipped || []);
  const confirmed = new Set(fill?.filled || []);
  const kept = new Set(fill?.kept || []);
  const actual = readback ?? fill?.readback;
  const items = fields.map(field => {
    const planned = answers[field.key];
    const base = { key: field.key, label: field.label, required: Boolean(field.required), type: field.type };
    const isFile = field.type === 'file';
    const observed = actual && Object.hasOwn(actual, field.key);
    const fileValue = observed && norm(actual[field.key]);
    const attached = fill?.attachments ? fill.attachments[field.key] === true :
      Boolean((fileValue && !['__resume__', '__cover_letter__'].includes(fileValue)) || (!fill && field.attached) || (planned === RESUME && resume?.attached));
    const occupied = isFile ? attached : Boolean(observed ? norm(actual[field.key]) : !fill && (norm(field.value) || field.filled));
    const byCandidate = { ...base, status: 'filled', reason: 'kept-yours', source: 'you, on the page' };
    const proposal = { ...base, status: 'planned', source: sourceOf(planned, profile) };
    const flagged = { ...base, status: 'flagged', ...flagReason(field, asked.get(field.key)) };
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
