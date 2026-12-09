// After "Take over the browser": the person submits, and Plainhand must stay out of the way,
// notice what happened, and never submit anything itself.
//
//   node --test tests/test-post-submit-handoff.mjs
//
// Sandbox portals only: loopback HTTPS servers that use the real ATS host names (mapped by
// Chromium's --host-resolver-rules), fictional employers and a fictional person. The product's
// own ApplicationBrowser, write guard and submission interlock run unchanged. The "human" is a
// real Playwright click in the window Plainhand opened.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { ApplicationBrowser, HANDED_OVER, guardBrowser } from '../plainhand/jobs.mjs';
import { setSubmissionGuard } from '../plainhand/browser-guard.mjs';
import { ATS_HOSTS } from '../plainhand/jobs.mjs';
import { classifyConfirmation } from '../plainhand/post-submit.mjs';
import { createPlainhand } from '../plainhand-server.mjs';
import { digest } from '../plainhand/store.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { textPdf } from './helpers/hosted-onboarding.mjs';
import { startPortals, PORTALS, HOSTS, ROLE, portalUrl } from './helpers/post-submit-portals.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, { timeout = 15000, step = 100, what = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await wait(step);
  }
}

// ── The pure part: what counts as a confirmation page ─────────────────────────
test('confirmation detection reads address, wording and application ID, and never a form that is still open', () => {
  const yes = (input, ...parts) => { const out = classifyConfirmation(input); assert.equal(out.confirmed, true, JSON.stringify(input)); for (const part of parts) assert.match(out.evidence.join(' '), part); return out; };
  // An address alone counts once Plainhand saw the person's Submit go out.
  yes({ url: 'https://boards.greenhouse.io/acme/jobs/1/confirmation', attempted: true }, /confirmation/);
  yes({ url: 'https://jobs.lever.co/acme/abc/thanks', attempted: true }, /thanks/);
  yes({ url: 'https://example.invalid/careers/applied', attempted: true }, /applied/);
  yes({ url: 'https://example.invalid/apply/confirmation/8F3K2', attempted: true }, /confirmation/);
  // With wording, no Submit needs to have been seen (Resume inspection on a page the person reached alone).
  yes({ url: 'https://boards.greenhouse.io/acme/jobs/1/confirmation', text: 'Thank you for applying to Acme.' }, /confirmation/, /Thank you for applying/);
  yes({ url: 'https://example.invalid/x', text: 'Thank you for applying to Acme.' }, /Thank you for applying/);
  yes({ url: 'https://example.invalid/x', text: 'Your application was successfully submitted.' }, /successfully submitted/);
  yes({ url: 'https://example.invalid/x', text: 'We’ve received your application and will be in touch.' }, /received your application/);
  const lever = yes({ url: 'https://jobs.lever.co/acme/abc/x', text: 'Application submitted! Your application ID is LVR-48211.' }, /LVR-48211/);
  assert.equal(lever.applicationId, 'LVR-48211');
  // Wording on a page that still has a form is a job description, not a confirmation.
  assert.equal(classifyConfirmation({ url: 'https://example.invalid/apply', text: 'Thank you for applying', fieldCount: 4 }).confirmed, false);
  // A job whose title merely contains the word is not a confirmation address.
  assert.equal(classifyConfirmation({ url: 'https://example.invalid/jobs/applied-scientist' }).confirmed, false);
  // Review finding: an ordinary listing whose path contains "success" is not a confirmation,
  // whether or not a Submit was seen, and an address alone with no Submit is not enough.
  for (const attempted of [false, true]) {
    assert.equal(classifyConfirmation({ url: 'https://example.invalid/success/jobs/engineer', text: 'Engineering position', fieldCount: 0, attempted }).confirmed, false);
    assert.equal(classifyConfirmation({ url: 'https://example.invalid/thank-you/careers/roles', text: 'Open roles', attempted }).confirmed, false);
    assert.equal(classifyConfirmation({ url: 'https://example.invalid/jobs/applied/engineer-2', text: 'Engineer', attempted }).confirmed, false);
  }
  assert.equal(classifyConfirmation({ url: 'https://boards.greenhouse.io/acme/jobs/1/confirmation', text: 'Acme careers' }).confirmed, false);
  assert.equal(classifyConfirmation({ url: 'https://example.invalid/success', text: '' }).confirmed, false);
  // An ID with no confirmation around it is not evidence.
  assert.equal(classifyConfirmation({ url: 'https://example.invalid/x', text: 'Application ID is required' }).confirmed, false);
  assert.equal(classifyConfirmation({ url: 'https://example.invalid/x', text: 'Please describe your project.' }).confirmed, false);
});

