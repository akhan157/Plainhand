// A first-time person on the hosted site, end to end, against the production handler
// (api/index.mjs) on a real Postgres, in a real browser:
//
//   Get started → a scanned resume with Claude not yet connected → Connect Claude (the
//   real OAuth flow a connector uses: registration with Claude's own callback address,
//   the person pressing Allow, the code exchanged for a token) → the page turns Connected
//   by itself → the scan read through the connector, checked and saved → target roles →
//   add a role → Evaluate fit handed to Claude → the result shows up → Claude's access
//   removed and the page says so → connecting again → the session ends and sign-in is offered.
//
// What is simulated, and only this: Supabase sign-in (a session row is created for a fresh
// account; Supabase is not reachable here), and Claude itself (a real MCP client follows the
// OAuth flow and answers each step with Plainhand's own fixture answers; it "reads" the
// scan by returning the fixture's known text). The site runs at https://plainhand.test with
// a throwaway certificate, mapped to this machine. All people and data are fictional.
//
//   PLAINHAND_TEST_DATABASE_URL=postgres://… node tests/hosted-novice-journey.mjs
// Screenshots and a summary go to HOSTED_JOURNEY_OUT (default output/hosted-novice-journey).
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { connect } from '../plainhand/cloud/postgres-storage.mjs';
import { createAccounts, createSessions } from '../plainhand/cloud/accounts.mjs';
import { fixtureAgent } from '../plainhand/test-fixtures.mjs';
import { fixtureHtml, NAMES, scannedPdfFromHtml } from './helpers/novice-resumes.mjs';

