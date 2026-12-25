import { html, useState } from '../../vendor/preact-htm.mjs';
import { call, finished, go, useHome, useLive } from '../api.mjs';
import { ago, Button, confirm, Dialog, Field, Icon, notify, plural, Problem, SavedInput } from '../ui.mjs';
import { Fit, STATUS } from './jobs.mjs';

const STANDING = { met: ['Met', 'good'], partial: ['Partly', 'you'], unknown: ['Not on record', 'none'], unmet: ['Not met', 'check'] };
export function Job({ rest: [jobId] }) {
  const { data: job, error, reload } = useLive('job', { jobId }), home = useHome(), task = home?.tasks.find(t => t.jobId === jobId);
  if (!job) return error ? html`<div class="page"><${Problem} error=${error} /><a href="#/jobs">Back to jobs</a></div>` : null;
  const work = action => async () => { await finished(await call(action, { jobId })); };
  const compareLocal = async () => { await call('jobs.evaluate-local', { jobId }); await reload(); notify('Compared locally using keywords. Map evidence by hand or connect an AI for deeper reading.'); };
  const write = async () => {
    if (job.hasDraft && !await confirm({ title: 'Write it again?', text: 'A new draft replaces the current one. Lines you wrote yourself are kept, and you can undo it in the Studio.', action: 'Write again' })) return;
    await work('jobs.draft')(); go(`studio/${jobId}/resume`);
  };
  const open = job.blockers.filter(b => !b.override), sent = Boolean(job.submittedAt), packet = job.packet.packet;
  const primary = task ? null : packet === 'approved' ? html`<a class="button primary" href=${`#/apply/${jobId}`}>Apply</a>`
    : job.hasDraft && !sent ? html`<a class="button primary" href=${`#/studio/${jobId}/resume`}>Open in Studio</a>`
    : !sent && job.evaluated && !open.length && home.ai ? html`<${Button} kind="primary" onClick=${write}>Write the application</${Button}>`
    : !sent && !job.evaluated && home.ai ? html`<${Button} kind="primary" disabled=${!job.hasDescription || !home.record.facts} onClick=${work('jobs.evaluate')}>Compare with my record</${Button}>`
    : !sent && !job.evaluated && !home.ai && job.hasDescription && home.record.facts > 0 ? html`<${Button} kind="primary" onClick=${compareLocal}>Compare locally</${Button}>` : null;
  return html`<div class="page">
    <header class="page-head"><div><a class="back" href="#/jobs"><${Icon} name="back" size=${15} />Jobs</a><h1>${job.title}</h1><p>${[job.company, job.location].filter(Boolean).join(', ')}${job.url && html` <button class="link" onClick=${() => call('open-link', { url: job.applyUrl || job.url })}>Open posting</button>`}</p></div>
      <div class="actions">${task && html`<span class="muted" role="status">${task.stage}</span><${Button} onClick=${() => call('task.stop', { taskId: task.id })}>Stop</${Button}>`}
        ${!sent && !task && !job.evaluated && home.ai && job.hasDescription && home.record.facts > 0 && html`<${Button} kind="quiet" onClick=${compareLocal}>Compare locally</${Button}>`}
        ${!sent && !task && job.hasDraft && home.ai && !open.length && html`<${Button} kind="quiet" onClick=${write}>Write again</${Button}>`}
        ${!sent && !task && !job.hasDraft && !open.length && home.record.facts > 0 && html`<${Button} onClick=${async () => { await call('jobs.start-blank', { jobId }); go(`studio/${jobId}/resume`); }}>Start from my master resume</${Button}>`}
        ${packet === 'approved' && html`<a class="button" href=${`#/studio/${jobId}/resume`}>Open in Studio</a>`}${primary}</div></header>
    ${!home.record.facts && html`<div class="notice"><p>Add your resume first, so there is something to compare this job with.</p><a class="button" href="#/record">Add your resume</a></div>`}
    ${!home.ai && home.record.facts > 0 && html`<div class="notice"><p>You can compare locally by keywords or start from your master resume right now. Connect an AI for deeper reading and tailored drafts.</p><a class="button" href="#/settings">Connect an AI</a></div>`}
    ${job.listing?.state === 'closed' && !sent && html`<div class="notice bad"><p>This job was gone from the company’s board when Plainhand last read all of it, ${ago(job.listing.at)}.</p></div>`}
    ${job.evaluationChanges.length > 0 && !sent && html`<div class="notice"><p>${job.evaluationChanges.join(' ')} This comparison may be out of date.</p>${home.ai ? html`<${Button} onClick=${work('jobs.evaluate')}>Compare again</${Button}>` : html`<${Button} onClick=${compareLocal}>Compare locally again</${Button}>`}</div>`}
    ${job.blockers.map(b => html`<${Blocker} job=${job} blocker=${b} />`)}
    <div class="columns"><div class="stack"><section class="panel"><header><h2>What they ask for</h2><div class="row">${!sent && !task && job.evaluation?.mode === 'local' && home.ai && html`<${Button} kind="tiny" onClick=${work('jobs.evaluate')}>Compare with AI</${Button}>`}<${Fit} job=${job} /></div></header>
        ${job.evaluation ? html`<p class="muted">${job.evaluation.summary}</p><ul class="reqs">${job.evaluation.requirements.map(r => html`<${Requirement} key=${r.id} job=${job} req=${r} locked=${sent} onMapped=${reload} />`)}</ul>` : html`<p class="muted">${job.hasDescription ? 'Not compared yet. Plainhand will list each requirement beside the line of your record that meets it.' : 'Paste the job description to compare it with your record.'}</p>`}</section>
      <${Posting} job=${job} /></div>
      <aside class="stack"><${Progress} job=${job} /><section class="panel"><h2>Notes</h2><${SavedInput} multiline aria-label="Notes" value=${job.notes} onSave=${notes => call('jobs.edit', { jobId, notes })} placeholder="Only you see these." /></section></aside></div></div>`;
}
function Requirement({ job, req, locked, onMapped }) {
  const [text, tone] = STANDING[req.status] || STANDING.unknown, given = job.roleAnswers.find(a => a.question === req.question);
  const [mapping, setMapping] = useState(false);
  return html`<li><span class=${`standing ${tone}`}>${text}</span><div><div class="reqhead"><div><strong>${req.text}</strong>${req.importance !== 'must' && html`<span class="muted small"> Nice to have</span>`}${req.blocker && html`<span class="muted small"> · Hard blocker</span>`}</div>${!locked && html`<button class="button tiny quiet" onClick=${() => setMapping(true)}>Map evidence</button>`}</div>
    ${req.why && html`<p class="muted">${req.why}</p>`}
    ${req.question && req.status !== 'met' && html`<${Field} label=${req.question}><${SavedInput} multiline rows="2" value=${given?.answer || ''} placeholder="Answer in your own words, then compare again" onSave=${answer => call('jobs.answer', { jobId: job.id, requirementId: req.id, answer })} /></${Field}>`}
    ${mapping && html`<${MapEvidence} job=${job} req=${req} onClose=${() => setMapping(false)} onSaved=${async () => { setMapping(false); await onMapped(); }} />`}</div></li>`;
}
function MapEvidence({ job, req, onClose, onSaved }) {
  const { data: rec } = useLive('record', {});
  const [picked, setPicked] = useState(() => new Set(req.factIds || []));
  const [importance, setImportance] = useState(req.importance || 'must');
  const [blocker, setBlocker] = useState(Boolean(req.blocker));
  const [status, setStatus] = useState(req.status || 'unknown');
  const visibleFacts = (rec?.facts || []).filter(f => !f.private && !f.hiddenBy);
  const toggle = id => setPicked(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); if (next.size && status === 'unknown') setStatus('met'); return next; });
  const save = async () => {
    await call('jobs.requirement-map', { jobId: job.id, requirementId: req.id, factIds: [...picked], importance, blocker, status });
    notify('Requirement updated.');
    await onSaved();
  };
  return html`<${Dialog} title="Map evidence" wide onClose=${onClose}><div class="stack">
    <p><strong>${req.text}</strong></p>
    <div class="form">
      <${Field} label="Standing"><select value=${status} onChange=${e => setStatus(e.target.value)}>${[['met', 'Met'], ['partial', 'Partly'], ['unmet', 'Not met'], ['unknown', 'Not on record']].map(([v, l]) => html`<option value=${v} selected=${status === v}>${l}</option>`)}</select></${Field}>
      <${Field} label="Importance"><select value=${importance} disabled=${blocker} onChange=${e => setImportance(e.target.value)}><option value="must">Must have</option><option value="preferred">Nice to have</option></select></${Field}>
    </div>
    <label class="row small"><input type="checkbox" checked=${blocker} onChange=${e => { const on = e.target.checked; setBlocker(on); if (on) { setImportance('must'); if (status === 'unknown' && !picked.size) setStatus('unmet'); } }} />Treat as a hard blocker (stops preparation if not met)</label>
    <div><p class="muted small">Select lines from your master resume that show this requirement:</p>
      <ul class="evpick">${visibleFacts.map(f => html`<li key=${f.id}><label><input type="checkbox" checked=${picked.has(f.id)} onChange=${() => toggle(f.id)} /><span>${f.text}</span></label></li>`)}</ul>
    </div>
    <footer><button class="button" onClick=${onClose}>Cancel</button><${Button} kind="primary" onClick=${save}>Save mapping</${Button}></footer>
  </div></${Dialog}>`;
}
function Blocker({ job, blocker }) {
  const [asking, ask] = useState(false), [reason, set] = useState('');
  if (blocker.override) return html`<div class="notice"><p>${blocker.text} You chose to go ahead: “${blocker.override.reason}”</p>${!job.submittedAt && html`<${Button} onClick=${() => call('jobs.restore-blocker', { jobId: job.id, blockerId: blocker.id })}>Change my mind</${Button}>`}</div>`;
  return html`<div class="notice bad"><div><strong>${blocker.source === 'you' ? 'You ruled this out' : 'They say this is required'}</strong><p>${blocker.text}</p>${blocker.source !== 'you' && blocker.quote && html`<p class="muted">“${blocker.quote}”</p>`}</div>
    <button class="button" onClick=${() => ask(true)}>Go ahead anyway</button>${asking && html`<${Dialog} title="Go ahead anyway?" onClose=${() => ask(false)}><p>${blocker.text}</p><${Field} label="Why it is worth applying" hint="Kept with this job so you remember. It is not sent to the employer."><input autofocus value=${reason} onInput=${e => set(e.target.value)} /></${Field}><footer><button class="button" onClick=${() => ask(false)}>Cancel</button><${Button} kind="primary" disabled=${reason.trim().length < 3} onClick=${async () => { await call('jobs.override', { jobId: job.id, blockerId: blocker.id, reason }); ask(false); }}>Go ahead</${Button}></footer></${Dialog}>`}</div>`;
}
function Posting({ job }) {
  const [editing, edit] = useState(false), [v, set] = useState({});
  const start = () => { set({ company: job.company, title: job.title, location: job.location, url: job.url, description: job.description }); edit(true); }, put = key => e => set(x => ({ ...x, [key]: e.target.value }));
  return html`<section class="panel"><header><h2>The posting</h2><button class="button tiny" onClick=${start}>Edit</button></header>
    ${job.integrity?.findings?.length > 0 && html`<div class="notice bad"><div><strong>${job.integrity.summary}</strong><p>Plainhand leaves this text out of what it sends to your AI.</p></div></div>`}
    ${job.description ? html`<div class="posting">${job.description}</div>` : html`<p class="muted">No description yet.</p>`}
    ${editing && html`<${Dialog} title="Edit the posting" wide onClose=${() => edit(false)}><div class="form">${[['company', 'Company'], ['title', 'Job title'], ['location', 'Location'], ['url', 'Link']].map(([k, label]) => html`<${Field} label=${label}><input value=${v[k]} onInput=${put(k)} /></${Field}>`)}<${Field} wide label="Job description"><textarea rows="14" value=${v.description} onInput=${put('description')}></textarea></${Field}><footer><button class="button" onClick=${() => edit(false)}>Cancel</button><${Button} kind="primary" onClick=${async () => { await call('jobs.edit', { jobId: job.id, ...v }); edit(false); }}>Save changes</${Button}></footer></div></${Dialog}>`}</section>`;
}
function Progress({ job }) {
  const sent = job.submissions.findLast(s => !s.reversedAt), reversed = job.submissions.filter(s => s.reversedAt);
  const submitted = async () => { if (await confirm({ title: 'Mark as submitted?', text: job.packet.packet === 'approved' ? 'Plainhand keeps an exact copy of the approved resume, letter and answers, and locks this application.' : 'There is no approved application here, so only the date is recorded.', action: 'I submitted it' })) { await call('apply.submitted', { jobId: job.id }); notify('Marked as submitted.'); } };
  const undo = async () => { if (await confirm({ title: 'You did not submit this?', text: 'It stops counting in your insights and you can edit the application again. The copy that was kept stays on this computer.', action: 'I did not submit it' })) await call('apply.reverse', { jobId: job.id }); };
  const remove = async () => { if (sent) return call('jobs.status', { jobId: job.id, status: 'archived' }); if (await confirm({ title: 'Delete this job?', text: 'The job and anything written for it are deleted.', action: 'Delete job', danger: true })) { await call('jobs.remove', { jobId: job.id }); go('jobs'); } };
  return html`<section class="panel"><h2>Progress</h2>${sent ? html`<p>Sent ${ago(sent.at)}${sent.pdfHash ? '. An exact copy is kept.' : ', without a Plainhand packet.'}</p>
      <${Field} label="What happened"><select value=${job.status} onChange=${e => call('jobs.status', { jobId: job.id, status: e.target.value }).catch(err => notify(err.message, { error: true }))}>${Object.entries(STATUS).filter(([k]) => k !== 'saved').map(([k, label]) => html`<option value=${k} selected=${job.status === k}>${label}</option>`)}</select></${Field}>
      <button class="link" onClick=${undo}>I did not submit this</button>` : html`<p class="muted">Saved ${ago(job.savedAt)}. ${job.packet.text}</p><${Button} onClick=${submitted}>I submitted this</${Button}>
      <div class="row">${job.status === 'archived' ? html`<${Button} kind="tiny" onClick=${() => call('jobs.status', { jobId: job.id, status: 'saved' })}>Move back to jobs</${Button}>` : html`<${Button} kind="tiny" onClick=${() => call('jobs.status', { jobId: job.id, status: 'archived' })}>Archive</${Button}>`}<${Button} kind="tiny quiet" onClick=${remove}>Delete</${Button}></div>`}
    ${reversed.length > 0 && html`<p class="muted small">${plural(reversed.length, 'earlier submission was', 'earlier submissions were')} undone and not counted.</p>`}</section>`;
}
