import greenhouse from '../providers/greenhouse.mjs'
import ashby from '../providers/ashby.mjs'
import lever from '../providers/lever.mjs'
import { fetchJson } from '../providers/_http.mjs'
import { evaluate, extractRequirements, normalize, uid } from './evidence.mjs'

const alternatives = (s) =>
  normalize(s)
    .toLowerCase()
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
function includesPhrase(text, query) {
  const haystack = normalize(text).toLowerCase()
  const parts = alternatives(query)
  return (
    !parts.length ||
    parts.some((p) =>
      new RegExp(
        '(?:^|[^\\p{L}\\p{N}])' +
          p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ +/g, '[\\s,/-]+') +
          '(?![\\p{L}\\p{N}])',
        'u',
      ).test(haystack),
    )
  )
}
export const matches = (job, { title, location }) =>
  includesPhrase(job.title, title) && includesPhrase(job.location, location)
export function postingKey(raw) {
  const u = new URL(raw)
  if (u.protocol !== 'https:' || u.username || u.password)
    throw Error('Use an HTTPS job link without credentials.')
  const parts = u.pathname.split('/').filter(Boolean)
  if (!u.port && /^(?:job-)?boards(?:\.eu)?\.greenhouse\.io$/.test(u.hostname)) {
    const embed = parts[0] === 'embed' && parts[1] === 'job_app' && parts.length === 2
    const slug = embed ? u.searchParams.get('for') : parts[0]
    const posting = embed ? u.searchParams.get('token') : parts[1] === 'jobs' && parts[2]
    const safeParams = [...u.searchParams.keys()].every(
      (k) =>
        /^(?:utm_.*|gh_src|source|trk|referrer)$/i.test(k) ||
        (embed && ['for', 'token'].includes(k) && u.searchParams.getAll(k).length === 1),
    )
    if (slug && posting && safeParams && (embed || parts.length === 3) && !/^#!?\//.test(u.hash))
      return 'gh:' + encodeURIComponent(slug) + ':' + encodeURIComponent(posting)
  }
  if (!/^#!?\//.test(u.hash)) u.hash = ''
  for (const k of [...u.searchParams.keys()])
    if (/^(utm_.*|gh_src|source|referrer|trk)$/i.test(k)) u.searchParams.delete(k)
  u.searchParams.sort()
  u.pathname = u.pathname.replace(/\/(apply|application)\/?$/, '').replace(/\/$/, '')
  return u.href
}
export function newJob(input, facts) {
  const {
    company,
    title,
    url,
    location = '',
    description = '',
    requirements,
    postingId,
    requisitionId,
  } = input
  if (!normalize(company) || !normalize(title)) throw Error('Enter a company and job title.')
  const key = postingKey(url)
  return {
    id: uid(),
    postingId: postingId || key,
    requisitionId: requisitionId || '',
    key,
    company,
    title,
    url,
    description,
    location,
    questions: [],
    status: 'Saved',
    fit: evaluate(requirements?.length ? requirements : extractRequirements(description), facts),
  }
}
export async function discover(
  { company, url, title, location, limit = 100 },
  ctx = { fetchJson: (url, opts) => fetchJson(url, { ...opts, redirect: 'error' }) },
) {
  if (!normalize(company)) throw Error('Enter a company name.')
  postingKey(url)
  const entry = { name: company, careers_url: url }
  const provider = [greenhouse, ashby, lever].find((p) => p.detect(entry))
  if (!provider) throw Error('Enter a public Greenhouse, Ashby or Lever board URL.')
  const jobs = await provider.fetch(entry, ctx)
  const matchesList = jobs.filter((j) => matches(j, { title, location }))
  const board = new URL(provider.detect(entry).url)
  const scope = provider.id + ':' + board.host + board.pathname + ':'
  return {
    total: jobs.length,
    matched: matchesList.length,
    limit,
    partial: true,
    items: matchesList
      .slice(0, limit)
      .map((j) => ({ ...j, postingId: j.postingId ? scope + j.postingId : postingKey(j.url) })),
  }
}
export function track(state, job, action, now = Date.now()) {
  const active = state.history.find((s) => s.id === job.submission)
  if (action === 'Applied') {
    if (active) return
    const id = uid()
    state.history.push({ id, at: now, job: structuredClone(job), contact: structuredClone(state.contact) })
    job.submission = id
  } else if (!active) throw Error('Record a submission first.')
  else if (!['Undo', 'Interview', 'Responded', 'Rejected', 'Offer'].includes(action))
    throw Error('Unknown status.')
  state.events.push({ submission: job.submission, action, at: now })
  if (action === 'Undo') delete job.submission
  job.status = action === 'Undo' ? 'Saved' : action
}
export function insights(state, now = Date.now()) {
  const active = state.history.filter(
    (s) => !state.events.some((e) => e.submission === s.id && e.action === 'Undo'),
  )
  let interviews = 0,
    silent = 0,
    pending = 0
  for (const snapshot of active) {
    const events = state.events.filter((e) => e.submission === snapshot.id)
    if (events.some((e) => ['Interview', 'Offer'].includes(e.action))) interviews++
    else if (events.every((e) => e.action === 'Applied')) {
      if (now - snapshot.at >= 14 * 86400000) silent++
      else pending++
    }
  }
  const mature = active.length - pending
  const records = active.map(({ id, job, at }) => ({
    id,
    at,
    company: job.company,
    title: job.title,
    postingId: job.postingId,
    requisitionId: job.requisitionId,
    status: state.events.findLast((e) => e.submission === id)?.action,
  }))
  return {
    records,
    submitted: active.length,
    interviews,
    silent,
    pending,
    mature,
    rate: mature ? Math.round((100 * interviews) / mature) : null,
  }
}