// ── Browser-level behaviour on the sandbox portals ────────────────────────────
const portals = await startPortals({ slowMs: 4500 });
let launches = 0;
const launch = async () => {
  launches++;
  const browser = await chromium.launch({ headless: true, args: [`--host-resolver-rules=${portals.rules}`, '--no-sandbox'] });
  const create = browser.newContext.bind(browser);
  browser.newContext = async (options = {}) => create({ ignoreHTTPSErrors: true, ...options });
  return browser;
};
const application = new ApplicationBrowser({ launch });
const posts = () => portals.log.filter(entry => entry.method === 'POST').length;
const jobFor = (key, id = key) => ({ id, company: PORTALS[key].company, title: ROLE, url: portalUrl(key, 'apply') });
const pageOf = id => application.sessions.get(id).page;
// The person fills what Plainhand left open (name, email, a file) and ticks the box.
async function fillByHand(page, { phone = '+1 617 555 0142' } = {}) {
  const field = async (selector, value) => { const loc = page.locator(selector).first(); if (await loc.count()) await loc.fill(value); };
  await field('[name=first_name]', 'Test'); await field('[name=last_name]', 'Graduate'); await field('[name=name]', 'Test Graduate');
  await field('[name=email]', 'graduate@example.invalid'); await field('[name=phone]', phone); await field('[name=project]', 'Designed and tested a lightweight chassis.');
  const file = page.locator('input[type=file]').first();
  if (await file.count()) await file.setInputFiles({ name: 'resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fixture') });
  const box = page.locator('[name=attestation]');
  if (await box.count()) await box.check();
}
const pressSubmit = (page, options) => page.getByRole('button', { name: /submit/i }).first().click(options);
const flagOf = page => page.evaluate(() => window.__plainhandBlockSubmission);

test.after(async () => { await application.closeAll().catch(() => {}); await portals.close(); });

test('before Take over, nothing can be sent, not by a script, not by Continue, and the person is told why', async () => {
  const job = jobFor('gh-redirect');
  await application.open(job);
  const page = pageOf(job.id);
  await fillByHand(page);
  // The tick above was a real click; a script that calls submit() right after it would look
  // like the person's own press, so give the page a moment before the script attempts.
  await page.waitForTimeout(1700);
  const before = { posts: posts(), received: portals.received.length };
  // Page-script attempts.
  for (const how of ['form.submit', 'requestSubmit', 'dispatch', 'fetch']) {
    await page.evaluate(async how => {
      const form = document.forms[0];
      try {
        if (how === 'form.submit') form.submit();
        if (how === 'requestSubmit') form.requestSubmit();
        if (how === 'dispatch') form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        if (how === 'fetch') await fetch('/acme/jobs/1001/submit', { method: 'POST', body: new FormData(form) });
      } catch {}
    }, how);
    await page.waitForTimeout(300);
  }
  assert.equal(posts() - before.posts, 0, 'no write reached the portal from any scripted path');
  // Plainhand's own "Continue" click, whose handler tries each way to submit.
  for (const mode of ['submit', 'requestSubmit', 'fetch']) {
    const trap = { id: 'trap-' + mode, company: 'Trap Co', title: ROLE, url: `https://${HOSTS.greenhouse}/acme/jobs/1004/apply?mode=${mode}` };
    await application.open(trap);
    const outcome = await application.advance(trap).catch(error => ({ error: error.message }));
    assert.ok(outcome, 'advance answered');
    await pageOf(trap.id).waitForTimeout(400);
    await application.close(trap.id);
  }
  assert.equal(posts() - before.posts, 0, 'Plainhand clicking Continue sent nothing');
  // The person's own click before Take over: held, and explained in the page and to Plainhand.
  assert.equal((await application.sessionInfo(job.id)).blockedSubmit, false, 'nothing held yet');
  await pressSubmit(page);
  await page.waitForTimeout(500);
  assert.equal(portals.received.length - before.received, 0, 'the held click sent nothing');
  const notice = await page.evaluate(() => { const host = document.getElementById('plainhand-hold-notice'); return host ? { shown: getComputedStyle(host).display !== 'none' } : null; });
  assert.deepEqual(notice, { shown: true }, 'a notice is injected into the employer page');
  assert.equal((await application.sessionInfo(job.id)).blockedSubmit, true, 'the Apply tab can say the click was held');
  await application.close(job.id);
});

