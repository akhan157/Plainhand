/**
 * Shared DOM helpers for dedicated portal-family adapters.
 *
 * These helpers intentionally expose only pre-submit interactions. They do not
 * know about the generic application engine or any portal outside this folder.
 */
import {
  ADAPTER_RESULT_STATUSES,
  SAFE_ACTIONS,
  createAdapterResult,
} from '../lib/apply-adapter-contract.mjs';

export const FINAL_CONTROL_RE = /\b(?:submit|apply|send|finish|complete|finali[sz]e|review\s*(?:and|&)\s*submit)\b/i;
export const AUTH_RE = /\b(?:sign\s*in|log\s*in|login|password|authenticate|authentication|one[- ]time\s+(?:passcode|password|code)|otp|captcha|recaptcha|verify\s+(?:you(?:'re| are)\s+)?human)\b/i;
export const SAVE_RE = /\b(?:save(?:\s+(?:draft|application|for later))?|save\s*(?:&|and)\s*(?:continue|close))\b/i;
export const CONTINUE_RE = /\b(?:continue|next(?:\s*:\s*[^\n]+)?|proceed|save\s*(?:&|and)\s*continue)\b/i;

const CONTROL_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[role="combobox"]',
  '[contenteditable="true"]',
].join(', ');
const ACTION_SELECTOR = [
  'button',
  '[role="button"]',
  'input[type="button" i]',
  'input[type="submit" i]',
  'input[type="image" i]',
].join(', ');

export function normalize(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function textMatches(value, aliases) {
  const text = normalize(value);
  return aliases.some((alias) => {
    const candidate = normalize(alias);
    return candidate && (text === candidate || text.includes(candidate));
  });
}

export function contextUrl(context = {}) {
  if (typeof context.url === 'string' && context.url) return context.url;
  if (typeof context.roleUrl === 'string' && context.roleUrl) return context.roleUrl;
  return null;
}

// The URL of the page as it is now. Once the page has navigated anywhere, that live
// URL is the only one that counts: a caller-supplied context.url or roleUrl is a
// fallback for a blank page (about:blank, e.g. a test document) and can never
// authorize acting on a page that has since moved to another host.
export function liveUrl(context = {}) {
  let pageUrl = null;
  if (context.page && typeof context.page.url === 'function') {
    try { pageUrl = context.page.url(); } catch { pageUrl = null; }
  }
  if (typeof pageUrl === 'string' && pageUrl && pageUrl !== 'about:blank') return pageUrl;
  return contextUrl(context);
}

export async function currentUrl(context = {}) {
  return liveUrl(context);
}

// One parsed-host predicate for every portal family: an absolute http(s) URL, or a
// scheme-less host/path (read as https), with no credentials, whose hostname
// satisfies `hostMatches`. Any other scheme (ftp:, javascript:, mailto:) is refused.
export function httpUrlHostMatches(url, hostMatches) {
  if (typeof url !== 'string' || !url.trim()) return false;
  const raw = url.trim();
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^/?#]*:\d+(?:[/?#]|$)/.test(raw);
  let parsed;
  try {
    parsed = new URL(hasScheme ? raw : `https://${raw}`);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false;
  if (parsed.username || parsed.password) return false;
  return hostMatches(parsed.hostname.toLowerCase());
}

// Pin a locator to the element it matches now. A Playwright locator re-resolves on
// every action, so after a navigation it would act on the new document; an element
// handle stays bound to the document it came from and fails once that document is
// gone. Returns null when nothing matches.
export async function pinElement(locator) {
  if (typeof locator?.elementHandle !== 'function') return locator;
  return locator.elementHandle({ timeout: 1000 }).catch(() => null);
}

export async function optionTexts(element) {
  return element.evaluate((node) => [...(node.options || [])].map((option) => option.textContent || ''));
}

export async function visible(locator) {
  return locator.isVisible().catch(() => false);
}

export async function attr(locator, name) {
  return locator.getAttribute(name).catch(() => null);
}

// Labels a control states for itself (label[for], a wrapping <label>,
// aria-labelledby, aria-label) are kept apart from fallback text (placeholder,
// name, automation IDs, and the text of a wrapper that holds only this control),
// so fallback text can never outrank or tie a real label.
export async function controlLabels(locator) {
  return locator.evaluate((element) => {
    const explicit = [];
    const fallback = [];
    if (element.id) {
      const forLabel = document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
      if (forLabel) explicit.push(forLabel.innerText);
    }
    const parent = element.closest('label');
    if (parent) explicit.push(parent.innerText);
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const node = id && document.getElementById(id);
        if (node) explicit.push(node.innerText);
      }
    }
    const ariaLabel = element.getAttribute('aria-label');
    if (ariaLabel) explicit.push(ariaLabel);
    const placeholder = element.getAttribute('placeholder');
    if (placeholder) fallback.push(placeholder);
    const labelled = explicit.length > 0 || Boolean(placeholder);
    for (const key of ['name', 'data-automation-id', 'data-testid']) {
      const value = element.getAttribute(key);
      if (value) fallback.push(value);
    }
    // Surrounding text names a control only when it has no label of its own, and
    // only from a wrapper that holds this one control: a section or fieldset that
    // holds several controls has a heading (e.g. "Email notifications") that
    // names none of them in particular.
    const controls = 'input:not([type="hidden" i]), textarea, select, [role="combobox"], [contenteditable="true"]';
    // Searched from the parent: a control that carries its own data-automation-id
    // (as Workday controls do) would otherwise match itself and never reach its wrapper.
    const nearby = labelled ? null : element.parentElement?.closest('[data-automation-id], fieldset, section');
    if (nearby) {
      const inside = [...nearby.querySelectorAll(controls)];
      if (nearby.matches(controls)) inside.unshift(nearby);
      if (inside.length === 1 && inside[0] === element) fallback.push((nearby.innerText || '').slice(0, 240));
    }
    const clean = (values) => values.map((value) => String(value || '').trim()).filter(Boolean);
    return { explicit: clean(explicit), fallback: clean(fallback) };
  }).catch(() => ({ explicit: [], fallback: [] }));
}

export async function controlLabel(locator) {
  const { explicit, fallback } = await controlLabels(locator);
  return [...explicit, ...fallback].join(' | ');
}

export async function actionLabel(locator) {
  const text = (await locator.innerText().catch(() => ''))
    || (await attr(locator, 'aria-label'))
    || (await attr(locator, 'value'))
    || (await attr(locator, 'data-automation-id'))
    || '';
  return String(text).trim();
}

export async function visibleControls(page, selector = CONTROL_SELECTOR) {
  const controls = [];
  const locator = page.locator(selector);
  const count = await locator.count();
  for (let index = 0; index < count; index += 1) {
    const item = await pinElement(locator.nth(index));
    if (!item || !(await visible(item))) continue;
    const { explicit, fallback } = await controlLabels(item);
    controls.push({
      locator: item,
      index,
      label: [...explicit, ...fallback].join(' | '),
      explicitLabel: explicit.join(' | '),
      fallbackLabel: fallback.join(' | '),
    });
  }
  return controls;
}

function aliasScore(text, aliases) {
  const value = normalize(text);
  if (!value) return 0;
  return aliases.reduce((best, alias) => {
    const target = normalize(alias);
    if (!target) return best;
    return Math.max(best, value === target ? 2 : value.includes(target) ? 1 : 0);
  }, 0);
}

// A match on an explicit label always outranks a match on fallback text.
export function scoreControl(control, aliases) {
  const explicit = aliasScore(control.explicitLabel ?? control.label, aliases);
  if (explicit) return 10 + explicit;
  return aliasScore(control.fallbackLabel ?? '', aliases);
}

export async function fieldCandidates(page, aliases) {
  const controls = await visibleControls(page);
  return controls
    .map((control) => ({ ...control, score: scoreControl(control, aliases) }))
    .filter(({ score }) => score > 0);
}

export async function bestField(page, aliases) {
  const candidates = await fieldCandidates(page, aliases);
  if (!candidates.length) return { field: null, ambiguous: false };
  const scored = [...candidates].sort((a, b) => b.score - a.score);
  return {
    field: scored[0],
    ambiguous: scored.length > 1 && scored[0].score === scored[1].score,
  };
}

export async function visibleActions(page) {
  const actions = [];
  const locator = page.locator(ACTION_SELECTOR);
  const count = await locator.count();
  for (let index = 0; index < count; index += 1) {
    const item = await pinElement(locator.nth(index));
    if (item && await visible(item)) actions.push({ locator: item, index, label: await actionLabel(item) });
  }
  return actions;
}

export function finalControlLabel(label, type = '') {
  return FINAL_CONTROL_RE.test(`${label} ${type}`) || normalize(type) === 'submit';
}

export async function finalControls(actions) {
  return findFinalControls(actions);
}

// The type a click acts on, read from the browser's own parsing of the element:
// a <button> whose type is missing, empty, whitespace, or unknown ("bogus") is a
// submit button, and <input type="image"> submits its form like type="submit".
// Anything whose type cannot be read is treated as a submitter (fail closed).
export const EFFECTIVE_TYPE_SCRIPT = (element) => {
  const tag = element.tagName;
  const inForm = Boolean(element.form || element.closest('form'));
  const declared = String(element.getAttribute('type') || '').trim().toLowerCase();
  let effective = declared;
  if (tag === 'BUTTON' || tag === 'INPUT') {
    if (typeof element.type !== 'string') return 'submit';
    effective = element.type.toLowerCase();
  }
  if (effective === 'image') return 'submit';
  if (effective === 'submit') {
    // A <button> that only defaults to submit cannot submit outside a form.
    return tag === 'BUTTON' && !inForm && declared !== 'submit' ? '' : 'submit';
  }
  return effective;
};

export async function effectiveType(locator) {
  return locator.evaluate(EFFECTIVE_TYPE_SCRIPT).catch(() => 'submit');
}

export async function findFinalControls(actions) {
  const result = [];
  for (const action of actions) {
    const type = await effectiveType(action.locator);
    if (finalControlLabel(action.label, type || '')) result.push(action);
  }
  return result;
}

export async function pageText(page) {
  return page.locator('body').innerText().catch(() => '');
}

export async function safetyBlockers(page) {
  const body = await pageText(page);
  const blockers = [];
  if (AUTH_RE.test(body)) {
    blockers.push('Authentication, OTP, or CAPTCHA control detected; candidate must take over.');
  }
  const actions = await visibleActions(page);
  const finals = await findFinalControls(actions);
  if (finals.length) {
    blockers.push(`Final-submit control detected and intentionally untouched: ${finals.map(({ label }) => label || 'unnamed control').join(', ')}.`);
  }
  return { blockers, actions, finals };
}

// `action` is the action that was refused, so a refused fill, save or continue is
// reported as that action rather than as an inspection.
export function unsupportedResult(family, url, message = 'URL is outside this adapter family.', action = SAFE_ACTIONS.INSPECT) {
  return createAdapterResult({
    status: ADAPTER_RESULT_STATUSES.UNSUPPORTED,
    action,
    portalFamily: family,
    url,
    blockers: [message],
  });
}

export function blockedResult(family, action, url, blockers, extra = {}) {
  return createAdapterResult({
    status: ADAPTER_RESULT_STATUSES.BLOCKED,
    action,
    portalFamily: family,
    url,
    blockers,
    ...extra,
  });
}

function flattenValues(value, prefix = '', output = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return output;
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (child && typeof child === 'object' && !Array.isArray(child)) flattenValues(child, path, output);
    else output[path] = child;
  }
  return output;
}

export function valuesFrom(context = {}) {
  const values = context.values && typeof context.values === 'object' ? context.values : {};
  const profile = context.profile && typeof context.profile === 'object' ? context.profile : {};
  return flattenValues({ ...profile, ...values });
}

export function valueForAliases(context, aliases) {
  const values = valuesFrom(context);
  for (const alias of aliases) {
    if (Object.prototype.hasOwnProperty.call(values, alias) && values[alias] !== undefined) return values[alias];
  }
  const normalized = Object.entries(values).map(([key, value]) => [normalize(key), value]);
  for (const alias of aliases) {
    const key = normalize(alias);
    const found = normalized.find(([candidate]) => candidate === key || candidate.endsWith(` ${key}`));
    if (found && found[1] !== undefined) return found[1];
  }
  return undefined;
}

export async function uploadResume(candidates, resumePath) {
  if (!resumePath) return { blocker: 'No exact resume artifact was supplied.' };
  if (candidates.length !== 1) {
    return { blocker: candidates.length === 0
      ? 'No unambiguous resume upload control was found.'
      : 'Multiple resume upload controls were found; candidate review is required.' };
  }
  try {
    await candidates[0].locator.setInputFiles(resumePath);
  } catch {
    return { blocker: 'The exact resume artifact could not be uploaded.' };
  }
  return { uploaded: true, label: candidates[0].label || 'resume upload' };
}

export async function fillValue(locator, value) {
  const type = (await attr(locator, 'type')) || '';
  const tag = await locator.evaluate((element) => element.tagName.toLowerCase()).catch(() => '');
  if (type === 'checkbox' || type === 'radio') {
    const yes = value === true || ['yes', 'true', '1'].includes(normalize(value));
    if (yes) await locator.check();
    else if (type === 'checkbox') await locator.uncheck();
    return;
  }
  if (tag === 'select') {
    const options = await optionTexts(locator);
    const wanted = normalize(value);
    const option = options.find((candidate) => normalize(candidate) === wanted)
      || options.find((candidate) => normalize(candidate).includes(wanted));
    if (!option) throw new Error(`no select option matches ${value}`);
    await locator.selectOption({ label: option });
    return;
  }
  await locator.fill(String(value));
}

export function stepMarker(text) {
  const match = String(text || '').match(/\b(?:step|stage|page)\s*\d+(?:\s*(?:of|\/)\s*\d+)?\b/i);
  return match ? match[0] : null;
}

export function resultForFill(family, url, filledFields, missingFields, rawBlockers, step) {
  const blockers = [...new Set(rawBlockers)];
  if (blockers.length || missingFields.length) {
    return blockedResult(family, SAFE_ACTIONS.FILL, url, [
      ...blockers,
      ...missingFields.map((field) => `Required field has no approved value: ${field}.`),
    ], { filledFields, missingFields, step });
  }
  return createAdapterResult({
    status: ADAPTER_RESULT_STATUSES.FILLED,
    action: SAFE_ACTIONS.FILL,
    portalFamily: family,
    url,
    filledFields,
    step,
  });
}

export { ACTION_SELECTOR, CONTROL_SELECTOR };
