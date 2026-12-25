import { html } from '../../vendor/preact-htm.mjs';
import { call, useLive } from '../api.mjs';
import { ago, Button, Empty, notify, plural } from '../ui.mjs';
import { STATUS } from './jobs.mjs';

const percent = r => r === null ? null : `${Math.round(r * 100)}%`;
export function Insights() {
  const { data: d, reload } = useLive('insights', {}); if (!d) return null;
  if (!d.sent) return html`<div class="page"><h1>Insights</h1><${Empty} title="Nothing to measure yet"><p>Mark applications as submitted, then record what happens. Plainhand will show what is getting interviews.</p>${d.reversed > 0 && html`<p>${plural(d.reversed, 'submission was', 'submissions were')} undone and left out.</p>`}</${Empty}></div>`;
  const other = d.answered - d.interviews, parts = [['Interview or offer', d.interviews, 'verified'], ['Another answer', other, 'you'], [`No answer in ${d.silenceDays} days`, d.silent, 'check'], ['Too soon to say', d.waiting, 'reworded'], ['You withdrew', d.withdrawn, 'none']].filter(p => p[1] > 0);
  const applySuggestion = async s => {
    await call('settings.save', s.apply);
    await reload();
    notify(`Applied: ${s.actionLabel}.`);
  };
  return html`<div class="page"><h1>Insights</h1>
    <section class="panel"><p class="finding">${d.rate === null ? `You have sent ${plural(d.sent, 'application')}. None has had ${d.silenceDays} days to be answered, so there is no interview rate yet.` : `${d.interviews} of ${plural(d.settled, 'settled application')} led to an interview, ${percent(d.rate)}.`}</p>
      <div class="split" role="img" aria-label=${parts.map(p => `${p[0]}: ${p[1]}`).join(', ')}>${parts.map(([, n, tone]) => html`<i class=${tone} style=${`flex:${n}`}></i>`)}</div>
      <ul class="legend">${parts.map(([label, n, tone]) => html`<li><i class=${tone}></i>${label} <strong>${n}</strong></li>`)}</ul>
      <p class="muted">Silence for ${d.silenceDays} days counts as a no. Newer applications are left out until then, so a busy week does not look like a bad one.${d.answerRate !== null ? ` Overall response rate: ${percent(d.answerRate)}.` : ''}${d.medianDays !== null ? ` Half of the answers came within ${plural(d.medianDays, 'day')}.` : ''}${d.reversed ? ` ${plural(d.reversed, 'undone submission is', 'undone submissions are')} not counted.` : ''}</p></section>
    ${d.suggestions?.length > 0 && html`<section class="panel"><h2>What your results suggest</h2><ul class="suggestions">${d.suggestions.map(s => html`<li key=${s.id}><div class="reqhead"><div><strong>${s.title}</strong><p class="muted">${s.detail}</p></div>${s.apply && html`<${Button} kind="tiny primary" onClick=${() => applySuggestion(s)}>${s.actionLabel}</${Button}>`}</div></li>`)}</ul></section>`}
    <div class="columns even"><${Breakdown} title="By fit" rows=${d.byFit} /><${Breakdown} title="By where you found it" rows=${d.bySource} />${d.byTemplate?.length > 1 && html`<${Breakdown} title="By resume template" rows=${d.byTemplate} />`}</div>
    ${d.records?.length > 0 && html`<section class="panel"><h2>Submitted applications</h2><table><thead><tr><th scope="col">Application</th><th scope="col">Fit</th><th scope="col">Template</th><th scope="col">Sent</th><th scope="col">Status</th></tr></thead><tbody>${d.records.map(r => html`<tr key=${r.id}><th scope="row"><a href=${`#/job/${r.jobId}`}>${r.title}</a><span class="muted small"> · ${r.company}</span></th><td>${r.score !== null ? `${r.score}%` : '—'}</td><td>${r.template || 'Classic'}</td><td>${ago(r.at)}</td><td>${STATUS[r.status] || r.status}</td></tr>`)}</tbody></table></section>`}</div>`;
}
const Breakdown = ({ title, rows }) => html`<section class="panel"><h2>${title}</h2><table><thead><tr><th scope="col"><span class="sr">Group</span></th><th scope="col">Sent</th><th scope="col">Settled</th><th scope="col">Interviews</th></tr></thead><tbody>${rows.map(r => html`<tr><th scope="row">${r.name}</th><td>${r.sent}</td><td>${r.settled}</td><td>${r.settled ? `${r.interviews}${r.settled >= 5 ? ` (${percent(r.rate)})` : ''}` : 'Too soon'}</td></tr>`)}</tbody></table>${rows.some(r => r.settled < 5) && html`<p class="muted small">Percentages appear once a group has five settled applications.</p>`}</section>`;
