import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { assertEligible, review, evaluate, normalize } from './evidence.mjs'
import { newJob, insights } from './jobs.mjs'
import { printHTML, documentRows } from './page.mjs'
export const sha = (data) => createHash('sha256').update(data).digest('hex')
const digest = (obj) => sha(JSON.stringify(obj))
export function atomic(file, data) {
  const temp = file + '.' + randomUUID()
  try {
    writeFileSync(temp, data, { mode: 0o600, flag: 'wx', flush: true })
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}
export function empty() {
  return {
    version: 2,
    contact: { name: '', email: '', phone: '', location: '', links: '' },
    facts: [],
    jobs: [],
    history: [],
    events: [],
    connections: [],
    provider: '',
    exclusions: [],
  }
}
export function store(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'workspace.json')
  let state = empty()
  try {
    state = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  if (state.version !== 2 || !Array.isArray(state.jobs))
    throw Error('This workspace needs a different version of Plainhand.')
  let tail = Promise.resolve()
  return {
    read: () => structuredClone(state),
    update(fn) {
      const run = tail.then(async () => {
        const next = structuredClone(state)
        const result = await fn(next)
        atomic(file, JSON.stringify(next))
        state = next
        return structuredClone(result)
      })
      tail = run.catch(() => {})
      return run
    },
  }
}
export function findJob(s, id) {
  const job = s.jobs.find((j) => j.id === id)
  if (!job) throw Error('Job not found.')
  return job
}
export function addJob(s, input) {
  const job = newJob(input, s.facts)
  const existing = s.jobs.find((j) => j.key === job.key || j.postingId === job.postingId)
  if (!existing) s.jobs.unshift(job)
  const { company, title, id } = existing || job
  return { saved: !existing, company, title, id }
}
export function refreshFacts(state, facts) {
  const changed = new Set(
    state.facts
      .filter((f) => digest(f) !== digest(facts.find((g) => g.id === f.id) || null))
      .map((f) => f.id),
  )
  state.facts = facts
  for (const job of state.jobs) {
    if (job.fit.requirements.some((r) => r.evidence.some((e) => changed.has(e.id))))
      job.fit = evaluate(job.fit.requirements, facts)
    if (job.packet) job.review = review(job.packet, facts)
  }
}
function basis(state, job, packet) {
  const ids = new Set(
    [...documentRows(packet.resume), ...documentRows(packet.cover), ...packet.answers]
      .flatMap((n) => [n.sourceId, ...(n.sourceIds || [])])
      .filter(Boolean),
  )
  const { id, key, title, company, url, description, fit, questions, postingId, requisitionId } = job
  return digest({
    contact: state.contact,
    id,
    key,
    title,
    company,
    url,
    description,
    fit,
    questions,
    postingId,
    requisitionId,
    packet,
    sources: [...ids].map((id) => state.facts.find((f) => f.id === id) || null),
    templates: ['resume', 'cover'].map((k) => sha(printHTML(packet, k, state.contact))),
  })
}
const seal = (job) => digest([job.basis, job.pdfHash, job.coverPdfHash])
export function fresh(s, j) {
  return !!j.packet && j.basis === basis(s, j, j.packet)
}
export function approved(s, j) {
  return !!j.approval && j.approval === seal(j) && fresh(s, j) && !j.fit.hardBlockers.length
}
export function deliver(state, job, expected) {
  assertEligible(job)
  if (!approved(state, job) || (expected && expected !== job.approval))
    throw Error('Review and approve the current documents in Desktop first.')
  const resume = Buffer.from(job.files.resume, 'base64'),
    cover = Buffer.from(job.files.cover, 'base64')
  if (sha(resume) !== job.pdfHash || sha(cover) !== job.coverPdfHash)
    throw Error('Document integrity check failed. Rebuild both PDFs.')
  return { resume, cover }
}
export async function save(state, job, packet, print, { approve = false, ack = false } = {}) {
  assertEligible(job)
  if (!normalize(state.contact.name)) throw Error('Add your name in Master résumé first.')
  for (const k of ['resume', 'cover']) {
    const rows = documentRows(packet[k])
    if (!rows.length || rows.some((n) => !normalize(n.text)))
      throw Error('Fill in or remove empty document lines.')
  }
  const checks = review(packet, state.facts)
  const resume = await print(printHTML(packet, 'resume', state.contact))
  const cover = await print(printHTML(packet, 'cover', state.contact))
  if (resume.pages > 1 || cover.pages > 1)
    checks.warnings.push(`Page count · résumé ${resume.pages}, letter ${cover.pages}. Check page breaks.`)
  if (approve && packet.answers.some((a) => a.text && !a.reviewed))
    throw Error('Review each drafted answer, or clear it to leave it for manual entry.')
  if (approve && checks.warnings.length && !ack)
    throw Error('Confirm that you checked the quality warnings and claims.')
  for (const pdf of [resume, cover])
    if (!Buffer.isBuffer(pdf.bytes) || pdf.bytes.toString('ascii', 0, 5) !== '%PDF-')
      throw Error('PDF generation failed.')
  Object.assign(job, {
    packet,
    review: checks,
    basis: basis(state, job, packet),
    pdfHash: sha(resume.bytes),
    coverPdfHash: sha(cover.bytes),
    files: { resume: resume.bytes.toString('base64'), cover: cover.bytes.toString('base64') },
  })
  job.approval = approve ? seal(job) : null
}
export const revision = (state, j) =>
  digest([j.basis, j.approval, j.fit, j.questions, state.contact, j.description, j.status])
export function view(state) {
  const { connections, jobs, history, events, ...rest } = state
  return {
    ...rest,
    connections: connections.map(({ origin, id }) => ({ origin, id })),
    insights: insights(state),
    jobs: jobs.map((j) => {
      const { files, basis, approval, ...data } = j
      return {
        ...data,
        revision: revision(state, j),
        approved: approved(state, j),
        stale: !!j.packet && !fresh(state, j),
      }
    }),
  }
}
