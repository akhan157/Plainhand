// Plainhand extension popup. Three actions, plain words: Save this job,
// Fill this page, I submitted this — plus sign-in and sign-out. Every action
// just asks the background service worker; the filler never submits.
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

async function renderSignedOut() {
  const { site = '' } = await chrome.storage.local.get(['site']);
  show(`
    <h1>Plainhand</h1>
    <p class="muted">Save jobs, fill applications with your approved answers, and keep your tracker up to date. It never submits for you.</p>
    <label for="site">Your Plainhand address</label>
    <input id="site" type="url" inputmode="url" autocomplete="url" spellcheck="false" placeholder="https://your-plainhand.vercel.app" value="${escape(site)}">
    <p class="muted">The web address of the Plainhand you host yourself. See "Deploy your own" in the Plainhand guide.</p>
    <button class="primary" id="signin">Sign in to Plainhand</button>`);
  app.querySelector('#signin').onclick = async () => {
    busy(true); clearNotes();
    try { await import('../background/oauth.js').then(m => m.launchSignIn(app.querySelector('#site').value)); await render(); }
    catch (error) { busy(false); note('error', error.message); }
  };
}

let accountShown = false;
async function render() {
  const { token } = await chrome.storage.local.get(['token']);
  if (!token) return renderSignedOut();
  // The options page opens popup.html#account: go straight to the account view.
  if (location.hash === '#account' && !accountShown) { accountShown = true; return renderAccount(); }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  show(`
    <header><h1>Plainhand</h1><button class="account" id="account">Account</button></header>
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
  } else if (action === 'mark-submitted') {
    note('ok', 'Recorded as Applied. Well done.');
  }
}

async function renderAccount() {
  const { site = '' } = await chrome.storage.local.get(['site']);
  show(`
    <h1>Plainhand account</h1>
    <p class="muted">Signed in to ${escape(site || 'your Plainhand site')}</p>
    <button class="primary" id="open">Open Plainhand</button>
    <button class="danger" id="signout">Sign out of the extension</button>
    <button id="back">Back</button>`);
  app.querySelector('#open').onclick = () => { if (site) chrome.tabs.create({ url: site }); };
  app.querySelector('#back').onclick = render;
  app.querySelector('#signout').onclick = async () => {
    busy(true);
    try { await import('../background/oauth.js').then(m => m.signOut()); } catch { /* token already gone */ }
    await render();
  };
}

render().catch(error => { show(`<h1>Plainhand</h1><div class="error" role="alert">${escape(error.message)}</div>`); });
