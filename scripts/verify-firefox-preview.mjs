// Stock Firefox WebDriver BiDi, in a disposable profile. No personal browser data.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { seedReviewDemo } from './extension-review-demo.mjs';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createPlainhand } from '../plainhand-server.mjs';
import { fixtureProviders } from '../plainhand/test-fixtures.mjs';

const temp = await mkdtemp(path.join(tmpdir(), 'plainhand-firefox-'));

const id = 'preview@plainhand.invalid';
const app = await createPlainhand({ root: path.join(temp, 'workspace'), providers: fixtureProviders, startFeatures: false });
let browser, socket;
let posts = 0;
const site = createServer((req, res) => {
  if (req.method !== 'GET') posts++;
  res.setHeader('Content-Type', 'text/html');
  res.end(`<form method="post" onsubmit="window.sent=true;return false">
    <label>Customer name: <input name="custname"></label>
    <label>Email <input type="email" name="email"></label>
    <label>Resume <input type="file" name="resume"></label>
    <label>Social Security Number <input name="ssn"></label>
    <button>Submit</button></form>`);
});
try {
  const { version } = JSON.parse(await readFile('extension/manifest.json'));
  execFileSync(process.execPath, ['scripts/package-extension.mjs', '--preview', '--firefox', '--out', temp]);
  const zip = path.join(temp, `plainhand-firefox-preview-${version}.zip`);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const formUrl = 'http://127.0.0.1:' + site.address().port + '/jobs/123';
  await seedReviewDemo(app.workspace);
  const profile = await mkdtemp(path.join(temp, 'profile-'));
  const prefs = {
    'browser.shell.checkDefaultBrowser': false, 'browser.startup.page': 0, 'datareporting.policy.dataSubmissionEnabled': false };
  await writeFile(path.join(profile, 'user.js'), Object.entries(prefs).map(([k,v]) => `user_pref("${k}", ${JSON.stringify(v)});`).join('\n'));
  browser = spawn(process.env.FIREFOX_BIN || 'firefox', ['-headless', '-no-remote', '-profile', profile, '--remote-debugging-port', '0'], { env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Firefox BiDi startup timed out')), 20000);
    browser.on('error', reject);
    browser.stderr.on('data', chunk => {
      const match = String(chunk).match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  socket = new WebSocket(endpoint + '/session');
  await once(socket, 'open', { signal: AbortSignal.timeout(10000) });
  let sequence = 0;
  async function call(method, params = {}) {
    const id = ++sequence;
    socket.send(JSON.stringify({ id, method, params }));
    const signal = AbortSignal.timeout(15000);
    while (true) {
      const [event] = await once(socket, 'message', { signal });
      const reply = JSON.parse(event.data);
      if (reply.id !== id) continue;
      if (reply.error) throw new Error(method + ' ' + reply.message);
      return reply.result;
    }
  }
  const session = await call('session.new', { capabilities: {} });
  console.log('Firefox', session.capabilities.browserVersion);
  const installed = await call('webExtension.install', { extensionData: { type: 'path', path: zip } });
  assert.equal(installed.extension, id);
  const tabs = async () => (await call('browsingContext.getTree')).contexts;
  let popup;
  async function evaluate(context, expression) {
    const reply = await call('script.evaluate', { target: { context }, expression, awaitPromise: true });
    if (reply.type === 'exception') throw new Error(reply.exceptionDetails.text);
    return reply.result.value;
  }
  async function until(label, check) {
    for (let n = 0; n < 80; n++) {
      const result = await check();
      if (result) return result;
      await delay(150);
    }
    if (!popup) throw new Error(label);
    throw new Error(label + ': ' + await evaluate(popup, 'document.body.innerText'));
  }
  popup = (await until('Setup tab', async () => (await tabs()).find(t => /^moz-extension:\/\/[^/]+\/popup\/popup.html$/.test(t.url)))).context;
  await until('Signed out', () => evaluate(popup, "!!document.querySelector('#connect-local')"));
  await evaluate(popup, `document.querySelector('#local').value = '${base}'; document.querySelector('#connect-local').click()`);
  const approval = await until('Approval page', async () => (await tabs()).find(t => t.url.startsWith(base + '/extension-connect?')));
  await until('Connect button', () => evaluate(approval.context, "[...document.querySelectorAll('button')].some(b => b.innerText === 'Connect' && !b.disabled)"));
  await evaluate(approval.context, "[...document.querySelectorAll('button')].find(b => b.innerText === 'Connect').click()");
  await until('Paired', () => evaluate(popup, "!!document.querySelector('#account')"));
  const clients = async () => JSON.parse(await readFile(path.join(temp, 'workspace/data/plainhand/extension-pairing.json'), 'utf8')).clients;
  assert.equal((await clients()).length, 1);
  assert.equal((await clients())[0].origin, 'moz-extension://' + new URL((await tabs()).find(t => t.context === popup).url).host);
  // A different site must get nothing, even with a real approved packet and
  // an existing host grant. This intentionally exercises the refusal path.
  await call('browsingContext.navigate', { context: approval.context, url: formUrl, wait: 'complete' });
  await call('browsingContext.activate', { context: approval.context });
  await evaluate(popup, "document.querySelector('[data-action=fill-page]').click()");
  const result = await until('Fill result', () => evaluate(popup, "document.querySelector('.ok,.error')?.textContent"));
  assert.match(result, /not one of your saved roles/);
  const read = expression => evaluate(approval.context, expression);
  assert.equal(await read('document.forms[0].email.value'), '');
  assert.equal(await read('document.forms[0].resume.files.length'), 0);
  assert.equal(await read('document.forms[0].ssn.value'), '');
  assert.equal(await read('!!window.sent'), false);
  assert.equal(posts, 0);
  await evaluate(popup, "document.querySelector('#account').click()");
  await until('Disconnect button', () => evaluate(popup, "!!document.querySelector('#signout')"));
  await evaluate(popup, "document.querySelector('#signout').click()");
  await until('Disconnected', () => evaluate(popup, "!!document.querySelector('#connect-local')"));
  assert.equal((await clients()).length, 0);
  console.log('Temporary install, local approval, pairing, wrong-site refusal and disconnect passed.');
} finally {
  socket?.close();
  if (browser?.pid && browser.exitCode === null) {
    const exited = once(browser, 'exit');
    browser.kill();
    await exited;
  }
  site.close();
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
