// Plainhand extension background (Manifest V3 service worker).
//
// Owns the Plainhand connection on this computer, the script injection into
// the active tab, and the multi-frame fill orchestration the popup starts. Nothing here
// ever fills or submits a form on its own: every action starts from a popup click, and a
// fill goes only to the one frame and document the matched form was read from. While a
// fill runs, that document's form.submit() and form.requestSubmit() are held in the
// page's own world (installFillInterlock), and released the moment the fill settles.
// Only one fill runs per tab at a time, and each hold carries its own id, so one fill
// can never end another's hold.
// The fill itself stops at a deadline set safely before that hold could expire, so no
// field is ever written once native submission is back in the page's hands.
import { normalizeLocal } from './local.js'
import { NOT_RUNNING, startLocalPairing, waitForLocalApproval } from './local.js'

const VENDOR = '/vendor/plainhand-vendor.js'
const CONTENT = '/content/fill.js'

// ── storage ─────────────────────────────────────────────────────────────────
const get = async (keys) => (await chrome.storage.local.get(keys)) || {}
const set = (entries) => chrome.storage.local.set(entries)

async function api(path, options = {}) {
  const { site, token, connection } = await get(['site', 'token', 'connection'])
  if (!site || !token || connection !== 'local') throw Error('Pair this browser with Desktop first.')
  let response
  try {
    response = await fetch(normalizeLocal(site) + path, {
      method: 'POST',
      redirect: 'error',
      ...options,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    })
  } catch {
    throw Error(NOT_RUNNING)
  }
  if (response.status === 401) await set({ token: null, connection: null })
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}))
    throw new Error(detail.error || `Plainhand said ${response.status}.`)
  }
  return response
}

// ── scripting ───────────────────────────────────────────────────────────────
async function ensureInjected(tabId) {
  // chrome.scripting.executeScript is idempotent per frame for a given file,
  // and fill.js itself guards against a second copy.
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: [VENDOR, CONTENT] })
}

// One result per frame (allFrames), frames without the content script dropped. Callers
// always get an array, so a single-frame page and a page with an embedded form read alike.
// Each object result carries the frame and document it came from, so a later step can go
// back to exactly that document and nowhere else.
export async function callPlainhand(tabId, method, ...args) {
  const injections = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: (method, args) => (globalThis.__plainhand ? globalThis.__plainhand[method](...args) : null),
    args: [method, args],
  })
  return (injections || [])
    .filter((injection) => injection?.result)
    .map((injection) => {
      const { result, frameId, documentId } = injection
      return result && typeof result === 'object' && !Array.isArray(result)
        ? { ...result, frameId, documentId }
        : result
    })
}

// The one document the matched form was read from. Approved answers and the resume and
// cover letter bytes go there only: never to every frame on the tab, where another
// site's embedded frame could read them.
export function fillTarget(tabId, frame) {
  if (typeof frame?.documentId === 'string' && frame.documentId)
    return { tabId, documentIds: [frame.documentId] }
  if (Number.isInteger(frame?.frameId) && frame.frameId >= 0) return { tabId, frameIds: [frame.frameId] }
  throw new Error(
    'Plainhand lost track of the application form. Reload the page and click Fill this page again.',
  )
}

// The local plan API keys fields by `key` and accepts only these types; the content
// script reads them with `id`, so the id is sent as the key and answers come back by id.
const PLAN_TYPES = new Set([
  'text',
  'textarea',
  'email',
  'tel',
  'url',
  'number',
  'date',
  'checkbox',
  'file',
  'select-one',
  'combobox',
  'radio',
])
export const planFields = (fields) =>
  fields
    .filter((field) => PLAN_TYPES.has(field.type))
    .map(({ id, label, type, required, options, maxLength, sectionContext }) => ({
      key: id,
      label,
      type,
      required,
      options,
      maxLength,
      ...(sectionContext && { sectionContext }),
    }))

