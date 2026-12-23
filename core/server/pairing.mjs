// The browser extension's side of LOCAL Plainhand: the same /api/extension/* routes the
// self-hosted website serves (plainhand/cloud/extension-api.mjs), plus a one-click pairing
// flow, so the extension works with Plainhand on this computer and nobody has to host
// anything.
//
//   GET  /api/extension/health        is Plainhand running here? (no secrets)
//   POST /api/extension/pair/start    { challenge }            → { requestId, connectUrl }
//   POST /api/extension/pair/claim    { requestId, verifier }  → 202 waiting | 200 { token }
//   POST /api/extension/disconnect    (bearer)                 → forgets this browser
//   ...  /api/extension/{match,plan,file,save-job,submitted}   (bearer) → extension-api.mjs
//
//   GET  /extension-connect?request=  the approval page the extension opens in a tab
//   GET  /api/extension-pairing       connected browsers and one pending request  (UI session)
//   POST /api/extension-pairing/{approve,deny,revoke}                                (UI session)
//
// Who can call what:
// - /api/extension/* answers only a browser extension (Origin chrome-extension:// or
//   moz-extension://) or a caller that is not a web page at all. A web page's request
//   carries its own http(s) Origin, or Sec-Fetch-Site, and is refused before anything
//   is read; CORS headers are only ever sent to extension origins, never `*`.
// - Every route that touches the workspace needs a per-browser pairing token, sent as
//   `Authorization: Bearer`. Only its SHA-256 is stored (data/plainhand/extension-pairing.json),
//   bound to the extension origin it was issued to; Settings can revoke it. A token
//   expires after TOKEN_DAYS, and the extension then asks the person to connect again.
// - Every change to the pairing file (claim, revoke, disconnect, the lastUsedAt note)
//   runs one at a time and re-reads the file first, so two browsers connecting at once
//   both stay connected and a revoked browser can never be written back. Every bearer
//   check also confirms the browser inside that lock, so a request that was in flight
//   when its browser was revoked is refused. Once a request's body has arrived, and
//   right before it reads a file or the workspace, the browser is confirmed again
//   (isStillAuthorized), so a revoke that lands while a slow body streams in still wins.
// - While Plainhand updates itself (isUpdateFrozen), authenticated reads still work but
//   write nothing, and every other extension request gets 409 UPDATE_IN_PROGRESS. That is
//   checked again after the body arrives and inside the pairing lock, so an update that
//   starts mid-request still writes nothing (pairing approve/decline and claim included).
//   Revoke and disconnect are the exception: they only take access away, so they work
//   during an update too, one at a time in the same lock.
// - The approval page shows the requesting extension's ID and says plainly when it is
//   not a published Plainhand build (PLAINHAND_KNOWN_EXTENSION_IDS lists the published
//   IDs, comma separated).
// - A token is issued only after the person clicks Connect on the approval page, which
//   is served by Plainhand itself and needs the UI session token. The extension proves it
//   is the one that started the request with a PKCE-style verifier, so a second
//   extension that sees the request id cannot claim the token.
//
// Nothing here fills or submits a form: the extension fills, the candidate submits.
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { handleExtensionApi, extensionCors, EXTENSION_PREFIX } from './cloud/extension-api.mjs';

export const PAIRING_FILE = 'data/plainhand/extension-pairing.json';
export const CONNECT_PATH = '/extension-connect';
const UI_PREFIX = '/api/extension-pairing';
const EXTENSION_ORIGIN = /^(chrome-extension|moz-extension):\/\/([a-z0-9-]{1,64})$/i;
const PENDING_MS = 10 * 60_000;
const MAX_PENDING = 20;
const MAX_CLIENTS = 20;
const TOUCH_MS = 60 * 60_000;
export const TOKEN_DAYS = 90;
const TOKEN_MS = TOKEN_DAYS * 24 * 60 * 60_000;
const SMALL = 4096;
export const EXPIRED = `This browser's connection to Plainhand is more than ${TOKEN_DAYS} days old, so it stopped working to keep your workspace safe. Click Connect to local Plainhand in the extension to connect again.`;
const UNKNOWN = 'Plainhand on this computer does not know this browser yet. Click Connect to local Plainhand in the extension.';

