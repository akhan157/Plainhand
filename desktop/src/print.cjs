// HTML to PDF with Electron's own engine, so nobody downloads a second browser. The page
// is the one template: no scripts, no network, nothing written to disk on the way.
const SCHEME = 'plainhand-print';
const LIMIT = 4 * 1024 * 1024;

function createPrinter({ BrowserWindow, session, timeout = 30000 }) {
  let win = null, html = '', queue = Promise.resolve(), partition = null;
  function pageSession() {
    if (partition) return partition;
    partition = session.fromPartition('plainhand-print', { cache: false });
    partition.protocol.handle(SCHEME, () => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } }));
    partition.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith(`${SCHEME}:`) }));
    partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    return partition;
  }
  function page() {
    if (win && !win.isDestroyed() && !win.webContents.isCrashed()) return win;
    win?.destroy();
    win = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { session: pageSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, webgl: false, spellcheck: false, backgroundThrottling: false } });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    return win;
  }
  async function print(input) {
    html = input;
    const target = page();
    await target.loadURL(`${SCHEME}://page/`);
    return target.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true, generateTaggedPDF: true, displayHeaderFooter: false });
  }
  // One at a time: every render uses the same hidden window.
  function render(input) {
    if (typeof input !== 'string' || input.length > LIMIT) return Promise.reject(new Error('This document is too large to render.'));
    const job = queue.then(async () => {
      let timer;
      try { return await Promise.race([print(input), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Rendering took too long.')), timeout); })]); }
      catch (error) { win?.destroy(); win = null; throw error; }
      finally { clearTimeout(timer); html = ''; }
    });
    queue = job.catch(() => {});
    return job;
  }
  return { render, close() { win?.destroy(); win = null; } };
}
module.exports = { createPrinter };
