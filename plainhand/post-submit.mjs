// What the application page looks like after the candidate presses Submit themselves.
// Everything here only READS a page: it never clicks, types or sends anything. The
// results are suggestions for the candidate ("Looks like it was sent. Mark as
// submitted?"); only the candidate's own confirmation records a submission.

// A path segment that names a finished application.
const CONFIRMATION_SEGMENT = /^(?:confirmation|confirmed|application-(?:submitted|received|sent|complete)|thank-?you|thanks|submitted|applied|success|complete|completed)$/i;
// Visible wording of a finished application, on the real portals and common variants.
const CONFIRMATION_TEXT = [
  /\bthank you for (?:applying|your (?:application|interest in applying)|submitting)\b/i,
  /\bthanks for (?:applying|submitting)\b/i,
  /\b(?:your )?application (?:has been |was |is )?(?:successfully )?(?:submitted|received|sent)\b/i,
  /\bwe(?:'|’)?ve (?:successfully )?received your application\b/i,
  /\bwe have (?:successfully )?received your application\b/i,
  /\bsuccessfully (?:submitted|applied)\b/i,
];
const APPLICATION_ID = /\bapplication\s*(?:id|number|reference|ref)\b\s*(?:is|:|#|-)?\s*#?\s*((?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{3,63})/i;

// The error wording is the portal's own. These only choose which on-page text to quote.
const ERROR_SELECTOR = '[role="alert"],[aria-live="assertive"],.error,.errors,.error-message,.field-error,.form-error,.validation-error,.alert-danger,[class*="ErrorMessage"],[data-testid*="error" i]';

// Pure: decide from what the page shows. `fieldCount` is the number of visible, editable
// controls: a form that is still there is not a confirmation page.
export function classifyConfirmation({ url = '', text = '', fieldCount = 0 } = {}) {
  const evidence = [];
  let path = '';
  try { path = new URL(url).pathname; } catch {}
  const segment = path.split('/').filter(Boolean).find(part => CONFIRMATION_SEGMENT.test(part));
  const phrase = CONFIRMATION_TEXT.map(rx => String(text).match(rx)).find(Boolean);
  const id = String(text).match(APPLICATION_ID)?.[1] || '';
  // A form that is still on the page is not a confirmation, unless the address and the
  // wording both say so (an employer's thank-you page with a newsletter box).
  if (fieldCount > 0 && !(segment && phrase)) return { confirmed: false, evidence, applicationId: '' };
  if (segment) evidence.push(`The page address ends in “${segment}”.`);
  if (phrase) evidence.push(`The page says “${phrase[0].replace(/\s+/g, ' ').trim().slice(0, 120)}”.`);
  // An application ID alone is only a hint; with wording or an address it is evidence too.
  if (id && evidence.length) evidence.push(`The page shows an application ID: ${id}.`);
  return { confirmed: evidence.length > 0, evidence, applicationId: evidence.length ? id : '' };
}

// Runs inside a page or frame. Returns facts only.
function probe(selector) {
  const visible = el => {
    if (!el.getClientRects().length) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  const fields = [...document.querySelectorAll('input,textarea,select,[contenteditable="true"]')].filter(el => {
    const type = (el.getAttribute('type') || '').toLowerCase();
    return !['hidden', 'submit', 'button', 'image', 'reset'].includes(type) && !el.disabled && visible(el);
  });
  const text = (document.body?.innerText || '').slice(0, 6000);
  const alerts = [];
  for (const el of document.querySelectorAll(selector)) {
    if (!visible(el)) continue;
    const message = (el.innerText || '').replace(/\s+/g, ' ').trim();
    if (message && message.length <= 240 && !alerts.includes(message)) alerts.push(message);
  }
  return {
    url: location.href, fieldCount: fields.length, text, alerts: alerts.slice(0, 4),
    invalid: document.querySelectorAll('[aria-invalid="true"]').length,
    held: window.__plainhandHeld || 0, submitAt: window.__plainhandSubmitAt || 0,
  };
}

// Read every frame the page has on the portal and combine the facts. `inPortal(url)` says
// which frames belong to the application. Frames that fail to answer are skipped.
export async function readSubmitSignals(page, inPortal = () => true) {
  const out = { url: '', fieldCount: 0, text: '', alerts: [], invalid: 0, held: 0, attemptAt: 0, confirmation: null };
  const seen = [];
  for (const frame of page.frames()) {
    let url = frame.url();
    if (!url || url === 'about:blank') url = frame === page.mainFrame() ? page.url() : '';
    if (!url || !inPortal(url)) continue;
    try { seen.push(await frame.evaluate(probe, ERROR_SELECTOR)); } catch {}
  }
  if (!seen.length) return out;
  const main = seen.find(item => item.url === page.url()) || seen[0];
  out.url = main.url;
  out.fieldCount = seen.reduce((sum, item) => sum + item.fieldCount, 0);
  out.text = seen.map(item => item.text).join('\n').slice(0, 8000);
  out.alerts = [...new Set(seen.flatMap(item => item.alerts))].slice(0, 4);
  out.invalid = seen.reduce((sum, item) => sum + item.invalid, 0);
  out.held = Math.max(...seen.map(item => item.held));
  out.attemptAt = Math.max(...seen.map(item => item.submitAt));
  // The embedded application (an ATS frame) decides when the host page is only a wrapper.
  const verdicts = seen.map(item => classifyConfirmation({ url: item.url, text: item.text, fieldCount: out.fieldCount }));
  const best = verdicts.find(item => item.confirmed);
  if (best) out.confirmation = best;
  return out;
}
