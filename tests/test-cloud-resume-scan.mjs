// Hosted scanned resumes (plainhand/cloud/resume-scan.mjs): every write is bound to its scan
// id and refused once that scan was replaced, cancelled, saved or expired; expiry happens
// without the person coming back; nothing is cut off at any page count. The store contract
// runs against the memory store and, with PLAINHAND_TEST_DATABASE_URL, the real Postgres
// table (real concurrency, the database's own "no file once ended" rule). Fictional data.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createScanStore, memoryScanStore, checkScanFile, requestScan, scanPage, scanSettings, SCAN_TTL_MS, SCAN_TOMBSTONE_MS, SCAN_LIMITS } from '../plainhand/cloud/resume-scan.mjs';
import { importResume } from '../plainhand/cloud/resume-import.mjs';
import { handleMcp } from '../plainhand/cloud/mcp.mjs';
import { createRegistry } from '../plainhand/actions.mjs';
import { createStepRunner } from '../plainhand/cloud/steps.mjs';
import { Workspace } from '../plainhand/store.mjs';
import { MemoryStorage } from '../plainhand/storage.mjs';
import { Workflow } from '../plainhand/workflow.mjs';
import { fixtureAgent, candidate } from '../plainhand/test-fixtures.mjs';
import { startHostedFixture } from './helpers/hosted-onboarding.mjs';
import { freshDatabase, skip as noDatabase } from './cloud-test-db.mjs';

const db = freshDatabase();
let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

// A scanner's PDF: one picture per page, each page different, no text layer.
async function scannedPdf(pages) {
  const page = await browser.newPage({ viewport: { width: 816, height: 1056 } });
  try {
    const shots = [];
    for (let n = 1; n <= pages; n++) {
      await page.setContent(`<body style="font:22px serif;padding:60px"><h1>Lena Fischer, page ${n}</h1><p>${'Cleaned and examined teeth for patients. '.repeat(8)}</p><p style="font-size:${40 + n * 6}px">PAGE-MARK-${n}</p></body>`);
      shots.push((await page.screenshot({ type: 'png' })).toString('base64'));
    }
    await page.setContent(shots.map(png => `<div style="page-break-after:always;margin:0"><img src="data:image/png;base64,${png}" style="width:100%"></div>`).join(''));
    return await page.pdf({ format: 'Letter', printBackground: true, margin: { top: 0, bottom: 0, left: 0, right: 0 } });
  } finally { await page.close(); }
}
const pngSize = data => { const png = Buffer.from(data, 'base64'); return { width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.length }; };
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const photo = { name: 'resume.png', kind: 'png', pages: 1, bytes: Buffer.from(PIXEL, 'base64') };

// ── The store contract, for both stores ─────────────────────────────────────────
const clock = { at: Date.parse('2026-12-09T10:00:00Z') };
const now = () => new Date(clock.at);
const stores = [['memory', async () => ({ store: memoryScanStore({ now }), users: [randomUUID(), randomUUID()] })]];
stores.push(['postgres', async () => {
  await db.ready;
  const users = [randomUUID(), randomUUID()];
  for (const id of users) await db.sql`insert into plainhand.accounts (user_id, email) values (${id}, ${id + '@example.invalid'})`;
  return { store: createScanStore({ sql: db.sql, now }), users };
}]);

