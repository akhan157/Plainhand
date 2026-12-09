// Hosted: connecting Claude and handing it one step. Plainhand does the work through its
// tools, so Claude only needs a short sentence; the page watches for the result itself.
import { html, useState, useEffect, useRef, store, api, refresh, navigate, closeDialog, openJob, toast, queueTask, ACTIVE } from './core.mjs';
import { Button, Notice, Dialog, Spinner } from './components.mjs';
import { setupCoverage, CLAUDE_PROBLEMS, ADMIN_MESSAGE, EXAMPLE_PROMPTS, CONNECT_HELP_MS, HANDOFF_HELP_MS, handoffPrompt, claudeNewChatUrl, connectionSummary } from './connect-data.mjs';

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
export const usesChatGpt = () => store.state?.onboarding?.provider === 'chatgpt';

// null until a chat app has contacted Plainhand with this account's sign-in. Polls fast while
// waiting and slowly afterwards; hidden tabs do not poll.
export function useConnection() {
  const [connection, setConnection] = useState(store.state?.connection ?? null);
  const found = !!connection?.claude;
  useEffect(() => {
    let stopped = false, timer;
    const poll = async () => {
      clearTimeout(timer);
      if (stopped) return;
      if (document.visibilityState === 'visible') {
        try {
          const next = await api('connection');
          if (stopped) return;
          setConnection(next);
          if (next?.claude && !store.state?.connection?.claude) refresh();
        } catch { /* the next poll tries again; the page keeps its last answer */ }
      }
      if (!stopped) timer = setTimeout(poll, found ? 10000 : 2000);
    };
    const visible = () => { if (document.visibilityState === 'visible') poll(); };
    document.addEventListener('visibilitychange', visible);
    poll();
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', visible); };
  }, [found]);
  return connection;
}

// A running clock that only ticks while `on`, for "still nothing after a minute" help.
function useWaited(on, limit) {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!on) { setWaited(false); return; }
    const timer = setTimeout(() => setWaited(true), limit);
    return () => clearTimeout(timer);
  }, [on, limit]);
  return waited;
}

// Choosing to follow the Claude steps is saved as the candidate's AI, so later screens speak
// about Claude. A failure to save never blocks the steps.
const chooseClaude = () => { if (store.state?.onboarding?.provider !== 'claude') api('onboarding', { provider: 'claude' }).then(() => refresh()).catch(() => {}); };

export function LinkBox({ text }) {
  const [copied, setCopied] = useState(false);
  return html`<div class="link-box"><code class="link-box-text" tabindex="0" aria-label="Plainhand link">${text}</code>
    <${Button} class="primary" onClick=${async () => { chooseClaude(); if (await copyText(text)) { setCopied(true); setTimeout(() => setCopied(false), 2500); } else toast('Your browser blocked copying. Select the link and copy it by hand.', true); }}>${copied ? 'Copied' : 'Copy link'}</${Button}></div>`;
}

function Problems({ open }) {
  return html`<div class="connect-problems"><h3>Something not working?</h3>
    ${CLAUDE_PROBLEMS.map(item => html`<details key=${item.id} open=${open && ['no-button', 'cannot-reach'].includes(item.id)}><summary>${item.title}</summary>${item.body.map(line => html`<p>${line}</p>`)}</details>`)}
    <details><summary>Using Claude through work or school?</summary><p>Ask the person who manages Claude for your organization to add Plainhand. This message has everything they need:</p>
      <div class="code-box"><pre class="chat-request">${ADMIN_MESSAGE(location.origin)}</pre><${Button} class="small" onClick=${async () => toast(await copyText(ADMIN_MESSAGE(location.origin)) ? 'Message copied.' : 'Select the message and copy it by hand.')}>Copy message</${Button}></div></details>
  </div>`;
}

// One button that opens Claude with the sentence ready, and copies it as well in case the
// message box opens empty. Used on the Connect page and in the handoff dialog.
export function OpenInClaude({ prompt, onOpened, label = 'Open in Claude', class: className = 'primary' }) {
  return html`<a class=${'button ' + className} href=${claudeNewChatUrl(prompt)} target="_blank" rel="noopener noreferrer" onClick=${() => { copyText(prompt); onOpened?.(); }}>${label}</a>`;
}

