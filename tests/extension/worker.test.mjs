import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedApp, testApp } from '../helpers/fixtures.mjs';
import { appFetch, connect, loadExtension } from './browser.mjs';

const PAGE = 'https://northwind.example/careers/ops-analyst', GH = 'https://job-boards.greenhouse.io/northwind/jobs/4012345', EMBED = 'https://boards.greenhouse.io/embed/job_app?for=northwind&token=4012345', HOST = 'https://careers.northwind.example/openings?gh_jid=4012345';
const field = (id, label, type = 'text', extra = {}) => ({ id, label, type, required: true, options: [], filled: false, ...extra });
const FORM = { url: PAGE, title: 'Apply', top: true, frames: [], fields: [field('co0', 'First Name'), field('co1', 'Email', 'email'), field('co2', 'Resume/CV', 'file'), field('co3', 'Password', 'password'), field('co4', 'Desired salary'), field('co5', 'Tell us about a process you improved', 'textarea')] };
const embedded = top => [{ frameId: 0, result: { url: top, top: true, frames: [EMBED], fields: [] } }, { frameId: 4, result: { ...FORM, url: EMBED, top: false } }];

// Chrome's answers are scripted per frame; everything the worker sends to the page is kept.
async function setup(context, { app: options = {}, approved = true, jobUrl = null, reads = [{ frameId: 0, result: FORM }], hold = 'ok', top = {}, fillResult = null, fillDelay = 0, granted, paired = true } = {}) {
  const app = await (approved ? approvedApp : testApp)(options), realFetch = globalThis.fetch;
  if (jobUrl) await app.workspace.update(s => { s.jobs[0].url = jobUrl; });
  const { port } = await app.server.listen([0]), net = appFetch(app, { port }), calls = []; let checks = 0;
  context.after(async () => { globalThis.fetch = realFetch; await app.close(); });
  const executeScript = async ({ target, files, func, args, world }) => {
    if (files) return [];
    const frameId = target.frameIds?.[0] ?? (target.documentIds?.[0] === 'doc-form' ? 4 : 0), reply = result => [{ frameId, result }];
    if (world === 'MAIN') {
      calls.push({ step: func.name === 'installFillInterlock' ? 'hold' : 'release', target, args });
      if (func.name !== 'installFillInterlock') return reply({ blocked: hold?.blocked || 0 });
      if (hold === 'fails' || (hold === 'top-fails' && frameId === 0)) throw new Error('Cannot access contents of the page.');
      return reply(hold === 'busy' ? { ok: false, reason: 'busy' } : true);
    }
    if (!args) {
      calls.push({ step: 'look', target });
      if (top.check === 'throws') throw new Error('Cannot access contents of the page.');
      if (top.check === 'silent') return reply(null);
      return reply({ url: top.urls ? top.urls[Math.min(checks++, top.urls.length - 1)] : reads[0].result.url, challenge: Boolean(top.challenge) });
    }
    if (args[0] === 'read') return [...reads, { frameId: 9, result: null }];
    if (args[0] === 'posting') return [{ frameId: 3, result: { company: 'Ad', title: 'Ad', url: 'https://ads.example/' } }, { frameId: 0, result: { company: 'Tailspin Toys', title: 'Buyer', url: 'https://tailspin.example/jobs/9', description: 'Buy toys.' } }];
    if (args.length === 1) { calls.push({ step: 'mark', ids: args[0] }); return reply(args[0].length); }
    const [fields, answers, , sent, expected] = args; calls.push({ step: 'fill', target, fields, answers, files: sent, expected });
    if (fillDelay) await new Promise(r => setTimeout(r, fillDelay));
    if (fillResult === 'throws') throw new Error('The frame was removed.');
    return reply(fillResult || { filled: fields.map(({ id, label }) => ({ id, label })), skipped: [], failed: [] });
  };
  const extension = await loadExtension({ tab: { id: 7, url: reads[0].result.url }, executeScript, granted });
  if (paired) await connect(extension, app);
  return { app, net, calls, ...extension, steps: () => calls.map(c => c.step), filled: () => calls.find(c => c.step === 'fill'), async fails(type, rx) { const out = await extension.send(type); assert.equal(out.ok, false, JSON.stringify(out.result)); assert.match(out.error, rx); return out.error; } };
}