// Published Plainhand extension IDs (Chrome Web Store, Firefox add-ons).
// Override with PLAINHAND_KNOWN_EXTENSION_IDS (set to '' to trust none).
export const PUBLISHED_EXTENSION_IDS = 'kafecnhjgmknlkcjebangjmbldhokpab';
export function knownExtensionIds(value = process.env.PLAINHAND_KNOWN_EXTENSION_IDS ?? PUBLISHED_EXTENSION_IDS) {
  return new Set(String(value || '').split(/[\s,]+/).map(id => id.trim().toLowerCase()).filter(id => /^[a-z0-9-]{1,64}$/.test(id)));
}

const sha = value => createHash('sha256').update(String(value)).digest('base64url');
const sameSecret = (a, b) => {
  const left = Buffer.from(String(a)), right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
};
const browserName = origin => origin.startsWith('moz-extension:') ? 'Firefox' : 'Chrome or Edge';

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

async function readJson(req, limit = SMALL) {
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > limit) throw Object.assign(new Error('That request is too large.'), { status: 413 }); }
  try {
    const value = JSON.parse(text || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw Object.assign(new Error('The request was not valid JSON.'), { status: 400 });
}

// The caller of an /api/extension/ route: an extension origin, or nothing that looks like
// a web page. Returns the extension origin (or null for a non-browser caller), or false.
export function extensionCaller(headers = {}) {
  const origin = headers.origin;
  if (origin) return EXTENSION_ORIGIN.test(origin) ? origin.toLowerCase() : false;
  // No Origin: a browser still says where a request came from. Any web page context
  // (another site, or Plainhand's own pages) is refused; only 'none' (typed, extension,
  // or a non-browser client) passes.
  const site = headers['sec-fetch-site'];
  if (site && site !== 'none') return false;
  return null;
}

export function createLocalExtension({ workspace, registry, sessionToken, version = 'unknown', webRoot, knownIds = knownExtensionIds(), isUpdateFrozen = () => false } = {}) {
  const pending = new Map();
  const lastTouch = new Map();
  const known = knownIds instanceof Set ? knownIds : knownExtensionIds(knownIds);
  const verified = extensionId => known.has(String(extensionId).toLowerCase());

  // One pairing-file change at a time, in arrival order. Each change re-reads the file
  // inside the lock, so it always builds on the latest list.
  let queue = Promise.resolve();
  const exclusive = fn => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };

  async function loadClients() {
    try {
      const data = JSON.parse(await workspace.read(PAIRING_FILE) || '{}');
      return Array.isArray(data.clients) ? data.clients.filter(c => c && typeof c.tokenHash === 'string') : [];
    } catch { return []; }
  }
  const pairingJson = clients => JSON.stringify({ version: 1, clients }, null, 2) + '\n';
  const saveClients = clients => workspace.write(PAIRING_FILE, pairingJson(clients));
  // Revoking and disconnecting only take access away, so they go through even while
  // Plainhand updates itself: a browser the person wants gone must never stay connected
  // because an update is stuck. They write the pairing file straight to storage, past the
  // workspace's update freeze (as the server's local-api.json note does), and still one
  // change at a time inside exclusive.
  const dropClients = clients => workspace.storage?.write
    ? workspace.storage.write(PAIRING_FILE, Buffer.from(pairingJson(clients), 'utf8'))
    : workspace.write(PAIRING_FILE, pairingJson(clients));

  const expiresAt = client => {
    const at = Date.parse(client.expiresAt || '') || (Date.parse(client.createdAt || '') + TOKEN_MS);
    return Number.isFinite(at) ? at : 0;
  };

  // Confirms the browser is still connected and notes when it was last used, at most
  // hourly per browser. It always runs inside the lock, after any revoke or disconnect
  // already queued, and re-reads the list there, so a browser revoked while its request
  // was in flight is seen as revoked. It changes only that browser's lastUsedAt, never
  // while Plainhand is updating (nothing is written during an update).
  // Returns 'revoked', 'frozen', 'throttled' or 'updated'.
  function touchLastUsed(clientId, tokenHash) {
    return exclusive(async () => {
      const clients = await loadClients();
      const client = clients.find(c => c.id === clientId && sameSecret(c.tokenHash, tokenHash));
      if (!client) return 'revoked';
      if (isUpdateFrozen()) return 'frozen';
      const now = Date.now();
      if (now - (lastTouch.get(clientId) || 0) < TOUCH_MS) return 'throttled';
      client.lastUsedAt = new Date(now).toISOString();
      try { await saveClients(clients); } catch { return 'throttled'; }
      lastTouch.set(clientId, now);
      return 'updated';
    }).catch(() => 'revoked');
  }

  // The paired browser this bearer token belongs to: { client }, { expired: true }, or
  // {} when the token is unknown. The token works only from the extension origin it was
  // issued to (or from a caller with no Origin at all).
  async function authorize(req, origin) {
    const match = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(req.headers?.authorization || '');
    if (!match) return {};
    const hash = sha(match[1]);
    const client = (await loadClients()).find(c => sameSecret(c.tokenHash, hash));
    if (!client || (origin && client.origin !== origin)) return {};
    if (Date.now() >= expiresAt(client)) return { expired: true };
    // Revoked between the read above and now: never the stale client.
    if (await touchLastUsed(client.id, client.tokenHash) === 'revoked') return {};
    return { client };
  }

  // Still connected, from the origin it was issued to, and not expired: read inside the
  // lock, so a revoke or disconnect queued while this request's body was arriving wins.
  function isStillAuthorized(clientId, origin) {
    return exclusive(async () => {
      const client = (await loadClients()).find(c => c.id === clientId);
      return Boolean(client && (!origin || client.origin === origin) && Date.now() < expiresAt(client));
    }).catch(() => false);
  }
  const writes = method => !['GET', 'HEAD', 'OPTIONS'].includes(method);
  const UPDATING = { error: 'Plainhand is updating right now. Wait a moment and try again.', code: 'UPDATE_IN_PROGRESS' };

  function prune() {
    const now = Date.now();
    for (const [id, request] of pending) if (request.expiresAt <= now) pending.delete(id);
  }

  async function extensionRoute(req, res, url) {
    const origin = extensionCaller(req.headers);
    if (origin === false) { send(res, 403, { error: 'Only the Plainhand browser extension can use this.' }); return true; }
    if (origin) extensionCors(req, res);
    if (req.method === 'OPTIONS') { res.statusCode = origin ? 204 : 403; res.end(); return true; }
    const route = url.pathname.slice(EXTENSION_PREFIX.length);
    // While Plainhand updates itself nothing may be written. Answered here, with the
    // extension's CORS headers already set, so the extension can read why and say so.
    // Disconnecting only removes this browser's access, so it is never held back.
    if (!['GET', 'HEAD'].includes(req.method) && route !== 'disconnect' && isUpdateFrozen()) {
      send(res, 409, UPDATING);
      return true;
    }
    try {
      if (route === 'health' || route === 'ping') {
        if (req.method !== 'GET') return send(res, 405, { error: 'Use GET.' }), true;
        const { client, expired } = await authorize(req, origin);
        send(res, 200, { ok: true, app: 'plainhand', kind: 'local', version, connected: Boolean(client), ...(expired ? { expired: true, error: EXPIRED } : {}) });
        return true;
      }
      if (route === 'pair/start') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' }), true;
        if (!origin) return send(res, 403, { error: 'Only the Plainhand browser extension can connect.' }), true;
        const input = await readJson(req);
        if (typeof input.challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.challenge)) return send(res, 400, { error: 'The connection request was not readable. Update the extension and try again.' }), true;
        prune();
        if (pending.size >= MAX_PENDING) return send(res, 429, { error: 'Too many connection requests. Wait a few minutes and try again.' }), true;
        const requestId = randomBytes(18).toString('base64url');
        pending.set(requestId, { id: requestId, origin, challenge: input.challenge, status: 'pending', createdAt: Date.now(), expiresAt: Date.now() + PENDING_MS });
        send(res, 201, { requestId, connectUrl: `${CONNECT_PATH}?request=${requestId}`, expiresIn: PENDING_MS / 1000 });
        return true;
      }
      if (route === 'pair/claim') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' }), true;
        const input = await readJson(req);
        // An update that started while the body was arriving: nothing is issued or written.
        if (isUpdateFrozen()) return send(res, 409, UPDATING), true;
        prune();
        const request = typeof input.requestId === 'string' ? pending.get(input.requestId) : null;
        if (!request) return send(res, 410, { error: 'That connection request expired. Click Connect to local Plainhand again.' }), true;
        if (request.origin !== origin || typeof input.verifier !== 'string' || !sameSecret(sha(input.verifier), request.challenge)) return send(res, 403, { error: 'This connection request belongs to another browser.' }), true;
        if (request.status === 'denied') { pending.delete(request.id); return send(res, 403, { error: 'The connection was declined in Plainhand.' }), true; }
        if (request.status !== 'approved') return send(res, 202, { status: 'waiting' }), true;
        pending.delete(request.id);
        const token = randomBytes(32).toString('base64url');
        const now = Date.now();
        const extensionId = EXTENSION_ORIGIN.exec(request.origin)[2];
        const saved = await exclusive(async () => {
          if (isUpdateFrozen()) return false;
          const clients = (await loadClients()).filter(c => c.origin !== request.origin).slice(-(MAX_CLIENTS - 1));
          clients.push({ id: randomBytes(8).toString('hex'), origin: request.origin, extensionId, browser: browserName(request.origin), verified: verified(extensionId), tokenHash: sha(token), createdAt: new Date(now).toISOString(), lastUsedAt: new Date(now).toISOString(), expiresAt: new Date(now + TOKEN_MS).toISOString() });
          await saveClients(clients);
          return true;
        });
        if (!saved) { pending.set(request.id, request); return send(res, 409, UPDATING), true; }
        send(res, 200, { status: 'connected', token, kind: 'local', version, expiresAt: new Date(now + TOKEN_MS).toISOString() });
        return true;
      }
      const { client, expired } = await authorize(req, origin);
      if (!client) return send(res, 401, { error: expired ? EXPIRED : UNKNOWN, ...(expired ? { expired: true } : {}) }), true;
      if (route === 'disconnect') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' }), true;
        await exclusive(async () => {
          const clients = await loadClients();
          const keep = clients.filter(c => c.id !== client.id);
          if (keep.length !== clients.length) await dropClients(keep);
        });
        send(res, 200, { ok: true });
        return true;
      }
      // Re-checked once the body has arrived and right before the read or write: a browser
      // revoked, or an update started, while a slow body streamed in gets nothing.
      const guard = async (route, method) => {
        if (!await isStillAuthorized(client.id, origin)) return { status: 401, body: { error: UNKNOWN } };
        if (writes(method) && isUpdateFrozen()) return { status: 409, body: UPDATING };
        return null;
      };
      return handleExtensionApi(req, res, { userId: 'local', workspace, registry, guard });
    } catch (error) {
      if (error?.code === 'UPDATE_IN_PROGRESS') { send(res, 409, UPDATING); return true; }
      send(res, error.status || 400, { error: error.status ? error.message : 'Something went wrong in Plainhand. Try again.' });
      return true;
    }
  }

  // Requests from Plainhand's own pages: same origin and the UI session token, exactly
  // as plainhand-server.mjs checks its other /api/ routes.
  function sameOriginUi(req) {
    const host = req.headers.host;
    if (req.headers.origin && req.headers.origin !== `http://${host}`) return false;
    if (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return false;
    return sameSecret(req.headers['x-plainhand-token'] || '', sessionToken);
  }

  const publicClient = client => ({
    id: client.id, browser: client.browser, extensionId: client.extensionId, verified: verified(client.extensionId),
    createdAt: client.createdAt, lastUsedAt: client.lastUsedAt, expiresAt: new Date(expiresAt(client)).toISOString(),
  });
  const publicRequest = request => {
    if (!request) return request;
    const extensionId = EXTENSION_ORIGIN.exec(request.origin)[2];
    return { id: request.id, browser: browserName(request.origin), extensionId, verified: verified(extensionId), status: request.status, expiresAt: new Date(request.expiresAt).toISOString() };
  };

  async function uiRoute(req, res, url) {
    if (!sameOriginUi(req)) { send(res, 403, { error: 'Your session expired. Reload Plainhand.' }); return true; }
    const route = url.pathname.slice(UI_PREFIX.length);
    try {
      prune();
      if (req.method === 'GET' && route === '') {
        const request = pending.get(url.searchParams.get('request') || '') || null;
        send(res, 200, { clients: (await loadClients()).map(publicClient), request: publicRequest(request) });
        return true;
      }
      if (req.method !== 'POST' || !/^application\/json\b/.test(req.headers['content-type'] || '')) { send(res, 415, { error: 'Send application/json.' }); return true; }
      const input = await readJson(req);
      // Approve and decline decide who may reach the workspace: never while Plainhand
      // updates, including an update that started while the body arrived. Revoke only
      // takes access away, so it always goes through.
      if (route === '/approve' || route === '/deny') {
        if (isUpdateFrozen()) { send(res, 409, UPDATING); return true; }
        const request = pending.get(input.requestId);
        if (!request || request.status !== 'pending') { send(res, 410, { error: 'That connection request expired. Click Connect to local Plainhand in the extension again.' }); return true; }
        request.status = route === '/approve' ? 'approved' : 'denied';
        send(res, 200, { request: publicRequest(request) });
        return true;
      }
      if (route === '/revoke') {
        const result = await exclusive(async () => {
          const clients = await loadClients();
          const keep = input.all === true ? [] : clients.filter(c => c.id !== input.clientId);
          if (keep.length === clients.length && input.all !== true) return null;
          await dropClients(keep);
          return { keep, removed: clients.length - keep.length };
        });
        if (!result) { send(res, 404, { error: 'That browser is not connected.' }); return true; }
        send(res, 200, { clients: result.keep.map(publicClient), removed: result.removed });
        return true;
      }
      send(res, 404, { error: 'Not found.' });
    } catch (error) {
      if (error?.code === 'UPDATE_IN_PROGRESS') send(res, 409, UPDATING);
      else send(res, error.status || 400, { error: error.message });
    }
    return true;
  }

  async function connectPage(req, res) {
    // A top-level page only: never fetched by script, never framed (X-Frame-Options DENY).
    if (req.method !== 'GET' || (req.headers['sec-fetch-mode'] && req.headers['sec-fetch-mode'] !== 'navigate')) { send(res, 404, { error: 'Not found.' }); return true; }
    const html = (await readFile(path.join(webRoot, 'extension-connect.html'), 'utf8')).replace('__SESSION_TOKEN__', sessionToken);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(html);
    return true;
  }

  // Returns true when it served the request. Mount after the Host check and before the
  // same-origin check: extension requests carry the extension's own Origin.
  async function handle(req, res, url) {
    if (url.pathname.startsWith(EXTENSION_PREFIX)) return extensionRoute(req, res, url);
    if (url.pathname === UI_PREFIX || url.pathname.startsWith(UI_PREFIX + '/')) return uiRoute(req, res, url);
    if (url.pathname === CONNECT_PATH) return connectPage(req, res);
    return false;
  }

  return { handle, pending, loadClients, exclusive };
}
