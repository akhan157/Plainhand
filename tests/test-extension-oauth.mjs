// Extension OAuth (extension/background/oauth.js) against a synthetic chrome.* and a
// synthetic authorization server. No real network: globalThis.fetch is replaced for
// every test and asserts on each URL it is asked for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const SITE = 'https://my-plainhand.example.test';
const OTHER = 'https://self-hosted.example.test';
const REDIRECT = 'https://abcdefghijklmnop.chromiumapp.org/';

function fakeChrome({ storage = {}, redirect = REDIRECT, onAuthFlow } = {}) {
  // The person's own self-hosted address, typed once in the popup and kept in storage.
  const store = structuredClone({ site: SITE, ...storage });
  const writes = [];
  return {
    store, writes, flows: [],
    runtime: { id: 'abcdefghijklmnop' },
    identity: {
      getRedirectURL: (path) => { assert.equal(path, ''); return redirect; },
      launchWebAuthFlow: async function (details) { this.owner.flows.push(details); return onAuthFlow(details); },
    },
    storage: { local: {
      get: async (keys) => Object.fromEntries(keys.filter((key) => key in store).map((key) => [key, structuredClone(store[key])])),
      set: async (entries) => { writes.push(structuredClone(entries)); Object.assign(store, structuredClone(entries)); },
    } },
  };
}

// A synthetic authorization server: metadata, registration, token, revocation.
function fakeServer({ site = SITE, registration = true, register, token, revoke, metadataStatus = 200 } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push({ url: href, init });
    const respond = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (href === `${site}/.well-known/oauth-authorization-server`) {
      assert.equal(init.headers.Accept, 'application/json');
      if (metadataStatus !== 200) return respond(metadataStatus, { error: 'down' });
      return respond(200, {
        issuer: site,
        authorization_endpoint: `${site}/oauth/authorize`,
        token_endpoint: `${site}/oauth/token`,
        ...(registration ? { registration_endpoint: `${site}/oauth/register` } : {}),
        ...(revoke === 'no-endpoint' ? {} : { revocation_endpoint: `${site}/oauth/revoke` }),
      });
    }
    if (href === `${site}/oauth/register`) return register ? register(JSON.parse(init.body)) : respond(201, { client_id: 'client-1' });
    if (href === `${site}/oauth/token`) return token(new URLSearchParams(init.body));
    if (href === `${site}/oauth/revoke`) return typeof revoke === 'function' ? revoke(new URLSearchParams(init.body)) : respond(200, {});
    throw new Error(`unexpected network request: ${href}`);
  };
  return { fetch, calls };
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = globalThis.fetch;
const realChrome = globalThis.chrome;

async function withEnv({ chrome, server }, fn) {
  chrome.identity.launchWebAuthFlow = chrome.identity.launchWebAuthFlow.bind({ owner: chrome });
  globalThis.chrome = chrome;
  globalThis.fetch = server.fetch;
  try { return await fn(await import('../extension/background/oauth.js')); }
  finally { globalThis.fetch = realFetch; if (realChrome === undefined) delete globalThis.chrome; else globalThis.chrome = realChrome; }
}

// The browser answers the authorization request by redirecting to the identity URL.
function approve(params = {}) {
  return ({ url }) => {
    const request = new URL(url);
    const back = new URL(REDIRECT);
    back.searchParams.set('state', params.state ?? request.searchParams.get('state'));
    for (const [key, value] of Object.entries(params)) if (key !== 'state' && value !== undefined) back.searchParams.set(key, value);
    if (!('code' in params) && !('error' in params)) back.searchParams.set('code', 'auth-code-1');
    return back.href;
  };
}