test('Connecting: the browser and the app show the same number, and the port is found', async context => {
  const s = await setup(context, { app: { resume: false }, approved: false, paired: false }), { code, shown } = await connect(s, s.app);
  assert.equal(code, shown); assert.ok(s.local.token); assert.equal(s.local.site, 'http://127.0.0.1:3212'); assert.equal(s.session.pending, null); assert.deepEqual(s.badge, ['✓']);
  // The app came back on another port: the key follows it, and no other port ever sees it.
  s.net.port = 3215; assert.equal((await s.send('status')).ok, true); assert.equal(s.local.site, 'http://127.0.0.1:3215');
});
test('Connecting: declined, cancelled, and a closed app each say so', async context => {
  const s = await setup(context, { app: { resume: false }, approved: false, paired: false });
  s.net.on = false; await s.fails('connect', /not open on this computer/); s.net.on = true;
  await s.send('connect'); const [request] = (await s.app.run('browsers')).requests; await s.app.run('browsers.decide', { requestId: request.id, allow: false });
  for (let i = 0; i < 60 && !s.session.problem; i++) await new Promise(r => setTimeout(r, 50));
  assert.match((await s.send('connection')).result.problem, /declined/); assert.equal(s.local.token, undefined);
  await s.send('connect'); const after = await s.send('cancel'); assert.deepEqual(after.result, { connected: false, code: null, problem: null });
});
test('A browser revoked in the app forgets its key; Disconnect tells the app', async context => {
  const s = await setup(context), { clients } = await s.app.run('browsers'); await s.app.run('browsers.revoke', { clientId: clients[0].id });
  await s.fails('status', /not connected to Plainhand yet/); assert.equal((await s.send('connection')).result.connected, false); await s.fails('fill-form', /Connect Plainhand first/);
  await connect(s, s.app); await s.send('disconnect'); assert.equal((await s.app.run('browsers')).clients.length, 0); assert.equal(s.local.token, null);
});
test('An older Plainhand on the port is not mistaken for this one', async context => {
  const s = await setup(context, { app: { resume: false }, approved: false, paired: false }), next = globalThis.fetch;
  globalThis.fetch = async (url, o) => new URL(url).pathname.endsWith('/health') ? new Response(JSON.stringify({ ok: true, app: 'plainhand', version: '1.4.5' })) : next(url, o);
  await s.fails('connect', /not open on this computer/);
});
test('Only the popup can start anything', async context => {
  const s = await setup(context), id = chrome.runtime.id;
  for (const sender of [{ id, url: PAGE, tab: { id: 7 } }, { id: 'other', url: 'chrome-extension://other/popup.html' }, {}]) for (const type of ['fill-form', 'submitted', 'connection']) assert.equal((await s.send(type, sender)).ok, false);
  assert.deepEqual(s.calls, []); assert.equal((await s.send('constructor')).ok, false);
});
test('Save this job reads the page itself, not a frame in it', async context => {
  const s = await setup(context, { approved: false }), out = await s.send('save-job'); assert.equal(out.ok, true, out.error); assert.equal(out.result.company, 'Tailspin Toys'); assert.equal(out.result.saved, true);
  assert.equal((await s.send('save-job')).result.saved, false);
});
test('Capture this form works before approval and gives nothing back but counts', async context => {
  const s = await setup(context, { approved: false }), out = await s.send('capture-form'); assert.equal(out.ok, true, out.error);
  assert.match(out.result.text, /Sent \d questions? to Plainhand/); assert.ok(s.app.job().answers.some(a => /process you improved/.test(a.question))); assert.ok(!JSON.stringify(s.app.job().form).includes('Password'));
  assert.ok(!JSON.stringify(out.result).includes('riley')); await s.fails('fill-form', /approve it in Plainhand first/); assert.equal(s.filled(), undefined);
  assert.equal((await s.send('status')).result.captured, true);
});
test('Fill this form sends approved answers and the approved file to that one document, under a hold', async context => {
  const s = await setup(context), before = Date.now(), out = await s.send('fill-form'); assert.equal(out.ok, true, out.error);
  assert.deepEqual(s.steps(), ['hold', 'fill', 'release', 'mark']); const fill = s.filled(), [hold] = s.calls, release = s.calls[2];
  for (const c of [hold, fill, release]) assert.deepEqual(c.target, { tabId: 7, frameIds: [0] });
  assert.ok(hold.args[1].length >= 16); assert.deepEqual(release.args, [hold.args[1]]); assert.ok(fill.expected.interlockDeadline > before && fill.expected.interlockDeadline < fill.expected.holdExpiresAt); assert.equal(fill.expected.expectedUrl, PAGE);
  assert.equal(fill.answers.co0, 'Riley'); assert.equal(fill.answers.co3, undefined); assert.equal(fill.answers.co4, undefined);
  assert.ok(Buffer.from(fill.files.resume.base64, 'base64').equals(await s.app.storage.read(s.app.job().files.resume.path))); assert.match(fill.files.resume.name, /\.pdf$/);
  assert.deepEqual(out.result.left.map(l => l.label), ['Desired salary', 'Tell us about a process you improved']); assert.deepEqual(s.calls[3].ids, ['co4', 'co5']);
});
test('A file that is not the planned one is never handed to the page', async context => {
  const s = await setup(context), next = globalThis.fetch;
  globalThis.fetch = async (url, o) => new URL(url).pathname.endsWith('/file') ? new Response('%PDF-1.4 something else') : next(url, o);
  await s.fails('fill-form', /file changed since this form was planned/); assert.equal(s.filled(), undefined);
});
test('The hold is released whatever happens, and nothing is filled without one', async context => {
  const broken = await setup(context, { fillResult: 'throws' }); await broken.fails('fill-form', /frame was removed/); assert.deepEqual(broken.steps(), ['hold', 'fill', 'release']);
});
for (const [hold, rx, steps] of [['fails', /could not hold this page’s Submit button/, ['hold', 'release']], ['busy', /already filling this page/, ['hold', 'release']], [{ blocked: 1 }, /Entered 3 fields, then stopped: .*so nothing was sent/, ['hold', 'fill', 'release']]]) test(`A hold that ${JSON.stringify(hold)}`, async context => { const s = await setup(context, { hold }); await s.fails('fill-form', rx); assert.deepEqual(s.steps(), steps); });
for (const [reason, error, rx] of [['security-check', 'x', /^Entered 1 field, then stopped at a security check\. Complete it/], ['page-changed', 'This page moved.', /^Entered 1 field, then stopped: This page moved\.$/], ['submit-blocked', 'x', /^Entered 1 field, then stopped: .*tried to send/]]) test(`A fill stopped by ${reason} says how far it got`, async context => { const s = await setup(context, { fillResult: { error, reason, filled: [{ id: 'co0', label: 'First Name' }], skipped: [], failed: [] } }); await s.fails('fill-form', rx); assert.equal(s.steps().at(-1), 'release'); });
test('Two clicks on one tab are one fill', async context => {
  const s = await setup(context, { fillDelay: 80 }), [one, two] = await Promise.all([s.send('fill-form'), s.send('fill-form')]); assert.equal(one.ok, true, one.error); assert.match(two.error, /already filling/); assert.equal(s.steps().filter(x => x === 'fill').length, 1); assert.equal((await s.send('fill-form')).ok, true);
});
test('I submitted this is recorded once', async context => {
  const s = await setup(context), out = await s.send('submitted'); assert.equal(out.result.already, false); assert.ok(s.app.job().submittedAt); assert.equal((await s.send('submitted')).result.already, true); assert.equal((await s.send('status')).result.packet, 'submitted'); await s.fails('fill-form', /marked this application as submitted/);
});