test('after Take over only the person’s own click goes through; Plainhand has no way to submit or fill', async () => {
  const job = jobFor('gh-redirect', 'safety');
  await application.open(job);
  const page = pageOf(job.id);
  await fillByHand(page);
  await application.handoff(job.id);
  assert.equal(await flagOf(page), false, 'released for the person');
  const base = { posts: posts(), received: portals.received.length };
  // Every Plainhand path that could touch the form refuses, or only reads.
  await assert.rejects(application.fill(job, {}, null), error => error.message === HANDED_OVER);
  await assert.rejects(application.advance(job), error => error.message === HANDED_OVER);
  await assert.rejects(application.navigate(job, async () => ({ action: 'stop' })), error => error.message === HANDED_OVER);
  await assert.rejects(application.resolveChallenge(job), error => error.message === HANDED_OVER);
  await application.resume(job);
  await application.status(job.id);
  await page.waitForTimeout(500);
  assert.equal(posts() - base.posts, 0, 'reading the page sends nothing');
  assert.equal(await flagOf(page), false, 'Resume inspection does not put the guard back on its own');
  // Still released after a read, so the person's click is not swallowed.
  await pressSubmit(page);
  await until(() => portals.received.length - base.received === 1, { what: 'the person’s submit' });
  assert.equal(portals.received.at(-1).portal, 'gh-redirect');
  // After the person chooses to hold the form again, a click is held once more.
  const again = jobFor('gh-redirect', 'safety-2');
  await application.open(again);
  const second = pageOf(again.id);
  await fillByHand(second);
  await application.handoff(again.id);
  await application.hold(again.id);
  assert.equal(await flagOf(second), true, 'holding again is an explicit choice, and it holds');
  const held = portals.received.length;
  await pressSubmit(second); await second.waitForTimeout(500);
  assert.equal(portals.received.length, held);
  await application.close(job.id); await application.close(again.id);
});

test('Greenhouse-style redirect: the confirmation page is noticed, with the time it was seen', async () => {
  const job = jobFor('gh-redirect', 'gh');
  await application.open(job);
  const page = pageOf(job.id);
  await fillByHand(page);
  await application.handoff(job.id);
  assert.equal((await application.sessionInfo(job.id)).confirmation, null);
  await pressSubmit(page);
  const info = await until(async () => { const i = await application.sessionInfo(job.id); return i.confirmation && i; }, { what: 'confirmation' });
  assert.match(info.confirmation.lines.join(' '), /confirmation|Thank you for applying/);
  assert.ok(Date.parse(info.confirmation.detectedAt) <= Date.now());
  assert.equal(info.sent, true);
  // Resume inspection on that page: no "no form found, reopen the posting", and no re-arming.
  await application.resume(job);
  const status = await application.status(job.id);
  assert.equal(status.state, 'submitted-detected');
  assert.match(status.message, /don’t apply again/i);
  assert.doesNotMatch(status.message, /Open the original posting/);
  assert.equal(await flagOf(page), false);
  await application.close(job.id);
});

