import http from 'node:http';
import { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify as verifySignature } from 'node:crypto';

export const CHATGPT_AUTHORIZE_URL = 'https://auth.openai.com/oauth/authorize';
export const CHATGPT_TOKEN_URL = 'https://auth.openai.com/oauth/token';
export const CHATGPT_OPENID_URL = 'https://auth.openai.com/.well-known/openid-configuration';
export const CHATGPT_RESPONSES_URL = 'https://chatgpt.com/backend-api/codex/responses';
export const CHATGPT_ISSUER = 'https://auth.openai.com';
export const CHATGPT_RESOURCE = 'https://api.openai.com/v1';
export const CHATGPT_SCOPES = 'openid profile email offline_access api.connectors.read api.connectors.invoke';
export const CHATGPT_PLAN_SCOPE = 'api.connectors.invoke';
export const CHATGPT_DYNAMIC_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const CHATGPT_SECRET_KEY = 'oauth:chatgpt';

const base64url = buf => Buffer.from(buf).toString('base64url');
export const pkceChallenge = verifier => base64url(createHash('sha256').update(verifier).digest());
const sameText = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function verifyIdToken(idToken, jwks, { issuer = CHATGPT_ISSUER, audience, nonce, now = Date.now() }) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw new Error('Invalid ID token format.');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  const keys = (jwks?.keys || []).filter(k => !header.kid || k.kid === header.kid);
  const alg = { RS256: 'sha256', ES256: 'sha256' }[header.alg];
  if (!alg || !keys.length) throw new Error('Unknown signing key.');
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
  const sig = Buffer.from(parts[2], 'base64url');
  const ok = keys.some(jwk => {
    try {
      const key = createPublicKey({ key: jwk, format: 'jwk' });
      return verifySignature(alg, signed, header.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key, sig);
    } catch { return false; }
  });
  if (!ok) throw new Error('Invalid ID token signature.');
  if (payload.iss !== issuer) throw new Error('Unexpected token issuer.');
  if (!(Array.isArray(payload.aud) ? payload.aud.includes(audience) : payload.aud === audience)) throw new Error('Unexpected token audience.');
  if (!Number.isFinite(payload.exp) || payload.exp * 1000 <= now - 60000) throw new Error('ID token expired.');
  if (nonce && !sameText(payload.nonce, nonce)) throw new Error('Nonce mismatch.');
  return payload;
}

const callbackHtml = (title, msg) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui,sans-serif;max-width:30rem;margin:4rem auto;padding:0 1rem;color:#111"><h1>${title}</h1><p>${msg}</p></body>`;

/**
 * Zero-CLI "Sign in with ChatGPT" manager using OS Keychain / SecretStore.
 */