// Host permissions for a frame the form lives in, requested on first use.
// Host permissions for a frame the form lives in. chrome.permissions.request needs a user
// gesture, which a service worker never has, so the popup asks: this returns the origins
// still missing and the popup shows an "Allow access" button that requests them.
export async function missingFrameAccess(frames) {
  const origins = new Set()
  for (const url of frames) {
    try {
      origins.add(new URL(url).origin + '/*')
    } catch {}
  }
  const missing = []
  for (const origin of origins) {
    if (
      !/^https:\/\/(?:[\w.-]+\.)?(?:greenhouse\.io|lever\.co|ashbyhq\.com|workday\.com|myworkdayjobs\.com|smartrecruiters\.com|workable\.com|recruitee\.com)\//i.test(
        origin,
      )
    )
      continue
    const granted = await chrome.permissions.contains({ origins: [origin] })
    if (!granted) missing.push(origin)
  }
  return missing
}

// The approved resume and cover letter travel to the page as base64.
export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

// ── fill-time submission interlock ──────────────────────────────────────────
// Runs in the page's own JavaScript world (world: 'MAIN'), where the page's handlers
// call form.submit() and form.requestSubmit(). A page whose option or checkbox handler
// sends the form when Plainhand picks a choice is held: nothing is sent, the attempt is
// counted, and fill.js (in the extension's world) hears of it through a
// 'plainhand:blocked-submit' event and stops. Self-contained: Chrome serialises it.
//
// All or nothing: if either method cannot be held (a page that made it read-only), the
// one already held is put back and the submit listener removed before the error goes
// back to the worker, which then fills nothing. And it ends by itself after expiryMs, so
// a worker that Chrome stops between install and release never leaves the page's own
// Submit dead until reload.
//
// Each hold belongs to one fill, named by holdId. Only releaseFillInterlock(holdId) with
// that same id ends it: a release with no id, or another fill's id, does nothing. And a
// hold already on the page that belongs to another fill is never taken over or ended:
// the install answers { ok: false, reason: 'busy' } and the worker fills nothing.
export function installFillInterlock(expiryMs = 120000, holdId = null) {
  const KEY = '__plainhandFillInterlock'
  if (typeof holdId !== 'string' || !holdId) return { ok: false, reason: 'no-id' }
  const existing = window[KEY]
  if (existing && typeof existing.owns === 'function') {
    let mine = false
    try {
      mine = existing.owns(holdId) === true
    } catch {}
    // Already held for this very fill: nothing to add. Held for another: never touched.
    if (mine && existing.active) return true
    if (!mine && existing.active) return { ok: false, reason: 'busy' }
  }
  // The page's own timer functions as they are now, so a page that later replaces
  // window.setTimeout or clearTimeout cannot keep the expiry from running or cancel it.
  const setTimer = window.setTimeout.bind(window)
  const clearTimer = window.clearTimeout.bind(window)
  // The clock as it is now, for the same reason. The hold ends at expiresAt even when the
  // page keeps its thread busy past it and the expiry timer has not run yet: every submit
  // and every held method checks the time itself first.
  const clock = Date.now.bind(Date)
  const wait = Number(expiryMs) > 0 && Number.isFinite(Number(expiryMs)) ? Number(expiryMs) : 120000
  const expiresAt = clock() + wait
  const proto = HTMLFormElement.prototype
  const state = { active: true, blocked: 0, timer: null }
  // Ends the hold (and lets this submit through) once its time is up. Defined below.
  let expireIfDue = () => false
  const note = () => {
    state.blocked++
    try {
      document.dispatchEvent(new CustomEvent('plainhand:blocked-submit'))
    } catch {}
  }
  // On window, in the capture phase: a submit event reaches this before any listener
  // on document or the form. (A capture listener the page put on window before this
  // one still runs first.)
  const onSubmit = (event) => {
    if (!state.active || expireIfDue()) return
    event.preventDefault()
    event.stopImmediatePropagation()
    note()
  }
  const originals = {},
    held = {}
  const restore = () => {
    for (const name of Object.keys(held)) {
      if (proto[name] !== held[name]) continue
      try {
        proto[name] = originals[name]
      } catch {}
      if (proto[name] === held[name]) {
        try {
          Object.defineProperty(proto, name, {
            value: originals[name],
            writable: true,
            configurable: true,
            enumerable: false,
          })
        } catch {}
      }
    }
    window.removeEventListener('submit', onSubmit, true)
  }
  window.addEventListener('submit', onSubmit, true)
  try {
    for (const name of ['submit', 'requestSubmit']) {
      const original = proto[name]
      if (typeof original !== 'function') continue
      const hold = function (...args) {
        if (state.active && !expireIfDue()) {
          note()
          return undefined
        }
        return original.apply(this, args)
      }
      originals[name] = original
      held[name] = hold
      proto[name] = hold
      // A read-only method ignores the assignment outside strict mode: check it took.
      if (proto[name] !== hold) {
        delete held[name]
        throw new Error(`Plainhand could not hold form.${name}().`)
      }
    }
  } catch (error) {
    state.active = false
    restore()
    throw error
  }
  const end = () => {
    if (state.timer !== null) {
      try {
        clearTimer(state.timer)
      } catch {}
      state.timer = null
    }
    state.active = false
    // Put the page's own methods back (unless the page replaced them since; ours then
    // passes straight through because it is no longer active).
    restore()
    return state.blocked
  }
  // The record the page sees: no id, no way to end it without the id.
  const record = Object.freeze({
    get active() {
      return state.active && !expireIfDue()
    },
    get blocked() {
      return state.blocked
    },
    owns: (id) => id === holdId,
    release: (id) => (id === holdId ? end() : false),
  })
  const forget = () => {
    if (window[KEY] !== record) return
    try {
      delete window[KEY]
    } catch {}
  }
  expireIfDue = () => {
    if (clock() < expiresAt) return false
    try {
      end()
    } catch {}
    forget()
    return true
  }
  state.timer = setTimer(() => {
    state.timer = null
    try {
      end()
    } catch {}
    forget()
  }, wait)
  try {
    Object.defineProperty(window, KEY, {
      configurable: true,
      enumerable: false,
      writable: false,
      value: record,
    })
  } catch (error) {
    end()
    throw error
  }
  if (window[KEY] !== record) {
    end()
    throw new Error('Plainhand could not record its hold on this page.')
  }
  return true
}
// Ends this fill's interlock (named by holdId) and says how many submits it held. Always
// run after a fill settles. Another fill's hold is left exactly as it is.
export function releaseFillInterlock(holdId = null) {
  const KEY = '__plainhandFillInterlock'
  const record = window[KEY]
  if (!record || typeof record.release !== 'function') return { blocked: 0 }
  let blocked
  try {
    blocked = record.release(holdId)
  } catch {
    return { blocked: 0, released: false }
  }
  if (blocked === false) return { blocked: 0, released: false }
  if (window[KEY] === record) {
    try {
      delete window[KEY]
    } catch {}
  }
  return { blocked: Number(blocked) || 0 }
}
// Runs func in the page's own world in exactly the target document. Throws when Chrome
// could not run it, so a caller that needs it to have worked can refuse.
async function mainWorld(target, func, args = []) {
  const results = await chrome.scripting.executeScript({ target, world: 'MAIN', func, args })
  return (results || []).map((result) => result?.result)
}
async function inMainWorld(target, func, args = []) {
  try {
    return await mainWorld(target, func, args)
  } catch {
    return null
  }
}
// How long the page-world hold lasts if the worker never comes back to release it.
export const FILL_HOLD_MS = 120000
// The moment a fill must stop writing, for a hold whose expiry timer started no earlier
// than installedAt and runs holdMs: a quarter of the hold (at most five seconds) before
// that expiry, and always strictly before it, so even a very short hold leaves margin.
export function fillDeadline(installedAt, holdMs = FILL_HOLD_MS) {
  const hold = Number(holdMs) > 0 ? Math.floor(Number(holdMs)) : FILL_HOLD_MS
  return installedAt + Math.max(1, hold - Math.min(5000, Math.max(1, Math.floor(hold / 4))))
}
// Holds submit in every target or in none, each hold named by holdId. Returns
// { installedAt }: the time just before the first install started (so every hold's
// expiry is no earlier than that time plus holdMs). Returns { busy: true } when a target
// already carries another fill's hold, and null when any install could not be
// confirmed; either way every hold this call set is released again (by holdId, so
// another fill's hold is never touched).
async function holdSubmit(targets, holdId, holdMs = FILL_HOLD_MS) {
  const done = []
  let installedAt = null
  let busy = false
  try {
    for (const target of targets) {
      done.push(target)
      const at = Date.now()
      if (installedAt === null || at < installedAt) installedAt = at
      const results = await mainWorld(target, installFillInterlock, [holdMs, holdId])
      if (results.some((result) => result?.reason === 'busy')) busy = true
      if (!results.length || !results.every((result) => result === true)) throw new Error('not held')
    }
    return { installedAt }
  } catch {
    for (const target of done) await inMainWorld(target, releaseFillInterlock, [holdId])
    return busy ? { busy: true } : null
  }
}
// A new id for each fill's hold.
const newHoldId = () =>
  globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
