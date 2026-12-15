// Connections (AI providers, sample workspace) and Workspace settings
// (appearance, files, boundaries, answer bank, corrections, audit, export).
import { html, useEffect, useState, store, api, refresh, toast, loadProviders, navigate, openJob, openDialog, closeDialog, Icon, ago, safeLink, providerNames, providerSymbol, useTheme, aiConnected, SUBMITTED } from './core.mjs';
import { ActionButton, Button, IconButton, LinkButton, Card, PageHeading, Notice, HostedBetaNotice, Pill, Empty, Dialog, Spinner } from './components.mjs';
import { startDemo } from './home.mjs';
import { agentClient } from './agent.mjs';
import { checkLocalRelease, localReleaseCommand, startLocalUpdate, useLocalRelease } from './local-release.mjs';
import { applyUpdate, checkForWebUpdate, MobileAppCard, usePwa } from './pwa.mjs';
import { ConnectedApps } from './claude-connect.mjs';
import { ExtensionCard } from './extension-card.mjs';

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied to clipboard.');
  } catch {
    toast('Copy failed. Select the command and copy it yourself.', true);
  }
}

const ACCOUNT = { chatgpt: 'your ChatGPT plan (Plus or Pro)', codex: 'your ChatGPT account through the Codex app', claude: 'your Claude account (Pro or Max)', antigravity: 'your Google account' };
// Sign in with ChatGPT: nothing to install. Sign in, then check it works.
const MANAGE_USAGE = 'https://chatgpt.com/settings/usage';
function ChatgptCard({ p }) {
  const state = store.state;
  const selected = state.provider === p.id;
  const [signIn, setSignIn] = useState(p.signIn || { status: p.auth === 'signed-in' ? 'signed-in' : 'signed-out' });
  const [link, setLink] = useState(null);
  const waiting = signIn.status === 'waiting', signedIn = signIn.status === 'signed-in';
  useEffect(() => { if (p.signIn) setSignIn(p.signIn); }, [p.signIn?.status, p.signIn?.message]);
  // While the browser sign-in is open, check every two seconds whether it finished.
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(async () => {
      try {
        const next = await api('providers/chatgpt/status');
        if (next.status === 'waiting') return;
        setSignIn(next); setLink(null);
        if (next.status === 'signed-in') { toast('Signed in with ChatGPT. Now check that it works.'); await loadProviders(); }
        else if (next.status === 'failed') toast(next.message, true);
      } catch {}
    }, 2000);
    return () => clearInterval(timer);
  }, [waiting]);
  const start = async () => {
    // Open the tab during the click so the browser does not block it, then point it at OpenAI.
    const tab = window.open('', '_blank');
    try {
      const result = await api('providers/chatgpt/signin', {});
      setSignIn({ status: 'waiting', message: result.message }); setLink(result.url);
      if (tab) { tab.opener = null; tab.location.href = safeLink(result.url); }
    } catch (error) { tab?.close(); throw error; }
  };
  const signOut = async () => { const result = await api('providers/chatgpt/signout', {}); setSignIn(result); toast(result.message); await loadProviders(); refresh(); };
  const test = async () => {
    toast('Checking ChatGPT… this takes a few seconds.');
    await api('provider/test', { id: p.id });
    await loadProviders();
    await refresh();
    const unevaluated = store.state?.profile?.resume?.trim() && store.state.jobs.find(j => !j.evaluation && !SUBMITTED.includes(j.status));
    toast(unevaluated ? `ChatGPT works. Next: check your fit for ${unevaluated.company}.` : 'ChatGPT works. Plainhand will use your ChatGPT plan. Next: build your profile.');
    window.scrollTo?.({ top: 0, behavior: 'smooth' });
  };
  const step = (n, done, title, body) => html`<li class=${'conn-step' + (done ? ' done' : '')}><span class="step-number">${done ? html`<${Icon} name="check" />` : n}</span><div><strong>${title}</strong>${body}</div></li>`;
  return html`<section class=${'provider' + (selected ? ' selected' : '')} aria-labelledby=${'provider-' + p.id}>
    <header><span class="provider-logo" aria-hidden="true">${providerSymbol(p.id)}</span><div><h2 id=${'provider-' + p.id}>Sign in with ChatGPT</h2><small>Uses ${ACCOUNT[p.id]}</small></div>${selected ? html`<${Pill} tone="success" icon="check">Using ChatGPT plan</${Pill}>` : null}</header>
    <ol class="conn-steps">
      ${step(1, signedIn, 'Sign in', signedIn
        ? html`<p class="muted-text">Signed in${signIn.email ? ` as ${signIn.email}` : ''}. <a href=${MANAGE_USAGE} target="_blank" rel="noreferrer">Manage usage</a></p><${ActionButton} class="small ghost" onClick=${signOut}>Sign out</${ActionButton}>`
        : html`
        <p class="muted-text">Opens ChatGPT in your browser. Plainhand’s AI work then counts against your ChatGPT plan, not a separate bill. Plainhand never sees your password. Nothing to install.</p>
        ${waiting ? html`<${Notice} tone="info">${signIn.message || 'Finish signing in with ChatGPT in your browser.'}${link ? html` <a href=${safeLink(link)} target="_blank" rel="noreferrer">Open the sign-in page</a>` : null}</${Notice}>` : null}
        ${signIn.status === 'failed' ? html`<${Notice} tone="warn">${signIn.message}</${Notice}>` : null}
        <${ActionButton} class="small" icon=${waiting ? undefined : 'external'} onClick=${start}>${waiting ? 'Start again' : 'Continue with ChatGPT'}</${ActionButton}>`)}
      ${step(2, selected && !!p.lastVerifiedAt, 'Check it works', !signedIn ? html`<p class="muted-text">After you sign in.</p>` : html`
        <p class="muted-text">Sends one tiny test request (none of your data) and sets ChatGPT as the AI Plainhand uses.</p>
        <${ActionButton} class=${selected ? 'small' : 'small primary'} icon="plug" onClick=${test}>${selected && p.lastVerifiedAt ? 'Check again' : 'Check and use'}</${ActionButton}>`)}
    </ol>
  </section>`;
}

// Claude sometimes ends its browser sign-in on a page with a code to paste back.
function SignInCode({ login }) {
  const [code, setCode] = useState('');
  const send = async e => {
    e.preventDefault();
    try { await api('provider/login/code', { id: login.id, code }); setCode(''); toast('Code sent to Claude. Finishing sign-in…'); refresh(); }
    catch (error) { toast(error.message, true); }
  };
  return html`<form class="signin-code" onSubmit=${send}>
    <label for=${'signin-code-' + login.id}>Only if Claude’s page showed you a code to copy: paste it here. If it didn’t, leave this empty.</label>
    <div class="code-box"><input id=${'signin-code-' + login.id} autocomplete="off" spellcheck="false" value=${code} onInput=${e => setCode(e.currentTarget.value)} /><button class="button small" type="submit" disabled=${!code.trim()}>Send code</button></div>
  </form>`;
}