const BASE_DB = process.env.PLAINHAND_TEST_DATABASE_URL;
if (!BASE_DB) { console.error('Set PLAINHAND_TEST_DATABASE_URL (a disposable Postgres; a fresh database is created and dropped).'); process.exit(2); }
const OUT = path.resolve(process.env.HOSTED_JOURNEY_OUT || 'output/hosted-novice-journey');
const SITE = 'https://plainhand.test';
const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const SCAN_TEXT = 'Lena Fischer\nMinneapolis, MN · (612) 555-0139 · lena.fischer@example.com\nEXPERIENCE\nDental Hygienist, Northside Family Dental    2017 – Present\n- Cleaned and examined teeth for about 12 patients a day\nEDUCATION\nA.A.S. Dental Hygiene, Example Technical College, 2017';
const summary = { steps: [], simulated: ['Supabase sign-in (session created directly)', 'Claude (a real MCP client through the real OAuth flow, answering steps with fixture answers)'] };
let shotNumber = 0;
const say = text => console.log(`[hosted-journey] ${text}`);
const step = (name, detail = '') => { summary.steps.push({ name, detail }); say(name + (detail ? ` (${detail})` : '')); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

await rm(OUT, { recursive: true, force: true });
await mkdir(path.join(OUT, 'screenshots'), { recursive: true });
const shot = (page, name) => page.screenshot({ path: path.join(OUT, 'screenshots', `${String(++shotNumber).padStart(2, '0')}-${name}.png`), fullPage: true });

// ── A fresh database, the production handler, TLS ─────────────────────────────
const admin = connect(BASE_DB, { max: 1 });
const dbName = 'plainhand_journey_' + randomBytes(5).toString('hex');
await admin.unsafe(`create database ${dbName}`);
const dbUrl = new URL(BASE_DB); dbUrl.pathname = '/' + dbName;
const sql = connect(dbUrl.href, { max: 4 });
await sql.unsafe(await readFile(new URL('../plainhand/cloud/schema.sql', import.meta.url), 'utf8'));
const tls = await mkdtemp(path.join(tmpdir(), 'plainhand-hosted-journey-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(tls, 'key.pem'), '-out', path.join(tls, 'cert.pem'), '-days', '1', '-subj', '/CN=plainhand.test', '-addext', 'subjectAltName=DNS:plainhand.test'], { stdio: 'ignore' });
const env = { DATABASE_URL: dbUrl.href, SITE_URL: SITE, SESSION_SECRET: 's'.repeat(40), SUPABASE_URL: 'https://unused.example.invalid', SUPABASE_PUBLISHABLE_KEY: 'fixture', SUPABASE_SECRET_KEY: 'fixture', CRON_SECRET: 'c'.repeat(40), PLAINHAND_DATABASE_BACKUP_DAYS: '7' };
const script = `import http from 'node:http'; import https from 'node:https'; import { readFileSync } from 'node:fs';
  import { buildHandler } from './api/index.mjs';
  const [envJson, tls] = process.argv.slice(1);
  const handler = await buildHandler(JSON.parse(envJson));
  const secure = https.createServer({ key: readFileSync(tls + '/key.pem'), cert: readFileSync(tls + '/cert.pem') }, handler);
  const plain = http.createServer(handler);
  secure.listen(0, '127.0.0.1', () => plain.listen(0, '127.0.0.1', () => process.send({ https: secure.address().port, http: plain.address().port })));`;
const child = spawn(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(env), tls], { cwd: new URL('..', import.meta.url), stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
let serverLog = ''; child.stdout.on('data', c => { serverLog += c; }); child.stderr.on('data', c => { serverLog += c; });
const ports = await new Promise((resolve, reject) => { child.once('message', resolve); child.once('exit', code => reject(new Error(`The hosted handler exited (${code}):\n${serverLog}`))); });
// Claude's side talks to the same server; its requests carry no browser Origin.
const API = `http://127.0.0.1:${ports.http}`;

const accounts = createAccounts({ sql }), sessions = createSessions({ sql });
const userId = randomUUID();
await accounts.upsert({ userId, email: 'lena.fischer@example.com' });
const sessionValue = await sessions.create(userId);
const workspace = accounts.workspaceFor(userId);

const browser = await chromium.launch({ headless: true, args: [`--host-resolver-rules=MAP plainhand.test 127.0.0.1:${ports.https}`] });
const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: SITE });
await context.addCookies([{ name: '__Host-plainhand_session', value: sessionValue, domain: 'plainhand.test', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
// Anything that opens Claude itself is answered here: the person's Claude tab, and the
// OAuth callback (whose code Claude's servers would receive).
let callback = null;
// A redirect to the callback is not routed, so it is also read from the request event.
context.on('request', request => { if (request.url().startsWith(CLAUDE_CALLBACK)) callback = new URL(request.url()); });
await context.route('https://claude.ai/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Claude (simulated)</title><p>Claude (simulated)</p>' }));
const errors = [];
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(30000);

// ── Claude, simulated: the OAuth flow a connector really follows, then MCP ────
const b64url = bytes => Buffer.from(bytes).toString('base64url');
async function claudeConnects() {
  const registered = await (await fetch(API + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) })).json();
  assert.ok(registered.client_id, JSON.stringify(registered));
  const verifier = b64url(randomBytes(32)), challenge = b64url(createHash('sha256').update(verifier).digest());
  const state = b64url(randomBytes(12));
  const query = new URLSearchParams({ response_type: 'code', client_id: registered.client_id, redirect_uri: CLAUDE_CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', state, scope: 'plainhand', resource: SITE + '/mcp' });
  // Claude opens Plainhand's sign-in page in the person's browser, where they press Allow.
  callback = null;
  const tab = await context.newPage();
  await tab.goto(`${SITE}/oauth/authorize?${query}`);
  await shot(tab, 'claude-asks-to-connect');
  await tab.getByRole('button', { name: 'Allow' }).click();
  for (let i = 0; i < 100 && !callback; i++) await sleep(100);
  assert.ok(callback, 'Allow sent the person back to Claude');
  assert.equal(callback.searchParams.get('state'), state);
  await tab.close();
  const token = await (await fetch(API + '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: callback.searchParams.get('code'), redirect_uri: CLAUDE_CALLBACK, client_id: registered.client_id, code_verifier: verifier, resource: SITE + '/mcp' }) })).json();
  assert.match(token.access_token || '', /^pha_/, JSON.stringify(token));
  const client = new Client({ name: 'claude-simulated', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(API + '/mcp'), { requestInit: { headers: { authorization: 'Bearer ' + token.access_token } } }));
  await client.listTools(); // what Claude does once the connector is added
  return { client, clientId: registered.client_id };
}
const call = async (client, name, args = {}) => { const result = await client.callTool({ name, arguments: args }); assert.ok(!result.isError, `${name}: ${result.content?.map(c => c.text).join(' ')}`); return result; };
// The fixture answers quote Plainhand's fixture candidate; a real Claude quotes this person's
// own sources. Every evidence quote is replaced by an exact line from the step's sources.
function groundQuotes(result, data) {
  const sources = (data?.context?.sources || []).filter(source => typeof source.text === 'string');
  const lines = sources.flatMap(source => source.text.split('\n').map(line => ({ sourceId: source.id, quote: line.trim() }))).filter(line => line.quote.length >= 12);
  if (!lines.length) return result;
  let next = 0;
  const walk = value => {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== 'object') return value;
    if (typeof value.quote === 'string' && 'sourceId' in value) { const line = lines[next++ % lines.length]; return { ...value, sourceId: line.sourceId, quote: line.quote }; }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]));
  };
  return walk(result);
}
// "Use Plainhand to …": start the task and answer each step, as Claude does.
async function claudeRuns(client, kind, args = {}) {
  let outcome = (await call(client, 'start_task', { kind, ...args })).structuredContent;
  for (let i = 0; i < 20 && outcome.status === 'step'; i++) {
    const result = groundQuotes(await fixtureAgent('connector', outcome.step.instruction, outcome.step.data), outcome.step.data);
    outcome = (await call(client, 'submit_step', { taskId: outcome.taskId, stepId: outcome.step.stepId, result })).structuredContent;
    if (process.env.HOSTED_JOURNEY_DEBUG) say(`step ${i}: ${outcome.status} ${outcome.step?.purpose || ''} ${JSON.stringify({ ...outcome, step: { ...outcome.step, instruction: undefined, data: Object.keys(outcome.step?.data || {}) } }).slice(0, 900)}`);
  }
  assert.equal(outcome.status, 'done', JSON.stringify(outcome).slice(0, 600));
  return outcome;
}

let claude;
try {
  // 1. Signed in, first screen.
  await page.goto(SITE);
  await page.getByRole('heading', { name: 'Get started', exact: true }).waitFor();
  await shot(page, 'first-screen');
  step('1 Signed in to a fresh account: Get started is the first screen');

  // 2. Resume: a scan, before Claude is connected. No dead end, nothing sent.
  const scanned = await scannedPdfFromHtml(browser, fixtureHtml(NAMES.scanned));
  await page.getByRole('button', { name: 'Continue setup' }).click();
  await page.getByLabel('Full name', { exact: true }).fill('Lena Fischer');
  await page.getByLabel(/^Upload a PDF, Word/).setInputFiles({ name: 'lena-resume-scan.pdf', mimeType: 'application/pdf', buffer: scanned });
  await page.getByText(/Claude isn’t connected yet\. Connect Claude/).waitFor();
  const heldFiles = async () => (await sql`select count(*)::int as n from plainhand.resume_scans where user_id = ${userId} and content is not null`)[0].n;
  assert.equal(await heldFiles(), 0, 'nothing is held before the person says yes');
  await shot(page, 'scan-before-claude');
  step('2 Scanned resume before Claude is connected: says how to connect, or use Google Docs; nothing sent');

  // 3. Connect Claude: the three steps, the real OAuth flow, Connected by itself.
  await page.getByRole('button', { name: 'Connect Claude' }).click();
  await page.getByRole('heading', { name: 'Connect Claude', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Copy link' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), SITE + '/mcp');
  await page.getByText('Waiting for Claude…').waitFor();
  await shot(page, 'connect-waiting');
  claude = await claudeConnects();
  await page.getByText('Connected', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByText(/Claude has reached Plainhand\. It hasn’t done a step yet/).waitFor();
  await shot(page, 'connect-connected');
  const grants = await sql`select c.redirect_uris from plainhand.oauth_grants g join plainhand.oauth_clients c on c.client_id = g.client_id where g.user_id = ${userId} and g.revoked_at is null`;
  step('3 Connect Claude: link copied, Allow pressed in the browser, page turned Connected by itself', JSON.stringify(grants.map(g => g.redirect_uris)));

  // 4. The scan again, now read by Claude after the person says yes.
  await page.goto(SITE + '/#profile');
  await page.locator('#resume-file').setInputFiles({ name: 'lena-resume-scan.pdf', mimeType: 'application/pdf', buffer: scanned });
  await page.getByText('This PDF looks like a scan or a photo').waitFor();
  await page.getByRole('button', { name: 'Read it with Claude' }).click();
  await page.getByText('Waiting for Claude…').waitFor();
  await shot(page, 'scan-waiting-for-claude');
  // Claude gets the scan code in the message the page opens it with.
  const scanHref = await page.getByRole('link', { name: 'Open in Claude', exact: true }).getAttribute('href');
  const scanCode = decodeURIComponent(new URL(scanHref).searchParams.get('q')).match(/Scan code: ([0-9a-f-]{36})$/)[1];
  const pictures = await call(claude.client, 'read_scanned_resume', { scanId: scanCode });
  const images = pictures.content.filter(part => part.type === 'image');
  assert.equal(images.length, 1, 'one page picture');
  await call(claude.client, 'save_scanned_resume_text', { scanId: pictures.structuredContent.scanId, text: SCAN_TEXT });
  await page.locator('#profile-resume').waitFor();
  for (let i = 0; i < 100 && !/Dental Hygienist/.test(await page.locator('#profile-resume').inputValue()); i++) await sleep(200);
  assert.match(await page.locator('#profile-resume').inputValue(), /Dental Hygienist, Northside Family Dental/);
  assert.equal((await workspace.load()).profile.resume, '', 'nothing saved until the person saves');
  await shot(page, 'scan-text-to-check');
  await page.getByLabel(/^Roles you.re looking for/).fill('Dental hygienist');
  await page.getByRole('button', { name: 'Save my profile' }).click();
  for (let i = 0; i < 50 && !(await workspace.load()).profile.resume; i++) await sleep(200);
  assert.match((await workspace.load()).profile.resume, /Dental Hygienist/);
  assert.equal(await heldFiles(), 0, 'the scan file is gone');
  const [kept] = await sql`select status, text is null as no_text from plainhand.resume_scans where user_id = ${userId}`;
  assert.deepEqual({ ...kept }, { status: 'done', no_text: true }, 'only the status is kept, no file and no text');
  step('4 Scan read by Claude after consent (one page picture), checked and saved; file deleted', `${Buffer.from(images[0].data, 'base64').length} byte PNG`);

  // 5. Target roles (if the profile form did not have them), then a role.
  if (!(await workspace.load()).profile.roles) { await workspace.saveProfile({ ...(await workspace.load()).profile, roles: 'Dental hygienist' }, (await workspace.load()).revision); }
  await page.goto(SITE + '/#jobs');
  await page.getByRole('button', { name: 'Add a job', exact: true }).click();
  await page.getByLabel('Company', { exact: true }).fill('Lakeside Dental (fixture)');
  await page.getByLabel('Role', { exact: true }).fill('Dental Hygienist');
  await page.getByLabel('Job description', { exact: true }).fill('FIXTURE POSTING, NOT A REAL EMPLOYER. Lakeside Dental seeks a licensed dental hygienist in Minneapolis to clean and examine teeth, take X-rays, teach patients about home care and keep careful charts. Two or more years of clinical experience preferred. Full time, weekdays.');
  await page.getByLabel('Job posting URL', { exact: true }).fill('https://example.com/jobs/lakeside-dental-hygienist');
  await page.getByRole('button', { name: 'Save role', exact: true }).click();
  await page.getByRole('button', { name: 'Evaluate fit', exact: true }).click();
  await page.getByRole('dialog', { name: 'Open in Claude' }).waitFor();
  const prompt = await page.locator('.handoff-prompt').innerText();
  assert.equal(prompt, 'Use Plainhand to evaluate my fit for Dental Hygienist at Lakeside Dental (fixture).');
  await page.getByRole('link', { name: 'Open in Claude', exact: true }).click();
  await shot(page, 'evaluate-handoff');
  const [job] = (await workspace.load()).jobs;
  await claudeRuns(claude.client, 'evaluate', { jobId: job.id });
  await page.getByRole('button', { name: 'See the evaluation' }).waitFor({ timeout: 20000 });
  await page.getByText(/[.!?] Nothing was sent anywhere\./).waitFor();
  await shot(page, 'evaluate-done');
  await page.getByRole('button', { name: 'See the evaluation' }).click();
  await page.locator('#fit-evidence, .score').first().waitFor();
  await shot(page, 'evaluation');
  step('5 Added a role and handed Evaluate fit to Claude: the dialog showed Done and the evaluation opened', `score ${(await workspace.load()).jobs[0].evaluation?.score}`);

  // 6. Recovery: Claude's access removed, then connected again.
  await page.goto(SITE + '/#workspace');
  const apps = page.getByRole('region', { name: 'Connected apps' });
  await apps.getByText('Claude', { exact: true }).waitFor();
  await shot(page, 'connected-apps');
  await apps.getByRole('button', { name: 'Disconnect' }).click();
  await apps.getByText(/None yet/).waitFor();
  assert.equal((await sql`select count(*)::int as n from plainhand.oauth_grants where user_id = ${userId} and revoked_at is null`)[0].n, 0, 'Disconnect revoked the grant');
  await assert.rejects(claude.client.listTools(), /401|Unauthorized|Sign in/i, 'the old token stops working at once');
  await page.goto(SITE + '/#connections');
  await page.getByText('Claude isn’t connected any more').waitFor();
  await shot(page, 'claude-removed');
  await claude.client.close().catch(() => {});
  claude = await claudeConnects();
  await page.getByText('Connected', { exact: true }).waitFor({ timeout: 15000 });
  step('6 Disconnected Claude from Workspace → Connected apps: its token stopped working, Connections said so; connecting again turned it Connected');

  // 7. The session ends: the next visit offers sign-in, and nothing is lost.
  await sessions.destroyAll(userId);
  await page.goto(SITE);
  await page.waitForURL(/\/signin|\/$/);
  await page.locator('a[href="/signin"]:visible').first().waitFor();
  await shot(page, 'signed-out');
  assert.match((await workspace.load()).profile.resume, /Dental Hygienist/);
  await page.locator('a[href="/signin"]:visible').first().click();
  await page.waitForURL(/\/signin/);
  await shot(page, 'sign-in-page');
  step('7 Session ended: the public page offers Get started → sign-in; the saved profile is still there');

  assert.deepEqual(errors, [], 'no page errors');
  summary.result = 'passed';
} catch (error) {
  summary.result = 'failed'; summary.error = error.stack || String(error);
  console.error(error);
  await shot(page, 'failure').catch(() => {});
  process.exitCode = 1;
} finally {
  await writeFile(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(path.join(OUT, 'server.log'), serverLog);
  await claude?.client.close().catch(() => {});
  await browser.close();
  child.kill('SIGTERM'); await once(child, 'exit').catch(() => {});
  await sql.end(); await admin.unsafe(`drop database if exists ${dbName} with (force)`); await admin.end();
  await rm(tls, { recursive: true, force: true });
}
