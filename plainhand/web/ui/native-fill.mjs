// Form filling inside the Plainhand Android app.
//
// The app (mobile/) lays a second, separate browser over this page and exposes it
// as the ApplicationBrowser plugin: open, read, fill, setStatus, close. This module
// is the extension's "Fill this page" flow, run from the signed-in page instead of
// an extension: read the employer's form with the same page helper, ask
// /api/app-fill/plan for the approved answers, attach the approved PDFs, fill.
//
// It never submits. The page helper refuses any click on a submit control, and the
// candidate taps the employer's Submit button themselves, then confirms here.
import { html, useEffect, useState, api, token, toast, refresh } from './core.mjs';
import { Button, Pill, clipWords } from './components.mjs';
import { nativeBrowser, fillOpenPage } from './native-fill-flow.mjs';
import { readableFieldLabel } from './field-label.mjs';

export { nativeBrowser };

const SUMMARY_KEY = jobId => 'plainhand:app-fill:' + jobId;
function saved(jobId) { try { return JSON.parse(sessionStorage.getItem(SUMMARY_KEY(jobId)) || 'null'); } catch { return null; } }
function remember(jobId, summary) { try { sessionStorage.setItem(SUMMARY_KEY(jobId), JSON.stringify(summary)); } catch {} }

async function fetchFile(jobId, kind) {
  const response = await fetch(`/api/app-fill/file?jobId=${encodeURIComponent(jobId)}&kind=${kind}`, { headers: { 'X-Plainhand-Token': token } });
  if (!response.ok) {
    let message = 'Plainhand could not attach your approved file.';
    try { message = (await response.json()).error || message; } catch {}
    throw new Error(message);
  }
  return response.blob();
}

// The Apply tab inside the Android app.
export function AppFill({ job, applyUrl, submitted }) {
  const browser = nativeBrowser();
  const [summary, setSummary] = useState(() => saved(job.id));
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!browser || !open) return undefined;
    let busy = false;
    const handles = [
      browser.addListener('fillRequested', async () => {
        if (busy) return;
        busy = true;
        try {
          const result = await fillOpenPage(job.id, { browser, post: api, file: fetchFile });
          if (result.filled) { remember(job.id, result); setSummary(result); }
        } catch (error) {
          await browser.setStatus({ text: error.message || 'Filling stopped. Nothing was submitted.', busy: false }).catch(() => {});
        } finally { busy = false; }
      }),
      browser.addListener('closed', () => { setOpen(false); refresh(); }),
    ];
    return () => { for (const handle of handles) Promise.resolve(handle).then(h => h?.remove?.()); };
  }, [browser, open, job.id]);
  if (!browser) return null;
  const start = async () => {
    try { setOpen(true); await browser.open({ url: applyUrl, title: `${job.company} · ${job.title}` }); }
    catch (error) { setOpen(false); toast(error.message, true); }
  };
  return html`<section class="app-fill" aria-labelledby="app-fill-title">
    <h3 id="app-fill-title">Fill the application here</h3>
    <p class="muted-text">Opens the employer’s form inside Plainhand. Tap <strong>Fill</strong> at the top to enter your approved answers and attach your resume. Check every answer, answer the rest, then tap the employer’s Submit button yourself.</p>
    <${Button} class="primary wide" icon="external" disabled=${submitted || !applyUrl} onClick=${start}>${summary ? 'Open the application again' : 'Open & fill the application'}</${Button}>
    ${summary ? html`<${FillSummary} summary=${summary} />` : null}
  </section>`;
}

// Every filled answer and everything left, in one place.
export function FillSummary({ summary }) {
  const yours = [...summary.left, ...summary.failed.map(item => ({ ...item, text: 'Plainhand could not fill this' }))];
  return html`<div class="fill-summary">
    <div class="cal-head"><${Pill} tone=${yours.length ? 'warn' : 'success'}>${yours.length ? `${yours.length} for you` : 'All covered'}</${Pill}><span>${summary.filled.length} filled · ${new Date(summary.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span></div>
    ${yours.length ? html`<h4>Left for you</h4><ul class="plain-list check-list-items">${yours.map((item, i) => html`<li key=${'y' + i}><strong title=${readableFieldLabel(item.label)}>${clipWords(readableFieldLabel(item.label))}</strong>${item.required ? html` <${Pill} tone="warn">Required</${Pill}>` : null}${item.text ? html`<span class="muted-text">${item.text}</span>` : null}</li>`)}</ul>` : null}
    <details class="cal-within" open=${!yours.length}><summary>${summary.filled.length} filled by Plainhand</summary>
      <ul class="plain-list check-list-items">${summary.filled.map((item, i) => html`<li key=${'f' + i}><strong title=${readableFieldLabel(item.label)}>${clipWords(readableFieldLabel(item.label))}</strong><span class="muted-text">${String(item.value ?? '').startsWith('__') ? (item.value === '__resume__' ? 'Your approved resume' : 'Your approved cover letter') : String(item.value ?? '').slice(0, 240)}</span></li>`)}</ul>
    </details>
    ${summary.skipped.length ? html`<details class="cal-within"><summary>${summary.skipped.length} left as they were</summary><ul class="plain-list check-list-items">${summary.skipped.map((item, i) => html`<li key=${'s' + i}><strong title=${readableFieldLabel(item.label)}>${clipWords(readableFieldLabel(item.label))}</strong><span class="muted-text">${item.reason}</span></li>`)}</ul></details>` : null}
  </div>`;
}