test('sign-in registers once, uses PKCE S256 with the extension audience, and stores the rotated token set', async () => {
  let tokenParams;
  let registered;
  const server = fakeServer({
    register: (body) => { registered = body; return json(201, { client_id: 'client-1' }); },
    token: (params) => { tokenParams = params; return json(200, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 120 }); },
  });
  const chrome = fakeChrome({ onAuthFlow: approve() });
  const before = Date.now();
  await withEnv({ chrome, server }, async ({ launchSignIn, API }) => {
    assert.deepEqual(await launchSignIn(), { ok: true });
    assert.equal('DEFAULT_SITE' in API, false, 'no built-in site: each person signs in to their own');
    assert.equal(API.SCOPES, 'plainhand');
  });
  assert.deepEqual(registered, {
    client_name: 'Plainhand extension', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  });
  const flow = chrome.flows[0];
  assert.equal(flow.interactive, true);
  const authorize = new URL(flow.url);
  assert.equal(authorize.origin + authorize.pathname, `${SITE}/oauth/authorize`);
  const query = Object.fromEntries(authorize.searchParams);
  assert.equal(query.response_type, 'code');
  assert.equal(query.client_id, 'client-1');
  assert.equal(query.redirect_uri, REDIRECT);
  assert.equal(query.scope, 'plainhand');
  assert.equal(query.code_challenge_method, 'S256');
  assert.equal(query.resource, `${SITE}/api/extension`);
  assert.match(query.state, /^[A-Za-z0-9_-]{32}$/);
  // The verifier sent with the code hashes to the challenge sent with the request.
  assert.equal(tokenParams.get('grant_type'), 'authorization_code');
  assert.equal(tokenParams.get('code'), 'auth-code-1');
  assert.equal(tokenParams.get('client_id'), 'client-1');
  assert.equal(tokenParams.get('redirect_uri'), REDIRECT);
  assert.equal(tokenParams.get('resource'), `${SITE}/api/extension`);
  const verifier = tokenParams.get('code_verifier');
  assert.match(verifier, /^[A-Za-z0-9_-]{64}$/);
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), query.code_challenge);
  assert.equal(chrome.store.site, SITE);
  assert.equal(chrome.store.token, 'access-1');
  assert.equal(chrome.store.refreshToken, 'refresh-1');
  assert.ok(chrome.store.tokenExpiresAt >= before + 120_000 && chrome.store.tokenExpiresAt <= Date.now() + 120_000);
  assert.deepEqual(chrome.store.clients, { [SITE]: { clientId: 'client-1', redirect: REDIRECT } });
});

test('a known client for the same redirect is reused; a changed redirect re-registers; stored site wins', async () => {
  let registrations = 0;
  const server = fakeServer({
    site: OTHER,
    register: () => { registrations += 1; return json(201, { client_id: `client-${registrations + 1}` }); },
    token: () => json(200, { access_token: 'a', expires_in: 'not-a-number' }),
  });
  const chrome = fakeChrome({
    storage: { site: OTHER, clients: { [OTHER]: { clientId: 'client-1', redirect: REDIRECT }, [SITE]: { clientId: 'other-site' } } },
    onAuthFlow: approve(),
  });
  await withEnv({ chrome, server }, ({ launchSignIn }) => launchSignIn());
  assert.equal(registrations, 0);
  assert.equal(new URL(chrome.flows[0].url).searchParams.get('client_id'), 'client-1');
  assert.equal(new URL(chrome.flows[0].url).searchParams.get('resource'), `${OTHER}/api/extension`);
  assert.equal(chrome.store.refreshToken, null, 'a missing refresh token is stored as null');
  assert.ok(Math.abs(chrome.store.tokenExpiresAt - (Date.now() + 3_600_000)) < 5000, 'a bad expires_in falls back to one hour');

  // The extension was reinstalled under another ID: its redirect changed.
  const moved = fakeChrome({ storage: chrome.store, redirect: 'https://zzzz.chromiumapp.org/', onAuthFlow: approve() });
  await withEnv({ chrome: moved, server }, ({ launchSignIn }) => launchSignIn());
  assert.equal(registrations, 1);
  assert.deepEqual(moved.store.clients[OTHER], { clientId: 'client-2', redirect: 'https://zzzz.chromiumapp.org/' });
  assert.deepEqual(moved.store.clients[SITE], { clientId: 'other-site' }, 'other sites keep their clients');
});