function ProviderCard({ p }) {
  if (p.id === 'chatgpt') return html`<${ChatgptCard} p=${p} />`;
  const state = store.state;
  const selected = state.provider === p.id;
  const login = state.loginSessions?.find(l => l.provider === p.id && l.status === 'running');
  const lastLogin = state.loginSessions?.filter(l => l.provider === p.id).at(-1);
  const signedIn = p.auth === 'signed-in' || !!p.lastVerifiedAt || lastLogin?.status === 'complete';
  // Until sign-in is done, Sign in is the next step; Check stays available but secondary.
  const signInFirst = p.installed && !signedIn && p.auth !== 'unverified';
  const [setupBusy, setSetupBusy] = useState(false);
  // Errors stay on the card until the next try; a toast alone disappears while the person is reading.
  const [setupError, setSetupError] = useState(null), [testError, setTestError] = useState(null);
  // "In use" only when the program is really there: the choice alone can outlive it.
  const inUse = selected && p.installed;
  const installCommand = !p.installable && /^npm |^brew |^curl /.test(p.install) ? p.install : null;
  const setup = async () => {
    setSetupBusy(true); setSetupError(null);
    try {
      await api('provider/setup', { id: p.id });
      await loadProviders();
      toast(`${providerNames[p.id]} is ready. Now sign in to your account.`);
      refresh();
    } catch (error) { setSetupError(error.message); toast(error.message, true); }
    finally { setSetupBusy(false); }
  };
  const test = async () => {
    setTestError(null);
    try {
      // A sign-in that is still open must be finished first; checking now only fails.
      if (login) throw new Error(`Finish signing in first. Complete the sign-in in your browser${p.id === 'claude' ? ' (or paste the code Claude shows you)' : ''}, then press Check and use again.`);
      toast(`Checking ${providerNames[p.id]}… this takes a few seconds.`);
      await api('provider/test', { id: p.id });
      await loadProviders();
      await refresh();
      const unevaluated = store.state?.profile?.resume?.trim() && store.state.jobs.find(j => !j.evaluation && !SUBMITTED.includes(j.status));
      toast(unevaluated ? `${providerNames[p.id]} works. Next: check your fit for ${unevaluated.company}.` : `${providerNames[p.id]} works. Plainhand will use it. Next: build your profile.`);
      window.scrollTo?.({ top: 0, behavior: 'smooth' });
    } catch (error) { setTestError(error.message); throw error; }
  };
  const step = (n, done, title, body) => html`<li class=${'conn-step' + (done ? ' done' : '')}><span class="step-number">${done ? html`<${Icon} name="check" />` : n}</span><div><strong>${title}</strong>${body}</div></li>`;
  return html`<section class=${'provider' + (inUse ? ' selected' : '')} aria-labelledby=${'provider-' + p.id}>
    <header><span class="provider-logo" aria-hidden="true">${providerSymbol(p.id)}</span><div><h2 id=${'provider-' + p.id}>${p.name}</h2><small>Uses ${ACCOUNT[p.id] || 'your account'}</small></div>${inUse ? html`<${Pill} tone="success" icon="check">In use</${Pill}>` : selected ? html`<${Pill} tone="warn" icon="alert">Needs setting up</${Pill}>` : null}</header>
    <ol class="conn-steps">
      ${step(1, p.installed, 'Set up', p.installed
        ? html`<p class="muted-text">Ready on this computer.</p>`
        : p.installable
          ? html`<p class="muted-text">Plainhand downloads ${p.name} for you, once. No Terminal needed.</p>${setupBusy ? html`<p class="muted-text">This can take a minute or two. Keep this page open.</p>` : null}${setupError ? html`<${Notice} tone="danger" title=${`${p.name} is not set up yet`}>${setupError}</${Notice}>` : null}<${ActionButton} class="small" icon="download" disabled=${setupBusy} onClick=${setup}>${setupBusy ? html`<${Spinner} />Setting up…` : setupError ? `Try again: set up ${p.name}` : `Set up ${p.name}`}</${ActionButton}>`
          : installCommand
            ? html`<p class="muted-text">Type this once in Terminal (the app where you type commands), then press Recheck at the top.</p><div class="code-box"><code>${installCommand}</code><${IconButton} icon="copy" label=${'Copy the ' + p.name + ' install command'} onClick=${() => copy(installCommand)} /></div>`
            : html`<p class="muted-text">Install it from the official guide, then press Recheck at the top.</p><${LinkButton} class="small" href=${safeLink(p.docs)} external>Open the install guide</${LinkButton}>`)}
      ${step(2, p.installed && signedIn, 'Sign in', !p.installed
        ? html`<p class="muted-text">Set it up first.</p>`
        : signedIn ? html`<p class="muted-text">Signed in.</p>` : html`
        <p class="muted-text">Opens ${p.name}’s own sign-in in your browser. Plainhand never sees your password.</p>
        ${login ? html`<${Notice} tone="info">${login.message}${login.url ? html` <a href=${safeLink(login.url)} target="_blank" rel="noreferrer">Continue sign-in</a>` : null}</${Notice}>` : null}
        ${!login && lastLogin?.status === 'failed' ? html`<${Notice} tone="warn">${lastLogin.message} ${p.id === 'claude' ? 'Using a free Claude account? Claude needs Pro or Max to work with Plainhand.' : ''} <a href=${safeLink(p.docs)} target="_blank" rel="noreferrer">Open ${p.name}’s setup guide</a></${Notice}>` : null}
        ${login && p.id === 'claude' ? html`<${SignInCode} login=${login} />` : null}
        ${login ? html`<${ActionButton} class="small ghost" onClick=${async () => { await api('provider/login/cancel', { id: login.id }); toast('Sign-in canceled. You can start it again.'); refresh(); }}>Cancel sign-in</${ActionButton}>` : null}
        <${ActionButton} class=${signInFirst && !login ? 'small primary' : 'small'} icon=${login ? undefined : 'external'} disabled=${!!login} onClick=${async () => { const r = await api('provider/login', { id: p.id }); if (r.manual) openDialog({ type: 'antigravity' }); else { toast('Finish signing in in the browser, then check it works.'); refresh(); } }}>${login ? html`<${Spinner} />Signing in…` : p.id === 'antigravity' ? 'How to sign in' : 'Sign in'}</${ActionButton}>`)}
      ${step(3, inUse && !!p.lastVerifiedAt, 'Check it works', !p.installed ? html`<p class="muted-text">After setup and sign-in.</p>` : html`
        <p class="muted-text">Sends one tiny test request (none of your data) and sets ${p.name} as the AI Plainhand uses.</p>
        ${testError ? html`<${Notice} tone="warn">${testError}</${Notice}>` : null}
        <${ActionButton} class=${selected || signInFirst ? 'small' : 'small primary'} icon="plug" onClick=${test}>${selected && p.lastVerifiedAt ? 'Check again' : 'Check and use'}</${ActionButton}>`)}
    </ol>
  </section>`;
}

