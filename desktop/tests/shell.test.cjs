// The two services the shell gives the engine, and the channel they travel over.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { startServer } = require('../src/lifecycle.cjs');
const { createKeychain } = require('../src/keychain.cjs');
const { createPrinter } = require('../src/print.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('the engine can ask only for the services it was given, and hears failures in words', async () => {
  const child = Object.assign(new EventEmitter(), { connected: true, sent: [], send(m) { this.sent.push(m); } }), other = [];
  const service = startServer({ executable: '', entry: '', spawnImpl: () => child, handlers: { ok: async ({ n }) => n + 1, bad: async () => { throw new Error('No keyring.'); } }, onMessage: m => other.push(m.type) }); service.ready.catch(() => {});
  for (const [id, method] of [[1, 'ok'], [2, 'bad'], [3, 'shell.exec'], [4, 'constructor']]) child.emit('message', { type: 'rpc', id, method, params: { n: 1 } });
  child.emit('message', { type: 'attention' }); await tick(); await tick();
  assert.deepEqual(child.sent.sort((a, b) => a.id - b.id), [{ type: 'rpc-reply', id: 1, result: 2 }, { type: 'rpc-reply', id: 2, error: 'No keyring.' }, { type: 'rpc-reply', id: 3, error: 'Unknown request.' }, { type: 'rpc-reply', id: 4, error: 'Unknown request.' }]); assert.deepEqual(other, ['attention']);
  // Gone before the answer was ready: nothing to send, nothing thrown.
  child.connected = false; child.emit('message', { type: 'rpc', id: 5, method: 'ok', params: { n: 1 } }); await tick(); assert.equal(child.sent.length, 4); child.emit('exit', 0);
});
test('a Linux computer without a keyring counts as having no keychain', async () => {
  const safeStorage = backend => ({ getSelectedStorageBackend: () => backend, isEncryptionAvailable: () => true, encryptStringAsync: async t => Buffer.from(`x${t}`), decryptStringAsync: async b => ({ result: b.toString().slice(1), shouldReEncrypt: false }) });
  for (const backend of ['basic_text', 'unknown']) { const k = createKeychain({ safeStorage: safeStorage(backend), platform: 'linux' }); assert.equal(await k.available(), false); await assert.rejects(k.encrypt('key'), /not available/); await assert.rejects(k.decrypt('a2V5'), /not available/); }
  const k = createKeychain({ safeStorage: safeStorage('gnome_libsecret'), platform: 'linux' }), sealed = await k.encrypt('key'); assert.notEqual(sealed, 'key'); assert.equal(await k.decrypt(sealed), 'key');
});
test('printing: one at a time, no scripts, no network, and a stuck page is thrown away', async () => {
  const windows = [], handlers = {}, partition = { protocol: { handle: (scheme, fn) => { handlers.serve = fn; handlers.scheme = scheme; } }, webRequest: { onBeforeRequest: fn => { handlers.request = fn; } }, setPermissionRequestHandler: fn => { handlers.permission = fn; } }; let busy = 0, most = 0, hang = false;
  class BrowserWindow { constructor(options) { this.options = options; windows.push(this); this.webContents = { isCrashed: () => false, setWindowOpenHandler() {}, loadURL: async () => { if (hang) await new Promise(() => {}); }, printToPDF: async () => { most = Math.max(most, ++busy); const text = await (await handlers.serve()).text(); await tick(); busy--; return Buffer.from(text); } }; } loadURL(u) { return this.webContents.loadURL(u); } isDestroyed() { return Boolean(this.gone); } destroy() { this.gone = true; } }
  const printer = createPrinter({ BrowserWindow, session: { fromPartition: () => partition }, timeout: 40 }), out = await Promise.all(['a', 'b', 'c'].map(x => printer.render(x)));
  assert.deepEqual(out.map(String), ['a', 'b', 'c']); assert.equal(most, 1); assert.equal(windows.length, 1); const prefs = windows[0].options.webPreferences; assert.equal(prefs.javascript, false); assert.equal(prefs.sandbox, true);
  const blocked = url => { let r; handlers.request({ url }, x => { r = x.cancel; }); return r; }; assert.equal(blocked('https://a.example/x.css'), true); assert.equal(blocked('file:///etc/passwd'), true); assert.equal(blocked(`${handlers.scheme}://page/`), false); assert.match((await handlers.serve()).headers.get('content-security-policy'), /default-src 'none'/);
  hang = true; await assert.rejects(printer.render('d'), /too long/); hang = false; assert.equal(String(await printer.render('e')), 'e'); assert.equal(windows.length, 2); await assert.rejects(printer.render('x'.repeat(5 * 1024 * 1024)), /too large/);
});
