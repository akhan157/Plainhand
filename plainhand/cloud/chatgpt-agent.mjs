// Sign in with ChatGPT: the agent that calls OpenAI's Responses API with the
// candidate's ChatGPT plan token, and the encrypted store for those tokens.
// Shared by the local app (plainhand/chatgpt-local.mjs) and hosted Plainhand.
// Follows OpenAI's open-source token-sharing preview rules:
// https://developers.openai.com/siwc/token-sharing-open-source
// Tokens are never logged, never put in URLs and never returned to a browser.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { AGENT_PREAMBLE, agentTask, parseAgentJson, sayStream } from '../agents.mjs';

export const CHATGPT_ISSUER = 'https://auth.openai.com';
export const CHATGPT_AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize';
export const CHATGPT_TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token';
export const CHATGPT_OPENID_CONFIGURATION_URL = 'https://auth.openai.com/.well-known/openid-configuration';
export const CHATGPT_RESOURCE = 'https://api.openai.com/v1';
export const CHATGPT_RESPONSES_URL = 'https://api.openai.com/v1/responses';
export const CHATGPT_MODELS_URL = 'https://api.openai.com/v1/models';
export const CHATGPT_DYNAMIC_CLIENT_ID = 'dynamic_agent_client';
export const CHATGPT_SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
export const CHATGPT_PLAN_SCOPE = 'chatgpt.tokens.use.direct';
// Refresh when the access token has less than this left (tokens last one hour).
export const CHATGPT_REFRESH_MARGIN_MS = 5 * 60 * 1000;
// Assumption: OpenAI documents no default model. With no model configured, the
// agent uses the first model the account's /v1/models listing shows (visibility
// "list", server order), as the models page describes.
export const CHATGPT_MODEL_FROM_LISTING = true;
// Assumption: any HTTP 429 from the Responses API is treated as the plan limit
// (OpenAI documents subscription_sharing_usage_limit_exceeded as a 429).
export const CHATGPT_TREAT_429_AS_PLAN_LIMIT = true;

export const TOKEN_FILE = 'data/plainhand/chatgpt-token.json';
export const PLAN_LIMIT_MESSAGE = 'Your ChatGPT plan limit for Plainhand is reached. Try again after it resets, or raise the limit in ChatGPT settings.';
export const SIGN_IN_AGAIN_MESSAGE = 'Sign in with ChatGPT again.';
export const NOT_SIGNED_IN_MESSAGE = 'Sign in with ChatGPT on the Connections page first.';
const BUSY_MESSAGE = 'ChatGPT is busy right now. Your work is saved; try again in a few minutes.';
const UNREACHABLE_MESSAGE = 'Plainhand could not reach ChatGPT. Check your internet connection and try again.';
const NOT_ELIGIBLE_MESSAGE = 'Your ChatGPT plan cannot be used in other apps. ChatGPT Plus and Pro can; or connect another AI on the Connections page.';
const REJECTED_MESSAGE = 'ChatGPT did not accept this request. Try again, or choose another AI on the Connections page.';
const FAILED_MESSAGE = 'ChatGPT could not finish this request. Try again.';
const INCOMPLETE_MESSAGE = 'ChatGPT stopped before finishing. Try again.';

const PLAN_LIMIT_CODES = new Set(['subscription_sharing_usage_limit_exceeded']);
const BUSY_CODES = new Set(['subscription_sharing_usage_unavailable', 'subscription_sharing_user_unavailable']);
const NOT_ELIGIBLE_CODES = new Set(['subscription_sharing_user_not_eligible']);
const SIGN_IN_CODES = new Set(['subscription_sharing_invalid_user']);
const TERMINAL_REFRESH_CODES = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

function planError(message, code) { const error = new Error(message); if (code) error.code = code; return error; }

