// The engine, running as plain Node inside Electron's executable. It holds the workspace
// and the loopback server; it asks the shell for the two things only Electron has: a PDF
// and the system keychain.
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = process.env.PLAINHAND_RUNTIME || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const folder = process.env.PLAINHAND_WORKSPACE;
const load = name => import(pathToFileURL(path.join(root, name)).href);
const tell = message => { try { if (process.connected) process.send(message); } catch { /* the shell is gone */ } };

const waiting = new Map();
let next = 0;
function ask(method, params, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { waiting.delete(id); reject(new Error('Plainhand took too long to answer.')); }, timeout);
    waiting.set(id, { resolve, reject, timer }); tell({ type: 'rpc', id, method, params });
  });
}
let app, closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await app?.close();
  process.exit(0);
}
process.on('message', message => {
  if (message?.type === 'stop') close().catch(() => process.exit(1));
  if (message?.type !== 'rpc-reply') return;
  const request = waiting.get(message.id); if (!request) return;
  waiting.delete(message.id); clearTimeout(request.timer);
  if (message.error) request.reject(new Error(message.error)); else request.resolve(message.result);
});
process.on('disconnect', () => close().catch(() => process.exit(1)));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => close().catch(() => process.exit(1)));

try {
  const [{ createApp }, { FileStorage }, { createConnectors }, { STATE_VERSION }] = await Promise.all(['core/app.mjs', 'core/storage.mjs', 'core/ai/connectors.mjs', 'core/workspace.mjs'].map(load));
  await mkdir(folder, { recursive: true });
  const hasExtensionFolder = existsSync(path.join(root, 'extension', 'manifest.json'));
  app = await createApp({
    storage: new FileStorage(folder), appRoot: path.join(root, 'app'), version: process.env.PLAINHAND_VERSION || '0',
    render: async html => Buffer.from(await ask('pdf.render', { html }), 'base64'),
    crypt: { available: () => ask('secret.available'), encrypt: text => ask('secret.encrypt', { text }), decrypt: sealed => ask('secret.decrypt', { sealed }) },
    connectors: createConnectors({ root: path.join(folder, 'connectors') }),
    openUrl: url => tell({ type: 'open', url }),
    openExtensionFolder: hasExtensionFolder ? () => tell({ type: 'open-extension-folder' }) : null,
    onPairing: () => tell({ type: 'attention' }),
    log: error => { if (process.env.PLAINHAND_DEBUG) console.error(error); },
  });
  const ports = process.env.PLAINHAND_PORT === '0' ? [0] : undefined, { origin } = await app.server.listen(ports);
  tell({ type: 'ready', origin, token: app.server.session, stateVersion: STATE_VERSION });
} catch (error) {
  tell({ type: 'failure', message: error?.name === 'UserError' ? error.message : 'The local service could not start.' });
  if (process.env.PLAINHAND_DEBUG) console.error(error);
  setTimeout(() => process.exit(1), 100);
}
