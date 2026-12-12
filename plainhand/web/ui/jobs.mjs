// Jobs: discovery sources, the role list and the add-job / add-source / clear-roles dialogs.
import { html, useEffect, useState, useRef, store, update, api, refresh, toast, openJob, openDialog, closeDialog, runningTask, queueTask, Icon, ago, hostOf, safeLink, useDraft, plural, SUBMITTED } from './core.mjs';
import { clearableRoles, discoverySources, roleProtection } from './role-cleanup.mjs';
import { ActionButton, Button, IconButton, Card, PageHeading, Field, Dialog, Tabs, Empty, CompanyMark, Score, StagePill } from './components.mjs';
import { TaskCard } from './conversation.mjs';

export function JobRow({ job, index = 0, focused, onRemove, removable = !!onRemove }) {
  return html`<li class=${'job-row' + (focused ? ' focused' : '')} onClick=${event => { if (!event.target.closest('button,a')) openJob(job.id, job.packet && !job.submittedAt ? 'packet' : 'fit'); }}>
    <${CompanyMark} name=${job.company} index=${index} />
    <div class="job-main">
      <button type="button" class="job-title" onClick=${() => openJob(job.id, job.packet && !job.submittedAt ? 'packet' : 'fit')}>${job.title}</button>
      <div class="job-sub"><span>${job.company}</span>${job.location ? html`<span class="dot-sep" aria-hidden="true">·</span><span>${job.location}</span>` : null}</div>
    </div>
    <div class="job-side"><${Score} value=${job.evaluation?.score} /><${StagePill} job=${job} /><span class="job-time">${ago(job.createdAt)}</span>${onRemove && removable ? html`<${IconButton} icon="trash" class="job-remove" label=${`Remove ${job.title} at ${job.company}`} onClick=${() => onRemove(job)} />` : onRemove ? html`<span class="job-remove-spacer" aria-hidden="true"></span>` : null}</div>
  </li>`;
}

const FILTERS = {
  all: () => true,
  new: j => !j.evaluation,
  selected: j => j.selected && !SUBMITTED.includes(j.status),
  prepared: j => !!j.packet,
  submitted: j => SUBMITTED.includes(j.status),
};
export function matches(job, query) { return `${job.title} ${job.company} ${job.location || ''}`.toLowerCase().includes(query.trim().toLowerCase()); }

export function JobList({ jobs, filter, setFilter, query, setQuery, limit, searchLabel = 'Search saved roles', onRemove }) {
  const tasks = store.state?.tasks || [];
  const counts = Object.fromEntries(Object.entries(FILTERS).map(([k, f]) => [k, jobs.filter(f).length]));
  const shown = jobs.filter(FILTERS[filter] || FILTERS.all).filter(j => matches(j, query || ''));
  const list = limit ? shown.slice(0, limit) : shown;
  return html`<div class="job-list-wrap">
    <div class="list-toolbar">
      <${Tabs} label="Role filter" idPrefix="role-filter" value=${filter} onChange=${setFilter} tabs=${[['all', 'All', counts.all], ['new', 'To evaluate', counts.new], ['selected', 'Selected', counts.selected], ['prepared', 'Prepared', counts.prepared], ['submitted', 'Submitted', counts.submitted]]} />
      ${setQuery ? html`<div class="search"><${Icon} name="search" /><label class="visually-hidden" for="job-search">${searchLabel}</label><input id="job-search" type="search" placeholder="Search roles, companies, locations" value=${query} onInput=${e => setQuery(e.currentTarget.value)} /></div>` : null}
    </div>
    <div role="tabpanel" id="role-filter-panel" aria-labelledby=${'role-filter-' + filter}>
    ${list.length ? html`<ul class="job-list">${list.map((job, i) => html`<${JobRow} key=${job.id} job=${job} index=${i} focused=${store.focus?.id === job.id} onRemove=${onRemove} removable=${!!onRemove && !roleProtection(job, tasks)} />`)}</ul>` : jobs.length
      ? html`<${Empty} compact title=${query ? 'No matching roles' : 'Nothing here yet'}>${query ? 'Try another company, role or location.' : 'Roles move into this list as you work on them.'}</${Empty}>`
      : html`<${Empty} icon="briefcase" title="Start with a role that interests you.">Paste a job link to evaluate it, or follow a company’s careers page to discover openings.</${Empty}>`}
    </div>
    ${limit && shown.length > limit ? html`<div class="list-more"><a href="#jobs" class="button ghost small">View all ${shown.length} roles<${Icon} name="arrow" /></a></div>` : null}
  </div>`;
}

