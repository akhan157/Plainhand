import { PORTAL_FAMILIES, detectPortalFamily } from '../lib/apply-adapter-contract.mjs';
import greenhouseAdapter from '../adapters/greenhouse.mjs';
import leverAdapter from '../adapters/lever.mjs';
import ashbyAdapter from './ashby.mjs';
import genericAdapter from './generic.mjs';
import workdayAdapter from './workday.mjs';

/** Dedicated adapters run before the explicitly enabled custom fallback. */
export const PORTAL_ADAPTERS = Object.freeze([
  workdayAdapter,
  ashbyAdapter,
  greenhouseAdapter,
  leverAdapter,
  genericAdapter,
]);

/**
 * Resolve a dedicated adapter when one claims the page. The generic adapter is
 * returned for custom configuration and as a blocked fallback for other URLs.
 */
export function detectPortalAdapter(context = {}) {
  // A null or non-object context names no page: every adapter's matches() reads
  // properties off it, so it is treated as an empty context instead of crashing.
  const page = typeof context === 'object' && context ? context : {};
  const explicit = String(page.portalFamily || page.portal || '').trim().toLowerCase();
  if (explicit === PORTAL_FAMILIES.CUSTOM) return genericAdapter;
  return PORTAL_ADAPTERS.find((candidate) => candidate !== genericAdapter && candidate.matches(page))
    || genericAdapter;
}

export function portalFamilyForAdapter(adapter, context = {}) {
  if (adapter === genericAdapter || adapter?.id === genericAdapter.id) return detectPortalFamily(context);
  return adapter?.portalFamily || PORTAL_FAMILIES.UNKNOWN;
}

export {
  ashbyAdapter,
  genericAdapter,
  greenhouseAdapter,
  leverAdapter,
  workdayAdapter,
};
export { detectPortalFamily };
export default PORTAL_ADAPTERS;
