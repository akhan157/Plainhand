// HTTP transport helpers shared across providers.
// Files prefixed with _ are never loaded as providers by scan.mjs.

const DEFAULT_TIMEOUT_MS = 10_000;
// Cloudflare marks the page it puts in front of a site with `cf-mitigated: challenge`,
// usually as HTTP 403 or 429. It is not a rate limit, though it can come and go.
export const isBotCheck = response => /^challenge$/i.test(response?.headers?.get?.('cf-mitigated') || '');
export const DEFAULT_USER_AGENT = 'Mozilla/5.0 (compatible; career-ops/1.3)';

// The timeout bounds the whole request, body included: a server that sends headers
// and then stalls the body must not hold a scan open past timeoutMs.
async function fetchWithTimeout(url, { timeoutMs = DEFAULT_TIMEOUT_MS, headers = {}, method = 'GET', body = null, redirect = 'follow' } = {}, read = res => res) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: { 'user-agent': DEFAULT_USER_AGENT, ...headers },
      body,
      redirect,
      signal: controller.signal,
    });
    if (!res.ok) {
      const responseText = await res.text().catch(error => {
        if (controller.signal.aborted || error?.name === 'AbortError') throw error;
        return '';
      });
      const snippet = responseText.replace(/\s+/g, ' ').trim().slice(0, 300);
      const err = new Error(snippet ? `HTTP ${res.status}: ${snippet}` : `HTTP ${res.status}`);
      err.status = res.status;
      err.retryAfter = res.headers?.get?.('retry-after');
      err.botCheck = isBotCheck(res);
      err.body = responseText;
      throw err;
    }
    return await read(res);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(url, opts = {}) {
  return fetchWithTimeout(url, opts, res => res.json());
}

export async function fetchText(url, opts = {}) {
  return fetchWithTimeout(url, opts, res => res.text());
}

export function makeHttpCtx() {
  return {
    transport: 'http',
    fetchJson,
    fetchText,
  };
}
