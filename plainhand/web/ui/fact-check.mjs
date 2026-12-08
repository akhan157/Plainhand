// The fact-check override, shared by the master resume and application packets.
// A draft the automated factual review flagged is kept with every flagged issue. The
// candidate reads both, and may keep the draft only by ticking an explicit confirmation
// and choosing the override; the choice is recorded (time, issues, their note) and a
// visible badge stays on the document. Approval is still a separate, later step, and
// nothing is ever submitted.
import { html, useState, ago } from './core.mjs';
import { ActionButton, Field, Notice } from './components.mjs';

const WHERE = { 'cover letter': 'Cover letter', answer: 'Answer', resume: 'Resume line' };

// Every flagged issue, word for word. Packets carry located problems; the master
// resume carries the reviewer's issue text.
export function FlaggedIssues({ problems, issues }) {
  const list = problems?.length ? problems : (issues || []).map(reason => ({ where: null, sentence: null, reason }));
  if (!list.length) return null;
  return html`<ul class="plain-list flagged-issues">${list.map((p, k) => html`<li key=${k}>${p.where ? html`<strong>${WHERE[p.where] || 'Resume line'}</strong> ` : null}${p.sentence ? html`<q>${p.sentence}</q> ` : null}${p.reason ? html`<span class="muted-text">${p.reason}</span>` : null}</li>`)}</ul>`;
}

export function OverrideControl({ idPrefix, what, onOverride, disabled }) {
  const [checked, setChecked] = useState(false);
  const [note, setNote] = useState('');
  const confirmId = `${idPrefix}-override-confirm`;
  return html`<section class="override-box" aria-labelledby=${idPrefix + '-override-title'}>
    <h4 id=${idPrefix + '-override-title'}>Keep this draft anyway</h4>
    <p class="muted-text">Only if you checked each flagged line against your own records and it is true. Plainhand records that you overrode the automated fact check, with the time, every flagged issue and your note, and the ${what} keeps a visible note saying so. You still approve it yourself afterwards, and Plainhand never submits anything.</p>
    <label class="checkbox"><input type="checkbox" id=${confirmId} checked=${checked} disabled=${disabled} onChange=${e => setChecked(e.currentTarget.checked)} /><span>I verified every flagged line myself. They are true, and I want to keep this ${what}.</span></label>
    <${Field} form=${idPrefix + '-override'} name="note" label="Note for your records (optional)" placeholder="I did run the 12-person team; my old resume just didn’t say so." value=${note} onInput=${setNote} disabled=${disabled} />
    <${ActionButton} class="primary danger-fill" icon="shield" disabled=${disabled || !checked} onClick=${async () => { await onOverride(note.trim()); setChecked(false); setNote(''); }}>Override fact check & keep this draft</${ActionButton}>
  </section>`;
}

// The badge a kept draft carries for as long as it is in use.
export function OverrideBadge({ override, what }) {
  if (!override?.factCheckOverridden) return null;
  const issues = override.problems?.length ? override.problems : override.issues || [];
  return html`<${Notice} tone="warn" icon="shield" class="override-badge" title="You overrode the automated fact check">
    <p>You kept this ${what} after the factual review flagged ${issues.length === 1 ? '1 issue' : `${issues.length} issues`}. Read those lines again before you approve or use it.${override.at ? html` <span class="muted-text">Kept: <time datetime=${override.at}>${ago(override.at)}</time>.</span>` : null}</p>
    ${issues.length ? html`<details class="trace"><summary>What the fact check flagged</summary><${FlaggedIssues} problems=${override.problems} issues=${override.issues} /></details>` : null}
    ${override.note ? html`<p><strong>Your note:</strong> ${override.note}</p>` : null}
  </${Notice}>`;
}
