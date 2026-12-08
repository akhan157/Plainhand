// The first-run journey of a non-technical person, on a machine that never had Node.js.
// Run after the one-line installer (see .github/workflows/clean-machine-journey.yml):
//
//   node tests/clean-machine-journey.mjs journey          the installed launcher, then the UI
//   node tests/clean-machine-journey.mjs after-reinstall  the same workspace after a second install
//
// The app is started only through the installed `plainhand` launcher, with a stand-in
// `claude` command on PATH and Node.js hidden from PATH (the launcher brings its own).
// Employer pages are local fixtures on their real hostnames (see journey-preload.mjs).
// Screenshots and logs go to JOURNEY_OUT. Nothing here submits an application.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, createWriteStream, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { candidate } from '../plainhand/test-fixtures.mjs';
import { CLI_INSTRUCTIONS } from '../plainhand/agents.mjs';
import { DEFAULT_FORMAT, cleanFormat, renderResumeHtml } from '../plainhand/resume-format.mjs';
import { FIXTURE_HOSTS, fixtureUrl, startSiteFixtures } from '../plainhand/test-site-fixtures.mjs';
import { installFakeClaude } from './helpers/journey-fake-claude.mjs';

const POSTING_TEXT = 'LOCAL FIXTURE, NOT A REAL EMPLOYER. Acme Robotics seeks a Graduate Mechanical Engineer in Boston to design lightweight chassis components with the vehicle team, run physical tests and write up what the tests showed. Entry-level; a degree expected within the year is fine.';
const MARKER = '.journey-marker';
const phase = process.argv[2] || 'journey';
const here = path.dirname(fileURLToPath(import.meta.url));
const win = process.platform === 'win32';
const OUT = path.resolve(process.env.JOURNEY_OUT || 'output/clean-machine-journey');
const SHOTS = path.join(OUT, 'screenshots');
const HOME = path.resolve(process.env.PLAINHAND_HOME || path.join(os.homedir(), '.plainhand'));
const LAUNCHER = process.env.JOURNEY_LAUNCHER || (win ? path.join(HOME, 'bin', 'plainhand.cmd') : path.join(process.env.PLAINHAND_BIN_DIR || path.join(os.homedir(), '.local', 'bin'), 'plainhand'));
const WORKSPACE = path.join(HOME, 'workspace');
const STATE_FILE = path.join(WORKSPACE, 'data', 'plainhand', 'workspace.json');
const FAKE_BIN = path.join(OUT, 'fake-bin');
const FAKE_LOG = path.join(OUT, 'fake-claude.log');
const CDP_PORT = '9333';
// 3210 is the launcher's default. JOURNEY_PORT only moves it on a developer machine where it is taken.
const PORT = Number(process.env.JOURNEY_PORT || 3210);
const summary = { phase, platform: process.platform, steps: [], checks: [] };
let shotNumber = 0;
await mkdir(SHOTS, { recursive: true });
const serverLog = createWriteStream(path.join(OUT, 'server.log'), { flags: 'a' });

const say = text => console.log(`[journey] ${text}`);
const record = (kind, name, detail = '') => { summary[kind].push({ name, detail }); say(`${kind === 'steps' ? 'step' : 'check'}: ${name}${detail ? ` (${detail})` : ''}`); };
const save = () => writeFile(path.join(OUT, `summary-${phase}.json`), JSON.stringify(summary, null, 2));

// ── PATH without Node.js ────────────────────────────────────────────────────
const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path') || 'PATH';
const hasNode = dir => existsSync(path.join(dir, win ? 'node.exe' : 'node'));
// Nor Poppler: a clean computer has no pdftotext, and the PDF steps must work on the built-in reader.
const hasPoppler = dir => ['pdftotext', 'pdffonts', 'pdftohtml'].some(name => existsSync(path.join(dir, win ? `${name}.exe` : name)));
const withoutNode = value => String(value || '').split(path.delimiter).filter(dir => dir && !hasNode(dir) && !hasPoppler(dir)).join(path.delimiter);
// JOURNEY_LOCAL=1 is for trying the driver on a developer machine that has its own Node.js.
const local = process.env.JOURNEY_LOCAL === '1';
const cleanEnv = (extra = {}) => ({ ...process.env, [pathKey]: [FAKE_BIN, local ? process.env[pathKey] : withoutNode(process.env[pathKey])].join(path.delimiter), ...(PORT === 3210 ? {} : { PLAINHAND_PORT: String(PORT) }), ...extra });

