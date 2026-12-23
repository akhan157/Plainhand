import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fixture, ready, posting, fakePrint, memory } from './fixture.mjs'
import { save, approved, deliver, view, store, refreshFacts, addJob } from '../src/core/store.mjs'
import {
  extractRequirements,
  evaluate,
  selectEvidence,
  compose,
  audit,
  review,
  flatten,
  node,
  change,
  fact,
} from '../src/core/evidence.mjs'
import { matches, postingKey, discover, track, insights } from '../src/core/jobs.mjs'
import { printHTML, sheet, printPages } from '../src/core/page.mjs'
import { service } from '../src/core/service.mjs'
const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'plainhand-tests-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
test('workspace persists serialized mutations, failed transactions roll back', async (t) => {
  const dir = temp(t),
    db = store(dir)
  await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      db.update(async (s) => {
        await Promise.resolve()
        s.exclusions.push(String(i))
      }),
    ),
  )
  await assert.rejects(
    db.update((s) => {
      s.exclusions = []
      throw Error('rollback')
    }),
  )
  const snapshot = db.read()
  snapshot.exclusions.pop()
  assert.equal(store(dir).read().exclusions.length, 10)
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'workspace.json')).mode & 0o777, 0o600)
})
test('corrupt workspace fails closed without overwriting', (t) => {
  const dir = temp(t),
    file = join(dir, 'workspace.json')
  writeFileSync(file, '{broken')
  assert.throws(() => store(dir))
  assert.equal(readFileSync(file, 'utf8'), '{broken')
})
test('master facts retain IDs, normalized quotation and exact metrics', () => {
  const f = fact({
    kind: 'Projects',
    quote: '“Rain” – 15%   faster',
    project: 'Rain',
    ownership: 'Contributor',
  })
  assert.deepEqual(f.metrics, ['15%'])
  assert.equal(audit({ sourceId: f.id, text: '"Rain" - 15% faster' }, [f]).badge, 'Verified')
  assert.equal(fact({ ...f, quote: 'changed' }, f.id).id, f.id)
})
test('manual and accepted AI edits recalibrate against the source', async () => {
  const s = await ready(),
    p = s.jobs[0].packet,
    n = flatten(p.resume).find((n) => n.kind === 'bullet')
  change(p.resume, n.id, 'edit', 'Helped build robots.')
  assert.equal(audit(n, s.facts).badge, 'Edited by you')
  for (const action of ['edit', 'suggest']) {
    change(p.resume, n.id, action, 'Led 50 people.')
    assert.equal(audit(n, s.facts).badge, 'Needs check')
    assert.equal(review(p, s.facts).calibration, 'stretched')
  }
})
test('structure edits reorder, exclude, add, delete without touching master facts', async () => {
  const s = await ready(),
    p = s.jobs[0].packet,
    original = structuredClone(s.facts)
  const section = p.resume[0],
    role = section.children[0],
    bullet = role.children[0]
  change(p.resume, section.id, 'down')
  assert.equal(p.resume.at(-1), section)
  change(p.resume, role.id, 'add', 'Another line')
  change(p.resume, bullet.id, 'down')
  assert.equal(role.children[1], bullet)
  change(p.resume, role.id, 'toggle')
  assert.doesNotMatch(printHTML(p, 'resume', s.contact), /Built robots/)
  change(p.resume, role.id, 'toggle')
  change(p.resume, bullet.id, 'delete')
  assert.equal(role.children.length, 1)
  assert.deepEqual(s.facts, original)
})
test('selection ranks requirements, budgets groups and retains excluded originals', () => {
  const s = fixture(),
    j = s.jobs[0]
  s.facts.unshift(fact({ kind: 'Education', quote: 'Poetry' }))
  const plan = selectEvidence(j, s.facts, 4)
  assert.equal(plan.ranked[0].id, s.facts[1].id)
  assert.equal(plan.ranked.filter((r) => r.included).length, 1)
  const p = compose(j, s.facts, plan)
  assert.ok(flatten(p.resume, true).length > flatten(p.resume).length)
  assert.equal(j.fit.requirements[1].kind, 'preferred')
  assert.equal(j.fit.requirements[1].evidence[0].id, s.facts[2].id)
})
test('manual evidence mapping can explicitly reject a false match', () => {
  const s = fixture()
  assert.equal(evaluate([{ text: 'Robots', kind: 'must', manualIds: [] }], s.facts).score, 0)
  assert.equal(evaluate([{ text: 'Mechanics', kind: 'must', manualIds: [s.facts[1].id] }], s.facts).score, 5)
})
test('hard blockers refuse manual selection, auto preparation and delivery', async () => {
  const s = fixture(),
    j = s.jobs[0]
  j.fit = evaluate(extractRequirements('Hard blocker: onsite only'), s.facts)
  const invoke = service({ db: memory(s), print: fakePrint })
  assert.throws(() => selectEvidence(j, s.facts), /blocker/)
  await assert.rejects(invoke('prepare', view(s).jobs[0]), /blocker/)
  assert.equal(await invoke('auto'), 0)
  assert.throws(() => deliver(s, j), /blocker/)
})
test('auto preparation leaves existing work intact and rejects stale writes', async () => {
  const s = fixture(),
    invoke = service({ db: memory(s), print: fakePrint })
  const ref = view(s).jobs[0]
  assert.equal(await invoke('auto'), 1)
  assert.equal(await invoke('auto'), 0)
  await assert.rejects(invoke('save', { ...ref, packet: s.jobs[0].packet }), /Reload/)
})
test('unrelated additions stay fresh, linked source changes revoke approval', async () => {
  const s = await ready(),
    j = s.jobs[0]
  refreshFacts(s, [...s.facts, fact({ kind: 'Experience', quote: 'Extra unrelated story' })])
  assert.ok(approved(s, j))
  const changed = structuredClone(s.facts)
  changed[0].quote = 'Updated source'
  refreshFacts(s, changed)
  assert.ok(!approved(s, j))
  assert.throws(() => deliver(s, j))
})
for (const key of ['name', 'phone', 'links', 'location', 'email'])
  test(key + ' participates in both artifact identities', async () => {
    const s = await ready(),
      j = s.jobs[0],
      old = structuredClone(j)
    s.contact[key] = 'Updated'
    assert.equal(view(s).jobs[0].stale, true)
    assert.throws(() => deliver(s, j))
    await save(s, j, j.packet, fakePrint, { approve: true, ack: true })
    assert.notEqual(j.pdfHash, old.pdfHash)
    assert.notEqual(j.coverPdfHash, old.coverPdfHash)
    assert.ok(approved(s, j))
  })
