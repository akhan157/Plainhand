// Runs inside the smoke app: a made-up candidate edits a resume that overflows, fits it to
// one page, saves and approves. Everything goes through the window, the way a person would.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const BULLETS = Array.from({ length: 46 }, (_, i) => `• Reviewed carrier invoice batch ${i + 1} and wrote up what was wrong with it for the finance team.`).join('\n');
const RESUME = `Riley Example\nAustin, TX | riley@example.com | (512) 555-0142\n\nSUMMARY\nOperations analyst who turns messy data into decisions.\n\nEXPERIENCE\nSenior Operations Analyst    Jan 2021 – Present\nFabrikam Logistics, Austin, TX\n• Cut late deliveries by 18% by rebuilding the routing model in Python.\n${BULLETS}\n\nSKILLS\nTools: Python, SQL, Tableau\n`;

module.exports = async ({ main, connection, log }) => {
  const within = (work, what, ms = 10000) => { let timer; return Promise.race([work, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`No answer: ${what}`)), ms); })]).finally(() => clearTimeout(timer)); };
  const run = code => within(main.webContents.executeJavaScript(`(async () => { ${code} })()`), code.slice(0, 80));
  const act = async (action, input = {}) => { const out = await run(`const r = await fetch('/api/do', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ action, input }))} }); return r.json();`); if (out.error) throw new Error(`${action}: ${out.error}`); return out.result; };
  const until = async (what, code, ms = 15000) => { const end = Date.now() + ms; for (;;) { const value = await run(code).catch(() => null); if (value) return value; if (Date.now() > end) throw new Error(`Waited too long: ${what}. ${await run('return document.body.innerText.slice(0, 600)')}`); await new Promise(r => setTimeout(r, 60)); } };
  const step = text => log(`  ${text}`);
  const FRAME = "const d = document.querySelector('.canvas iframe').contentDocument;", METER = "return document.querySelector('.meter')?.textContent";
  const press = async label => { await until(`button ${label}`, `const b = [...document.querySelectorAll('button,a.button')].find(b => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled); if (!b) return false; b.click(); return true;`); };
  const key = (keyCode, modifiers = []) => { for (const type of ['keyDown', 'keyUp']) main.webContents.sendInputEvent({ type, keyCode, modifiers }); };
  const shot = async name => {
    if (!process.env.PLAINHAND_SMOKE_SHOTS) return;
    const dbg = main.webContents.debugger; if (!dbg.isAttached()) dbg.attach('1.3');
    await new Promise(r => setTimeout(r, 250));
    const { data } = await within(dbg.sendCommand('Page.captureScreenshot', { format: 'png' }), `picture of ${name}`);
    await fs.writeFile(path.join(process.env.PLAINHAND_SMOKE_SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
  };
  main.webContents.on('console-message', event => { if (event.level === 'error') log(`  console: ${event.message}`); });
  if (process.env.PLAINHAND_SMOKE_SHOTS) { main.webContents.debugger.attach('1.3'); await main.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false }); }
  main.focus(); main.webContents.focus();
  const go = hash => run(`location.hash = ${JSON.stringify(`#/${hash}`)};`);

  await until('the first page', "return document.querySelector('h1')?.textContent.includes('Start with your resume')"); await shot('welcome');
  const read = await act('resume.import', { name: 'riley.txt', text: RESUME }); assert.equal(read.facts, 49);
  const { jobId } = await act('jobs.add', { company: 'Northwind Freight', title: 'Operations Analyst', location: 'Austin, TX', url: 'https://northwind.example/careers/ops-analyst', description: 'Northwind Freight moves produce across Texas. We are hiring an analyst with SQL and Python to help dispatch plan routes for 40 trucks.' });
  await act('jobs.start-blank', { jobId });
  await go(`studio/${jobId}/resume`);
  await until('the page', `${FRAME} return d.querySelectorAll('li[data-node]').length > 40`);
  assert.match(await until('the overflow meter', `const t = document.querySelector('.meter')?.textContent; return /Overflow/.test(t) && t`), /Overflow: \+\d+ lines?/); await shot('studio-overflow');
  step('Overflow is shown');
  // What is on screen must be what gets printed: readable, and broken at the same line.
  const same = async (kind, what) => {
    const seen = await run(`${FRAME} const lines = [...d.querySelectorAll('.page :is(h2,.head,li,p)')].filter(e => e.dataset.sheet !== '0'), first = d.querySelector('[data-node]'), r = first.getBoundingClientRect(); return { pages: d.querySelectorAll('.ph-sheet').length, over: lines.map(e => e.textContent).join(' ').replace(/\\s+/g, ' ').slice(0, 60), readable: d.elementFromPoint(r.left + 20, r.top + r.height / 2) === first, font: d.defaultView.getComputedStyle(d.body).fontSize };`);
    const { pages, overflow } = await act('studio.measure', { jobId, kind }); assert.ok(seen.readable, `${what}: the text can be seen and clicked`); assert.equal(seen.pages, pages, `${what}: as many sheets as the PDF has pages`);
    const shown = await run("return Number(document.querySelector('.meter').textContent.match(/\\+(\\d+)/)?.[1] || 0)"); assert.equal(shown, overflow, `${what}: the meter shows the PDF's own count`);
    const guess = await run(`${FRAME} return [...d.querySelectorAll('.page :is(h2,.head,li,p)')].filter(e => e.dataset.sheet !== '0').reduce((n, e) => n + Math.max(1, Math.round(e.getBoundingClientRect().height / (parseFloat(d.defaultView.getComputedStyle(e).lineHeight) || 16))), 0)`); assert.ok(Math.abs(guess - overflow) <= 1, `${what}: the instant count (${guess}) agrees with the PDF (${overflow})`);
  };
  await same('resume', 'overflowing resume'); step('The canvas and the PDF break at the same place');

  // Type into a bullet with real key events.
  const target = await run(`${FRAME} const el = [...d.querySelectorAll('li[data-node]')].find(e => /Cut late/.test(e.textContent)); el.focus(); const s = d.getSelection(); s.selectAllChildren(el); s.collapseToEnd(); return el.dataset.node;`);
  await main.webContents.insertText(' Drivers got home earlier.');
  await until('the edit to be saved', `const r = await fetch('/api/do', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'studio', input: { jobId: '${jobId}' } }) }); const s = (await r.json()).result; return JSON.stringify(s.doc).includes('Drivers got home earlier') && s.assessment.items['${target}'].badge === 'you'`);
  await until('the blue pencil mark', `${FRAME} return d.querySelector('[data-mark="${target}"]')?.textContent.includes('Edited by you')`); await until('the line to be described', "return document.querySelector('.inspector .badge')?.textContent === 'Edited by you' && /Rests on/.test(document.querySelector('.inspector').textContent)"); await shot('studio-edited');
  step('Typed on the page; the line is marked Edited by you');

  const count = () => run(`${FRAME} return d.querySelectorAll('li[data-node]').length`), before = await count();
  key('Enter'); await until('a new line', `${FRAME} return d.querySelectorAll('li[data-node]').length === ${before + 1} && d.activeElement.textContent === 'New line'`);
  await main.webContents.insertText('Ran the weekly dispatch review.'); await until('the new line to be saved', `${FRAME} return [...d.querySelectorAll('li[data-node]')].some(e => e.textContent === 'Ran the weekly dispatch review.') && !document.querySelector('[aria-label="Undo"]').disabled`);
  await new Promise(r => setTimeout(r, 700));
  for (let i = 0; i < 4 && await count() !== before; i++) { await run(`document.querySelector('[aria-label="Undo"]').click()`); await new Promise(r => setTimeout(r, 250)); }
  assert.equal(await count(), before); step('Enter adds a line; undo takes it back');

  const saved = async () => (await act('studio.save', { jobId })).files; const first = await saved();
  await press('Fit to 1 page'); const fitted = await until('one page', "return /Page 1 of 1|still runs over/.test(document.body.innerText) && document.body.innerText.match(/Page 1 of 1|still runs over by \\d+ line/)[0]");
  if (/runs over/.test(fitted)) {
    step(`Fit is honest: ${fitted}s at the tightest style`);
    // Leave lines out with the switches, with no AI involved, until it fits.
    for (let i = 0; i < 40 && !/Page 1 of 1/.test(await run(METER)); i++) { await run("const s = [...document.querySelectorAll('.outline .entry li.line .switch[aria-checked=true]')].at(-1); s.click();"); await new Promise(r => setTimeout(r, 120)); }
  }
  await until('Page 1 of 1', "return /Page 1 of 1/.test(document.querySelector('.meter')?.textContent) && [...document.querySelectorAll('a.button')].some(a => a.textContent === 'PDF')"); await shot('studio-fitted');
  const second = await saved(); assert.equal(second.resumePages, 1); assert.notEqual(second.pdfHash, first.pdfHash); assert.ok(second.current);
  await same('resume', 'fitted resume'); step('One page, and the PDF was rebuilt');

  await go(`studio/${jobId}/letter`); await until('the letter', `${FRAME} return Boolean(d.querySelector('.letter'))`);
  await act('studio.edit', { jobId, kind: 'letter', op: { type: 'insert', into: 'letter', text: 'I would like to talk about how you plan routes for 40 trucks.' } });
  await until('the paragraph', `${FRAME} return /plan routes for 40 trucks/.test(d.body.textContent)`); await shot('studio-letter');
  await same('letter', 'letter'); const third = await saved(); assert.notEqual(third.coverPdfHash, second.coverPdfHash); assert.equal(third.pdfHash, second.pdfHash); step('Editing the letter rebuilt only the letter');
  await press('Approve'); await until('approval', "return document.querySelector('.state.good')?.textContent === 'Approved'");
  const approved = await act('studio', { jobId }); assert.equal(approved.job.packet.packet, 'approved');
  await go(`apply/${jobId}`); await until('the kit', "return /Manual Kit/.test(document.body.innerText)"); await shot('apply');
  const phone = await act('profile.save', { phone: '(512) 555-0199' }); assert.equal(phone.refreshed, 1);
  const after = await act('studio', { jobId }); assert.equal(after.job.packet.packet, 'stale'); assert.notEqual(after.files.pdfHash, third.pdfHash); assert.notEqual(after.files.coverPdfHash, third.coverPdfHash);
  step('A new phone number rebuilt both PDFs and withdrew the approval');

  for (const page of ['jobs', `job/${jobId}`, 'discover', 'record', 'insights', 'settings', 'settings/preferences', 'settings/privacy', 'settings/browsers', 'settings/data', `studio/${jobId}/questions`]) { await go(page); await until(page, "return Boolean(document.querySelector('h1'))"); await shot(page.replace(/\W+/g, '-').replace(/job_\w+/, 'x')); }
  assert.equal((await run("return document.querySelectorAll('.message.bad').length")), 0); step('Every page opens');

  // A browser asks to connect; only the person at the app can say yes.
  const verifier = crypto.randomBytes(32).toString('base64url'), challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const extension = async (route, body, headers = {}) => { const r = await fetch(`${connection.origin}/api/extension/${route}`, { method: body ? 'POST' : 'GET', headers: { Origin: 'chrome-extension://kafecnhjgmknlkcjebangjmbldhokpab', 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) }); return { status: r.status, ...await r.json() }; };
  const asked = await extension('pair/start', { challenge }), number = `${asked.code.slice(0, 3)} ${asked.code.slice(3)}`;
  await until('the number in the app', `return document.querySelector('dialog .code')?.textContent === '${number}'`); await shot('pairing');
  assert.equal((await extension('pair/claim', { requestId: asked.requestId, verifier })).token, undefined);
  await press('The numbers match');
  let token; for (let i = 0; i < 20 && !token; i++) { ({ token } = await extension('pair/claim', { requestId: asked.requestId, verifier })); if (!token) await new Promise(r => setTimeout(r, 150)); }
  assert.equal((await extension('health', null, { Authorization: `Bearer ${token}` })).connected, true); step('A browser connected only after its number was allowed');

  if (process.env.PLAINHAND_SMOKE_SHOTS) {
    await main.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    for (const page of ['jobs', `job/${jobId}`, `studio/${jobId}/resume`, `apply/${jobId}`, 'record', 'settings']) { await go(page); await until(page, "return Boolean(document.querySelector('h1,.canvas iframe'))"); await new Promise(r => setTimeout(r, 400)); await shot(`dark-${page.split('/')[0]}`); }
  }
};