// Which AI the candidate has decides which card they see. Testers without any AI
// account were lost among four provider cards; one question first, then one card.
const AI_CHOICES = [
  { id: 'chatgpt', title: 'ChatGPT Plus or Pro', text: 'Sign in with your ChatGPT account. Nothing to install.' },
  { id: 'claude', title: 'Claude Pro or Max', text: 'Plainhand installs Claude for you, then you sign in.' },
  { id: 'antigravity', title: 'A Google account (Antigravity)', text: 'Needs Google’s Antigravity app installed once, using Terminal (the app where you type commands).' },
  { id: 'none', title: 'None of these yet', text: 'See which one to get and what each needs.' },
];
const CHOICE_KEY = 'plainhand.aiChoice';
const choiceFor = id => id === 'codex' ? 'chatgpt' : id;
function savedChoice() { try { return localStorage.getItem(CHOICE_KEY); } catch { return null; } }
function rememberChoice(id) { try { localStorage.setItem(CHOICE_KEY, id); } catch {} }

function NoAiYet() {
  return html`<section class="provider no-ai" aria-labelledby="no-ai-title">
    <h2 id="no-ai-title">Getting an AI for Plainhand</h2>
    <p>Plainhand has no AI of its own. It runs on an AI subscription in your name, so the usage and the bill stay in your account and Plainhand never holds a card or a password. You need one of these:</p>
    <ul class="no-ai-list">
      <li><strong>ChatGPT Plus</strong><span>The easiest to set up: one sign-in in your browser, nothing to install. If you are choosing only for Plainhand, start here.</span><a href="https://chatgpt.com/pricing" target="_blank" rel="noreferrer">ChatGPT plans</a></li>
      <li><strong>Claude Pro</strong><span>Very good at careful writing. Plainhand downloads Claude for you with one button, then you sign in in your browser.</span><a href="https://claude.com/pricing" target="_blank" rel="noreferrer">Claude plans</a></li>
      <li><strong>Antigravity, with a Google account</strong><span>Google’s AI app. It has to be installed once by typing a command in Terminal (the app where you type commands) before Plainhand can use it, so it has the most steps.</span><a href="https://www.antigravity.google/docs/install?tab=cli" target="_blank" rel="noreferrer">Antigravity setup</a></li>
    </ul>
    <p class="muted-text">A free ChatGPT or Claude account is not enough. After you subscribe, come back here, choose it above and follow the steps. Prices and limits are set by each company; check their page before you pay.</p>
  </section>`;
}

export function ConnectionsPage() {
  const providers = store.providers;
  const state = store.state;
  const ready = providers?.find(p => !p.builtIn && p.installed && p.auth === 'signed-in');
  const [choice, setChoice] = useState(() => (state.provider && choiceFor(state.provider)) || savedChoice() || null);
  const current = choice || (ready ? choiceFor(ready.id) : null);
  const pick = id => { setChoice(id); rememberChoice(id); };
  const card = id => { const p = providers?.find(item => item.id === id); return p ? html`<${ProviderCard} key=${p.id} p=${p} />` : null; };
  // ChatGPT has two routes. Show the one already working; the other goes under "other ways".
  const codex = providers?.find(p => p.id === 'codex'), builtIn = providers?.find(p => p.id === 'chatgpt');
  const codexFirst = state.provider === 'codex' || (state.provider !== 'chatgpt' && codex?.installed && codex.auth === 'signed-in' && builtIn?.auth !== 'signed-in' && builtIn?.signIn?.status !== 'signed-in');
  const shown = current === 'chatgpt' && codexFirst ? 'codex' : current, other = shown === 'codex' ? 'chatgpt' : 'codex';
  return html`
    <${PageHeading} title="Connections" subtitle="Plainhand uses an AI account you hold to read postings, write and check your applications. You need one."
      actions=${html`<${ActionButton} icon="refresh" onClick=${loadProviders}>Recheck</${ActionButton}>`} />
    ${!providers ? html`<${Card}><div class="loading-row"><${Spinner} />Checking this computer for AI apps…</div></${Card}>` : html`
      ${ready && !state.provider ? html`<${Notice} tone="success">${ready.name} is already signed in on this computer. Press Check and use below to start with it.</${Notice}>` : null}
      <fieldset class="ai-choice">
        <legend>Which AI do you have?</legend>
        ${AI_CHOICES.map(c => html`<label class=${'ai-option' + (current === c.id ? ' selected' : '')}>
          <input type="radio" name="ai-choice" value=${c.id} checked=${current === c.id} onChange=${() => pick(c.id)} />
          <span class="provider-logo small" aria-hidden="true">${c.id === 'none' ? '?' : providerSymbol(c.id)}</span>
          <span><strong>${c.title}</strong><small>${c.text}</small></span></label>`)}
      </fieldset>
      ${(() => {
        if (aiConnected(state, providers)) {
          const providerLabel = providerNames[state.provider] || 'Your AI';
          const hasResume = Boolean(state.profile?.resume?.trim());
          const unevaluated = state.jobs.find(j => !j.evaluation && !SUBMITTED.includes(j.status));
          if (hasResume && unevaluated) {
            return html`<${Notice} tone="success" title=${`Next: check your fit for ${unevaluated.company}`}>${providerLabel} is connected and your resume and role are saved. Open ${unevaluated.title} to see how your experience matches.<div class="action-row"><${Button} class="primary small" iconEnd="arrow" onClick=${() => { navigate('jobs'); openJob(unevaluated.id, 'fit'); }}>Check fit for ${unevaluated.company}</${Button}><${Button} class="ghost small" onClick=${() => navigate('profile')}>Go to Profile</${Button}></div></${Notice}>`;
          }
          if (hasResume) {
            return html`<${Notice} tone="success" title=${`${providerLabel} is connected`}>Your AI is ready. Return to Home to see what needs your attention, or keep building your profile.<div class="action-row"><${Button} class="primary small" iconEnd="arrow" onClick=${() => navigate('home')}>Back to Home</${Button}><${Button} class="ghost small" onClick=${() => navigate('profile')}>Go to Profile</${Button}></div></${Notice}>`;
          }
          return html`<${Notice} tone="success" title="Next: build your profile">${providerLabel} is connected. Add your resume and tell Plainhand about your work so it can write for you.<div class="action-row"><${Button} class="primary small" iconEnd="arrow" onClick=${() => navigate('profile')}>Go to Profile</${Button}></div></${Notice}>`;
        }
        if (state.provider) {
          return html`<${Notice} tone="warn" title=${`${providerNames[state.provider] || 'Your AI'} needs to be set up again`}>${providerNames[state.provider] || 'Your AI'} is chosen, but it is not on this computer any more. Follow the steps below to set it up again. Your work is safe.</${Notice}>`;
        }
        return null;
      })()}
      <div class="provider-grid single">
        ${current === 'none' ? html`<${NoAiYet} />` : current ? card(shown) : html`<p class="muted-text">Choose one above to see its steps. Not sure? Choose None of these yet.</p>`}
      </div>
      ${current === 'chatgpt' && codex ? html`<details class="other-ways"><summary>${other === 'codex' ? 'Already use the Codex app for ChatGPT?' : 'Sign in with ChatGPT directly instead'}</summary><p class="muted-text">${other === 'codex' ? 'You can connect through Codex instead of signing in above.' : 'You can sign in with ChatGPT in your browser instead of using Codex.'} Both use the same ChatGPT plan; pick one.</p><div class="provider-grid single">${card(other)}</div></details>` : null}`}
    <div class="two-col">
      <${Card} title="One portable understanding of you" icon="layers" id="portable-title">
        <p class="muted-text">Switching to another AI keeps your profile, evidence, applications and history. Context is assembled from your saved sources for each task. Plainhand never silently falls back to another provider.</p>
        <ul class="tag-list"><li>Local memory</li><li>Explicit provider choice</li><li>Recoverable tasks</li><li>Candidate review</li></ul>
      </${Card}>
      <${Card} title="Take a look around" icon="spark" id="sample-title">
        <p class="muted-text">Look around Plainhand with a made-up candidate and fictional roles. Nothing is sent, saved or submitted while the sample is open. No AI account needed.</p>
        ${store.demo ? html`<${Pill} tone="warn">The sample is open now</${Pill}>` : html`<${Button} iconEnd="arrow" onClick=${startDemo}>Take a look around</${Button}>`}
      </${Card}>
    </div>`;
}

