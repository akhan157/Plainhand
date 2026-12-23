import { fact, assertEligible, evaluate, compose } from './evidence.mjs'
import { findJob, view, revision, addJob, refreshFacts, save, deliver } from './store.mjs'
import { track, discover } from './jobs.mjs'
import { capture } from './extension.mjs'
import { draft, suggest } from '../ai/prompt.mjs'
import { models } from '../ai/direct-api.mjs'

export function service({ db, print, ai, secrets, host }) {
  function current(s, data) {
    const j = findJob(s, data.id)
    if (data.revision !== revision(s, j)) throw Error('This job changed. Reload before continuing.')
    return j
  }
  return async function invoke(action, data = {}) {
    const s = db.read()
    const update = (fn) => db.update((state) => fn(state, current(state, data)))
    switch (action) {
      case 'state':
        return { ...view(s), ai: await ai.status(), port: host.port }
      case 'contact': {
        // Revoke in a separate committed transaction before printing. A failed
        // rebuild must never make the previous contact details deliverable.
        const changed = await db.update((state) => {
          const contact = Object.fromEntries(
            Object.keys(state.contact).map((k) => [k, String(data[k] || '').trim()]),
          )
          if (!contact.name) throw Error('Enter your name.')
          if (JSON.stringify(contact) === JSON.stringify(state.contact)) return false
          state.contact = contact
          for (const job of state.jobs) job.approval = null
          return true
        })
        if (!changed) return
        return db.update(async (state) => {
          let failed = 0
          for (const job of state.jobs) {
            if (!job.packet || job.fit.hardBlockers.length) continue
            try {
              await save(state, job, job.packet, print)
            } catch {
              failed++
            }
          }
          if (failed) return 'Contact saved. Rebuild stale documents in Studio before approval.'
        })
      }
      case 'fact':
        return db.update((state) => {
          const next = fact(data, data.id || undefined)
          const facts = state.facts.filter((f) => f.id !== next.id)
          facts.push(next)
          refreshFacts(state, facts)
        })
      case 'removeFact':
        return db.update((state) =>
          refreshFacts(
            state,
            state.facts.filter((f) => f.id !== data.id),
          ),
        )
      case 'job':
        return db.update((state) => addJob(state, data))
      case 'scan':
        return discover(data)
      case 'fit':
        return update((state, j) => {
          j.description = data.description
          j.fit = evaluate(data.requirements, state.facts)
          j.approval = null
        })
      case 'prepare':
        return update(async (state, j) => {
          assertEligible(j)
          if (j.packet) throw Error('Open the existing draft to keep your edits.')
          await save(state, j, compose(j, state.facts), print)
        })
      case 'auto':
        return db.update(async (state) => {
          const ready = state.jobs.filter(
            (j) => !j.packet && !j.submission && j.fit.score >= 4 && !j.fit.hardBlockers.length,
          )
          for (const j of ready) await save(state, j, compose(j, state.facts), print)
          return ready.length
        })
      case 'draft':
        return draft(s, current(s, data), data.packet, ai.ask)
      case 'suggest':
        return suggest(s, current(s, data), data.item, data.action, ai.ask)
      case 'save':
        return update(async (state, j) => save(state, j, data.packet, print, data))
      case 'question':
        return update((state, j) => {
          if (!capture(j, [{ label: data.label, type: 'textarea' }], state.contact).added)
            throw Error('This question is already captured, sensitive or covered by contact details.')
        })
      case 'track':
        return update((state, j) => {
          if (data.status === 'Applied') deliver(state, j)
          track(state, j, data.status)
        })
      case 'copy': {
        const j = current(s, data)
        deliver(s, j)
        return host.copy(
          j.packet.answers
            .filter((a) => a.reviewed && a.text)
            .map((a) => a.label + '\n' + a.text)
            .join('\n\n'),
        )
      }
      case 'download': {
        const j = current(s, data)
        deliver(s, j)
        const dest = await host.choose()
        if (dest) {
          const latest = db.read(),
            job = current(latest, data)
          const files = deliver(latest, job, j.approval)
          return host.download(dest, files, job)
        }
        return false
      }
      case 'open':
        return host.open(current(s, data).url)
      case 'extension':
        return host.extension()
      case 'revoke':
        return db.update((state) => {
          state.connections = state.connections.filter((c) => c.id !== data.id)
        })
      case 'privacy':
        return db.update((state) => {
          state.exclusions = data.text
            .split('\n')
            .map((v) => v.trim())
            .filter(Boolean)
        })
      case 'login': {
        const { url } = await ai.chat.start()
        await host.open(url)
        return
      }
      case 'logout': {
        const result = await ai.chat.signOut()
        await db.update((state) => {
          if (state.provider === 'chatgpt') state.provider = ''
        })
        return result.message
      }
      case 'provider': {
        const { id, key, model } = data
        if (id === 'chatgpt') {
          if ((await ai.chat.status()).status !== 'signed-in') throw Error('Finish signing in first.')
        } else if (['claude', 'codex'].includes(id)) await host.connectCLI(id)
        else if (Object.hasOwn(models, id)) {
          const previous = !key?.trim() && secrets.has(id) ? JSON.parse(secrets.read(id)) : {}
          const apiKey = key?.trim() || previous.key
          if (!apiKey) throw Error('Enter an API key.')
          const selected = model?.trim() || previous.model || models[id]
          if (!/^[A-Za-z0-9._:-]{1,80}$/.test(selected)) throw Error('Enter a valid model ID.')
          secrets.write(id, JSON.stringify({ key: apiKey, model: selected }))
        } else throw Error('Unknown connection.')
        return db.update((state) => {
          state.provider = id
        })
      }
      case 'forget': {
        if (!Object.hasOwn(models, data.id)) throw Error('Unknown key.')
        secrets.remove(data.id)
        return db.update((state) => {
          if (state.provider === data.id) state.provider = ''
        })
      }
      case 'update':
        return host.update()
      default:
        throw Error('Unknown operation.')
    }
  }
}
