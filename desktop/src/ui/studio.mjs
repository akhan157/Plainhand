import { esc as e, sheet, measure, showPage, documentRows } from '../core/page.mjs'
import { change, locate, node, audit, review, flatten, heading } from '../core/evidence.mjs'

export function studio({ root, state, job, run, refresh, notify, busy, navigate }) {
  const $ = (q) => root.querySelector(q)
  const call = (name, data = {}) => run(name, { id: job.id, revision: job.revision, ...data })
  let packet = structuredClone(job.packet),
    kind = 'resume',
    focus,
    proposal,
    index = 0,
    ack = false,
    group,
    stamp = 0
  const undo = [],
    redo = []
  const dirty = () => JSON.stringify(packet) !== JSON.stringify(job.packet)
  const focused = () =>
    kind === 'answers' ? packet.answers.find((a) => a.id === focus) : locate(packet[kind], focus)?.item
  const button = (action, label, id = '', css = '') =>
    `<button data-act="${action}" data-target="${e(id)}" class="${css}">${e(label)}</button>`
  function checkpoint(id) {
    if (!id || group !== id || Date.now() - stamp > 650) {
      undo.push(structuredClone(packet))
      if (undo.length > 80) undo.shift()
    }
    group = id
    stamp = Date.now()
    redo.length = 0
    proposal = null
    ack = false
  }
  function history(from, to) {
    if (!from.length) return
    to.push(packet)
    packet = from.pop()
    group = null
    proposal = null
    ack = false
    render()
  }
  function outline(nodes, depth = 0) {
    return nodes
      .map(
        (n) =>
          `<div class="branch ${n.excluded ? 'off' : ''} ${n.kind}" style="margin-left:${depth * 8}px"><input type="checkbox" data-toggle="${n.id}" aria-label="Include ${e(n.text)}" ${n.excluded ? '' : 'checked'}><button title="${e(n.text)}" class="${focus === n.id ? 'active' : ''}" data-act="focus" data-target="${n.id}">${e(n.text || 'Empty line')}</button></div>${outline(n.children, depth + 1)}`,
      )
      .join('')
  }
  function tools() {
    const layout = packet.layout[kind]
    if (!layout)
      return '<p>Only reviewed answers will be included. Leave a question blank to answer it yourself.</p>'
    const range = (key, name, min, max, step) =>
      `<label>${name}<input data-prop="${key}" type="number" value="${layout[key]}" min="${min}" max="${max}" step="${step}"></label>`
    return `<select aria-label="Page size" data-prop="size"><option>Letter</option><option ${layout.size === 'A4' ? 'selected' : ''}>A4</option></select>
  ${range('font', 'Font pt', 9, 16, 0.5)}${range('leading', 'Line', 1.1, 2, 0.01)}${range('margin', 'Margin in', 0.35, 1.5, 0.05)}${range('density', 'Spacing', 0, 24, 1)}
  ${button('fit', 'Fit to 1 page')}${button('copy', 'Copy text')}`
  }
  function answers() {
    return `<section class="answers panel stack"><h2>Employer questions</h2><p>Drafts require your review. Sensitive questions stay in the employer’s form.</p>${packet.answers.map((a) => `<div class="line stack tight"><small>${e(a.section)} ${a.required ? 'Required' : ''} ${e(a.options?.join(' · '))}</small><label>${e(a.label)}<textarea data-answer="${a.id}">${e(a.text)}</textarea></label><div class="bar">${button('answer', 'Draft answer', a.id)}<span class="pill warn" id="label-${a.id}">${a.reviewed ? 'Reviewed' : a.author === 'ai' ? 'AI draft · review' : 'Not reviewed'}</span><label class="check"><input data-reviewed="${a.id}" type="checkbox" ${a.reviewed ? 'checked' : ''}>I reviewed this</label></div></div>`).join('') || '<div class="note">Use Capture questions in the browser popup or add a question in Applications.</div>'}</section>`
  }
  function render() {
    if (kind !== 'answers' && !focused())
      focus = documentRows(packet[kind]).find((n) => n.sourceId)?.id || packet[kind][0]?.id
    root.innerHTML = `<div class="studio"><div class="bar titlebar">
   <div class="cluster">${button('back', '‹ Roles')}<div><div class="eyebrow">${e(job.company)}</div><h2>${e(job.title.slice(0, 46))}</h2></div></div>
   <div class="tabs">${['resume', 'cover', 'answers'].map((k, i) => button('tab', ['Résumé', 'Cover letter', 'Answers · ' + packet.answers.length][i], k, k === kind ? 'active' : '')).join('')}</div>
   <div class="cluster"><span id="saved" class="pill"></span>${button('save', 'Save PDFs')}${button('approve', 'Approve both', '', 'primary')}</div></div>
   <div class="cluster tools compact">${button('undo', '↶ Undo')}${button('redo', '↷ Redo')}${tools()}<span class="spacer"></span>${button('draft', 'Tailor both with AI')}</div>
   <div class="desk"><aside class="rail stack"><div class="eyebrow">Outline</div><div id="outline"></div><div id="structure" class="cluster compact"></div></aside>
   <div class="canvas">${kind === 'answers' ? answers() : `<div class="meter cluster compact">${button('prev', '‹')}<span id="pages"></span>${button('next', '›')}<span id="overflow"></span></div><div class="paperwrap"></div>`}</div>
   <aside class="rail right stack"><div id="inspect" class="stack tight"></div><hr><div id="quality" class="stack tight"></div></aside></div></div>`
    if (kind !== 'answers') draw()
    panels()
  }
  function draw() {
    $('.paperwrap').innerHTML = sheet(packet, kind, state.contact, true)
    scale()
    meter()
  }
  function scale() {
    if (!$('.sheet')) return
    const width = parseFloat(getComputedStyle($('.sheet')).width)
    $('.paperwrap').style.zoom = String(Math.min(1, ($('.canvas').clientWidth - 34) / width))
  }
  function meter() {
    const page = $('.sheet')
    const result = measure(page)
    index = Math.min(result.pages - 1, Math.max(0, index))
    showPage(page, index)
    $('#pages').textContent = `Page ${index + 1} of ${result.pages}`
    $('#overflow').textContent = result.lines ? 'Overflow: +' + result.lines + ' lines' : 'Fits on one page'
    $('#overflow').className = 'pill' + (result.lines ? ' warn' : '')
    return result.pages
  }
  function panels() {
    const n = focused(),
      a = n && audit(n, state.facts),
      checks = review(packet, state.facts)
    const modified = dirty()
    $('#saved').textContent = modified ? 'Unsaved' : job.approved ? 'Approved' : job.stale ? 'Stale' : 'Draft'
    $('#saved').className = 'pill' + (modified || job.stale ? ' warn' : '')
    $('[data-act=undo]').disabled = !undo.length
    $('[data-act=redo]').disabled = !redo.length
    $('#outline').innerHTML =
      kind === 'answers' ? '<p>Review custom answers in order.</p>' : outline(packet[kind])
    $('#structure').innerHTML =
      kind === 'answers'
        ? ''
        : (n
            ? button('up', '↑ Up') + button('down', '↓ Down') + button('delete', 'Delete', '', 'danger')
            : '') + button('add', kind === 'cover' ? '+ Paragraph' : '+ Bullet')
    if (kind === 'resume') {
      const known = new Set(
        flatten(packet.resume, true)
          .filter((n) => n.kind !== 'heading')
          .map((n) => n.sourceId),
      )
      const missing = state.facts.filter((f) => !known.has(f.id))
      if (missing.length)
        $('#structure').insertAdjacentHTML(
          'beforeend',
          '<details><summary>From master résumé</summary>' +
            missing.map((f) => button('restore', f.quote.slice(0, 60), f.id)).join('') +
            '</details>',
        )
    }
    $('#inspect').innerHTML =
      `<div class="eyebrow">Writing assistant</div>` +
      (n
        ? `
   <h3>${e(n.label || n.kind)} · <span class="pill ${a.badge === 'Needs check' ? 'warn' : ''}">${a.badge}</span></h3>
   ${a.source ? `<div class="source">${e(a.source)}</div>` : '<small>No exact source linked</small>'}
   ${a.flags?.length ? `<p class="note warn">Check ${e(a.flags.join(', '))}</p>` : ''}
   <div class="cluster compact">${['Tighten', 'Tailor to JD', 'Humanize', 'Check evidence'].map((v) => button('suggest', v, v)).join('')}</div>
   ${proposal ? `<div class="proposal">${e(proposal.text)}</div><p>${e(proposal.note)}</p><div class="cluster">${button('accept', 'Use wording')}${button('reject', 'Dismiss')}</div>` : ''}`
        : '<p>Select a line to inspect its source or revise just that passage.</p>')
    $('#quality').innerHTML =
      `<div class="bar"><h3>Review</h3><span class="pill ${checks.calibration === 'balanced' ? '' : 'warn'}">${checks.calibration}</span></div>
  ${[...new Set([...checks.warnings, ...(packet.notices || []), ...(!modified ? job.review.warnings : [])])].map((w) => `<div class="note warn">${e(w)}</div>`).join('')}
  <label class="check"><input type="checkbox" id="ack" ${ack ? 'checked' : ''}>I checked both documents, claims and page breaks.</label>
  ${job.approved && !modified ? button('download', 'Download Manual Kit') : ''}
  <small>Approval enables browser filling. Only you can submit.</small>`
  }
  function select(id) {
    if (focus !== id) {
      proposal = null
      focus = id
      group = null
    }
    panels()
  }
  function focusLine(id) {
    select(id)
    const row = $(`[data-id="${id}"]`)
    if (!row) return
    const page = $('.sheet')
    index += Math.floor(
      (row.getBoundingClientRect().left - $('.window').getBoundingClientRect().left + 1) /
        page.getBoundingClientRect().width,
    )
    meter()
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  async function act(action, id) {
    if (action === 'back') return navigate('Applications')
    if (action === 'tab') {
      kind = id
      index = 0
      focus = null
      proposal = null
      render()
      return
    }
    if (action === 'undo') return history(undo, redo)
    if (action === 'redo') return history(redo, undo)
    if (action === 'focus') return focusLine(id)
    if (action === 'prev' || action === 'next') {
      index += action === 'next' ? 1 : -1
      meter()
      return
    }
    if (action === 'copy') {
      await navigator.clipboard.writeText($('.flow').innerText)
      notify('Document copied.')
      return
    }
    if (action === 'save' || action === 'approve') {
      if (action === 'approve' && !ack) throw Error('Check both documents and confirm your review first.')
      await call('save', { packet, approve: action === 'approve', ack })
      await refresh()
      notify(action === 'approve' ? 'Approved. Both PDFs refreshed.' : 'Saved both PDFs.')
      return
    }
    if (action === 'download') {
      await call('download')
      return
    }
    if (action === 'reject') {
      proposal = null
      panels()
      return
    }
    if (action === 'suggest' || action === 'answer') {
      if (action === 'answer') select(id)
      const item = focused()
      notify('Reviewing this passage…')
      proposal = await call('suggest', { item, action: action === 'answer' ? 'Draft answer' : id })
      panels()
      notify('Suggestion ready.')
      return
    }
    if (action === 'draft') {
      notify('Drafting and reviewing both documents…')
      const draft = await call('draft', { packet })
      checkpoint()
      packet = draft
      render()
      notify('Draft ready. Review before saving.')
      return
    }
    const n = focused(),
      suggestion = proposal
    checkpoint()
    if (action === 'accept') {
      if (kind === 'answers')
        Object.assign(n, {
          text: suggestion.text,
          author: 'ai',
          reviewed: false,
          sourceIds: suggestion.sourceIds,
        })
      else {
        change(packet[kind], focus, 'suggest', suggestion.text)
        n.sourceIds = suggestion.sourceIds
      }
    } else if (action === 'fit') {
      const layout = packet.layout[kind]
      while (meter() > 1) {
        if (layout.density > 2) layout.density--
        else if (layout.margin > 0.4) layout.margin = +(layout.margin - 0.05).toFixed(2)
        else if (layout.leading > 1.12) layout.leading = +Math.max(1.12, layout.leading - 0.03).toFixed(2)
        else if (layout.font > 9) layout.font = Math.max(9, layout.font - 0.5)
        else {
          notify('Still over one page. Shorten or exclude a line.')
          break
        }
        draw()
      }
    } else if (action === 'restore') {
      const f = state.facts.find((f) => f.id === id)
      let section = packet.resume.find((n) => n.text === f.kind)
      if (!section) {
        section = node('section', f.kind)
        packet.resume.push(section)
      }
      section.excluded = false
      let parent = section
      if (heading(f)) {
        parent = section.children.find((n) => n.kind === 'heading' && n.text === heading(f))
        if (!parent) {
          parent = node('heading', heading(f), { sourceId: f.id })
          section.children.push(parent)
        }
        parent.excluded = false
      }
      const row = node(['Summary', 'Skills'].includes(f.kind) ? 'line' : 'bullet', f.quote, {
        sourceId: f.id,
      })
      parent.children.push(row)
      focus = row.id
    } else if (action === 'add') {
      const newItem = node(kind === 'cover' ? 'paragraph' : 'bullet', '', { author: 'user' })
      if (kind === 'resume' && n && ['section', 'heading'].includes(n.kind)) n.children.push(newItem)
      else if (n) {
        const { nodes, index } = locate(packet[kind], focus)
        nodes.splice(index + 1, 0, newItem)
      } else packet[kind].push(newItem)
      focus = newItem.id
    } else change(packet[kind], focus, action)
    render()
    if (['up', 'down', 'add', 'restore'].includes(action)) focusLine(focus)
  }
  root.onclick = (ev) => {
    if (ev.target.dataset.id || ev.target.dataset.answer) handleFocus(ev)
    const b = ev.target.closest('[data-act]')
    if (!b) return
    const { act: operation, target } = b.dataset
    if (['save', 'approve', 'download', 'answer', 'suggest', 'draft', 'back', 'copy'].includes(operation))
      busy(() => act(operation, target))
    else act(operation, target).catch((err) => notify(err.message))
  }
  const handleFocus = (ev) => {
    const id = ev.target.dataset.id || ev.target.dataset.answer
    if (id) select(id)
  }
  root.oninput = (ev) => {
    const el = ev.target,
      id = el.dataset.id || el.dataset.answer
    if (!id) return
    if (focus !== id) select(id)
    checkpoint(id)
    if (el.dataset.answer) {
      Object.assign(focused(), { text: el.value, author: 'user', reviewed: false })
      $(`[data-reviewed="${id}"]`).checked = false
      $('#label-' + id).textContent = 'Edited · review'
    } else {
      change(packet[kind], id, 'edit', el.innerText)
      meter()
    }
    panels()
  }
  root.onchange = (ev) => {
    const el = ev.target,
      { prop, toggle, reviewed } = el.dataset
    if (el.id === 'ack') {
      ack = el.checked
      return
    }
    if (!prop && !toggle && !reviewed) return
    if (prop && !el.checkValidity()) {
      el.value = packet.layout[kind][prop]
      return
    }
    checkpoint()
    if (prop) packet.layout[kind][prop] = prop === 'size' ? el.value : Number(el.value)
    if (toggle) change(packet[kind], toggle, 'toggle')
    if (reviewed) packet.answers.find((a) => a.id === reviewed).reviewed = el.checked
    render()
  }
  root.onkeydown = (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ['z', 'y', 's'].includes(ev.key.toLowerCase())) {
      ev.preventDefault()
      if (ev.key === 's') busy(() => act('save'))
      else if (ev.shiftKey || ev.key === 'y') history(redo, undo)
      else history(undo, redo)
    }
  }
  render()
  return {
    dirty,
    focus: handleFocus,
    scale,
    async sync() {
      const latest = (await run('state')).jobs.find((j) => j.id === job.id)
      if (!latest || job.revision === latest.revision) return
      // Browser writes are additive. Preserve local editing and undo history while
      // merging the new questions, which must each be reviewed before delivery.
      for (const p of [packet, ...undo, ...redo]) {
        for (const q of latest.questions)
          if (!p.answers.some((a) => a.id === q.id)) p.answers.push(structuredClone(q))
      }
      Object.assign(job, latest)
      ack = false
      if (kind === 'answers') render()
      else {
        $('[data-target=answers]').textContent = 'Answers · ' + packet.answers.length
        panels()
      }
      notify('Browser changes received. Review the latest questions before approval.')
    },
  }
}
