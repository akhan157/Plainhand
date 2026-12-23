// A stand-in for the parts of chrome.* the extension uses, and the real app behind it.
import { randomUUID } from 'node:crypto';

export const EXTENSION_ID = 'kafecnhjgmknlkcjebangjmbldhokpab', APP_PORT = 3212;
const POPUP = { id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}/popup/popup.html` };
function area(changed) {
  const data = {};
  return { data, get: async keys => Object.fromEntries([].concat(keys).map(k => [k, data[k]])), set: async values => { const changes = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { oldValue: data[k], newValue: v }])); Object.assign(data, values); changed(changes); } };
}
// The app "listens" on 3212 as the browser sees it: every other port is empty, so nothing
// here ever reaches a Plainhand that is really running on this computer.
export function appFetch(t, { port, on = true } = {}) {
  const state = { on, port: APP_PORT, calls: [] }, real = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(url); state.calls.push(`${options.method || 'GET'} ${u.port} ${u.pathname}`);
    if (!state.on || Number(u.port) !== state.port) throw new TypeError('Failed to fetch');
    return real(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { ...options, headers: { ...options.headers, origin: `chrome-extension://${EXTENSION_ID}` } });
  };
  return state;
}
export async function loadExtension({ tab, executeScript, granted = () => true }) {
  let listener = null;
  const badge = [], local = area(() => {}), session = area(() => {});
  globalThis.chrome = {
    storage: { local, session, onChanged: { addListener() {} } },
    runtime: { id: EXTENSION_ID, getURL: path => `chrome-extension://${EXTENSION_ID}${path}`, onMessage: { addListener: fn => { listener = fn; } } },
    action: { setBadgeText: ({ text }) => badge.push(text), setBadgeBackgroundColor() {} },
    tabs: { query: async () => [tab] }, permissions: { contains: async ({ origins }) => origins.every(granted) }, scripting: { executeScript },
  };
  await import(`../../extension/background/service-worker.js?copy=${randomUUID()}`);
  const send = (type, sender = POPUP) => new Promise(resolve => listener({ type }, sender, resolve));
  return { send, badge, local: local.data, session: session.data };
}
export async function connect(extension, app) {
  const out = await extension.send('connect');
  if (!out.ok) throw new Error(out.error);
  const [request] = (await app.run('browsers')).requests;
  await app.run('browsers.decide', { requestId: request.id, allow: true });
  for (let i = 0; i < 100 && !extension.local.token; i++) await new Promise(r => setTimeout(r, 50));
  return { code: out.result.code, shown: request.code };
}
