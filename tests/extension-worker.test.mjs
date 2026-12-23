// E2E swarm #15: the popup's "Save this job", "Fill this page" and "I submitted this"
// actions, run through the real service worker against the real extension API. The
// browser is stubbed: chrome.scripting returns one result per frame, as Chrome does.
import test from 'node:test'
import assert from 'node:assert/strict'
import { approvedWorkspace, callApi, WHY_QUESTION } from './extension-fixture.mjs'

const PAGE = 'https://job-boards.greenhouse.io/acme/jobs/4012345'
const READ = {
  url: PAGE,
  title: 'Apply',
  top: true,
  frames: [],
  // Field shape exactly as extension/content/fill.js read() returns it.
  fields: [
    { id: 'co0', label: 'First Name', type: 'text', required: true, options: [], filled: false },
    { id: 'co1', label: 'Email', type: 'email', required: true, options: [], filled: false },
    { id: 'co2', label: WHY_QUESTION, type: 'textarea', required: false, options: [], filled: false },
    { id: 'co3', label: 'Password', type: 'password', required: false, options: [], filled: false },
  ],
}

// interlock: what the page-world submission hold does ('ok', 'fails', or { blocked: n }
// reported on release; 'top-fails': only the hold on the top page fails). topChallenge:
// the top frame shows a security check. topCheck: 'throws' when Chrome cannot run the
// check there, 'silent' when it answers nothing. fillResult: replaces what the content
// script's fill() returns, or 'throws'. topUrls: the address the top frame's check
// reports on each successive check (default: the address the top frame was read at).
async function worker({
  read = READ,
  reads = null,
  granted = true,
  interlock = 'ok',
  topChallenge = false,
  topCheck = 'ok',
  fillResult = null,
  topUrls = null,
  fillDelay = 0,
} = {}) {
  let checks = 0
  const deps = await approvedWorkspace()
  const storage = { token: 'test-token', site: 'http://127.0.0.1:3210', connection: 'local' }
  let listener = null
  const calls = []
  globalThis.chrome = {
    storage: {
      local: {
        get: async (keys) =>
          Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((k) => [k, storage[k]])),
        set: async (entries) => Object.assign(storage, entries),
      },
    },
    runtime: {
      id: 'plainhand-extension',
      getURL: (path) => 'chrome-extension://plainhand-extension' + path,
      onMessage: {
        addListener: (fn) => {
          listener = fn
        },
      },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
    },
    action: { setBadgeBackgroundColor() {} },
    tabs: { query: async () => [{ id: 7, url: PAGE }] },
    permissions: { contains: async () => granted, request: async () => granted },
    scripting: {
      async executeScript({ target, files: injected, func, args, world }) {
        if (injected) return [{ result: undefined }, { result: undefined }]
        if (world === 'MAIN') {
          calls.push({ main: func.name, target, args })
          if (func.name === 'installFillInterlock') {
            if (interlock === 'fails') throw new Error('Cannot access contents of the page.')
            if (interlock === 'top-fails' && target.frameIds?.[0] === 0)
              throw new Error('Cannot access contents of the page.')
            if (interlock === 'busy')
              return [{ frameId: target.frameIds?.[0] ?? 0, result: { ok: false, reason: 'busy' } }]
            return [{ frameId: target.frameIds?.[0] ?? 0, result: true }]
          }
          return [{ frameId: target.frameIds?.[0] ?? 0, result: { blocked: interlock?.blocked || 0 } }]
        }
        if (!args) {
          calls.push({ check: target })
          if (topCheck === 'throws') throw new Error('Cannot access contents of the page.')
          if (topCheck === 'silent') return [{ frameId: 0, result: null }]
          const readTop = (reads || []).find((r) => r.frameId === 0)?.result?.url || PAGE
          const url = topUrls ? topUrls[Math.min(checks, topUrls.length - 1)] : readTop
          checks++
          return [{ frameId: 0, result: { url, top: true, challenge: topChallenge } }]
        }
        const [method, rest] = args
        calls.push(method)
        // Two frames: the page, and an iframe without the content script.
        if (method === 'posting')
          return [
            {
              frameId: 0,
              result: {
                company: 'Acme Robotics',
                title: 'Mechanical Engineer',
                url: PAGE,
                description: 'Build robots.',
              },
            },
            { frameId: 3, result: null },
          ]
        if (method === 'read')
          return (
            reads || [
              { frameId: 0, result: read },
              { frameId: 3, result: null },
            ]
          )
        // fill: (fields, answers, identity, files)
        const [fields, answers, , files, expected] = args
        calls.push({ fill: fields.map((f) => f.id), files, expected })
        if (fillDelay) await new Promise((resolve) => setTimeout(resolve, fillDelay))
        if (fillResult === 'throws') throw new Error('The frame was removed.')
        if (fillResult) return [{ frameId: 0, result: fillResult }]
        return [
          {
            frameId: 0,
            result: {
              url: PAGE,
              filled: fields.filter((f) => answers[f.id]).map((f) => ({ id: f.id, label: f.label })),
              skipped: [],
              failed: [],
            },
          },
        ]
      },
    },
  }
  globalThis.fetch = async (url, options = {}) => {
    const { pathname, search } = new URL(url)
    if (pathname === '/api/extension/plan') calls.push({ plan: JSON.parse(options.body) })
    const result = await callApi(deps, options.method || 'GET', pathname + search, options.body, {
      authorization: options.headers?.Authorization,
    })
    return new Response(result.raw, {
      status: result.status,
      headers: { 'content-type': result.headers['content-type'] || 'application/json' },
    })
  }
  await import(`../extension/background/service-worker.js?run=${Math.random()}`)
  const send = (
    type,
    sender = { id: 'plainhand-extension', url: 'chrome-extension://plainhand-extension/popup/popup.html' },
  ) => new Promise((resolve) => listener({ type }, sender, resolve))
  return { send, calls, deps }
}

