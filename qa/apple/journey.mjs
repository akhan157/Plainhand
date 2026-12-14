// One fictional first visit. WebKit emulation and Safari run the same assertions.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPlainhand } from '../../plainhand-server.mjs';
import { fixtureProviders } from '../../plainhand/test-fixtures.mjs';

export async function journey(browser, mobile, evidence) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-apple-'));
  let app;
  try {
    app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
    await new Promise((resolve, reject) => app.server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + app.server.address().port;
    const checkLayout = async screen => {
      const overflow = await browser.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 1, screen + ' extends past the viewport by ' + overflow + 'px');
      evidence.push(screen);
    };
    await browser.go(base + '/');
    await browser.button('Try one job now');
    // Verify the field order and label used by the native accessibility query.
    assert.equal(await browser.evaluate(() => {
      const first = document.querySelector('[role="dialog"] input[type="text"]');
      return first?.id === 'ft-name' && first.labels[0]?.textContent.trim() === 'Full name' &&
        !first.placeholder;
    }), true, 'Expected the labeled name field first in the dialog');
    await browser.fill('#ft-name', 'Alex Example');
    assert.equal(await browser.value('#ft-name'), 'Alex Example', 'Name entry failed before reload');
    await checkLayout('First job dialog');
    await browser.reload('draft');
    await browser.button('Try one job now');
    assert.equal(await browser.value('#ft-name'), 'Alex Example', 'Entered name was lost after reload');
    evidence.push('Draft after reload');
    await browser.button('Close dialog');
    await browser.go(base + '/#workspace');
    await browser.visible('#extension-title');
    await checkLayout('Workspace');
    if (mobile) {
      // A fragment-only navigation left SafariDriver unable to deliver
      // touches after scrolling. Also check a direct load of this route.
      await reloadWorkspace(browser);
      await checkLayout('Workspace after reload');
      await browser.button('Add to iPhone Home Screen');
      await browser.visible('[role="dialog"] .install-steps');
      assert.equal(await browser.evaluate(() => document.querySelectorAll('.install-steps li').length), 3);
      await checkLayout('Home Screen instructions');
      await browser.button('Done');
      await browser.hidden('[role="dialog"]');
      evidence.push('Guide dismissed');
    }
    assert.equal((await app.workspace.load()).jobs.length, 0);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
}

export async function reloadWorkspace(browser) {
  await browser.reload('workspace');
  await browser.visible('#extension-title');
  assert.equal(await browser.evaluate(() => location.hash), '#workspace');
}
