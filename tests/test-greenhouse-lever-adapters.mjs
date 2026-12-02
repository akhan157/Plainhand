#!/usr/bin/env node

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import greenhouse, { isGreenhouseUrl } from '../adapters/greenhouse.mjs';
import lever, { isLeverUrl } from '../adapters/lever.mjs';

assert.equal(isGreenhouseUrl('https://boards.greenhouse.io/acme/jobs/123'), true);
assert.equal(isGreenhouseUrl('https://job-boards.eu.greenhouse.io/acme/jobs/123'), true);
assert.equal(isGreenhouseUrl('https://example.com/jobs/123'), false);
assert.equal(isLeverUrl('https://jobs.lever.co/acme/123/apply'), true);
assert.equal(isLeverUrl('https://jobs.eu.lever.co/acme/123/apply'), true);
assert.equal(isLeverUrl('https://api.lever.co/v0/postings/acme'), false);
assert.equal(greenhouse.matches({ url: 'https://boards.greenhouse.io/acme/jobs/123' }), true);
assert.equal(lever.matches({ url: 'https://jobs.lever.co/acme/123/apply' }), true);

const tempDir = mkdtempSync(join(tmpdir(), 'career-ops-portal-adapter-'));
const resumePath = join(tempDir, 'tailored-resume.pdf');
writeFileSync(resumePath, '%PDF-1.4 adapter fixture');
const GREENHOUSE_URL = 'https://boards.greenhouse.io/acme/jobs/123';
const LEVER_URL = 'https://jobs.lever.co/acme/123/apply';
const OFF_HOST_URL = 'https://evil.example/apply';
const FORM = `<!doctype html>
    <form>
      <label for="given">Given name</label><input id="given" name="first_name" required>
      <label for="email">Email address</label><input id="email" name="email" type="email" required>
      <label for="cv">Resume / CV</label><input id="cv" name="resume" type="file" required>
      <button type="button" id="save" onclick="window.saved = true">Save &amp; Continue</button>
      <button type="button" id="next" onclick="window.next = true">Continue</button>
      <button type="submit" id="submit">Submit application</button>
    </form>`;

// Serve each synthetic page at its real hostname so the adapters see the live
// page URL; everything else is refused.
async function servePages(page, pages) {
  await page.route('**/*', (route) => {
    const body = pages[route.request().url()];
    return body ? route.fulfill({ contentType: 'text/html', body }) : route.abort();
  });
}

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await servePages(page, { [GREENHOUSE_URL]: FORM, [LEVER_URL]: FORM });
  await page.goto(GREENHOUSE_URL);

  const context = {
    page,
    url: GREENHOUSE_URL,
    profile: { candidate: { first_name: 'Ada', email: 'ada@example.test' } },
    artifacts: { resumePath },
  };
  const inspected = await greenhouse.inspect(context);
  assert.equal(inspected.status, 'ready');
  assert.match(inspected.blockers[0], /final submission control/);

  const filled = await greenhouse.fill(context);
  assert.equal(await page.locator('#given').inputValue(), 'Ada');
  assert.equal(await page.locator('#email').inputValue(), 'ada@example.test');
  assert.equal(await page.locator('#cv').evaluate((input) => input.files[0].name), 'tailored-resume.pdf');
  assert.equal(filled.status, 'filled');
  assert.match(filled.blockers.join(' '), /final submission control/);

  const draft = await greenhouse.saveDraft(context);
  assert.equal(draft.status, 'saved_draft');
  assert.match(draft.blockers.join(' '), /final submission control/);
  assert.equal(await page.evaluate(() => window.saved), true);

  // Each adapter acts only inside its own family, judged by the live page URL: a
  // Lever page is refused by Greenhouse even when the caller claims otherwise.
  await page.goto(LEVER_URL);
  await page.locator('#submit').evaluate((element) => element.remove());
  await page.locator('#save').evaluate((element) => element.remove());
  assert.equal((await greenhouse.continue({ ...context, url: GREENHOUSE_URL })).status, 'unsupported');
  assert.notEqual(await page.evaluate(() => window.next === true), true, "Greenhouse must not click Lever's Continue");
  const continued = await lever.continue({ ...context, url: LEVER_URL });
  assert.equal(continued.status, 'ready');
  assert.equal(await page.evaluate(() => window.next), true);

  // Mid-fill navigation off the ATS host: the stale context.url must not authorize
  // any further fill, save, or click on the page it landed on.
  for (const [adapter, adapterUrl] of [[greenhouse, GREENHOUSE_URL], [lever, LEVER_URL]]) {
    const tab = await browser.newPage();
    await servePages(tab, {
      [adapterUrl]: `<!doctype html><form>
        <label for="given">Given name</label><input id="given" name="first_name" oninput="location.href = '${OFF_HOST_URL}'">
        <label for="email">Email address</label><input id="email" name="email" type="email">
        <button type="button" id="save" onclick="window.saved = true">Save draft</button>
      </form>`,
      [OFF_HOST_URL]: `<!doctype html><form>
        <label for="given">Given name</label><input id="given" name="first_name">
        <label for="email">Email address</label><input id="email" name="email" type="email">
        <button type="button" id="save" onclick="window.saved = true">Save draft</button>
        <button type="button" id="next" onclick="window.next = true">Continue</button>
      </form>`,
    });
    await tab.goto(adapterUrl);
    const staleContext = { ...context, page: tab, url: adapterUrl, roleUrl: adapterUrl };
    await adapter.fill(staleContext);
    await tab.waitForURL(OFF_HOST_URL);
    for (const action of ['fill', 'saveDraft', 'continue']) {
      const result = await adapter[action](staleContext);
      assert.equal(result.status, 'unsupported', `${adapter.id}.${action} after off-host navigation`);
      assert.equal(result.url, OFF_HOST_URL);
    }
    assert.equal(await tab.locator('#given').inputValue(), '', `${adapter.id} filled the off-host page`);
    assert.equal(await tab.locator('#email').inputValue(), '', `${adapter.id} filled the off-host page`);
    assert.equal(await tab.evaluate(() => window.saved === true || window.next === true), false, `${adapter.id} clicked on the off-host page`);
    await tab.close();
  }

  console.log('portal adapter contract: passed');
} finally {
  await browser.close();
  rmSync(tempDir, { recursive: true, force: true });
}