test('sign-in refuses forged state, provider errors, missing codes, cancellation and failed exchanges', async () => {
  const unavailable = /sign-in is unavailable right now/;
  const cases = [
    ['metadata down', { server: { metadataStatus: 503 } }, unavailable],
    ['no registration endpoint', { server: { registration: false } }, unavailable],
    ['registration refused', { server: { register: () => json(400, { error: 'invalid_client_metadata' }) } }, unavailable],
    ['registration without client_id', { server: { register: () => json(201, {}) } }, unavailable],
    ['cancelled', { flow: async () => undefined }, /Sign-in was cancelled\./],
    ['forged state', { flow: approve({ state: 'attacker' }) }, /did not come from Plainhand/],
    ['denied', { flow: approve({ error: 'access_denied' }) }, /You cancelled the sign-in\./],
    ['wrong extension', { flow: approve({ error: 'invalid_target' }) }, /does not accept this copy of the extension \(ID abcdefghijklmnop\)/],
    ['server error', { flow: approve({ error: 'server_error' }) }, /sign-in did not finish/],
    ['no code', { flow: approve({ code: undefined, error: undefined }), noCode: true }, /sign-in did not finish/],
    ['exchange refused', { server: { token: () => json(400, { error: 'invalid_grant' }) } }, /could not finish the sign-in/],
    ['exchange without access token', { server: { token: () => json(200, { token_type: 'bearer' }) } }, /could not finish the sign-in/],
    ['exchange with a non-JSON body', { server: { token: () => new Response('<html>', { status: 200 }) } }, /could not finish the sign-in/],
  ];
  for (const [name, options, expected] of cases) {
    const server = fakeServer({ token: () => json(200, { access_token: 'never-stored' }), ...options.server });
    let flow = options.flow || approve();
    if (options.noCode) flow = ({ url }) => `${REDIRECT}?state=${new URL(url).searchParams.get('state')}`;
    const chrome = fakeChrome({ onAuthFlow: flow });
    await withEnv({ chrome, server }, async ({ launchSignIn }) => {
      await assert.rejects(launchSignIn(), expected, name);
    });
    assert.equal(chrome.store.token, undefined, `${name}: no token stored`);
  }
});

test('signInError explains each provider error, with the running extension ID by default', async () => {
  const chrome = fakeChrome();
  await withEnv({ chrome, server: fakeServer() }, ({ signInError }) => {
    assert.equal(signInError('access_denied', SITE), 'You cancelled the sign-in.');
    assert.match(signInError('invalid_target', SITE), /ID abcdefghijklmnop/);
    assert.match(signInError('invalid_target', SITE, 'given-id'), /ID given-id\).*PLAINHAND_EXTENSION_IDS/);
    assert.equal(signInError('temporarily_unavailable', SITE), 'Plainhand sign-in did not finish. Try again.');
    delete globalThis.chrome.runtime;
    assert.match(signInError('invalid_target', SITE), /ID unknown/);
  });
});

