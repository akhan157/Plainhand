// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Greenhouse provider — hits the public boards-api JSON endpoint.
// Handles both explicit `api:` URLs and auto-detection from `careers_url`.

const ALLOWED_GREENHOUSE_HOSTS = new Set([
  'boards-api.greenhouse.io',
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'job-boards.eu.greenhouse.io',
  'boards.eu.greenhouse.io',
])

function assertGreenhouseUrl(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`greenhouse: invalid URL: ${url}`)
  }
  if (parsed.protocol !== 'https:') throw new Error(`greenhouse: URL must use HTTPS: ${url}`)
  if (!ALLOWED_GREENHOUSE_HOSTS.has(parsed.hostname))
    throw new Error(
      `greenhouse: untrusted hostname "${parsed.hostname}" — must be one of: ${[...ALLOWED_GREENHOUSE_HOSTS].join(', ')}`,
    )
  return url
}

function resolveApiUrl(entry) {
  if (entry.api) {
    assertGreenhouseUrl(entry.api)
    return entry.api
  }
  // Board pages live on boards.greenhouse.io (the classic host, also used for the
  // embed form `/embed/job_board?for=<slug>`) and on job-boards(.eu).greenhouse.io.
  let parsed
  try {
    parsed = new URL(entry.careers_url || '')
  } catch {
    return null
  }
  // EU boards are read from the same boards-api host as US boards.
  if (
    ![
      'boards.greenhouse.io',
      'job-boards.greenhouse.io',
      'job-boards.eu.greenhouse.io',
      'boards.eu.greenhouse.io',
    ].includes(parsed.hostname)
  )
    return null
  const [first, second] = parsed.pathname.split('/').filter(Boolean)
  const slug = first === 'embed' && second === 'job_board' ? parsed.searchParams.get('for') : first
  if (slug && /^[A-Za-z0-9_-]+$/.test(slug)) return `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`
  return null
}

function isJobUrl(value) {
  if (typeof value !== 'string' || !value) return false
  try {
    return ['https:', 'http:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

/** @type {Provider} */
export default {
  id: 'greenhouse',

  detect(entry) {
    try {
      const apiUrl = resolveApiUrl(entry)
      return apiUrl ? { url: apiUrl } : null
    } catch {
      return null
    }
  },

  async fetch(entry, ctx) {
    const apiUrl = resolveApiUrl(entry)
    if (!apiUrl) throw new Error(`greenhouse: cannot derive API URL for ${entry.name}`)
    assertGreenhouseUrl(apiUrl)
    // redirect:'error' prevents SSRF via server-side redirects; combined with
    // assertGreenhouseUrl above it guarantees the final hostname stays in the allowlist.
    const api = new URL(apiUrl)
    api.searchParams.set('content', 'true')
    const json = await ctx.fetchJson(api.href, { redirect: 'error' })
    const jobs = Array.isArray(json?.jobs) ? json.jobs : []
    // Job contract (providers/_types.js): a non-empty title and an absolute http(s) URL.
    return jobs
      .filter((j) => j?.title && isJobUrl(j.absolute_url))
      .map((j) => ({
        title: j.title,
        description: String(j.content || '')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/<\/?(?:p|li|br|h[1234])\b[^>]*>/gi, '\n')
          .replace(/<[^>]*>/g, '')
          .replace(/&amp;/g, '&')
          .replace(/&nbsp;/g, ' ')
          .replace(/\n+/g, '\n')
          .trim(),
        postingId: j.id,
        requisitionId: j.requisition_id || '',
        url: j.absolute_url,
        company: entry.name,
        location: j.location?.name || '',
      }))
  },
}