// ── a form embedded in the employer's own page ──────────────────────────────
const frame = (context, options = {}) => setup(context, { jobUrl: GH, app: {}, reads: embedded(options.host || HOST), ...options });
async function approvedFrame(context, options) { const s = await frame(context, options); await s.app.run('studio.save', { jobId: s.app.jobId }).catch(() => {}); await s.app.run('studio.approve', { jobId: s.app.jobId }); return s; }
test('An embedded form fills with both documents held and the page around it checked three times', async context => {
  const s = await approvedFrame(context), out = await s.send('fill-form'); assert.equal(out.ok, true, out.error); assert.deepEqual(s.steps(), ['look', 'hold', 'hold', 'look', 'fill', 'look', 'release', 'release', 'mark']); assert.deepEqual(s.filled().target, { tabId: 7, frameIds: [4] });
});
for (const [name, options, rx] of [
  ['a security check around it', { top: { challenge: true } }, /security check/], ['a page that cannot be checked', { top: { check: 'throws' } }, /could not check the page around/], ['a page that does not answer', { top: { check: 'silent' } }, /could not check the page around/],
  ['a page naming another posting', { host: 'https://careers.northwind.example/openings?gh_jid=4099999' }, /could not confirm that this page embeds/], ['a hold that fails around it', { hold: 'top-fails' }, /could not hold/],
  ['a page that moved before the hold', { host: `${HOST}#/jobs/1`, top: { urls: [`${HOST}#/jobs/2`] } }, /changed since Plainhand read it/], ['a page that moved during the hold', { host: `${HOST}#/jobs/1`, top: { urls: [`${HOST}#/jobs/1`, `${HOST}#/jobs/2`] } }, /changed since Plainhand read it/],
]) test(`Nothing is entered in an embedded form with ${name}`, async context => { const s = await approvedFrame(context, options); await s.fails('fill-form', rx); assert.equal(s.filled(), undefined); assert.equal(s.steps().filter(x => x === 'hold').length, s.steps().filter(x => x === 'release').length); });
test('A page that moves while its form is filled is reported', async context => { const s = await approvedFrame(context, { host: `${HOST}#/jobs/1`, top: { urls: [`${HOST}#/jobs/1`, `${HOST}#/jobs/1`, `${HOST}#/jobs/2`] } }); await s.fails('fill-form', /^Entered 3 fields, then stopped: The page around this form moved/); });
test('Where Chrome names documents, everything goes by name, and an unnamed page is refused', async context => {
  const reads = embedded(HOST); reads[1].documentId = 'doc-form'; const s = await approvedFrame(context, { reads }); await s.fails('fill-form', /lost track of the page around/);
  reads[0].documentId = 'doc-top'; assert.equal((await s.send('fill-form')).ok, true); for (const c of s.calls.filter(c => c.target)) assert.ok(c.target.documentIds && !c.target.frameIds);
});
test('Permission is asked for the application site only, never for a CAPTCHA or advert frame', async context => {
  const reads = [{ frameId: 0, result: { url: HOST, top: true, frames: [EMBED, 'https://www.google.com/recaptcha/api2/anchor', 'https://ads.example/x'], fields: [field('n1', 'Newsletter email', 'email')] } }], s = await setup(context, { approved: false, jobUrl: GH, reads, granted: () => false });
  for (const type of ['capture-form', 'fill-form']) assert.deepEqual((await s.send(type)).result, { needsAccess: ['https://boards.greenhouse.io/*'] });
});
test('The page around a form: same site, or a known site carrying the posting it names', async () => {
  const { ATS_EMBED_HOST, embedsForm, pageKey } = await import('../../extension/background/page-identity.js'), manifest = (await import('../../extension/manifest.json', { with: { type: 'json' } })).default;
  for (const [top, form, expected] of [[HOST, EMBED, true], ['https://careers.northwind.example/openings?gh_jid=1', EMBED, false], ['https://a.example/jobs', 'https://apply.a.example/form/7', true], ['https://a.example/jobs', 'https://forms.b.example/7', false], ['https://a.co.uk/jobs', 'https://b.co.uk/form', false], ['http://a.example/jobs', EMBED, false], ['https://a.example/c?ashby_jid=1b2c', 'https://jobs.ashbyhq.com/a/1b2c/application', true], ['https://a.example/c?token=ABC12', 'https://jobs.a.example/form?token=abc12', false], ['https://a.example/c?job=1&job=2', 'https://jobs.a.example/form?job=1', false]]) assert.equal(embedsForm(top, form), expected, `${top} around ${form}`);
  assert.equal(pageKey('https://a.example/x#apply'), pageKey('https://a.example/x')); assert.equal(pageKey('https://a.example/x#/jobs/1'), pageKey('https://a.example/x#!/jobs/1/')); assert.notEqual(pageKey('https://a.example/x#/jobs/1'), pageKey('https://a.example/x#/jobs/2'));
  // Every site Plainhand may ask for is one it knows, and the other way round.
  const hosts = manifest.optional_host_permissions.map(o => new URL(o.replace('*.', '')).hostname); for (const h of hosts) assert.ok(ATS_EMBED_HOST.test(h)); assert.equal(hosts.length, ATS_EMBED_HOST.source.split('|').length - 1);
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage']); assert.deepEqual(manifest.host_permissions, ['http://127.0.0.1/*']); assert.equal(manifest.content_scripts, undefined);
});
test('A fill always stops writing before its hold could run out', async () => { const { fillDeadline } = await import('../../extension/background/interlock.js'); for (const hold of [2, 10, 300, 4000, 120000]) { const at = 1e6, d = fillDeadline(at, hold); assert.ok(d > at && d < at + hold, String(hold)); } });