// One deadline per call. Every await that touches the network (token refresh, model
// listing, the request, every body read and every stream chunk) gives up when the
// caller stops the task or the deadline passes, so a hung refresh never holds the
// workspace lock and Stop is never ignored.
export const CHATGPT_REQUEST_TIMEOUT_MS = 180000;
export const CHATGPT_REFRESH_TIMEOUT_MS = 30000;
const TIMEOUT_MESSAGE = 'ChatGPT did not answer in time. Your work is saved; try again.';
// A deadline that aborts with a TimeoutError. Its timer is cleared when the call ends.
function deadline(ms) {
  if (!(Number.isFinite(ms) && ms > 0)) return { signal: null, clear() {} };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}
const combineSignals = (...signals) => { const list = signals.filter(Boolean); return list.length > 1 ? AbortSignal.any(list) : list[0] || null; };
// The error for an aborted call: the caller's own stop is a cancellation, anything else a timeout.
function abortError(caller) {
  if (caller?.aborted) return new Error('Task canceled.');
  return planError(TIMEOUT_MESSAGE, 'timeout');
}
// Resolves with the promise, or rejects as soon as the signal aborts.
function abortable(promise, signal, caller = signal) {
  if (!signal) return promise;
  if (signal?.aborted) { Promise.resolve(promise).catch(() => {}); return Promise.reject(abortError(caller)); }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError(caller));
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(value => { signal.removeEventListener('abort', onAbort); resolve(value); }, error => { signal.removeEventListener('abort', onAbort); reject(signal.aborted ? abortError(caller) : error); });
  });
}
const readJson = (response, signal, caller) => abortable(response.json(), signal, caller).then(body => body || {}, error => { if (signal?.aborted) throw error; return {}; });
const discardBody = body => { Promise.resolve(body?.cancel?.()).catch(() => {}); };

// Plain message for a structured Responses error code and/or HTTP status.
export function chatgptErrorMessage(code, status) {
  if (PLAN_LIMIT_CODES.has(code) || (CHATGPT_TREAT_429_AS_PLAN_LIMIT && status === 429)) return PLAN_LIMIT_MESSAGE;
  if (SIGN_IN_CODES.has(code)) return SIGN_IN_AGAIN_MESSAGE;
  if (NOT_ELIGIBLE_CODES.has(code)) return NOT_ELIGIBLE_MESSAGE;
  if (BUSY_CODES.has(code) || status === 503 || status === 502 || status === 504) return BUSY_MESSAGE;
  if (status === 400 || status === 403 || /^(subscription_sharing|chatpass_v2)_/.test(code || '')) return REJECTED_MESSAGE;
  return FAILED_MESSAGE;
}

// --- Token store -----------------------------------------------------------

function keyBytes(key) {
  const bytes = Buffer.isBuffer(key) ? key : typeof key === 'string' && /^[0-9a-f]{64}$/i.test(key) ? Buffer.from(key, 'hex') : typeof key === 'string' ? Buffer.from(key, 'base64') : null;
  if (!bytes || bytes.length !== 32) throw new Error('The token key must be 32 bytes.');
  return bytes;
}
const AAD = Buffer.from('plainhand:chatgpt-token:v1');
export function encryptRecord(record, key) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', keyBytes(key), iv);
  cipher.setAAD(AAD);
  const data = Buffer.concat([cipher.update(JSON.stringify(record), 'utf8'), cipher.final()]);
  return { version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}
export function decryptRecord(sealed, key) {
  try {
    if (sealed?.version !== 1) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', keyBytes(key), Buffer.from(sealed.iv, 'base64'));
    decipher.setAAD(AAD); decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8'));
  } catch { throw planError(SIGN_IN_AGAIN_MESSAGE, 'token_unreadable'); }
}

// One chain per workspace serializes refreshes in this process; a shared store
// (hosted Postgres) also takes its per-candidate lock across server instances.
const chains = new WeakMap();
function locked(workspace, fn) {
  const run = () => workspace.storage?.exclusive ? workspace.storage.exclusive(fn) : fn();
  const operation = (chains.get(workspace) || Promise.resolve()).then(run);
  chains.set(workspace, operation.catch(() => {}));
  return operation;
}