test('freshToken returns null signed out, the stored token while fresh, and refreshes inside the last minute', async () => {
  const server = fakeServer({ token: () => { throw new Error('must not refresh'); } });
  for (const storage of [{}, { token: 'a' }, { token: 'a', refreshToken: 'r' }, { token: 'a', refreshToken: 'r', tokenExpiresAt: Date.now() + 120_000 }]) {
    const chrome = fakeChrome({ storage });
    await withEnv({ chrome, server }, async ({ freshToken }) => {
      assert.equal(await freshToken(), storage.token ?? null);
    });
  }
  assert.equal(server.calls.length, 0);

  let params;
  const refreshing = fakeServer({ token: (body) => { params = body; return json(200, { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 600 }); } });
  const chrome = fakeChrome({ storage: { token: 'old', refreshToken: 'refresh-1', tokenExpiresAt: Date.now() + 30_000, clients: { [SITE]: { clientId: 'client-1', redirect: REDIRECT } } } });
  await withEnv({ chrome, server: refreshing }, async ({ freshToken }) => {
    assert.equal(await freshToken(), 'access-2');
  });
  assert.deepEqual(Object.fromEntries(params), { grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: 'client-1' });
  assert.equal(chrome.store.refreshToken, 'refresh-2');
  assert.ok(chrome.store.tokenExpiresAt > Date.now() + 590_000);

  // A server that does not rotate keeps the old refresh token.
  const steady = fakeServer({ token: () => json(200, { access_token: 'access-3' }) });
  chrome.store.tokenExpiresAt = Date.now() - 1;
  await withEnv({ chrome, server: steady }, async ({ freshToken }) => assert.equal(await freshToken(), 'access-3'));
  assert.equal(chrome.store.refreshToken, 'refresh-2');
});

test('concurrent freshToken calls share one refresh of a rotating refresh token', async () => {
  // Bug fixed: each caller used to refresh on its own. With a rotating refresh token
  // the second refresh is refused, which cleared the session and signed the user out.
  let refreshes = 0;
  let current = 'refresh-1';
  const server = fakeServer({
    token: async (params) => {
      refreshes += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (params.get('refresh_token') !== current) return json(400, { error: 'invalid_grant' });
      current = `refresh-${refreshes + 1}`;
      return json(200, { access_token: `access-${refreshes + 1}`, refresh_token: current, expires_in: 3600 });
    },
  });
  const chrome = fakeChrome({ storage: { token: 'old', refreshToken: 'refresh-1', tokenExpiresAt: Date.now() - 1, clients: { [SITE]: { clientId: 'client-1' } } } });
  await withEnv({ chrome, server }, async ({ freshToken }) => {
    const tokens = await Promise.all([freshToken(), freshToken(), freshToken()]);
    assert.deepEqual(tokens, ['access-2', 'access-2', 'access-2']);
    assert.equal(refreshes, 1);
    assert.equal(chrome.store.token, 'access-2');
    assert.equal(chrome.store.refreshToken, 'refresh-2');
    // Once settled, a later expiry refreshes again.
    chrome.store.tokenExpiresAt = Date.now() - 1;
    assert.equal(await freshToken(), 'access-3');
    assert.equal(refreshes, 2);
  });
});

test('a refused, unusable or client-less refresh signs out completely and asks to sign in again', async () => {
  const stale = () => ({ token: 'old', refreshToken: 'refresh-1', tokenExpiresAt: Date.now() - 1, clients: { [SITE]: { clientId: 'client-1' } } });
  const cases = [
    ['refused', { storage: stale(), token: () => json(400, { error: 'invalid_grant' }) }],
    ['no access token', { storage: stale(), token: () => json(200, { refresh_token: 'x' }) }],
    ['not JSON', { storage: stale(), token: () => new Response('oops', { status: 200 }) }],
    ['no client', { storage: { ...stale(), clients: {} }, token: () => { throw new Error('must not be called'); } }],
  ];
  for (const [name, { storage, token }] of cases) {
    const chrome = fakeChrome({ storage });
    await withEnv({ chrome, server: fakeServer({ token }) }, async ({ freshToken }) => {
      await assert.rejects(freshToken(), /needs you to sign in again/, name);
      // The in-flight refresh is released, so the next call reads the signed-out state.
      assert.equal(await freshToken(), null, name);
    });
    assert.equal(chrome.store.token, null, name);
    assert.equal(chrome.store.refreshToken, null, name);
    assert.equal(chrome.store.tokenExpiresAt, null, name);
  }
  const down = fakeChrome({ storage: stale() });
  await withEnv({ chrome: down, server: fakeServer({ metadataStatus: 500 }) }, async ({ freshToken }) => {
    await assert.rejects(freshToken(), /sign-in is unavailable/);
  });
  assert.equal(down.store.token, 'old', 'an unreachable server is not a sign-out');
});

