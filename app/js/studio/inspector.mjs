// The right-hand side: what Plainhand can say about the selected line, what the job asks
// for, and how the page is set.
import { html, useEffect, useState } from '../../vendor/preact-htm.mjs';
import { call } from '../api.mjs';
import { Button, Field, Icon, notify, plural } from '../ui.mjs';

const ACTIONS = [['tighten', 'Tighten'], ['tailor', 'Tailor to this job'], ['humanize', 'Humanize'], ['evidence', 'Fix to match evidence']];
export function Inspector(props) {
  const { panel, setPanel } = props, Panel = { line: Line, job: Requirements, style: Style }[panel];
  return html`<aside class="inspector" aria-label="Details"><div class="tabs" role="tablist">${[['line', props.selected ? 'Line' : 'Review'], ['job', 'The job'], ['style', 'Style']].map(([k, label]) => html`<button role="tab" aria-selected=${panel === k} onClick=${() => setPanel(k)}>${label}</button>`)}</div><div class="body"><${Panel} ...${props} /></div></aside>`;
}
const Badge = ({ item }) => html`<span class=${`badge ${item.badge}`}>${item.label}</span>`;
function Line(props) {
  const { view, selected } = props, item = selected && view.assessment.items[selected];
  if (!selected || (!item && !props.place(selected))) return html`<${Review} ...${props} />`;
  const isEntry = view.doc.kind !== 'letter' && view.doc.sections.some(s => s.entries.some(e => e.id === selected));
  return isEntry ? html`<${Heading} ...${props} item=${item} />` : item ? html`<${Selected} key=${selected} ...${props} item=${item} />` : html`<p class="muted">This line is hidden.</p>`;
}
function Heading({ item, edit, locked, selected }) {
  return html`<${Badge} item=${item} /><p>${item.detail}</p>${item.signals.slice(1).map(s => html`<p class="muted">${s.detail}</p>`)}${!locked && item.badge === 'check' && html`<${Button} onClick=${() => edit({ type: 'confirm', id: selected, on: true })}>This heading is right</${Button}>`}<p class="muted small">Click the title, employer or dates on the page to change them.</p>`;
}
function Selected({ jobId, view, selected, item, locked, ai, edit, act, place, onKey, finished }) {
  const [info, setInfo] = useState(null), [offer, setOffer] = useState(null), [draft, setDraft] = useState(null), [busy, setBusy] = useState(null), here = place(selected), node = here?.list[here.index];
  useEffect(() => { let live = true; call('studio.evidence', { jobId, kind: view.kind, nodeId: selected }).then(x => live && setInfo(x), () => {}); return () => { live = false; }; }, [selected, node?.text, view.rev]);
  if (!node) return null;
  const run = action => async () => { setBusy(action); setOffer(null); setDraft(null); try { const out = await finished(await call('studio.suggest', { jobId, kind: view.kind, nodeId: selected, action })); setOffer(out); } finally { setBusy(null); } };
  const doubts = item.signals.filter(s => s.rating !== 'balanced');
  return html`<${Badge} item=${item} /><p>${item.detail}</p>${doubts.slice(1).map(s => html`<p class="muted">${s.detail}</p>`)}
    ${!locked && item.badge === 'check' && !doubts.some(s => s.firm) && html`<div><${Button} onClick=${() => edit({ type: 'confirm', id: selected, on: true })}>I checked, this is true</${Button}><p class="hint">Covers these exact words. Change them and Plainhand asks again.</p></div>`}
    ${info?.linked.length > 0 && html`<section><h3>Rests on</h3><ul class="evidence">${info.linked.map(f => html`<li>${f.text}${f.role && html`<span>${f.role}</span>`}</li>`)}</ul></section>`}
    ${info && !info.linked.length && info.nearby.length > 0 && html`<section><h3>Closest in your record</h3><ul class="evidence">${info.nearby.map(f => html`<li>${f.text}${f.role && html`<span>${f.role}</span>`}</li>`)}</ul></section>`}
    ${info?.wording.length > 0 && html`<p class="muted">Reads as machine-written: ${info.wording.map(w => w.word || w).join(', ')}.</p>`}
    ${!locked && html`<section><h3>Rework this line</h3><div class="row">${ACTIONS.filter(([k]) => k !== 'evidence' || doubts.length).map(([k, label]) => html`<${Button} kind="tiny" disabled=${!ai || (busy && busy !== k)} onClick=${run(k)}>${busy === k ? 'Writing' : label}</${Button}>`)}</div>${!ai && html`<p class="hint">Needs an AI connection. <a href="#/settings">Connect one</a></p>`}</section>
      ${offer?.unchanged && html`<p class="muted" role="status">${offer.message}</p>`}
      ${offer?.text && html`<div class="offer" role="region" aria-label="Suggestion"><${Badge} item=${offer.assessment} /><textarea aria-label="Suggested wording" rows="4" value=${draft ?? offer.text} onInput=${e => setDraft(e.target.value)}></textarea>${offer.note && html`<p class="hint">${offer.note}</p>`}${offer.problem && html`<p class="bad-text">${offer.problem}</p>`}${offer.assessment.badge === 'check' && html`<p class="bad-text">${offer.assessment.detail}</p>`}
        <div class="row"><${Button} kind="primary tiny" onClick=${async () => { const out = await act('studio.accept', { suggestionId: offer.id, text: draft ?? undefined }); if (out) { setOffer(null); setDraft(null); } }}>Use this</${Button}><button class="button tiny quiet" onClick=${() => { setOffer(null); setDraft(null); }}>Keep mine</button></div></div>`}
      ${view.kind === 'resume' && node.origin === 'you' && !node.factIds.length && html`<section><h3>True for other jobs too?</h3><${Button} kind="tiny" onClick=${async () => { if (await act('studio.keep', { nodeId: selected })) notify('Added to your master resume.'); }}>Add to my master resume</${Button}></section>`}
      <section><h3>Place</h3><div class="row"><${Button} kind="tiny" onClick=${() => onKey('up', selected)}><${Icon} name="up" size=${14} />Up</${Button}><${Button} kind="tiny" onClick=${() => onKey('down', selected)}><${Icon} name="down" size=${14} />Down</${Button}><${Button} kind="tiny" onClick=${() => onKey('insert', selected)}><${Icon} name="plus" size=${14} />Line below</${Button}><${Button} kind="tiny" onClick=${() => edit({ type: 'show', id: selected, on: false })}><${Icon} name="off" size=${14} />Hide</${Button}><${Button} kind="tiny" onClick=${() => edit({ type: 'remove', id: selected })}><${Icon} name="trash" size=${14} />Delete</${Button}></div></section>`}`;
}
function Review({ view, jump, locked }) {
  const c = view.assessment.counts, ats = view.files?.current ? view.files.ats : null, rows = [['verified', 'Verified', 'word for word from your files'], ['you', 'Edited by you', 'your words, or confirmed by you'], ['reworded', 'Reworded', 'by the AI, facts still match'], ['check', 'Needs check', 'not backed by your record']];
  return html`<h3>Where these words come from</h3><dl class="key">${rows.map(([k, label, why]) => html`<div><dt><span class=${`badge ${k}`}>${label}</span><span class="muted">${why}</span></dt><dd>${c[k]}</dd></div>`)}</dl>
    ${view.issues.length > 0 && !locked && html`<section><h3>Before you approve</h3><ul class="todo">${view.issues.map(i => html`<li><button class="link" onClick=${() => jump(i)}>${i.code === 'check' ? view.kind === i.kind && view.assessment.items[i.id] ? view.assessment.items[i.id].detail : `Check a line in your ${i.kind === 'letter' ? 'cover letter' : 'resume'}` : i.text}</button></li>`)}</ul></section>`}
    ${view.changes.length > 0 && !locked && html`<div class="notice"><p>${view.changes.join(' ')} What is written here has not changed. Write it again from the job page if it should.</p></div>`}
    ${view.report && (view.report.hidden > 0 || view.report.notes.length > 0) && html`<section><h3>About this draft</h3>${view.report.hidden > 0 && html`<p>${plural(view.report.hidden, 'less relevant line was', 'less relevant lines were')} hidden to fit the page. Switch any of them back on at the left.</p>`}${view.report.notes.map(n => html`<p class="muted">${n}</p>`)}</section>`}
    ${ats && html`<section><h3>If software reads the PDF</h3><ul class="checks">${ats.checks.map(x => html`<li class=${x.status}><strong>${x.label}</strong> ${x.detail}</li>`)}</ul>${ats.keywords.available.length > 0 && html`<p>Your record covers these, but this page does not say so: ${ats.keywords.available.join(', ')}.</p>`}</section>`}
    <p class="muted small">Click any line on the page to edit it. Enter adds a line, Alt with the arrow keys moves it, and Ctrl+Z undoes anything.</p>`;
}
function Requirements({ view, edit, locked }) {
  const facts = new Map((view.master?.facts || []).map(f => [f.id, f])), tone = { met: 'verified', partial: 'you', unmet: 'check', unknown: 'reworded' }, word = { met: 'Met', partial: 'Partly', unmet: 'Not met', unknown: 'Not on record' };
  if (!view.requirements.length) return html`<p class="muted">Compare this job with your record from the job page to see its requirements here.</p>`;
  return html`<ul class="asks">${view.requirements.map(r => { const shown = r.factIds.map(id => facts.get(id)).filter(Boolean); return html`<li><span class=${`badge ${tone[r.status]}`}>${word[r.status]}</span><strong>${r.text}</strong>${shown.map(f => html`<div class="fact"><span class="muted">${f.text}</span>${f.on ? html`<span class="small">On the page</span>` : !locked && html`<${Button} kind="tiny" onClick=${() => edit({ type: 'use-fact', factId: f.id, on: true })}>Use it</${Button}>`}</div>`)}</li>`; })}</ul>`;
}
function Style({ view, edit, act, locked }) {
  const f = view.doc.format, set = format => edit({ type: 'format', format }), margin = f.margins.left;
  const Slide = ({ label, value, min, max, step, unit = '', onChange }) => html`<label class="slide"><span>${label}<output>${value}${unit}</output></span><input type="range" disabled=${locked} min=${min} max=${max} step=${step} value=${value} onChange=${e => onChange(+e.target.value)} /></label>`;
  const Pick = ({ label, value, options, onChange }) => html`<${Field} label=${label}><select disabled=${locked} onChange=${e => onChange(e.target.value)}>${options.map(([v, l]) => html`<option value=${v} selected=${String(value) === v}>${l}</option>`)}</select></${Field}>`;
  const TEMPLATES = {
    classic: { template: 'classic', font: { family: 'sans', name: 'Arial' }, name: { align: 'left' }, contact: { align: 'left' }, headings: { case: 'upper', rule: true }, entry: { datesRight: true, titleItalic: true } },
    modern: { template: 'modern', font: { family: 'sans', name: 'Helvetica' }, name: { align: 'left' }, contact: { align: 'left' }, headings: { case: 'title', rule: false }, entry: { datesRight: true, titleItalic: false } },
    executive: { template: 'executive', font: { family: 'serif', name: 'Georgia' }, name: { align: 'center' }, contact: { align: 'center' }, headings: { case: 'upper', rule: true }, entry: { datesRight: true, titleItalic: true } },
  };
  const fonts = [['Arial', 'sans'], ['Helvetica', 'sans'], ['Calibri', 'sans'], ['Verdana', 'sans'], ['Times New Roman', 'serif'], ['Georgia', 'serif'], ['Garamond', 'serif'], ['Cambria', 'serif']], names = fonts.some(x => x[0] === f.font.name) ? fonts : [[f.font.name, f.font.family], ...fonts];
  return html`${view.kind === 'resume' && html`<${Pick} label="Template" value=${f.template || 'classic'} options=${[['classic', 'Classic (ATS single-column)'], ['modern', 'Modern (accent headings)'], ['executive', 'Executive (centered serif)']]} onChange=${id => set(TEMPLATES[id] || TEMPLATES.classic)} />`}
    <${Slide} label="Text size" value=${f.font.size} min="8" max="13" step="0.1" unit=" pt" onChange=${size => set({ font: { size } })} /><${Slide} label="Line height" value=${f.font.lineHeight} min="1" max="1.8" step="0.01" onChange=${lineHeight => set({ font: { lineHeight } })} />
    <${Slide} label="Margins" value=${margin} min="0.3" max="1.5" step="0.05" unit=" in" onChange=${m => set({ margins: { left: m, right: m, top: Math.max(0.3, +(m - 0.1).toFixed(2)), bottom: Math.max(0.3, +(m - 0.1).toFixed(2)) } })} /><${Slide} label="Space between items" value=${f.spacing} min="0.4" max="1.6" step="0.05" onChange=${spacing => set({ spacing })} />
    <div class="form"><${Pick} label="Font" value=${f.font.name} options=${names.map(([n]) => [n, n])} onChange=${name => set({ font: { name, family: names.find(x => x[0] === name)[1] } })} /><${Pick} label="Paper" value=${f.page} options=${[['letter', 'US Letter'], ['a4', 'A4']]} onChange=${page => set({ page })} />
      <${Pick} label="Name and contact" value=${f.name.align} options=${[['left', 'Left'], ['center', 'Centred']]} onChange=${align => set({ name: { align }, contact: { align } })} /><${Slide} label="Name size" value=${f.name.size} min="12" max="36" step="0.5" unit=" pt" onChange=${size => set({ name: { size } })} />
      ${view.kind === 'resume' && html`<${Pick} label="Section headings" value=${f.headings.case} options=${[['upper', 'CAPITALS'], ['title', 'Title Case'], ['as-is', 'As typed']]} onChange=${c => set({ headings: { case: c } })} /><${Pick} label="Line under headings" value=${String(f.headings.rule)} options=${[['true', 'Yes'], ['false', 'No']]} onChange=${v => set({ headings: { rule: v === 'true' } })} />`}</div>
    <div class="row"><${Button} kind="tiny" onClick=${async () => { await act('studio.use-style'); }}>Use this style for new applications</${Button}></div>`;
}
