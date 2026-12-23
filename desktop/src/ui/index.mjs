import { esc as e, paperCSS } from '../core/page.mjs'
import { extractRequirements } from '../core/evidence.mjs'
import { studio } from './studio.mjs'
const $ = (selector) => document.querySelector(selector)
const root = $('#root'),
  modal = $('#dialog')
root.addEventListener('focusin', (ev) => editor?.focus(ev))
const style = document.createElement('style')
style.textContent = paperCSS
document.head.append(style)
let state,
  selected,
  screen = 'Applications',
  timer,
  poll,
  editor,
  scan
const run = window.plainhand.run
const button = (label, act, id = '', style = '') =>
  `<button class="${style}" data-do="${act}" data-id="${e(id)}">${e(label)}</button>`
const pill = (text, warn = false) => `<span class="pill ${warn ? 'warn' : ''}">${e(text)}</span>`
const field = (name, title, value = '', attrs = '') =>
  `<label>${e(title)}<input name="${name}" value="${e(value)}" ${attrs}></label>`
const area = (name, title, value = '', rows = 4) =>
  `<label>${e(title)}<textarea name="${name}" rows="${rows}">${e(value)}</textarea></label>`
function notify(message, ms = 4500) {
  clearTimeout(timer)
  const target = modal.open ? $('#problem') : $('#alert')
  target.hidden = false
  target.textContent = message
  timer = setTimeout(() => (target.hidden = true), ms)
}
async function busy(task) {
  if (document.body.classList.contains('busy')) return
  document.body.classList.add('busy')
  root.inert = true
  try {
    return await task()
  } catch (err) {
    notify(err.message.replace(/^Error invoking remote method .*?: Error: /, ''), 8000)
  } finally {
    root.inert = false
    document.body.classList.remove('busy')
  }
}
function dialog(title, html, submit, save = 'Save') {
  modal.innerHTML = `<form class="stack"><div class="bar"><h2>${e(title)}</h2><button type="button" id="close">Close</button></div>${html}<div id="problem" class="note warn" hidden></div><button class="primary">${save}</button></form>`
  $('#close').onclick = () => modal.close()
  modal.querySelector('form').onsubmit = (ev) => {
    ev.preventDefault()
    const data = Object.fromEntries(new FormData(ev.target))
    busy(async () => {
      await submit(data)
      modal.close()
      await refresh()
    })
  }
  modal.showModal()
}
const active = () => state.jobs.find((j) => j.id === selected) || state.jobs[0]
const ref = (j) => ({ id: j.id, revision: j.revision })
async function refresh() {
  state = await run('state')
  render()
}
function navigate(view) {
  if (editor?.dirty() && !confirm('Discard unsaved Studio edits?')) return
  editor = null
  screen = view
  root.scrollTop = 0
  return refresh()
}
function render() {
  clearTimeout(poll)
  $('#nav').innerHTML = ['Applications', 'Discover', 'Master résumé', 'Insights']
    .map((v) => `<button data-view="${v}" class="${screen === v ? 'active' : ''}">${v}</button>`)
    .join('')
  $('#connection').textContent = 'Connections · ' + (state.provider || 'Local only')
  const j = active()
  if (screen === 'Studio' && j?.packet) {
    editor = studio({ root, state, job: j, run, refresh, notify, busy, navigate })
    return
  }
  editor = null
  root.onclick = root.oninput = root.onchange = root.onkeydown = null
  const screens = {
    Applications: applications,
    'Master résumé': master,
    Connections: connections,
    Insights: insights,
    Discover: discover,
  }
  root.innerHTML = `<div class="wrap stack">${screens[screen]()}</div>`
  if (screen === 'Connections' && state.ai.chat.status === 'waiting')
    poll = setTimeout(async () => {
      const latest = await run('state')
      if (screen !== 'Connections') return
      if (latest.ai.chat.status === 'signed-in') await run('provider', { id: 'chatgpt' })
      if (latest.ai.chat.status === 'waiting') {
        poll = setTimeout(() => refresh(), 1300)
      } else await refresh()
    }, 1200)
}
function applications() {
  const j = active()
  const head = `<div class="bar"><h1>Applications</h1><div class="cluster">${button('Auto-prepare 4+', 'auto')}${button('+ Add role', 'job', '', 'primary')}</div></div>`
  if (!j)
    return (
      head +
      `<div class="empty stack"><div class="eyebrow">Your private workspace</div><h1>Start with your story.</h1><p>Build a master résumé from your own words. Add a job, map its requirements to your experience and edit both documents before sharing.</p><div class="cluster"><button class="primary" data-view="Master résumé">Build master résumé</button><button data-view="Discover">Browse job boards</button></div></div>` +
      extension()
    )
  return (
    head +
    `<div class="split"><aside class="joblist">${state.jobs.map((item) => `<button class="${item === j ? 'active' : ''}" data-do="select" data-id="${item.id}"><div class="bar"><small>${e(item.company)}</small>${pill(item.submission ? item.status : item.approved ? 'Approved' : item.stale ? 'Review changes' : item.packet ? 'In Studio' : 'Saved', item.stale)}</div><strong>${e(item.title)}</strong><small>${e(item.location || 'Location unspecified')} · ${item.fit.score ?? '—'}/5</small></button>`).join('')}</aside>
 <section class="stack"><div class="panel stack">
 <div class="bar"><span class="eyebrow">${e(j.company)}</span>${button('Open posting ↗', 'open', '', 'small')}</div>
 <h1>${e(j.title)}</h1>
 <div class="cluster">${pill('Posting unconfirmed', true)}${pill(j.fit.score === null ? 'No requirements' : j.fit.score + '/5 keyword fit')}${pill(j.status)}</div>
 <small>${e(j.url)}${j.requisitionId ? ' · Req ' + e(j.requisitionId) : ''}</small>
 ${j.fit.hardBlockers.length ? '<div class="note warn">Hard blocker · resolve it in the requirements before preparation.</div>' : j.fit.score < 4 ? '<div class="note warn">Weak or unknown match. Verify the gaps before investing time in this role.</div>' : ''}
 <div class="cluster">${j.packet ? button('Open Studio', 'studio', '', 'primary') : !j.fit.hardBlockers.length ? button('Prepare documents', 'prepare', '', 'primary') : ''}${button('Edit requirements', 'requirements')}${button('Add form question', 'question')}</div>
 ${j.stale ? '<div class="note warn">Sources or questions changed. Review both documents and save again.</div>' : ''}
 ${j.questions.length ? `<p>${j.questions.length} captured questions · review in Studio</p>` : ''}
 ${j.approved ? `<hr><h3>Manual Kit</h3><p>For Safari, Firefox or any unsupported form. Download both PDFs and your reviewed answers, or copy a document from Studio.</p><div class="cluster">${button('Download kit', 'kit')}${j.packet.answers.some((a) => a.reviewed && a.text) ? button('Copy answers', 'copy') : ''}${!j.submission ? button('I submitted this', 'Applied') : ''}</div>` : ''}
 ${j.submission ? `<hr><div class="cluster">${['Responded', 'Interview', 'Offer', 'Rejected', 'Undo'].map((a) => button(a === 'Undo' ? 'Undo submission' : a, a)).join('')}</div>` : ''}
 </div><div class="panel stack">
 <div class="bar"><h2>Requirements</h2>${button('Refresh matches', 'evaluate', '', 'small')}</div>
 <p>Keyword overlap suggests evidence. Confirm each match and mark deal-breakers yourself.</p>
 ${j.fit.requirements.map((r, index) => `<div class="line stack tight"><div class="bar">${pill({ must: 'Must have', preferred: 'Preferred', blocker: 'Hard blocker' }[r.kind], r.kind === 'blocker')}${button('Map evidence', 'map', index, 'small')}</div><strong>${e(r.text)}</strong>${r.evidence.map((hit) => `<div class="source">${e(state.facts.find((f) => f.id === hit.id)?.quote)}</div>`).join('') || '<small>No evidence mapped</small>'}</div>`).join('') || 'Add the job description to start.'}</div></section></div>`
  )
}
function master() {
  return `<div class="bar"><h1>Master résumé</h1>${button('+ Add evidence', 'fact', '', 'primary')}</div>
 <div class="split"><form class="panel stack" data-form="contact"><h2>Contact details</h2>${Object.entries(
   state.contact,
 )
   .map(([key, value]) =>
     field(
       key,
       { name: 'Full name', email: 'Email', phone: 'Phone', links: 'Links', location: 'Location' }[key],
       value,
       key === 'name' ? 'required' : key === 'email' ? 'type=email' : '',
     ),
   )
   .join(
     '',
   )}<button class="primary">Save contact</button><small>Changes require fresh PDFs and renewed approval.</small></form><section class="panel stack"><h2>Source library</h2><p>Add one exact quote per entry. Use the same role and dates to group related bullets. Originals stay here when you tailor a job.</p>
 ${state.facts.map((f) => `<div class="line stack tight"><div class="bar">${pill(f.kind)}<div class="cluster">${button('Edit', 'fact', f.id, 'small')}${button('Remove', 'removeFact', f.id, 'small danger')}</div></div><strong>${e([f.role, f.project, f.dates].filter(Boolean).join(' · '))}</strong><div>${e(f.quote)}</div><small>${e([f.ownership, ...f.metrics].filter(Boolean).join(' · '))}</small></div>`).join('') || '<div class="note">Start with a summary, skills or a specific achievement.</div>'}</section></div>`
}
function discover() {
  return `<h1>Discover</h1><form class="panel stack" data-form="scan"><h2>Search a public board</h2><p>Greenhouse, Lever or Ashby. Results are a partial snapshot. Open the posting and verify availability yourself.</p><div class="split equal">${field('company', 'Company', '', 'required')}${field('url', 'Board URL', '', 'type=url required placeholder="https://jobs.lever.co/company"')}${field('title', 'Title phrases', '', 'placeholder="Engineer, data analyst"')}${field('location', 'Location alternatives', '', 'placeholder="Boston, remote"')}</div><button class="primary">Search board</button></form>${scan ? `<section class="panel"><p>Showing ${scan.items.length} of ${scan.matched} matches among ${scan.total} returned listings · limit ${scan.limit}. Missing listings have no inferred status.</p>${scan.items.map((j, i) => `<div class="bar line"><div><h3>${e(j.title)}</h3><p>${e(j.location)}</p></div>${button('Save role', 'import', i)}</div>`).join('')}</section>` : ''}`
}
function insights() {
  const { submitted, interviews, silent, pending, mature, rate } = state.insights
  return `<h1>Insights</h1><section class="panel stack"><div class="bar">${[
    [submitted, 'Submitted'],
    [interviews, 'Interviewed'],
    [silent, 'Silent'],
    [pending, 'Waiting'],
    [rate === null ? '—' : rate + '%', 'Interview rate'],
  ]
    .map(([n, name]) => `<div><div class="stat">${n}</div><p>${name}</p></div>`)
    .join(
      '',
    )}</div><p>Interview rate counts interviews and offers across ${mature} applications with a response or at least 14 days of silence. Recent unanswered applications are still waiting. Undone submissions are excluded.</p></section><div class="panel">${state.insights.records.map((j) => `<div class="bar line"><span>${e(j.company)} · ${e(j.title)}<br><small>${e(j.requisitionId || j.postingId)} · ${new Date(j.at).toLocaleDateString()}</small></span>${pill(j.status)}</div>`).join('') || 'Record submissions in Applications or the extension.'}</div>`
}
function extension() {
  return `<section class="panel stack"><div class="bar"><h2>Chrome & Edge</h2>${button('Show extension folder', 'extension')}</div><p>In your browser’s extensions page, enable Developer mode and choose Load unpacked. Select the extension folder. Click Connect in the popup and compare the code in Desktop. Port ${state.port}.</p>${state.connections.map((c) => `<div class="bar"><small>${e(c.origin)}</small>${button('Revoke', 'revoke', c.id)}</div>`).join('')}</section>`
}
function connections() {
  const { chat, models, keys } = state.ai
  return `<div class="bar"><h1>Connections</h1>${button('Check for updates', 'update')}</div>
 <div class="split equal"><div class="stack"><section class="panel stack"><h2>ChatGPT</h2><p>${e(chat.message)}</p><div class="cluster">${chat.status === 'signed-in' ? button('Use ChatGPT', 'provider', 'chatgpt', 'primary') + button('Sign out', 'logout') : button('Sign in with ChatGPT', 'login', '', 'primary')}</div></section>
 <section class="panel stack"><h2>Direct API keys</h2><p>Credentials are encrypted with your OS keychain. Choose a connection to enable AI editing.</p>
 ${Object.entries(models)
   .map(
     ([id, model]) =>
       `<form class="stack tight line" data-form="provider"><input type="hidden" name="id" value="${id}"><h3>${{ openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini' }[id]} ${keys.includes(id) ? pill('Saved') : ''}</h3>${field('key', 'API key', '', 'type=password autocomplete=off placeholder="Enter or replace key"')}${field('model', 'Model', keys.includes(id) ? '' : model, 'placeholder="Keep saved model"')}<div class="cluster"><button>Save & use</button>${keys.includes(id) ? `<button type="button" data-do="forget" data-id="${id}">Forget key</button>` : ''}</div></form>`,
   )
   .join('')}</section></div>
 <div class="stack"><form data-form="privacy" class="panel stack"><h2>Privacy exclusions</h2><p>AI editing sends job details, relevant evidence and selected wording to your chosen provider. Block requests containing private phrases anywhere in the payload.</p>${area('text', 'One phrase per line', state.exclusions.join('\n'))}<button>Save exclusions</button></form>${extension()}
 <details class="panel"><summary>Advanced · managed subscriptions</summary><p>Downloads the official CLI into the app’s private folder and opens browser sign-in when needed. The CLI manages its own credentials.</p><br><div class="cluster">${button('Claude Pro / Max', 'provider', 'claude')}${button('Codex', 'provider', 'codex')}</div></details></div></div>`
}
function editRequirements(j) {
  const row = (r) =>
    `<div class="requirement"><select>${['must', 'preferred', 'blocker'].map((k) => `<option value="${k}" ${k === r.kind ? 'selected' : ''}>${k === 'blocker' ? 'Hard blocker' : k === 'must' ? 'Must have' : 'Preferred'}</option>`).join('')}</select><input value="${e(r.text)}" required><button type="button" aria-label="Remove requirement">×</button></div>`
  dialog(
    'Job requirements',
    area('description', 'Job description', j.description) +
      `<div class="cluster"><button type="button" id="extract">Rebuild from description</button><button type="button" id="add">+ Requirement</button></div><div id="req" class="stack tight">${j.fit.requirements.map(row).join('')}</div>`,
    (data) => {
      const requirements = [...document.querySelectorAll('.requirement')].map((el) => {
        const text = el.querySelector('input').value
        return {
          kind: el.querySelector('select').value,
          text,
          manualIds: j.fit.requirements.find((r) => r.text === text)?.manualIds,
        }
      })
      return run('fit', { ...ref(j), ...data, requirements })
    },
  )
  $('#extract').onclick = () =>
    ($('#req').innerHTML = extractRequirements($('[name=description]').value).map(row).join(''))
  $('#add').onclick = () => $('#req').insertAdjacentHTML('beforeend', row({ text: '' }))
  $('#req').onclick = (ev) => {
    if (ev.target.tagName === 'BUTTON') ev.target.parentElement.remove()
  }
}
async function act(action, id) {
  const j = active()
  if (action === 'select') {
    selected = id
    render()
    root.scrollTop = 0
    return
  }
  if (action === 'job')
    return dialog(
      'Add role',
      field('company', 'Company', '', 'required') +
        field('title', 'Role title', '', 'required') +
        field('url', 'Job URL', '', 'required type=url') +
        field('requisitionId', 'Requisition ID (optional)') +
        field('location', 'Location') +
        area('description', 'Job description · one requirement per line'),
      async (d) => {
        selected = (await run('job', d)).id
      },
    )
  if (action === 'requirements') return editRequirements(j)
  if (action === 'map') {
    const r = j.fit.requirements[id]
    return dialog(
      'Map evidence',
      `<strong>${e(r.text)}</strong>` +
        state.facts
          .map(
            (f) =>
              `<label class="check"><input type="checkbox" name="${f.id}" ${r.evidence.some((hit) => hit.id === f.id) ? 'checked' : ''}>${e(f.quote)}</label>`,
          )
          .join(''),
      (d) => {
        const requirements = structuredClone(j.fit.requirements)
        requirements[id].manualIds = Object.keys(d)
        return run('fit', { ...ref(j), description: j.description, requirements })
      },
    )
  }
  if (action === 'question')
    return dialog('Add a form question', field('label', 'Question', '', 'required'), (d) =>
      run('question', { ...ref(j), ...d }),
    )
  if (action === 'fact') {
    const f = state.facts.find((f) => f.id === id) || {}
    return dialog(
      'Source evidence',
      `<label>Section<select name="kind">${['Experience', 'Projects', 'Skills', 'Summary', 'Education'].map((k) => `<option ${k === f.kind ? 'selected' : ''}>${k}</option>`).join('')}</select></label>` +
        field('role', 'Role & company', f.role) +
        field('project', 'Project', f.project) +
        field('dates', 'Dates', f.dates) +
        field('ownership', 'Your contribution', f.ownership) +
        area('quote', 'Exact quote', f.quote),
      (d) => run('fact', { ...d, id }),
    )
  }
  if (action === 'studio') return navigate('Studio')
  if (action === 'import') {
    selected = (await run('job', scan.items[id])).id
    return navigate('Applications')
  }
  if (action === 'prepare') {
    notify('Building both documents…')
    await run('prepare', ref(j))
    notify('Draft ready.')
    return navigate('Studio')
  }
  if (action === 'evaluate')
    await run('fit', { ...ref(j), description: j.description, requirements: j.fit.requirements })
  else if (['Applied', 'Interview', 'Responded', 'Rejected', 'Offer', 'Undo'].includes(action))
    await run('track', { ...ref(j), status: action })
  else if (action === 'copy') {
    await run('copy', ref(j))
    notify('Reviewed answers copied.')
  } else if (['open', 'kit'].includes(action)) await run(action === 'kit' ? 'download' : action, ref(j))
  else if (action === 'auto')
    notify('Prepared ' + (await run('auto')) + ' new drafts. Review each in Studio.')
  else {
    if (action === 'removeFact' && !confirm('Remove this source? Linked documents will need review.')) return
    if (action === 'provider' && ['claude', 'codex'].includes(id))
      notify('Connecting… Allow the download to finish and complete sign-in in your browser.', 300000)
    const result = await run(action, { id })
    if (action === 'provider') notify('Connected.')
    if (typeof result === 'string' && result) notify(result)
  }
  await refresh()
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('button')
  if (!b || modal.open) return
  if (b.dataset.view) busy(() => navigate(b.dataset.view))
  if (b.dataset.do) busy(() => act(b.dataset.do, b.dataset.id))
})
root.onsubmit = (ev) => {
  ev.preventDefault()
  const name = ev.target.dataset.form
  if (!name) return
  const data = Object.fromEntries(new FormData(ev.target))
  busy(async () => {
    if (name === 'scan') {
      notify('Searching board…')
      scan = await run(name, data)
      notify('Search complete.')
    } else {
      const message = await run(name, data)
      notify(message || 'Saved.')
    }
    await refresh()
  })
}
window.addEventListener('resize', () => editor?.scale())
window.plainhand.onChange(() => {
  if (editor) return editor.sync().catch((err) => notify(err.message))
  if (modal.open || screen !== 'Applications')
    notify('Browser updated. Reopen Applications for the latest roles.')
  else refresh()
})
window.addEventListener('beforeunload', (ev) => {
  if (editor?.dirty() && !confirm('Discard unsaved Studio edits?')) ev.returnValue = false
})
busy(refresh)