for (const [name, make] of stores) {
  const skip = name === 'postgres' ? noDatabase : false;

  test(`${name}: a newer scan (another tab) replaces the older one; a late reply for the old one changes nothing`, { skip }, async () => {
    const { store, users: [alice, bob] } = await make();
    const first = await store.request(alice, photo);
    const second = await store.request(alice, { ...photo, name: 'other.png' });
    assert.equal((await store.view(alice, first.id)).status, 'replaced');
    assert.match((await store.view(alice, first.id)).message, /started reading another file/);
    await store.served(alice, first.id, 1); // a page read for the old scan does not count
    assert.deepEqual(await store.save(alice, first.id, 'OLD TEXT'), { ok: false, reason: 'replaced' });
    assert.equal((await store.current(alice)).id, second.id);
    await store.served(alice, second.id, 1);
    assert.equal((await store.save(alice, second.id, 'Lena Fischer')).ok, true);
    assert.equal((await store.view(alice, second.id)).text, 'Lena Fischer');
    assert.equal((await store.view(alice, first.id)).text, undefined);
    // Another person cannot see, save or cancel it.
    assert.equal((await store.view(bob, second.id)).status, 'unknown');
    assert.deepEqual(await store.save(bob, second.id, 'x'), { ok: false, reason: 'unknown' });
    assert.equal((await store.cancel(bob, second.id)).ok, false);
    // A second save for the same scan (a retry, a duplicate reply) changes nothing.
    assert.deepEqual(await store.save(alice, second.id, 'DIFFERENT'), { ok: false, reason: 'read' });
    assert.equal((await store.view(alice, second.id)).text, 'Lena Fischer');
    // The website took the text: it is cleared.
    assert.equal(await store.consume(alice, second.id), true);
    assert.equal((await store.view(alice, second.id)).status, 'done');
    assert.equal((await store.view(alice, second.id)).text, undefined);
  });

  test(`${name}: two replies at once, and cancel racing a reply: exactly one wins, no file is left`, { skip }, async () => {
    const { store, users: [alice] } = await make();
    const scan = await store.request(alice, photo);
    await store.served(alice, scan.id, 1);
    const results = await Promise.all([store.save(alice, scan.id, 'first reply'), store.save(alice, scan.id, 'second reply'), store.save(alice, scan.id, 'third reply')]);
    assert.equal(results.filter(r => r.ok).length, 1, JSON.stringify(results));
    assert.ok(results.filter(r => !r.ok).every(r => r.reason === 'read'));
    const race = await store.request(alice, photo);
    await store.served(alice, race.id, 1);
    const [saved, cancelled] = await Promise.all([store.save(alice, race.id, 'reply'), store.cancel(alice, race.id)]);
    // Either order is fine, as long as the end state is one of them and the file is gone.
    const final = await store.view(alice, race.id);
    assert.ok(['cancelled', 'read'].includes(final.status), final.status);
    if (final.status === 'cancelled') assert.equal(cancelled.ok, true); else assert.equal(saved.ok, true);
    assert.equal(await store.current(alice), null, 'no waiting file is left');
  });

  test(`${name}: several tabs pressing at once leave exactly one scan waiting, and it is the one Claude gets`, { skip }, async () => {
    const { store, users: [alice] } = await make();
    const made = await Promise.all(Array.from({ length: 6 }, (_, i) => store.request(alice, { ...photo, name: `tab-${i}.png` })));
    const views = await Promise.all(made.map(scan => store.view(alice, scan.id)));
    assert.equal(views.filter(view => view.status === 'waiting').length, 1, JSON.stringify(views.map(v => v.status)));
    assert.ok(views.filter(view => view.status !== 'waiting').every(view => view.status === 'replaced'));
    assert.equal((await store.current(alice)).id, views.find(view => view.status === 'waiting').id);
    if (name === 'postgres') {
      // The database itself allows only one.
      await assert.rejects(db.sql`insert into plainhand.resume_scans (id, user_id, name, kind, pages, status, content, expires_at) values (${randomUUID()}, ${alice}, 'x.png', 'png', 1, 'waiting', ${Buffer.from('x')}, now() + interval '1 hour')`, /resume_scans_one_waiting_idx/);
    }
  });

  test(`${name}: cancelled, then Claude replies late: refused, and the file was already gone`, { skip }, async () => {
    const { store, users: [alice] } = await make();
    const scan = await store.request(alice, photo);
    await store.served(alice, scan.id, 1);
    assert.deepEqual(await store.cancel(alice, scan.id), { ok: true, status: 'cancelled' });
    assert.equal(await store.current(alice), null);
    assert.deepEqual(await store.save(alice, scan.id, 'late'), { ok: false, reason: 'cancelled' });
    assert.match((await store.view(alice, scan.id)).message, /cancelled and deleted/);
    // Cancelling twice is not an error for the person: it is already cancelled.
    assert.deepEqual(await store.cancel(alice, scan.id), { ok: false, reason: 'cancelled' });
  });

  test(`${name}: a scan nobody comes back for expires and is deleted by the sweep alone`, { skip }, async () => {
    const { store, users: [alice] } = await make();
    const scan = await store.request(alice, photo);
    await store.served(alice, scan.id, 1);
    clock.at += SCAN_TTL_MS + 1000;
    // The daily job, with no visit from this person.
    const swept = await store.sweep();
    assert.ok(swept.expired >= 1);
    if (name === 'postgres') {
      const [row] = await db.sql`select status, content is null as gone, text is null as no_text from plainhand.resume_scans where id = ${scan.id}`;
      assert.deepEqual({ ...row }, { status: 'expired', gone: true, no_text: true });
    } else assert.equal(store.rows.get(scan.id).content, null);
    assert.deepEqual(await store.save(alice, scan.id, 'too late'), { ok: false, reason: 'expired' });
    assert.match((await store.view(alice, scan.id)).message, /within an hour/);
    // Even the record of it goes after a day.
    clock.at += SCAN_TOMBSTONE_MS;
    await store.sweep();
    assert.equal((await store.view(alice, scan.id)).status, 'unknown');
    // An expired scan can never be read by a late Claude either.
    const late = await store.request(alice, photo);
    clock.at += SCAN_TTL_MS + 1;
    assert.equal(await store.current(alice), null);
    assert.equal((await store.view(alice, late.id)).status, 'expired');
  });

  test(`${name}: text is refused until every page was read, and the missing pages are named`, { skip }, async () => {
    const { store, users: [alice] } = await make();
    const scan = await store.request(alice, { name: 'scan.pdf', kind: 'pdf', pages: 7, bytes: Buffer.from('%PDF-fixture') });
    for (const page of [1, 2, 3, 5]) await store.served(alice, scan.id, page);
    assert.deepEqual(await store.save(alice, scan.id, 'pages 1-3 and 5'), { ok: false, reason: 'unread', missing: [4, 6, 7] });
    for (const page of [4, 6, 7, 7]) await store.served(alice, scan.id, page);
    assert.equal((await store.view(alice, scan.id)).pagesRead, 7);
    assert.equal((await store.save(alice, scan.id, 'all seven pages')).ok, true);
  });
}