test('signOut revokes the refresh token best-effort and always clears the local session', async () => {
  let revoked;
  const chrome = fakeChrome({ storage: { token: 't', refreshToken: 'refresh-9', tokenExpiresAt: 5, clients: { [SITE]: { clientId: 'client-1' } } } });
  await withEnv({ chrome, server: fakeServer({ revoke: (params) => { revoked = Object.fromEntries(params); return json(200, {}); } }) }, ({ signOut }) => signOut());
  assert.deepEqual(revoked, { token: 'refresh-9', token_type_hint: 'refresh_token', client_id: 'client-1' });
  assert.deepEqual([chrome.store.token, chrome.store.refreshToken, chrome.store.tokenExpiresAt], [null, null, null]);

  // No revocation endpoint advertised: the conventional path is used; no client → empty id.
  const fallback = fakeChrome({ storage: { site: OTHER, token: 't', refreshToken: 'r' } });
  const server = fakeServer({ site: OTHER, revoke: 'no-endpoint' });
  let fallbackBody;
  const wrapped = { fetch: async (url, init) => {
    if (String(url) === `${OTHER}/oauth/revoke`) { fallbackBody = Object.fromEntries(new URLSearchParams(init.body)); return json(200, {}); }
    return server.fetch(url, init);
  } };
  await withEnv({ chrome: fallback, server: wrapped }, ({ signOut }) => signOut());
  assert.deepEqual(fallbackBody, { token: 'r', token_type_hint: 'refresh_token', client_id: '' });
  assert.equal(fallback.store.token, null);

  // An unreachable server still signs out locally.
  const offline = fakeChrome({ storage: { token: 't', refreshToken: 'r' } });
  await withEnv({ chrome: offline, server: { fetch: async () => { throw new TypeError('fetch failed'); } } }, ({ signOut }) => signOut());
  assert.equal(offline.store.refreshToken, null);

  // Without a refresh token nothing is sent at all.
  const quiet = fakeChrome({ storage: { token: 't' } });
  const silent = fakeServer();
  await withEnv({ chrome: quiet, server: silent }, ({ signOut }) => signOut());
  assert.equal(silent.calls.length, 0);
  assert.equal(quiet.store.token, null);
});

test('sign-out in another extension context prevents a stale refresh write', async () => {
  const requested = Promise.withResolvers();
  const response = Promise.withResolvers();
  const server = fakeServer({ token: () => {
    requested.resolve();
    return response.promise;
  } });
  const chrome = fakeChrome({ storage: { token: 'old', refreshToken: 'refresh-1', tokenExpiresAt: Date.now() - 1, clients: { [SITE]: { clientId: 'client-1' } } } });
  await withEnv({ chrome, server }, async ({ freshToken }) => {
    const popup = await import('../extension/background/oauth.js?context=popup');
    const pending = freshToken();
    await requested.promise;
    await popup.signOut();
    response.resolve(json(200, { access_token: 'stale-access', refresh_token: 'stale-refresh' }));
    assert.equal(await pending, null);
    assert.equal(chrome.writes.length, 1, 'only sign-out writes credentials');
  });
  assert.deepEqual([chrome.store.token, chrome.store.refreshToken, chrome.store.tokenExpiresAt], [null, null, null]);
});

