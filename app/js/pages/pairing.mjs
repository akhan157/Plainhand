import { html } from '../../vendor/preact-htm.mjs';
import { call, useLive } from '../api.mjs';
import { Button, Dialog, notify } from '../ui.mjs';

// Shown wherever you are in the app: a browser is asking, and only you can say yes.
export function PairingRequest({ waiting }) {
  const { data, reload } = useLive('browsers', {}, [waiting]), request = data?.requests[0];
  if (!request) return null;
  const decide = allow => async () => { await call('browsers.decide', { requestId: request.id, allow }); await reload(); if (allow) notify('Connected. Go back to your browser.'); };
  return html`<${Dialog} title=${`Connect ${request.browser}?`} onClose=${decide(false)}><p>The Plainhand extension is asking to connect. Check that it shows this number:</p><p class="code">${request.code.slice(0, 3)} ${request.code.slice(3)}</p>
    ${request.official ? html`<p class="muted">It can fill forms with applications you approved. It cannot approve or submit anything.</p>` : html`<div class="notice bad"><p>This is not the published Plainhand extension. Connect it only if you installed it yourself.</p></div>`}
    <footer><${Button} onClick=${decide(false)}>Do not connect</${Button}><${Button} kind="primary" onClick=${decide(true)}>The numbers match</${Button}></footer></${Dialog}>`;
}
