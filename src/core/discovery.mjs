import { postingIdentity, now } from './ids.mjs';
import greenhouse from '../../providers/greenhouse.mjs';
import lever from '../../providers/lever.mjs';
import ashby from '../../providers/ashby.mjs';
import workable from '../../providers/workable.mjs';
import smartrecruiters from '../../providers/smartrecruiters.mjs';
import recruitee from '../../providers/recruitee.mjs';
import workday from '../../providers/workday.mjs';

export const BOARD_PROVIDERS = [greenhouse, lever, ashby, workable, smartrecruiters, recruitee, workday];

const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Word-boundary keyword matching so searching "intern" matches "Mechanical Intern"
 * and NEVER falsely matches "Internal Audit Manager" or "International Sales Lead".
 */
export function matchesTitleFilter(title, filterQuery = '') {
  const q = String(filterQuery ?? '').trim();
  if (!q) return true;
  const text = String(title ?? '');
  const terms = q.split(/[,;]+/).map(t => t.trim()).filter(Boolean);
  return terms.some(term => {
    const words = term.split(/\s+/).filter(Boolean);
    return words.every(w => new RegExp(`(?<![A-Za-z0-9])${escapeRe(w)}(?![A-Za-z0-9])`, 'i').test(text));
  });
}

/**
 * Multi-token comma/OR location matching so "Boston, remote" matches roles in
 * Boston OR Remote (instead of looking for the literal substring "boston, remote").
 */
export function matchesLocationFilter(location, locationQuery = '') {
  const q = String(locationQuery ?? '').trim();
  if (!q) return true;
  const text = String(location ?? '');
  const clauses = q.split(/[,;/|]+|\bor\b/i).map(c => c.trim()).filter(Boolean);
  if (!clauses.length) return true;
  return clauses.some(clause => new RegExp(`(?<![A-Za-z0-9])${escapeRe(clause)}(?![A-Za-z0-9])`, 'i').test(text));
}

export function detectBoardProvider(name, url) {
  return BOARD_PROVIDERS.find(p => {
    try { return Boolean(p.detect({ name, careers_url: url })); } catch { return false; }
  }) || null;
}

/**
 * Honest discovery scan:
 * 1. Retrieves full board list first.
 * 2. Applies accurate word-boundary title + multi-token location filtering BEFORE capping display.
 * 3. Explicitly reports `totalRetrieved`, `matchedCount`, `returnedCount`, `truncated`, and `observedComplete`.
 * 4. NEVER infers "Gone" or "Reposted" from a truncated or incomplete slice!
 */
export async function scanBoardSource({ source, titleFilter = '', locationFilter = '', limit = 200, fetcher = null }) {
  const provider = detectBoardProvider(source.name, source.url);
  if (!provider) {
    throw new Error(`Unsupported board URL for ${source.name}. Use Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee, or Workday.`);
  }
  const rawJobs = await provider.fetch({ name: source.name, careers_url: source.url }, fetcher ? { fetcher } : {});
  const list = Array.isArray(rawJobs) ? rawJobs : [];
  const normalized = list.map(item => ({
    company: item.company || source.name,
    title: String(item.title || '').trim(),
    location: String(item.location || '').trim(),
    url: item.url || '',
    description: item.description || '',
    postingKey: postingIdentity(item.url, item.company || source.name, item.title),
  })).filter(j => j.title && j.url);

  const filtered = normalized.filter(j =>
    matchesTitleFilter(j.title, titleFilter) && matchesLocationFilter(j.location, locationFilter)
  );
  const capped = limit > 0 ? filtered.slice(0, limit) : filtered;
  const truncated = capped.length < filtered.length;
  // A scan is only fully observed for disappearance tracking when unfiltered and not truncated
  const observedComplete = !truncated && !String(titleFilter).trim() && !String(locationFilter).trim();

  return {
    sourceId: source.id,
    checkedAt: now(),
    totalRetrieved: normalized.length,
    matchedCount: filtered.length,
    returnedCount: capped.length,
    truncated,
    observedComplete,
    jobs: capped,
  };
}

/**
 * Updates board lifecycle tracking safely: NEVER marks roles gone/reposted unless
 * `scan.observedComplete === true`.
 */
export function reconcileBoardLifecycle(boardSource, scan) {
  const prevSeen = new Set(boardSource.seenPostingKeys || []);
  const prevGone = new Set(boardSource.gonePostingKeys || []);
  const currentKeys = new Set(scan.jobs.map(j => j.postingKey));

  const newlyAdded = [];
  const reposted = [];
  const gone = [];

  for (const j of scan.jobs) {
    if (!prevSeen.has(j.postingKey)) {
      newlyAdded.push(j.postingKey);
    } else if (prevGone.has(j.postingKey)) {
      reposted.push(j.postingKey);
      prevGone.delete(j.postingKey);
    }
    prevSeen.add(j.postingKey);
  }

  if (scan.observedComplete) {
    for (const key of prevSeen) {
      if (!currentKeys.has(key) && !prevGone.has(key)) {
        gone.push(key);
        prevGone.add(key);
      }
    }
  }

  boardSource.lastCheckedAt = scan.checkedAt;
  boardSource.lastObservedComplete = scan.observedComplete;
  boardSource.seenPostingKeys = [...prevSeen];
  boardSource.gonePostingKeys = [...prevGone];

  return { newlyAdded, reposted, gone, observedComplete: scan.observedComplete };
}
