import { html, useState } from '../../vendor/preact-htm.mjs';
import { call, go, useLive } from '../api.mjs';
import { ago, Button, confirm, Empty, Field, Icon, notify, plural, SavedInput } from '../ui.mjs';

export function Discover({ home }) {
  const { data: companies, reload } = useLive('companies', {}), { data: packs, reload: reloadPacks } = useLive('companies.starters', {});
  const [v, set] = useState({ name: '', url: '' }), [busy, setBusy] = useState({}), [errors, setErrors] = useState({}), [showPacks, setShowPacks] = useState(false);
  const look = async id => {
    setBusy(b => ({ ...b, [id]: true })); setErrors(e => ({ ...e, [id]: null }));
    try { await call('companies.look', { companyId: id }); await reload(); } catch (error) { setErrors(e => ({ ...e, [id]: error.message })); }
    setBusy(b => ({ ...b, [id]: false }));
  };
  const add = async () => { const { id } = await call('companies.add', v); set({ name: '', url: '' }); await reload(); await reloadPacks(); look(id); };
  const addPack = async pack => {
    const out = await call('companies.add-many', { companies: pack.companies });
    await reload(); await reloadPacks();
    notify(out.added ? `Followed ${plural(out.added, 'company')} from ${pack.name}. Click Check now to scan.` : `You already follow everyone in ${pack.name}.`);
  };
  const all = async () => { for (const c of companies) await look(c.id); };
  return html`<div class="page"><header class="page-head"><div><h1>Discover</h1><p>Follow companies you want to work for. Plainhand reads their own job board and tells you how much of it it read.</p></div><div class="actions"><button class="button" onClick=${() => setShowPacks(s => !s)}>${showPacks ? 'Hide starter packs' : 'Browse starter packs'}</button>${companies?.length > 1 && html`<${Button} onClick=${all}>Check all</${Button}>`}</div></header>
    <section class="panel"><div class="form"><${Field} label="Job titles you want" hint="Separate with commas. Put a minus in front to leave something out: data analyst, -intern"><${SavedInput} value=${home.profile.targetTitles} onSave=${targetTitles => call('profile.save', { targetTitles })} /></${Field}>
      <${Field} label="Places" hint="Any of these counts: Boston, remote"><${SavedInput} value=${home.profile.targetPlaces} onSave=${targetPlaces => call('profile.save', { targetPlaces })} /></${Field}></div></section>
    ${(showPacks || (companies && !companies.length)) && packs?.length > 0 && html`<section class="panel"><header><div><h2>Starter company packs</h2><p class="muted small">Curated public Greenhouse, Lever and Ashby boards. Follow a whole pack or pick individual companies.</p></div></header>
      <div class="packs">${packs.map(pack => {
        const remaining = pack.companies.filter(c => !c.followed);
        return html`<div key=${pack.id} class="pack"><div class="reqhead"><div><strong>${pack.name}</strong><p class="muted small">${pack.summary}</p></div>${remaining.length > 0 ? html`<${Button} kind="tiny" onClick=${() => addPack(pack)}>Follow ${remaining.length}</${Button}>` : html`<span class="muted small">All followed</span>`}</div>
          <div class="row">${pack.companies.map(c => c.followed ? html`<span class="muted small">${c.name} ✓</span>` : html`<${Button} kind="tiny quiet" onClick=${async () => { const { id } = await call('companies.add', c); await reload(); await reloadPacks(); look(id); }}>+ ${c.name}</${Button}>`)}</div></div>`;
      })}</div></section>`}
    <section class="panel"><h2>Follow a company</h2><div class="form"><${Field} label="Company"><input value=${v.name} onInput=${e => set(x => ({ ...x, name: e.target.value }))} /></${Field}><${Field} label="Careers page or job board link"><input type="url" value=${v.url} onInput=${e => set(x => ({ ...x, url: e.target.value }))} placeholder="https://company.com/careers" /></${Field}><footer><${Button} kind="primary" disabled=${!v.name.trim() || !v.url.trim()} onClick=${add}>Follow</${Button}></footer></div></section>
    ${companies && !companies.length && html`<${Empty} title="You are not following anyone yet"><p>Pick a starter pack above, or paste any Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee, Workday or company careers URL.</p></${Empty}>`}
    ${companies?.map(c => html`<${Company} key=${c.id} company=${c} busy=${busy[c.id]} error=${errors[c.id]} look=${() => look(c.id)} reload=${async () => { await reload(); await reloadPacks(); }} />`)}</div>`;
}
function Company({ company, busy, error, look, reload }) {
  const r = company.results;
  const [sort, setSort] = useState('relevance');
  const save = job => async () => { const out = await call('companies.save-job', { companyId: company.id, postingId: job.postingId }); await reload(); notify(out.already ? 'You already saved this job.' : 'Job saved.'); };
  const remove = async () => { if (await confirm({ title: `Stop following ${company.name}?`, text: 'Jobs you saved from it stay.', action: 'Stop following' })) { await call('companies.remove', { companyId: company.id }); await reload(); } };
  const jobs = r ? [...r.jobs].sort((a, b) => {
    if (sort === 'relevance') return (b.relevance?.score ?? -1) - (a.relevance?.score ?? -1) || Number(Boolean(b.isNew)) - Number(Boolean(a.isNew));
    if (sort === 'new') return Number(Boolean(b.isNew)) - Number(Boolean(a.isNew));
    return a.title.localeCompare(b.title);
  }) : [];
  const hasRelevance = jobs.some(j => (j.relevance?.score ?? 0) > 0);
  return html`<section class="panel"><header><div><h2>${company.name}</h2><p class="muted small">${r ? `Read ${plural(r.read, 'role')} ${ago(r.at)}. ${plural(r.matched, 'matches', 'match')} what you want.` : 'Not checked yet.'}${r?.comparable && r.gone ? ` ${plural(r.gone, 'role has', 'roles have')} closed since the last look.` : ''}</p></div><div class="row">${hasRelevance && jobs.length > 1 && html`<select aria-label="Sort discovered roles" style="width:auto" value=${sort} onChange=${e => setSort(e.target.value)}><option value="relevance">Best match</option><option value="new">Newest</option><option value="title">Title</option></select>`}<${Button} kind="tiny" busy=${busy} onClick=${look}>${busy ? 'Checking' : 'Check now'}</${Button}><button class="icon-only" aria-label=${`Stop following ${company.name}`} onClick=${remove}><${Icon} name="trash" size=${16} /></button></div></header>
    ${error && html`<div class="notice bad"><p>${error}</p></div>`}${r?.limits.map(l => html`<p class="limit">${l.message}</p>`)}
    ${r && html`<ul class="found">${jobs.map(j => html`<li key=${j.postingId}><div><strong>${j.title}</strong>${j.isNew && html`<span class="new">New</span>`}${j.relevance?.terms?.length > 0 && html`<span class="match-hint">Matches: ${j.relevance.terms.join(', ')}</span>`}<span class="muted">${j.location || 'No location given'}</span></div><button class="link small" onClick=${() => call('open-link', { url: j.url })}>Open posting</button>${j.saved ? html`<a class="button tiny" href=${`#/job/${j.saved}`}>Saved</a>` : html`<${Button} kind="tiny" onClick=${save(j)}>Save job</${Button}>`}</li>`)}</ul>`}</section>`;
}
