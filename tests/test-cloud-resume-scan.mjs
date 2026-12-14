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
import { createScanStore, memoryScanStore, checkScanFile, requestScan, scanPage, scanSettings, SCAN_TTL_MS, SCAN_TOMBSTONE_MS, SCAN_LIMITS, SWEEP_INTERVAL_MS } from '../plainhand/cloud/resume-scan.mjs';
import { importResume } from '../plainhand/cloud/resume-import.mjs';
import { handleMcp } from '../plainhand/cloud/mcp.mjs';
import { createRegistry } from '../plainhand/actions.mjs';
import { createStepRunner } from '../plainhand/cloud/steps.mjs';
import { Workspace } from '../plainhand/store.mjs';
import { MemoryStorage } from '../plainhand/storage.mjs';
import { Workflow } from '../plainhand/workflow.mjs';
import { fixtureAgent, candidate } from '../plainhand/test-fixtures.mjs';
import { startHostedFixture } from './helpers/hosted-onboarding.mjs';
import { picturePdf } from './helpers/novice-resumes.mjs';
import { freshDatabase, skip as noDatabase } from './cloud-test-db.mjs';

const db = freshDatabase();
let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

// A scanner's PDF: one picture per page, each page different, no text layer.
async function scannedPdf(pages) {
  const page = await browser.newPage({ viewport: { width: 816, height: 1056 } });
  try {
    // Render the fictional scans directly. Capturing the compositor between
    // document replacements intermittently fails on hosted Chromium.
    await page.evaluate(async count => {
      document.body.style.margin = '0';
      const canvas = document.createElement('canvas');
      canvas.width = 816;
      canvas.height = 1056;
      const ctx = canvas.getContext('2d');
      for (let n = 1; n <= count; n++) {
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'black';
        ctx.font = 'bold 44px serif';
        ctx.fillText('Lena Fischer, page ' + n, 68, 120);
        ctx.font = '22px serif';
        for (let row = 0; row < 8; row++) {
          ctx.fillText('Cleaned and examined teeth for patients.', 68, 180 + row * 30);
        }
        ctx.font = (40 + n * 6) + 'px serif';
        ctx.fillText('PAGE-MARK-' + n, 68, 540, 680);
        const image = new Image();
        image.src = canvas.toDataURL('image/png');
        await image.decode();
        image.style.cssText = 'display:block;width:100%;break-after:page';
        document.body.append(image);
      }
    }, pages);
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

  test(`${name}: a page read racing a cancel or a replacement never hands out a file that has ended`, { skip }, async () => {
    const { store, users: [alice] } = await make();
    for (const end of ['cancel', 'replace']) {
      const scan = await store.request(alice, photo);
      const [read] = await Promise.all([store.readPage(alice, scan.id, 1), end === 'cancel' ? store.cancel(alice, scan.id) : store.request(alice, photo)]);
      // Either the read came first (it got the file while the scan waited) or it got nothing.
      if (read.ok) assert.ok(read.scan.content?.length > 0); else assert.ok(['cancelled', 'replaced'].includes(read.reason), read.reason);
      const after = await store.readPage(alice, scan.id, 1);
      assert.equal(after.ok, false); assert.equal(after.scan, undefined);
    }
    // Pages outside the scan, and a scan id that is not one.
    const scan = await store.request(alice, photo);
    assert.deepEqual(await store.readPage(alice, scan.id, 2), { ok: false, reason: 'page', pages: 1 });
    await assert.rejects(store.readPage(alice, 'not-an-id', 1), /not known/);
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
  const pictures = [];
  for (let page = 1; page <= 7; page++) {
    const picture = await scanPage(scan, page);
    assert.equal(picture.mimeType, 'image/png');
    const size = pngSize(picture.data);
    assert.ok(size.width >= 600 && Math.max(size.width, size.height) <= SCAN_LIMITS.longEdge && size.bytes < SCAN_LIMITS.pictureBytes, JSON.stringify(size));
    pictures.push(picture.data);
  }
  assert.equal(new Set(pictures).size, 7, 'every page is its own picture');
  await assert.rejects(scanPage(scan, 8), /This scan has 7 pages/);
  const eleven = await scannedPdf(11);
  await assert.rejects(checkScanFile({ name: 'long.pdf', content: eleven.toString('base64') }), /This scan has 11 pages\. Plainhand can have Claude read up to 10 pages\. Import just the pages of your resume/);
  await assert.rejects(importResume({ name: 'long.pdf', content: eleven.toString('base64') }), /This scan has 11 pages/);
});

// ── Through the connector: pages bound to the scan code from the message ───────────
test('connector: two tabs interleaved between pages; each chat reads only its own scan; nothing is cut short', { timeout: 180000 }, async t => {
  const store = memoryScanStore();
  const workspace = new Workspace('scan-mcp', { storage: new MemoryStorage() });
  await workspace.saveProfile(candidate, (await workspace.load()).revision);
  const makeWorkflow = agent => new Workflow(workspace, { agent, verifier: async () => ({ state: 'active' }), scanner: async () => [], renderer: async () => ({}) });
  const context = { workspace, registry: createRegistry({ workspace, workflow: makeWorkflow(fixtureAgent), features: [] }), stepRunner: createStepRunner({ workspace, makeWorkflow }) };
  const userId = randomUUID();
  const server = http.createServer((req, res) => handleMcp(req, res, { ...context, userId, grant: { clientId: 'claude', clientKind: 'claude' }, siteUrl: 'https://plainhand.test', scans: store }).catch(e => { res.writeHead(500); res.end(e.message); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  // Two Claude chats: one opened from tab A's message, one from tab B's.
  const chat = async () => { const client = new Client({ name: 'claude-fixture', version: '1' }); await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`))); return client; };
  const [chatA, chatB] = [await chat(), await chat()];
  t.after(async () => { await chatA.close(); await chatB.close(); await new Promise(resolve => server.close(resolve)); });
  const words = result => result.content.filter(c => c.type === 'text').map(c => c.text).join(' ');
  const images = result => result.content.filter(c => c.type === 'image').length;
  const codeOf = prompt => prompt.match(/Scan code: ([0-9a-f-]{36})$/)[1];

  // Tab A: a seven-page scan. Its chat reads pages 1 to 3.
  const tabA = await store.request(userId, await checkScanFile({ name: 'lena-7-pages.pdf', content: (await scannedPdf(7)).toString('base64') }));
  const codeA = codeOf(tabA.prompt);
  const first = await chatA.callTool({ name: 'read_scanned_resume', arguments: { scanId: codeA } });
  assert.deepEqual([first.structuredContent.scanId, first.structuredContent.page, first.structuredContent.pages], [codeA, 1, 7]);
  assert.match(words(first), /Page 1 of 7\. Next, call read_scanned_resume with this scanId and page 2/);
  assert.equal(images(first), 1, 'one picture per call');
  for (const page of [2, 3]) assert.equal(images(await chatA.callTool({ name: 'read_scanned_resume', arguments: { scanId: codeA, page } })), 1);
  const early = await chatA.callTool({ name: 'save_scanned_resume_text', arguments: { scanId: codeA, text: 'pages one to three' } });
  assert.equal(early.isError, true);
  assert.match(words(early), /Nothing was saved: you have not read pages 4, 5, 6, 7 yet/);

  // Tab B starts another file between A's pages.
  const tabB = await store.request(userId, photo);
  const codeB = codeOf(tabB.prompt);
  // A's chat asks for its next page: refused, and no picture of either file comes back.
  const stale = await chatA.callTool({ name: 'read_scanned_resume', arguments: { scanId: codeA, page: 4 } });
  assert.equal(stale.isError, true);
  assert.equal(images(stale), 0);
  assert.match(words(stale), /Nothing was read\. You started reading another file/);
  // Without a code the chat gets nothing at all (it can never fall back to "the newest" file).
  const noCode = await chatA.callTool({ name: 'read_scanned_resume', arguments: { page: 4 } });
  assert.equal(noCode.isError, true); assert.equal(images(noCode), 0);
  // B's chat reads B; A's late save is refused; B saves.
  const readB = await chatB.callTool({ name: 'read_scanned_resume', arguments: { scanId: codeB } });
  assert.deepEqual([readB.structuredContent.scanId, images(readB)], [codeB, 1]);
  const lateA = await chatA.callTool({ name: 'save_scanned_resume_text', arguments: { scanId: codeA, text: 'all seven pages' } });
  assert.equal(lateA.isError, true);
  assert.match(words(lateA), /Nothing was saved\. You started reading another file/);
  assert.ok(!(await chatB.callTool({ name: 'save_scanned_resume_text', arguments: { scanId: codeB, text: 'Lena Fischer' } })).isError);
  assert.equal((await store.view(userId, codeB)).text, 'Lena Fischer');
  assert.equal((await store.view(userId, codeA)).status, 'replaced');

  // A full seven-page read, then text over the limit: refused whole, never cut.
  const tabC = await store.request(userId, await checkScanFile({ name: 'lena-7-pages.pdf', content: (await scannedPdf(7)).toString('base64') }));
  const codeC = codeOf(tabC.prompt);
  for (let page = 1; page <= 7; page++) {
    const read = await chatA.callTool({ name: 'read_scanned_resume', arguments: { scanId: codeC, page } });
    assert.equal(images(read), 1, `page ${page}`);
    if (page === 7) assert.match(words(read), /That was the last page/);
  }
  assert.equal((await chatA.callTool({ name: 'read_scanned_resume', arguments: { scanId: codeC, page: 8 } })).isError, true);
  const huge = 'Dental Hygienist, Northside Family Dental. '.repeat(Math.ceil((SCAN_LIMITS.text + 10) / 42));
  const tooLong = await chatA.callTool({ name: 'save_scanned_resume_text', arguments: { scanId: codeC, text: huge } });
  assert.equal(tooLong.isError, true);
  assert.match(words(tooLong), new RegExp(`Nothing was saved: the text is ${huge.trim().length.toLocaleString('en-US')} characters, more than the 100,000 Plainhand accepts, and Plainhand never cuts it short`));
  assert.equal((await store.view(userId, codeC)).status, 'waiting', 'the scan still waits for a correct reply');
  const exact = 'x'.repeat(SCAN_LIMITS.text);
  assert.ok(!(await chatA.callTool({ name: 'save_scanned_resume_text', arguments: { scanId: codeC, text: exact } })).isError);
  assert.equal((await store.view(userId, codeC)).text.length, SCAN_LIMITS.text, 'exactly the limit is kept whole');
});

// ── A page that cannot be prepared is never counted as read ───────────────────────
async function connectorFor(store, t, { renderPage } = {}) {
  const workspace = new Workspace('scan-mcp-render', { storage: new MemoryStorage() });
  const makeWorkflow = agent => new Workflow(workspace, { agent, verifier: async () => ({ state: 'active' }), scanner: async () => [], renderer: async () => ({}) });
  const context = { workspace, registry: createRegistry({ workspace, workflow: makeWorkflow(fixtureAgent), features: [] }), stepRunner: createStepRunner({ workspace, makeWorkflow }) };
  const userId = randomUUID();
  const server = http.createServer((req, res) => handleMcp(req, res, { ...context, userId, grant: { clientId: 'claude', clientKind: 'claude' }, siteUrl: 'https://plainhand.test', scans: store, ...(renderPage ? { renderPage } : {}) }).catch(e => { res.writeHead(500); res.end(e.message); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const client = new Client({ name: 'claude-fixture', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`)));
  t.after(async () => { await client.close(); await new Promise(resolve => server.close(resolve)); });
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  return { userId, call };
}
const imagesIn = result => result.content.filter(c => c.type === 'image').length;
const wordsIn = result => result.content.filter(c => c.type === 'text').map(c => c.text).join(' ');

test('a damaged last page: Claude gets an error and no picture, the page is not counted, and saving is refused until it is read', { timeout: 120000 }, async t => {
  const store = memoryScanStore();
  const { userId, call } = await connectorFor(store, t);
  const pdf = picturePdf(3, [3]);
  // The website treats it as a scan (no text, page pictures).
  assert.deepEqual(await importResume({ name: 'damaged.pdf', content: pdf.toString('base64') }), { text: '', scan: 'pdf', preview: true });
  const scan = await store.request(userId, await checkScanFile({ name: 'damaged.pdf', content: pdf.toString('base64') }));
  for (const page of [1, 2]) assert.equal(imagesIn(await call('read_scanned_resume', { scanId: scan.id, page })), 1, `page ${page}`);
  const broken = await call('read_scanned_resume', { scanId: scan.id, page: 3 });
  assert.equal(broken.isError, true);
  assert.equal(imagesIn(broken), 0);
  assert.match(wordsIn(broken), /Nothing was read from page 3, so the text cannot be saved yet: Page 3 of this PDF is damaged/);
  assert.equal((await store.view(userId, scan.id)).pagesRead, 2, 'the failed page is not counted');
  // Claude saves what it has: refused, the original is kept, the person can still cancel.
  const save = await call('save_scanned_resume_text', { scanId: scan.id, text: 'text of pages one and two' });
  assert.equal(save.isError, true);
  assert.match(wordsIn(save), /Nothing was saved: you have not read page 3 yet/);
  assert.equal((await store.view(userId, scan.id)).status, 'waiting');
  assert.ok(store.rows.get(scan.id).content?.length > 0, 'the original file is not deleted');
  // A retry of the damaged page fails the same way; it never turns into a blank page.
  assert.equal(imagesIn(await call('read_scanned_resume', { scanId: scan.id, page: 3 })), 0);
  assert.equal((await store.view(userId, scan.id)).pagesRead, 2);
  assert.deepEqual(await store.cancel(userId, scan.id), { ok: true, status: 'cancelled' });
  // The same file without the damage reads in full.
  const fine = await store.request(userId, await checkScanFile({ name: 'fine.pdf', content: picturePdf(3).toString('base64') }));
  for (const page of [1, 2, 3]) assert.equal(imagesIn(await call('read_scanned_resume', { scanId: fine.id, page })), 1);
  assert.ok(!(await call('save_scanned_resume_text', { scanId: fine.id, text: 'all three pages' })).isError);
});

test('a scan that ends while its page is being prepared gives no picture and does not count the page', async t => {
  const store = memoryScanStore();
  let during = async () => {};
  const { userId, call } = await connectorFor(store, t, { renderPage: async (scan, page) => { await during(scan); return { mimeType: 'image/png', data: PIXEL }; } });
  for (const [label, end] of [['cancelled', scan => store.cancel(userId, scan.id)], ['replaced', () => store.request(userId, photo)]]) {
    const scan = await store.request(userId, photo);
    during = end;
    const read = await call('read_scanned_resume', { scanId: scan.id });
    assert.equal(read.isError, true, label);
    assert.equal(imagesIn(read), 0, `${label}: no picture once the scan ended`);
    assert.match(wordsIn(read), label === 'cancelled' ? /cancelled and deleted/ : /started reading another file/);
    assert.equal((await store.view(userId, scan.id)).pagesRead, 0);
    assert.equal((await store.save(userId, scan.id, 'x')).ok, false);
  }
  // Nothing in the way: the page is counted only after it is ready.
  during = async scan => assert.equal((await store.view(userId, scan.id)).pagesRead, 0, 'not counted before it is ready');
  const scan = await store.request(userId, photo);
  assert.equal(imagesIn(await call('read_scanned_resume', { scanId: scan.id })), 1);
  assert.equal((await store.view(userId, scan.id)).pagesRead, 1);
});

// ── The website's routes ────────────────────────────────────────────────────────
test('the retention promise matches the daily schedule: a file added just before the job is still gone within 25 hours', async () => {
  const { readFile } = await import('node:fs/promises');
  const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(vercel.crons.map(cron => [cron.path, cron.schedule]), [['/api/cron/daily', '0 6 * * *']], 'the clean-up runs once a day at 06:00 UTC');
  assert.equal(SWEEP_INTERVAL_MS, 24 * 3600000);
  assert.equal(scanSettings({ PLAINHAND_DATABASE_BACKUP_DAYS: '7' }).deletedWithinHours, 25);
  // Simulate: daily runs at 06:00 UTC, no other activity on the site.
  const at = { t: Date.parse('2026-12-09T05:30:00Z') };
  const store = memoryScanStore({ now: () => new Date(at.t) });
  const user = randomUUID();
  const scan = await store.request(user, photo);
  const added = at.t;
  for (const run of ['2026-12-09T06:00:00Z', '2026-12-10T06:00:00Z']) { at.t = Date.parse(run); await store.sweep(); if (!store.rows.get(scan.id).content) break; }
  assert.equal(store.rows.get(scan.id).content, null);
  const hours = (at.t - added) / 3600000;
  assert.equal(hours, 24.5, 'deleted at the next day’s 06:00 run, 24.5 h after it was added');
  assert.ok(hours <= 25);
});

test('website: off until the owner states host backup retention; a failed delete is reported; the sweep failing fails the cron', async () => {
  assert.equal(scanSettings({}), null);
  assert.equal(scanSettings({ PLAINHAND_DATABASE_BACKUP_DAYS: 'soon' }), null);
  assert.deepEqual(scanSettings({ PLAINHAND_DATABASE_BACKUP_DAYS: '7' }), { hostBackupDays: 7, ttlMinutes: 60, deletedWithinHours: 25 });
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
    assert.deepEqual(await failed.json(), { error: 'Plainhand could not delete the file just now. Press Cancel again in a moment. If it still fails, it can no longer be used after an hour, and Plainhand’s daily clean-up deletes it.', deleted: false });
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
