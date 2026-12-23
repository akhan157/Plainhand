import { join } from 'node:path'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { atomic } from '../core/store.mjs'
import { system, parse, guard } from './prompt.mjs'
import { executeDirectApi, models } from './direct-api.mjs'
import { createLocalChatgpt } from './chatgpt-local.mjs'
import { runCLI } from './managed.mjs'
export function vault(dir, os) {
  const file = (id) => {
    if (!/^[a-z-]+$/.test(id)) throw Error('Invalid vault entry.')
    return join(dir, id + '.key')
  }
  function check() {
    if (!os.isEncryptionAvailable() || os.getSelectedStorageBackend?.() === 'basic_text')
      throw Error('Unlock or configure your OS keychain before saving credentials.')
  }
  return {
    has: (id) => existsSync(file(id)),
    write(id, text) {
      check()
      atomic(file(id), os.encryptString(text))
    },
    read(id, fallback = '') {
      if (!existsSync(file(id))) return fallback
      check()
      return os.decryptString(readFileSync(file(id)))
    },
    remove: (id) => rmSync(file(id), { force: true }),
  }
}
export function connections(secrets, fetchImpl = fetch) {
  const transport = (url, opts = {}) => {
    return fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(30000), ...opts })
  }
  const chat = createLocalChatgpt({ workspace: secrets, fetchImpl: transport })
  return {
    chat,
    async status() {
      return { chat: await chat.status(), keys: Object.keys(models).filter((id) => secrets.has(id)), models }
    },
    async ask(state, payload) {
      const { provider: id } = state
      const prompt = JSON.stringify(payload)
      guard(JSON.stringify({ system, prompt }), state.exclusions)
      if (id === 'chatgpt') {
        return chat.agent(null, prompt, null, { checkBody: (body) => guard(body, state.exclusions) })
      }
      if (['claude', 'codex'].includes(id))
        return parse(await runCLI(id, guard(system + '\n' + prompt, state.exclusions)))
      if (!Object.hasOwn(models, id) || !secrets.has(id))
        throw Error('Choose an AI provider in Connections first.')
      const { key, model } = JSON.parse(secrets.read(id))
      return parse(
        await executeDirectApi(id, {
          system,
          prompt,
          key,
          model,
          fetchImpl: (url, opts) => {
            guard(url, state.exclusions)
            guard(opts.body, state.exclusions)
            return transport(url, opts)
          },
        }),
      )
    },
  }
}
