// Resume and Cover Letter Studio. The page in the middle is the page that gets printed.
import { html, useEffect, useRef, useState } from '../../vendor/preact-htm.mjs';
import { call, copy, finished, go, useHome } from '../api.mjs';
import { Button, Icon, notify, plural, Problem } from '../ui.mjs';
import { Canvas } from './canvas.mjs';
import { Outline } from './outline.mjs';
import { Inspector } from './inspector.mjs';
import { Questions } from './questions.mjs';

const TABS = [['resume', 'Resume'], ['letter', 'Cover letter'], ['questions', 'Questions']];
export function Studio({ jobId, kind }) {
  const [view, setView] = useState(null), [error, setError] = useState(null), [selected, select] = useState(null), [estimate, setEstimate] = useState(null), [measured, setMeasured] = useState(null), [saving, setSaving] = useState(false), [panel, setPanel] = useState('line');
  const canvas = useRef(), latest = useRef(), queue = useRef(Promise.resolve()), idle = useRef(), home = useHome(), isDoc = kind !== 'questions', at = useRef(kind); at.current = kind;
  const take = next => { if (next.kind !== at.current && at.current !== 'questions') return next; latest.current = next; setView(next); setMeasured(next.measure); return next; };
  const load = () => call('studio', { jobId, kind: isDoc ? kind : 'resume' }).then(take).then(() => setError(null), setError);
  useEffect(() => { select(null); setEstimate(null); load(); }, [jobId, kind]);
  // Something outside this window changed the record, the form or the job.
  useEffect(() => { if (home && latest.current && !canvas.current?.pending() && !saving) queue.current = queue.current.then(load); }, [home?.revision]);
  useEffect(() => () => clearTimeout(idle.current), []);

  // One edit at a time, in order, each against the version it was made on.
  const enqueue = work => { const run = queue.current.then(work); queue.current = run.catch(() => {}); return run; };
  const settle = () => {
    clearTimeout(idle.current); setSaving(true);
    idle.current = setTimeout(() => enqueue(async () => {
      const doc = at.current === 'questions' ? 'resume' : at.current;
      try { const m = await call('studio.measure', { jobId, kind: doc }); setMeasured(m); take(await call('studio.save', { jobId, kind: doc })); } catch (e) { if (!['none', 'locked'].includes(e.code)) notify(e.message, { error: true }); }
      setSaving(false);
    }), 700);
  };
  const failed = async e => { notify(e.message, { error: true }); await load(); };
  const edit = op => enqueue(async () => {
    try { const next = await call('studio.edit', { jobId, kind: at.current, base: latest.current.rev, op }); take(next); settle(); return next.result; } catch (e) { await failed(e); return null; }
  });
  const act = (action, input = {}) => enqueue(async () => { try { const next = await call(action, { jobId, kind: isDoc ? at.current : 'resume', ...(['studio.fit', 'studio.accept'].includes(action) ? { base: latest.current.rev } : {}), ...input }); take(next); if (!['studio.approve', 'studio.unapprove', 'studio.save'].includes(action)) settle(); return next; } catch (e) { await failed(e); return null; } });
  const step = way => canvas.current?.flush().then(() => act(`studio.${way}`));
  const text = (key, what, value) => { if (what === 'node' && !value.trim()) return edit({ type: 'remove', id: key }); return edit({ type: 'text', ...(what === 'node' ? { id: key } : { field: key }), text: value }); };

  // Where a line sits, for moving it and for adding a line after it.
  const lists = () => { const d = latest.current.doc; return d.kind === 'letter' ? [['letter', d.paragraphs]] : d.sections.flatMap(s => [[s.id, s.lines], ...s.entries.map(e => [e.id, e.bullets])]); };
  const place = id => { for (const [owner, list] of lists()) { const index = list.findIndex(n => n.id === id); if (index >= 0) return { owner, list, index }; } return null; };
  const key = async (what, id) => {
    if (what === 'undo' || what === 'redo') return step(what);
    await canvas.current.flush(); await queue.current;
    if (what === 'save') { const done = await act('studio.save'); if (done) notify('Saved. Both PDFs are up to date.'); return; }
    const here = place(id); if (!here) return;
    if (what === 'insert') { const out = await edit({ type: 'insert', after: id, text: 'New line' }); if (out?.id) requestAnimationFrame(() => { canvas.current.focus(out.id); const d = document.querySelector('.canvas iframe').contentDocument; d.getSelection().selectAllChildren(d.activeElement); }); }
    if (what === 'remove') { await edit({ type: 'remove', id }); const before = here.list.slice(0, here.index).findLast(n => !n.hidden); if (before) requestAnimationFrame(() => canvas.current.focus(before.id)); }
    if (what === 'up' || what === 'down') { const to = what === 'up' ? here.list.slice(0, here.index).findLastIndex(n => !n.hidden) : here.list.findIndex((n, i) => i > here.index && !n.hidden); if (to >= 0) { await edit({ type: 'move', id, at: to }); requestAnimationFrame(() => canvas.current.focus(id)); } }
  };
  useEffect(() => {
    const down = e => { if (!(e.ctrlKey || e.metaKey) || e.target.closest?.('input,textarea,select') || !isDoc) return; const k = e.key.toLowerCase(); if (k === 'z' || k === 'y') { e.preventDefault(); step(k === 'y' || e.shiftKey ? 'redo' : 'undo'); } if (k === 's') { e.preventDefault(); key('save'); } };
    addEventListener('keydown', down); return () => removeEventListener('keydown', down);
  }, [kind]);

  if (!view) return html`<main class="page">${error && html`<${Problem} error=${error} /><a href="#/jobs">Back to jobs</a>`}</main>`;
  const job = view.job, locked = Boolean(job.submittedAt), packet = job.packet.packet, writing = home?.tasks.find(t => t.jobId === jobId);
  const pages = saving && estimate ? estimate : measured || estimate || { pages: 1, overflow: 0 }, over = pages.pages > 1;
  const pick = id => { select(id); if (id) setPanel('line'); };
  const jump = issue => { const target = issue.code === 'answer' ? 'questions' : issue.kind || kind; if (issue.code === 'contact') { location.hash = '#/record'; return; } if (issue.code === 'blocked') { location.hash = `#/job/${jobId}`; return; } if (target !== kind) location.hash = `#/studio/${jobId}/${target}`; if (issue.id) setTimeout(() => { pick(issue.id); canvas.current?.reveal(issue.id); }, target !== kind ? 350 : 0); };
  const approve = async () => {
    await canvas.current?.flush(); await queue.current; clearTimeout(idle.current);
    const next = await act('studio.approve'); setSaving(false); if (next) notify('Approved. These exact files are ready to use.');
  };
  const fit = async () => { await canvas.current.flush(); const out = await act('studio.fit'); if (out) notify(out.fits ? 'It fits on one page.' : `The tightest readable style still runs over by ${plural(out.overflow, 'line')}. Hide or shorten something.`); };
  const copyText = async () => { if (!view.plainText) return; await copy(view.plainText); notify(kind === 'letter' ? 'Cover letter text copied.' : 'Resume text copied.'); };
  const switchable = (home?.jobs || []).filter(j => j.id === jobId || j.packet?.packet !== 'none');
  return html`<div class="studio"><header class="bar"><a class="icon-only" href=${`#/job/${jobId}`} aria-label="Back to the job"><${Icon} name="back" /></a><div class="what">${switchable.length > 1 ? html`<select class="switcher" aria-label="Switch application" value=${jobId} onChange=${e => go(`studio/${e.target.value}/${kind}`)}>${switchable.map(j => html`<option value=${j.id} selected=${j.id === jobId}>${j.title} — ${j.company}</option>`)}</select>` : html`<strong>${job.title}</strong>`}<span>${job.company}</span></div>
      <nav class="doctabs" aria-label="Documents">${TABS.map(([k, label]) => html`<a href=${`#/studio/${jobId}/${k}`} aria-current=${kind === k ? 'page' : undefined}>${label}${k === 'questions' ? view.answers.some(a => a.origin === 'ai' && !a.reviewed) && html`<i class="dot" title="Something to read"></i>` : view.issues.some(i => i.kind === k) && html`<i class="dot" title="Something to check"></i>`}</a>`)}</nav>
      ${isDoc && view.doc && html`<div class="row"><button class="icon-only" aria-label="Undo" title="Undo (Ctrl+Z)" disabled=${!view.canUndo || locked} onClick=${() => step('undo')}><${Icon} name="undo" /></button><button class="icon-only" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled=${!view.canRedo || locked} onClick=${() => step('redo')}><${Icon} name="redo" /></button><button class="icon-only" aria-label="Bold" title="Bold selected text (Ctrl+B)" disabled=${locked} onMouseDown=${e => e.preventDefault()} onClick=${() => canvas.current?.format('bold')}><strong>B</strong></button><button class="icon-only" aria-label="Italic" title="Italic selected text (Ctrl+I)" disabled=${locked} onMouseDown=${e => e.preventDefault()} onClick=${() => canvas.current?.format('italic')}><em>I</em></button></div>
      <div class=${`meter ${over ? 'over' : ''}`} role="status"><span>${over ? `Overflow: +${plural(pages.overflow, 'line')}` : 'Page 1 of 1'}</span>${over && !locked && html`<${Button} kind="tiny" onClick=${fit}>Fit to 1 page</${Button}>`}</div>`}
      <div class="row end">${isDoc && view.doc && html`<button class="button tiny quiet" onClick=${copyText} title="Copy plain text to clipboard">Copy text</button><a class="button tiny" href=${`/api/file?jobId=${jobId}&kind=${kind}&as=preview`} download title=${saving ? 'Updating the PDFs' : 'Both PDFs match this page'}>${saving ? 'Updating PDF' : 'PDF'}</a>`}
        ${locked ? html`<span class="state">Submitted</span>` : packet === 'approved' ? html`<span class="state good"><${Icon} name="check" size=${16} />Approved</span><a class="button primary" href=${`#/apply/${jobId}`}>Apply</a>` : view.issues.length ? html`<button class="button" onClick=${() => { pick(null); setPanel('line'); jump(view.issues[0]); }}>${plural(view.issues.length, 'thing')} to check</button>` : view.doc && html`<${Button} kind="primary" onClick=${approve}>${packet === 'stale' ? 'Approve again' : 'Approve'}</${Button}>`}</div></header>
    ${locked && html`<div class="strip">You submitted this, so it is locked. <a href=${`#/job/${jobId}`}>I did not submit it</a></div>`}${!locked && writing && html`<div class="strip" role="status">${writing.stage}. You can keep editing; your own lines are kept.</div>`}
    ${kind === 'questions' ? html`<${Questions} jobId=${jobId} view=${view} locked=${locked} home=${home} reload=${load} />` : !view.doc ? html`<main class="page"><p>Nothing has been written for this job yet.</p><p><a class="button" href=${`#/job/${jobId}`}>Go to the job</a></p></main>`
      : view.kind !== kind ? null : html`<${Outline} view=${view} selected=${selected} locked=${locked} edit=${op => canvas.current.flush().then(() => edit(op))} onSelect=${id => { pick(id); canvas.current.reveal(id); }} />
        <${Canvas} key=${kind} view=${view} selected=${selected} locked=${locked} handle=${canvas} onSelect=${id => id ? pick(id) : select(null)} onText=${text} onKey=${key} onEstimate=${m => setEstimate(e => e && e.pages === m.pages && e.overflow === m.overflow ? e : m)} onContact=${() => notify('Contact details come from your master resume, so every application stays in step.', { undo: undefined })} />
        <${Inspector} jobId=${jobId} view=${view} selected=${selected} locked=${locked} ai=${home?.ai} panel=${panel} setPanel=${setPanel} edit=${op => canvas.current.flush().then(() => edit(op))} act=${(a, i) => canvas.current.flush().then(() => act(a, i))} jump=${jump} place=${place} onKey=${key} finished=${finished} />`}</div>`;
}
