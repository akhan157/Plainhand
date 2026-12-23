const { BrowserWindow } = require('electron');

/**
 * Native Electron PDF engine using built-in Chromium webContents.printToPDF().
 * Eliminates the 200 MB Playwright Chromium download and Linux library failures!
 */
async function printHtmlToPdf(html, { page = 'letter', margins = null } = {}) {
  const win = new BrowserWindow({
    show: false,
    width: 816,
    height: 1056,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
    },
  });
  try {
    const encoded = 'data:text/html;charset=utf-8,' + encodeURIComponent(String(html || ''));
    await win.loadURL(encoded);
    const pdfBuffer = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      pageSize: page === 'a4' ? 'A4' : 'Letter',
      ...(margins ? { margins: { marginType: 'custom', top: margins.top, bottom: margins.bottom, left: margins.left, right: margins.right } } : {}),
    });
    return pdfBuffer;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

module.exports = { printHtmlToPdf };
