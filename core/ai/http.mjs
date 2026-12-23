// Shared plumbing for the direct API connections: one request, plain error sentences,
// and nothing secret in any message.
import { UserError } from '../workspace.mjs';

export const TIMEOUT = 8 * 60 * 1000;
export function explainStatus(name, status, detail = '') {
  const text = String(detail).toLowerCase();
  if (status === 401 || status === 403 || /api key not valid|invalid.*api.?key/.test(text)) return new UserError(`${name} did not accept this API key. Check it in Settings, or paste a new one.`, { status: 502, code: 'key' });
  if (/credit|billing|insufficient_quota|quota/.test(text)) return new UserError(`Your ${name} account has no credit left for this. Check billing on ${name}'s website, then try again.`, { status: 502, code: 'credit' });
  if (status === 404 || /model.*(?:not found|does not exist|not exist)/.test(text)) return new UserError(`Your ${name} account cannot use the chosen model. Pick another one in Settings.`, { status: 502, code: 'model' });
  if (/retention/.test(text)) return new UserError(`${name} does not offer this model to accounts with zero data retention. Pick another model in Settings.`, { status: 502, code: 'model' });
  if (status === 429) return new UserError(`${name} is asking Plainhand to slow down. Your work is saved. Try again in a few minutes.`, { status: 502, code: 'rate' });
  if (status >= 500) return new UserError(`${name} is busy right now. Your work is saved. Try again in a few minutes.`, { status: 502, code: 'busy' });
  return new UserError(`${name} did not accept this request. Try again, or pick another model in Settings.`, { status: 502, code: 'rejected' });
}
export async function request(name, fetchImpl, url, { signal, timeout = TIMEOUT, ...init }) {
  const cap = AbortSignal.timeout(timeout), joined = signal ? AbortSignal.any([signal, cap]) : cap;
  let response;
  try { response = await fetchImpl(url, { ...init, redirect: 'error', signal: joined }); }
  catch (error) { throw stopped(name, error, signal); }
  if (response.ok) return response;
  let detail = '';
  try { detail = (await response.text()).slice(0, 4000); } catch { /* the status is enough */ }
  throw explainStatus(name, response.status, detail);
}
export function stopped(name, error, signal) {
  if (error instanceof UserError) return error;
  if (signal?.aborted) return new UserError('Stopped. Nothing was changed.', { status: 499, code: 'stopped' });
  if (error?.name === 'TimeoutError') return new UserError(`${name} took too long to answer. Your work is saved. Try again.`, { status: 504, code: 'timeout' });
  return new UserError(`Plainhand could not reach ${name}. Check your internet connection, then try again.`, { status: 502, code: 'network' });
}
