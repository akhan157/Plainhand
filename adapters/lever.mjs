// @ts-check

import {
  ADAPTER_RESULT_STATUSES,
  PORTAL_FAMILIES,
  SAFE_ACTIONS,
  assertPortalAdapter,
  createAdapterResult,
} from '../lib/apply-adapter-contract.mjs';
import {
  continuePortalStep,
  fillPortalPage,
  inspectPortalPage,
  savePortalDraft,
} from './_portal-utils.mjs';
import { liveUrl } from '../portal-adapters/_shared.mjs';

/** Lever-hosted application pages, including the EU host. */
const LEVER_HOST_RE = /^jobs(?:\.eu)?\.lever\.co$/i;

export function isLeverUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && LEVER_HOST_RE.test(url.hostname);
  } catch {
    return false;
  }
}

export const LEVER_RESUME_UPLOAD_SELECTORS = Object.freeze([
  'input[type="file"][name="resume"]',
  'input[type="file"][name*="resume" i]',
  'input[type="file"][id*="resume" i]',
  'input[type="file"][name*="cv" i]',
  'input[type="file"][id*="cv" i]',
  'input[type="file"][aria-label*="resume" i]',
  'input[type="file"][aria-label*="cv" i]',
]);

export const LEVER_CONTINUATION_MARKERS = Object.freeze([
  'Continue',
  'Next',
  'Save & Continue',
  'Save and Continue',
]);


// Like the Workday and Ashby adapters, act only on a page that belongs to this
// family. Once the page has navigated, its live URL decides; the caller's url or
// roleUrl is only a fallback for a blank page (about:blank test documents) and can
// never authorize a page that has moved to another host. The same check is
// repeated before every field fill and click (see `allowUrl`).
function outsideFamily(context = {}, action) {
  const url = liveUrl(context);
  if (isLeverUrl(url)) return null;
  return createAdapterResult({
    status: ADAPTER_RESULT_STATUSES.UNSUPPORTED,
    action,
    portalFamily: PORTAL_FAMILIES.LEVER,
    url,
    blockers: ['URL is outside the Lever adapter family.'],
  });
}

function guardedContext(context = {}) {
  return { ...context, allowUrl: (url) => isLeverUrl(url) };
}

const leverAdapter = {
  id: 'lever',
  portalFamily: PORTAL_FAMILIES.LEVER,

  matches(context = {}) {
    const url = typeof context === 'string' ? context : context.url || context.roleUrl || context.page?.url?.();
    return isLeverUrl(url);
  },

  async inspect(context) {
    const outside = outsideFamily(context, SAFE_ACTIONS.INSPECT);
    if (outside) return outside;
    return inspectPortalPage(guardedContext(context), PORTAL_FAMILIES.LEVER);
  },

  async fill(context) {
    const outside = outsideFamily(context, SAFE_ACTIONS.FILL);
    if (outside) return outside;
    return fillPortalPage(guardedContext(context), PORTAL_FAMILIES.LEVER);
  },

  async saveDraft(context) {
    const outside = outsideFamily(context, SAFE_ACTIONS.SAVE_DRAFT);
    if (outside) return outside;
    return savePortalDraft(guardedContext(context), PORTAL_FAMILIES.LEVER);
  },

  async continue(context) {
    const outside = outsideFamily(context, SAFE_ACTIONS.CONTINUE);
    if (outside) return outside;
    return continuePortalStep(guardedContext(context), PORTAL_FAMILIES.LEVER);
  },
};

export default assertPortalAdapter(leverAdapter);
export { leverAdapter };
