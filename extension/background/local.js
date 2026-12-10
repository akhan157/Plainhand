// Plainhand extension ↔ Plainhand on this computer (plainhand/local-extension.mjs).
//
// "Connect to local Plainhand" asks local Plainhand for a connection request, opens its
// one-click approval page in a tab, and waits for the person to click Connect there.
// The extension then claims a pairing key with a verifier only it knows (so another
// extension that sees the request cannot take the key) and keeps it in extension
// storage, sent as `Authorization: Bearer` to local Plainhand only.
export const DEFAULT_LOCAL = 'http://127.0.0.1:3210';
const POLL_MS = 1500;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export const NOT_RUNNING = 'Plainhand is not running on this computer. Start Plainhand first, then click Connect.';

const base64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha256 = text => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));

// "3211", "localhost:3211", "http://127.0.0.1:3211/" → http://127.0.0.1:3211. Local
// Plainhand answers only on 127.0.0.1, so localhost is rewritten to it. Anything that is
// not this computer is refused: a self-hosted website uses the sign-in flow instead.
export function normalizeLocal(input) {
  let text = String(input ?? '').trim();
  if (!text) return DEFAULT_LOCAL;
  if (/^\d{1,5}$/.test(text)) text = `http://127.0.0.1:${text}`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  let url;
  try { url = new URL(text); } catch { throw new Error('Enter a local address like http://127.0.0.1:3210, or just the port number.'); }
  if (url.protocol !== 'http:' || !LOCAL_HOSTS.has(url.hostname)) throw new Error('Local Plainhand runs on this computer: use an address like http://127.0.0.1:3210. For a website you host, use "Or connect your self-hosted website".');
  const port = Number(url.port || 80);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Choose a port between 1 and 65535.');
  return `http://127.0.0.1:${port}`;
}

async function localFetch(site, path, options = {}) {
  try { return await fetch(site + path, { ...options, headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } }); }
  catch { throw new Error(NOT_RUNNING); }
}

// Is Plainhand running at this address? { running, version, connected }.
export async function localHealth(address, token) {
  const site = normalizeLocal(address);
  try {
    const response = await localFetch(site, '/api/extension/health', token ? { headers: { Authorization: `Bearer ${token}` } } : {});
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.app !== 'plainhand') return { site, running: false };
    return { site, running: true, version: data.version || null, connected: data.connected === true };
  } catch { return { site, running: false }; }
}

// Step 1, from a popup click: ask for a request and open the approval page.
export async function startLocalPairing(address) {
  const site = normalizeLocal(address);
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await sha256(verifier));
  const response = await localFetch(site, '/api/extension/pair/start', { method: 'POST', body: JSON.stringify({ challenge }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.requestId) throw new Error(data.error || 'This address did not answer like Plainhand. Check the port and try again.');
  const pendingPair = { site, requestId: data.requestId, verifier, connectUrl: site + data.connectUrl, expiresAt: Date.now() + (Number(data.expiresIn) || 600) * 1000 };
  await chrome.storage.local.set({ pendingPair, localSite: site });
  await chrome.tabs.create({ url: pendingPair.connectUrl });
  return pendingPair;
}

// Step 2: one claim. 'connected', 'waiting', or throws (expired, declined, stopped).
export async function claimLocalPairing() {
  const { pendingPair } = await chrome.storage.local.get(['pendingPair']);
  if (!pendingPair) return 'none';
  if (Date.now() > pendingPair.expiresAt) {
    await chrome.storage.local.set({ pendingPair: null });
    throw new Error('The connection request expired. Click Connect to local Plainhand again.');
  }
  const response = await localFetch(pendingPair.site, '/api/extension/pair/claim', { method: 'POST', body: JSON.stringify({ requestId: pendingPair.requestId, verifier: pendingPair.verifier }) });
  if (response.status === 202) return 'waiting';
  const data = await response.json().catch(() => ({}));
  // Read storage again: a Cancel in the popup while the claim was in flight wins.
  const { pendingPair: current } = await chrome.storage.local.get(['pendingPair']);
  if (current?.requestId !== pendingPair.requestId) return 'none';
  if (!response.ok || typeof data.token !== 'string' || !data.token) {
    await chrome.storage.local.set({ pendingPair: null });
    throw new Error(data.error || 'Plainhand could not finish connecting. Try again.');
  }
  await chrome.storage.local.set({
    connection: 'local', site: pendingPair.site, localSite: pendingPair.site,
    token: data.token, refreshToken: null, tokenExpiresAt: null, pendingPair: null, pairError: null,
  });
  return 'connected';
}

// Keeps claiming while the approval page is open. The service worker runs this after
// the popup closes; every fetch and storage call keeps the worker awake.
let waiting = null;
export function waitForLocalApproval({ pollMs = POLL_MS } = {}) {
  waiting ??= (async () => {
    try {
      for (;;) {
        const state = await claimLocalPairing();
        if (state !== 'waiting') return state;
        await new Promise(resolve => setTimeout(resolve, pollMs));
      }
    } catch (error) {
      await chrome.storage.local.set({ pairError: String(error?.message || error) });
      return 'failed';
    } finally { waiting = null; }
  })();
  return waiting;
}

export async function cancelLocalPairing() {
  await chrome.storage.local.set({ pendingPair: null, pairError: null });
}

// Forget this browser in local Plainhand (best effort) and here.
export async function disconnectLocal() {
  const { site, token } = await chrome.storage.local.get(['site', 'token']);
  if (site && token) {
    try { await fetch(`${site}/api/extension/disconnect`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }); }
    catch { /* Plainhand is stopped: the key is still forgotten here */ }
  }
  await chrome.storage.local.set({ token: null, refreshToken: null, tokenExpiresAt: null, connection: null });
}