test('Only the popup can start an action: content scripts and other extensions are refused', async () => {
  const { send, calls } = await worker()
  for (const sender of [
    { id: 'plainhand-extension', url: PAGE, tab: { id: 7 } },
    { id: 'someone-else', url: 'chrome-extension://someone-else/popup.html' },
    {},
  ]) {
    const response = await send('save-job', sender)
    assert.equal(response.ok, false)
  }
  assert.deepEqual(calls, [])
})

test('Save this job saves the posting instead of throwing on the frame list', async () => {
  const { send } = await worker()
  const response = await send('save-job')
  assert.doesNotMatch(String(response.error || ''), /filter is not a function/)
  assert.equal(response.ok, true, response.error)
})

test('Fill this page plans with the fields the API understands and fills them', async () => {
  const grouped = ['Education', 'Employment', 'Reference'].map((label, index) => ({
    id: `group${index}`,
    label: 'Email',
    type: 'email',
    required: false,
    options: [],
    filled: false,
    sectionContext: { label, index: 0, count: 1 },
  }))
  const { send, calls } = await worker({ read: { ...READ, fields: [...READ.fields, ...grouped] } })
  const response = await send('fill-page')
  assert.equal(response.ok, true, response.error)
  const { fields } = calls.find((call) => call.plan).plan
  assert.equal(
    fields.some((field) => field.key === 'co3'),
    false,
  )
  const ids = response.result.filled.map((f) => f.id)
  assert.ok(ids.includes('co0') && ids.includes('co1'), `filled ${ids}`)
  for (const field of grouped) {
    assert.deepEqual(fields.find((item) => item.key === field.id).sectionContext, field.sectionContext)
    assert.equal(ids.includes(field.id), false, field.sectionContext.label)
  }
})

test('I submitted this records the matched role', async () => {
  const { send } = await worker()
  const response = await send('mark-submitted')
  assert.equal(response.ok, true, response.error)
})

// Behind the #15 crash, the E2E re-run found three more: the save confirmation printed
// "undefined", files never reached the page (blobToBase64 was missing), and the frame
// permission was requested from the worker, where Chrome refuses it without a gesture.
test('Save this job confirms with the company and title', async () => {
  const { send } = await worker()
  const response = await send('save-job')
  assert.equal(response.result.company, 'Acme Robotics')
  assert.equal(response.result.title, 'Mechanical Engineer')
})