export function createTokenStore({ workspace, key, fetchImpl = globalThis.fetch, now = Date.now, file = TOKEN_FILE, refreshTimeout = CHATGPT_REFRESH_TIMEOUT_MS }) {
  keyBytes(key);
  const read = async () => { const raw = await workspace.read(file, ''); return raw ? decryptRecord(JSON.parse(raw), key) : null; };
  const write = record => workspace.write(file, JSON.stringify(encryptRecord(record, key)) + '\n');
  async function refresh(record, caller) {
    if (!record.refreshToken || !record.clientId) throw planError(SIGN_IN_AGAIN_MESSAGE, 'no_refresh_token');
    // Bounded even when the caller has no deadline: the workspace lock is held meanwhile.
    const cap = deadline(refreshTimeout);
    try { return await refreshWithin(record, caller, combineSignals(caller, cap.signal)); } finally { cap.clear(); }
  }
  async function refreshWithin(record, caller, signal) {
    let response;
    try {
      response = await abortable(fetchImpl(CHATGPT_TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: record.clientId, refresh_token: record.refreshToken, resource: CHATGPT_RESOURCE }).toString(), signal }), signal, caller);
    } catch (error) { if (signal?.aborted) throw abortError(caller); throw planError(UNREACHABLE_MESSAGE, 'network'); }
    const body = await readJson(response, signal, caller);
    if (!response.ok || typeof body.access_token !== 'string') {
      // A refresh token OpenAI says is unusable means the session is over; temporary
      // failures keep the credentials so a later retry can still refresh.
      const code = typeof body.error === 'string' ? body.error : body.error?.code;
      if (TERMINAL_REFRESH_CODES.has(code) || response.status === 401) { await workspace.remove(file); throw planError(SIGN_IN_AGAIN_MESSAGE, code || 'refresh_failed'); }
      if (code === 'invalid_client') { await workspace.remove(file); throw planError(SIGN_IN_AGAIN_MESSAGE, code); }
      throw planError(response.status >= 500 ? BUSY_MESSAGE : FAILED_MESSAGE, code || 'refresh_failed');
    }
    // The access token, expiry, scopes and rotating refresh token are replaced together.
    const next = { ...record, accessToken: body.access_token, refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : record.refreshToken, expiresAt: now() + (Number(body.expires_in) || 3600) * 1000, scopes: typeof body.scope === 'string' ? body.scope : record.scopes, earliestRefreshAt: body.earliest_refresh_at ?? null, ...(typeof body.id_token === 'string' ? { idToken: body.id_token } : {}), savedAt: now() };
    await write(next);
    return next;
  }
  return {
    // record: { accessToken, refreshToken, expiresAt (ms) } plus, for refresh and
    // display, { clientId, idToken, scopes, email, subject, hostId }.
    async save(record) {
      if (typeof record?.accessToken !== 'string' || !Number.isFinite(record.expiresAt)) throw new Error('Invalid ChatGPT sign-in.');
      await locked(workspace, () => write({ ...record, savedAt: now() }));
    },
    // A fresh access token, refreshing when under five minutes are left (or when forced after a 401).
    // A caller's signal also stops the wait for another call's refresh.
    async get({ forceRefresh = false, signal } = {}) {
      if (signal?.aborted) throw abortError(signal);
      return abortable(locked(workspace, async () => {
        if (signal?.aborted) throw abortError(signal);
        const record = await read();
        if (!record) throw planError(NOT_SIGNED_IN_MESSAGE, 'not_signed_in');
        if (!forceRefresh && record.expiresAt - now() > CHATGPT_REFRESH_MARGIN_MS) return record.accessToken;
        return (await refresh(record, signal)).accessToken;
      }), signal);
    },
    // Safe details for status screens: never token values.
    async info() {
      try { const record = await read(); return record ? { signedIn: true, email: record.email || null, clientId: record.clientId || null, scopes: record.scopes || '', expiresAt: record.expiresAt } : { signedIn: false }; }
      catch { return { signedIn: false, unreadable: true }; }
    },
    // What sign-out needs to revoke the session at OpenAI. Server side only.
    async revocation() {
      try { const record = await read(); return record?.refreshToken && record.clientId ? { clientId: record.clientId, refreshToken: record.refreshToken } : null; } catch { return null; }
    },
    async clear() { await locked(workspace, () => workspace.remove(file)); },
  };
}

