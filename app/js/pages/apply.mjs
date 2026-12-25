// The Manual Kit: everything approved, ready to copy or download, for any browser.
import { html, useState } from '../../vendor/preact-htm.mjs';
import { call, copy, go, useLive } from '../api.mjs';
import { Button, confirm, Icon, notify, Problem } from '../ui.mjs';

const fileUrl = (jobId, kind, as) => `/api/file?jobId=${encodeURIComponent(jobId)}&kind=${kind}${as ? `&as=${as}` : ''}`;
function Copy({ label, value, from }) {
  const [done, set] = useState(false), run = async () => { await copy(value); set(true); setTimeout(() => set(false), 1600); };
  return html`<div class="copyrow"><dt>${label}${from && html`<span class="muted small">${from}</span>`}</dt><dd>${value}</dd><button class="button tiny" aria-label=${`Copy ${label}`} onClick=${run}>${done ? 'Copied' : 'Copy'}</button></div>`;
}
export function Apply({ rest: [jobId] }) {
  const { data: kit, error } = useLive('apply.kit', { jobId });
  if (error) return html`<div class="page"><h1>Apply</h1><${Problem} error=${error} /><div class="row"><a class="button primary" href=${`#/studio/${jobId}/resume`}>Open in Studio</a><a class="button" href=${`#/job/${jobId}`}>Back to the job</a></div></div>`;
  if (!kit) return null;
  const submitted = async () => { if (await confirm({ title: 'Did you submit it?', text: 'Only say yes after the employer’s site confirmed it. Plainhand keeps an exact copy of what you sent.', action: 'Yes, I submitted it' })) { await call('apply.submitted', { jobId }); notify('Marked as submitted.'); go(`job/${jobId}`); } };
  return html`<div class="page"><header class="page-head"><div><a class="back" href=${`#/job/${jobId}`}><${Icon} name="back" size=${15} />${kit.title}</a><h1>Apply to ${kit.company}</h1><p>This is what you approved. Plainhand never presses Submit; that is always you.</p></div>
      <div class="actions">${kit.applyUrl && html`<${Button} kind="primary" onClick=${() => call('open-link', { url: kit.applyUrl })}><${Icon} name="link" size=${16} />Open the application</${Button}>`}<${Button} onClick=${submitted}>I submitted this</${Button}></div></header>
    <div class="columns even"><section class="panel"><h2>In Chrome or Edge</h2><p>Open the application, click the Plainhand extension and choose <strong>Fill this form</strong>. It attaches both files, fills what you approved, and leaves the rest marked for you. If a CAPTCHA appears, it stops until you have solved it.</p><p class="muted">Not connected yet? <a href="#/settings/browsers">Set up the extension</a></p></section>
      <section class="panel"><h2>In any other browser</h2><p>Attach the files below and copy each answer. You can also take everything with you as one page.</p><div class="row">${kit.files.map(f => html`<a class="button" href=${fileUrl(jobId, f.kind)} download=${f.name}>${f.kind === 'resume' ? 'Resume PDF' : 'Cover letter PDF'}</a>`)}<a class="button" href=${fileUrl(jobId, 'resume', 'kit')} download>Manual Kit</a></div></section></div>
    ${kit.answers.length > 0 && html`<section class="panel"><header><h2>Answers</h2>${kit.answers.length > 1 && html`<button class="button tiny" onClick=${() => copy(kit.answers.map(a => `${a.label}\n${a.value}`).join('\n\n')).then(() => notify('All reviewed answers copied.'))}>Copy all answers</button>`}</header><dl>${kit.answers.map(a => html`<${Copy} label=${a.label} value=${a.value} from=${a.from} />`)}</dl></section>`}
    ${kit.yours.length > 0 && html`<section class="panel"><h2>Yours to answer</h2><p class="muted">Plainhand does not answer these for you.</p><ul class="plain">${kit.yours.map(q => html`<li>${q}</li>`)}</ul></section>`}
    <section class="panel"><h2>Contact details</h2><dl>${kit.contact.map(c => html`<${Copy} label=${c.label} value=${c.value} />`)}</dl></section>
    ${kit.letter && html`<section class="panel"><header><h2>Cover letter text</h2><button class="button tiny" onClick=${() => copy(kit.letter).then(() => notify('Cover letter copied.'))}>Copy</button></header><div class="posting">${kit.letter}</div></section>`}</div>`;
}