test('a failed second render preserves both approved artifacts', async () => {
  const s = await ready(),
    j = s.jobs[0],
    before = structuredClone(j)
  let calls = 0
  await assert.rejects(
    save(s, j, j.packet, (html) => {
      if (++calls === 2) throw Error('print failed')
      return fakePrint(html)
    }),
  )
  assert.deepEqual(j, before)
})
test('the renderer sees no file bytes, token hashes or historical snapshots', async () => {
  const s = await ready()
  s.connections.push({ origin: 'browser', hash: 'private hash' })
  track(s, s.jobs[0], 'Applied')
  const safe = JSON.stringify(view(s))
  assert.doesNotMatch(safe, /private hash|"history"|"files"|"events"/)
})
test('studio and print use identical content and escape markup', async () => {
  const s = await ready(),
    p = s.jobs[0].packet
  p.resume.push(node('bullet', '<script>evil()</script>'))
  const html = printHTML(p, 'resume', s.contact)
  assert.ok(html.includes(sheet(p, 'resume', s.contact)))
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /&lt;script&gt;/)
  p.layout.resume.font = '10;bad'
  assert.throws(() => printHTML(p, 'resume', s.contact))
})
test('headless printer interface passes real CSS page sizing and print options', async () => {
  const calls = []
  const result = await printPages(
    {
      loadURL: async (url) => calls.push(url),
      executeJavaScript: async () => ({ pages: 2 }),
      printToPDF: async (opts) => {
        calls.push(opts)
        return Buffer.from('%PDF-')
      },
    },
    '<p>ok</p>',
  )
  assert.match(calls[0], /^data:text\/html/)
  assert.equal(calls[1].preferCSSPageSize, true)
  assert.equal(result.pages, 2)
})
test('discovery respects phrase boundaries, comma alternatives and multi-token locations', () => {
  assert.ok(
    matches(
      { title: 'Senior AI Engineer', location: 'Remote - US' },
      { title: 'AI', location: 'Boston, remote' },
    ),
  )
  assert.ok(!matches({ title: 'Chair', location: 'Boston' }, { title: 'AI', location: 'Boston, remote' }))
  assert.ok(
    matches(
      { title: 'C++ Engineer', location: 'New York, NY' },
      { title: 'C++', location: 'new york ny, Boston' },
    ),
  )
  assert.ok(!matches({ title: 'C++ Engineer', location: 'York' }, { title: 'C++', location: 'new york' }))
})
test('discovery discloses limits, retains IDs, and never guesses gone or reposted', async () => {
  const rows = [1, 2].map((id) => ({
    id,
    title: 'Engineer',
    absolute_url: 'https://example.invalid/jobs/' + id,
    requisition_id: 'R' + id,
  }))
  const result = await discover(
    { company: 'River', url: 'https://job-boards.greenhouse.io/river', limit: 1 },
    { fetchJson: async () => ({ jobs: rows }) },
  )
  assert.equal(result.total, 2)
  assert.equal(result.partial, true)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].requisitionId, 'R1')
  const s = fixture()
  addJob(s, result.items[0])
  assert.equal(s.jobs[0].postingId, result.items[0].postingId)
  assert.equal(addJob(s, { ...result.items[0], url: 'https://example.invalid/new' }).saved, false)
  assert.doesNotMatch(JSON.stringify(result), /gone|reposted/i)
})
test('posting keys distinguish opaque IDs and routes while matching tracking variants', () => {
  assert.equal(
    postingKey(posting.url),
    postingKey('https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345'),
  )
  assert.equal(postingKey(posting.url + '?utm_source=web'), postingKey(posting.url))
  assert.notEqual(postingKey('https://example.invalid/?id=A'), postingKey('https://example.invalid/?id=a'))
  assert.notEqual(
    postingKey('https://example.invalid/#/roles/1'),
    postingKey('https://example.invalid/#/roles/2'),
  )
  assert.throws(() => postingKey('http://example.invalid/'))
})
test('history snapshots remain immutable, silence matures, reversal excludes outcomes', async () => {
  const s = await ready(),
    j = s.jobs[0]
  track(s, j, 'Applied', 1)
  const snapshot = structuredClone(s.history[0])
  assert.equal(insights(s, 2).rate, null)
  assert.equal(insights(s, 15 * 86400000).silent, 1)
  assert.equal(insights(s, 15 * 86400000).rate, 0)
  track(s, j, 'Interview', 3)
  track(s, j, 'Rejected', 4)
  j.title = 'Revised'
  s.contact.email = 'different'
  assert.equal(insights(s).rate, 100)
  track(s, j, 'Undo', 5)
  assert.equal(insights(s).submitted, 0)
  assert.equal(insights(s).interviews, 0)
  track(s, j, 'Applied', 6)
  assert.deepEqual(s.history[0], snapshot)
  assert.equal(insights(s).submitted, 1)
  assert.equal(insights(s).interviews, 0)
})
test('Manual Kit verifies again after the folder chooser returns', async () => {
  const s = await ready()
  let written = false
  const invoke = service({
    db: memory(s),
    host: {
      choose() {
        s.jobs[0].files.cover = 'corrupt'
        return 'folder'
      },
      download() {
        written = true
      },
    },
  })
  await assert.rejects(invoke('download', view(s).jobs[0]), /integrity/)
  assert.equal(written, false)
})
test('accepted answer and source claims remain reviewable after approval', async () => {
  const s = await ready(),
    j = s.jobs[0]
  const packet = structuredClone(j.packet)
  packet.answers.push({ id: 'a', text: 'Led 500 people', author: 'ai', reviewed: true })
  await save(s, j, packet, fakePrint, { approve: true, ack: true })
  assert.equal(j.review.calibration, 'stretched')
  assert.ok(j.review.warnings.length)
  assert.equal(j.review.checks.find((n) => n.id === 'a').badge, 'Needs check')
})