// --- Responses API agent ----------------------------------------------------

// Server-sent events from a fetch body: yields { event, data } with data parsed as JSON.
// Malformed blocks are skipped; the completed response is the authority for the text.
async function* sseEvents(body, signal, caller) {
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = block => {
    let event = null; const data = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (!data.length) return null;
    const text = data.join('\n');
    if (text === '[DONE]') return null;
    try { const parsed = JSON.parse(text); return { event: event || parsed.type, data: parsed }; } catch { return null; }
  };
  if (!body) return;
  // A web stream is read through its reader, which can be canceled while a read is
  // pending; any other async iterable is closed without waiting on it.
  const reader = typeof body.getReader === 'function' ? body.getReader() : null;
  const iterator = reader ? null : body[Symbol.asyncIterator]();
  const next = () => reader ? reader.read() : iterator.next();
  let ended = false;
  try {
    for (;;) {
      const { value: chunk, done } = await abortable(next(), signal, caller);
      if (done) { ended = true; break; }
      buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, match.index); buffer = buffer.slice(match.index + match[0].length);
        const event = parse(block); if (event) yield event;
      }
    }
  } finally {
    if (reader) {
      if (!ended) discardBody(reader);
      reader.releaseLock();
    } else if (!ended) Promise.resolve(iterator.return?.()).catch(() => {});
  }
  buffer += decoder.decode();
  if (buffer.trim()) { const event = parse(buffer); if (event) yield event; }
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
export function responsesUsage(response) {
  const u = response?.usage || {};
  const input = count(u.input_tokens), cached = count(u.input_tokens_details?.cached_tokens);
  return {
    inputTokens: input, uncachedInputTokens: input !== null && cached !== null ? Math.max(0, input - cached) : null,
    outputTokens: count(u.output_tokens), cacheReadTokens: cached, cacheWriteTokens: null,
    reasoningTokens: count(u.output_tokens_details?.reasoning_tokens), reportedUsd: null,
    models: typeof response?.model === 'string' ? [response.model.replace(/[\x00-\x1f]/g, '').slice(0, 100)] : [],
  };
}
const emptyUsage = () => responsesUsage(null);

// The text of a completed response: every output_text part of every message, in order.
export function completedText(response) {
  return (Array.isArray(response?.output) ? response.output : []).flatMap(item => Array.isArray(item?.content) ? item.content : []).filter(c => c?.type === 'output_text' && typeof c.text === 'string').map(c => c.text).join('');
}
// The model a /v1/models listing offers: the first one marked for listing, by its slug
// (ChatGPT listing) or id (OpenAI listing, which carries no visibility).
export function listedModelName(body) {
  const list = Array.isArray(body?.models) ? body.models : Array.isArray(body?.data) ? body.data : [];
  const name = m => typeof m?.slug === 'string' && m.slug.trim() ? m.slug.trim() : typeof m?.id === 'string' && m.id.trim() ? m.id.trim() : null;
  const usable = list.filter(m => m && typeof m === 'object' && name(m));
  const pick = usable.find(m => m.visibility === 'list') || usable.find(m => m.visibility === undefined || m.visibility === null);
  return pick ? name(pick) : null;
}

