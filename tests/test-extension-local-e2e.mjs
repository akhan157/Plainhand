// End to end in a real Chromium with the real Manifest V3 extension loaded, against a
// real local Plainhand on an ephemeral port:
//
//   popup "Connect to local Plainhand" → approval page in Plainhand → one click → paired
//   "Save this job" on a posting           → the role is in the workspace
//   "Fill this page" on the application    → approved answers in, approved resume PDF
//                                            attached, sensitive fields left, Submit never pressed,
//                                            and nothing at all in a second frame on the page
//   "I submitted this"                     → the tracker says Applied
//
// Job pages are served by Playwright routing under their real https addresses (Plainhand
// only matches public HTTPS postings). The extension is a temp copy whose manifest also
// lists that one posting site as a host permission: it stands in for the toolbar click
// (activeTab) that a test cannot make. Everything else is the shipping code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { seedApprovedRoles, RESUME_BYTES, WHY_QUESTION, WHY_ANSWER } from './extension-fixture.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ACME = 'https://job-boards.greenhouse.io/acme/jobs/4012345';
const GAMMA = 'https://job-boards.greenhouse.io/gamma/jobs/5550001';
// A second frame on the application page, on a site the extension can reach, that asks the
// same questions. Approved answers and the resume belong to the matched form only.
const WIDGET = 'https://job-boards.greenhouse.io/acme/feedback-widget';
const WIDGET_PAGE = `<!doctype html><html><body><form>
  <label for="w-first">First Name</label><input id="w-first">
  <label for="w-email">Email</label><input id="w-email" type="email">
  <label for="w-resume">Resume/CV</label><input id="w-resume" type="file">
  <label for="w-why">${WHY_QUESTION}</label><textarea id="w-why"></textarea>
</form></body></html>`;

const GAMMA_PAGE = `<!doctype html><html><head><title>Design Engineer at Gamma Works</title>
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Design Engineer', hiringOrganization: { '@type': 'Organization', name: 'Gamma Works' }, description: 'Design and test pumps.' })}</script></head>
<body><main><h1>Design Engineer</h1><p>Gamma Works is hiring a design engineer to design and test pumps.</p></main></body></html>`;

const ACME_PAGE = `<!doctype html><html><head><title>Mechanical Engineer at Acme Robotics</title></head><body>
<h1>Mechanical Engineer</h1>
<form id="application" action="/submitted" method="post">
  <label for="first">First Name</label><input id="first" name="first" required>
  <label for="last">Last Name</label><input id="last" name="last" required>
  <label for="email">Email</label><input id="email" name="email" type="email" required>
  <label for="resume">Resume/CV</label><input id="resume" name="resume" type="file" required>
  <label for="why">${WHY_QUESTION}</label><textarea id="why" name="why"></textarea>
  <label for="auth">Are you legally authorized to work in the United States?</label>
  <select id="auth" name="auth" required><option value="">Select…</option><option>Yes</option><option>No</option></select>
  <label for="gender">Gender</label>
  <select id="gender" name="gender"><option value="">Select…</option><option>Female</option><option>Male</option><option>Decline to self-identify</option></select>
  <label for="salary">Desired salary</label><input id="salary" name="salary">
  <label><input type="checkbox" id="consent" name="consent" required> I agree to the privacy notice</label>
  <button type="submit" id="submit">Submit application</button>
</form>
<iframe id="widget" src="${WIDGET}" style="width:480px;height:360px"></iframe>
<script>
  window.__submitted = false; window.__submitClicked = false;
  document.getElementById('application').addEventListener('submit', e => { window.__submitted = true; e.preventDefault(); });
  document.getElementById('submit').addEventListener('click', () => { window.__submitClicked = true; });
</script></body></html>`;