export function ClearConversationDialog() {
  return html`<${Dialog} title="Clear the conversation?" size="sm" onClose=${closeDialog}>
    <p>This deletes your messages with Plainhand and any proposals you have not decided on. Changes you already saved stay as they are.</p>
    <div class="dialog-actions"><${Button} class="ghost" data-autofocus onClick=${closeDialog}>Keep it</${Button}><${ActionButton} class="primary danger-fill" icon="trash" onClick=${async () => { await agentClient.clear(); closeDialog(); toast('Conversation cleared.'); }}>Clear conversation</${ActionButton}></div>
  </${Dialog}>`;
}

// Restoring an export: preview first, then an explicit confirmation. The current
// workspace is backed up by the server before anything is replaced.
export function ImportDialog({ data, preview }) {
  const when = preview.exportedAt ? new Date(preview.exportedAt).toLocaleDateString() : 'an unknown date';
  return html`<${Dialog} title="Import these files?" size="sm" onClose=${closeDialog}>
    <p>This replaces what is saved here with the export from ${when}${preview.name ? ` for ${preview.name}` : ''}. What is saved here now is backed up first.</p>
    <ul class="check-list"><li><${Icon} name="briefcase" />${preview.jobs} role${preview.jobs === 1 ? '' : 's'}, ${preview.applied} submitted</li>
      <li><${Icon} name="layers" />${preview.interview} profile interview message${preview.interview === 1 ? '' : 's'}</li>
      ${preview.assistant ? html`<li><${Icon} name="layers" />${preview.assistant} assistant chat message${preview.assistant === 1 ? '' : 's'}</li>` : null}
      <li><${Icon} name="search" />${preview.sources} job source${preview.sources === 1 ? '' : 's'}</li></ul>
    ${preview.approvalsReset ? html`<${Notice} tone="warn">${preview.approvalsReset} packet approval${preview.approvalsReset === 1 ? ' is' : 's are'} reset: the PDFs are not part of an export, so review and regenerate packets before using them.</${Notice}>` : null}
    <p class="muted-text">Browser sign-ins and saved portal sessions do not move between computers.</p>${store.state.cloud ? html`<${Notice} tone="warn">Packet approvals, pending proposals, browser checkpoints and AI connection checks reset. Sign in to AI separately. Nothing is executed or submitted.</${Notice}>` : null}
    <div class="dialog-actions"><${Button} class="ghost" data-autofocus onClick=${closeDialog}>Cancel</${Button}><${ActionButton} class="primary" icon="upload" onClick=${async () => { const r = await api(store.state.cloud ? 'workspace/import' : 'import', { data, confirm: true, ...(store.state.cloud ? { previewId: preview.previewId, digest: preview.digest, revision: preview.revision } : {}) }); closeDialog(); toast(`Workspace imported: ${r.jobs} role${r.jobs === 1 ? '' : 's'}. A backup of what was here before is in the Plainhand folder, under data/plainhand/backups.`); refresh(); }}>Replace and import</${ActionButton}></div>
  </${Dialog}>`;
}

async function chooseImport(event) {
  const file = event.currentTarget.files?.[0];
  event.currentTarget.value = '';
  if (!file) return;
  try {
    if (store.state.cloud && file.size > 3 * 1024 * 1024) throw new Error('Choose an export smaller than 3 MiB.');
    if (file.size > 8 * 1024 * 1024) throw new Error('That file is larger than an export can be (8 MB).');
    let data;
    try { data = JSON.parse(await file.text()); } catch { throw new Error('That file is not a Plainhand export (it is not valid JSON).'); }
    const preview = await api(store.state.cloud ? 'workspace/import/preview' : 'import/preview', { data });
    openDialog({ type: 'import', data, preview });
  } catch (error) { toast(error.message, true); }
}

export function AntigravityDialog() {
  return html`<${Dialog} title="Connect Antigravity" onClose=${closeDialog}>
    <p>Type this command in Terminal (the app where you type commands), once. Antigravity opens Google sign-in and keeps the account credentials in its own secure storage.</p>
    <div class="code-box"><code>agy</code><${Button} class="small" icon="copy" onClick=${() => copy('agy')}>Copy</${Button}></div>
    <p>After signing in, come back and press Check and use. No API key is needed.</p>
    <div class="dialog-actions"><${LinkButton} href="https://www.antigravity.google/docs/install?tab=cli" external>Official setup guide</${LinkButton}><${Button} class="primary" onClick=${closeDialog}>Done</${Button}></div>
  </${Dialog}>`;
}