test('Fill this page attaches the approved resume as base64', async () => {
  const read = {
    ...READ,
    fields: [
      ...READ.fields,
      { id: 'co4', label: 'Resume/CV', type: 'file', required: true, options: [], filled: false },
    ],
  }
  const { send, calls } = await worker({ read })
  const response = await send('fill-page')
  assert.equal(response.ok, true, response.error)
  const fill = calls.find((c) => Array.isArray(c?.fill) && c.fill.includes('co4'))
  assert.ok(fill, 'the resume field was sent to the page')
  assert.ok(
    fill.files.resume?.base64 &&
      Buffer.from(fill.files.resume.base64, 'base64').toString().startsWith('%PDF'),
    'the resume bytes arrive intact',
  )
})

test('a form in a frame without access asks the popup to request it, and fills nothing yet', async () => {
  const read = { ...READ, frames: ['https://boards.greenhouse.io/embed/job_app?token=1'] }
  const { send, calls } = await worker({ read, granted: false })
  const response = await send('fill-page')
  assert.equal(response.ok, true, response.error)
  assert.deepEqual(response.result.needsAccess, ['https://boards.greenhouse.io/*'])
  assert.equal(
    calls.some((c) => Array.isArray(c?.fill)),
    false,
    'nothing is filled before access is granted',
  )
})

test('a form in an iframe is matched by its own address, and a page naming another role stops the fill', async () => {
  const EMBED = 'https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345'
  const frame = { ...READ, url: EMBED, top: false }
  // The page around the form is another saved role (the Lever draft): refuse.
  const conflicting = await worker({
    reads: [
      {
        frameId: 0,
        result: {
          url: 'https://jobs.lever.co/beta/8f1e2d3c-1111-2222-3333-444455556666/apply',
          title: 'Beta',
          top: true,
          frames: [EMBED],
          fields: [],
        },
      },
      { frameId: 4, result: frame },
    ],
  })
  const refused = await conflicting.send('fill-page')
  assert.equal(refused.ok, false)
  assert.match(refused.error, /different saved roles/)
  assert.equal(
    conflicting.calls.some((c) => Array.isArray(c?.fill)),
    false,
    'nothing is filled',
  )
  // An employer page that embeds the same Greenhouse posting fills the frame.
  const agreeing = await worker({
    reads: [
      {
        frameId: 0,
        result: {
          url: 'https://careers.acme.example/openings?gh_jid=4012345',
          title: 'Acme',
          top: true,
          frames: [EMBED],
          fields: [],
        },
      },
      { frameId: 4, result: frame },
    ],
  })
  const ok = await agreeing.send('fill-page')
  assert.equal(ok.ok, true, ok.error)
  assert.ok(agreeing.calls.some((c) => Array.isArray(c?.fill)))
})

// Round 3 audit (Codex P0): a page handler that sends the form when Plainhand picks a
// choice. The page-world hold on submit()/requestSubmit() is on for exactly the fill.
const order = (calls) =>
  calls.map((c) => c?.main || (Array.isArray(c?.fill) ? 'fill' : c?.check ? 'check' : null)).filter(Boolean)
const fillCall = (calls) => calls.find((c) => Array.isArray(c?.fill))

test('the page-world submission interlock is installed before the fill and always released after it', async () => {
  const ok = await worker()
  const response = await ok.send('fill-page')
  assert.equal(response.ok, true, response.error)
  assert.deepEqual(order(ok.calls), ['installFillInterlock', 'fill', 'releaseFillInterlock'])
  const main = ok.calls.filter((c) => c?.main)
  assert.deepEqual(
    main.map((c) => c.target),
    [
      { tabId: 7, frameIds: [0] },
      { tabId: 7, frameIds: [0] },
    ],
    'the same document the fill goes to',
  )
  // A fill that throws still releases the hold, so the candidate's own Submit works.
  const broken = await worker({ fillResult: 'throws' })
  const failed = await broken.send('fill-page')
  assert.equal(failed.ok, false)
  assert.deepEqual(order(broken.calls), ['installFillInterlock', 'fill', 'releaseFillInterlock'])
})