test('a listing whose address contains “success”, reached without submitting, is never offered as sent', async () => {
  const job = jobFor('gh-redirect', 'success-listing');
  await application.open(job);
  const page = pageOf(job.id);
  await application.handoff(job.id);
  const base = portals.received.length;
  await page.goto(`https://${HOSTS.greenhouse}/acme/success/jobs/engineer`);
  await page.getByRole('heading', { name: 'Engineering position' }).waitFor();
  // Give the watcher (1 s timer, navigation and page events) several looks.
  await page.waitForTimeout(3500);
  const info = await application.sessionInfo(job.id);
  assert.equal(info.confirmation, null, 'no “Looks like it was sent” for a job listing');
  assert.equal(info.sent, false);
  await application.resume(job);
  const status = await application.status(job.id);
  assert.notEqual(status.state, 'submitted-detected', status.message);
  assert.equal(portals.received.length, base, 'nothing was sent');
  await application.close(job.id);
});

test('Lever-style: the application ID on the confirmation page is captured', async () => {
  const job = jobFor('lever');
  await application.open(job);
  const page = pageOf(job.id);
  await fillByHand(page);
  await application.handoff(job.id);
  await pressSubmit(page);
  const info = await until(async () => { const i = await application.sessionInfo(job.id); return i.confirmation?.applicationId && i; }, { what: 'application ID' });
  assert.match(info.confirmation.applicationId, /^LVR-\d+$/);
  await application.close(job.id);
});

test('Ashby-style: the page swaps in place with no new address, and is still noticed', async () => {
  const job = jobFor('ashby');
  await application.open(job);
  const page = pageOf(job.id);
  const address = page.url();
  await fillByHand(page);
  await application.handoff(job.id);
  await pressSubmit(page);
  const info = await until(async () => { const i = await application.sessionInfo(job.id); return i.confirmation && i; }, { what: 'in-page confirmation' });
  assert.equal(page.url(), address, 'the address did not change');
  assert.match(info.confirmation.lines.join(' '), /successfully submitted/);
  await application.close(job.id);
});

test('a rejected submit is reported as an error, not as sent, and recovers when fixed', async () => {
  const job = jobFor('gh-failing', 'failing');
  await application.open(job);
  const page = pageOf(job.id);
  await fillByHand(page, { phone: '' });
  await application.handoff(job.id);
  await pressSubmit(page);
  const info = await until(async () => { const i = await application.sessionInfo(job.id); return i.validation && i; }, { what: 'the error' });
  assert.match(info.validation.messages.join(' '), /Phone is required/);
  assert.equal(info.confirmation, null, 'nothing looks sent');
  const status = await application.status(job.id);
  assert.equal(status.state, 'submit-error');
  assert.match(status.message, /^The form wasn’t sent\. It shows an error: .*Phone is required/);
  // Fix and send again.
  await page.locator('[name=phone]').fill('+1 617 555 0142');
  await page.locator('input[type=file]').setInputFiles({ name: 'resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fixture') });
  await page.locator('[name=first_name]').fill('Test'); await page.locator('[name=last_name]').fill('Graduate'); await page.locator('[name=email]').fill('graduate@example.invalid');
  await pressSubmit(page);
  const fixed = await until(async () => { const i = await application.sessionInfo(job.id); return i.confirmation && i; }, { what: 'confirmation after the fix' });
  assert.equal(fixed.validation, null);
  await application.close(job.id);
});

test('a slow confirmation is reported as still sending, then as sent', async () => {
  const job = jobFor('gh-slow', 'slow');
  await application.open(job);
  const page = pageOf(job.id);
  await fillByHand(page);
  await application.handoff(job.id);
  await pressSubmit(page, { noWaitAfter: true });
  const sending = await until(async () => { const i = await application.sessionInfo(job.id); return i.submitting && i; }, { what: 'sending state', timeout: 5000, step: 50 });
  assert.equal(sending.confirmation, null);
  assert.equal((await application.status(job.id)).state, 'sending');
  await until(async () => (await application.sessionInfo(job.id)).confirmation, { what: 'the slow confirmation', timeout: 20000 });
  await application.close(job.id);
});

