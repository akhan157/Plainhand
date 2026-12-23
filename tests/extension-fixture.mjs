import { ready, memory } from '../desktop/tests/fixture.mjs'
import { sha, addJob } from '../desktop/src/core/store.mjs'
import { extensionAPI } from '../desktop/src/core/extension.mjs'
export const WHY_QUESTION = 'What draws you to robotics?'
export const origin = 'chrome-extension://' + 'a'.repeat(32)
export async function approvedWorkspace() {
  const s = await ready()
  addJob(s, {
    company: 'Beta',
    title: 'Writer',
    url: 'https://jobs.lever.co/beta/8f1e2d3c-1111-2222-3333-444455556666',
  })
  s.connections.push({ origin, hash: sha('test-token') })
  return extensionAPI({ db: memory(s) })
}
export async function callApi(api, method, path, body, headers) {
  try {
    const result = await api(origin, headers.authorization.slice(7), path.slice(15), JSON.parse(body || '{}'))
    return { raw: Buffer.isBuffer(result) ? result : JSON.stringify(result), status: 200, headers: {} }
  } catch (error) {
    return { raw: JSON.stringify({ error: error.message }), status: 400, headers: {} }
  }
}