const FIELD_LABELS = { email: 'Email', phone: 'Phone', location: 'Location', timezone: 'Time zone', links: 'Links', eligibility: 'Work authorization', compensation: 'Compensation', constraints: 'What matters to you' };

// What reaches the AI provider, with a switch per source and per sensitive field.
// Turning one off clears packet approvals, because packets must match the context.
function SharingCard() {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const load = () => api('action', { name: 'context.get', input: {} }).then(r => { setView(r.result); setError(null); }, e => setError(e.message));
  useEffect(() => { if (!store.demo) load(); }, [store.state?.revision]);
  const toggle = async (kind, id, on) => {
    try {
      await api('action', { name: on ? 'context.include' : 'context.exclude', input: { [kind]: [id] } });
      toast(on ? 'Shared again with your AI. Re-evaluate before preparing new packets.' : 'No longer shared. Approvals were cleared; prepare packets again when ready.');
      await load(); refresh();
    } catch (e) { toast(e.message, true); }
  };
  if (store.demo) return html`<p class="muted-text">The example shares nothing.</p>`;
  if (error) return html`<${Notice} tone="danger">${error}</${Notice}>`;
  if (!view) return html`<p class="muted-text"><${Spinner} /> Loading…</p>`;
  const row = (kind, id, label, included, detail, disabled = false) => html`<li key=${kind + id} class="share-row">
    <label class="share-switch"><input type="checkbox" role="switch" checked=${included} disabled=${disabled} aria-describedby=${'share-' + kind + id}
      onChange=${e => toggle(kind, id, e.currentTarget.checked)} /><span><strong>${label}</strong><small id=${'share-' + kind + id}>${detail}</small></span></label></li>`;
  return html`<div class="sharing">
    <h3 class="sub-heading">Sources</h3>
    <ul class="share-list">${view.sources.map(s => row('sources', s.id, s.label, s.included, s.excludable ? `${s.characters.toLocaleString()} characters` : 'Always shared; exclude individual fields below', !s.excludable))}</ul>
    <h3 class="sub-heading">Profile fields</h3>
    <ul class="share-list">${view.fields.map(f => row('fields', f.name, FIELD_LABELS[f.name] || f.name, f.included, f.neverShared ? 'Never shared with your AI; used only in your documents and forms' : f.present ? (f.included ? 'Shared' : 'Not shared') : 'Empty in your profile', f.neverShared))}</ul>
  </div>`;
}

function AnswerRow({ item }) {
  const [editing, setEditing] = useState(false);
  const [answer, setAnswer] = useState(item.answer);
  const [reviewBy, setReviewBy] = useState(item.reviewBy || '');
  const needsReview = item.status === 'needs-review' || item.needsReview === true;
  const save = async () => {
    await api('action', { name: 'answers.update', input: { id: item.id, answer, ...(reviewBy ? { reviewBy } : {}) } });
    toast('Reusable answer updated.'); setEditing(false); refresh();
  };
  return html`<li><span class="record-icon"><${Icon} name="check" /></span><div class="record-main"><strong>${item.question}</strong>
    ${editing ? html`<div class="field"><label for=${'answer-' + item.id}>Answer</label><textarea id=${'answer-' + item.id} value=${answer} onInput=${e => setAnswer(e.currentTarget.value)} onKeyDown=${e => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(false); } }}></textarea></div>
      <div class="field"><label for=${'answer-review-' + item.id}>Stop reusing after</label><input type="date" id=${'answer-review-' + item.id} value=${reviewBy} onInput=${e => setReviewBy(e.currentTarget.value)} /></div>
      <small>Source: “${item.evidence?.[0]?.quote || ''}”</small>`
      : html`<p>${String(item.answer).slice(0, 180)}</p>
        ${needsReview ? html`<small><strong>Needs review</strong> — not reused until you re-approve it.</small>` : null}
        <small>${item.scope === 'global' ? 'Any application' : item.scope?.companies?.length ? item.scope.companies.join(', ') : 'This role only'} · reviewed ${item.reviewedAt}${item.reviewBy ? ' · expires ' + item.reviewBy : ''}</small>`}</div>
    <div class="row-actions">${editing
      ? html`<${ActionButton} class="small primary" onClick=${save} disabled=${!answer.trim()}>Save answer</${ActionButton}><${Button} class="ghost small" onClick=${() => setEditing(false)}>Cancel</${Button}>`
      : html`${needsReview ? html`<${ActionButton} class="small primary" aria-label=${'Re-approve answer: ' + item.question} onClick=${async () => { await api('action', { name: 'answers.approve', input: { id: item.id } }); toast('Reusable answer approved again.'); refresh(); }}>Re-approve</${ActionButton}>` : null}
        <${Button} class="ghost small" icon="edit" aria-label=${'Edit answer: ' + item.question} onClick=${() => setEditing(true)}>Edit</${Button}>
        <${ActionButton} class="ghost small" aria-label=${'Remove answer: ' + item.question} onClick=${async () => { await api('action', { name: 'answers.remove', input: { id: item.id } }); toast('Reusable answer removed.'); refresh(); }}>Remove</${ActionButton}>`}</div></li>`;
}

function DataPanel() {
  const state = store.state;
  const answers = state.answerBank || [];
  const corrections = (state.corrections || []).filter(item => item.status !== 'rejected').slice(0, 8);
  const audit = state.audit || [];
  return html`
    <${Card} title="Reusable answers" icon="check" id="answers-title" subtitle="Corrections you approved for reuse. Sensitive questions are never stored.">
      ${answers.length ? html`<ul class="record-list">${answers.map(item => html`<${AnswerRow} key=${item.id} item=${item} />`)}</ul>`
        : html`<${Empty} compact>No reusable answers yet. Approve a correction to build this list.</${Empty}>`}
    </${Card}>
    <${Card} title="Correction proposals" icon="edit" id="corrections-title" subtitle="Nothing reaches the reusable list until you approve it.">
      ${corrections.length ? html`<ul class="record-list">${corrections.map(item => html`<li key=${item.id}><span class="record-icon"><${Icon} name=${item.status === 'approved' ? 'checkCircle' : 'info'} /></span><div class="record-main"><strong>${item.question}</strong><p>${String(item.answer).slice(0, 180)}</p><small>${item.status} · ${ago(item.proposedAt)}</small></div>
        ${item.status === 'proposed' ? html`<div class="row-actions"><${ActionButton} class="small" icon="check" onClick=${async () => { await api('corrections/approve', { id: item.id }); toast('Correction approved and reusable.'); refresh(); }}>Approve</${ActionButton}><${ActionButton} class="ghost small" onClick=${async () => { await api('corrections/reject', { id: item.id }); toast('Correction rejected. Nothing was stored.'); refresh(); }}>Reject</${ActionButton}></div>` : html`<${Pill} tone="success">Approved</${Pill}>`}</li>`)}</ul>`
        : html`<${Empty} compact>No correction proposals. They appear when a reviewed answer needs changing.</${Empty}>`}
    </${Card}>
    <${Card} title="External actions" icon="shield" id="audit-title" subtitle="Fills, handoffs and verification, with a reason and the artifact touched.">
      ${audit.length ? html`<ol class="timeline">${audit.map((item, i) => html`<li key=${i}><span class="tl-dot"><${Icon} name="clock" /></span><div><p>${item.action} — ${item.reason}</p><small>${ago(item.at)}${item.artifact ? ' · ' + item.artifact : ''}${item.outcome ? ' · ' + item.outcome : ''}</small></div></li>`)}</ol>`
        : html`<${Empty} compact>No external actions recorded yet.</${Empty}>`}
    </${Card}>`;
}

