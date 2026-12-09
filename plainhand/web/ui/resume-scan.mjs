// Hosted: a photo or a scanned PDF of a resume, read by the candidate's own Claude.
// Nothing leaves Plainhand until they press "Read it with Claude". Every look at the scan,
// and every cancel, names its scan id: another tab, a newer file or a late reply from Claude
// can never put the wrong text in this box. The text that comes back goes into the resume
// box for them to check, and is saved only when they save.
import { html, useState, useEffect, store, api, navigate, toast } from './core.mjs';
import { Button, Notice, Spinner } from './components.mjs';
import { connectionSummary } from './connect-data.mjs';
import { OpenInClaude } from './claude-connect.mjs';

// Every resume file the hosted site reads (Word and pictures included).
export const HOSTED_RESUME_PICKER = '.pdf,.docx,.md,.txt,.png,.jpg,.jpeg';

const GOOGLE_DOCS = 'Or open the file in Google Docs (File → Open → Upload; it reads the text for you), download it as a PDF or Word file, and import that.';
const NO_CLAUDE = `There is no text in it to copy. Plainhand reads these with your own Claude, and Claude isn’t connected yet. Connect Claude (about two minutes), then import the file again. ${GOOGLE_DOCS}`;
const OFF = `There is no text in it to copy, and reading scans with Claude isn’t turned on for this website yet. ${GOOGLE_DOCS} Or paste the text below.`;
// What happens to the file, in the words the owner's settings make true.
export function retentionText(settings) {
  const host = settings.hostBackupDays === 0
    ? 'The website’s database host keeps no backups of it.'
    : `The website’s database host may keep it in its own backups for up to ${settings.hostBackupDays} day${settings.hostBackupDays === 1 ? '' : 's'}.`;
  return `Plainhand keeps the file only until Claude has read it, and deletes it then, or when you cancel. If Claude hasn’t read it within ${settings.ttlMinutes === 60 ? 'an hour' : `${settings.ttlMinutes} minutes`}, it can no longer be used, and Plainhand’s daily clean-up deletes it: normally within ${settings.deletedWithinHours} hours of when you added it, or later if a clean-up runs late or fails. It is never part of Plainhand’s own backups. ${host}`;
}

export function HostedScanNotice({ scan, onText, onClose }) {
  const settings = store.state?.scanReading || null;
  const summary = connectionSummary(store.state?.connection);
  const [request, setRequest] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [ended, setEnded] = useState('');
  const id = request?.id || null;
  const waiting = request?.status === 'waiting';
  useEffect(() => {
    if (!waiting || !id) return;
    let stopped = false;
    const look = async () => {
      if (stopped || document.visibilityState !== 'visible') return;
      try {
        const next = await api('resume/scan?id=' + encodeURIComponent(id));
        if (stopped || next.id !== id) return; // an answer for another scan never lands here
        if (next.status === 'read') { stopped = true; await api('resume/scan-done', { id }).catch(() => {}); onText(next.text); return; }
        if (next.status === 'waiting') { setRequest(current => current?.id === id ? { ...current, ...next } : current); return; }
        stopped = true; setRequest(null);
        setEnded(next.status === 'empty' ? 'Claude looked at the file and found no readable text in it. Try a clearer photo or a better scan, or paste your resume text into the box below.' : next.message || 'This file is no longer waiting. Import it again to try once more.');
      } catch { /* the next look tries again */ }
    };
    const timer = setInterval(look, 3000);
    return () => { stopped = true; clearInterval(timer); };
  }, [waiting, id]);
  const title = scan.kind === 'image' ? 'This is a picture of a resume' : 'This PDF looks like a scan or a photo';
  if (!settings) return html`<${Notice} tone="warn" title=${title}><p>${OFF}</p><div class="action-row"><${Button} class="ghost" onClick=${onClose}>I’ll paste the text</${Button}></div></${Notice}>`;
  if (!summary.connected) return html`<${Notice} tone="warn" title=${title}><p>${NO_CLAUDE}</p>
    <div class="action-row"><${Button} class="primary" onClick=${() => navigate('connections')}>Connect Claude</${Button}><${Button} class="ghost" onClick=${onClose}>I’ll paste the text</${Button}></div></${Notice}>`;
  const start = async () => {
    setBusy(true); setError(''); setEnded('');
    try { setRequest(await api('resume/scan-request', { name: scan.name, content: scan.content, consent: true })); }
    catch (err) { setError(err.message); toast(err.message, true); }
    finally { setBusy(false); }
  };
  // The file is deleted when Cancel answers. If deleting fails, say so and keep the button.
  const cancel = async () => {
    setBusy(true); setError('');
    try { await api('resume/scan-cancel', { id }); onClose(); toast('Cancelled. Plainhand deleted the file.'); }
    catch (err) { setError(err.message); toast(err.message, true); }
    finally { setBusy(false); }
  };
  const pages = request?.pages || 1;
  return html`<${Notice} tone="info" title=${title}>
    ${waiting ? html`<p>Claude opens in a new tab with this message ready: <strong>${request.prompt}</strong> Press Enter there. When Claude has read ${pages === 1 ? 'the file' : `all ${pages} pages`}, the text appears in the box below by itself.</p>
        <div class="action-row"><${OpenInClaude} prompt=${request.prompt} /><${Button} class="ghost" disabled=${busy} onClick=${cancel}>Cancel and delete the file</${Button}></div>
        <div role="status" aria-live="polite" class="connect-waiting"><${Spinner} /><span><strong>Waiting for Claude…</strong>${pages > 1 ? ` ${request.pagesRead || 0} of ${pages} pages read.` : ''} If Claude says it can’t find Plainhand, click the + below its message box, then Connectors, and turn Plainhand on.</span></div>`
      : html`<p>There is no text in it to copy, so Plainhand can ask your Claude to read it. This sends the file to your own Claude chat and uses a little of your Claude plan. ${retentionText(settings)} Nothing is saved to your profile until you check the text and save.</p>
        ${ended ? html`<p role="alert"><strong>${ended}</strong></p>` : null}
        <div class="action-row"><${Button} class="primary" disabled=${busy} onClick=${start}>${ended ? 'Read it with Claude again' : 'Read it with Claude'}</${Button}><${Button} class="ghost" onClick=${onClose}>No thanks, I’ll paste the text</${Button}></div>`}
    ${error ? html`<p role="alert"><strong>${error}</strong></p>` : null}
  </${Notice}>`;
}
