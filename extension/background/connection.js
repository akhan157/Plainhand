// The connection to the Plainhand app on this computer.
//
// Connecting: the extension asks the app for a request and shows the six-digit code it
// gets back. The candidate allows it inside the app, where the same code is on screen, so
// no web page has a part in the decision. The extension then proves with a verifier only
// it knows that it is the one that asked, and receives a key for this browser. The key is
// sent only to the app, on 127.0.0.1.
const PORTS = Array.from({ length: 10 }, (_, i) => 3210 + i);
const POLL_MS = 1500;
export const API = 2;
export const NOT_RUNNING = 'Plainhand is not open on this computer. Open it, then try again.';
export const NOT_CONNECTED = 'Connect Plainhand first.';

const base64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha256 = data => crypto.subtle.digest('SHA-256', data);
export const hex = async bytes => [...new Uint8Array(await sha256(bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
const saved = async (...keys) => (await chrome.storage.local.get(keys)) || {};
const pendingPair = async () => (await chrome.storage.session.get(['pending'])).pending || null;

async function request(site, path, { token, body, ...options } = {}) {
  return fetch(`${site}/api/extension/${path}`, { method: body ? 'POST' : 'GET', ...options, ...(body ? { body: JSON.stringify(body) } : {}), headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) } });
}
async function health(site) {
  try {
    const response = await request(site, 'health', { signal: AbortSignal.timeout(1500) }), data = await response.json();
    // An older Plainhand answers here too, but does not speak this version.
    return response.ok && data.app === 'plainhand' && data.api === API ? { site, version: data.version } : null;
  } catch { return null; }
}
// The app takes the first free port of ten. The last one that worked is tried first.
export async function findApp() {
  const { site } = await saved('site');
  const last = site && await health(site);
  if (last) return last;
  return (await Promise.all(PORTS.map(port => health(`http://127.0.0.1:${port}`)))).find(Boolean) || null;
}

export async function startPairing() {
  const app = await findApp();
  if (!app) throw new Error(NOT_RUNNING);
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const response = await request(app.site, 'pair/start', { body: { challenge: base64url(await sha256(new TextEncoder().encode(verifier))) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.requestId) throw new Error(data.error || 'Plainhand could not start connecting. Try again.');
  await chrome.storage.session.set({ pending: { site: app.site, requestId: data.requestId, verifier, code: data.code, until: Date.now() + data.expiresIn * 1000 }, problem: null });
  return { code: data.code };
}
async function claim() {
  const pending = await pendingPair();
  if (!pending) return 'none';
  if (Date.now() > pending.until) throw new Error('That request expired. Press Connect again.');
  let response;
  try { response = await request(pending.site, 'pair/claim', { body: { requestId: pending.requestId, verifier: pending.verifier } }); } catch { throw new Error(NOT_RUNNING); }
  if (response.status === 202) return 'waiting';
  const data = await response.json().catch(() => ({}));
  // Cancelled while the answer was on its way: the candidate's choice wins.
  if ((await pendingPair())?.requestId !== pending.requestId) return 'none';
  if (!response.ok || !data.token) throw new Error(data.error || 'Plainhand could not finish connecting. Try again.');
  await chrome.storage.local.set({ site: pending.site, token: data.token });
  await chrome.storage.session.set({ pending: null });
  return 'connected';
}
let waiting = null;
// Runs in the worker, so it goes on while the candidate is in the app and the popup is closed.
export function waitForApproval(pollMs = POLL_MS) {
  waiting ??= (async () => {
    try {
      for (;;) {
        const state = await claim();
        if (state !== 'waiting') return state;
        await new Promise(resolve => setTimeout(resolve, pollMs));
      }
    } catch (error) {
      await chrome.storage.session.set({ pending: null, problem: error.message });
      return 'failed';
    } finally { waiting = null; }
  })();
  return waiting;
}
export const cancelPairing = () => chrome.storage.session.set({ pending: null, problem: null });

export async function connection() {
  const { token } = await saved('token'), { pending, problem } = await chrome.storage.session.get(['pending', 'problem']);
  return { connected: Boolean(token), code: pending?.code || null, problem: problem || null };
}
export async function disconnect() {
  const { site, token } = await saved('site', 'token');
  // Best effort: with the app closed, the key is still forgotten here.
  if (site && token) await request(site, 'disconnect', { token, method: 'POST' }).catch(() => {});
  await chrome.storage.local.set({ token: null });
}

// One call to the app. A key it no longer accepts is forgotten, and its own reason shown.
export async function api(path, body) {
  const { site, token } = await saved('site', 'token');
  if (!token) throw new Error(NOT_CONNECTED);
  let response = null;
  // The app may have come back on another port. The key goes only to a Plainhand that answers as one.
  const app = await findApp();
  if (!app) throw new Error(NOT_RUNNING);
  if (app.site !== site) await chrome.storage.local.set({ site: app.site });
  try { response = await request(app.site, path, { token, body }); } catch { throw new Error(NOT_RUNNING); }
  if (response.ok) return response;
  const { error } = await response.json().catch(() => ({}));
  if (response.status === 401) await chrome.storage.local.set({ token: null });
  throw new Error(error || `Plainhand could not do that (${response.status}).`);
}
export const ask = async (path, body) => (await api(path, body)).json();
