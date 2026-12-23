// Plain data and pure functions shared by the renderer and the main process.
export const uid = () => crypto.randomUUID()
export const normalize = (value) =>
  String(value ?? '')
    .normalize('NFKC')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
const numbers = (value) => normalize(value).match(/(?:[$€£])?\d+(?:[.,]\d+)*(?:%|[kmbx]\b)?/gi) || []
const terms = (value) =>
  new Set(
    normalize(value)
      .toLowerCase()
      .match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu)
      ?.map((s) => s.replace(/[.-]+$/, ''))
      .filter(
        (t) =>
          t.length > 1 &&
          !/^(and|for|the|you|our|your|to|of|in|is|with|have|must|required|preferred|years|are|an|or|will|experience|working|on|as|from|this|that|at|we|be|by|it|who|can|was|into)$/.test(
            t,
          ),
      ) || [],
  )
export function fact(input, id = uid()) {
  const { kind, quote, role = '', project = '', dates = '', ownership = '' } = input
  if (!['Experience', 'Projects', 'Skills', 'Summary', 'Education'].includes(kind) || !normalize(quote))
    throw Error('Choose a section and enter an exact source quote.')
  return { id, kind, quote: quote.trim(), role, project, dates, ownership, metrics: numbers(quote) }
}
export const heading = (f) => [f.project || f.role, f.dates].filter(Boolean).join('  ·  ')
export function extractRequirements(description) {
  return description
    .split(/\n|(?<=[.!?])\s+/)
    .map(normalize)
    .filter(Boolean)
    .map((text) => ({
      text,
      kind: /^(?:blocker|hard blocker)\s*:/i.test(text)
        ? 'blocker'
        : /preferred|bonus|nice to have|a plus/i.test(text)
          ? 'preferred'
          : 'must',
    }))
}
export function evaluate(requirements, facts) {
  const mapped = requirements.map(({ text, kind, manualIds }) => {
    if (!['must', 'preferred', 'blocker'].includes(kind) || !normalize(text))
      throw Error('Check the requirement type and text.')
    const target = terms(text)
    const hits = facts
      .map((f) => {
        const source = terms([f.quote, heading(f), f.ownership].join(' '))
        const common = [...target].filter((t) => source.has(t))
        return { id: f.id, common, score: common.length / Math.max(1, target.size) }
      })
      .filter((hit) => (manualIds ? manualIds.includes(hit.id) : hit.score > 0))
      .sort((a, b) => b.score - a.score)
    return {
      text,
      kind,
      ...(manualIds ? { manualIds } : {}),
      evidence: hits.slice(0, manualIds ? hits.length : 3),
    }
  })
  const weight = (r) => (r.kind === 'preferred' ? 1 : 2)
  const total = mapped.reduce((n, r) => n + weight(r), 0)
  const hardBlockers = mapped.filter((r) => r.kind === 'blocker').map((r) => r.text)
  const matched = mapped.reduce((n, r) => n + (r.evidence.length ? weight(r) : 0), 0)
  return {
    requirements: mapped,
    hardBlockers,
    score: hardBlockers.length ? 0 : total ? Math.round((50 * matched) / total) / 10 : null,
  }
}
export function assertEligible(job) {
  if (!job.fit || job.fit.hardBlockers.length || job.fit.requirements.some((r) => r.kind === 'blocker'))
    throw Error('Resolve hard blockers before preparing or delivering this application.')
}
export const layoutDefaults = () => ({ size: 'Letter', font: 11, leading: 1.34, margin: 0.65, density: 7 })
export function selectEvidence(job, facts, budget = 43) {
  assertEligible(job)
  const ranked = facts
    .map((f) => {
      const relevance = job.fit.requirements.reduce(
        (n, r) => n + (r.evidence.find((e) => e.id === f.id)?.score ?? 0) * (r.kind === 'must' ? 3 : 1),
        0,
      )
      const lines = Math.ceil(f.quote.length / 85) + 1
      return { id: f.id, lines, relevance, group: f.kind + '|' + heading(f) }
    })
    .sort((a, b) => b.relevance - a.relevance)
  const groups = new Set()
  let remaining = budget
  for (const item of ranked) {
    const cost = item.lines + (groups.has(item.group) ? 0 : 2)
    item.included = cost <= remaining || !groups.size
    if (item.included) {
      remaining -= cost
      groups.add(item.group)
    }
  }
  return { ranked, budget, remaining }
}
export function node(kind, text, extra = {}) {
  return { id: uid(), kind, text, children: [], ...extra }
}
export function flatten(nodes, all = false) {
  return nodes.flatMap((n) => (!all && n.excluded ? [] : [n, ...flatten(n.children, all)]))
}
export function locate(nodes, id) {
  for (const [index, item] of nodes.entries()) {
    if (item.id === id) return { item, index, nodes }
    const found = locate(item.children, id)
    if (found) return { ...found, ancestors: [item, ...(found.ancestors || [])] }
  }
}
export function change(nodes, id, action, value) {
  const { item, index, nodes: list, ancestors = [] } = locate(nodes, id)
  if (action === 'up' && index > 0) list.splice(index - 1, 0, ...list.splice(index, 1))
  if (action === 'down' && index < list.length - 1) list.splice(index + 1, 0, ...list.splice(index, 1))
  if (action === 'toggle') {
    item.excluded = !item.excluded
    if (!item.excluded) {
      for (const parent of ancestors) parent.excluded = false
      if (item.children.every((child) => child.excluded)) {
        for (const child of flatten(item.children, true)) child.excluded = false
      }
    }
  }
  if (action === 'delete') list.splice(index, 1)
  if (action === 'add') item.children.push(node('bullet', value || '', { author: 'user' }))
  if (['edit', 'suggest'].includes(action)) {
    item.text = value
    item.author = action === 'edit' ? 'user' : 'ai'
  }
}
export function compose(job, facts, plan = selectEvidence(job, facts)) {
  assertEligible(job)
  if (!plan.ranked.length) throw Error('Add evidence to your master résumé first.')
  const resume = []
  const byId = new Map(facts.map((f) => [f.id, f]))
  for (const selection of plan.ranked) {
    const f = byId.get(selection.id)
    let section = resume.find((s) => s.text === f.kind)
    if (!section) {
      section = node('section', f.kind)
      resume.push(section)
    }
    let parent = section
    if (heading(f)) {
      parent = section.children.find((n) => n.kind === 'heading' && n.text === heading(f))
      if (!parent) {
        parent = node('heading', heading(f), { sourceId: f.id })
        section.children.push(parent)
      }
    }
    parent.children.push(
      node(['Skills', 'Summary'].includes(f.kind) ? 'line' : 'bullet', f.quote, {
        sourceId: f.id,
        excluded: !selection.included,
      }),
    )
  }
  for (const section of resume)
    for (const n of section.children)
      if (n.kind === 'heading') n.excluded = n.children.every((b) => b.excluded)
  resume.sort((a, b) => Number(b.text === 'Summary') - Number(a.text === 'Summary'))
  const focus = byId.get(plan.ranked[0].id)
  const cover = [
    node('paragraph', `Dear ${job.company} hiring team,`),
    node(
      'paragraph',
      `I’m applying for the ${job.title} role at ${job.company}. I’d like to share an example of my work${focus.project ? ' on ' + focus.project : focus.role ? ' as ' + focus.role : ''}.`,
      { sourceIds: [focus.id] },
    ),
    node('paragraph', focus.quote, { sourceId: focus.id }),
    node(
      'paragraph',
      'I’d welcome a conversation about your priorities for this role and how I could contribute. Thank you for your time.',
    ),
    node('paragraph', 'Sincerely,'),
  ]
  return {
    resume,
    cover,
    plan,
    layout: { resume: layoutDefaults(), cover: { ...layoutDefaults(), font: 12, margin: 0.9, density: 15 } },
    answers: structuredClone(job.questions || []),
  }
}
export function audit(item, facts) {
  const f = facts.find((f) => f.id === item.sourceId)
  const source = f ? (item.kind === 'heading' ? heading(f) : f.quote) : ''
  const text = normalize(item.text)
  if (text && text === normalize(source)) return { badge: 'Verified', calibration: 'balanced', source }
  const added = numbers(text).filter((n) => !numbers(source).includes(n))
  const stronger =
    /\b(led|managed|owned|directed|founded|architected|solely|doubled|tripled|spearheaded|head of|chief|senior)\b/gi
  const over = (text.match(stronger) || []).filter(
    (v) => !(source.match(stronger) || []).some((w) => w.toLowerCase() === v.toLowerCase()),
  )
  const stretched = added.length > 0 || over.length > 0
  const badge = !stretched && text && item.author === 'user' ? 'Edited by you' : 'Needs check'
  return { badge, source, calibration: stretched ? 'stretched' : 'unverified', flags: [...added, ...over] }
}
export function review(packet, facts) {
  const resume = flatten(packet.resume),
    cover = flatten(packet.cover)
  const checks = [...resume, ...cover, ...packet.answers.filter((a) => a.text)]
    .filter((n) => n.kind !== 'section' && (n.author || n.sourceId))
    .map((n) => ({ id: n.id, ...audit(n, facts) }))
  const warnings = []
  const duplicate = cover.some(
    (n) => n.text.length > 45 && resume.some((r) => normalize(r.text).includes(normalize(n.text))),
  )
  if (duplicate) warnings.push('The letter repeats a résumé line. Explain its relevance instead.')
  if (
    [...cover, ...resume].some((n) =>
      /\b(leverage|synergy|dynamic professional|results.driven|passionate about)\b/i.test(n.text),
    )
  )
    warnings.push('Replace generic wording with a concrete example.')
  if (checks.some((c) => c.calibration === 'stretched'))
    warnings.push('Check new numbers and ownership claims against your sources.')
  if (checks.some((c) => c.badge === 'Needs check'))
    warnings.push('Review unverified wording before approval.')
  return {
    checks,
    warnings,
    calibration: checks.some((c) => c.calibration === 'stretched')
      ? 'stretched'
      : checks.some((c) => c.calibration === 'unverified')
        ? 'unverified'
        : 'balanced',
  }
}
