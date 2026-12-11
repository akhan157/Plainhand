// Plainhand extension popup. Three actions, plain words: Save this job,
// Fill this page, I submitted this — plus connecting to Plainhand on this computer (or a
// self-hosted Plainhand website) and disconnecting. Every action just asks the
// background service worker; the filler never submits.
import { DEFAULT_LOCAL, NOT_RUNNING, localHealth, cancelLocalPairing, disconnectLocal } from '../background/local.js';

const app = document.getElementById('app');
const send = message => new Promise((resolve, reject) =>
  chrome.runtime.sendMessage(message, response => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(response)));
const escape = value => String(value ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const busy = on => { app.classList.toggle('busy', on); const buttons = [...app.querySelectorAll('button')]; buttons.forEach(b => (b.disabled = on)); };
// Each view starts interactive: .busy sets pointer-events: none on the whole popup, and a
// sign-in or sign-out that succeeds replaces the view without calling busy(false).
const show = markup => { app.classList.remove('busy'); app.innerHTML = markup; };
// Errors are announced at once (alert); results politely (status).
const note = (kind, text) => { const box = document.createElement('div'); box.className = kind; box.setAttribute('role', kind === 'error' ? 'alert' : 'status'); box.textContent = text; app.appendChild(box); };
const clearNotes = () => [...app.querySelectorAll('.error,.ok')].forEach(n => n.remove());

// Signed out: Plainhand on this computer first (no hosting, one click to approve), a
// self-hosted website second.
async function renderSignedOut() {
  const { hostedSite = '', localSite = DEFAULT_LOCAL, pendingPair, pairError } = await chrome.storage.local.get(['hostedSite', 'localSite', 'pendingPair', 'pairError']);
  if (pendingPair) return renderWaiting(pendingPair);
  show(`
    <h1>Plainhand</h1>
    <p class="muted">Save jobs, fill applications with your approved answers, and keep your tracker up to date. It never submits for you.</p>
    <button class="primary" id="connect-local">Connect to local Plainhand</button>
    <p class="muted" id="local-status" role="status">Checking for Plainhand on this computer…</p>
    <details id="local-advanced">
      <summary>Change local port</summary>
      <label for="local">Local Plainhand address</label>
      <input id="local" type="text" inputmode="url" spellcheck="false" placeholder="${escape(DEFAULT_LOCAL)}" value="${escape(localSite)}">
      <p class="muted">Only needed if you started Plainhand on another port.</p>
    </details>
    <details id="hosted">
      <summary>Or connect your self-hosted website</summary>
      <label for="site">Your Plainhand website address</label>
      <input id="site" type="url" inputmode="url" autocomplete="url" spellcheck="false" placeholder="https://your-plainhand.example.com" value="${escape(hostedSite)}">
      <p class="muted">For people who host their own Plainhand website. See "Deploy your own" in the Plainhand guide.</p>
      <button id="signin">Sign in to my website</button>
    </details>`);
  if (pairError) note('error', pairError);
  const status = app.querySelector('#local-status');
  const address = () => app.querySelector('#local').value || DEFAULT_LOCAL;
  const check = async () => {
    let health;
    try { health = await localHealth(address()); } catch (error) { status.textContent = error.message; return; }
    status.textContent = health.running ? 'Plainhand is running on this computer. Click Connect.' : NOT_RUNNING;
  };
  check();
  app.querySelector('#local').onchange = check;
  app.querySelector('#connect-local').onclick = async () => {
    busy(true); clearNotes();
    try {
      const { ok, error } = await send({ type: 'connect-local', input: { address: address() } });
      if (!ok) throw new Error(error);
      await render();
    } catch (error) { busy(false); note('error', error.message); }
  };
  app.querySelector('#signin').onclick = async () => {
    busy(true); clearNotes();
    try { await import('../background/oauth.js').then(m => m.launchSignIn(app.querySelector('#site').value)); await render(); }
    catch (error) { busy(false); note('error', error.message); }
  };
}

// The approval page is open in a tab: the worker waits for the Connect click. Reopening
// the popup picks the wait up again if the worker was stopped in between.
function renderWaiting(pendingPair) {
  show(`
    <h1>Plainhand</h1>
    <p>Almost done: click <strong>Connect</strong> on the Plainhand page that just opened.</p>
    <p class="muted">Waiting for you to approve in Plainhand…</p>
    <button class="primary" id="reopen">Open the approval page again</button>
    <button id="cancel">Cancel</button>`);
  app.querySelector('#reopen').onclick = () => chrome.tabs.create({ url: pendingPair.connectUrl });
  app.querySelector('#cancel').onclick = async () => { await cancelLocalPairing(); await render(); };
  send({ type: 'local-claim' }).catch(() => {});
}

let accountShown = false;
async function render() {
  const { token } = await chrome.storage.local.get(['token']);
  if (!token) return renderSignedOut();
  // The options page opens popup.html#account: go straight to the account view.
  if (location.hash === '#account' && !accountShown) { accountShown = true; return renderAccount(); }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const { connection } = await chrome.storage.local.get(['connection']);
  show(`
    <header><h1>Plainhand</h1><button class="account" id="account">${connection === 'local' ? 'This computer' : 'Account'}</button></header>
    <p class="muted">${escape((tab?.url || '').slice(0, 60))}</p>
    <button class="primary" data-action="save-job">Save this job</button>
    <button data-action="fill-page">Fill this page</button>
    <button data-action="mark-submitted">I submitted this</button>
    <h2>What this does</h2>
    <p class="muted">Fill this page enters your approved answers and leaves anything you have not approved — including the final submit — to you.</p>`);
  app.querySelector('#account').onclick = renderAccount;
  for (const button of app.querySelectorAll('button[data-action]')) {
    button.onclick = async () => {
      busy(true); clearNotes();
      try {
        const { ok, result, error } = await send({ type: button.dataset.action });
        if (!ok) throw new Error(error);
        showResult(button.dataset.action, result);
      } catch (error) { note('error', error.message); }
      finally { busy(false); }
    };
  }
}

function showResult(action, result) {
  clearNotes();
  if (action === 'save-job') {
    note('ok', result.company && result.title ? `${result.saved === false ? 'Already saved' : 'Saved'}: ${result.company} — ${result.title}. Evaluate it in Plainhand when you have a moment.` : (result.message || 'Saved to Plainhand.'));
  } else if (action === 'fill-page' && result.needsAccess) {
    // The request must come from a click in the popup: Chrome refuses it from the worker.
    note('error', 'The application form is inside a frame from another site. Plainhand needs your permission to fill it.');
    const allow = document.createElement('button');
    allow.textContent = 'Allow access to the form';
    allow.onclick = async () => {
      let granted;
      try { granted = await chrome.permissions.request({ origins: result.needsAccess }); }
      catch (error) { clearNotes(); note('error', `Could not request access to the form. ${error.message}`); return; }
      if (!granted) { clearNotes(); note('error', 'Access was not allowed, so nothing was filled.'); return; }
      allow.remove();
      busy(true); clearNotes();
      try { const again = await send({ type: 'fill-page' }); if (!again.ok) throw new Error(again.error); showResult('fill-page', again.result); }
      catch (error) { note('error', error.message); }
      finally { busy(false); }
    };
    app.append(allow);
  } else if (action === 'fill-page') {
    const filled = result.filled?.length || 0, skipped = result.skipped?.length || 0, failed = result.failed?.length || 0;
    note('ok', `Filled ${filled} field${filled === 1 ? '' : 's'} for ${result.match?.company || 'your role'}.`);
    const lines = [];
    if (skipped) lines.push(`${skipped} left for you (pay, authorization, personal choices and anything Plainhand does not have yet).`);
    if (failed) lines.push(`${failed} could not be filled — type those yourself.`);
    if (result.left?.length) lines.push('Plainhand flagged: ' + result.left.map(l => l.label || l.reason).slice(0, 3).join(', ') + '.');
    lines.push('Check every answer, then press Submit yourself.');
    const list = document.createElement('ul'); list.className = 'list muted';
    list.innerHTML = lines.map(line => `<li>${escape(line)}</li>`).join('');
    app.appendChild(list);
    const draftable = (result.left || []).filter(item => item.reason === 'no-information' && item.label);
    if (draftable.length && result.match?.jobId) {
      const sendBtn = document.createElement('button');
      sendBtn.textContent = `Send ${draftable.length} unanswered question${draftable.length === 1 ? '' : 's'} to Plainhand`;
      sendBtn.onclick = async () => {
        busy(true);
        try {
          const sent = await send({
            type: 'send-questions',
            input: { jobId: result.match.jobId, questions: draftable.map(q => ({ label: q.label, required: Boolean(q.required) })) },
          });
          if (!sent.ok) throw new Error(sent.error);
          sendBtn.remove();
          note('ok', `Sent ${sent.result.added || draftable.length} question${(sent.result.added || draftable.length) === 1 ? '' : 's'} to Plainhand. Draft & approve answers there, then click Fill this page again.`);
        } catch (error) { note('error', error.message); }
        finally { busy(false); }
      };
      app.appendChild(sendBtn);
    }
  } else if (action === 'mark-submitted') {
    note('ok', 'Recorded as Applied. Well done.');
  }
}

async function renderAccount() {
  const { site = '', connection } = await chrome.storage.local.get(['site', 'connection']);
  const local = connection === 'local';
  show(`
    <h1>Plainhand account</h1>
    <p class="muted">${local ? `Connected to Plainhand on this computer (${escape(site.replace('http://', ''))})` : `Signed in to your website ${escape(site || '')}`}</p>
    <button class="primary" id="open">Open Plainhand</button>
    <button class="danger" id="signout">${local ? 'Disconnect' : 'Sign out of the extension'}</button>
    <button id="back">Back</button>`);
  app.querySelector('#open').onclick = () => { if (site) chrome.tabs.create({ url: site }); };
  app.querySelector('#back').onclick = render;
  app.querySelector('#signout').onclick = async () => {
    busy(true);
    try { await (local ? disconnectLocal() : import('../background/oauth.js').then(m => m.signOut())); } catch { /* token already gone */ }
    await render();
  };
}

// The worker finishes connecting after the approval page is clicked: show it at once.
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && (changes.token || changes.pendingPair || changes.pairError)) render().catch(() => {});
});

render().catch(error => { show(`<h1>Plainhand</h1><div class="error" role="alert">${escape(error.message)}</div>`); });