export function createChatgptAgent({ tokens, fetchImpl = globalThis.fetch, model, timeout: defaultTimeout = CHATGPT_REQUEST_TIMEOUT_MS } = {}) {
  let listedModel = null;
  async function chooseModel(accessToken, signal, caller) {
    if (model) return model;
    if (listedModel) return listedModel;
    let response;
    try { response = await abortable(fetchImpl(CHATGPT_MODELS_URL, { headers: { Authorization: `Bearer ${accessToken}` }, signal }), signal, caller); }
    catch (error) { if (signal?.aborted) throw abortError(caller); throw planError(UNREACHABLE_MESSAGE, 'network'); }
    if (response.status === 401) { discardBody(response.body); return null; } // caller refreshes and retries
    const body = await readJson(response, signal, caller);
    if (!response.ok) throw planError(chatgptErrorMessage(body?.error?.code, response.status), body?.error?.code);
    const name = listedModelName(body);
    if (!name) throw planError('Your ChatGPT account has no model Plainhand can use.', 'no_model');
    return (listedModel = name);
  }

  return async function chatgptAgent(provider, instruction, data, { signal: caller, onUsage, onText, timeout = defaultTimeout } = {}) {
    let usage = emptyUsage();
    const cap = deadline(timeout);
    const signal = combineSignals(caller, cap.signal);
    try {
      if (signal?.aborted) throw abortError(caller);
      // Every call carries its full context: no stored conversation, no previous_response_id.
      const body = { model: null, instructions: AGENT_PREAMBLE, input: [{ role: 'user', content: agentTask(instruction, data) }], store: false, stream: true };
      let response;
      for (let attempt = 0; attempt < 2; attempt++) {
        const accessToken = await abortable(tokens.get({ ...(attempt ? { forceRefresh: true } : {}), ...(signal ? { signal } : {}) }), signal, caller);
        if (signal?.aborted) throw abortError(caller);
        body.model = await chooseModel(accessToken, signal, caller);
        if (!body.model) { if (attempt) throw planError(SIGN_IN_AGAIN_MESSAGE, 'unauthorized'); continue; }
        try {
          response = await abortable(fetchImpl(CHATGPT_RESPONSES_URL, { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(body), signal }), signal, caller);
        } catch { if (signal?.aborted) throw abortError(caller); throw planError(UNREACHABLE_MESSAGE, 'network'); }
        if (response.status !== 401) break;
        discardBody(response.body);
        if (attempt) throw planError(SIGN_IN_AGAIN_MESSAGE, 'unauthorized');
      }
      if (!response.ok) {
        const error = await readJson(response, signal, caller);
        const code = typeof error?.error?.code === 'string' ? error.error.code : null;
        throw planError(chatgptErrorMessage(code, response.status), code || `http_${response.status}`);
      }
      const say = typeof onText === 'function' ? sayStream(onText) : null;
      let streamed = '', completed = null;
      const parts = new Map();
      try {
        for await (const { event, data: payload } of sseEvents(response.body, signal, caller)) {
          const output = payload.output_index ?? 0, content = payload.content_index ?? 0;
          const key = `${output}:${content}`;
          if (event === 'response.output_text.delta' && typeof payload.delta === 'string') {
            const part = parts.get(key) || { output, content, text: '', done: false };
            if (!part.done) part.text += payload.delta;
            parts.set(key, part);
            streamed += payload.delta;
            say?.(payload.delta);
          } else if (event === 'response.output_text.done' && typeof payload.text === 'string') {
            parts.set(key, { output, content, text: payload.text, done: true });
          } else if (event === 'response.completed') {
            completed = payload.response || {};
            usage = responsesUsage(completed);
            break;
          }
          else if (event === 'response.failed') {
            usage = responsesUsage(payload.response);
            const code = payload.response?.error?.code || null;
            throw planError(chatgptErrorMessage(code), code || 'failed');
          } else if (event === 'response.incomplete') { usage = responsesUsage(payload.response); throw planError(INCOMPLETE_MESSAGE, 'incomplete'); }
          else if (event === 'error') { const code = payload.code || payload.error?.code || null; throw planError(chatgptErrorMessage(code), code || 'stream_error'); }
        }
      } catch (error) { if (signal?.aborted) throw abortError(caller); throw error; }
      // response.completed is the only signal that the request succeeded.
      if (!completed) throw planError('The ChatGPT reply ended early. Try again.', 'stream_ended');
      // The completed response carries the whole text; a dropped or malformed delta
      // chunk never shortens the answer. Without it, the final part texts, then deltas.
      const text = completedText(completed) || [...parts.values()]
        .sort((a, b) => a.output - b.output || a.content - b.content).map(part => part.text).join('');
      if (text.startsWith(streamed)) say?.(text.slice(streamed.length));
      return parseAgentJson(text);
    } catch (error) {
      if (signal?.aborted) throw abortError(caller);
      throw error;
    } finally { cap.clear(); try { Promise.resolve(onUsage?.(usage)).catch(() => {}); } catch { /* metering never replaces the outcome */ } }
  };
}
