// The approval page the Plainhand extension opens when someone clicks "Connect to local
// Plainhand". One click here lets that browser's extension use this Plainhand; the
// extension picks up its key by itself, so nothing is copied or typed.
const token = document.querySelector('meta[name="plainhand-session"]')?.content || '';
const box = document.getElementById('connect');
const requestId = new URLSearchParams(location.search).get('request') || '';

async function call(path, body) {
  const response = await fetch('/api/extension-pairing' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Plainhand-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Plainhand could not answer. Reload this page.');
  return data;
}

function say(text, kind = '') {
  box.replaceChildren();
  const p = document.createElement('p');
  if (kind) p.className = kind;
  p.textContent = text;
  box.append(p);
}

function ask(request) {
  box.replaceChildren();
  const intro = document.createElement('p');
  intro.textContent = `The Plainhand extension in ${request.browser} wants to use Plainhand on this computer.`;
  // Which copy of the extension is asking: a published Plainhand build, or one this
  // Plainhand does not recognise (a developer build, or something pretending to be it).
  const id = document.createElement('p');
  id.className = request.verified ? 'connect-verified' : 'connect-unverified';
  id.id = 'extension-identity';
  const code = document.createElement('code'); code.className = 'connect-id'; code.textContent = request.extensionId;
  id.append(request.verified ? 'Published Plainhand extension (ID ' : 'Unverified / developer extension (ID ', code, ')');
  const why = document.createElement('p');
  why.textContent = request.verified
    ? 'This is the Plainhand extension from the store.'
    : 'Plainhand does not recognise this extension ID as a published Plainhand extension. That is expected if you installed the extension yourself from a folder or a download. If you did not, click Cancel.';
  const hint = document.createElement('p');
  hint.textContent = 'Only click Connect if you just clicked "Connect to local Plainhand" in the extension.';
  const row = document.createElement('div'); row.className = 'action-row';
  const yes = document.createElement('button'); yes.className = 'button primary'; yes.id = 'approve'; yes.textContent = 'Connect';
  const no = document.createElement('button'); no.className = 'button'; no.id = 'deny'; no.textContent = 'Cancel';
  row.append(yes, no);
  box.append(intro, id, why, hint, row);
  const decide = async route => {
    yes.disabled = no.disabled = true;
    try {
      await call(route, { requestId: request.id });
      say(route === '/approve' ? 'Connected. Go back to the job page and open the Plainhand extension. You can close this tab.' : 'Cancelled. The extension was not connected.', 'connect-done');
    } catch (error) { say(error.message); }
  };
  yes.onclick = () => decide('/approve');
  no.onclick = () => decide('/deny');
  yes.focus();
}

(async () => {
  if (!requestId) return say('Open the Plainhand extension and click "Connect to local Plainhand" to start.');
  try {
    const { request } = await call(`?request=${encodeURIComponent(requestId)}`);
    if (!request) return say('This connection request expired. Click "Connect to local Plainhand" in the extension again.');
    if (request.status === 'approved') return say('Already connected. Go back to the job page and open the Plainhand extension.', 'connect-done');
    if (request.status === 'denied') return say('This request was cancelled. Click "Connect to local Plainhand" in the extension to try again.');
    ask(request);
  } catch (error) { say(error.message); }
})();
