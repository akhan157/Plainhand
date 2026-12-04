// End-to-end check of the Android app on an emulator (or a USB device in developer mode).
//
//   node mobile/tests/e2e-emulator.mjs            build a debug APK, install, run
//   node mobile/tests/e2e-emulator.mjs --no-build reuse the last debug APK
//
// Needs adb on PATH or ANDROID_HOME, one booted device, and JAVA_HOME for the build.
// A local fixture server stands in for both the hosted site and the employer:
// the debug APK's capacitor.config.json points at http://10.0.2.2:PORT (the
// emulator's host loopback; debug builds allow cleartext to that host only).
//
// Checks, on the real native plugin and the device's WebView:
//   1. ApplicationBrowser.open shows the employer form over the app.
//   2. The native Fill button sends fillRequested to the app page.
//   3. The real fill flow (native-fill-flow.mjs) reads and fills the form through
//      the plugin: text, email, textarea, resume PDF; the legal question is left.
//   4. Nothing is submitted (the fixture records any submit).
//   5. Back closes the overlay and the app page hears "closed".
//   6. Share → Plainhand opens /?share_url=… in the app.
import http from 'node:http';
import net from 'node:net';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const MOBILE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ROOT = path.dirname(MOBILE);
const ANDROID = path.join(MOBILE, 'android');
const APK = path.join(ANDROID, 'app/build/outputs/apk/debug/app-debug.apk');
const PKG = 'org.plainhand.app';
const SDK = process.env.ANDROID_HOME || path.join(os.homedir(), 'Android/Sdk');
const ADB = spawnSync('adb', ['version']).status === 0 ? 'adb' : path.join(SDK, 'platform-tools/adb');
const OUT = path.join(ROOT, 'output/mobile-e2e');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const adb = (...args) => execFileSync(ADB, args, { encoding: 'utf8' }).trim();

const FORM = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Apply · Fixture Robotics</title></head><body style="font-family:sans-serif;padding:16px">
<h1>Test Engineer</h1>
<form id="app" method="post" action="/submitted">
  <p><label for="first">First name</label><br><input id="first" name="first" required></p>
  <p><label for="email">Email</label><br><input id="email" type="email" name="email" required></p>
  <p><label for="why">Why this role?</label><br><textarea id="why" name="why"></textarea></p>
  <p><label for="auth">Are you legally authorized to work in the United States?</label><br>
  <select id="auth" name="auth" required><option value="">Select</option><option>Yes</option><option>No</option></select></p>
  <p><label for="resume">Resume/CV</label><br><input id="resume" type="file" name="resume" required></p>
  <button type="submit">Submit application</button>
</form></body></html>`;

const HOST = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Plainhand E2E host</title></head>
<body style="font-family:sans-serif;padding:16px"><h1>Plainhand E2E host</h1><p id="state">ready</p></body></html>`;

async function fixtureServer() {
  const hits = { submitted: 0 };
  const flow = await readFile(path.join(ROOT, 'plainhand/web/ui/native-fill-flow.mjs'), 'utf8');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/submitted') { hits.submitted++; res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<h1>Submitted</h1>'); }
    if (url.pathname === '/native-fill-flow.mjs') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(flow); }
    if (url.pathname === '/form') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(FORM); }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(HOST);
  });
  await new Promise(resolve => server.listen(0, '0.0.0.0', resolve));
  return { server, hits, port: server.address().port };
}

async function build(port) {
  execFileSync('npm', ['run', 'sync'], { cwd: MOBILE, stdio: 'inherit' });
  const config = path.join(ANDROID, 'app/src/main/assets/capacitor.config.json');
  const json = JSON.parse(await readFile(config, 'utf8'));
  json.server = { url: `http://10.0.2.2:${port}`, cleartext: true };
  json.android = { ...json.android, webContentsDebuggingEnabled: true };
  await writeFile(config, JSON.stringify(json, null, 2));
  execFileSync('./gradlew', ['assembleDebug', '--no-daemon', '-q'], { cwd: ANDROID, stdio: 'inherit' });
}

function nodeBounds(text) {
  adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml');
  const xml = adb('shell', 'cat', '/sdcard/ui.xml');
  const node = [...xml.matchAll(/<node [^>]*>/g)].map(m => m[0]).find(n => n.includes(`text="${text}"`));
  if (!node) return null;
  const [, x1, y1, x2, y2] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node).map(Number);
  return { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
}