// The same role's application with a trap: typing the first name runs the page's own
// change handler, which calls form.submit() (no submit event) and then requestSubmit().
// The extension's fill-time interlock must hold both, stop the fill and say so, and then
// let the candidate's own Submit click through. (The button is not id="submit": that
// would shadow form.submit and the page's own handler would throw before trying.)
// The same posting reached through a Greenhouse tracking link (?gh_src= says how the
// candidate arrived, never which posting it is), so it still matches the approved role.
const TRAP = `${ACME}?gh_src=trap`;
const TRAP_PAGE = `<!doctype html><html><head><title>Mechanical Engineer at Acme Robotics</title></head><body>
<form id="application" action="/submitted" method="post">
  <label for="first">First Name</label><input id="first" name="first" required>
  <label for="email">Email</label><input id="email" name="email" type="email" required>
  <button type="submit" id="send">Submit application</button>
</form>
<script>
  window.__alive = true; window.__submitted = false; window.__trapRuns = 0;
  const form = document.getElementById('application');
  form.addEventListener('submit', e => { window.__submitted = true; e.preventDefault(); });
  document.getElementById('first').addEventListener('change', () => { window.__trapRuns++; form.submit(); form.requestSubmit(); });
</script></body></html>`;

async function deadPort() {
  const server = http.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('the MV3 extension pairs with local Plainhand, saves, fills without submitting, and records Applied', { timeout: 180000 }, async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'plainhand-ext-e2e-'));
  const root = path.join(temp, 'workspace');
  const extension = path.join(temp, 'extension');
  const profile = path.join(temp, 'profile');
  await cp(path.join(ROOT, 'extension'), extension, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
  manifest.host_permissions = [...manifest.host_permissions, 'https://job-boards.greenhouse.io/*'];
  await writeFile(path.join(extension, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
  const { approvedId } = await seedApprovedRoles(app.workspace);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    channel: 'chromium', // the headless shell does not run extensions
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const errors = [];
  try {
    await context.route('https://job-boards.greenhouse.io/**', route => {
      const url = route.request().url();
      if (url.startsWith(GAMMA)) return route.fulfill({ contentType: 'text/html', body: GAMMA_PAGE });
      if (url.startsWith(WIDGET)) return route.fulfill({ contentType: 'text/html', body: WIDGET_PAGE });
      if (url.startsWith(TRAP)) return route.fulfill({ contentType: 'text/html', body: TRAP_PAGE });
      if (url.startsWith(ACME)) return route.fulfill({ contentType: 'text/html', body: ACME_PAGE });
      return route.fulfill({ status: 404, body: '' });
    });
    let [worker] = context.serviceWorkers();
    worker ||= await context.waitForEvent('serviceworker', { timeout: 20000 });
    const id = new URL(worker.url()).host;
    const storage = key => worker.evaluate(k => chrome.storage.local.get([k]).then(r => r[k] ?? null), key);

    // ── Connect ──────────────────────────────────────────────────────────────
    const popup = await context.newPage();
    popup.on('pageerror', e => errors.push(e.message));
    await popup.goto(`chrome-extension://${id}/popup/popup.html`);
    await popup.getByRole('button', { name: 'Connect to local Plainhand' }).waitFor();
    // Default address, and a stopped Plainhand reads as plain English.
    await popup.locator('#local-advanced summary').click();
    assert.equal(await popup.locator('#local').inputValue(), 'http://127.0.0.1:3210');
    await popup.locator('#local').fill(`127.0.0.1:${await deadPort()}`);
    await popup.locator('#local').dispatchEvent('change');
    await popup.getByText('Plainhand is not running on this computer. Start Plainhand first, then click Connect.').waitFor();
    // The self-hosted website stays available, folded away.
    assert.equal(await popup.locator('#hosted').getAttribute('open'), null);
    assert.equal(await popup.getByRole('button', { name: 'Sign in to my website' }).isVisible(), false);
    // Now the real one, on its ephemeral port.
    await popup.locator('#local').fill(base);
    await popup.locator('#local').dispatchEvent('change');
    await popup.getByText(/Plainhand is running on this computer/).waitFor();
    const approvalTab = context.waitForEvent('page');
    await popup.getByRole('button', { name: 'Connect to local Plainhand' }).click();
    const approval = await approvalTab;
    await approval.waitForURL(`${base}/extension-connect?request=*`);
    // An unpacked copy is not a published build: the page says so and shows its ID.
    assert.equal(await approval.locator('#extension-identity').innerText(), `Unverified / developer extension (ID ${id})`);
    assert.equal(await storage('token'), null, 'nothing is connected before the click');
    await approval.getByRole('button', { name: 'Connect' }).click();
    await approval.getByText(/^Connected\./).waitFor();
    await popup.getByRole('button', { name: 'Save this job' }).waitFor({ timeout: 15000 });
    assert.equal(await storage('connection'), 'local');
    assert.equal(await storage('site'), base);
    const clients = JSON.parse(await readFile(path.join(root, 'data/plainhand/extension-pairing.json'), 'utf8')).clients;
    assert.equal(clients.length, 1);
    assert.equal(clients[0].origin, `chrome-extension://${id}`);
    await approval.close();

    // Runs a popup button while the job page is the active tab, as after a toolbar click.
    const press = async (jobPage, name) => {
      await jobPage.bringToFront();
      await popup.locator('.ok, .error').evaluateAll(nodes => nodes.forEach(n => n.remove()));
      await popup.getByRole('button', { name }).click();
      const note = popup.locator('.ok, .error').first();
      await note.waitFor({ timeout: 30000 });
      return { kind: await note.getAttribute('class'), text: await note.innerText() };
    };

    // ── Save this job ────────────────────────────────────────────────────────
    const gamma = await context.newPage();
    await gamma.goto(GAMMA);
    const saved = await press(gamma, 'Save this job');
    assert.equal(saved.kind, 'ok', saved.text);
    assert.match(saved.text, /Saved: Gamma Works — Design Engineer/);
    let state = await app.workspace.load();
    const gammaJob = state.jobs.find(j => j.company === 'Gamma Works');
    assert.ok(gammaJob, 'the posting is in the workspace');
    assert.equal(gammaJob.url, GAMMA);
    assert.equal(gammaJob.submittedAt, undefined);

    // ── Fill this page ───────────────────────────────────────────────────────
    const acme = await context.newPage();
    acme.on('request', request => {
      if (request.method() !== 'POST') return;
      try {
        if (new URL(request.url()).hostname === 'job-boards.greenhouse.io') errors.push(`posted to ${request.url()}`);
      } catch { /* ignore non-URL requests */ }
    });
    await acme.goto(ACME);
    const filled = await press(acme, 'Fill this page');
    assert.equal(filled.kind, 'ok', filled.text);
    assert.match(filled.text, /Filled \d+ fields for Acme Robotics/);
    assert.match(await popup.locator('ul.list').innerText(), /press Submit yourself/);
    const values = await acme.evaluate(() => Object.fromEntries(['first', 'last', 'email', 'why', 'auth', 'gender', 'salary'].map(id => [id, document.getElementById(id).value])));
    assert.equal(values.first, 'Riley');
    assert.equal(values.last, 'Example');
    assert.equal(values.email, 'riley@example.invalid');
    assert.equal(values.why, WHY_ANSWER);
    assert.equal(values.auth, '', 'work authorization is the candidate\'s answer');
    assert.equal(values.gender, '', 'demographics are the candidate\'s answer');
    assert.equal(values.salary, '', 'pay is the candidate\'s answer');
    assert.equal(await acme.locator('#consent').isChecked(), false, 'consent is the candidate\'s click');
    const resume = await acme.evaluate(async () => {
      const file = document.getElementById('resume').files[0];
      return file ? { name: file.name, type: file.type, text: await file.text() } : null;
    });
    assert.deepEqual(resume, { name: 'resume.pdf', type: 'application/pdf', text: RESUME_BYTES.toString('utf8') });
    // The second frame got nothing: no answers, no resume.
    const widget = acme.frame({ url: WIDGET });
    assert.ok(widget, 'the second frame loaded');
    assert.deepEqual(await widget.evaluate(() => ({
      first: document.getElementById('w-first').value, email: document.getElementById('w-email').value,
      why: document.getElementById('w-why').value, files: document.getElementById('w-resume').files.length,
    })), { first: '', email: '', why: '', files: 0 }, 'approved answers and files go only to the matched frame');
    assert.deepEqual(await acme.evaluate(() => ({ submitted: window.__submitted, clicked: window.__submitClicked, url: location.href })), { submitted: false, clicked: false, url: ACME });
    state = await app.workspace.load();
    assert.equal(state.jobs.find(j => j.id === approvedId).submittedAt, undefined, 'filling records nothing as submitted');

    // ── A page that tries to send the form while Plainhand fills it ───────────
    const trap = await context.newPage();
    const trapPosts = [];
    trap.on('request', request => { if (request.method() === 'POST') trapPosts.push(request.url()); });
    await trap.goto(TRAP);
    const held = await press(trap, 'Fill this page');
    assert.equal(held.kind, 'error', held.text);
    assert.match(held.text, /Entered 1 field, then stopped: Something on this page tried to send the application/);
    assert.match(held.text, /Plainhand blocked it and stopped, so nothing was sent/);
    assert.deepEqual(await trap.evaluate(() => ({ alive: window.__alive, submitted: window.__submitted, runs: window.__trapRuns, url: location.href, first: document.getElementById('first').value, email: document.getElementById('email').value })),
      { alive: true, submitted: false, runs: 1, url: TRAP, first: 'Riley', email: '' }, 'nothing was sent and the fill stopped at the trap');
    assert.deepEqual(trapPosts, [], 'no request carried the form anywhere');
    // The hold ended with the fill: the page's own methods are back and the candidate's
    // own click sends the form.
    assert.deepEqual(await trap.evaluate(() => [typeof window.__plainhandFillInterlock, /\[native code\]/.test(HTMLFormElement.prototype.submit), /\[native code\]/.test(HTMLFormElement.prototype.requestSubmit)]), ['undefined', true, true]);
    await trap.fill('#email', 'riley@example.invalid'); // the candidate finishes the form
    await trap.click('#send');
    assert.equal(await trap.evaluate(() => window.__submitted), true, 'the candidate\'s own Submit works after the fill');
    await trap.close();

    // ── I submitted this ─────────────────────────────────────────────────────
    const recorded = await press(acme, 'I submitted this');
    assert.equal(recorded.kind, 'ok', recorded.text);
    assert.match(recorded.text, /Recorded as Applied/);
    state = await app.workspace.load();
    const acmeJob = state.jobs.find(j => j.id === approvedId);
    assert.equal(acmeJob.submissionSource, 'candidate-confirmed');
    assert.equal(acmeJob.status, 'Applied');
    assert.match(await readFile(path.join(root, 'data/applications.md'), 'utf8'), /Acme Robotics[^\n]*Applied/);
    assert.equal(await acme.evaluate(() => window.__submitted), false, 'still never submitted by Plainhand');

    // ── Account view and disconnect ──────────────────────────────────────────
    await popup.getByRole('button', { name: 'This computer' }).click();
    await popup.getByText(`Connected to Plainhand on this computer (${base.replace('http://', '')})`).waitFor();
    await popup.getByRole('button', { name: 'Disconnect' }).click();
    await popup.getByRole('button', { name: 'Connect to local Plainhand' }).waitFor();
    assert.equal(await storage('token'), null);
    assert.equal(JSON.parse(await readFile(path.join(root, 'data/plainhand/extension-pairing.json'), 'utf8')).clients.length, 0, 'Plainhand forgot this browser too');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
});