test('contact save revokes approval before printing, refreshes both files and preserves submissions', async () => {
  const s = await ready(),
    j = s.jobs[0]
  track(s, j, 'Applied')
  const snapshot = structuredClone(s.history[0])
  const invoke = service({
    db: memory(s),
    print: async (html) => {
      assert.equal(j.approval, null)
      return fakePrint(html)
    },
  })
  await invoke('contact', { ...s.contact, email: 'changed@example.invalid' })
  assert.notEqual(snapshot.job.pdfHash, j.pdfHash)
  assert.notEqual(snapshot.job.coverPdfHash, j.coverPdfHash)
  assert.deepEqual(s.history[0], snapshot)
  assert.equal(approved(s, j), false)
})
test('a failed contact rebuild keeps new contact data and blocks old files', async () => {
  const s = await ready()
  const invoke = service({
    db: memory(s),
    print: () => {
      throw Error('failure')
    },
  })
  assert.match(await invoke('contact', { ...s.contact, phone: '555-0100' }), /stale/)
  assert.equal(s.contact.phone, '555-0100')
  assert.throws(() => deliver(s, s.jobs[0]), /approve/)
})
test('including one omitted achievement restores its enclosing role', () => {
  const s = fixture(),
    j = s.jobs[0]
  s.facts.push(fact({ kind: 'Experience', role: 'Second role', quote: 'Another project' }))
  const p = compose(j, s.facts, selectEvidence(j, s.facts, 4))
  const line = flatten(p.resume, true).find((n) => n.text === 'Another project')
  change(p.resume, line.id, 'toggle')
  assert.match(printHTML(p, 'resume', s.contact), /Another project/)
})
