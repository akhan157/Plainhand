import { html, useEffect, useRef, useState } from '../../vendor/preact-htm.mjs';
import { call, finished, go } from '../api.mjs';
import { ago, Button, Dialog, Empty, Field, Icon, notify, plural } from '../ui.mjs';

const CLOSED = ['archived', 'rejected', 'withdrawn'];
const VIEWS = [['open', 'To do', j => !j.submittedAt && !CLOSED.includes(j.status)], ['sent', 'Sent', j => j.submittedAt && j.status !== 'archived'], ['closed', 'Archive', j => j.status === 'archived' || (!j.submittedAt && CLOSED.includes(j.status))]];
export const STATUS = { saved: 'Not sent', applied: 'Sent, no answer yet', responded: 'They replied', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', withdrawn: 'Withdrawn', archived: 'Archived' };
// The one thing to do next, in words.
export function nextStep(job) {
  const open = job.blockers.filter(b => !b.override);
  if (job.submittedAt) return { text: STATUS[job.status] };
  if (job.packet.packet === 'approved') return { text: 'Ready to apply', tone: 'good' };
  if (job.packet.packet === 'stale') return { text: 'Changed since you approved it', tone: 'check' };
  if (job.packet.packet === 'needs-approval') return { text: 'Read and approve', tone: 'you' };
  if (open.length) return { text: open[0].text, tone: 'check' };
  if (!job.hasDescription) return { text: 'Add the job description' };
  if (!job.evaluated) return { text: 'Compare with your record' };
  return { text: 'Write the application' };
}
export function Fit({ job }) {
  if (!job.asked) return html`<span class="fit none">Not compared</span>`;
  return html`<span class="fit" title=${`Fit ${job.score} of 100`}><span class="ticks" aria-hidden="true">${Array.from({ length: Math.min(job.asked, 12) }, (_, i) => html`<i class=${i < Math.round(job.met / job.asked * Math.min(job.asked, 12)) ? 'on' : ''}></i>`)}</span>${job.met} of ${job.asked} met</span>`;
}
export function Jobs({ home }) {
  const [view, setView] = useState('open'), [adding, setAdding] = useState(false), [query, setQuery] = useState(''), [sort, setSort] = useState('recent');
  const q = query.trim().toLowerCase();
  const baseRows = home.jobs.filter(VIEWS.find(v => v[0] === view)[2]);
  const filtered = q ? baseRows.filter(j => `${j.title} ${j.company} ${j.location}`.toLowerCase().includes(q)) : baseRows;
  const rows = [...filtered].sort((a, b) => {
    if (sort === 'fit') return (b.score ?? -1) - (a.score ?? -1) || Date.parse(b.updatedAt || b.savedAt) - Date.parse(a.updatedAt || a.savedAt);
    if (sort === 'company') return a.company.localeCompare(b.company) || a.title.localeCompare(b.title);
    return 0;
  });
  const running = home.tasks.find(t => t.kind === 'prepare-best'), ready = home.jobs.filter(j => VIEWS[0][2](j) && j.hasDescription && j.packet.packet === 'none').length;
  const prepare = async () => {
    const out = await finished(await call('jobs.prepare-best'));
    notify(out.prepared.length ? `Wrote ${plural(out.prepared.length, 'application')}. Read each one before you approve it.` : out.skipped[0] ? `Nothing was written. ${out.skipped[0].label}: ${out.skipped[0].why}` : 'There is nothing to prepare.');
  };
  return html`<div class="page"><header class="page-head"><div><h1>Jobs</h1></div><div class="actions">
      ${running ? html`<${Button} onClick=${() => call('task.stop', { taskId: running.id })}>Stop writing</${Button}>` : ready > 1 && home.ai && home.record.facts > 0 && html`<${Button} onClick=${prepare}>Write my best matches</${Button}>`}
      <button class="button primary" onClick=${() => setAdding(true)}><${Icon} name="plus" size=${16} />Add a job</button></div></header>
    <div class="listbar"><div class="tabs" role="tablist">${VIEWS.map(([key, label, test]) => html`<button role="tab" aria-selected=${view === key} onClick=${() => setView(key)}>${label}<span class="count">${home.jobs.filter(test).length}</span></button>`)}</div>
      ${baseRows.length > 1 && html`<div class="listtools"><input type="search" aria-label="Filter jobs" placeholder="Filter by title, company, or place" value=${query} onInput=${e => setQuery(e.target.value)} /><select aria-label="Sort jobs" value=${sort} onChange=${e => setSort(e.target.value)}><option value="recent">Recent</option><option value="fit">Best fit</option><option value="company">Company</option></select></div>`}</div>
    ${rows.length ? html`<ul class="joblist">${rows.map(job => { const next = nextStep(job); return html`<li key=${job.id}><a href=${`#/job/${job.id}`}><span class="who"><strong>${job.title}</strong><span>${job.company}${job.location ? `, ${job.location}` : ''}</span></span><${Fit} job=${job} /><span class=${`next ${next.tone || ''}`}>${next.text}${job.listing?.state === 'closed' && !job.submittedAt ? html`<em>No longer listed</em>` : ''}</span><span class="when">${job.submittedAt ? `Sent ${ago(job.submittedAt)}` : `Saved ${ago(job.savedAt)}`}</span></a></li>`; })}</ul>`
      : q ? html`<${Empty} title="No matching jobs"><p>Nothing in this tab matches “${query.trim()}”.</p><button class="button" onClick=${() => setQuery('')}>Clear filter</button></${Empty}>`
      : view === 'open' ? html`<${Empty} title="No jobs to work on"><p>Paste a job link or description, follow a company in Discover, or save a posting with the browser extension.</p><div class="row"><button class="button primary" onClick=${() => setAdding(true)}>Add a job</button><a class="button" href="#/discover">Follow a company</a></div></${Empty}>`
      : html`<${Empty} title=${view === 'sent' ? 'Nothing sent yet' : 'The archive is empty'}><p>${view === 'sent' ? 'When you submit an application, mark it as submitted and it moves here.' : 'Jobs you decide against can go here.'}</p></${Empty}>`}
    ${adding && html`<${AddJob} onClose=${() => setAdding(false)} />`}</div>`;
}
function AddJob({ onClose }) {
  const [v, set] = useState({ url: '', company: '', title: '', location: '', description: '' }), [looking, setLooking] = useState(false), asked = useRef('');
  const put = key => e => set(x => ({ ...x, [key]: e.target.value }));
  const look = async () => {
    const url = v.url.trim(); if (!/^https:\/\/\S+\.\S+/.test(url) || asked.current === url) return;
    asked.current = url; setLooking(true);
    try { const found = await call('jobs.lookup', { url }); set(x => ({ ...x, ...Object.fromEntries(['company', 'title', 'location', 'description'].filter(k => found[k] && !x[k]).map(k => [k, found[k]])) })); } catch (error) { notify(error.message, { error: true }); }
    setLooking(false);
  };
  useEffect(() => { const t = setTimeout(look, 500); return () => clearTimeout(t); }, [v.url]);
  const add = async () => { const out = await call('jobs.add', v); onClose(); if (out.already) notify('You already saved this job.'); go(`job/${out.jobId}`); };
  return html`<${Dialog} title="Add a job" wide onClose=${onClose}><div class="form">
    <${Field} wide label="Link to the posting" hint=${looking ? 'Reading the posting' : 'Greenhouse, Lever and Ashby links fill in the rest. For other sites, use the extension or paste below.'}><input type="url" autofocus value=${v.url} onInput=${put('url')} placeholder="https://" /></${Field}>
    <${Field} label="Company"><input value=${v.company} onInput=${put('company')} /></${Field}><${Field} label="Job title"><input value=${v.title} onInput=${put('title')} /></${Field}>
    <${Field} wide label="Location"><input value=${v.location} onInput=${put('location')} /></${Field}>
    <${Field} wide label="Job description" hint="Paste all of it. Plainhand compares your record with these exact words."><textarea rows="9" value=${v.description} onInput=${put('description')}></textarea></${Field}>
    <footer><button class="button" onClick=${onClose}>Cancel</button><${Button} kind="primary" disabled=${!v.company.trim() || !v.title.trim()} onClick=${add}>Add job</${Button}></footer></div></${Dialog}>`;
}