export function createChatgptOAuth({ secrets, fetchImpl = globalThis.fetch, port = 1455, now = Date.now } = {}) {
  let pending = null;
  let lastStatus = null;

  function stopPending() {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.server.close();
    pending.server.closeAllConnections?.();
    pending = null;
  }

  async function status() {
    const raw = await secrets.get(CHATGPT_SECRET_KEY);
    if (!raw) return { connected: false, email: null, pending: Boolean(pending), lastStatus };
    try {
      const tok = JSON.parse(raw);
      return {
        connected: Boolean(tok.accessToken),
        email: tok.email || null,
        expiresAt: tok.expiresAt || null,
        pending: Boolean(pending),
        lastStatus,
      };
    } catch {
      return { connected: false, email: null, pending: Boolean(pending), lastStatus };
    }
  }

  async function start() {
    stopPending();
    const verifier = base64url(randomBytes(32));
    const state = base64url(randomBytes(24));
    const nonce = base64url(randomBytes(24));
    const hostId = randomUUID();

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname !== '/auth/callback') { res.writeHead(404); res.end('Not found'); return; }
      if (!pending || !sameText(url.searchParams.get('state'), pending.state)) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(callbackHtml('Sign-in mismatch', 'Return to Plainhand and click Sign in with ChatGPT again.'));
        return;
      }
      const err = url.searchParams.get('error');
      if (err) {
        lastStatus = { ok: false, error: err };
        stopPending();
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(callbackHtml('Sign-in canceled', 'You can close this tab and return to Plainhand.'));
        return;
      }
      try {
        const clientId = url.searchParams.get('client_id') || CHATGPT_DYNAMIC_CLIENT_ID;
        const tokenRes = await fetchImpl(CHATGPT_TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: clientId,
            code: url.searchParams.get('code') || '',
            code_verifier: pending.verifier,
            redirect_uri: pending.redirectUri,
            resource: CHATGPT_RESOURCE,
          }).toString(),
        });
        const body = await tokenRes.json().catch(() => ({}));
        if (!tokenRes.ok || !body.access_token) throw new Error('Token exchange failed.');
        let email = null;
        if (body.id_token) {
          const oidc = await (await fetchImpl(CHATGPT_OPENID_URL)).json();
          const jwks = await (await fetchImpl(oidc.jwks_uri)).json();
          const claims = verifyIdToken(body.id_token, jwks, { audience: clientId, nonce: pending.nonce, now: now() });
          email = claims.email || null;
        }
        await secrets.set(CHATGPT_SECRET_KEY, JSON.stringify({
          accessToken: body.access_token,
          refreshToken: body.refresh_token || null,
          expiresAt: now() + (Number(body.expires_in) || 3600) * 1000,
          clientId,
          hostId,
          email,
        }));
        lastStatus = { ok: true, email };
        stopPending();
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(callbackHtml('Connected to Plainhand', 'You can close this tab and return to Plainhand.'));
      } catch (e) {
        lastStatus = { ok: false, error: e.message };
        stopPending();
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(callbackHtml('Could not finish sign-in', e.message));
      }
    });

    const boundPort = await new Promise((resolve, reject) => {
      server.once('error', err => {
        if (err.code === 'EADDRINUSE' && port !== 0) {
          server.listen(0, '127.0.0.1', () => resolve(server.address().port));
        } else reject(err);
      });
      server.listen(port, '127.0.0.1', () => resolve(server.address().port));
    });

    const redirectUri = `http://127.0.0.1:${boundPort}/auth/callback`;
    const authUrl = new URL(CHATGPT_AUTHORIZE_URL);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', CHATGPT_DYNAMIC_CLIENT_ID);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('scope', CHATGPT_SCOPES);
    authUrl.searchParams.set('code_challenge', pkceChallenge(verifier));
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('nonce', nonce);
    authUrl.searchParams.set('resource', CHATGPT_RESOURCE);

    const timer = setTimeout(stopPending, 10 * 60 * 1000);
    timer.unref?.();
    pending = { server, verifier, state, nonce, redirectUri, timer };
    return { authorizeUrl: authUrl.href, redirectUri };
  }

  async function disconnect() {
    stopPending();
    await secrets.delete(CHATGPT_SECRET_KEY);
    lastStatus = null;
  }

  async function getAccessToken() {
    const raw = await secrets.get(CHATGPT_SECRET_KEY);
    if (!raw) throw new Error('Sign in with ChatGPT in Settings first.');
    const tok = JSON.parse(raw);
    if (tok.expiresAt && tok.expiresAt > now() + 60_000) return tok.accessToken;
    if (!tok.refreshToken) throw new Error('ChatGPT session expired. Sign in again in Settings.');
    const res = await fetchImpl(CHATGPT_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: tok.clientId || CHATGPT_DYNAMIC_CLIENT_ID,
        refresh_token: tok.refreshToken,
        resource: CHATGPT_RESOURCE,
      }).toString(),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) throw new Error('ChatGPT session expired. Sign in again in Settings.');
    const updated = {
      ...tok,
      accessToken: body.access_token,
      refreshToken: body.refresh_token || tok.refreshToken,
      expiresAt: now() + (Number(body.expires_in) || 3600) * 1000,
    };
    await secrets.set(CHATGPT_SECRET_KEY, JSON.stringify(updated));
    return updated.accessToken;
  }

  return { status, start, disconnect, stopPending, getAccessToken };
}
