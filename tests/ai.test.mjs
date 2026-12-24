import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { MemoryStorage } from '../core/storage.mjs';
import { createSecretStore } from '../core/ai/secrets.mjs';
import { DIRECT, cleanKey } from '../core/ai/direct.mjs';
import { parseReply } from '../core/ai/gateway.mjs';
import { createChatgptLogin, pkceChallenge } from '../core/ai/chatgpt-login.mjs';
import { downloadProgram, platformSuffix, resolveBuild } from '../core/ai/package-download.mjs';
import { createConnectors } from '../core/ai/connectors.mjs';
import { testApp, testCrypt } from './helpers/fixtures.mjs';

const sse = events => new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
const anthropicReply = (text, stop = 'end_turn') => sse([{ type: 'message_start', message: { model: 'claude-opus-5-6', usage: { input_tokens: 7 } } }, ...text.match(/.{1,4}/gs).map(t => ({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } })), { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 3 } }]);
const KEY = 'sk-ant-test-0123456789abcdef';

test('Keys are sealed on disk, and with no keychain they are kept in memory only', async () => {
  const storage = new MemoryStorage(), sealed = createSecretStore({ storage, crypt: testCrypt }); assert.deepEqual(await sealed.set('key-openai', KEY), { saved: true });
  assert.ok(!(await storage.read('secrets/key-openai.json')).toString().includes(KEY)); assert.equal(await sealed.get('key-openai'), KEY);
  const bare = new MemoryStorage(), open = createSecretStore({ storage: bare, crypt: { available: async () => false } }); assert.deepEqual(await open.set('key-openai', KEY), { saved: false });
  assert.equal(bare.files.size, 0); assert.equal(await open.get('key-openai'), KEY); await assert.rejects(open.set('../x', 'y'));
});
test('Claude: the request is streamed, current, and carries the key only in its header', async () => {
  let seen; const fetchImpl = async (url, init) => { seen = { url, ...init, body: JSON.parse(init.body) }; return anthropicReply('{"ok":true}'); };
  const out = await DIRECT.anthropic.complete({ key: KEY, system: 's', user: 'u', fetchImpl }); assert.deepEqual([out.text, out.usage.input, out.usage.output], ['{"ok":true}', 7, 3]);
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages'); assert.equal(seen.headers['x-api-key'], KEY); assert.equal(seen.body.model, 'claude-opus-5-6'); assert.equal(seen.body.stream, true); assert.equal(seen.body.output_config.effort, 'medium'); assert.equal(seen.body.fallbacks, 'default');
  for (const gone of ['temperature', 'top_p', 'top_k', 'thinking']) assert.ok(!(gone in seen.body)); assert.ok(!JSON.stringify(seen.body).includes(KEY));
});
test('Claude: a refusal, a cut-off answer and a bad key each say what happened', async () => {
  const ask = response => DIRECT.anthropic.complete({ key: KEY, system: 's', user: 'u', fetchImpl: async () => response });
  await assert.rejects(ask(anthropicReply('x', 'refusal')), e => e.code === 'declined'); await assert.rejects(ask(anthropicReply('x', 'max_tokens')), e => e.code === 'cut');
  await assert.rejects(ask(new Response(`{"error":{"message":"invalid x-api-key ${KEY}"}}`, { status: 401 })), e => e.code === 'key' && !e.message.includes(KEY)); await assert.rejects(ask(new Response('{}', { status: 529 })), e => e.code === 'busy');
  await assert.rejects(DIRECT.anthropic.complete({ key: KEY, system: 's', user: 'u', fetchImpl: async () => { throw new TypeError('fetch failed'); } }), e => e.code === 'network');
});
test('OpenAI and Gemini: JSON in, JSON out, key in the header only', async () => {
  const seen = [], replies = { 'api.openai.com': { choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }], model: 'gpt-x', usage: { prompt_tokens: 1, completion_tokens: 2 } }, 'generativelanguage.googleapis.com': { candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: 'no' }, { text: '{"ok":true}' }] } }] } };
  const fetchImpl = async (url, init) => { seen.push({ url, init }); return Response.json(replies[new URL(url).hostname]); };
  for (const id of ['openai', 'gemini']) assert.equal((await DIRECT[id].complete({ key: KEY, model: 'm-1', system: 's', user: 'u', fetchImpl })).text, '{"ok":true}');
  for (const { url, init } of seen) { assert.ok(!url.includes(KEY)); assert.ok(!init.body.includes(KEY)); assert.ok(JSON.stringify(init.headers).includes(KEY)); }
});
test('The newest general model is chosen from what the account offers', () => {
  const list = (...ids) => ids.map(id => ({ id }));
  assert.equal(DIRECT.openai.choose(list('gpt-5-mini', 'gpt-5.2', 'gpt-10', 'gpt-9-preview')), 'gpt-10'); assert.equal(DIRECT.gemini.choose(list('gemini-2.5-pro', 'gemini-3-flash', 'gemini-3-pro')), 'gemini-3-pro'); assert.equal(DIRECT.anthropic.choose(list('claude-haiku-5-5', 'claude-opus-5-6')), 'claude-opus-5-6');
});
test('A key is tested before it is kept', async () => {
  let ok = false; const fetchImpl = async url => { if (/models/.test(url)) return Response.json({ data: [{ id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6' }] }); return ok ? anthropicReply('{"ok":true}') : new Response('{"error":{"message":"credit balance is too low"}}', { status: 400 }); };
  const t = await testApp({ resume: false, fetchImpl }); await assert.rejects(t.run('ai.key', { provider: 'anthropic', key: KEY }), /no credit/); assert.equal(await t.gateway.hasKey('anthropic'), false);
  ok = true; const out = await t.run('ai.key', { provider: 'anthropic', key: ` ${KEY}\n` }); assert.equal(out.provider, 'anthropic'); assert.equal(out.saved, true); assert.ok(!JSON.stringify(out).includes(KEY));
  assert.ok(!(await t.storage.read('workspace.json')).toString().includes(KEY)); assert.ok(!JSON.stringify(await t.run('export')).includes(KEY)); assert.equal((await t.run('ai.remove', { provider: 'anthropic' })).provider, null); assert.throws(() => cleanKey('hello world'));
});
test('Replies wrapped in prose or fences are still read', () => {
  assert.deepEqual(parseReply('```json\n{"a":{"b":"}"}}\n```'), { a: { b: '}' } }); assert.deepEqual(parseReply('Here: {"a":1} and {"b":2}'), { a: 1 }); assert.throws(() => parseReply('no'), e => e.code === 'unreadable');
});
test('Sign in with ChatGPT: browser OAuth with PKCE, state and nonce, no terminal', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), b64 = v => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url'); let nonce, form;
  const fetchImpl = async (url, init) => {
    if (/openid-configuration/.test(url)) return Response.json({ jwks_uri: 'https://auth.openai.com/jwks', revocation_endpoint: 'https://auth.openai.com/revoke' }); if (/jwks/.test(url)) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k' }] }); if (/revoke/.test(url)) return Response.json({});
    if (/oauth\/token/.test(url)) { form = new URLSearchParams(init.body); const head = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ iss: 'https://auth.openai.com', aud: 'client_1', exp: Date.now() / 1000 + 600, nonce, sub: 'u', email: 'riley@example.com' })}`; return Response.json({ access_token: 'at-secret', refresh_token: 'rt-secret', expires_in: 3600, scope: 'openid chatgpt.tokens.use.direct', id_token: `${head}.${sign('sha256', Buffer.from(head), privateKey).toString('base64url')}` }); }
    if (/v1\/models/.test(url)) return Response.json({ models: [{ slug: 'gpt-test', visibility: 'list' }] });
    assert.equal(init.headers.Authorization, 'Bearer at-secret'); return sse([{ type: 'response.output_text.delta', delta: '{"ok"' }, { type: 'response.completed', response: { model: 'gpt-test', usage: { input_tokens: 1, output_tokens: 2 }, output: [{ content: [{ type: 'output_text', text: '{"ok":true}' }] }] } }]);
  };
  const storage = new MemoryStorage(), login = createChatgptLogin({ secrets: createSecretStore({ storage, crypt: testCrypt }), fetchImpl, port: 0 }), url = new URL((await login.start()).url), q = url.searchParams; nonce = q.get('nonce');
  assert.equal(url.origin, 'https://auth.openai.com'); assert.equal(q.get('code_challenge_method'), 'S256'); assert.match(q.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.equal((await fetch(`${q.get('redirect_uri')}?code=x&state=forged`)).status, 400); await (await fetch(`${q.get('redirect_uri')}?code=abc&client_id=client_1&state=${q.get('state')}`)).text();
  assert.equal(pkceChallenge(form.get('code_verifier')), q.get('code_challenge')); assert.equal((await login.status()).status, 'signed-in'); assert.equal((await login.complete({ system: 's', user: 'u' })).text, '{"ok":true}');
  for (const bytes of storage.files.values()) assert.ok(!/at-secret|rt-secret/.test(bytes.toString())); await login.signOut(); assert.equal((await login.status()).status, 'signed-out'); login.close();
});

const tar = files => { const parts = []; for (const [name, body, mode = 0o644, type = '0'] of files) { const h = Buffer.alloc(512), data = Buffer.from(body); h.write(name, 0); h.write(mode.toString(8).padStart(7, '0'), 100); h.write(data.length.toString(8).padStart(11, '0'), 124); h.write(type, 156); h.write('ustar', 257); parts.push(h, data, Buffer.alloc((512 - data.length % 512) % 512)); } return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)])); };
const registry = (bytes, integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`) => async url => /\.tgz$/.test(url) ? new Response(bytes) : Response.json(/latest$/.test(url) && !/linux/.test(url) ? { version: '1.0.0', optionalDependencies: { '@x/tool-linux-x64': '1.0.0' } } : { dist: { tarball: 'https://registry.npmjs.org/t.tgz', integrity } });
test('The optional connector downloads one verified program without npm', async context => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ph-dl-')); context.after(() => rm(dir, { recursive: true, force: true })); const good = tar([['package/bin/tool', 'x'.repeat(3000), 0o755], ['package/README.md', 'hi'], ['package/link', '', 0o777, '2']]);
  const out = await downloadProgram('@x/tool', path.join(dir, 'a'), { fetchImpl: registry(good), suffix: '-linux-x64' }); assert.equal((await readFile(path.join(out.path, 'bin/tool'))).length, 3000); if (process.platform !== 'win32') assert.ok((await stat(path.join(out.path, 'bin/tool'))).mode & 0o100); await assert.rejects(stat(path.join(out.path, 'link')));
  await assert.rejects(downloadProgram('@x/tool', path.join(dir, 'b'), { fetchImpl: registry(good, `sha512-${'A'.repeat(86)}==`), suffix: '-linux-x64' }), /checksum/); await assert.rejects(downloadProgram('@x/tool', path.join(dir, 'c'), { fetchImpl: registry(tar([['package/../../../evil', 'x']])), suffix: '-linux-x64' }), /bad path/);
  await assert.rejects(resolveBuild('@x/tool', { fetchImpl: registry(good), suffix: '-plan9-mips' }), /no version/); assert.equal(platformSuffix({ platform: 'darwin', arch: 'arm64' }), '-darwin-arm64');
});
test('The connector runs with no tools, no saved session and the prompt on stdin', async context => {
  const root = await mkdtemp(path.join(tmpdir(), 'ph-cn-')); context.after(() => rm(root, { recursive: true, force: true })); const { mkdir, writeFile } = await import('node:fs/promises'), exe = process.platform === 'win32' ? '.exe' : ''; await mkdir(path.join(root, 'claude-cli/program'), { recursive: true }); await writeFile(path.join(root, `claude-cli/program/claude${exe}`), ''); let seen;
  const c = createConnectors({ root, run: async (file, args, options) => { seen = { args, options }; return { stdout: JSON.stringify({ result: '{"ok":true}', usage: { input_tokens: 1, output_tokens: 1 } }) }; } });
  assert.equal((await c.complete('claude-cli', { system: 'SYS', user: 'PROMPT' })).text, '{"ok":true}'); assert.equal(seen.options.input, 'PROMPT'); assert.ok(!seen.args.includes('PROMPT')); assert.equal(seen.args[seen.args.indexOf('--tools') + 1], ''); assert.ok(seen.args.includes('--no-session-persistence')); assert.ok(!('CLAUDECODE' in seen.options.env));
  await assert.rejects(c.complete('codex-cli', { system: 's', user: 'u' }), /Set up your codex subscription/);
});
test('Subscription connectors stay hidden until asked for', async () => {
  const connectors = { has: () => true, status: async id => ({ id, state: 'absent' }), close() {} }, t = await testApp({ resume: false, connectors }); assert.deepEqual((await t.run('connections')).connectors, []); await t.run('settings.save', { advancedConnections: true }); assert.equal((await t.run('connections')).connectors.length, 3);
});