export function JobsPage() {
  const state = store.state;
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [scan, setScan] = useDraft('scan-filters', { filter: '', location: '' });
  const discovering = runningTask('discover');
  // The latest check stays on the page with its result (or its error and a Retry),
  // instead of only in Activity. Tasks are stored newest first.
  const lastCheck = discovering || state.tasks.find(t => t.kind === 'discover') || null;
  return html`
    <${PageHeading} title="Jobs" subtitle="Save a role you found, or check the company boards you follow. Nothing starts an application by itself."
      actions=${html`<${Button} class="primary" icon="plus" onClick=${() => openDialog({ type: 'add-job' })}>Add a job</${Button}>`} />
    <${Card} title="Job sources" icon="search" id="sources-title" subtitle="Companies you follow, checked only when you ask. Add a company’s own careers page or its Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee or Workday board."
      actions=${html`<${Button} class="small" icon="plus" onClick=${() => openDialog({ type: 'add-source' })}>Add a company board</${Button}>`}>
      ${state.sources.length ? html`<ul class="source-list">${state.sources.map(s => html`<li key=${s.id} class="source-chip"><span class="source-name">${s.name}</span><a href=${safeLink(s.url)} target="_blank" rel="noreferrer">${hostOf(s.url)}<${Icon} name="external" /></a><${IconButton} icon="close" label=${`Remove ${s.name} source`} onClick=${async () => { try { await api('sources/remove', { id: s.id }); toast('Source removed.'); refresh(); } catch (e) { toast(e.message, true); } }} /></li>`)}</ul>`
        : html`<p class="muted-text">No sources yet. Add the companies you would like to work for.</p>`}
      <form class="scan-form" onSubmit=${e => e.preventDefault()}>
        <${Field} form="scan" name="filter" label="Role keywords" placeholder="Analyst, engineer, scientist, intern…" value=${scan.filter} onInput=${v => setScan({ ...scan, filter: v })} />
        <${Field} form="scan" name="scanLocation" label="Location contains" placeholder="Boston, remote…" value=${scan.location} onInput=${v => setScan({ ...scan, location: v })} />
        <${ActionButton} type="submit" class="primary" icon="refresh" disabled=${!state.sources.length || !!discovering} onClick=${() => queueTask('discover', null, { filter: scan.filter, location: scan.location })}>Check sources</${ActionButton}>
      </form>
      <small class="hint">Text filters only. Plainhand’s AI checks the deeper fit after you save or open a role.</small>
      ${lastCheck ? html`<div class="scan-result" aria-live="polite"><${TaskCard} task=${lastCheck} compact onCancel=${() => api('tasks/cancel', { id: lastCheck.id }).then(refresh)} onRetry=${() => queueTask('discover', null, { ...lastCheck.input, retryOf: lastCheck.id })} /></div>` : null}
    </${Card}>
    <${Card} title="Your roles" icon="briefcase" id="roles-title"
      actions=${clearableRoles(state, { scope: 'unstarted', includeEvaluated: true }).roles.length ? html`<${Button} class="small" icon="trash" onClick=${() => openDialog({ type: 'clear-roles' })}>Clear searched roles</${Button}>` : null}>
      <${RolesUndo} />
      <${JobList} jobs=${state.jobs} filter=${filter} setFilter=${setFilter} query=${query} setQuery=${setQuery} onRemove=${removeRole} />
    </${Card}>`;
}

