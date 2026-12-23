import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync, sign } from 'node:crypto'
import { fixture, ready, memory } from './fixture.mjs'
import { connections, vault } from '../src/ai/connections.mjs'
import { guard, draft, suggest } from '../src/ai/prompt.mjs'
import { createLocalChatgpt, pkceChallenge, verifyIdToken } from '../src/ai/chatgpt-local.mjs'
import { CHATGPT_PLAN_SCOPE, CHATGPT_ISSUER, createTokenStore } from '../src/ai/chatgpt-agent.mjs'
import { service } from '../src/core/service.mjs'
import { flatten, review } from '../src/core/evidence.mjs'
function fakeVault() {
  const map = new Map()
  return {
    write: (id, x) => map.set(id, x),
    read: (id, other) => map.get(id) ?? other,
    remove: (id) => map.delete(id),
    has: (id) => map.has(id),
  }
}
test('safeStorage adapter encrypts only via OS, refuses basic_text or unavailable storage', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'synthetic-keys-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const os = {
    isEncryptionAvailable: () => true,
    encryptString: (v) => Buffer.from(v).reverse(),
    decryptString: (b) => b.reverse().toString(),
  }
  const v = vault(dir, os)
  v.write('openai', 'example-key')
  assert.ok(!readFileSync(join(dir, 'openai.key'), 'utf8').includes('example-key'))
  assert.equal(v.read('openai'), 'example-key')
  assert.throws(() => v.read('../secret'))
  os.getSelectedStorageBackend = () => 'basic_text'
  assert.throws(() => v.write('openai', 'x'))
  os.isEncryptionAvailable = () => false
  assert.throws(() => v.read('openai'))
  v.remove('openai')
  assert.equal(v.has('openai'), false)
})
for (const id of ['openai', 'anthropic', 'gemini'])
  test(id + ' key form, model selection, privacy check and forgetting key', async () => {
    const secrets = fakeVault(),
      state = fixture()
    let sent = 0
    const ai = connections(secrets, async (url, opts) => {
      sent++
      assert.doesNotMatch(url, /fake-key/)
      assert.match(JSON.stringify(opts.headers), /fake-key/)
      assert.ok((url + opts.body).includes('example-model'))
      const text = '{"text":"Ok"}'
      return Response.json({
        choices: [{ message: { content: text } }],
        content: [{ text }],
        candidates: [{ content: { parts: [{ text }] } }],
      })
    })
    const invoke = service({ db: memory(state), host: { port: 1 }, secrets, ai })
    await invoke('provider', { id, key: 'fake-key', model: 'example-model' })
    assert.doesNotMatch(JSON.stringify(await invoke('state')), /fake-key/)
    assert.deepEqual(await ai.ask(state, { passage: 'Example draft' }), { text: 'Ok' })
    state.exclusions = ['private words']
    await assert.rejects(ai.ask(state, { evaluations: [{ prior: 'PRIVATE   words' }] }), /privacy/)
    await assert.rejects(ai.ask(state, { roleAnswers: ['private\nwords'] }), /privacy/)
    state.exclusions = ['example-model']
    await assert.rejects(ai.ask(state, { passage: 'Hello' }), /privacy/)
    assert.equal(sent, 1)
    await invoke('forget', { id })
    assert.equal(secrets.has(id), false)
  })