export function PromptRow({ prompt }) {
  return html`<div class="prompt-row"><span class="prompt-text">${prompt}</span><${OpenInClaude} prompt=${prompt} class="small" /></div>`;
}

const days = n => `${n} day${n === 1 ? '' : 's'}`;
// A task's own short message ("Finished") followed by another sentence needs its full stop.
const sentence = text => { const t = String(text).trim(); return /[.!?]$/.test(t) ? t : t + '.'; };
// Green only for a recent contact from Claude itself that still has access. Another app,
// a removed connection and an old contact each say so in words.
function ConnectionStatus({ summary }) {
  const waiting = text => html`<div class="connect-waiting"><${Spinner} /><span><strong>Waiting for Claude…</strong> ${text}</span></div>`;
  if (summary.state === 'connected') return html`<${Notice} tone="success" title="Connected"><span>${summary.used
    ? `Claude has reached Plainhand and finished a step${summary.lastOkDays >= 1 ? ` ${days(summary.lastOkDays)} ago` : ' today'}.`
    : 'Claude has reached Plainhand. It hasn’t done a step yet: try one below to finish checking.'}</span></${Notice}>`;
  if (summary.state === 'stale') return html`<${Notice} tone="warn" title="Not heard from Claude lately"><span>Claude last reached Plainhand ${days(summary.idleDays)} ago. It may still work: try a step below. If Claude says it can’t find Plainhand or asks you to sign in, do step 3 again.</span></${Notice}>`;
  if (summary.state === 'disconnected') return html`<${Notice} tone="warn" title="Claude isn’t connected any more"><span>Claude’s access to Plainhand was removed. Do the three steps below again to reconnect. Your saved work is still here.</span></${Notice}>`;
  if (summary.state === 'other') return html`${waiting('This page changes to Connected by itself when you finish step 3.')}<p class="muted-text">${summary.otherName === 'an app' ? 'An app connected to Plainhand before, but it wasn’t confirmed to be Claude.' : `${summary.otherName[0].toUpperCase() + summary.otherName.slice(1)} is connected to Plainhand, but Claude isn’t yet.`}</p>`;
  return waiting('This page changes to Connected by itself when you finish step 3.');
}

export function ConnectClaude({ chatgpt = null }) {
  const connection = useConnection(), summary = connectionSummary(connection);
  const waited = useWaited(!summary.connected, CONNECT_HELP_MS);
  const data = setupCoverage.claude, url = location.origin + '/mcp';
  const phone = window.matchMedia('(max-width: 600px)').matches;
  const [first, second, third] = data.steps, [otherOpen, setOtherOpen] = useState(false);
  const steps = html`<ol class="connect-steps">
    <li><h3><span class="step-no" aria-hidden="true">1</span> ${first.title}</h3><p>${first.text}</p><${LinkBox} text=${url} /></li>
    <li><h3><span class="step-no" aria-hidden="true">2</span> ${second.title}</h3><p>${second.text}</p><a class="button" href=${second.link} target="_blank" rel="noopener noreferrer" onClick=${chooseClaude}>Open Claude</a></li>
    <li><h3><span class="step-no" aria-hidden="true">3</span> ${third.title}</h3><p>${third.text}</p></li>
  </ol>`;
  return html`<section aria-label="Connect Claude">
    ${phone ? html`<${Notice} tone="info">Do the three steps on a computer, in Claude on the web or the Claude desktop app. Once Plainhand is added, it also shows up in the Claude app on your phone after you sign in there again.</${Notice}>` : null}
    <div role="status" aria-live="polite" class="connect-status"><${ConnectionStatus} summary=${summary} /></div>
    ${summary.state === 'connected' || summary.state === 'stale' ? html`<div class="connect-next"><h3>Try it</h3><p>Open a new Claude chat with this message ready. Press Enter to send it, then come back here: Plainhand shows the result without any copying.</p>
        <${PromptRow} prompt=${EXAMPLE_PROMPTS[0]} /><p class="muted-text">In a chat where Plainhand isn’t found, click the + at the lower left of the message box, then Connectors, and turn Plainhand on.</p></div>
      <details><summary>Setup steps again</summary>${steps}</details>`
      : steps}
    <${Problems} open=${(waited && !summary.connected) || summary.state === 'stale' || summary.state === 'disconnected'} />
    ${chatgpt ? html`<details class="connect-other" onToggle=${e => setOtherOpen(e.currentTarget.open)}><summary>Using ChatGPT instead?</summary>${otherOpen ? chatgpt : null}</details>` : null}
    <p class="muted-text"><a href=${data.source} target="_blank" rel="noopener noreferrer">Claude’s own instructions for custom connectors</a></p>
  </section>`;
}

