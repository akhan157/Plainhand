import { html, useState } from '../../vendor/preact-htm.mjs';
import { call, go, useLive } from '../api.mjs';
import { ago, Button, confirm, Empty, Field, Icon, notify, plural, SavedInput } from '../ui.mjs';

export function Discover({ home }) {
  const { data: companies, reload } = useLive('companies', {}), [v, set] = useState({ name: '', url: '' }), [busy, setBusy] = useState({}), [errors, setErrors] = useState({});
  const look = async id => {
    setBusy(b => ({ ...b, [id]: true })); setErrors(e => ({ ...e, [id]: null }));
    try { await call('companies.look', { companyId: id }); await reload(); } catch (error) { setErrors(e => ({ ...e, [id]: error.message })); }
    setBusy(b => ({ ...b, [id]: false }));
  };
  const add = async () => { const { id } = await call('companies.add', v); set({ name: '', url: '' }); await reload(); look(id); };
  const all = async () => { for (const c of companies) await look(c.id); };
  return html`<div class="page"><header class="page-head"><div><h1>Discover</h1><p>Follow companies you want to work for. Plainhand reads their own job board and tells you how much of it it read.</p></div>${companies?.length > 1 && html`<div class="actions"><${Button} onClick=${all}>Check all</${Button}></div>`}</header>
    <section class="panel"><div class="form"><${Field} label="Job titles you want" hint="Separate with commas. Put a minus in front to leave something out: data analyst, -intern"><${SavedInput} value=${home.profile.targetTitles} onSave=${targetTitles => call('profile.save', { targetTitles })} /></${Field}>
      <${Field} label="Places" hint="Any of these counts: Boston, remote"><${SavedInput} value=${home.profile.targetPlaces} onSave=${targetPlaces => call('profile.save', { targetPlaces })} /></${Field}></div></section>
    <section class="panel"><h2>Follow a company</h2><div class="form"><${Field} label="Company"><input value=${v.name} onInput=${e => set(x => ({ ...x, name: e.target.value }))} /></${Field}><${Field} label="Careers page or job board link"><input type="url" value=${v.url} onInput=${e => set(x => ({ ...x, url: e.target.value }))} placeholder="https://company.com/careers" /></${Field}><footer><${Button} kind="primary" disabled=${!v.name.trim() || !v.url.trim()} onClick=${add}>Follow</${Button}></footer></div></section>
    ${companies && !companies.length && html`<${Empty} title="You are not following anyone yet"><p>Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee and Workday boards all work, and so do many companies’ own careers pages.</p></${Empty}>`}
    ${companies?.map(c => html`<${Company} key=${c.id} company=${c} busy=${busy[c.id]} error=${errors[c.id]} look=${() => look(c.id)} reload=${reload} />`)}</div>`;
}
function Company({ company, busy, error, look, reload }) {
  const r = company.results;
  const save = job => async () => { const out = await call('companies.save-job', { companyId: company.id, postingId: job.postingId }); await reload(); notify(out.already ? 'You already saved this job.' : 'Job saved.'); };
  const remove = async () => { if (await confirm({ title: `Stop following ${company.name}?`, text: 'Jobs you saved from it stay.', action: 'Stop following' })) { await call('companies.remove', { companyId: company.id }); await reload(); } };
  return html`<section class="panel"><header><div><h2>${company.name}</h2><p class="muted small">${r ? `Read ${plural(r.read, 'role')} ${ago(r.at)}. ${plural(r.matched, 'matches', 'match')} what you want.` : 'Not checked yet.'}${r?.comparable && r.gone ? ` ${plural(r.gone, 'role has', 'roles have')} closed since the last look.` : ''}</p></div><div class="row"><${Button} kind="tiny" busy=${busy} onClick=${look}>${busy ? 'Checking' : 'Check now'}</${Button}><button class="icon-only" aria-label=${`Stop following ${company.name}`} onClick=${remove}><${Icon} name="trash" size=${16} /></button></div></header>
    ${error && html`<div class="notice bad"><p>${error}</p></div>`}${r?.limits.map(l => html`<p class="limit">${l.message}</p>`)}
    ${r && html`<ul class="found">${r.jobs.map(j => html`<li key=${j.postingId}><div><strong>${j.title}</strong>${j.isNew && html`<span class="new">New</span>`}<span class="muted">${j.location || 'No location given'}</span></div><button class="link small" onClick=${() => call('open-link', { url: j.url })}>Open posting</button>${j.saved ? html`<a class="button tiny" href=${`#/job/${j.saved}`}>Saved</a>` : html`<${Button} kind="tiny" onClick=${save(j)}>Save job</${Button}>`}</li>`)}</ul>`}</section>`;
}
