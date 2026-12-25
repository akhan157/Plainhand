// Puts the engine together. Everything that touches the outside world is passed in, so
// the desktop app, the tests and the smoke check run the same engine.
import { Workspace } from './workspace.mjs';
import { createSecretStore } from './ai/secrets.mjs';
import { createGateway } from './ai/gateway.mjs';
import { createChatgptLogin } from './ai/chatgpt-login.mjs';
import { createPairing } from './server/pairing.mjs';
import { createServer } from './server/http.mjs';
import { createService } from './service.mjs';
import { readText } from './documents/read-file.mjs';

// storage: core/storage.mjs. render: html -> PDF bytes. crypt: the system keychain.
export async function createApp({ storage, render, crypt = null, appRoot, version, fetchImpl = globalThis.fetch, connectors = null, chatgpt, openUrl, openExtensionFolder = null, discoverOptions, lookupOptions, onChange, onPairing, log, gateway }) {
  const workspace = await new Workspace(storage).open();
  const secrets = createSecretStore({ storage, crypt });
  const login = chatgpt === undefined ? createChatgptLogin({ secrets, fetchImpl }) : chatgpt;
  const ai = gateway?.({ workspace, secrets }) || createGateway({ workspace, secrets, fetchImpl, chatgpt: login, connectors });
  const pairing = createPairing({ workspace, onRequest: onPairing });
  let server = null;
  const service = createService({ workspace, storage, render, gateway: ai, secrets, chatgpt: login, connectors, pairing, openUrl, openExtensionFolder, getPort: () => server?.port?.() || null, discoverOptions, lookupOptions, readText, log });
  server = createServer({ service, workspace, storage, pairing, appRoot, version, log, onChange });
  return { workspace, service, server, pairing, secrets, gateway: ai, async close() { service.close(); await service.settled().catch(() => {}); await server.close(); } };
}
