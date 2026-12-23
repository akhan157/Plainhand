// Runs the page helper in real Chromium pages, inside Electron, and prints one JSON line
// per case. No network: every address is answered from this folder.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..'), WORLD = 77;
const SCRIPTS = ['extension/vendor/plainhand-vendor.js', 'extension/content/fill.js'].map(f => fs.readFileSync(path.join(ROOT, f), 'utf8'));
app.setPath('userData', process.env.PLAINHAND_TEST_HOME);
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

const pages = new Map();
async function open(url, html, { extra = {}, inject = true } = {}) {
  const partition = session.fromPartition(`case-${pages.size}-${Math.random()}`), served = { [url.split('#')[0]]: html, ...extra };
  partition.protocol.handle('https', request => { const body = served[request.url.split('#')[0]]; return new Response(body ?? '', { status: body === undefined ? 404 : 200, headers: { 'content-type': 'text/html; charset=utf-8' } }); });
  const window = new BrowserWindow({ show: false, width: 1000, height: 900, webPreferences: { session: partition, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  pages.set(window.id, window);
  if (process.env.PLAINHAND_SHOTS) window.showInactive();
  const wc = window.webContents;
  await window.loadURL(url);
  // A window that was never shown is one pixel wide, and nothing in it counts as visible.
  wc.debugger.attach('1.3');
  await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false });
  const page = {
    wc, url,
    // The extension's own world: it shares the document with the page and nothing else.
    helper: async (method, ...args) => { const out = await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `(async () => { try { return JSON.stringify({ value: await __plainhand.${method}(...${JSON.stringify(args)}) }); } catch (e) { return JSON.stringify({ error: String(e) }); } })()` }]); const { value, error } = JSON.parse(out); if (error) throw new Error(error); return value; },
    page: code => wc.executeJavaScript(`(() => { ${code} })()`),
    close: () => window.destroy(),
  };
  if (inject) for (const code of SCRIPTS) await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `${code};0` }]);
  return page;
}
// The extension folder itself, read by Chromium's own loader.
async function load() {
  const warnings = [], heard = w => warnings.push(`${w.name}: ${w.message}`), own = session.fromPartition('persist:extension');
  process.on('warning', heard);
  const extension = await own.extensions.loadExtension(path.join(ROOT, 'extension')), window = new BrowserWindow({ show: false, webPreferences: { session: own } });
  window.webContents.on('console-message', event => { if (['warning', 'error'].includes(event.level)) warnings.push(event.message); });
  await window.loadURL(new URL(extension.manifest.options_ui.page, extension.url).href);
  let text = ''; for (let i = 0; i < 40 && !/Connect/.test(text); i++) { await new Promise(r => setTimeout(r, 100)); text = await window.webContents.executeJavaScript('document.body.innerText'); }
  const running = Object.values(own.serviceWorkers.getAllRunning()).map(w => w.scriptUrl);
  process.off('warning', heard); window.destroy();
  return { manifest: extension.manifest, warnings, text, running };
}
app.whenReady().then(async () => {
  const { cases } = await import('./page-cases.mjs');
  const only = process.env.PLAINHAND_TEST_ONLY;
  await Promise.all(Object.entries(cases).filter(([name]) => !only || name.includes(only)).map(async ([name, run]) => {
    let timer; const result = { name, ok: true };
    try { await Promise.race([run({ open, load, root: ROOT, scripts: SCRIPTS }), new Promise((_, no) => { timer = setTimeout(() => no(new Error('took more than 8 seconds')), 8000); })]); } catch (error) { result.ok = false; result.error = String(error?.stack || error); } finally { clearTimeout(timer); }
    process.stdout.write(`CASE ${JSON.stringify(result)}\n`);
  }));
  app.exit(0);
}).catch(error => { process.stderr.write(String(error?.stack || error)); app.exit(1); });