// ── The launcher, as a person starts it ────────────────────────────────────
let launches = 0;
function startLauncher(args, env) {
  const label = `launcher#${++launches} ${args.join(' ')}`.trim();
  const child = win
    ? spawn(`"${LAUNCHER}"`, args, { env, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(LAUNCHER, args, { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const run = { child, label, output: '', exit: null };
  const take = chunk => { const text = String(chunk); run.output += text; serverLog.write(`[${label}] ${text.endsWith('\n') ? text : text + '\n'}`); };
  child.stdout.on('data', take); child.stderr.on('data', take);
  run.done = new Promise(resolve => child.on('exit', (code, signal) => { run.exit = { code, signal }; resolve(run.exit); }));
  child.on('error', error => { take(`spawn error: ${error.message}`); run.exit ||= { code: -1 }; });
  return run;
}
async function ready(run, timeout = 120000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const match = run.output.match(/Plainhand is ready → (http:\/\/127\.0\.0\.1:\d+)/);
    if (match) return match[1];
    if (run.exit) throw new Error(`The launcher stopped before it was ready (${JSON.stringify(run.exit)}):\n${run.output}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`The launcher was not ready after ${timeout / 1000}s:\n${run.output}`);
}
async function stop(run) {
  if (!run || run.exit) return;
  if (win) spawnSync('taskkill', ['/pid', String(run.child.pid), '/T', '/F'], { stdio: 'ignore' });
  else { try { process.kill(-run.child.pid, 'SIGTERM'); } catch {} }
  const finished = await Promise.race([run.done, new Promise(resolve => setTimeout(() => resolve(null), 15000))]);
  if (!finished && !win) { try { process.kill(-run.child.pid, 'SIGKILL'); } catch {} await run.done; }
}
const launcherOnce = (args, env, timeout = 120000) => new Promise((resolve, reject) => {
  const run = startLauncher(args, env);
  const timer = setTimeout(() => { stop(run); reject(new Error(`plainhand ${args.join(' ')} did not finish in ${timeout / 1000}s:\n${run.output}`)); }, timeout);
  run.done.then(exit => { clearTimeout(timer); resolve({ ...exit, output: run.output }); });
});
const listenOn = (server, port) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ── Helpers for the browser steps ──────────────────────────────────────────
const state = () => JSON.parse(readFileSync(STATE_FILE, 'utf8'));
async function shot(page, name) {
  const file = `${String(++shotNumber).padStart(2, '0')}-${name}.png`;
  try { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: path.join(SHOTS, file), fullPage: true }); } catch (error) { say(`screenshot ${file} failed: ${error.message}`); }
}
const toast = (page, text) => page.getByRole('status').filter({ hasText: text }).first().waitFor();
const nav = (page, name) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name, exact: true });
// A profile step can open or close by itself as the state refreshes: click only while closed.
async function openStep(page, name) {
  const head = page.getByRole('button', { name });
  const expanded = async () => await head.getAttribute('aria-expanded') === 'true';
  for (let attempt = 0; attempt < 20; attempt++) {
    if (!await expanded()) await head.click();
    await page.waitForTimeout(250);
    if (await expanded()) { await page.waitForTimeout(250); if (await expanded()) return; }
  }
  throw new Error(`The profile step ${name} did not stay open.`);
}
// A fictional resume as the person's own PDF: a centered serif layout, so the format step has
// something to read. Its lines are the sentences the stand-in Claude cites as evidence.
async function resumePdf(browser) {
  const format = cleanFormat({ ...DEFAULT_FORMAT, font: { family: 'serif', name: 'Times New Roman', size: 12, lineHeight: 1.2 }, margins: { top: 1, right: 1, bottom: 1, left: 1 }, name: { size: 26, align: 'center' }, contact: { separator: ' | ', align: 'center' }, headings: { case: 'title', size: 13, rule: false } });
  const profile = { name: candidate.name, email: candidate.email, phone: '+1 617 555 0100', location: candidate.location, links: '' };
  const packet = { resume: [
    { section: 'Projects', heading: null, text: 'Designed and tested a lightweight chassis for a Formula SAE team.' },
    { section: 'Education', heading: null, text: 'B.S. Mechanical Engineering, Example University, 2027.' },
  ] };
  const page = await browser.newPage();
  try { await page.setContent(renderResumeHtml(format, profile, packet)); return await page.pdf({ preferCSSPageSize: true }); } finally { await page.close(); }
}

async function main() {
  await writeFile(FAKE_LOG, '');
  assert.ok(existsSync(LAUNCHER), `The installer did not create the launcher at ${LAUNCHER}`);
  if (!local) {
    const nodeDir = win ? path.join(HOME, 'node') : path.join(HOME, 'node', 'bin');
    assert.ok(hasNode(nodeDir), `The installer did not bring its own Node.js (${nodeDir})`);
    const probe = spawnSync('node', ['--version'], { env: cleanEnv(), shell: win });
    assert.notEqual(probe.status, 0, 'Node.js is still reachable on the journey PATH');
    record('checks', 'machine has no Node.js on PATH; the installer brought its own', nodeDir);
  }
  const found = String(process.env[pathKey] || '').split(path.delimiter).filter(dir => dir && hasPoppler(dir));
  record('checks', 'PDF tools hidden from the app, as on a clean computer', found.length ? `hid ${found.join(', ')}` : 'none on this machine');
  await installFakeClaude({ dir: FAKE_BIN, appRoot: path.join(HOME, 'app'), logFile: FAKE_LOG });

  if (phase === 'journey') await journey();
  else if (phase === 'after-reinstall') await afterReinstall();
  else throw new Error(`Unknown phase ${phase}`);
}

// ── Phase 1: port, launcher, UI journey, update check ──────────────────────
async function journey() {
  // Port 3210 busy: a clear message, and another port works.
  const squatter = net.createServer();
  await listenOn(squatter, PORT);
  try {
    const busy = await launcherOnce(['--no-open'], cleanEnv());
    assert.notEqual(busy.code, 0, 'plainhand exited successfully while port 3210 was busy');
    assert.match(busy.output, new RegExp(`Port ${PORT} is already in use\\. Try --port ${PORT + 1}\\.`), busy.output);
    record('checks', `port ${PORT} busy: plainhand stops with a clear message`, `Port ${PORT} is already in use. Try --port ${PORT + 1}.`);
    const other = startLauncher(['--no-open', '--port', String(PORT + 1)], cleanEnv());
    try {
      const url = await ready(other);
      assert.equal(url, `http://127.0.0.1:${PORT + 1}`);
      assert.equal((await fetch(url)).status, 200);
      record('checks', `port ${PORT} busy: --port ${PORT + 1} serves the page`, url);
    } finally { await stop(other); }
  } finally { await new Promise(resolve => squatter.close(resolve)); }
  await sleep(500);

  const sites = await startSiteFixtures();
  const browser = await chromium.launch({ headless: true });
  const pdf = await resumePdf(browser);
  const errors = [], apiFailures = [];
  let run, page;
  try {
    run = startLauncher(['--no-open'], cleanEnv({
      NODE_OPTIONS: `--import=${pathToFileURL(path.join(here, 'helpers', 'journey-preload.mjs')).href}`,
      PLAINHAND_JOURNEY_HOST_RULES: sites.rules,
      PLAINHAND_JOURNEY_CDP_PORT: CDP_PORT,
    }));
    const base = await ready(run);
    assert.equal(base, `http://127.0.0.1:${PORT}`, 'the launcher uses the default port when it is free');
    record('checks', 'the launcher starts the app on the default port', base);
    const context = await browser.newContext({ viewport: { width: 1360, height: 960 } });
    context.setDefaultTimeout(60000);
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    // A failed request names its cause in the log, not only as a toast that fades.
    page.on('response', async response => {
      if (!response.url().includes('/api/') || response.status() < 400) return;
      const line = `${response.request().method()} ${new URL(response.url()).pathname} -> ${response.status()} ${(await response.text().catch(() => '')).slice(0, 400)}`;
      apiFailures.push(line); say(`api failure: ${line}`);
    });

    // 1. Connections: choose Claude, check it.
    await page.goto(`${base}/#connections`);
    await page.getByRole('heading', { name: 'Connections', exact: true }).waitFor();
    await page.getByRole('radio', { name: /Claude Pro or Max/ }).check();
    const card = page.locator('section.provider').filter({ has: page.getByRole('heading', { name: 'Claude', exact: true }) });
    await card.getByText('Ready on this computer.').waitFor();
    await shot(page, 'connections-claude-chosen');
    await card.getByRole('button', { name: 'Check and use' }).click();
    await toast(page, 'Claude works. Plainhand will use it.');
    await page.getByText('In use', { exact: true }).waitFor();
    await shot(page, 'connections-claude-connected');
    record('steps', '1 Connections: Which AI → Claude → Check, connected');

    // 2. Profile: basics, a fictional PDF resume (no Poppler), the format step.
    await nav(page, 'Profile & brain').click();
    await page.getByRole('heading', { name: 'Profile & brain', exact: true }).waitFor();
    for (const name of ['name', 'email', 'location', 'roles', 'graduation', 'timezone']) await page.locator(`#profile-form [name=${name}]`).fill(candidate[name]);
    await page.locator('#resume-file').setInputFiles({ name: 'my-resume.pdf', mimeType: 'application/pdf', buffer: pdf });
    await toast(page, 'Resume imported');
    const imported = await page.locator('#profile-resume').inputValue();
    assert.match(imported, /Designed and tested a lightweight chassis for a Formula SAE team\./, 'the PDF text was read');
    assert.match(imported, /B\.S\. Mechanical Engineering, Example University, 2027\./);
    await shot(page, 'profile-resume-imported');
    await page.getByRole('button', { name: 'Save my profile' }).click();
    await toast(page, 'Profile saved.');
    await openStep(page, /^\d Your resume format/);
    await page.getByLabel('Resume PDF to read the format from').setInputFiles({ name: 'my-resume.pdf', mimeType: 'application/pdf', buffer: pdf });
    await toast(page, 'Read your format.');
    await page.getByRole('button', { name: 'Save format', exact: true }).click();
    await toast(page, 'Format saved.');
    await shot(page, 'profile-format-saved');
    assert.equal(state().resumeFormat?.source, 'derived', 'the format was read from the PDF');
    record('steps', '2 Profile: basics, PDF resume import without Poppler, format from the PDF');

    // 3. A short interview turn, then the two approvals the next steps need.
    await openStep(page, /^\d Tell your story/);
    await page.getByRole('textbox', { name: 'Your message' }).fill('I personally designed the chassis and ran the physical tests.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByRole('button', { name: 'This reflects me' }).waitFor({ timeout: 90000 });
    await shot(page, 'interview-reply');
    await page.getByRole('button', { name: 'This reflects me' }).click();
    await toast(page, 'Understanding reviewed.');
    await openStep(page, /^\d Approve your master resume/);
    await page.getByRole('button', { name: 'Write my master resume' }).click();
    await page.getByRole('button', { name: 'Approve my master resume' }).waitFor({ timeout: 90000 });
    await page.getByRole('button', { name: 'Approve my master resume' }).click();
    await toast(page, 'Master resume approved');
    await shot(page, 'master-resume-approved');
    record('steps', '3 Interview turn answered; understanding and master resume approved');

    // 4. Add a job from the local fixture posting. Company and role are typed, so the
    //    app does not look the posting up on a real board.
    const posting = fixtureUrl('greenhouse', 'board');
    await nav(page, 'Jobs').click();
    await page.getByRole('button', { name: 'Add a job' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Company').fill('Acme Robotics');
    await dialog.getByLabel('Role', { exact: true }).fill('Graduate Mechanical Engineer');
    await dialog.getByLabel('Job posting URL').fill(posting);
    // The fixture page is short, so the person pastes the posting text, as the dialog invites.
    await dialog.getByLabel('Job description').fill(POSTING_TEXT);
    await shot(page, 'add-job-dialog');
    await dialog.getByRole('button', { name: /Save role/ }).click();
    await toast(page, 'Role saved.');
    const panel = page.locator('aside.context');
    await panel.getByRole('heading', { name: 'Graduate Mechanical Engineer', exact: true }).waitFor();
    record('steps', '4 Added a job from the fixture posting', posting);

    // 5. Evaluate (the app opens the fixture page in its own browser first).
    await page.getByRole('button', { name: 'Evaluate fit' }).click();
    await page.getByRole('button', { name: 'Choose this role' }).waitFor({ timeout: 120000 });
    await shot(page, 'evaluated');
    await page.getByRole('button', { name: 'Choose this role' }).click();
    record('steps', '5 Evaluated: fit shown, role chosen');

    // 6. Prepare the packet: PDFs rendered and read back without Poppler, then approve it.
    await page.getByRole('button', { name: 'Prepare application', exact: true }).click();
    await page.getByRole('tab', { name: 'Packet', exact: true }).click();
    await page.getByRole('heading', { name: 'Resume preview', exact: true }).waitFor({ timeout: 180000 });
    const downloaded = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Resume PDF', exact: true }).click();
    const pdfBytes = await readFile(await (await downloaded).path());
    assert.equal(pdfBytes.subarray(0, 5).toString(), '%PDF-', 'the packet resume is a real PDF');
    await page.locator('#review-confirm').check();
    await page.getByRole('button', { name: 'Approve this packet' }).click();
    await page.getByText('You approved this exact packet.', { exact: true }).waitFor();
    await shot(page, 'packet-approved');
    record('steps', '6 Packet prepared, downloaded as a PDF and approved');

    // 7. Apply: open the fixture Greenhouse form, fill it, stop before submit.
    await page.getByRole('button', { name: 'Continue to the application form' }).click();
    await page.getByRole('button', { name: 'Open & inspect application', exact: true }).click();
    await page.getByRole('button', { name: 'Autofill to final review', exact: true }).click();
    await page.getByText(/form steps? processed in this run\./).waitFor();
    await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
    await shot(page, 'apply-filled');
    const form = await readFilledForm();
    await writeFile(path.join(OUT, 'filled-form.json'), JSON.stringify(form, null, 2));
    assert.equal(form.first_name, 'Test', 'the first name went into the fixture form');
    assert.equal(form.last_name, 'Graduate');
    assert.equal(form.email, candidate.email);
    assert.equal(form.submissions, 0, 'the form was never submitted');
    assert.deepEqual(sites.postsFor(FIXTURE_HOSTS.greenhouse), [], 'nothing was posted to the fixture portal');
    record('steps', '7 Apply: the fixture Greenhouse form was filled and left unsent', JSON.stringify({ first_name: form.first_name, email: form.email }));

    assert.deepEqual(errors, [], 'the page reported no errors');
    record('checks', 'the page logged no errors');
    await verifyStandInArguments();
    const after = state();
    await writeFile(path.join(OUT, 'workspace-before.json'), JSON.stringify(workspaceFacts(after), null, 2));
    // The next phase proves a second install replaced the code folder but not the workspace.
    await writeFile(path.join(HOME, 'app', MARKER), 'written by the journey before the second install\n');
  } catch (error) {
    if (page) await shot(page, 'failure');
    throw error;
  } finally {
    await stop(run);
    await browser.close();
    await sites.close();
  }

  // The launcher's update check runs.
  const check = await launcherOnce(['update-check'], cleanEnv());
  assert.equal(check.code, 0, check.output);
  assert.match(check.output, /Plainhand \S+ \(installed at /, check.output);
  const json = await launcherOnce(['update-check', '--json'], cleanEnv());
  assert.equal(json.code, 0, json.output);
  const parsed = JSON.parse(json.output.trim().split('\n').at(-1));
  assert.equal(parsed.kind, 'installer');
  record('checks', 'the launcher update check runs', json.output.trim());
  const status = await launcherOnce(['--check'], cleanEnv());
  assert.equal(status.code, 0, status.output);
  assert.match(status.output, /Chromium \S/, status.output);
  assert.ok(!/Chromium not installed/.test(status.output), status.output);
  record('checks', 'plainhand --check sees Node, the workspace and Chromium', status.output.trim().split('\n').join(' | '));
}

// The fixture page lives in the app's own browser; read it through the debugging port.
async function readFilledForm() {
  const attached = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
  try {
    for (const context of attached.contexts()) for (const candidatePage of context.pages()) {
      if (!candidatePage.url().includes(FIXTURE_HOSTS.greenhouse)) continue;
      return await candidatePage.evaluate(() => {
        const value = name => document.querySelector(`[name="job_application[${name}]"]`)?.value ?? null;
        return { url: location.href, first_name: value('first_name'), last_name: value('last_name'), email: value('email'), phone: value('phone'), project: value('answers][project') ?? document.querySelector('#project')?.value ?? null, resume: document.querySelector('#resume')?.files?.[0]?.name ?? null, submissions: window.submissions ?? null };
      });
    }
  } finally { await attached.close().catch(() => {}); }
  throw new Error('The application browser has no fixture page open.');
}

// Plainhand must hand the Claude command every argument intact, with an empty tool list
// and the real system prompt. Windows runs it through cmd.exe, which can mangle them.
async function verifyStandInArguments() {
  const calls = readFileSync(FAKE_LOG, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const failed = calls.filter(call => !call.ok);
  assert.deepEqual(failed, [], `the stand-in Claude rejected ${failed.length} call(s)`);
  const printed = calls.filter(call => call.argv.includes('-p'));
  assert.ok(printed.length >= 5, `Plainhand made ${printed.length} Claude calls`);
  for (const { argv } of printed) {
    const value = flag => argv[argv.indexOf(flag) + 1];
    assert.equal(value('--tools'), '', `--tools lost its empty value: ${JSON.stringify(argv)}`);
    assert.equal(value('--mcp-config'), '{"mcpServers":{}}', `--mcp-config was mangled: ${JSON.stringify(argv)}`);
    assert.equal(value('--setting-sources'), '', `--setting-sources lost its empty value: ${JSON.stringify(argv)}`);
    assert.equal(value('--system-prompt'), CLI_INSTRUCTIONS, `--system-prompt was split or changed: ${JSON.stringify(argv)}`);
  }
  record('checks', 'Claude receives its arguments intact', `${printed.length} calls`);
}

const workspaceFacts = s => ({ name: s.profile?.name, provider: s.provider, jobs: (s.jobs || []).map(job => ({ id: job.id, company: job.company, title: job.title, stage: job.stage })), format: s.resumeFormat?.source || null, understandingApproved: s.understanding?.approved === true });

// ── Phase 2: the installer ran again over the same workspace ───────────────
async function afterReinstall() {
  const before = JSON.parse(await readFile(path.join(OUT, 'workspace-before.json'), 'utf8'));
  assert.deepEqual(workspaceFacts(state()), before, 'the workspace file changed when the installer ran again');
  assert.ok(!existsSync(path.join(HOME, 'app', MARKER)), 'the second install did not replace the app folder');
  record('checks', 'running the installer again replaced the app and kept the workspace on disk', `${before.name}, ${before.jobs.length} job`);
  const browser = await chromium.launch({ headless: true });
  const run = startLauncher(['--no-open'], cleanEnv());
  let page;
  try {
    const base = await ready(run);
    const context = await browser.newContext({ viewport: { width: 1360, height: 960 } });
    context.setDefaultTimeout(60000);
    page = await context.newPage();
    await page.goto(`${base}/#jobs`);
    await page.getByRole('button', { name: 'Graduate Mechanical Engineer', exact: true }).waitFor();
    await shot(page, 'reinstalled-jobs');
    await page.goto(`${base}/#connections`);
    await page.getByText('In use', { exact: true }).waitFor();
    await shot(page, 'reinstalled-connections');
    record('steps', 'After a second install: the app starts with the same profile, job and AI connection');
  } catch (error) {
    if (page) await shot(page, 'failure');
    throw error;
  } finally {
    await stop(run);
    await browser.close();
  }
}

try {
  await main();
  summary.result = 'passed';
} catch (error) {
  summary.result = 'failed';
  summary.error = error.stack || String(error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await save();
  serverLog.end();
}