async function exportWorkspace() {
  if (store.demo) throw new Error('Leave the example to export your real data.');
  const data = await api('export');
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const href = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = href; link.download = 'plainhand-workspace.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

// Read-only remote view. Vercel hosts a snapshot; it cannot run Plainhand.
function RemoteCard() {
  const remote = store.state?.remote;
  const [busy, setBusy] = useState(null);
  const [project, setProject] = useState(remote?.project || 'plainhand-dashboard');
  useEffect(() => { setProject(remote?.project || 'plainhand-dashboard'); }, [remote?.project]);
  if (!remote || store.demo) return null;
  const login = remote.login;
  const run = async (label, action) => {
    setBusy(label);
    try { const result = await action(); await refresh(true); return result; }
    catch (error) { toast(error.message, true); return null; }
    finally { setBusy(null); }
  };
  const connect = () => run('connect', () => api('remote/connect', {}));
  const check = () => run('check', async () => { const result = await api('remote/status'); toast(result.user ? `Signed in to Vercel as ${result.user}` : 'Vercel is not connected yet.'); return result; });
  const publish = () => run('publish', async () => { const result = await api('remote/publish', {}); toast('Your dashboard is online.'); return result; });
  const toggle = enabled => run('settings', () => api('remote/settings', { enabled }));
  const saveProject = () => run('settings', async () => { await api('remote/settings', { project }); toast('Project name saved.'); });
  const rotate = () => run('rotate', async () => { const result = await api('remote/rotate', {}); toast('A new password is live.'); return result; });
  const forget = () => {
    if (!window.confirm('Remove this link from Plainhand? The published page stays online until you delete the Vercel project, and its password is deleted here.')) return;
    return run('forget', async () => { await api('remote/forget', {}); toast('Link removed here. Delete the Vercel project to take the page offline.'); });
  };
  const connected = Boolean(remote.user);
  const publishing = busy === 'publish' || busy === 'rotate';
  const loginLink = login?.url ? html`<div class="code-box"><a href=${safeLink(login.url)} target="_blank" rel="noreferrer">${login.url}</a></div>` : null;
  const advanced = html`<details class="remote-advanced">
    <summary>Advanced options</summary>
    <div class="disclosure-body">
      <div class="field"><label for="remote-project">Vercel project name</label><div class="action-row"><input id="remote-project" value=${project} disabled=${busy !== null} onInput=${event => setProject(event.currentTarget.value)} /><${Button} class="small" disabled=${busy !== null || project === remote.project} onClick=${saveProject}>Save</${Button}></div><small>Usually leave this as it is.</small></div>
      <label class="checkbox"><input type="checkbox" role="switch" checked=${remote.enabled === true} disabled=${busy !== null} onChange=${event => toggle(event.currentTarget.checked)} /><span><strong>Update it automatically</strong> while Plainhand is running, at most every 15 minutes.</span></label>
      <div class="action-row"><${Button} icon="refresh" disabled=${busy !== null} onClick=${rotate}>New password</${Button}><${Button} class="ghost small" icon="trash" disabled=${busy !== null} onClick=${forget}>Remove from Plainhand</${Button}></div>
    </div>
  </details>`;
  return html`<${Card} title="Open from anywhere" icon="external" id="remote-title" subtitle="Put a read-only copy of your dashboard online. Your applications and files stay on this computer; this page is only for checking them.">
    <p class="muted-text">Use a free Vercel account to host the page. You can sign in with Google, GitHub or email. Applying, submitting and your AI conversation still happen on this computer.</p>
    ${!connected ? html`
      <p class="muted-text"><strong>Connect your Vercel account</strong>, then publish. Nothing is uploaded until you press Publish.</p>
      ${login?.status === 'running' ? html`<${Notice} tone="info">Finish signing in to Vercel in the browser. The link expires in about 10 minutes.${loginLink ? html`<p>If no tab opened, use this link:</p>${loginLink}` : null}</${Notice}>` : null}
      ${login?.status === 'failed' ? html`<${Notice} tone="danger">${login.message}</${Notice}>` : null}
      <div class="action-row">
        <${ActionButton} class="primary" icon="plug" disabled=${busy !== null || login?.status === 'running'} onClick=${connect}>Connect with Vercel</${ActionButton}>
        <${Button} icon="refresh" disabled=${busy !== null} onClick=${check}>I have signed in</${Button}>
      </div>
      <details class="remote-advanced"><summary>Having trouble connecting?</summary><div class="disclosure-body"><p class="muted-text">Open Terminal (the app where you type commands) in the Plainhand folder and type <code>npx vercel login</code>. Finish in the browser, then press “I have signed in”.</p></div></details>`
    : html`
      <div class="action-row"><${Pill} tone="success" icon="checkCircle">Signed in to Vercel as ${remote.user}</${Pill}><${Button} class="ghost small" icon="refresh" disabled=${busy !== null} onClick=${check}>Check again</${Button}></div>
      ${remote.url ? html`
        <h3 class="sub-heading">Your dashboard is online</h3>
        <div class="code-box"><a href=${safeLink(remote.url)} target="_blank" rel="noreferrer">${remote.url}</a><${Button} class="small" icon="external" onClick=${() => window.open(safeLink(remote.url), '_blank', 'noopener')}>Open</${Button}></div>
        <div class="field"><label for="remote-password">Password for other devices</label><div class="code-box"><code id="remote-password">${remote.password || '—'}</code><${Button} class="small" icon="copy" onClick=${() => copy(remote.password || '')}>Copy</${Button}></div><small>${remote.verifiedAt ? 'Checked and working.' : 'Not checked yet.'} Open the link on your phone or another computer${remote.protected ? '; sign in to Vercel with the same account first' : ''}, then enter this password. Use “Remember this device” so you stay signed in, and add it to your iPhone or Android Home Screen as an app (PWA).</small></div>
        <div class="action-row"><${ActionButton} class="primary" icon="upload" disabled=${busy !== null} onClick=${publish}>${publishing ? 'Publishing…' : 'Publish again'}</${ActionButton}></div>
        ${publishing ? html`<p class="muted-text"><${Spinner} /> Building and publishing; this usually takes a minute.</p>` : null}`
      : html`<${Notice} tone="info">Ready to publish. This uploads a read-only copy of your applications, reports and PDFs; it does not expose Plainhand or let anyone apply.</${Notice}>
        <div class="action-row"><${ActionButton} class="primary" icon="upload" disabled=${busy !== null} onClick=${publish}>${publishing ? 'Publishing…' : 'Publish my dashboard'}</${ActionButton}></div>
        ${publishing ? html`<p class="muted-text"><${Spinner} /> Building and publishing; this usually takes a minute.</p>` : null}`}
      ${advanced}
      ${remote.lastError ? html`<${Notice} tone="danger" title="Publishing did not finish">${remote.lastError}</${Notice}>` : null}`}
    <${Notice} tone="warn">Only a read-only copy is uploaded. Anyone with the password can read your applications, reports and PDFs. Your AI account, conversations, browser sessions and the ability to apply stay on this computer. Delete the Vercel project to take the page offline.</${Notice}>
  </${Card}>`;
}

function RoleOrderCard() {
  const order = store.state.roleOrder === 'match' ? 'match' : 'recent';
  const save = async next => { await api('settings/role-order', { order: next }); refresh(); };
  return html`<${Card} title="Resume order" icon="layers" id="role-order-title" subtitle="How your experience is ordered on each tailored resume. Your master resume keeps everything either way.">
    <div class="field appearance"><label for="role-order">Order of experience on each tailored resume</label>
      <select id="role-order" value=${order} disabled=${store.demo} onChange=${e => save(e.currentTarget.value)}>
        <option value="recent">Most recent first (default)</option>
        <option value="match">Best match first</option>
      </select>
      <small>Most recent first lists your newest role at the top. Best match first puts the role that fits the job at the top, then the rest newest first.</small></div>
  </${Card}>`;
}

function AutonomyCard() {
  const a = store.state.autonomy || { enabled: false, perDay: 3, minScore: 4 };
  const ready = store.state.standardStatus === 'approved';
  const save = async next => { await api('settings/autonomy', { ...a, ...next }); refresh(); };
  return html`<${Card} title="How much Plainhand does on its own" icon="spark" id="autonomy-title" subtitle="It never submits. You review and send every application.">
    <div class="radio-list" role="radiogroup" aria-label="Autonomy">
      <label class="checkbox"><input type="radio" name="autonomy" checked=${!a.enabled} disabled=${store.demo} onChange=${() => save({ enabled: false })} /><span><strong>Ask me per application</strong> · it prepares a role when you choose it.</span></label>
      <label class="checkbox"><input type="radio" name="autonomy" checked=${a.enabled} disabled=${store.demo || !ready} onChange=${() => save({ enabled: true })} /><span><strong>Prepare strong matches on its own</strong> · roles scoring ${a.minScore}/5 or more with an Apply recommendation, up to ${a.perDay} a day, from your approved master resume.</span></label>
    </div>
    ${!ready ? html`<p class="muted-text">Approve your master resume on your profile first.</p>` : a.enabled ? html`<div class="field appearance"><label for="autonomy-per-day">Up to this many a day</label><select id="autonomy-per-day" value=${String(a.perDay)} disabled=${store.demo} onChange=${e => save({ perDay: Number(e.currentTarget.value) })}>${[1, 2, 3, 5, 10].map(n => html`<option value=${String(n)}>${n}</option>`)}</select></div>` : null}
  </${Card}>`;
}

function UpdatesCard({ cloud, desktop }) {
  const { updateReady } = usePwa();
  const [cloudChecking, setCloudChecking] = useState(false);
  const [cloudResult, setCloudResult] = useState(null);
  const local = useLocalRelease();
  const busy = local.starting || local.job.state === 'updating' || local.job.state === 'restarting' || local.reconnecting;
  const check = async () => {
    if (cloud) {
      setCloudChecking(true);
      setCloudResult(null);
      try {
        const checked = await checkForWebUpdate();
        setCloudResult({ message: checked ? 'Checked for a new web version.' : 'Reload this page to get the latest web version.' });
      } catch {
        setCloudResult({ message: 'Could not check for updates. Try again later.' });
      } finally { setCloudChecking(false); }
      return;
    }
    await checkLocalRelease({ force: true });
  };
  const stable = local.release?.latest?.replace(/^v/, '');
  const localMessage = local.checkError
    || (local.checked && local.release
      ? (!stable ? 'Could not check for a release. Try again when you are online.'
        : local.release.updateAvailable ? `Plainhand ${stable} is available.`
        : local.release.version?.replace(/^v/, '') === stable ? 'You have the latest local release.'
        : `The latest stable release is Plainhand ${stable}.`)
      : '');
  const versionLabel = (local.job.version || local.job.targetVersion || local.release?.latest || '').replace(/^v/, '');
  return html`<${Card} title=${cloud ? 'Web app updates' : 'Local app updates'} icon="refresh">
    ${!cloud ? html`<p class="muted-text"><a href="https://github.com/akhan157/Plainhand/releases/latest" target="_blank" rel="noreferrer">Stable downloads and release notes</a></p>` : null}
    ${desktop ? html`<p>In the desktop app, open <strong>Help → Check for updates</strong>.</p>` : cloud ? html`
      <p>Plainhand updates online. Reload when a new web version is ready.</p>
      <div class="action-row"><${Button} disabled=${cloudChecking} onClick=${check}>${cloudChecking ? 'Checking…' : 'Check web version'}</${Button}>
        ${updateReady ? html`<${Button} onClick=${applyUpdate}>Reload web app</${Button}>` : null}</div>
      <div role="status">
        ${updateReady ? html`<p>A new web version is ready.</p>` : cloudResult ? html`<p>${cloudResult.message}</p>` : null}
      </div>
    ` : html`
      <div class="action-row">
        <${Button} disabled=${local.checking || busy} onClick=${check}>${local.checking ? 'Checking…' : 'Check local release'}</${Button}>
        ${local.release?.updateAvailable && !busy ? html`<${Button} class="primary" icon="refresh" disabled=${store.demo} onClick=${startLocalUpdate}>Update & restart</${Button}>` : null}
      </div>
      <div role="status">
        ${local.release?.version ? html`<p>Running version ${local.release.version}</p>` : null}
        ${local.reconnecting || local.job.state === 'restarting'
          ? html`<p class="loading-row"><${Spinner} />${local.restartTimedOut ? 'Plainhand is taking longer than expected to restart. Your saved work is safe; open Plainhand again if needed.' : `Restarting Plainhand${versionLabel ? ` (${versionLabel})` : ''}… This page will reload by itself.`}</p>`
          : local.job.state === 'updating'
            ? html`<p class="loading-row"><${Spinner} />${local.job.step || 'Downloading and installing the new release…'} Keep this page open.</p>`
            : localMessage ? html`<p>${localMessage}</p>` : null}
      </div>
      ${local.busyError ? html`<${Notice} tone="warn">${local.busyError}</${Notice}>` : null}
      ${local.job.state === 'failed' ? html`<${Notice} tone="warn" title="Update did not finish">${local.job.error}</${Notice}>` : null}
      ${local.release?.updateAvailable ? html`<p class="muted-text">Updates Plainhand and restarts it automatically. Your saved work and AI sign-ins are kept. Or run <code>${localReleaseCommand(local.release.kind)}</code> in Terminal.</p>` : null}
    `}
  </${Card}>`;
}

export function WorkspacePage() {
  const state = store.state;
  const theme = useTheme();
  if (state.cloud) return html`<${PageHeading} title="Online workspace" subtitle="Your candidate data is stored in Supabase on the server, rather than on this computer. Your connected AI receives context for the tasks you request." /><${Card} title="Your account and data"><${HostedBetaNotice} onWorkspace=${true} confirmed=${state.backupsConfirmed === true} /><p>To move to the local app on your computer, export your workspace here and import it there. The local app installs with one command and brings its own Node.js (<a href="https://github.com/akhan157/Plainhand#quick-start" target="_blank" rel="noreferrer">install steps on GitHub</a>). See <a href="https://github.com/akhan157/Plainhand/releases/latest" target="_blank" rel="noreferrer">stable downloads and release notes</a> for available installers.</p><div class="action-row"><${ActionButton} icon="download" onClick=${exportWorkspace}>Export workspace</${ActionButton}><label class="button"><${Icon} name="upload" /><span>Upload a workspace export</span><input type="file" accept="application/json,.json" class="visually-hidden" aria-label="Upload a workspace export" onChange=${chooseImport} /></label><a class="button" href="/account/delete">Delete my account</a><a class="button" href="#help">Get help</a></div></${Card}><${ConnectedApps} /><${UpdatesCard} cloud=${true} /><${MobileAppCard} cloud=${true} /><${DataPanel} />`;
  return html`
    <${PageHeading} title="Settings and files" subtitle="Your data is saved on this computer, you can look at it, and you can move it to another computer." />
    <${Card} title="Appearance" icon=${theme.resolved === 'dark' ? 'moon' : 'sun'} id="appearance-title" subtitle="Your choice is saved in this browser and shared between its tabs.">
      <div class="field appearance"><label for="theme-preference">Color theme</label>
        <select id="theme-preference" value=${theme.preference} onChange=${e => window.plainhandTheme.set(e.currentTarget.value)}>${[['system', 'Follow system'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select>
        <small>Follow system tracks your device, including changes while Plainhand is open.</small></div>
    </${Card}>
    <${UpdatesCard} desktop=${state.desktop} />
    <${MobileAppCard} cloud=${false} hasRemote=${!state.demo} />
    <${RoleOrderCard} />
    <${AutonomyCard} />
    <${RemoteCard} />
    <${ExtensionCard} />
    <div class="two-col">
      <${Card} title="Your files & context" icon="file" id="files-title">
        <p class="muted-text">Identity and targets are saved to <code>config/profile.yml</code>. Your resume stays in <code>cv.md</code>, and existing structured resume sources are respected. Conversation, voice, task history and application checkpoints live in <code>data/plainhand/workspace.json</code>.</p>
        <h3 class="sub-heading" id="sharing-title">What your AI sees</h3>
        <p class="muted-text">Each task sends these to ${state.provider ? providerNames[state.provider] || 'your provider' : 'your provider'}. Turn off anything you would rather keep private. Plainhand can suggest turning things off, but only you can turn them back on.</p>
        <${SharingCard} />
        <${Notice} tone="warn">Changing what is shared clears packet approvals, so every set of application documents matches what your AI actually saw.</${Notice}>
        <div class="action-row"><${ActionButton} class="primary" icon="download" onClick=${exportWorkspace}>Export workspace</${ActionButton}>
          <label class=${'button' + (store.demo ? ' disabled' : '')}><${Icon} name="upload" /><span>Import a workspace</span><input type="file" accept="application/json,.json" class="visually-hidden" disabled=${store.demo} aria-label="Import a workspace export" onChange=${chooseImport} /></label>
          <${Button} icon="brain" onClick=${() => navigate('profile')}>Edit my profile</${Button}></div>
      </${Card}>
      <${Card} title="Application boundaries" icon="shield" id="boundaries-title">
        <ul class="check-list"><li><${Icon} name="checkCircle" />You choose each role to pursue.</li><li><${Icon} name="checkCircle" />Claims need source evidence.</li><li><${Icon} name="checkCircle" />Changed context clears approvals.</li><li><${Icon} name="checkCircle" />The final submit click is yours.</li></ul>
        <p class="muted-text">Browser assistance opens any public employer application page, fills what it can map from your approved packet and profile, and lists the rest for you. Checked on live Greenhouse, Lever and Ashby forms; Workday and other portals that need an account stop at sign-in for you to complete. Plainhand saves roles from LinkedIn, Indeed and other job boards but never opens those sites itself: you add the employer’s application link. Nothing is reported as submitted until you confirm it.</p>
        <h3 class="sub-heading">Local CAPTCHA handling</h3>
        <p class="muted-text">${state.localCaptchaSolver?.installed ? 'Local audio solver installed · no per-solve fee.' : 'Optional local audio solver · no paid account needed.'} Handles supported English reCAPTCHA audio challenges on your computer; other challenges may still need your help.${!state.localCaptchaSolver?.installed ? html` Install once from your Plainhand folder: <code>npm run setup:captcha</code>` : null}</p>
      </${Card}>
    </div>
    <${Card} title="Conversation with Plainhand" icon="layers" id="conversation-title" subtitle="Saved in data/plainhand/conversation.jsonl, up to the last 500 messages. Clearing it does not undo any change you saved.">
      <${Button} icon="trash" disabled=${store.demo} onClick=${() => openDialog({ type: 'clear-conversation' })}>Clear conversation</${Button}>
    </${Card}>
    <h2 class="group-heading">Your data</h2>
    <${DataPanel} />`;
}