test('a submit the page tried during the fill is reported as blocked, and nothing is filled when the hold cannot be set', async () => {
  const blocked = await worker({ interlock: { blocked: 1 } })
  const response = await blocked.send('fill-page')
  assert.equal(response.ok, false)
  assert.match(
    response.error,
    /tried to send the application while Plainhand was filling it\. Plainhand blocked it and stopped/,
  )
  const reported = await worker({
    fillResult: {
      url: PAGE,
      error: 'blocked',
      reason: 'submit-blocked',
      filled: [{ id: 'co0', label: 'First Name' }],
      skipped: [],
      failed: [],
    },
  })
  const partial = await reported.send('fill-page')
  assert.equal(partial.ok, false)
  assert.match(partial.error, /^Entered 1 field, then stopped: Something on this page tried to send/)
  const refused = await worker({ interlock: 'fails' })
  const none = await refused.send('fill-page')
  assert.equal(none.ok, false)
  assert.match(none.error, /could not hold this page's Submit button/)
  assert.equal(
    refused.calls.some((c) => Array.isArray(c?.fill)),
    false,
    'nothing is filled without the hold',
  )
})

test('a security check that stops the fill midway says how many fields were entered', async () => {
  const two = await worker({
    fillResult: {
      url: PAGE,
      error: 'This page has a security check. Complete it yourself, then click Fill this page again.',
      reason: 'security-check',
      filled: [
        { id: 'co0', label: 'First Name' },
        { id: 'co1', label: 'Email' },
      ],
      skipped: [],
      failed: [],
    },
  })
  const response = await two.send('fill-page')
  assert.equal(response.ok, false)
  assert.equal(
    response.error,
    'Entered 2 fields, then stopped at a security check. Complete it and finish the rest yourself.',
  )
  const none = await worker({
    fillResult: {
      url: PAGE,
      error: 'This page has a security check. Complete it yourself, then click Fill this page again.',
      reason: 'security-check',
      filled: [],
      skipped: [],
      failed: [],
    },
  })
  assert.equal(
    (await none.send('fill-page')).error,
    'This page has a security check. Complete it yourself, then click Fill this page again.',
  )
})

const EMBED = 'https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345'
const embeddedIn = (topUrl, options = {}) =>
  worker({
    ...options,
    reads: [
      { frameId: 0, result: { url: topUrl, title: 'Careers', top: true, frames: [EMBED], fields: [] } },
      { frameId: 4, result: { ...READ, url: EMBED, top: false } },
    ],
  })

test('a security check on the page around an embedded form stops the fill before anything is entered', async () => {
  const w = await embeddedIn('https://careers.acme.example/openings?gh_jid=4012345', { topChallenge: true })
  const response = await w.send('fill-page')
  assert.equal(response.ok, false)
  assert.match(response.error, /security check/)
  assert.equal(
    w.calls.some((c) => Array.isArray(c?.fill)),
    false,
  )
  assert.ok(
    w.calls.some((c) => c?.check?.frameIds?.[0] === 0),
    'the top frame was checked',
  )
})

test('an embedded form fills only when the page around it agrees or verifiably embeds it', async () => {
  // Agreeing employer page: fills, with the hold on both the form and the top page.
  const agreeing = await embeddedIn('https://careers.acme.example/openings?gh_jid=4012345')
  const ok = await agreeing.send('fill-page')
  assert.equal(ok.ok, true, ok.error)
  // The page around it is checked before the holds, again once they are on (before any
  // field is written), and once more after the fill.
  assert.deepEqual(order(agreeing.calls), [
    'check',
    'installFillInterlock',
    'installFillInterlock',
    'check',
    'fill',
    'check',
    'releaseFillInterlock',
    'releaseFillInterlock',
  ])
  for (const [topUrl, why] of [
    ['https://job-boards.greenhouse.io/acme/jobs/4099999', /names a different posting/],
    ['https://careers.acme.example/openings?gh_jid=4099999', /could not confirm that this page embeds/],
    ['https://unrelated.example/blog/post', null],
  ]) {
    const w = await embeddedIn(topUrl)
    const response = await w.send('fill-page')
    if (why === null) {
      // A known application site embedded anywhere, with no posting id on the page: allowed.
      assert.equal(response.ok, true, `${topUrl}: ${response.error}`)
      continue
    }
    assert.equal(response.ok, false, topUrl)
    assert.match(response.error, why, topUrl)
    assert.equal(
      w.calls.some((c) => Array.isArray(c?.fill)),
      false,
      `${topUrl}: nothing is filled`,
    )
  }
})

test('embedsForm: same site, or a known application site whose address carries the posting the page names', async () => {
  await worker()
  const { embedsForm } = await import(`../extension/background/service-worker.js?embeds=${Math.random()}`)
  assert.equal(embedsForm('https://careers.acme.example/openings?gh_jid=4012345', EMBED), true)
  assert.equal(embedsForm('https://careers.acme.example/openings?gh_jid=1', EMBED), false)
  assert.equal(
    embedsForm('https://acme.example/jobs', 'https://apply.acme.example/form/7'),
    true,
    'same site',
  )
  assert.equal(
    embedsForm('https://acme.example/jobs', 'https://forms.other.example/form/7'),
    false,
    'another site that is no application host',
  )
  assert.equal(
    embedsForm('https://acme.co.uk/jobs', 'https://other.co.uk/form'),
    false,
    'country-code domains are not one site',
  )
  assert.equal(embedsForm('http://acme.example/jobs', EMBED), false)
  assert.equal(
    embedsForm(
      'https://acme.example/careers?ashby_jid=1b2c3d4e',
      'https://jobs.ashbyhq.com/acme/1b2c3d4e/application',
    ),
    true,
  )
})

// Round 4 audit (Codex P0): the page around an embedded form is checked and held, or
// nothing is entered. Neither step's failure is swallowed.
test('a security check on the page around an embedded form that cannot run, or answers nothing, stops the fill', async () => {
  for (const topCheck of ['throws', 'silent']) {
    const w = await embeddedIn('https://careers.acme.example/openings?gh_jid=4012345', { topCheck })
    const response = await w.send('fill-page')
    assert.equal(response.ok, false, topCheck)
    assert.match(response.error, /could not check the page around this form/, topCheck)
    assert.equal(
      w.calls.some((c) => Array.isArray(c?.fill)),
      false,
      `${topCheck}: no field is filled`,
    )
    assert.equal(
      w.calls.some((c) => c?.main === 'installFillInterlock'),
      false,
      `${topCheck}: no hold is set`,
    )
  }
})

test("when the hold on the page around an embedded form fails, nothing is filled and the form's own hold is released", async () => {
  const w = await embeddedIn('https://careers.acme.example/openings?gh_jid=4012345', {
    interlock: 'top-fails',
  })
  const response = await w.send('fill-page')
  assert.equal(response.ok, false)
  assert.match(response.error, /could not hold this page's Submit button/)
  assert.equal(
    w.calls.some((c) => Array.isArray(c?.fill)),
    false,
    'no field is filled',
  )
  const main = w.calls.filter((c) => c?.main)
  assert.deepEqual(
    main.map((c) => [c.main, c.target.frameIds?.[0]]),
    [
      ['installFillInterlock', 4],
      ['installFillInterlock', 0],
      ['releaseFillInterlock', 4],
      ['releaseFillInterlock', 0],
    ],
    "the form frame's hold is released (and the failed one cleared)",
  )
})

test('checks, holds, fill and release go to the exact documents the form and the page were read from', async () => {
  const w = await worker({
    reads: [
      {
        frameId: 0,
        documentId: 'doc-top',
        result: {
          url: 'https://careers.acme.example/openings?gh_jid=4012345',
          title: 'Acme',
          top: true,
          frames: [EMBED],
          fields: [],
        },
      },
      { frameId: 4, documentId: 'doc-form', result: { ...READ, url: EMBED, top: false } },
    ],
  })
  const response = await w.send('fill-page')
  assert.equal(response.ok, true, response.error)
  const targets = w.calls.filter((c) => c?.main || c?.check).map((c) => c.target || c.check)
  for (const target of targets)
    assert.ok(Array.isArray(target.documentIds) && !target.frameIds, JSON.stringify(target))
  assert.deepEqual([...new Set(targets.map((t) => t.documentIds[0]))].sort(), ['doc-form', 'doc-top'])
})

test('an unmatched page naming another posting by any ATS parameter never wraps a known form', async () => {
  const ATS = 'https://jobs.acme.example/career?company=acme&career_job_req_id=111'
  const { embedsForm, postingIdsOf } = await import(
    `../extension/background/service-worker.js?ids=${Math.random()}`
  )
  assert.equal(embedsForm('https://careers.acme.example/openings?career_job_req_id=222', ATS), false)
  assert.equal(embedsForm('https://careers.acme.example/openings?career_job_req_id=111', ATS), true)
  assert.equal(embedsForm('https://careers.acme.example/openings?jobReqId=222', ATS), false)
  assert.equal(embedsForm('https://careers.acme.example/openings?pid=222', ATS), false)
  assert.equal(
    embedsForm(
      'https://careers.acme.example/openings?gh_jid=4012345',
      'https://boards.greenhouse.io/embed/job_app?for=acme&token=4012346',
    ),
    false,
  )
  assert.equal(
    embedsForm(
      'https://careers.acme.example/openings?token=ABC12',
      'https://jobs.acme.example/form?token=abc12',
    ),
    false,
    'opaque ids are case-sensitive',
  )
  assert.equal(
    embedsForm(
      'https://careers.acme.example/openings?token=ABC12',
      'https://jobs.acme.example/form?token=ABC12',
    ),
    true,
  )
  assert.equal(
    embedsForm('https://careers.acme.example/openings?job=1&job=2', 'https://jobs.acme.example/form?job=1'),
    false,
    'a page naming two postings',
  )
  assert.equal(
    embedsForm('https://careers.acme.example/openings?job=1', 'https://jobs.acme.example/form?job=1&id=2'),
    false,
    'a form naming two postings',
  )
  assert.equal(postingIdsOf(new URL('https://a.example/?opportunityId=X&utm_source=y')).has('X'), true)
  // Through the whole fill: the outer page is no saved role and names posting 222 by
  // career_job_req_id; the saved role's Greenhouse form inside it is another posting.
  const w = await embeddedIn('https://careers.acme.example/openings?career_job_req_id=222')
  const response = await w.send('fill-page')
  assert.equal(response.ok, false)
  assert.match(response.error, /could not confirm that this page embeds/)
  assert.equal(
    w.calls.some((c) => Array.isArray(c?.fill)),
    false,
    'nothing is filled',
  )
})

// Round 5 audit (Codex P1 #3): the fill stops writing before the page-world hold could
// expire. The worker hands the content script a deadline strictly before the earliest
// hold's expiry.
test('the fill gets a deadline strictly before the submission hold expires', async () => {
  const before = Date.now()
  const w = await worker()
  const response = await w.send('fill-page')
  const after = Date.now()
  assert.equal(response.ok, true, response.error)
  const { expected } = fillCall(w.calls)
  const { FILL_HOLD_MS, fillDeadline } = await import(
    `../extension/background/service-worker.js?deadline=${Math.random()}`
  )
  assert.equal(typeof expected.interlockDeadline, 'number')
  assert.ok(expected.interlockDeadline > before, 'in the future')
  assert.ok(expected.interlockDeadline < before + FILL_HOLD_MS, 'before the earliest possible expiry')
  assert.ok(expected.interlockDeadline <= after + FILL_HOLD_MS - 5000, 'with margin')
  assert.equal(expected.expectedUrl, PAGE)
  // Short holds keep a margin too, and the deadline is never at or after expiry.
  for (const hold of [2, 10, 300, 4000, 20000, 120000]) {
    const at = 1_000_000
    const deadline = fillDeadline(at, hold)
    assert.ok(deadline > at && deadline < at + hold, `${hold}: ${deadline - at}`)
  }
  assert.equal(fillDeadline(0, 300), 225)
  assert.equal(fillDeadline(0, 120000), 115000)
  // The hold's own timer is installed with the same length the deadline was computed for,
  // and the hold is named for this fill; the release names the same hold.
  const installs = w.calls.filter((c) => c?.main === 'installFillInterlock')
  assert.equal(installs.length, 1)
  assert.equal(installs[0].args[0], FILL_HOLD_MS)
  assert.equal(typeof installs[0].args[1], 'string')
  assert.ok(installs[0].args[1].length >= 16, 'an unguessable hold id')
  const releases = w.calls.filter((c) => c?.main === 'releaseFillInterlock')
  assert.deepEqual(
    releases.map((c) => c.args),
    [[installs[0].args[1]]],
  )
})

test('a fill stopped because the hold was about to end, or the page moved, says how far it got', async () => {
  for (const [reason, error] of [
    [
      'hold-expiring',
      "Plainhand stopped filling before its hold on this page's Submit button ran out, so nothing more was entered. Check the form, then click Fill this page again or finish it yourself.",
    ],
    [
      'page-changed',
      'This page moved to a different role while Plainhand was filling it, so Plainhand stopped. Check the form, then click Fill this page again.',
    ],
  ]) {
    const w = await worker({
      fillResult: {
        url: PAGE,
        error,
        reason,
        filled: [{ id: 'co0', label: 'First Name' }],
        skipped: [],
        failed: [],
      },
    })
    const response = await w.send('fill-page')
    assert.equal(response.ok, false, reason)
    assert.equal(response.error, `Entered 1 field, then stopped: ${error}`, reason)
    assert.deepEqual(
      order(w.calls),
      ['installFillInterlock', 'fill', 'releaseFillInterlock'],
      `${reason}: the hold is still released`,
    )
  }
})

// Round 5 audit (Codex P1 #2): the routed fragment of the page around an embedded form
// is part of which role it shows.
test("an embedded fill passes the form's full address and stops when the page around it routes to another role", async () => {
  const ROUTED = 'https://careers.acme.example/openings?gh_jid=4012345#/jobs/1'
  const ok = await embeddedIn(ROUTED)
  const fine = await ok.send('fill-page')
  assert.equal(fine.ok, true, fine.error)
  assert.equal(fillCall(ok.calls).expected.expectedUrl, EMBED)
  // Moved before the fill: nothing is entered, no hold is set.
  const early = await embeddedIn(ROUTED, {
    topUrls: ['https://careers.acme.example/openings?gh_jid=4012345#/jobs/2'],
  })
  const refused = await early.send('fill-page')
  assert.equal(refused.ok, false)
  assert.match(refused.error, /page around this form changed since Plainhand read it, so nothing was entered/)
  assert.equal(fillCall(early.calls), undefined)
  assert.equal(
    early.calls.some((c) => c?.main === 'installFillInterlock'),
    false,
  )
  // A plain anchor (#apply) is the same page.
  const anchor = await embeddedIn('https://careers.acme.example/openings?gh_jid=4012345', {
    topUrls: ['https://careers.acme.example/openings?gh_jid=4012345#apply'],
  })
  assert.equal((await anchor.send('fill-page')).ok, true)
  // Moved during the fill: reported with how far it got, the hold still released.
  const late = await embeddedIn(ROUTED, {
    topUrls: [ROUTED, ROUTED, 'https://careers.acme.example/openings?gh_jid=4012345#!/jobs/2'],
  })
  const moved = await late.send('fill-page')
  assert.equal(moved.ok, false)
  assert.match(
    moved.error,
    /^Entered \d+ fields?, then stopped: The page around this form moved to a different role/,
  )
  assert.deepEqual(order(late.calls).slice(-2), ['releaseFillInterlock', 'releaseFillInterlock'])
  // A trailing slash or #! does not make another route.
  const same = await embeddedIn(ROUTED, {
    topUrls: [ROUTED, ROUTED, 'https://careers.acme.example/openings?gh_jid=4012345#!/jobs/1/'],
  })
  assert.equal((await same.send('fill-page')).ok, true)
})

test('an embedded fill is refused when the top frame cannot be bound to its document', async () => {
  const w = await worker({
    reads: [
      {
        frameId: 0,
        result: {
          url: 'https://careers.acme.example/openings?gh_jid=4012345',
          title: 'Acme',
          top: true,
          frames: [EMBED],
          fields: [],
        },
      },
      { frameId: 4, documentId: 'doc-form', result: { ...READ, url: EMBED, top: false } },
    ],
  })
  const response = await w.send('fill-page')
  assert.equal(response.ok, false)
  assert.match(response.error, /lost track of the page around this form, so nothing was entered/)
  assert.equal(fillCall(w.calls), undefined, 'nothing is filled')
  assert.equal(
    w.calls.some((c) => c?.check || c?.main),
    false,
    'nothing is sent to an unbound frame 0',
  )
})

// ── Round 6 audit (Codex P1 #1): the page around an embedded form moves while the holds
// go on. The form's own frame keeps its address, so only the parent's route shows it.
test('an embedded fill is not sent when the page around the form routes away while the holds are installed', async () => {
  const ROUTED = 'https://careers.acme.example/openings?gh_jid=4012345#/jobs/1'
  const w = await embeddedIn(ROUTED, {
    topUrls: [ROUTED, 'https://careers.acme.example/openings?gh_jid=4012345#/jobs/2'],
  })
  const response = await w.send('fill-page')
  assert.equal(response.ok, false)
  assert.match(
    response.error,
    /moved to a different role while Plainhand was getting ready, so nothing was entered/,
  )
  assert.doesNotMatch(response.error, /^Entered/)
  assert.equal(fillCall(w.calls), undefined, 'the fill was never dispatched: 0 fields entered')
  assert.deepEqual(order(w.calls), [
    'check',
    'installFillInterlock',
    'installFillInterlock',
    'check',
    'releaseFillInterlock',
    'releaseFillInterlock',
  ])
  // Both holds are released, each by the id it was installed with.
  const installs = w.calls.filter((c) => c?.main === 'installFillInterlock')
  const releases = w.calls.filter((c) => c?.main === 'releaseFillInterlock')
  const id = installs[0].args[1]
  assert.ok(id && installs.every((c) => c.args[1] === id))
  assert.deepEqual(
    releases.map((c) => [c.target.frameIds[0], c.args[0]]),
    [
      [4, id],
      [0, id],
    ],
  )
})

// ── Round 6 audit (Codex P1 #2): two fills on one tab never overlap ─────────────
test('a second Fill this page on the same tab is refused while the first runs, and the first keeps its hold', async () => {
  const w = await worker({ fillDelay: 150 })
  const first = w.send('fill-page')
  const second = w.send('fill-page')
  const refused = await second
  assert.equal(refused.ok, false)
  assert.equal(refused.error, 'Plainhand is already filling this page. Wait a moment for it to finish.')
  const done = await first
  assert.equal(done.ok, true, done.error)
  assert.ok(done.result.filled.length > 0)
  // Exactly one hold, one fill and one release, all for the first fill.
  assert.deepEqual(order(w.calls), ['installFillInterlock', 'fill', 'releaseFillInterlock'])
  const [install] = w.calls.filter((c) => c?.main === 'installFillInterlock')
  const [release] = w.calls.filter((c) => c?.main === 'releaseFillInterlock')
  assert.equal(release.args[0], install.args[1], 'released by the id it was installed with')
  // Once the first is done, the tab is free again.
  const again = await w.send('fill-page')
  assert.equal(again.ok, true, again.error)
  const ids = w.calls.filter((c) => c?.main === 'installFillInterlock').map((c) => c.args[1])
  assert.equal(new Set(ids).size, 2, 'each fill gets its own hold id')
})

test("a page that already carries another fill's hold is refused as busy and that hold is left alone", async () => {
  const w = await worker({ interlock: 'busy' })
  const response = await w.send('fill-page')
  assert.equal(response.ok, false)
  assert.equal(response.error, 'Plainhand is already filling this page. Wait a moment for it to finish.')
  assert.equal(fillCall(w.calls), undefined, 'nothing is filled')
  const [install] = w.calls.filter((c) => c?.main === 'installFillInterlock')
  const releases = w.calls.filter((c) => c?.main === 'releaseFillInterlock')
  assert.deepEqual(
    releases.map((c) => c.args),
    [[install.args[1]]],
    "only this fill's own id is ever released",
  )
})