// The task this handoff will start, as it shows in state.tasks. A task that already waits on
// Claude is continued by start_task, so an open one counts; otherwise only a new one.
function watchedTask(tasks, kind, jobId, baseline) {
  const same = (tasks || []).filter(t => t.kind === kind && (t.jobId || null) === (jobId || null));
  return same.find(t => !baseline.has(t.id)) || same.find(t => ACTIVE.includes(t.status)) || null;
}
function resultView(kind, jobId) {
  if (kind === 'evaluate' && jobId) return { label: 'See the evaluation', go: () => openJob(jobId, 'fit') };
  if ((kind === 'prepare' || kind === 'revise') && jobId) return { label: 'Review the application', go: () => openJob(jobId, 'packet') };
  if (kind === 'discover') return { label: 'See the roles', go: () => navigate('jobs') };
  return { label: 'Review it on your profile', go: () => navigate('profile') };
}

export function HandoffDialog({ kind, jobId = null, input = {} }) {
  const state = store.state;
  const watchKind = kind === 'revise' && !jobId ? 'standard' : kind;
  const job = jobId ? state.jobs.find(j => j.id === jobId) : null;
  const prompt = handoffPrompt(kind, job, input, state.jobs);
  const summary = connectionSummary(useConnection());
  const connection = summary.connected;
  const baseline = useRef(null);
  baseline.current ||= new Set((state.tasks || []).map(t => t.id));
  const [sent, setSent] = useState(false);
  const task = watchedTask(state.tasks, watchKind, jobId, baseline.current);
  const working = task && ACTIVE.includes(task.status), done = task?.status === 'complete', failed = task && ['failed', 'interrupted'].includes(task.status);
  const waited = useWaited(sent && !task, HANDOFF_HELP_MS);
  // The result appears on its own: refresh the workspace every few seconds while this is open.
  useEffect(() => {
    if (!sent || done || failed) return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 3000);
    return () => clearInterval(timer);
  }, [sent, done, failed]);
  const result = resultView(kind, jobId);
  return html`<${Dialog} title=${connection ? 'Open in Claude' : 'Connect Claude first'} onClose=${closeDialog}>
    ${!connection ? html`<p>${summary.state === 'disconnected' ? 'Plainhand does this step through Claude, and Claude’s access to Plainhand was removed. Connecting again takes about two minutes.' : summary.state === 'other' ? `Plainhand does this step through Claude. ${summary.otherName === 'ChatGPT' ? 'ChatGPT is connected, but Claude isn’t yet.' : 'Claude isn’t connected yet.'} It takes about two minutes.` : 'Plainhand does this step through Claude, and Claude isn’t connected yet. It takes about two minutes.'}</p>
        <${Button} class="primary" onClick=${() => { closeDialog(); navigate('connections'); }}>Connect Claude</${Button}>`
      : html`<p>Plainhand will do this step through Claude. Claude opens in a new tab with this message ready.</p>${summary.state === 'stale' ? html`<${Notice} tone="warn">Claude last reached Plainhand ${days(summary.idleDays)} ago. If Claude says it can’t find Plainhand, open the Connect page and do step 3 again.</${Notice}>` : null}
        <blockquote class="handoff-prompt">${prompt}</blockquote>
        <div class="action-row"><${OpenInClaude} prompt=${prompt} onOpened=${() => setSent(true)} />
          <${Button} onClick=${async () => { toast(await copyText(prompt) ? 'Copied. Paste it into Claude and press Enter.' : 'Select the message and copy it by hand.'); setSent(true); }}>Copy message</${Button}></div>
        <p class="muted-text">Press Enter in Claude to send it. If the box opens empty, paste with Ctrl+V (⌘V on a Mac): the message is already copied.</p>
        <div role="status" aria-live="polite" class="handoff-status">
          ${working ? html`<div class="connect-waiting"><${Spinner} /><span><strong>Claude is working on it.</strong> ${task.message || ''} You can close this window; progress stays under Running now.</span></div>`
            : done ? html`<${Notice} tone="success" title="Done"><span>${sentence(task.message || 'Claude finished')} Nothing was sent anywhere.</span><br /><${Button} class="primary small" onClick=${() => { closeDialog(); result.go(); }}>${result.label}</${Button}></${Notice}>`
            : failed ? html`<${Notice} tone="danger" title="That didn’t finish"><span>${task.message || 'The task stopped.'} Open Claude again to retry; saved work is kept.</span></${Notice}>`
            : sent ? html`<div class="connect-waiting"><${Spinner} /><span><strong>Waiting for Claude to start…</strong> This updates by itself.</span></div>` : null}
          ${waited && !task ? html`<${Notice} tone="warn" title="Claude hasn’t contacted Plainhand yet"><ol>
            <li>Press Enter in Claude to send the message.</li>
            <li>Click the + at the lower left of the message box, then Connectors, and turn Plainhand on for that chat.</li>
            <li>If Claude says it can’t find Plainhand, or asks you to sign in again, open Customize → Connectors, click Plainhand, then Connect.</li></ol>
            <a href="#connections" onClick=${() => closeDialog()}>More help on the Connect page</a></${Notice}>` : null}
        </div>`}
  </${Dialog}>`;
}

