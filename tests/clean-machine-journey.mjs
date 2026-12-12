// The first-run journey of a non-technical person, on a machine that never had Node.js.
// Run after the one-line installer (see .github/workflows/clean-machine-journey.yml):
//
//   node tests/clean-machine-journey.mjs journey          the installed launcher, then the UI
//   node tests/clean-machine-journey.mjs after-reinstall  the same workspace after a second install,
//                                                        a power cut, then day two in a new window
//   node tests/clean-machine-journey.mjs first-visit      a fresh install, only what the screen offers
//
// JOURNEY_EXPECT_VERSION (such as 1.4.2) makes every phase first check that the installed
// launcher reports that version, so a public download is proven to be the release it claims.
// PLAINHAND_HOME and PLAINHAND_BIN_DIR point at an install made elsewhere (first-visit uses
// its own, so it starts with an empty workspace).
//
// The app is started only through the installed `plainhand` launcher, with a stand-in
// `claude` command on PATH and Node.js hidden from PATH (the launcher brings its own).
// Employer pages are local fixtures on their real hostnames (see journey-preload.mjs).
// Screenshots and logs go to JOURNEY_OUT. Nothing here submits an application.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, createWriteStream, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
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
const LOCAL_API = path.join(WORKSPACE, 'data', 'plainhand', 'local-api.json');
const EXPECT_VERSION = String(process.env.JOURNEY_EXPECT_VERSION || '').trim().replace(/^v/, '');
const FAKE_BIN = path.join(OUT, 'fake-bin');
const FAKE_LOG = path.join(OUT, 'fake-claude.log');
// JOURNEY_CDP_PORT moves the application browser's debugging port when two journeys run at once.
const CDP_PORT = process.env.JOURNEY_CDP_PORT || '9333';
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
const POPPLER = ['pdftotext', 'pdffonts', 'pdftohtml'];
const hasPoppler = dir => POPPLER.some(name => existsSync(path.join(dir, win ? `${name}.exe` : name)));
// On Linux, Node.js or Poppler often sit in /usr/bin beside sh, env and dirname. Dropping
// that whole folder would also hide the basic tools every program (the stand-in claude
// included) needs, which no clean computer lacks. So such a system folder is replaced by
// a mirror of it without node, npm, npx and the Poppler tools. macOS and Windows keep
// Node.js and Poppler in their own folders, which are simply left out as before.
const MASKED = new Set(['node', 'nodejs', 'npm', 'npx', 'corepack', ...POPPLER]);
const SYSTEM_DIRS = new Set(['/usr/bin', '/bin', '/usr/local/bin', '/usr/sbin', '/sbin']);
const mirrors = new Map();
function maskedMirror(dir) {
  if (mirrors.has(dir)) return mirrors.get(dir);
  const mirror = path.join(OUT, 'path-mirrors', dir.replace(/[^A-Za-z0-9]+/g, '_'));
  rmSync(mirror, { recursive: true, force: true });
  mkdirSync(mirror, { recursive: true });
  for (const name of readdirSync(dir)) if (!MASKED.has(name)) { try { symlinkSync(path.join(dir, name), path.join(mirror, name)); } catch { /* unreadable entry: leave it out */ } }
  mirrors.set(dir, mirror);
  return mirror;
}
const withoutNode = value => String(value || '').split(path.delimiter).filter(Boolean).flatMap(dir => {
  if (!hasNode(dir) && !hasPoppler(dir)) return [dir];
  return !win && SYSTEM_DIRS.has(path.resolve(dir)) ? [maskedMirror(path.resolve(dir))] : [];
}).join(path.delimiter);
// JOURNEY_LOCAL=1 is for trying the driver on a developer machine that has its own Node.js.
const local = process.env.JOURNEY_LOCAL === '1';
const cleanEnv = (extra = {}) => ({ ...process.env, [pathKey]: [FAKE_BIN, local ? process.env[pathKey] : withoutNode(process.env[pathKey])].join(path.delimiter), ...(PORT === 3210 ? {} : { PLAINHAND_PORT: String(PORT) }), ...extra });

