// Reads one followed company and says exactly how much of it was read.
import { boardContext, boardProvider, boardUrl } from './boards.mjs';
import { careersPageJobs } from './careers-page.mjs';
import { locationMatches, searchTerms, titleMatches } from './match.mjs';
import { postingIdentity } from './identity.mjs';

export const SHOWN = 200;

async function readAll(source, titles, options) {
  const url = boardUrl(source.url);
  const provider = url && boardProvider(source.name, url);
  if (!provider) return careersPageJobs(source, { fetcher: options.fetcher, discoverBoard: board => readAll({ ...source, url: board }, titles, options) });
  const limits = [];
  const jobs = await provider.fetch({ name: source.name, careers_url: url }, boardContext({ ...options, terms: provider.searchable ? searchTerms(titles) : [], limits }));
  return { jobs, limits };
}

// { jobs, read, matched, limits, complete, postingIds }. `complete` is true only when the
// whole board was read; `matched` counts every match even when fewer are returned.
export async function discover(source, { titles = '', locations = '', limit = SHOWN, ...options } = {}) {
  const { jobs: all, limits } = await readAll(source, titles, options);
  const seen = new Set(), found = [];
  for (const job of all) {
    if (!job?.url || !job.title) continue;
    const identity = postingIdentity(job);
    if (seen.has(identity.postingId)) continue;
    seen.add(identity.postingId);
    if (!titleMatches(job.title, titles)) continue;
    const place = locationMatches(job.location, locations);
    if (place.match) found.push({ ...job, ...identity, locationUnknown: place.unknown });
  }
  const complete = !limits.length;
  const shown = found.slice(0, limit);
  const notes = [...limits];
  if (found.length > shown.length) notes.push({ kind: 'shown', message: `Showing ${shown.length} of ${found.length} matching roles. Narrow the titles or places to see the rest.` });
  return { jobs: shown, read: seen.size, matched: found.length, limits: notes, complete, postingIds: [...seen] };
}

// What changed since the last look. "Gone" and "reposted" are claims about the whole
// board, so they are made only when both looks read the whole board.
export function compareLooks(previous, current) {
  if (!previous?.complete || !current?.complete) return { comparable: false, gone: [], added: [], reason: 'Plainhand did not read the whole board both times, so it cannot say which roles closed.' };
  const before = new Set(previous.postingIds), now = new Set(current.postingIds);
  return { comparable: true, gone: [...before].filter(id => !now.has(id)), added: [...now].filter(id => !before.has(id)) };
}
// The listing state of one saved role, given its board's two latest looks.
export function listingState(job, previous, current) {
  if (!current?.complete) return 'unknown';
  if (current.postingIds.includes(job.postingId)) return 'open';
  return previous?.complete && previous.postingIds.includes(job.postingId) ? 'closed' : 'unknown';
}