// A button that starts one step: on a hosted workspace it opens the handoff.
export function HandoffButton({ kind, jobId = null, children, class: className = 'primary', input = {} }) {
  return html`<${Button} class=${className} onClick=${() => queueTask(kind, jobId, input)}>${children}</${Button}>`;
}

// Hosted: the chat apps that can use this workspace, each with Disconnect. The sign-in page
// Claude and ChatGPT show ("You can disconnect it any time from Connected apps") points here.
export function ConnectedApps() {
  const [apps, setApps] = useState(null), [error, setError] = useState('');
  const load = () => api('grants').then(setApps).catch(err => setError(err.message));
  useEffect(() => { load(); }, []);
  const disconnect = async app => {
    try { await api('grants/revoke', { grantId: app.grantId }); toast(`${app.name} can no longer use your workspace. Your saved work is kept.`); await load(); refresh(); }
    catch (err) { toast(err.message, true); }
  };
  return html`<section class="card" aria-labelledby="connected-apps-title"><h2 id="connected-apps-title">Connected apps</h2>
    <p>Chat apps you allowed to use your Plainhand workspace. Disconnecting stops them at once; nothing you saved is deleted.</p>
    ${error ? html`<p role="alert">${error}</p>` : apps === null ? html`<p class="muted-text">Loading…</p>` : !apps.length ? html`<p class="muted-text">None yet. <a href="#connections">Connect Claude</a>.</p>`
      : html`<ul class="plain-list">${apps.map(app => html`<li key=${app.grantId} class="prompt-row"><span class="prompt-text"><strong>${app.name}</strong><br /><small class="muted-text">Allowed ${new Date(app.createdAt).toLocaleDateString()}${app.lastUsedAt ? ` · last used ${new Date(app.lastUsedAt).toLocaleDateString()}` : ''}</small></span><${Button} class="small" onClick=${() => disconnect(app)}>Disconnect</${Button}></li>`)}</ul>`}
  </section>`;
}