test('nested serialized data and curly quotes cannot smuggle blocked phrases', () => {
  const payload = JSON.stringify({ previous: JSON.stringify({ text: 'Some “Secret”\nWords' }) })
  assert.throws(() => guard(payload, ['some "secret" words']), /privacy/)
})
test('targeted edit includes only selected evidence and cannot overwrite another passage', async () => {
  const s = await ready(),
    j = s.jobs[0],
    p = j.packet,
    n = flatten(p.resume).find((n) => n.kind === 'bullet')
  const original = structuredClone(p)
  const result = await suggest(s, j, n, 'Tighten', async (_, payload) => {
    assert.equal(payload.evidence.length, 1)
    assert.doesNotMatch(JSON.stringify(payload), /jordan@example/)
    return { text: 'Built 15 robots.', other: 'Ignore this.' }
  })
  assert.equal(result.text, 'Built 15 robots.')
  assert.deepEqual(p, original)
})
test('draft keeps manually edited lines and a valid first pass after a retry error', async () => {
  const s = await ready(),
    j = s.jobs[0],
    p = j.packet
  Object.assign(p.cover[1], { author: 'user', text: 'My hand-edited opening.' })
  let calls = 0
  const result = await draft(s, j, p, async (_, payload) => {
    if (calls++) throw Error('retry failed')
    return { lines: payload.lines.map((n) => ({ ...n, text: n.text + ' Revised.' })) }
  })
  assert.equal(result.cover[1].text, 'My hand-edited opening.')
  assert.ok(result.cover[2].text.endsWith('Revised.'))
  assert.equal(result.notices.length, 1)
  assert.ok(!p.cover[2].text.endsWith('Revised.'))
})
test('humanizer keeps safe edits independently of invented numbers', async () => {
  const s = await ready(),
    j = s.jobs[0],
    p = j.packet
  const result = await draft(s, j, p, async (_, payload) => ({
    lines: payload.lines.map((n) => ({
      id: n.id,
      text: n.sourceId ? 'Increased to 90%.' : 'Thank you for your time.',
    })),
  }))
  assert.equal(result.cover[2].text, p.cover[2].text)
  assert.equal(result.cover[1].text, 'Thank you for your time.')
  assert.ok(review(result, s.facts).warnings.some((w) => w.includes('unverified')))
})
test('OAuth callback binds state, PKCE, signed nonce, scope and one-shot exchange to loopback', async (t) => {
  const workspace = fakeVault()
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const keys = { keys: [publicKey.export({ format: 'jwk' })] }
  const encode = (v) => Buffer.from(JSON.stringify(v)).toString('base64url')
  let params, idToken, request
  const chat = createLocalChatgpt({
    workspace,
    port: 0,
    fetchImpl: async (url, opts) => {
      if (url.endsWith('/token')) {
        const body = new URLSearchParams(opts.body)
        assert.equal(pkceChallenge(body.get('code_verifier')), params.get('code_challenge'))
        const signed =
          encode({ alg: 'ES256' }) +
          '.' +
          encode({
            nonce: params.get('nonce'),
            iss: CHATGPT_ISSUER,
            sub: 'synthetic',
            aud: 'test-client',
            exp: Math.floor(Date.now() / 1000) + 3600,
          })
        idToken =
          signed +
          '.' +
          sign('sha256', Buffer.from(signed), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString(
            'base64url',
          )
        return Response.json({
          access_token: 'fake-access',
          refresh_token: 'fake-refresh',
          scope: CHATGPT_PLAN_SCOPE,
          id_token: idToken,
        })
      }
      if (url.endsWith('/openid-configuration'))
        return Response.json({ jwks_uri: 'https://auth.openai.com/keys' })
      if (url.endsWith('/keys')) return Response.json(keys)
      if (url.endsWith('/models')) return Response.json({ data: [{ id: 'fake-model' }] })
      if (url.endsWith('/responses')) {
        request = JSON.parse(opts.body)
        return new Response(
          'data: ' +
            JSON.stringify({
              type: 'response.completed',
              response: { output: [{ content: [{ type: 'output_text', text: '{"text":"ready"}' }] }] },
            }) +
            '\n\n',
        )
      }
      throw Error('Unexpected request')
    },
  })
  t.after(() => chat.close())
  params = new URL((await chat.start()).url).searchParams
  const redirect = params.get('redirect_uri')
  assert.equal(new URL(redirect).hostname, '127.0.0.1')
  assert.equal((await fetch(redirect + '?state=wrong')).status, 400)
  const result = await fetch(redirect + '?client_id=test-client&code=fictional&state=' + params.get('state'))
  assert.match(await result.text(), /using your ChatGPT plan/)
  assert.equal((await chat.status()).status, 'signed-in')
  assert.throws(
    () => verifyIdToken(idToken, keys, { issuer: CHATGPT_ISSUER, audience: 'test-client', nonce: 'wrong' }),
    /nonce/,
  )
  assert.deepEqual(await chat.agent(null, 'test'), { text: 'ready' })
  assert.equal(request.store, false)
  await chat.signOut()
  assert.equal((await chat.status()).status, 'signed-out')
})
test('refresh serializes rotating tokens and checks plan scope', async () => {
  const workspace = fakeVault()
  let count = 0
  const tokens = createTokenStore({
    workspace,
    fetchImpl: async () => {
      count++
      return Response.json({ access_token: 'fresh', refresh_token: 'rotated', scope: CHATGPT_PLAN_SCOPE })
    },
  })
  await tokens.save({ clientId: 'client', accessToken: 'old', refreshToken: 'old-refresh', expiresAt: 1 })
  assert.deepEqual(await Promise.all([tokens.get(), tokens.get()]), ['fresh', 'fresh'])
  assert.equal(count, 1)
  assert.equal((await tokens.revocation()).refreshToken, 'rotated')
})

test('managed connector extracts a verified executable and rejects a damaged archive', async (t) => {
  const { install } = await import('../src/ai/managed.mjs')
  const { c } = await import('tar')
  const { mkdirSync, writeFileSync, existsSync } = await import('node:fs')
  const { createHash } = await import('node:crypto')
  const dir = mkdtempSync(join(tmpdir(), 'plainhand-connector-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'package'))
  writeFileSync(join(dir, 'package', 'example'), 'fictional connector')
  const archive = join(dir, 'test.tgz')
  await c({ cwd: dir, file: archive, gzip: true }, ['package'])
  const bytes = readFileSync(archive),
    integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  const file = join(dir, 'connector')
  const spec = { name: 'example', file, build: { tarball: 'https://example.invalid', integrity } }
  await assert.rejects(
    install(dir, spec, async () => new Response('bad')),
    /integrity/,
  )
  assert.equal(existsSync(file), false)
  await install(dir, spec, async () => new Response(bytes))
  assert.equal(readFileSync(file, 'utf8'), 'fictional connector')
})