test('a closed window is reported, and Resume inspection does not open a fresh form', async () => {
  const job = jobFor('gh-redirect', 'closing');
  await application.open(job);
  const page = pageOf(job.id);
  await fillByHand(page);
  await application.handoff(job.id);
  const opened = launches;
  await page.close();
  const info = await until(async () => { const i = await application.sessionInfo(job.id); return i.state === 'closed' && i; }, { what: 'closed state' });
  assert.equal(info.confirmation, null);
  assert.equal(await application.resume(job), null, 'nothing is reopened');
  assert.equal(launches, opened, 'no new browser was started');
  const status = await application.status(job.id);
  assert.equal(status.state, 'closed');
  assert.match(status.message, /window was closed/);
  assert.match(status.message, /Open & inspect application/);
  await assert.rejects(application.handoff(job.id), /window was closed/);
  await application.close(job.id);
});

test('an application form embedded in an employer page: frames loaded later follow the handoff, and none is released before it', async () => {
  const browser = await launch();
  try {
    const context = await browser.newContext();
    await guardBrowser(context, HOSTS.lever);
    const page = await context.newPage();
    await page.goto(`https://${HOSTS.lever}/embed-probe`, { waitUntil: 'load' });
    const frame = () => page.frames().find(f => f.url().includes('/jobs/1001/apply'));
    await until(frame, { what: 'embedded form' });
    const blocking = async () => (await until(() => frame()?.evaluate(() => window.__plainhandBlockSubmission).catch(() => undefined) !== undefined, { what: 'flag' }), frame().evaluate(() => window.__plainhandBlockSubmission));
    assert.equal(await blocking(), true);
    // The embedded form moves to its next step before the handoff: still guarded.
    await page.evaluate(() => { const f = document.getElementById('f'); f.src = f.src + '?step=2'; });
    await page.waitForLoadState('load'); await wait(800);
    assert.equal(await blocking(), true, 'a frame that loads before the handoff stays guarded');
    await setSubmissionGuard(context, false, [...ATS_HOSTS, HOSTS.lever]);
    await context.unroute('**/*');
    assert.equal(await blocking(), false);
    // After the handoff the embedded form navigates again: the new document is released too.
    await page.evaluate(() => { const f = document.getElementById('f'); f.src = f.src.replace('step=2', 'step=3'); });
    await wait(1200);
    assert.equal(await blocking(), false, 'a frame that loads after the handoff is released');
    const before = portals.received.length;
    const f = frame();
    for (const [name, value] of [['first_name', 'Test'], ['last_name', 'Graduate'], ['email', 'graduate@example.invalid']]) await f.locator(`[name=${name}]`).fill(value);
    await f.locator('input[type=file]').setInputFiles({ name: 'resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fixture') });
    await f.locator('[name=attestation]').check();
    await f.getByRole('button', { name: /submit/i }).click();
    await until(() => portals.received.length - before === 1, { what: 'the person’s submit inside the frame' });
    // A hold in between puts every frame, including a newly loaded one, back on guard.
    await setSubmissionGuard(context, true, [...ATS_HOSTS, HOSTS.lever]);
    await page.goto(`https://${HOSTS.lever}/embed-probe`, { waitUntil: 'load' });
    await until(frame, { what: 'embedded form again' });
    assert.equal(await blocking(), true, 'guarded again after the guard is switched back on');
  } finally { await browser.close(); }
});