test('postgres: the database itself refuses a finished scan that still holds its file', { skip: noDatabase }, async () => {
  await db.ready;
  const user = randomUUID();
  await db.sql`insert into plainhand.accounts (user_id, email) values (${user}, 'x@example.invalid')`;
  await assert.rejects(db.sql`insert into plainhand.resume_scans (id, user_id, name, kind, pages, status, content, expires_at) values (${randomUUID()}, ${user}, 'a.png', 'png', 1, 'cancelled', ${Buffer.from('x')}, now())`, /resume_scans_file_only_while_waiting/);
  await assert.rejects(db.sql`insert into plainhand.resume_scans (id, user_id, name, kind, pages, status, content, expires_at) values (${randomUUID()}, ${user}, 'a.pdf', 'pdf', 11, 'waiting', ${Buffer.from('x')}, now())`, /check/);
  // Deleting the account deletes its scans.
  const store = createScanStore({ sql: db.sql });
  await store.request(user, photo);
  await db.sql`delete from plainhand.accounts where user_id = ${user}`;
  assert.equal((await db.sql`select count(*)::int as n from plainhand.resume_scans where user_id = ${user}`)[0].n, 0);
});

// ── Pages: all of them, or a plain refusal ───────────────────────────────────────
test('a seven-page scan is read in full, one page per call; eleven pages are refused with what to do', { timeout: 120000 }, async () => {
  const seven = await scannedPdf(7);
  const checked = await checkScanFile({ name: 'lena-7-pages.pdf', content: seven.toString('base64') });
  assert.equal(checked.pages, 7);
  assert.deepEqual(await importResume({ name: 'lena-7-pages.pdf', content: seven.toString('base64') }), { text: '', scan: 'pdf', preview: true });
  const scan = { ...checked, content: checked.bytes };
  const sizes = [];
  for (let page = 1; page <= 7; page++) {
    const picture = await scanPage(scan, page);
    assert.equal(picture.mimeType, 'image/png');
    const size = pngSize(picture.data);
    assert.ok(size.width >= 600 && Math.max(size.width, size.height) <= SCAN_LIMITS.longEdge && size.bytes < SCAN_LIMITS.pictureBytes, JSON.stringify(size));
    sizes.push(picture.data.length);
  }
  assert.equal(new Set(sizes).size, 7, 'every page is its own picture');
  await assert.rejects(scanPage(scan, 8), /This scan has 7 pages/);
  const eleven = await scannedPdf(11);
  await assert.rejects(checkScanFile({ name: 'long.pdf', content: eleven.toString('base64') }), /This scan has 11 pages\. Plainhand can have Claude read up to 10 pages\. Import just the pages of your resume/);
  await assert.rejects(importResume({ name: 'long.pdf', content: eleven.toString('base64') }), /This scan has 11 pages/);
});

