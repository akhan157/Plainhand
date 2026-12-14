// Settings → Browser extension: which browsers' Plainhand extension may use this
// Plainhand, and a way to disconnect them. Connecting starts from the extension itself
// ("Connect to local Plainhand"), which opens a one-click approval page.
import { html, useEffect, useState, store, api, toast, ago } from './core.mjs';
import { ActionButton, Card, Empty } from './components.mjs';

export const CHROME_WEB_STORE_URL = 'https://chromewebstore.google.com/detail/plainhand/kafecnhjgmknlkcjebangjmbldhokpab';

export function ExtensionCard() {
  const [clients, setClients] = useState(null);
  const load = () => api('extension-pairing').then(r => setClients(r.clients)).catch(() => setClients([]));
  useEffect(() => { if (!store.demo) load(); }, []);
  if (store.demo || store.state?.cloud) return null;
  const revoke = async body => {
    const result = await api('extension-pairing/revoke', body);
    setClients(result.clients);
    toast(body.all ? 'Every browser was disconnected.' : 'That browser was disconnected.');
  };
  return html`<${Card} title="Browser extension" icon="plug" id="extension-title" subtitle="The Plainhand extension for Chrome and Edge saves jobs, fills application pages with your approved answers, and records what you submitted. It never submits for you.">
    <p class="muted-text">Install from the <a href=${CHROME_WEB_STORE_URL} target="_blank" rel="noreferrer">Chrome Web Store</a>, then open the extension on any page and click <strong>Connect to local Plainhand</strong>, then click <strong>Connect</strong> on the page that opens. Plainhand must be running.</p>
    <p>Using Firefox, Safari or an older extension? You can use Plainhand’s built-in browser without an extension. Open your approved job, choose <strong>Apply</strong>, then <strong>Autofill to final review</strong>.</p>
    <p class="muted-text">Your browser updates the store extension separately from Plainhand. Testing a build? See the <a href="https://github.com/akhan157/Plainhand/blob/main/docs/store/browser-previews.md" target="_blank" rel="noreferrer">browser preview guide</a>.</p>
    ${clients === null ? null : clients.length ? html`<ul class="record-list">${clients.map(client => html`<li key=${client.id}><div class="record-main"><strong>${client.browser}</strong><p>Extension ${client.extensionId}</p><small>Connected ${ago(client.createdAt)}${client.lastUsedAt ? ` · last used ${ago(client.lastUsedAt)}` : ''}</small></div>
        <div class="row-actions"><${ActionButton} class="ghost small" icon="trash" onClick=${() => revoke({ clientId: client.id })}>Disconnect</${ActionButton}></div></li>`)}</ul>
      ${clients.length > 1 ? html`<div class="action-row"><${ActionButton} class="ghost small" onClick=${() => revoke({ all: true })}>Disconnect all</${ActionButton}></div>` : null}`
    : html`<${Empty} compact>No browser is connected.</${Empty}>`}
  </${Card}>`;
}
