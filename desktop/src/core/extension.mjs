import http from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { isSensitiveLabel } from './field-policy.mjs'
import { postingKey, track } from './jobs.mjs'
import { addJob, findJob, deliver, approved, sha } from './store.mjs'
import { normalize } from './evidence.mjs'

const random = () => randomBytes(32).toString('base64url')
const deny = (message = 'Access denied.', status = 403) => {
  throw Object.assign(Error(message), { status })
}
const identity = (field, contact) => {
  const name = contact.name.trim().split(/\s+/)
  const label = normalize(field.label)
    .toLowerCase()
    .replace(/\s*\*$/, '')
  if (
    field.sectionContext &&
    !/^(contact|personal|applicant)( information| details)?$/i.test(field.sectionContext.label)
  )
    return
  return new Map([
    ['first name', name[0]],
    ['last name', name.slice(1).join(' ')],
    ['full name', contact.name],
    ['name', contact.name],
    ['email', contact.email],
    ['email address', contact.email],
    ['phone', contact.phone],
    ['phone number', contact.phone],
    ['location', contact.location],
  ]).get(label)
}
const keyOf = (f) =>
  sha(
    JSON.stringify([
      normalize(f.label),
      f.type || 'text',
      f.sectionContext?.label || '',
      f.sectionContext?.index || 0,
      f.options || [],
    ]),
  )
const sensitive = (f) =>
  isSensitiveLabel(f.label + ' ' + (f.options || []).join(' ')) ||
  /password|passcode|credential|signature|captcha|security code|bank account|certify|attest|terms of/i.test(
    f.label,
  )