// ── Through the connector: a seven-page scan, page by page, with its scan id ───────
test('connector: seven pages read in turn, saving early names the missing pages, a replaced scan refuses the late reply', { timeout: 120000 }, async t => {
  const store = memoryScanStore();
  const workspace = new Workspace('scan-mcp', { storage: new MemoryStorage() });
  await workspace.saveProfile(candidate, (await workspace.load()).revision);
  const makeWorkflow = agent => new Workflow(workspace, { agent, verifier: async () => ({ state: 'active' }), scanner: async () => [], renderer: async () => ({}) });
  const context = { workspace, registry: createRegistry({ workspace, workflow: makeWorkflow(fixtureAgent), features: [] }), stepRunner: createStepRunner({ workspace, makeWorkflow }) };
  const userId = randomUUID();
  const server = http.createServer((req, res) => handleMcp(req, res, { ...context, userId, grant: { clientId: 'claude', clientKind: 'claude' }, siteUrl: 'https://plainhand.test', scans: store }).catch(e => { res.writeHead(500); res.end(e.message); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const client = new Client({ name: 'claude-fixture', version: '1' });
  t.after(async () => { await client.close(); await new Promise(resolve => server.close(resolve)); });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`)));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const words = result => result.content.filter(c => c.type === 'text').map(c => c.text).join(' ');

  const scan = await store.request(userId, await checkScanFile({ name: 'lena-7-pages.pdf', content: (await scannedPdf(7)).toString('base64') }));
  const first = await call('read_scanned_resume');
  assert.equal(first.structuredContent.scanId, scan.id);
  assert.deepEqual([first.structuredContent.page, first.structuredContent.pages], [1, 7]);
  assert.match(words(first), /Page 1 of 7\. Next, call read_scanned_resume with page 2/);
  assert.equal(first.content.filter(c => c.type === 'image').length, 1, 'one picture per call');
  for (const page of [2, 3]) assert.ok(!(await call('read_scanned_resume', { page })).isError);
  const early = await call('save_scanned_resume_text', { scanId: scan.id, text: 'pages one to three' });
  assert.equal(early.isError, true);
  assert.match(words(early), /Nothing was saved: you have not read pages 4, 5, 6, 7 yet/);
  for (const page of [4, 5, 6, 7]) {
    const read = await call('read_scanned_resume', { page });
    assert.ok(!read.isError);
    if (page === 7) assert.match(words(read), /That was the last page\. Now call save_scanned_resume_text with this scanId/);
  }
  assert.equal((await call('read_scanned_resume', { page: 8 })).isError, true);
  // The person starts another file in another tab before Claude answers.
  const newer = await store.request(userId, photo);
  const late = await call('save_scanned_resume_text', { scanId: scan.id, text: 'all seven pages' });
  assert.equal(late.isError, true);
  assert.match(words(late), /Nothing was saved\. You started reading another file/);
  assert.equal((await store.view(userId, newer.id)).status, 'waiting');
  assert.equal((await call('save_scanned_resume_text', { scanId: 'not-an-id', text: 'x' })).isError, true);
  // Reading the newer one gives the newer scan id; saving with it works.
  const fresh = await call('read_scanned_resume');
  assert.equal(fresh.structuredContent.scanId, newer.id);
  assert.ok(!(await call('save_scanned_resume_text', { scanId: newer.id, text: 'Lena Fischer' })).isError);
});

// ── The website's routes ────────────────────────────────────────────────────────
test('website: off until the owner states host backup retention; a failed delete is reported; the sweep failing fails the cron', async () => {
  assert.equal(scanSettings({}), null);
  assert.equal(scanSettings({ PLAINHAND_DATABASE_BACKUP_DAYS: 'soon' }), null);
  assert.deepEqual(scanSettings({ PLAINHAND_DATABASE_BACKUP_DAYS: '7' }), { hostBackupDays: 7, ttlMinutes: 60 });
  await assert.rejects(requestScan(memoryScanStore(), randomUUID(), { name: 'a.png', content: PIXEL, consent: true }, null), /isn’t turned on for this website yet/);
  await assert.rejects(requestScan(memoryScanStore(), randomUUID(), { name: 'a.png', content: PIXEL }, { hostBackupDays: 7 }), /only after you say yes/);

  const app = await startHostedFixture();
  try {
    const started = await (await app.request('/api/resume/scan-request', { data: { name: 'a.png', content: PIXEL, consent: true } })).json();
    assert.equal(started.status, 'waiting');
    // The database is unavailable when the person cancels: they are told, and nothing claims the file is gone.
    app.scans.fail = undefined;
    const failing = app.scans.cancel;
    app.scans.cancel = async () => { throw new Error('connection terminated'); };
    const failed = await app.request('/api/resume/scan-cancel', { data: { id: started.id } });
    assert.equal(failed.status, 503);
    assert.deepEqual(await failed.json(), { error: 'Plainhand could not delete the file just now. Press Cancel again in a moment. If it still fails, the file is deleted by itself within a day.', deleted: false });
    assert.equal((await (await app.request('/api/resume/scan?id=' + started.id)).json()).status, 'waiting');
    app.scans.cancel = failing;
    assert.deepEqual(await (await app.request('/api/resume/scan-cancel', { data: { id: started.id } })).json(), { deleted: true, status: 'cancelled' });
    // Bob never sees Alice's scan.
    assert.equal((await (await app.request('/api/resume/scan?id=' + started.id, { user: 'bob' })).json()).status, 'unknown');
    // The daily job sweeps scans; if the sweep fails, the job reports a failure.
    const sweep = app.scans.sweep;
    app.scans.sweep = async () => { throw new Error('database unavailable'); };
    app.env.CRON_SECRET = 'c'.repeat(40);
    const cron = await fetch(app.base + '/api/cron/daily', { headers: { authorization: 'Bearer ' + 'c'.repeat(40) } });
    app.scans.sweep = sweep;
    assert.equal(cron.status, 500);
    assert.deepEqual((await cron.json()).scanSweep, { error: 'database unavailable' });
  } finally { await app.close(); }
});
