const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('desktop main.cjs enforces Electron security boundaries and has zero Playwright/CAPTCHA code', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '../src/main.cjs'), 'utf8');
  assert.match(mainSrc, /contextIsolation:\s*true/);
  assert.match(mainSrc, /sandbox:\s*true/);
  assert.match(mainSrc, /nodeIntegration:\s*false/);
  assert.match(mainSrc, /printHtmlToPdf/);
  assert.match(mainSrc, /createKeychainBridge/);
  assert.equal(/playwright/i.test(mainSrc), false);
  assert.equal(/no-sandbox/i.test(mainSrc), false);
  assert.equal(/resolveChallenge|captcha/i.test(mainSrc), false);
});

test('desktop pdf-renderer.cjs uses native webContents.printToPDF with isolated sandboxed window', () => {
  const pdfSrc = fs.readFileSync(path.join(__dirname, '../src/pdf-renderer.cjs'), 'utf8');
  assert.match(pdfSrc, /webContents\.printToPDF/);
  assert.match(pdfSrc, /sandbox:\s*true/);
  assert.match(pdfSrc, /javascript:\s*false/);
});

test('desktop keychain.cjs wraps Electron safeStorage cleanly', () => {
  const kcSrc = fs.readFileSync(path.join(__dirname, '../src/keychain.cjs'), 'utf8');
  assert.match(kcSrc, /safeStorage\.isEncryptionAvailable/);
  assert.match(kcSrc, /safeStorage\.encryptString/);
  assert.match(kcSrc, /safeStorage\.decryptString/);
});