export function capture(job, fields, contact) {
  let added = 0
  for (const f of fields) {
    if (
      !normalize(f.label) ||
      sensitive(f) ||
      ![
        'textarea',
        'text',
        'url',
        'email',
        'tel',
        'select-one',
        'radio',
        'combobox',
        'number',
        'date',
      ].includes(f.type) ||
      identity(f, contact)
    )
      continue
    const id = keyOf(f)
    if (job.questions.some((q) => q.id === id)) continue
    const q = {
      id,
      label: f.label,
      type: f.type,
      options: f.options || [],
      required: !!f.required,
      section: f.sectionContext?.label || '',
      text: '',
      reviewed: false,
    }
    job.questions.push(q)
    if (job.packet) job.packet.answers.push(structuredClone(q))
    added++
  }
  if (added) job.approval = null
  return { added }
}
export function plan(state, job, fields) {
  deliver(state, job)
  const answers = Object.create(null),
    files = {},
    left = []
  for (const f of fields) {
    if (!/^[-\w:.]{1,120}$/.test(f.key) || sensitive(f)) continue
    let value
    if (f.type === 'file') {
      if (/cover.?letter/i.test(f.label)) {
        value = '__cover_letter__'
        files.cover = true
      } else if (/r[eé]sum[eé]|\bcv\b/i.test(f.label)) {
        value = '__resume__'
        files.resume = true
      }
    } else if (!['password', 'hidden', 'checkbox', 'submit', 'button'].includes(f.type)) {
      const q = job.packet.answers.find((a) => a.id === keyOf(f) && a.reviewed)
      value = identity(f, state.contact) || q?.text
    }
    if (value && (!f.maxLength || f.maxLength < 0 || value.length <= f.maxLength)) answers[f.key] = value
    else left.push({ ...f, reason: 'no-information' })
  }
  return { answers, files, left, identity: [], approval: job.approval }
}
export function match(state, url) {
  const key = postingKey(url)
  const job = state.jobs.find((j) => j.key === key)
  if (!job)
    return {
      match: null,
      reason: state.jobs.some((j) => new URL(j.url).origin === new URL(url).origin) ? 'conflict' : 'unknown',
    }
  return {
    match: { jobId: job.id, company: job.company, packet: approved(state, job) ? 'approved' : 'draft' },
  }
}
export function extensionAPI({ db, ask, notify = () => {}, now = Date.now }) {
  const pending = new Map()
  async function call(origin, token, path, data = {}) {
    if (!/^chrome-extension:\/\/[a-p]{32}$/.test(origin || '')) deny()
    const state = db.read()
    const valid = (s) => !!token && s.connections.some((c) => c.origin === origin && c.hash === sha(token))
    if (path === 'health') return { app: 'plainhand', version: 2, connected: valid(state) }
    if (path === 'pair/start') {
      for (const [id, p] of pending) if (p.expires <= now()) pending.delete(id)
      if (
        !/^[\w-]{43}$/.test(data.challenge) ||
        pending.size >= 5 ||
        [...pending.values()].some((p) => p.origin === origin)
      )
        deny('A pairing request is active. Try again in two minutes.')
      const requestId = random(),
        p = { origin, challenge: data.challenge, expires: now() + 120000 }
      pending.set(requestId, p)
      Promise.resolve()
        .then(() => ask(origin, requestId.slice(0, 6)))
        .then(
          (allow) => (p.allow = !!allow),
          () => (p.allow = false),
        )
      return { requestId, expiresIn: 120 }
    }
    if (path === 'pair/claim') {
      const p = pending.get(data.requestId)
      if (
        !p ||
        p.origin !== origin ||
        p.expires <= now() ||
        typeof data.verifier !== 'string' ||
        Buffer.from(sha(data.verifier), 'hex').toString('base64url') !== p.challenge
      )
        deny('Invalid or expired pairing.')
      if (p.allow === undefined) return { waiting: true }
      pending.delete(data.requestId)
      if (!p.allow) deny('Pairing declined.')
      const token = random()
      await db.update((s) => {
        s.connections.push({ origin, id: randomUUID(), hash: sha(token) })
      })
      notify()
      return { token }
    }
    if (!valid(state)) deny('Reconnect this browser.', 401)
    if (['save-job', 'questions', 'submitted', 'disconnect'].includes(path)) {
      const result = await db.update((s) => {
        if (!valid(s)) deny('Connection revoked.', 401)
        if (path === 'disconnect') {
          s.connections = s.connections.filter((c) => c.hash !== sha(token))
          return { ok: true }
        }
        if (path === 'save-job') {
          const { company, title, url, description } = data
          if (![company, title, url, description].every((v) => typeof v === 'string')) deny()
          return addJob(s, { company, title, url, description })
        }
        const job = findJob(s, data.jobId)
        if (path === 'questions') return capture(job, data.questions, s.contact)
        deliver(s, job)
        track(s, job, 'Applied')
        return { ok: true }
      })
      notify()
      return result
    }
    if (path === 'match') return match(state, data.url)
    const job = findJob(state, data.jobId)
    if (path === 'plan') return plan(state, job, data.fields)
    if (path === 'file' && ['resume', 'cover'].includes(data.kind) && data.approval)
      return deliver(state, job, data.approval)[data.kind]
    deny()
  }
  return call
}
export async function listen(api, port = 3210) {
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin
    const send = (status, data) => {
      const pdf = Buffer.isBuffer(data)
      res.writeHead(status, {
        'Cache-Control': 'no-store',
        'Content-Type': pdf ? 'application/pdf' : 'application/json',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(pdf ? data : JSON.stringify(data))
    }
    try {
      if (
        req.headers.host !== '127.0.0.1:' + server.address().port ||
        !/^chrome-extension:\/\/[a-p]{32}$/.test(origin || '') ||
        !req.url.startsWith('/api/extension/')
      )
        deny()
      res.setHeader('Access-Control-Allow-Origin', origin)
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        res.setHeader('Access-Control-Allow-Methods', 'POST')
        return send(204, {})
      }
      if (req.method !== 'POST') deny()
      const parts = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 256 * 1024) deny('Form too large.', 413)
        parts.push(chunk)
      }
      const data = JSON.parse(Buffer.concat(parts).toString() || '{}')
      const result = await api(
        origin,
        /^Bearer ([\w-]+)$/.exec(req.headers.authorization || '')?.[1],
        req.url.slice(15),
        data,
      )
      send(result.waiting ? 202 : 200, result)
    } catch (e) {
      send(e.status || 400, {
        error: e instanceof SyntaxError || e instanceof TypeError ? 'Invalid request.' : e.message,
      })
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  return server
}