// The tabs a fill is running in right now. A second Fill this page on the same tab waits
// its turn rather than racing the first: two fills on one document could otherwise
// release each other's hold on Submit.
const activeTabFills = new Set()
export const FILL_BUSY = 'Plainhand is already filling this page. Wait a moment for it to finish.'

export const SUBMIT_BLOCKED =
  'Something on this page tried to send the application while Plainhand was filling it. Plainhand blocked it and stopped, so nothing was sent. Check the form, finish it yourself, and submit it yourself when you are ready.'
const SECURITY_CHECK =
  'This page has a security check. Complete it yourself, then click Fill this page again.'
const AROUND_UNCHECKED =
  'Plainhand could not check the page around this form for a security check, so nothing was entered. Reload the page and click Fill this page again.'
const AROUND_UNBOUND =
  'Plainhand lost track of the page around this form, so nothing was entered. Reload the page and click Fill this page again.'
const AROUND_MOVED =
  'The page around this form moved to a different role, so Plainhand stopped. Check the form, then click Fill this page again.'
const AROUND_MOVED_EARLY =
  'The page around this form moved to a different role while Plainhand was getting ready, so nothing was entered. Check the form, then click Fill this page again.'
const AROUND_LOST =
  'Plainhand could not confirm the page around this form stayed on the same role, so it stopped. Check the form, then click Fill this page again.'