test('a failed refresh leaves a replacement session intact', async () => {
  const requested = Promise.withResolvers();
  const response = Promise.withResolvers();
  const server = fakeServer({ token: (params) => {
    if (params.get('grant_type') === 'authorization_code') {
      return json(200, { access_token: 'new-session', refresh_token: 'refresh-new' });
    }
    requested.resolve();
    return response.promise;
  } });
  const chrome = fakeChrome({
    storage: { token: 'old', refreshToken: 'refresh-1', tokenExpiresAt: Date.now() - 1, clients: { [SITE]: { clientId: 'client-1', redirect: REDIRECT } } },
    onAuthFlow: approve(),
  });
  await withEnv({ chrome, server }, async ({ freshToken }) => {
    const popup = await import('../extension/background/oauth.js?context=popup');
    const pending = freshToken();
    await requested.promise;
    await popup.signOut();
    await popup.launchSignIn();
    response.resolve(json(400, { error: 'invalid_grant' }));
    assert.equal(await pending, null);
    assert.equal(chrome.writes.length, 2, 'only sign-out and sign-in write credentials');
  });
  assert.deepEqual([chrome.store.token, chrome.store.refreshToken], ['new-session', 'refresh-new']);
});

test('an access token must be a non-empty string at sign-in and at refresh', async () => {
  for (const bad of [{ value: 'x' }, 42, '   ', '', true]) {
    const chrome = fakeChrome({ onAuthFlow: approve() });
    await withEnv({ chrome, server: fakeServer({ token: () => json(200, { access_token: bad, refresh_token: 'r' }) }) }, async ({ launchSignIn }) => {
      await assert.rejects(launchSignIn(), /could not finish the sign-in/, JSON.stringify(bad));
    });
    assert.equal(chrome.store.token, undefined, `sign-in: ${JSON.stringify(bad)}`);

    const stale = fakeChrome({ storage: { token: 'old', refreshToken: 'refresh-1', tokenExpiresAt: Date.now() - 1, clients: { [SITE]: { clientId: 'client-1' } } } });
    await withEnv({ chrome: stale, server: fakeServer({ token: () => json(200, { access_token: bad, refresh_token: 'refresh-2' }) }) }, async ({ freshToken }) => {
      await assert.rejects(freshToken(), /needs you to sign in again/, JSON.stringify(bad));
    });
    assert.deepEqual([stale.store.token, stale.store.refreshToken], [null, null], `refresh: ${JSON.stringify(bad)}`);
  }
});

test('the address a person types is reduced to an origin; there is no built-in site', async () => {
  const chrome = fakeChrome({ storage: { site: undefined } });
  delete chrome.store.site;
  await withEnv({ chrome, server: fakeServer() }, async ({ normalizeSite, launchSignIn, freshToken, signOut }) => {
    assert.equal(normalizeSite(' my-plainhand.example.test/app?x=1 '), SITE);
    assert.equal(normalizeSite('https://My-Plainhand.example.test/'), SITE);
    assert.equal(normalizeSite('http://localhost:3000/'), 'http://localhost:3000');
    assert.equal(normalizeSite('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
    assert.throws(() => normalizeSite(''), /Enter the address/);
    assert.throws(() => normalizeSite('http://my-plainhand.example.test'), /must start with https/);
    assert.throws(() => normalizeSite('ftp://my-plainhand.example.test'), /must start with https/);
    assert.throws(() => normalizeSite('https://exa mple'), /does not look like a web address/);
    await assert.rejects(launchSignIn(), /Enter the address/);
    assert.equal(await freshToken(), null);
    await signOut();
  });
  assert.equal(chrome.store.site, undefined);
});

test('signing in with a typed address stores that address', async () => {
  const chrome = fakeChrome({ storage: { site: OTHER }, onAuthFlow: approve() });
  const server = fakeServer({ token: () => json(200, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 60 }) });
  await withEnv({ chrome, server }, async ({ launchSignIn }) => {
    assert.deepEqual(await launchSignIn('my-plainhand.example.test/'), { ok: true });
  });
  assert.equal(chrome.store.site, SITE);
  assert.equal(chrome.store.token, 'access-1');
});
