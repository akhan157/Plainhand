import { html, useState } from '../../vendor/preact-htm.mjs';
import { call, go } from '../api.mjs';
import { Button, notify, plural } from '../ui.mjs';
import { ImportResume } from './record.mjs';

export function Welcome({ home }) {
  const done = async out => { notify(`Read ${plural(out.facts, 'line')} from your resume.`); go(home.ai ? 'record' : 'settings'); };
  return html`<div class="page welcome"><header class="page-head"><div><h1>Start with your resume</h1><p>Plainhand reads it once, on this computer, and keeps each line as a record you can check. Everything it writes for you later has to point back to one of those lines.</p></div></header>
    <${ImportResume} onDone=${done} />
    <p class="muted">Coming from Plainhand 1? <a href="#/settings/data">Import your old workspace export</a> instead. Nothing in the old app is changed.</p></div>`;
}