// ── The whole app: confirm, undo, and the window after confirm ────────────────
test('the app: confirming closes the window, records when it was seen, and every way back works', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-post-submit-'));
  const appBrowser = new ApplicationBrowser({ launch });
  const profile = { ...candidate, name: 'Test Graduate', email: 'graduate@example.invalid', phone: '+1 617 555 0142', location: 'Boston, MA' };
  const description = `SANDBOX FIXTURE, NOT A REAL EMPLOYER. A graduate mechanical engineer designs lightweight chassis components and runs physical tests. ${'The role is entry level and reports to the vehicle engineering lead. '.repeat(4)}`;
  const renderer = async (workspace, state, job) => {
    const pdf = `output/cv-${job.id}.pdf`, cover = `output/cover-letter-${job.id}.pdf`, answers = `output/answers-${job.id}.md`;
    await workspace.write(pdf, textPdf({ text: `${state.profile.name} - ${job.title} - designed and tested a lightweight chassis` }));
    await workspace.write(cover, textPdf({ text: `Dear ${job.company}, I would like to bring my design and testing experience to this role.` }));
    await workspace.write(answers, `# ${job.company}\n`);
    return { pdf, pdfHash: digest(await workspace.readBinary(pdf)), artifacts: [pdf, cover, answers] };
  };
  const app = await createPlainhand({ root, providers: fixtureProviders, browser: appBrowser, startFeatures: false, workflowOptions: {
    agent: async (id, instruction, data, options) => instruction.includes('Draft answers for these actual') ? { suggestions: [], questions: [] } : fixtureAgent(id, instruction, data, options),
    verifier: async job => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: job.description || description, checkedAt: new Date().toISOString(), reason: 'Sandbox portal.' }),
    renderer,
  } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (endpoint, input) => {
    const response = await fetch(`${base}/api/${endpoint}`, { method: input === undefined ? 'GET' : 'POST', headers: { 'X-Plainhand-Token': app.token, ...(input === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
    return { status: response.status, data: await response.json().catch(() => ({})) };
  };
  const ok = async (endpoint, input) => { const result = await call(endpoint, input); assert.ok([200, 201, 202].includes(result.status), `${endpoint}: ${JSON.stringify(result.data)}`); return result.data; };
  const task = async (kind, jobId) => { const { taskId } = await ok('tasks', { kind, jobId }); await app.workflow.queue; const t = (await app.workspace.load()).tasks.find(x => x.id === taskId); assert.equal(t.status, 'complete', `${kind}: ${t.message}`); };
  const appPage = id => appBrowser.sessions.get(id).page;
  const job = async id => (await app.workspace.load()).jobs.find(j => j.id === id);
  try {
    const state = await app.workspace.load();
    await ok('profile', { profile, revision: state.revision });
    await ok('provider', { id: 'codex' });
    const { id } = await ok('jobs', { company: PORTALS['gh-redirect'].company, title: ROLE, url: portalUrl('gh-redirect', 'board'), description, location: 'Boston, MA' });
    await task('evaluate', id); await ok('jobs/update', { id, selected: true }); await task('prepare', id); await ok('packet/approve', { id });

    // Autofill stops at final review; the window is Plainhand's and guarded.
    await ok('browser/autofill', { id });
    assert.equal((await job(id)).stage, 'awaiting-user-submit');
    assert.equal((await ok('apply/status', { id })).state, 'open');
    // Resume inspection and Open before Take over never hand the form to the person.
    assert.notEqual((await ok('browser/resume', { id })).observation.state, 'handed-over');
    await ok('browser/handoff', { id });
    const handed = await ok('apply/status', { id });
    assert.equal(handed.state, 'handed-off');
    // Open and Autofill do not quietly take the form back from the person.
    for (const endpoint of ['browser/open', 'browser/autofill', 'browser/resume']) {
      const result = await ok(endpoint, { id });
      assert.equal(result.observation.state, 'handed-over', endpoint);
      assert.match(result.observation.message, /Submit it there yourself/);
    }
    assert.equal(await flagOf(appPage(id)), false, 'the guard stayed off for the person');
    // The person submits.
    const page = appPage(id);
    await page.locator('[name=attestation]').check().catch(() => {});
    await pressSubmit(page);
    const seen = await until(async () => { const s = await ok('apply/status', { id }); return s.confirmation && s; }, { what: 'confirmation through the app' });
    assert.equal((await job(id)).submittedAt, undefined, 'seeing a confirmation never records a submission');
    assert.equal((await job(id)).status, 'Apply');

    // The person confirms: recorded at the time Plainhand saw it, and the window closes.
    const confirmed = await ok('jobs/update', { id, status: 'Applied', confirmSubmitted: true });
    assert.ok(confirmed.undoToken, 'the confirmation can be undone for ten minutes');
    let record = await job(id);
    assert.equal(record.status, 'Applied'); assert.equal(record.stage, 'submitted');
    assert.equal(record.submittedAtBasis, 'detected');
    assert.equal(record.submittedAt, seen.confirmation.detectedAt);
    assert.ok(Date.parse(record.confirmedAt) >= Date.parse(record.submittedAt));
    assert.equal(appBrowser.sessions.has(id), false, 'the application window is closed after confirming');
    assert.equal((await call('browser/open', { id })).status, 400, 'a duplicate cannot be started');

    // 1) The ten-minute undo puts the job back exactly where it was.
    await ok('action/undo', { undoToken: confirmed.undoToken });
    record = await job(id);
    assert.equal(record.status, 'Apply'); assert.equal(record.stage, 'awaiting-user-submit');
    for (const key of ['submittedAt', 'submittedPacket', 'submissionSource', 'submittedAtBasis', 'confirmedAt']) assert.equal(record[key], undefined, key);
    assert.equal(record.statusHistory.at(-1).reason, 'not-submitted');
    assert.match(await app.workspace.read('data/applications.md'), /\| Apply \|/);
    assert.equal((await call('apply/status', { id })).data.state, 'none');
    // Browser help works again (a fresh window; the old one was closed).
    await ok('browser/open', { id });
    await appBrowser.close(id);

    // 2) Confirm with nothing detected: the day it was confirmed, labelled as that.
    await ok('jobs/update', { id, status: 'Applied', confirmSubmitted: true });
    record = await job(id);
    assert.equal(record.submittedAtBasis, 'confirmed');
    assert.equal(record.submittedAt, record.confirmedAt);

    // 3) "I haven't submitted yet" (always available), recorded in the status history.
    assert.equal((await call('jobs/unsubmit', { id })).status, 200);
    record = await job(id);
    assert.equal(record.status, 'Apply'); assert.equal(record.stage, 'awaiting-user-submit');
    assert.equal(record.submittedAt, undefined); assert.equal(record.submittedPacket, undefined);
    assert.deepEqual(record.statusHistory.at(-1), { from: 'Applied', to: 'Apply', at: record.statusHistory.at(-1).at, reason: 'not-submitted' });
    assert.equal((await call('jobs/unsubmit', { id })).status, 400, 'nothing left to take back');
    assert.notEqual((await job(id)).stage, 'submitted');

    // 4) Setting the status back to Apply by hand heals the same way; an agent may not.
    await ok('jobs/update', { id, status: 'Applied', confirmSubmitted: true });
    await assert.rejects(app.registry.run('jobs.setStatus', { jobId: id, status: 'Apply' }, { actor: 'mcp' }), /Only you can take that back/);
    await assert.rejects(app.registry.run('jobs.unconfirmSubmitted', { jobId: id }, { actor: 'mcp' }), /yours to do/);
    assert.equal((await job(id)).status, 'Applied', 'an agent cannot reopen a sent application');
    await ok('jobs/update', { id, status: 'Apply' });
    record = await job(id);
    assert.equal(record.status, 'Apply'); assert.equal(record.submittedAt, undefined); assert.equal(record.stage, 'awaiting-user-submit');
    assert.equal((await call('browser/open', { id })).status, 200, 'browser help is not locked out');
    await appBrowser.close(id);

    // 5) A window the person closed is reported in plain words by the app, never reopened.
    await ok('browser/autofill', { id });
    await ok('browser/handoff', { id });
    await appPage(id).close();
    const opened = launches;
    const resumed = await ok('browser/resume', { id });
    assert.equal(resumed.observation.state, 'closed');
    assert.match(resumed.observation.message, /window was closed/);
    assert.equal(launches, opened, 'Resume inspection did not start a new window');
    const lost = await call('browser/handoff', { id });
    assert.equal(lost.status, 400);
    assert.match(lost.data.error, /window was closed/);
    assert.doesNotMatch(lost.data.error, /Inspect the form again\. Your packet or browser session changed/);
    assert.equal((await ok('apply/status', { id })).state, 'closed');
  } finally {
    await app.close().catch(() => {});
    await appBrowser.closeAll().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