const STOPS_MIDWAY = new Set(['hold-expiring', 'page-changed', 'around-changed'])
const fieldCount = (count) => `${count} ${count === 1 ? 'field' : 'fields'}`

// ── an embedded form and the page around it ─────────────────────────────────
// The page an address names, for telling whether a page moved: its address without a
// plain fragment (#apply), but with a routed one (#/jobs/1, #!/jobs/1/), which a
// single-page careers site uses to name its posting. See pageOf in content/fill.js.
export function pageKey(href) {
  let url
  try {
    url = new URL(href)
  } catch {
    return null
  }
  const route = url.hash.match(/^#!?(\/.*)$/)?.[1]
  url.hash = ''
  if (!route) return url.href
  return `${url.href}#route=${route.replace(/\/+$/, '') || '/'}`
}
// Application sites that employers embed in their own careers pages.
const ATS_EMBED_HOST =
  /(^|\.)(greenhouse\.io|ashbyhq\.com|lever\.co|workable\.com|smartrecruiters\.com|jobvite\.com|icims\.com|myworkdayjobs\.com|bamboohr\.com|recruitee\.com|teamtailor\.com|breezy\.hr)$/i
// Query parameters through which a page names the posting it is or embeds:
// names used by ATS hosts and employer pages.
const TOP_POSTING_PARAM =
  /^(?:gh_jid|ashby_jid|lever_?id|job_?id|jid|posting_?id|req_?id|requisition_?id|job|id|opportunity_?id|career_job_req_id|job_?req_?id|pid|token)$/i
// The posting ids an address names in its query, exactly as written (opaque ids are
// case-sensitive: ABC12 is not abc12). null when it names two different ones, by two
// names or by one name repeated (?job=1&job=2): such an address is no single posting.
export function postingIdsOf(url) {
  const ids = new Set()
  for (const [key, value] of url.searchParams) {
    if (!TOP_POSTING_PARAM.test(key)) continue
    const id = value.trim()
    if (id) ids.add(id)
  }
  return ids.size > 1 ? null : ids
}
// The registrable part of a host, roughly: the last two labels, or three for a
// two-letter country code under a short second level (acme.co.uk).
function siteOf(hostname) {
  const labels = hostname.toLowerCase().split('.')
  const keep = labels.length > 2 && labels.at(-1).length === 2 && labels.at(-2).length <= 3 ? 3 : 2
  return labels.slice(-keep).join('.')
}
// True when the page at topUrl plausibly embeds the application form at frameUrl: the
// same site, or a known application site, and any posting id the page names is the one
// the form's own address names (or, for a form that names none in its query, appears as
// a whole segment of its path). Used only when the page around the form matches no
// saved role.
export function embedsForm(topUrl, frameUrl) {
  let top, frame
  try {
    top = new URL(topUrl)
    frame = new URL(frameUrl)
  } catch {
    return false
  }
  if (top.protocol !== 'https:' || frame.protocol !== 'https:') return false
  const named = postingIdsOf(top),
    own = postingIdsOf(frame)
  if (!named || !own) return false
  if (named.size) {
    const [id] = named
    if (own.size) {
      if (!own.has(id)) return false
    } else if (
      !new Set(
        frame.pathname.split('/').map((part) => {
          try {
            return decodeURIComponent(part).trim()
          } catch {
            return part.trim()
          }
        }),
      ).has(id)
    )
      return false
  }
  if (siteOf(top.hostname) === siteOf(frame.hostname)) return true
  return ATS_EMBED_HOST.test(frame.hostname)
}

// "Fill this page": read the form, match the role, plan answers, fill. Run through
// the fill-page action, which lets only one fill run per tab.
async function fillPage(tab, capture = false) {
  await ensureInjected(tab.id)
  const reads = await callPlainhand(tab.id, 'read')
  const withFields = reads.filter((r) => r.fields.length)
  if (!withFields.length && reads.some((r) => r.frames?.length)) {
    const needsAccess = await missingFrameAccess(reads.flatMap((r) => r.frames || []))
    if (needsAccess.length) return { needsAccess }
  }
  if (!withFields.length) throw new Error('No application form was found on this page.')
  const needsAccess = await missingFrameAccess(withFields.flatMap((r) => r.frames || []))
  if (needsAccess.length) return { needsAccess }
  const main = withFields.sort((a, b) => b.fields.length - a.fields.length)[0]
  const matchResponse = await api('/api/extension/match', {
    method: 'POST',
    body: JSON.stringify({ url: main.url }),
  })
  const { match, text } = await matchResponse.json()
  if (!match) throw new Error(text || 'This page is not one of your saved roles.')
  // The form is matched by its own frame's full address (query ids such as ?token=
  // or ?gh_jid= included). When it sits in an iframe, the page around it must agree:
  // the same saved role, or no saved role at all on a page that really embeds this
  // form. A page that names another role, contradicts the posting, or matches several
  // roles stops the fill.
  const top = reads.find((r) => r.frameId === 0) || reads.find((r) => r.top)
  const embedded = main.top === false || (Number.isInteger(main.frameId) && main.frameId !== 0)
  if (embedded) {
    const topUrl = top?.url || tab.url
    if (!topUrl)
      throw new Error(
        "Plainhand could not read the page around this form, so nothing was entered. Open the role's own application page and try again.",
      )
    if (topUrl !== main.url) {
      const outer = await (
        await api('/api/extension/match', { method: 'POST', body: JSON.stringify({ url: topUrl }) })
      ).json()
      if (outer.match && outer.match.jobId !== match.jobId)
        throw new Error(
          "This page and the form inside it belong to different saved roles, so nothing was entered. Open the role's own application page and try again.",
        )
      if (!outer.match && (outer.reason === 'conflict' || outer.reason === 'ambiguous'))
        throw new Error(
          "The page around this form names a different posting from your saved role, so nothing was entered. Open the role's own application page and try again.",
        )
      if (!outer.match && !embedsForm(topUrl, main.url))
        throw new Error(
          "Plainhand could not confirm that this page embeds your saved role's application form, so nothing was entered. Open the role's own application page and try again.",
        )
    }
  }
  if (capture) {
    const checks = await callPlainhand(tab.id, 'check')
    if (!checks.length || checks.some((r) => r.challenge)) throw Error(SECURITY_CHECK)
    return (
      await api('/api/extension/questions', {
        body: JSON.stringify({ jobId: match.jobId, questions: planFields(main.fields) }),
      })
    ).json()
  }
  if (match.packet !== 'approved')
    throw new Error(match.text || 'Approve the application in Plainhand first, then fill here.')
  const planResponse = await api('/api/extension/plan', {
    method: 'POST',
    body: JSON.stringify({ jobId: match.jobId, fields: planFields(main.fields) }),
  })
  const plan = await planResponse.json()
  const files = {}
  if (plan.files.resume) {
    const resume = await (
      await api('/api/extension/file', {
        body: JSON.stringify({ jobId: match.jobId, kind: 'resume', approval: plan.approval }),
      })
    ).blob()
    files.resume = { name: 'resume.pdf', base64: await blobToBase64(resume) }
  }
  if (plan.files.cover) {
    const cover = await (
      await api('/api/extension/file', {
        body: JSON.stringify({ jobId: match.jobId, kind: 'cover', approval: plan.approval }),
      })
    ).blob()
    files.cover = { name: 'cover-letter.pdf', base64: await blobToBase64(cover) }
  }
  // Fill only the frame the plan was made for, and only if it is still the same page.
  const target = fillTarget(tab.id, main)
  let expectedOrigin = null
  try {
    expectedOrigin = new URL(main.url).origin
  } catch {
    throw new Error(
      'Plainhand lost track of the application form. Reload the page and click Fill this page again.',
    )
  }
  const fields = main.fields.filter((f) => plan.answers[f.id] !== undefined)
  const results = []
  let blocked = 0
  if (fields.length) {
    // The page around an embedded form, bound to the document it was read from (so a
    // navigation in between reaches nothing rather than another page). Where Chrome
    // names documents (the form's read carries a documentId), a top frame without one
    // cannot be bound, and the fill is refused rather than sent to whatever is there.
    let around = null
    if (embedded) {
      if (main.documentId && !(typeof top?.documentId === 'string' && top.documentId))
        throw new Error(AROUND_UNBOUND)
      around = top ? fillTarget(tab.id, top) : { tabId: tab.id, frameIds: [0] }
    }
    const aroundKey = embedded ? pageKey(top?.url || tab.url) : null
    // Asks the page around the form whether a security check shows, and where it is.
    const lookAround = async () => {
      const [outer] =
        (await chrome.scripting.executeScript({
          target: around,
          func: () =>
            globalThis.__plainhand && globalThis.__plainhand.check ? globalThis.__plainhand.check() : null,
        })) || []
      const seen = outer?.result
      return seen && typeof seen === 'object' && typeof seen.challenge === 'boolean' ? seen : null
    }
    // A security check on the page around an embedded form stops it before anything
    // is entered, like one inside the form. A check that could not run, or did not
    // answer, stops it too: nothing is entered on a page Plainhand could not look at.
    // The page around the form must also still be on the route it was read at.
    if (embedded) {
      let seen
      try {
        seen = await lookAround()
      } catch {
        throw new Error(AROUND_UNCHECKED)
      }
      if (!seen) throw new Error(AROUND_UNCHECKED)
      if (seen.challenge) throw new Error(SECURITY_CHECK)
      if (!aroundKey || pageKey(seen.url) !== aroundKey)
        throw new Error(
          'The page around this form changed since Plainhand read it, so nothing was entered. Click Fill this page again.',
        )
    }
    // Hold form.submit()/requestSubmit() in the form's document (and the top page, when
    // the form is embedded) for exactly as long as the fill runs. Both or neither: if
    // either hold cannot be set, the other is released and nothing is entered.
    // Each hold is named for this fill, so only this fill's release ends it.
    const held = embedded ? [target, around] : [target]
    const holdId = newHoldId()
    const holding = await holdSubmit(held, holdId, FILL_HOLD_MS)
    if (holding?.busy) throw new Error(FILL_BUSY)
    if (!holding)
      throw new Error(
        "Plainhand could not hold this page's Submit button while filling, so nothing was entered. Reload the page and click Fill this page again.",
      )
    // The fill stops writing before the earliest hold could expire.
    const interlockDeadline = fillDeadline(holding.installedAt, FILL_HOLD_MS)
    // No hold can expire earlier than this; the content script's own submit listener lets
    // submits through from then on, with the page-world hold, even on a busy page.
    const holdExpiresAt = holding.installedAt + FILL_HOLD_MS
    try {
      // The page around an embedded form can route to another role while the holds go
      // on (the form's own frame keeps its address). Looked at again now, with every
      // hold in place and before any field is written: if it moved, nothing is entered.
      if (embedded) {
        let seen = null
        try {
          seen = await lookAround()
        } catch {}
        if (!seen) throw new Error(AROUND_UNCHECKED)
        if (seen.challenge) throw new Error(SECURITY_CHECK)
        if (pageKey(seen.url) !== aroundKey) throw new Error(AROUND_MOVED_EARLY)
      }
      const fill = await chrome.scripting.executeScript({
        target,
        func: (fields, answers, identity, files, expected) =>
          globalThis.__plainhand
            ? globalThis.__plainhand.fill({ fields, answers, identity, files, ...expected })
            : null,
        // The full address, routed fragment (#/jobs/1) included: the content script
        // refuses to write once the frame routes to another role.
        args: [
          fields,
          plan.answers,
          plan.identity,
          files,
          { expectedUrl: main.url, expectedOrigin, interlockDeadline, holdExpiresAt },
        ],
      })
      for (const frame of fill || []) if (frame?.result) results.push(frame.result)
      // The page around an embedded form, looked at again while the hold is still on:
      // if it routed to another role during the fill, say so rather than report success.
      if (embedded) {
        let seen = null
        try {
          seen = await lookAround()
        } catch {}
        if (!results.some((r) => r.error)) {
          if (!seen) results.push({ error: AROUND_LOST, reason: 'around-changed' })
          else if (pageKey(seen.url) !== aroundKey)
            results.push({ error: AROUND_MOVED, reason: 'around-changed' })
          else if (seen.challenge) results.push({ error: SECURITY_CHECK, reason: 'security-check' })
        }
      }
    } finally {
      for (const where of held) {
        const released = await inMainWorld(where, releaseFillInterlock, [holdId])
        for (const result of released || []) blocked += Number(result?.blocked) || 0
      }
    }
  }
  const filled = results.flatMap((r) => r.filled || []),
    skipped = results.flatMap((r) => r.skipped || []),
    failed = results.flatMap((r) => r.failed || [])
  const entered = filled.length ? `Entered ${fieldCount(filled.length)}, then ` : ''
  const stopped = results.find((r) => r.error)
  if (blocked > 0 || stopped?.reason === 'submit-blocked')
    throw new Error(
      filled.length
        ? `Entered ${fieldCount(filled.length)}, then stopped: ${SUBMIT_BLOCKED}`
        : SUBMIT_BLOCKED,
    )
  if (stopped?.reason === 'security-check' && filled.length)
    throw new Error(`${entered}stopped at a security check. Complete it and finish the rest yourself.`)
  // A fill that stopped because the hold was about to end or the page moved says how
  // far it got, like a security check midway.
  if (stopped && filled.length && STOPS_MIDWAY.has(stopped.reason))
    throw new Error(`Entered ${fieldCount(filled.length)}, then stopped: ${stopped.error}`)
  if (stopped) throw new Error(stopped.error)
  return { match, plan, filled, skipped, failed, left: plan.left || [] }
}

// ── popup actions ───────────────────────────────────────────────────────────
const actions = {
  async capture(tab) {
    return fillPage(tab, true)
  },
  async 'read-page'(tab) {
    await ensureInjected(tab.id)
    const frames = await callPlainhand(tab.id, 'read')
    return frames
  },

  // "Save this job": the posting's company, title, link and description.
  async 'save-job'(tab) {
    await ensureInjected(tab.id)
    const [found] = await callPlainhand(tab.id, 'posting')
    if (!found || !found.company || !found.title)
      throw new Error('This page does not look like a job posting.')
    const { frameId, documentId, ...posting } = found
    const response = await api('/api/extension/save-job', { method: 'POST', body: JSON.stringify(posting) })
    const saved = await response.json()
    return saved
  },

  // "Fill this page": read the form, match the role, plan answers, fill.
  async 'fill-page'(tab) {
    // One fill per tab at a time. Checked and claimed before the first await, so two
    // clicks that arrive together cannot both get past it.
    if (activeTabFills.has(tab.id)) throw new Error(FILL_BUSY)
    activeTabFills.add(tab.id)
    try {
      return await fillPage(tab)
    } finally {
      activeTabFills.delete(tab.id)
    }
  },

  // "I submitted this": records Applied on the matched role. Candidate only.
  async 'mark-submitted'(tab) {
    await ensureInjected(tab.id)
    const reads = await callPlainhand(tab.id, 'read')
    const urls = [tab.url, ...reads.map((r) => r.url)]
    for (const url of urls) {
      const matchResponse = await api('/api/extension/match', {
        method: 'POST',
        body: JSON.stringify({ url }),
      })
      const { match } = await matchResponse.json()
      if (match) {
        const response = await api('/api/extension/submitted', {
          method: 'POST',
          body: JSON.stringify({ jobId: match.jobId }),
        })
        return await response.json()
      }
    }
    throw new Error('No saved Plainhand role matches this page.')
  },
}

// Only this extension's own pages (the popup and its options view) start an action. A
// content script runs inside the job page, so a message from one (its sender.url is the
// page's address) is never trusted to fill, save or record a submission.
const fromPopup = (sender) =>
  sender?.id === chrome.runtime.id &&
  typeof sender.url === 'string' &&
  sender.url.startsWith(chrome.runtime.getURL('/'))

// Connecting needs no job page. Desktop may take focus during approval, so the
// worker keeps waiting for consent on its own.
const accountActions = {
  async 'connect-local'(input) {
    await set({ pairError: null })
    await startLocalPairing(input.address)
    waitForLocalApproval()
    return { waiting: true }
  },
  async 'local-claim'() {
    return { state: await waitForLocalApproval() }
  },
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!fromPopup(sender)) {
    sendResponse({ ok: false, error: 'Open the Plainhand popup and click again.' })
    return false
  }
  const run = async () => {
    if (Object.hasOwn(accountActions, message?.type)) return accountActions[message.type](message.input || {})
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    const action = Object.hasOwn(actions, message?.type) ? actions[message.type] : null
    if (!tab || !action) throw new Error('Open the job page you want to use, then click again.')
    return action(tab, message.input || {})
  }
  run()
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }))
  return true // async response
})

chrome.runtime.onInstalled.addListener(() => {
  chrome.action.setBadgeBackgroundColor({ color: '#114e44' })
})
chrome.runtime.onStartup?.addListener(() => {})
