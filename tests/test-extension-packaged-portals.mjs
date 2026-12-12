// The extension a person installs is the store zip, not the extension/ folder. This test
// builds that zip with scripts/package-extension.mjs, unpacks it, loads it into a real
// Chromium, pairs it with a real local Plainhand, and presses "Fill this page" on five
// application forms on their real hostnames: Greenhouse, Lever, Ashby, Workday and a
// small employer's own careers site (plainhand/test-site-fixtures.mjs, served on loopback).
//
// For each form: the person's approved answers and contact details go in, the approved
// resume PDF is attached where the form takes one, sensitive questions (SSN, date of
// birth, race, disability, pay history) stay empty, and nothing is ever sent.
//
// One stand-in, as in test-extension-local-e2e.mjs: a person grants the extension a site
// with a toolbar click (activeTab) or the optional-permission prompt, which automation
// cannot press. The unpacked copy's manifest lists the five fixture hosts instead. Every
// other byte is the packaged build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createPlainhand } from '../plainhand-server.mjs';
import { fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { digest, now } from '../plainhand/store.mjs';
import { packetIdentity } from '../plainhand/workflow.mjs';
import { FIXTURE_HOSTS, fixtureUrl, startSiteFixtures } from '../plainhand/test-site-fixtures.mjs';
import { PROFILE, RESUME_BYTES, COVER_BYTES } from './extension-fixture.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_QUESTION = 'Describe a relevant project.';
const PROJECT_ANSWER = 'I led the Formula SAE suspension redesign and tested every part on the rig before it went on the car.';
// What scripts/package-extension.mjs leaves out on purpose: docs and the icon source.
const SKIP = new Set(['node_modules', 'README.md', 'icon.svg']);

async function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

// One approved role per portal. url is the posting; applyUrl the form, where they differ.
const PORTALS = {
  greenhouse: { url: fixtureUrl('greenhouse', 'board'), apply: fixtureUrl('greenhouse', 'apply') },
  lever: { url: fixtureUrl('lever', 'board'), apply: fixtureUrl('lever', 'apply') },
  ashby: { url: fixtureUrl('ashby', 'apply'), apply: fixtureUrl('ashby', 'apply') },
  workday: { url: fixtureUrl('workday', 'board'), apply: fixtureUrl('workday', 'apply'), applyUrl: fixtureUrl('workday', 'apply') },
  custom: { url: fixtureUrl('unknown', 'board'), apply: fixtureUrl('unknown', 'apply'), applyUrl: fixtureUrl('unknown', 'apply') },
};

async function seed(workspace) {
  const ids = {};
  const jobs = Object.entries(PORTALS).map(([name, portal]) => {
    const pdf = `output/cv-${name}.pdf`, cover = `output/cover-letter-${name}.pdf`;
    ids[name] = `job-${name}`;
    return {
      id: `job-${name}`, company: 'Acme Robotics', title: `Graduate Mechanical Engineer (${name})`, url: portal.url,
      ...(portal.applyUrl ? { applyUrl: portal.applyUrl } : {}),
      description: 'Design and physically test chassis components.', createdAt: now(), stage: 'approved', selected: true,
      evaluation: { score: 4.5, recommendation: 'apply' }, verification: { state: 'active' },
      packet: { answers: [{ question: PROJECT_QUESTION, answer: PROJECT_ANSWER, evidence: [{ sourceId: 'cv', quote: 'Formula SAE suspension lead' }] }], questions: [], coverLetter: 'Dear Acme…' },
      review: { passed: true, issues: [] }, pdf, artifacts: [pdf, cover, `output/answers-${name}.md`],
    };
  });
  for (const job of jobs) {
    await workspace.write(job.pdf, RESUME_BYTES);
    await workspace.write(job.artifacts[1], COVER_BYTES);
  }
  await workspace.mutate(async state => {
    state.profile = { ...state.profile, ...PROFILE };
    const context = await workspace.context(state);
    for (const job of jobs) {
      job.contextHash = context.hash;
      job.packetJobHash = digest([job.url, job.company, job.title, job.description]);
      job.pdfHash = digest(await workspace.readBinary(job.pdf));
      job.approvedHash = packetIdentity(job);
    }
    state.jobs = jobs;
  });
  return ids;
}

test('the packaged store zip pairs with local Plainhand and fills Greenhouse, Lever, Ashby, Workday and a custom careers form without sending any', { timeout: 300000 }, async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'plainhand-ext-packaged-'));
  const sites = await startSiteFixtures();
  let app, context;
  try {
    // ── The store zip, built and unpacked as a person's browser would install it ──
    const manifestSource = JSON.parse(await readFile(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'));
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'package-extension.mjs'), '--out', temp], { cwd: ROOT, stdio: 'pipe' });
    const zip = path.join(temp, `plainhand-extension-${manifestSource.version}.zip`);
    const extension = path.join(temp, 'extension');
    execFileSync('unzip', ['-q', zip, '-d', extension]);
    const packaged = await listFiles(extension);
    assert.deepEqual(packaged, await listFiles(path.join(ROOT, 'extension')), 'the zip holds every runtime file of the extension folder');
    const referenced = (await readFile(path.join(extension, 'manifest.json'), 'utf8')).match(/"[^"]+\.(?:png|js|html|css)"/g).map(name => name.slice(1, -1));
    for (const file of referenced) assert.ok(packaged.includes(file), `the manifest names ${file}, which the zip lacks`);
    assert.ok(packaged.includes('manifest.json') && packaged.includes('background/service-worker.js') && packaged.includes('vendor/plainhand-vendor.js'));
    const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest, manifestSource, 'the packaged manifest is the shipped one');
    // The only change: the five fixture sites granted, as a person's toolbar click would.
    manifest.host_permissions = [...manifest.host_permissions, ...['greenhouse', 'lever', 'ashby', 'workday', 'unknown'].map(kind => `https://${FIXTURE_HOSTS[kind]}/*`)];
    await writeFile(path.join(extension, 'manifest.json'), JSON.stringify(manifest, null, 2));

    // ── A real local Plainhand with five approved roles ──
    app = await createPlainhand({ root: path.join(temp, 'workspace'), providers: fixtureProviders, startFeatures: false });
    const ids = await seed(app.workspace);
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;

    context = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
      headless: true, channel: 'chromium', ignoreHTTPSErrors: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, `--host-resolver-rules=${sites.rules}`],
    });
    const errors = [];
    let [worker] = context.serviceWorkers();
    worker ||= await context.waitForEvent('serviceworker', { timeout: 20000 });
    const id = new URL(worker.url()).host;

    // ── Pair ──
    const popup = await context.newPage();
    popup.on('pageerror', e => errors.push(`popup: ${e.message}`));
    await popup.goto(`chrome-extension://${id}/popup/popup.html`);
    await popup.locator('#local-advanced summary').click();
    await popup.locator('#local').fill(base);
    await popup.locator('#local').dispatchEvent('change');
    await popup.getByText(/Plainhand is running on this computer/).waitFor();
    const approvalTab = context.waitForEvent('page');
    await popup.getByRole('button', { name: 'Connect to local Plainhand' }).click();
    const approval = await approvalTab;
    await approval.waitForURL(`${base}/extension-connect?request=*`);
    await approval.getByRole('button', { name: 'Connect' }).click();
    await approval.getByText(/^Connected\./).waitFor();
    await popup.getByRole('button', { name: 'Fill this page' }).waitFor({ timeout: 15000 });
    await approval.close();

    const press = async (jobPage, name) => {
      await jobPage.bringToFront();
      await popup.locator('.ok, .error').evaluateAll(nodes => nodes.forEach(n => n.remove()));
      await popup.getByRole('button', { name }).click();
      const note = popup.locator('.ok, .error').first();
      await note.waitFor({ timeout: 30000 });
      return { kind: await note.getAttribute('class'), text: await note.innerText() };
    };
    const fileOf = (page, selector) => page.evaluate(async sel => {
      const file = document.querySelector(sel)?.files?.[0];
      return file ? { name: file.name, type: file.type, text: await file.text() } : null;
    }, selector);
    const value = (page, selector) => page.evaluate(sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      if (el.type === 'radio' || el.type === 'checkbox') return [...document.querySelectorAll(sel)].some(x => x.checked) ? 'checked' : '';
      return el.value;
    }, selector);
    const resume = { name: 'resume.pdf', type: 'application/pdf', text: RESUME_BYTES.toString('utf8') };

    // Per portal: the fields that must be filled, the fields that must stay empty.
    const expectations = {
      greenhouse: { filled: { '#first_name': 'Riley', '#last_name': 'Example', '#email': PROFILE.email, '#project': PROJECT_ANSWER }, empty: ['#sponsorship'], file: '#resume' },
      lever: { filled: { 'input[name="name"]': PROFILE.name, 'input[name="email"]': PROFILE.email, 'textarea[name="comments"]': PROJECT_ANSWER }, empty: ['input[name="ssn"]', 'input[name="dob"]', 'input[name="race"]', 'select[name="disability"]', 'textarea[name="salary"]'], file: 'input[name="resume"]' },
      ashby: { filled: { '#_systemfield_name': PROFILE.name, '#_systemfield_email': PROFILE.email, '#_systemfield_project': PROJECT_ANSWER }, empty: [], file: '#_systemfield_resume' },
      workday: { filled: { '#firstName': 'Riley', '#lastName': 'Example', '#email': PROFILE.email }, empty: ['#source'], file: '#resume' },
      custom: { filled: { '#cf-name': PROFILE.name, '#cf-email': PROFILE.email, '#cf-project': PROJECT_ANSWER }, empty: ['#cf-dob'], file: '#cf-resume' },
    };
    const report = {};
    for (const [name, portal] of Object.entries(PORTALS)) {
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
      await page.goto(portal.apply);
      const result = await press(page, 'Fill this page');
      const expect = expectations[name];
      const got = {};
      for (const selector of Object.keys(expect.filled)) got[selector] = await value(page, selector);
      const left = {};
      for (const selector of expect.empty) left[selector] = await value(page, selector);
      report[name] = { result, got, left, file: await fileOf(page, expect.file), submissions: await page.evaluate(() => window.submissions ?? 0) };
      await page.close();
    }
    // Asserted after every portal ran, so one run reports every portal's outcome.
    const problems = [];
    for (const [name, r] of Object.entries(report)) {
      const expect = expectations[name];
      if (r.result.kind !== 'ok') problems.push(`${name}: the fill reported ${r.result.kind}: ${r.result.text}`);
      else if (!/Filled \d+ fields? for Acme Robotics/.test(r.result.text)) problems.push(`${name}: unexpected fill note: ${r.result.text}`);
      for (const [selector, want] of Object.entries(expect.filled)) if (r.got[selector] !== want) problems.push(`${name}: ${selector} is ${JSON.stringify(r.got[selector])}, expected ${JSON.stringify(want)}`);
      for (const [selector, have] of Object.entries(r.left)) if (have) problems.push(`${name}: sensitive or personal field ${selector} was filled with ${JSON.stringify(have)}`);
      if (JSON.stringify(r.file) !== JSON.stringify(resume)) problems.push(`${name}: resume upload is ${JSON.stringify(r.file)}`);
      if (r.submissions) problems.push(`${name}: the form was submitted ${r.submissions} time(s)`);
    }
    for (const kind of ['greenhouse', 'lever', 'ashby', 'workday', 'unknown']) {
      const posts = sites.postsFor(FIXTURE_HOSTS[kind]);
      if (posts.length) problems.push(`${kind}: ${posts.length} request(s) posted to the portal`);
    }
    const state = await app.workspace.load();
    for (const jobId of Object.values(ids)) if (state.jobs.find(j => j.id === jobId).submittedAt) problems.push(`${jobId}: filling recorded a submission`);
    assert.deepEqual(errors, [], 'no page or popup errors');
    assert.deepEqual(problems, [], JSON.stringify(report, null, 2));
  } finally {
    await context?.close();
    await app?.close();
    await sites.close();
    await rm(temp, { recursive: true, force: true });
  }
});