// ── The launcher, as a person starts it ────────────────────────────────────
let launches = 0;
function startLauncher(args, env, command = null) {
  const label = `launcher#${++launches} ${command ? command.label + ' ' : ''}${args.join(' ')}`.trim();
  const child = command
    ? spawn(command.file, command.args, { env, shell: command.shell || false, detached: !win, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    : win
    ? spawn(`"${LAUNCHER}"`, args, { env, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(LAUNCHER, args, { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const run = { child, label, output: '', exit: null };
  const take = chunk => { const text = String(chunk); run.output += text; serverLog.write(`[${label}] ${text.endsWith('\n') ? text : text + '\n'}`); };
  child.stdout.on('data', take); child.stderr.on('data', take);
  run.done = new Promise(resolve => child.on('exit', (code, signal) => { run.exit = { code, signal }; resolve(run.exit); }));
  child.on('error', error => { take(`spawn error: ${error.message}`); run.exit ||= { code: -1 }; });
  return run;
}
// The installed command starts Plainhand in the background and returns, so closing the
// Terminal does not stop it; --foreground keeps it attached. Both print the address.
const FOREGROUND_READY = /Plainhand is ready → (http:\/\/127\.0\.0\.1:\d+)/;
const BACKGROUND_READY = /Plainhand is running in the background: (http:\/\/127\.0\.0\.1:\d+)/;
async function ready(run, timeout = 120000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const foreground = run.output.match(FOREGROUND_READY);
    if (foreground) { run.background = false; return foreground[1]; }
    const background = run.output.match(BACKGROUND_READY);
    if (background) {
      const exit = await run.done;
      assert.equal(exit.code, 0, `the launcher printed the address but exited with ${JSON.stringify(exit)}:\n${run.output}`);
      run.background = true;
      run.url = background[1];
      return background[1];
    }
    if (run.exit) throw new Error(`The launcher stopped before it was ready (${JSON.stringify(run.exit)}):\n${run.output}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`The launcher was not ready after ${timeout / 1000}s:\n${run.output}`);
}
const answers = async url => { try { return /plainhand-session/.test(await (await fetch(url, { signal: AbortSignal.timeout(3000) })).text()); } catch { return false; } };
async function stop(run) {
  if (!run) return;
  if (run.background) {
    // A background copy is stopped the way a person would: plainhand stop.
    const stopped = await launcherOnce(['stop'], cleanEnv());
    assert.equal(stopped.code, 0, stopped.output);
    for (let waited = 0; waited < 20000 && await answers(run.url); waited += 500) await sleep(500);
    assert.ok(!(await answers(run.url)), `plainhand stop left Plainhand running at ${run.url}:\n${stopped.output}`);
    run.background = false;
    return;
  }
  if (run.exit) return;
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
  record('checks', 'PDF tools hidden from the app, as on a clean computer', found.length ? found.map(dir => !win && SYSTEM_DIRS.has(path.resolve(dir)) ? `masked in ${dir}` : `hid ${dir}`).join(', ') : 'none on this machine');
  await installFakeClaude({ dir: FAKE_BIN, appRoot: path.join(HOME, 'app'), logFile: FAKE_LOG });
  if (EXPECT_VERSION) {
    const reported = await launcherOnce(['--version'], cleanEnv());
    assert.equal(reported.code, 0, reported.output);
    assert.equal(reported.output.trim().split('\n').at(-1).trim(), EXPECT_VERSION, `plainhand --version is not the expected release:\n${reported.output}`);
    record('checks', 'the installed launcher reports the expected version', EXPECT_VERSION);
  }

  if (phase === 'journey') await journey();
  else if (phase === 'first-visit') await firstVisit();
  else if (phase === 'after-reinstall') await afterReinstall();
  else throw new Error(`Unknown phase ${phase}`);
}

// ── Phase 1: port, launcher, UI journey, update check ──────────────────────
async function journey() {
  // Port 3210 taken by another program: Plainhand moves to the next free port and says
  // so, and the other program keeps its port.
  // It reads (and ignores) what it is sent, so it notices when the other side hangs up and can close.
  const squatter = net.createServer(socket => { socket.on('error', () => {}); socket.resume(); socket.end('not plainhand\n'); });
  await listenOn(squatter, PORT);
  try {
    const busy = startLauncher(['--no-open'], cleanEnv());
    try {
      const url = await ready(busy);
      assert.equal(url, `http://127.0.0.1:${PORT + 1}`, busy.output);
      assert.match(busy.output, new RegExp(`Another program is using port ${PORT}, so Plainhand will use ${PORT + 1} instead\\.`), busy.output);
      assert.ok(await answers(url), `Plainhand does not answer at ${url}`);
      const other = await new Promise((resolve, reject) => { const socket = net.connect(PORT, '127.0.0.1'); let text = ''; socket.on('data', chunk => { text += chunk; }); socket.on('end', () => resolve(text)); socket.on('error', reject); });
      assert.equal(other, 'not plainhand\n', 'the other program lost its port');
      record('checks', `port ${PORT} busy: plainhand uses ${PORT + 1}, says so, and the other program keeps ${PORT}`, `${url}${busy.background ? ' (background)' : ''}`);
    } finally { await stop(busy); }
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
    // Typing plainhand again (day two, or a second double-click) opens the running copy.
    const again = await launcherOnce(['--no-open'], cleanEnv());
    assert.equal(again.code, 0, again.output);
    assert.match(again.output, new RegExp(`Plainhand is already running\\. Opening it: http://127\\.0\\.0\\.1:${PORT}`), again.output);
    assert.ok(!new RegExp(`127\\.0\\.0\\.1:${PORT + 1}`).test(again.output), again.output);
    record('checks', 'starting plainhand again opens the copy already running instead of a second one', again.output.trim());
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
    // A new graduate's resume (Projects, Education) has no work history heading: the reader
    // says so, and says that is fine for someone who hasn't had a job yet.
    await toast(page, 'I read your format, but not everything.');
    await page.getByText(/If you haven’t had a job yet, that’s fine/).waitFor();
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

// ── Phase 1b: the path the home screen offers a first-time person ───────────
// The journey above walks the Profile page first. A person opening Plainhand for the first
// time is offered "Try one job now" instead. This phase starts at the bare address and only
// ever clicks what the screen offers (the main buttons, the navigation and the buttons the
// app shows after a refusal); it never types an address with a #view in it.
async function firstVisit() {
  const sites = await startSiteFixtures();
  const browser = await chromium.launch({ headless: true });
  const pdf = await resumePdf(browser);
  const errors = [];
  let run, page;
  try {
    run = startLauncher(['--no-open'], cleanEnv({
      NODE_OPTIONS: `--import=${pathToFileURL(path.join(here, 'helpers', 'journey-preload.mjs')).href}`,
      PLAINHAND_JOURNEY_HOST_RULES: sites.rules,
      PLAINHAND_JOURNEY_CDP_PORT: CDP_PORT,
    }));
    const base = await ready(run);
    const context = await browser.newContext({ viewport: { width: 1360, height: 960 } });
    context.setDefaultTimeout(60000);
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const step = async (name, action) => {
      try { await action(); } catch (error) { await shot(page, `stuck-${name.replace(/\W+/g, '-').toLowerCase()}`); throw new Error(`A first-time person gets stuck at: ${name}\n${error.message}`); }
      record('steps', name);
    };

    await page.goto(base);
    await step('1 First visit: the home screen offers "Try one job now"', async () => {
      await page.getByRole('button', { name: 'Try one job now' }).click();
    });
    const dialog = page.getByRole('dialog', { name: 'Try one job now' });
    await step('2 Resume PDF and a job link in the fast-track dialog', async () => {
      await dialog.getByLabel('Upload a resume (PDF, DOCX, or TXT)').setInputFiles({ name: 'my-resume.pdf', mimeType: 'application/pdf', buffer: pdf });
      await dialog.getByText(/Loaded my-resume\.pdf \(\d+ words\)/).waitFor();
      assert.match(await dialog.getByLabel('Full name').inputValue(), /\S/, 'the name was not read from the resume');
      await dialog.getByLabel('Job posting URL').fill(fixtureUrl('greenhouse', 'board'));
      await dialog.getByLabel('Job posting URL').press('Tab');
      await page.waitForFunction(() => !/Reading the posting/.test(document.querySelector('.posting-status')?.textContent || ''));
      // The fixture board page is short: type what the link did not fill, as the dialog asks.
      if (!(await dialog.getByLabel('Company').inputValue()).trim()) await dialog.getByLabel('Company').fill('Acme Robotics');
      if (!(await dialog.getByLabel('Role', { exact: true }).inputValue()).trim()) await dialog.getByLabel('Role', { exact: true }).fill('Graduate Mechanical Engineer');
      await dialog.getByText('Paste the job description (optional)').click();
      await dialog.getByLabel('Job description').fill(POSTING_TEXT);
      await shot(page, 'first-visit-fast-track');
      await dialog.getByRole('button', { name: 'Save & connect AI' }).click();
      await page.getByRole('heading', { name: 'Connections', exact: true }).waitFor();
    });
    await step('3 Connections: Claude checked and in use', async () => {
      await page.getByRole('radio', { name: /Claude Pro or Max/ }).check();
      const card = page.locator('section.provider').filter({ has: page.getByRole('heading', { name: 'Claude', exact: true }) });
      await card.getByRole('button', { name: 'Check and use' }).click();
      // With a saved role waiting, the toast and the page both point at checking its fit.
      await toast(page, 'Claude works. Next: check your fit for Acme Robotics.');
    });
    await step('4 Connections offers "Check fit" for the saved role, which is evaluated and chosen', async () => {
      await page.getByRole('button', { name: 'Check fit for Acme Robotics', exact: true }).click();
      await page.locator('.job-panel .panel-title', { hasText: 'Graduate Mechanical Engineer' }).waitFor();
      await page.getByRole('button', { name: 'Evaluate fit' }).click();
      await page.getByRole('button', { name: 'Choose this role' }).waitFor({ timeout: 120000 });
      await shot(page, 'first-visit-evaluated');
      await page.getByRole('button', { name: 'Choose this role' }).click();
    });
    await step('5 The role asks for the missing profile facts and opens the profile', async () => {
      await page.getByRole('button', { name: 'Complete profile', exact: true }).first().click();
      await page.getByRole('heading', { name: 'Profile & brain', exact: true }).waitFor();
      for (const name of ['roles', 'location']) {
        const field = page.locator(`#profile-form [name=${name}]`);
        if (!(await field.inputValue()).trim()) await field.fill(candidate[name]);
      }
      await page.getByRole('button', { name: 'Save my profile' }).click();
      await toast(page, 'Profile saved.');
    });
    await step('6 Return to the selected role and refresh the fit with the full profile', async () => {
      // The role chosen in step 4, by its saved company and title, not whatever panel opens.
      const chosen = state().jobs.find(job => job.selected);
      assert.ok(chosen, 'no role was saved as chosen');
      await page.getByRole('button', { name: `Return to ${chosen.company}`, exact: true }).click();
      await page.locator('.job-panel .panel-title').waitFor();
      assert.equal(await page.locator('.job-panel .panel-title').textContent(), chosen.title, 'Return to opened a different role');
      assert.equal(await page.locator('.job-panel .eyebrow').first().textContent(), chosen.company, 'Return to opened a different company');
      await page.getByText('Your profile changed since this fit check', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Evaluate again', exact: true }).click();
    });
    await step('7 The packet is prepared and approved', async () => {
      await page.getByRole('button', { name: 'Prepare application', exact: true }).first().click({ timeout: 120000 });
      await page.getByRole('tab', { name: 'Packet', exact: true }).click();
      await page.getByRole('heading', { name: 'Resume preview', exact: true }).waitFor({ timeout: 180000 });
      await page.locator('#review-confirm').check();
      await page.getByRole('button', { name: 'Approve this packet' }).click();
      await page.getByText('You approved this exact packet.', { exact: true }).waitFor();
      await shot(page, 'first-visit-approved');
    });
    await step('8 The fixture Greenhouse form is filled and left unsent', async () => {
      await page.getByRole('button', { name: 'Continue to the application form' }).click();
      await page.getByRole('button', { name: 'Open & inspect application', exact: true }).click();
      await page.getByRole('button', { name: 'Autofill to final review', exact: true }).click();
      await page.getByText(/form steps? processed in this run\./).waitFor();
      await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
      await shot(page, 'first-visit-filled');
      const form = await readFilledForm();
      await writeFile(path.join(OUT, 'first-visit-filled-form.json'), JSON.stringify(form, null, 2));
      assert.match(form.url, /\/acme\/jobs\/\d+\/apply/, 'the form is the chosen role\'s application page');
      assert.match(form.resume || '', /acme-robotics.*\.pdf$/, 'the approved tailored resume PDF is attached');
      assert.equal(form.first_name, 'Test', 'the first name went into the fixture form');
      assert.equal(form.last_name, 'Graduate');
      assert.equal(form.email, candidate.email);
      assert.equal(form.submissions, 0, 'the form was never submitted');
      assert.deepEqual(sites.postsFor(FIXTURE_HOSTS.greenhouse), [], 'nothing was posted to the fixture portal');
    });
    assert.deepEqual(errors, [], 'the page reported no errors');
    record('checks', 'the page logged no errors');
    await verifyStandInArguments();
  } catch (error) {
    if (page) await shot(page, 'failure');
    throw error;
  } finally {
    await stop(run);
    await browser.close();
    await sites.close();
  }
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

// What a new Terminal or Command Prompt window would have on PATH: never the launcher's
// folder unless the installer put it in the shell's startup file (macOS) or the user's
// Path setting (Windows). The stand-in claude stays first.
const BIN_DIR = path.dirname(LAUNCHER);
const withoutBin = value => String(value || '').split(path.delimiter).filter(dir => dir && path.resolve(dir) !== path.resolve(BIN_DIR)).join(path.delimiter);
function dayTwoEnv() {
  const base = withoutBin(local ? process.env[pathKey] : withoutNode(process.env[pathKey]));
  if (!win) return { ...cleanEnv(), [pathKey]: [FAKE_BIN, base].join(path.delimiter) };
  const query = spawnSync('reg', ['query', 'HKCU\\Environment', '/v', 'Path'], { encoding: 'utf8' });
  const userPath = (String(query.stdout).match(/Path\s+REG_(?:EXPAND_)?SZ\s+(.*)/i) || [])[1]?.trim() || '';
  assert.ok(userPath.split(';').some(dir => dir && path.resolve(dir) === path.resolve(BIN_DIR)), `the installer did not add ${BIN_DIR} to the user Path: ${userPath}`);
  return { ...cleanEnv(), [pathKey]: [FAKE_BIN, base, withoutNode(userPath)].join(path.delimiter) };
}
function dayTwoCommand() {
  if (win) return { label: 'cmd /c plainhand', file: 'cmd.exe', args: ['/d', '/c', 'plainhand --no-open'] };
  const shell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh';
  // Terminal on a Mac opens a login shell; a Linux terminal window opens an interactive one.
  const flags = process.platform === 'darwin' ? '-ilc' : '-ic';
  return { label: `${path.basename(shell)} ${flags} plainhand`, file: shell, args: [flags, 'plainhand --no-open'] };
}

// Recovery: Plainhand is running when the computer loses power. Its note of the running
// copy (local-api.json) is left behind pointing at a process that no longer exists. The
// next start must notice that and start afresh, not send the person to a dead address.
async function powerCut() {
  const run = startLauncher(['--no-open'], cleanEnv());
  const url = await ready(run);
  const note = JSON.parse(readFileSync(LOCAL_API, 'utf8'));
  assert.ok(note.pid, `local-api.json names no process: ${JSON.stringify(note)}`);
  if (win) spawnSync('taskkill', ['/pid', String(note.pid), '/T', '/F'], { stdio: 'ignore' });
  else { try { process.kill(note.pid, 'SIGKILL'); } catch {} if (!run.background) { try { process.kill(-run.child.pid, 'SIGKILL'); } catch {} } }
  if (!run.background) await run.done;
  run.background = false;
  for (let waited = 0; waited < 20000 && await answers(url); waited += 500) await sleep(500);
  assert.ok(!(await answers(url)), `Plainhand still answers at ${url} after it was killed`);
  assert.ok(existsSync(LOCAL_API), 'the power cut was not realistic: the running-copy note was cleaned up');
  record('checks', 'recovery: Plainhand was killed hard while running, leaving its running-copy note behind', `pid ${note.pid}`);
}

// ── Phase 2: the installer ran again over the same workspace ───────────────
async function afterReinstall() {
  const before = JSON.parse(await readFile(path.join(OUT, 'workspace-before.json'), 'utf8'));
  assert.deepEqual(workspaceFacts(state()), before, 'the workspace file changed when the installer ran again');
  assert.ok(!existsSync(path.join(HOME, 'app', MARKER)), 'the second install did not replace the app folder');
  record('checks', 'running the installer again replaced the app and kept the workspace on disk', `${before.name}, ${before.jobs.length} job`);
  const shortcut = win
    ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Plainhand.lnk')
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Applications', 'Plainhand.app', 'Contents', 'MacOS', 'Plainhand')
    : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'applications', 'plainhand.desktop');
  assert.ok(existsSync(shortcut), `the installer made no shortcut at ${shortcut}`);
  if (!win) assert.ok(readFileSync(shortcut, 'utf8').includes(LAUNCHER), `the Mac app does not open ${LAUNCHER}`);
  record('checks', 'day two: the installer left a shortcut to open Plainhand', shortcut);
  await powerCut();
  const browser = await chromium.launch({ headless: true });
  // Day two: a new window, the bare word plainhand. No absolute path, no PATH set by us.
  const run = startLauncher(['--no-open'], dayTwoEnv(), dayTwoCommand());
  let page;
  try {
    const base = await ready(run);
    assert.doesNotMatch(run.output, /already running/, `after the power cut plainhand pointed at the dead copy:\n${run.output}`);
    assert.ok(await answers(base), `Plainhand does not answer at ${base}`);
    record('checks', 'day two: typing plainhand in a new window after the power cut starts it afresh', `${run.label} -> ${base}`);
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
  // A background copy writes its own log in the workspace; keep it with the screenshots.
  const appLog = path.join(WORKSPACE, 'data', 'plainhand', 'server.log');
  if (existsSync(appLog)) await writeFile(path.join(OUT, `app-server-${phase}.log`), readFileSync(appLog));
  serverLog.end();
}