// One undo for the last clear or removal, shown above the list for as long as the
// server keeps it (10 minutes).
const UNDO_MS = 10 * 60 * 1000;
function offerUndo(undoToken, text) { update({ rolesUndo: undoToken ? { token: undoToken, text, expires: Date.now() + UNDO_MS } : null }); }
async function removeRole(job) {
  try {
    const { result, undoToken } = await api('action', { name: 'jobs.remove', input: { jobId: job.id } });
    if (result?.removed) { offerUndo(undoToken, `Removed ${job.title} at ${job.company}.`); toast('Role removed.'); }
    refresh();
  } catch (error) { toast(error.message, true); }
}
function RolesUndo() {
  const undo = store.rolesUndo;
  if (!undo || undo.expires < Date.now()) return null;
  return html`<div class="roles-undo" role="status"><${Icon} name="trash" /><span>${undo.text} A backup was saved.</span>
    <${ActionButton} class="small" icon="undo" onClick=${async () => { try { await api('action/undo', { undoToken: undo.token }); toast('Roles restored.'); } catch (error) { toast(error.message, true); } update({ rolesUndo: null }); refresh(); }}>Undo</${ActionButton}>
    <${Button} class="small ghost" onClick=${() => update({ rolesUndo: null })}>Dismiss</${Button}></div>`;
}

