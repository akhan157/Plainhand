import { empty, addJob, save, sha } from '../src/core/store.mjs'
import { fact, compose } from '../src/core/evidence.mjs'
export const posting = {
  company: 'Acme Robotics',
  title: 'Mechanical Engineer',
  url: 'https://job-boards.greenhouse.io/acme/jobs/4012345',
  description: 'Build robots.\nPreferred: Rust',
}
export const fakePrint = async (html) => ({ bytes: Buffer.from('%PDF-1.4 ' + html), pages: 1 })
export function fixture() {
  const s = empty()
  s.contact = {
    name: 'Jordan Example',
    email: 'jordan@example.invalid',
    location: 'Boston',
    phone: '555-0101',
    links: 'https://example.invalid',
  }
  s.facts = [
    fact({
      quote: 'Built robots for 15 pilots.',
      kind: 'Experience',
      role: 'Builder, Fiction Works',
      dates: '2020 – 2023',
      ownership: 'Contributor',
    }),
    fact({ kind: 'Skills', quote: 'Rust, C++, CAD' }),
  ]
  addJob(s, posting)
  return s
}
export async function ready() {
  const s = fixture(),
    j = s.jobs[0]
  await save(s, j, compose(j, s.facts), fakePrint, { approve: true, ack: true })
  return s
}
export const memory = (state) => ({ read: () => structuredClone(state), update: async (fn) => fn(state) })