async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out waiting for ' + what);
    await sleep(300);
  }
}

let devtoolsPort = null;
const freePort = () => new Promise(resolve => { const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });

// Android WebViews expose a reduced DevTools target (no browser contexts), so this
// talks to each page directly: Runtime.evaluate with awaitPromise and returnByValue.
class Page {
  constructor(info) { this.info = info; this.id = 0; this.waiting = new Map(); }
  url() { return this.info.url; }
  async open() {
    this.ws = new WebSocket(this.info.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = reject; });
    this.ws.onmessage = event => {
      const message = JSON.parse(event.data);
      // Only replies to requests this client sent: an integer id it issued.
      if (!Number.isInteger(message?.id) || !this.waiting.has(message.id)) return;
      const pending = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if (typeof pending === 'function') pending(message);
    };
    return this;
  }
  async evaluate(fn, arg) {
    const id = ++this.id;
    const expression = `(${fn.toString()})(${arg === undefined ? '' : JSON.stringify(arg)})`;
    const reply = new Promise(resolve => this.waiting.set(id, resolve));
    this.ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }));
    const { result, error } = await reply;
    if (error) throw new Error(error.message);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { try { this.ws?.close(); } catch {} }
}

class Devtools {
  constructor(port) { this.port = port; this.open = new Map(); }
  async pages() {
    const list = await (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json();
    const pages = [];
    for (const info of list.filter(item => item.type === 'page' && item.webSocketDebuggerUrl)) {
      let page = this.open.get(info.id);
      if (!page) { page = await new Page(info).open(); this.open.set(info.id, page); }
      page.info = info;
      pages.push(page);
    }
    return pages;
  }
  async close() { for (const page of this.open.values()) page.close(); }
}

async function connect() {
  const pid = await until(async () => adb('shell', 'pidof', PKG) || null, 'the app process');
  devtoolsPort = await freePort();
  adb('forward', `tcp:${devtoolsPort}`, `localabstract:webview_devtools_remote_${pid}`);
  const devtools = new Devtools(devtoolsPort);
  await until(() => devtools.pages().then(list => list.length > 0), 'WebView DevTools');
  return devtools;
}

const pages = devtools => devtools.pages();
const screenshot = name => { const png = execFileSync(ADB, ['exec-out', 'screencap', '-p']); return writeFile(path.join(OUT, name), png); };

async function main() {
  await mkdir(OUT, { recursive: true });
  assert.match(adb('devices'), /\tdevice\b/, 'connect one booted emulator or device');
  const { server, hits, port } = await fixtureServer();
  const base = `http://10.0.2.2:${port}`;
  let browser;
  try {
    if (!process.argv.includes('--no-build')) await build(port);
    adb('install', '-r', APK);
    adb('shell', 'am', 'force-stop', PKG);
    adb('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`);
    browser = await connect();
    const host = await until(async () => (await pages(browser)).find(p => p.url().startsWith(base + '/')), 'the app page');
    await until(() => host.evaluate(() => !!window.Capacitor?.isPluginAvailable?.('ApplicationBrowser')), 'the ApplicationBrowser plugin');
    console.log('ok - the app page has the ApplicationBrowser plugin');
    const update = await host.evaluate(async () => {
      const updater = window.Capacitor.Plugins.AndroidUpdates;
      const status = await updater.check();
      const refusesRelease = await updater.openRelease().then(() => false, () => true);
      return { ...status, refusesRelease };
    });
    assert.deepEqual(update, { installedVersion: '1.0.0', status: 'debug', refusesRelease: true });
    console.log('ok - the debug app reports its version and will not offer incompatible release updates');


    // 1. Open the employer form over the app.
    await host.evaluate(async url => {
      const plugin = window.Capacitor.Plugins.ApplicationBrowser;
      window.__events = [];
      for (const name of ['fillRequested', 'closed', 'pageLoaded']) await plugin.addListener(name, data => window.__events.push([name, data?.url || '']));
      await plugin.open({ url, title: 'Fixture Robotics · Test Engineer' });
    }, base + '/form');
    await until(() => host.evaluate(() => window.__events.some(e => e[0] === 'pageLoaded' && e[1].endsWith('/form'))), 'the form to load');
    await sleep(500);
    await screenshot('1-opened.png');
    console.log('ok 1 - the employer form opens over the app');

    // 2. The native Fill button reaches the app page.
    const fill = await until(async () => nodeBounds('Fill'), 'the Fill button');
    adb('shell', 'input', 'tap', String(fill.x), String(fill.y));
    await until(() => host.evaluate(() => window.__events.some(e => e[0] === 'fillRequested')), 'fillRequested');
    console.log('ok 2 - tapping Fill sends fillRequested to the app page');

    // 3. The real fill flow, through the plugin, with a fake server.
    const summary = await host.evaluate(async () => {
      const { fillOpenPage } = await import('/native-fill-flow.mjs');
      const browser = window.Capacitor.Plugins.ApplicationBrowser;
      const post = async (pathName, data) => {
        if (pathName === 'app-fill/match') return { match: null };
        const key = label => data.fields.find(f => f.label.startsWith(label)).key;
        return {
          company: 'Fixture Robotics', title: 'Test Engineer', identity: [], files: { resume: true, cover: false },
          answers: { [key('First name')]: 'Sam', [key('Email')]: 'sam@example.com', [key('Why this role')]: 'I build test rigs.', [key('Resume')]: '__resume__' },
          left: [{ key: key('Are you legally'), label: 'Are you legally authorized to work in the United States?', required: true }],
        };
      };
      const file = async () => new Blob(['%PDF-1.4\n% synthetic\n%%EOF\n'], { type: 'application/pdf' });
      return fillOpenPage('job-1', { browser, post, file });
    });
    assert.deepEqual(summary.filled.map(f => f.label).sort(), ['Email', 'First name', 'Resume/CV', 'Why this role?']);
    assert.deepEqual(summary.failed, []);
    assert.equal(summary.left.length, 1);
    const form = await until(async () => (await pages(browser)).find(p => p.url() === base + '/form'), 'the form WebView');
    const dom = await form.evaluate(() => ({
      first: document.getElementById('first').value, email: document.getElementById('email').value, why: document.getElementById('why').value,
      auth: document.getElementById('auth').value, resume: document.getElementById('resume').files[0]?.name || null,
      plugin: typeof window.Capacitor, results: Object.keys(window).filter(k => k.startsWith('__plainhand_result_')),
    }));
    assert.deepEqual(dom, { first: 'Sam', email: 'sam@example.com', why: 'I build test rigs.', auth: '', resume: 'resume.pdf', plugin: 'undefined', results: [] });
    await screenshot('2-filled.png');
    console.log('ok 3 - the fill flow filled 4 fields and the resume through the plugin, and left the legal question');

    // 4. Nothing was submitted.
    await sleep(1000);
    assert.equal(hits.submitted, 0);
    console.log('ok 4 - nothing was submitted; the employer page has no Capacitor bridge');

    // 5. Back closes the overlay.
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await until(() => host.evaluate(() => window.__events.some(e => e[0] === 'closed')), 'closed');
    assert.equal(nodeBounds('Fill'), null, 'the overlay is gone');
    console.log('ok 5 - Back closes the application browser and the app hears it');

    // 6. Share → Plainhand.
    adb('shell', 'am', 'start', '-a', 'android.intent.action.SEND', '-t', 'text/plain',
      '--es', 'android.intent.extra.TEXT', '"Test Engineer at Fixture Robotics https://jobs.lever.co/fixture/123"',
      '--es', 'android.intent.extra.SUBJECT', '"Test Engineer"', '-n', `${PKG}/.MainActivity`);
    const shared = await until(async () => (await pages(browser)).find(p => p.url().includes('share_url=')), 'the shared link');
    const params = new URL(shared.url()).searchParams;
    assert.equal(params.get('share_url'), 'https://jobs.lever.co/fixture/123');
    assert.equal(params.get('share_title'), 'Test Engineer');
    console.log('ok 6 - Share → Plainhand opens the add-job link in the app');
    console.log(`\nAll Android checks passed. Screenshots: ${path.relative(ROOT, OUT)}`);
  } finally {
    await browser?.close().catch(() => {});
    server.close();
    if (devtoolsPort) try { adb('forward', '--remove', `tcp:${devtoolsPort}`); } catch {}
  }
}

await main();
