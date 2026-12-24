// Connecting a browser to Plainhand on this computer.
//
//   POST /api/extension/pair/start   { challenge }           -> { requestId, code }
//   POST /api/extension/pair/claim   { requestId, verifier } -> 202 waiting | 200 { token }
//
// The extension shows a six-digit code. The candidate sees the same code inside the
// Plainhand app and approves it there, so no web page is ever part of the decision. The
// extension then proves with its PKCE verifier that it is the one that asked. Only the
// token's hash is stored, bound to the extension origin it was issued to; a browser can
// be revoked at any moment and stops working on its next request.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { UserError } from '../workspace.mjs';

const ORIGIN = /^(chrome-extension|moz-extension):\/\/([a-z0-9-]{1,64})$/i;
export const PUBLISHED_EXTENSION_IDS = new Set(['kafecnhjgmknlkcjebangjmbldhokpab']);
export const TOKEN_DAYS = 90;
const DAY = 86400000, PENDING_MS = 5 * 60000, MAX_PENDING = 5, MAX_CLIENTS = 20, TOUCH_MS = 3600000;
export const UNKNOWN = 'This browser is not connected to Plainhand yet. Press Connect in the extension.';
export const EXPIRED = `This browser was connected more than ${TOKEN_DAYS} days ago. Press Connect in the extension to connect it again.`;

const sha = value => createHash('sha256').update(String(value)).digest('base64url');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

// An extension's origin, or null for a caller that is not a browser page at all, or false
// for any web page: those are refused before anything is read.
export function extensionCaller(headers = {}) {
  if (headers.origin) return ORIGIN.test(headers.origin) ? headers.origin.toLowerCase() : false;
  const site = headers['sec-fetch-site'];
  return site && site !== 'none' ? false : null;
}

export function createPairing({ workspace, now = Date.now, known = PUBLISHED_EXTENSION_IDS, onRequest = () => {} }) {
  const pending = new Map(), touched = new Map();
  const prune = () => { for (const [key, r] of pending) if (r.until <= now()) pending.delete(key); };
  const extensionId = origin => ORIGIN.exec(origin)[2].toLowerCase();
  const describe = origin => ({ browser: origin.startsWith('moz-') ? 'Firefox' : 'Chrome or Edge', extensionId: extensionId(origin), official: known.has(extensionId(origin)) });
  const find = hash => workspace.state.extension.clients.find(c => same(c.hash, hash));
  return {
    start({ origin, challenge }) {
      if (!origin) throw new UserError('Only the Plainhand browser extension can connect.', { status: 403 });
      if (!/^[A-Za-z0-9_-]{43}$/.test(challenge || '')) throw new UserError('Update the Plainhand extension, then try again.');
      prune();
      for (const [key, r] of pending) if (r.origin === origin) pending.delete(key);
      if (pending.size >= MAX_PENDING) throw new UserError('Too many connection requests. Wait a few minutes and try again.', { status: 429 });
      const request = { id: randomBytes(18).toString('base64url'), code: String(randomInt(0, 1000000)).padStart(6, '0'), origin, challenge, status: 'pending', until: now() + PENDING_MS };
      pending.set(request.id, request);
      onRequest();
      return { requestId: request.id, code: request.code, expiresIn: PENDING_MS / 1000, connectUrl: '/extension-connect' };
    },
    async claim({ origin, requestId, verifier }) {
      prune();
      const request = pending.get(requestId);
      if (!request) throw new UserError('That request expired. Press Connect again.', { status: 410 });
      if (request.origin !== origin || typeof verifier !== 'string' || !same(sha(verifier), request.challenge)) throw new UserError('This request belongs to another browser.', { status: 403 });
      if (request.status === 'denied') { pending.delete(request.id); throw new UserError('You declined this connection in Plainhand.', { status: 403 }); }
      if (request.status !== 'approved') return null;
      pending.delete(request.id);
      const token = randomBytes(32).toString('base64url'), at = now();
      await workspace.update(s => { s.extension.clients = [...s.extension.clients.filter(c => c.origin !== origin), { id: randomBytes(8).toString('hex'), origin, ...describe(origin), hash: sha(token), at: new Date(at).toISOString(), usedAt: null, until: at + TOKEN_DAYS * DAY }].slice(-MAX_CLIENTS); });
      return { token, expiresAt: new Date(at + TOKEN_DAYS * DAY).toISOString() };
    },
    decide(requestId, allow) {
      prune();
      const request = pending.get(requestId);
      if (!request || request.status !== 'pending') throw new UserError('That request expired. Press Connect in the extension again.', { status: 410 });
      request.status = allow ? 'approved' : 'denied';
    },
    // Reads the live list each time, so a revoked browser is refused even mid-request.
    check(headers, origin) {
      const token = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(headers.authorization || '')?.[1], client = token && find(sha(token));
      if (!client || (origin && client.origin !== origin)) return { error: UNKNOWN };
      if (now() >= client.until) return { error: EXPIRED, expired: true };
      if (now() - (touched.get(client.id) || 0) > TOUCH_MS) { touched.set(client.id, now()); workspace.update(s => { const c = s.extension.clients.find(x => x.id === client.id); if (c) c.usedAt = new Date(now()).toISOString(); }).catch(() => {}); }
      return { client };
    },
    async revoke(clientId) { await workspace.update(s => { s.extension.clients = s.extension.clients.filter(c => c.id !== clientId); }); },
    list() {
      prune();
      return {
        requests: [...pending.values()].filter(r => r.status === 'pending').map(r => ({ id: r.id, code: r.code, ...describe(r.origin), until: r.until })),
        clients: workspace.state.extension.clients.map(({ id, browser, extensionId, official, at, usedAt, until }) => ({ id, browser, extensionId, official, at, usedAt, until })),
      };
    },
  };
}
