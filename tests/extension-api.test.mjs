import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { extensionAPI, listen, plan, capture, match } from '../desktop/src/core/extension.mjs'
import { save, sha, approved } from '../desktop/src/core/store.mjs'
import { ready, memory, fakePrint } from '../desktop/tests/fixture.mjs'
import { origin } from './extension-fixture.mjs'
import { normalizeLocal } from '../extension/background/local.js'
const other = 'chrome-extension://' + 'b'.repeat(32)
const verifier = randomBytes(32).toString('base64url')
const challenge = createHash('sha256').update(verifier).digest('base64url')
test('PKCE binds explicit desktop consent, origin, expiration and revocation', async () => {
  const s = await ready()
  let now = 1,
    resolve
  const api = extensionAPI({
    db: memory(s),
    ask: () => new Promise((done) => (resolve = done)),
    now: () => now,
  })
  const { requestId } = await api(origin, null, 'pair/start', { challenge })
  const claim = (id = requestId, value = verifier, caller = origin) =>
    api(caller, null, 'pair/claim', { requestId: id, verifier: value })
  assert.deepEqual(await claim(), { waiting: true })
  await assert.rejects(claim(requestId, 'wrong'))
  await assert.rejects(claim(requestId, verifier, other))
  resolve(true)
  await new Promise((r) => setImmediate(r))
  const { token } = await claim()
  assert.equal(s.connections[0].hash, sha(token))
  await assert.rejects(claim())
  await assert.rejects(api(other, token, 'match', { url: s.jobs[0].url }))
  await api(origin, token, 'disconnect')
  await assert.rejects(api(origin, token, 'match', { url: s.jobs[0].url }))
  const expired = await api(origin, null, 'pair/start', { challenge })
  now += 120001
  await assert.rejects(claim(expired.requestId))
})
test('declining on Desktop never issues a token', async () => {
  const s = await ready()
  const api = extensionAPI({ db: memory(s), ask: async () => false })
  const { requestId } = await api(origin, null, 'pair/start', { challenge })
  await new Promise((r) => setImmediate(r))
  await assert.rejects(api(origin, null, 'pair/claim', { requestId, verifier }), /declined/)
  assert.equal(s.connections.length, 0)
})
test('real loopback server rejects web, missing and invalid origins, serves paired PDFs', async (t) => {
  const s = await ready(),
    j = s.jobs[0]
  const server = await listen(extensionAPI({ db: memory(s), ask: async () => true }), 0)
  t.after(() => server.close())
  const call = (path, caller, body = {}, token = '') =>
    fetch('http://127.0.0.1:' + server.address().port + '/api/extension/' + path, {
      method: 'POST',
      headers: { ...(caller ? { Origin: caller } : {}), Authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    })
  assert.equal(server.address().address, '127.0.0.1')
  for (const web of ['https://example.invalid', 'null', null, 'chrome-extension://bad']) {
    const res = await call('health', web)
    assert.equal(res.status, 403)
    assert.equal(res.headers.get('access-control-allow-origin'), null)
  }
  const { requestId } = await (await call('pair/start', origin, { challenge })).json()
  const { token } = await (await call('pair/claim', origin, { requestId, verifier })).json()
  assert.ok(token)
  const response = await call('file', origin, { jobId: j.id, kind: 'cover', approval: j.approval }, token)
  assert.equal(response.headers.get('content-type'), 'application/pdf')
  assert.equal(sha(Buffer.from(await response.arrayBuffer())), j.coverPdfHash)
})
test('browser normalizes only local addresses', () => {
  assert.equal(normalizeLocal('3210'), 'http://127.0.0.1:3210')
  for (const address of ['https://example.invalid', 'http://127.0.0.1.example.invalid', 'https://localhost'])
    assert.throws(() => normalizeLocal(address))
})
for (const corrupt of ['resume', 'cover'])
  test('corrupt ' + corrupt + ' prevents both file endpoints, planning and recording', async () => {
    const s = await ready(),
      j = s.jobs[0]
    s.connections.push({ origin, hash: sha('pair') })
    const api = extensionAPI({ db: memory(s) })
    j.files[corrupt] = Buffer.from('bad').toString('base64')
    for (const path of ['file', 'plan', 'submitted'])
      for (const kind of ['resume', 'cover'])
        await assert.rejects(
          api(origin, 'pair', path, { jobId: j.id, kind, approval: j.approval, fields: [] }),
          /integrity/,
        )
  })
test('capture before approval never accepts field values or sensitive answers, changes require review', async () => {
  const s = await ready(),
    j = s.jobs[0],
    fields = [
      { key: 'a', type: 'textarea', label: 'Why robotics?', value: 'secret' },
      { key: 'b', type: 'text', label: 'Salary' },
      { key: 'c', type: 'password', label: 'Login' },
    ]
  j.approval = null
  assert.equal(capture(j, fields, s.contact).added, 1)
  assert.equal(capture(j, fields, s.contact).added, 0)
  assert.doesNotMatch(JSON.stringify(j.questions), /secret|Salary|Login/)
  const a = j.packet.answers[0]
  a.text = 'I enjoy building robots.'
  a.author = 'ai'
  await assert.rejects(save(s, j, j.packet, fakePrint, { approve: true, ack: true }), /Review each/)
  a.reviewed = true
  await save(s, j, j.packet, fakePrint, { approve: true, ack: true })
  assert.equal(plan(s, j, fields).answers.a, a.text)
  assert.ok(approved(s, j))
  capture(j, [{ label: 'Where did you hear about us?', type: 'text' }], s.contact)
  assert.equal(approved(s, j), false)
})
test('a changed posting, fragment route or employer never matches an approved plan', async () => {
  const s = await ready(),
    j = s.jobs[0]
  for (const url of [j.url.replace('acme', 'other'), j.url + '#/another', j.url + '?job_id=9'])
    assert.equal(match(s, url).match, null)
})
test('approved plan cannot mix files from two revisions', async () => {
  const s = await ready(),
    j = s.jobs[0]
  s.connections.push({ origin, hash: sha('pair') })
  const api = extensionAPI({ db: memory(s) })
  const { approval } = await api(origin, 'pair', 'plan', { jobId: j.id, fields: [] })
  s.contact.phone = '555-0103'
  await save(s, j, j.packet, fakePrint, { approve: true, ack: true })
  await assert.rejects(api(origin, 'pair', 'file', { jobId: j.id, kind: 'resume', approval }), /approve/)
})