const KEPT_TEXT = { applied: 'applied to', chosen: 'chosen', prepared: 'with a packet', tracked: 'in your tracker', 'in progress': 'in progress', 'has your notes': 'with your notes or contacts', 'has your answers': 'with your answers', 'being worked on': 'being worked on', evaluated: 'evaluated' };
// Confirmation for clearing roles. The count shown is what the server removes: it gets
// the exact ids and applies the same rules again, so a role started meanwhile is kept.
export function ClearRolesDialog() {
  const state = store.state;
  // Opens on roles found by checking sources; with none of those, on every unstarted role.
  const [scope, setScope] = useState(() => clearableRoles(state).roles.length || !clearableRoles(state, { scope: 'unstarted' }).roles.length ? 'discovered' : 'unstarted');
  const [source, setSource] = useState('');
  const [includeEvaluated, setIncludeEvaluated] = useState(false);
  const sources = discoverySources(state);
  const options = { scope, source: scope === 'discovered' ? source : '', includeEvaluated };
  const { roles, kept } = clearableRoles(state, options);
  const count = (o = {}) => clearableRoles(state, { ...options, ...o }).roles.length;
  const keptBy = {};
  for (const { reason } of kept) keptBy[reason] = (keptBy[reason] || 0) + 1;
  const keptText = Object.entries(keptBy).map(([reason, n]) => `${n} ${KEPT_TEXT[reason] || reason}`).join(', ');
  const evaluatedHere = clearableRoles(state, { ...options, includeEvaluated: true }).roles.filter(j => j.evaluation).length;
  async function clear() {
    const { result, undoToken } = await api('action', { name: 'jobs.clearDiscovered', input: { scope, includeEvaluated, ...(options.source ? { source: options.source } : {}), jobIds: roles.map(j => j.id) } });
    closeDialog();
    offerUndo(undoToken, `Cleared ${plural(result.removed, 'role')}.`);
    toast(result.removed ? `Cleared ${plural(result.removed, 'role')}.` : 'Nothing to clear.');
    refresh();
  }
  return html`<${Dialog} title="Clear searched roles?" size="sm" description="Remove roles you haven't started, so Your roles only shows the ones you're working on." onClose=${closeDialog}>
    <fieldset class="radio-list clear-scope">
      <legend class="visually-hidden">Which roles to clear</legend>
      <label class="checkbox"><input type="radio" name="clear-scope" value="discovered" checked=${scope === 'discovered'} onChange=${() => setScope('discovered')} /><span><strong>Roles found by checking sources (${count({ scope: 'discovered', source: '' })})</strong><br /><small>Roles Plainhand added from company boards or campaigns.</small></span></label>
      <label class="checkbox"><input type="radio" name="clear-scope" value="unstarted" checked=${scope === 'unstarted'} onChange=${() => setScope('unstarted')} /><span><strong>Every role you haven't started (${count({ scope: 'unstarted', source: '' })})</strong><br /><small>Also clears untouched roles you saved yourself.</small></span></label>
    </fieldset>
    ${scope === 'discovered' && sources.length > 1 ? html`<${Field} form="clear" name="source" label="From" full value=${source} onInput=${setSource} options=${[['', 'All sources'], ...sources.map(s => [s.name, `${s.name} (${s.count})`])]} />` : null}
    ${evaluatedHere || includeEvaluated ? html`<label class="checkbox"><input type="checkbox" name="clear-evaluated" checked=${includeEvaluated} onChange=${e => setIncludeEvaluated(e.currentTarget.checked)} /><span><strong>Also clear evaluated roles you didn't choose (${evaluatedHere})</strong><br /><small>Their tracker rows stay as they are.</small></span></label>` : null}
    <p class="clear-summary" aria-live="polite"><strong>${roles.length ? `${plural(roles.length, 'role')} will be removed.` : 'No roles match.'}</strong>${keptText ? ` Kept: ${keptText}.` : ''}</p>
    <small class="hint">Roles you chose, prepared a packet for, applied to or are tracking are never cleared. A backup is saved, checking sources again won't add these back, and you can undo for 10 minutes.</small>
    <div class="dialog-actions"><${Button} class="ghost" data-autofocus onClick=${closeDialog}>Keep them</${Button}><${ActionButton} class="primary danger-fill" icon="trash" disabled=${!roles.length} onClick=${() => clear().catch(error => toast(error.message, true))}>${roles.length ? `Clear ${plural(roles.length, 'role')}` : 'Clear roles'}</${ActionButton}></div>
  </${Dialog}>`;
}

// People paste links without the scheme ("jobs.lever.co/acme/123"). The field is plain
// text so the browser's own URL bubble never blocks the form; a host-looking value gets
// https:// and the server still validates the result.
export const withScheme = value => {
  const text = String(value || '').trim();
  return text && !/^[a-z][a-z0-9+.-]*:/i.test(text) && /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]|$)/.test(text) ? 'https://' + text : text;
};

// Both dialogs accept Enter before blur, and people can change the URL while a
// lookup is running. Only the current request may supply fields for this link.
export function usePosting(job, setJob, setReading, setNote) {
  const latest = useRef(job);
  latest.current = job;
  const pending = useRef(null);
  const automatic = useRef(new Set(job.lookupFields || []));
  useEffect(() => () => { pending.current = null; }, []);
  const [error, setError] = useState('');
  function patch(fields) {
    latest.current = { ...latest.current, ...fields, lookupFields: [...automatic.current] };
    setJob(latest.current);
  }
  const set = key => value => {
    setError('');
    const fields = { [key]: value };
    if (key === 'url' && value.trim() !== latest.current.url.trim()) {
      pending.current = null;
      setReading(false);
      setNote('');
      for (const field of automatic.current) fields[field] = '';
      automatic.current.clear();
    }
    automatic.current.delete(key);
    patch(fields);
  };
  function readPosting() {
    const { url, company, title } = latest.current;
    if (!url.trim() || (company.trim() && title.trim())) return;
    if (pending.current) return pending.current;
    setReading(true);
    const run = api('jobs/lookup', { url: withScheme(url) }).catch(() => null).then(found => {
      if (pending.current !== run) return;
      setReading(false);
      const fields = {};
      for (const key of ['company', 'title', 'location']) {
        if (!latest.current[key].trim() && found?.[key]) {
          fields[key] = found[key];
          automatic.current.add(key);
        }
      }
      patch(fields);
      setNote(latest.current.company.trim() && latest.current.title.trim()
        ? 'Check the company and role before you save.'
        : 'Plainhand could not read the company and role from this link. Type them in.');
    });
    pending.current = run;
    return run;
  }
  async function resolvePosting() {
    const link = latest.current.url;
    await readPosting();
    if (latest.current.url !== link) return null;
    const { company, title } = latest.current;
    if (!company.trim() || !title.trim()) {
      setError('Enter the missing company or role below the link, then save again.');
      return null;
    }
    const { lookupFields, ...posting } = latest.current;
    return posting;
  }
  return { set, readPosting, resolvePosting, error, setError };
}

export function AddJobDialog({ prefill } = {}) {
  const [job, setJob, clear] = useDraft('new-job', { company: '', title: '', url: '', location: '', description: '' });
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!prefill) return;
    setJob(current => ({
      company: prefill.company || current.company,
      title: prefill.title || current.title,
      url: prefill.url || current.url,
      location: prefill.location || current.location,
      description: prefill.description || current.description,
    }));
  }, [prefill]);
  const { set, readPosting, resolvePosting, error, setError } = usePosting(job, setJob, setReading, setNote);
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const current = await resolvePosting();
      if (!current) return;
      const result = await api('jobs', { ...current, url: withScheme(current.url) });
      clear(); closeDialog(); await refresh(); openJob(result.id, 'fit');
      toast('Role saved. Evaluate it when you’re ready.');
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return html`<${Dialog} title="Add a job" description="Paste the posting link. For Greenhouse, Lever and Ashby postings Plainhand fills in the company and role." onClose=${closeDialog}>
    <form class="form-grid" onSubmit=${submit}>
      <${Field} form="job" name="url" label="Job posting URL" autocomplete="url" placeholder="https://… or jobs.lever.co/…" required full value=${job.url} onInput=${set('url')} onBlur=${readPosting} hint=${reading ? 'Reading the posting…' : note} />
      <${Field} form="job" name="company" label="Company" placeholder="Filled in from the link, or type it" value=${job.company} onInput=${set('company')} />
      <${Field} form="job" name="title" label="Role" placeholder="Filled in from the link, or type it" value=${job.title} onInput=${set('title')} />
      <${Field} form="job" name="location" label="Location" placeholder="City, country or remote" full value=${job.location} onInput=${set('location')} />
      <${Field} form="job" name="description" label="Job description" area full placeholder="Paste the full description when the posting is behind a sign-in or a script-only page." value=${job.description} onInput=${set('description')} />
      ${error && html`<div class="full notice tone-danger" role="alert">${error}</div>`}
      <div class="form-footer full"><small>Saving a role does not start an application.</small><button type="submit" class="button primary" disabled=${busy}>${busy ? 'Saving…' : reading ? 'Reading the posting…' : 'Save role'}<${Icon} name="arrow" /></button></div>
    </form>
  </${Dialog}>`;
}

export function AddSourceDialog() {
  const [source, setSource, clear] = useDraft('new-source', { name: '', url: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api('sources', { ...source, url: withScheme(source.url) });
      clear(); closeDialog(); refresh();
      toast('Company added. Check sources to discover roles.');
    } catch (err) {
      setError(err.message || 'Could not add this company board.');
    } finally {
      setBusy(false);
    }
  }
  return html`<${Dialog} title="Follow a company’s jobs" description="Paste the company’s own careers page, such as company.com/careers, or its Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee or Workday board (a link to one of its jobs works too). Job boards such as LinkedIn and Indeed are not supported." onClose=${closeDialog}>
    <form class="form-grid" onSubmit=${submit}>
      <${Field} form="source" name="name" label="Company name" placeholder="A company you care about" required full value=${source.name} onInput=${v => { setError(''); setSource({ ...source, name: v }); }} />
      <${Field} form="source" name="url" label="Careers page or board URL" autocomplete="url" placeholder="https://company.com/careers" hint="Plainhand reads the page and any board it links to. It never applies or signs in." required full value=${source.url} onInput=${v => { setError(''); setSource({ ...source, url: v }); }} />
      ${error && html`<div class="full notice tone-danger" role="alert">${error}</div>`}
      <div class="form-footer full"><small>Sources are checked only when you ask.</small><button type="submit" class="button primary" disabled=${busy}><${Icon} name="plus" />${busy ? 'Adding…' : 'Add source'}</button></div>
    </form>
  </${Dialog}>`;
}

