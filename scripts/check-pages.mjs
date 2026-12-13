// Test the actual Pages artifact at its repository subpath, entirely offline.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';

const site = path.resolve(process.argv[2] || '_site');
const base = 'https://akhan157.github.io/Plainhand/';
const browser = await chromium.launch();
try {
  for (const width of [1280, 360]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      const filename = path.resolve(site, decodeURIComponent(url.pathname.slice('/Plainhand/'.length)) || 'index.html');
      if (url.href.startsWith(base) && filename.startsWith(site + path.sep)) {
        try { await route.fulfill({ path: filename }); return; } catch { /* report missing resource below */ }
      }
      errors.push(url.href);
      await route.abort();
    });
    await page.goto(base);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    assert.deepEqual(errors, [], 'Pages startup errors or missing resources');
    assert.equal(await page.locator('html[data-static-site="true"]').count(), 1);
    assert.equal(await page.locator('link[rel="manifest"], a[href^="/"]:visible').count(), 0, 'No hosted app routes on Pages');
    await page.locator('a[href="#install"]:visible').first().click({ timeout: 5000 });
    await page.locator('#install').waitFor({ timeout: 5000 });
    assert.match(await page.locator('#cmd-unix').textContent(), /Plainhand\/main\/install\.sh/);
    assert.match(await page.locator('#cmd-win').textContent(), /Plainhand\/main\/install\.ps1/);
    assert.deepEqual(errors, []);
    await page.close();
    console.log('Pages install path passed at ' + width + 'px');
  }
} finally { await browser.close(); }
