// The Android app's in-app fill flow (plainhand/web/ui/native-fill-flow.mjs) against
// the real page helper (extension/content/fill.js + vendor bundle) in Chromium.
// The fake ApplicationBrowser forwards read/fill to the page exactly as the
// Android plugin does (evaluate the helper, return { value }).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { fillOpenPage, planFields, embeddedForm, nativeBrowser, toBase64 } from '../plainhand/web/ui/native-fill-flow.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VENDOR = await readFile(path.join(ROOT, 'extension/vendor/plainhand-vendor.js'), 'utf8');
const FILL = await readFile(path.join(ROOT, 'extension/content/fill.js'), 'utf8');
const PDF = Buffer.from('%PDF-1.4\n% synthetic test resume\n%%EOF\n');

const FORM = `<!doctype html><html><head><title>Apply</title></head><body>
<form id="app" onsubmit="event.preventDefault(); window.__submitted = (window.__submitted || 0) + 1">
  <label for="first">First name</label><input id="first" name="first" required>
  <label for="email">Email</label><input id="email" type="email" name="email" required>
  <label for="why">Why this role?</label><textarea id="why" name="why"></textarea>
  <label for="auth">Are you legally authorized to work in the United States?</label>
  <select id="auth" name="auth" required><option value="">Select</option><option>Yes</option><option>No</option></select>
  <label for="resume">Resume/CV</label><input id="resume" type="file" name="resume" required>
  <button type="submit">Submit application</button>
</form></body></html>`;

function fakeBrowser(page, log) {
  return {
    async setStatus(status) { log.push(['status', status.text]); },
    async navigate({ url }) { log.push(['navigate', url]); },
    async read() {
      await page.addScriptTag({ content: VENDOR }); await page.addScriptTag({ content: FILL });
      return { value: await page.evaluate(() => globalThis.__plainhand.read()) };
    },
    async fill({ request }) {
      // The plugin passes the request through JSON, as here.
      return { value: await page.evaluate(r => globalThis.__plainhand.fill(r), JSON.parse(JSON.stringify(request))) };
    },
  };
}

test('fills the approved answers and resume, leaves the legal question and never submits', { timeout: 60000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => new URL(route.request().url()).hostname === 'employer.example' ? route.fulfill({ contentType: 'text/html', body: FORM }) : route.abort());
    await page.goto('https://employer.example/jobs/42/apply');
    const log = [], calls = [];
    const post = async (pathName, data) => {
      calls.push([pathName, data]);
      if (pathName === 'app-fill/match') return { match: { jobId: 'job-1', company: 'Fictional Robotics' } };
      if (pathName === 'app-fill/plan') {
        const key = label => data.fields.find(f => f.label.startsWith(label)).key;
        assert.ok(data.fields.every(f => typeof f.key === 'string' && f.type));
        return {
          company: 'Fictional Robotics', title: 'Test Engineer',
          answers: { [key('First name')]: 'Sam', [key('Email')]: 'sam@example.com', [key('Why this role')]: 'I build test rigs.', [key('Resume')]: '__resume__' },
          identity: [], files: { resume: true, cover: false },
          left: [{ key: key('Are you legally'), label: 'Are you legally authorized to work in the United States?', required: true, text: 'Answer this yourself.' }],
        };
      }
      throw new Error('unexpected ' + pathName);
    };
    const files = [];
    const file = async (jobId, kind) => { files.push([jobId, kind]); return new Blob([PDF]); };
    const summary = await fillOpenPage('job-1', { browser: fakeBrowser(page, log), post, file });

    assert.deepEqual(calls.map(c => c[0]), ['app-fill/match', 'app-fill/plan']);
    assert.equal(calls[1][1].jobId, 'job-1');
    assert.deepEqual(files, [['job-1', 'resume']]);
    assert.deepEqual(summary.filled.map(f => f.label).sort(), ['Email', 'First name', 'Resume/CV', 'Why this role?']);
    assert.equal(summary.filled.find(f => f.label === 'First name').value, 'Sam');
    assert.deepEqual(summary.left.map(f => [f.label, f.required]), [['Are you legally authorized to work in the United States?', true]]);
    assert.deepEqual(summary.failed, []);
    const dom = await page.evaluate(() => ({
      first: document.getElementById('first').value, email: document.getElementById('email').value, why: document.getElementById('why').value,
      auth: document.getElementById('auth').value, resume: document.getElementById('resume').files[0]?.name, submitted: window.__submitted || 0,
    }));
    assert.deepEqual(dom, { first: 'Sam', email: 'sam@example.com', why: 'I build test rigs.', auth: '', resume: 'resume.pdf', submitted: 0 });
    assert.match(log.at(-1)[1], /4 filled · 1 for you\. .*tap Submit yourself/);
  } finally { await browser.close(); }
});

test('a page saved under a different role never gets this role’s answers', { timeout: 60000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: FORM }));
    await page.goto('https://employer.example/other');
    const log = [], calls = [];
    const post = async (pathName) => { calls.push(pathName); return { match: { jobId: 'job-2', company: 'Other Co' } }; };
    const result = await fillOpenPage('job-1', { browser: fakeBrowser(page, log), post, file: async () => { throw new Error('no files'); } });
    assert.deepEqual(calls, ['app-fill/match']);
    assert.equal(result.wrongRole.jobId, 'job-2');
    assert.match(log.at(-1)[1], /Other Co application, not this one/);
    assert.equal(await page.evaluate(() => document.getElementById('first').value), '');
  } finally { await browser.close(); }
});

test('a posting page with an embedded ATS form opens the form itself; a page with no form asks for it', async () => {
  const log = [];
  const browser = {
    setStatus: async s => log.push(['status', s.text]), navigate: async n => log.push(['navigate', n.url]),
    read: async () => ({ value: { url: 'https://company.example/careers/1', fields: [], frames: ['https://company.example/ads', 'https://boards.greenhouse.io/embed/job_app?token=1'] } }),
  };
  const post = async () => { throw new Error('no server calls without a form'); };
  assert.deepEqual(await fillOpenPage('job-1', { browser, post, file: post }), { opened: 'https://boards.greenhouse.io/embed/job_app?token=1' });
  assert.deepEqual(log.find(l => l[0] === 'navigate'), ['navigate', 'https://boards.greenhouse.io/embed/job_app?token=1']);
  browser.read = async () => ({ value: { url: 'https://company.example/careers/1', fields: [], frames: [] } });
  assert.deepEqual(await fillOpenPage('job-1', { browser, post, file: post }), { empty: true });
  assert.match(log.at(-1)[1], /No application form on this page yet/);
});

test('helpers: plan fields, embedded forms, base64 and native detection', async () => {
  assert.deepEqual(planFields([{ id: 'a', label: 'A', type: 'text', required: true, options: [] }, { id: 'b', label: 'B', type: 'button' }]), [{ key: 'a', label: 'A', type: 'text', required: true, options: [], maxLength: undefined }]);
  assert.equal(embeddedForm(['http://boards.greenhouse.io/x', 'https://evil-greenhouse.io.example/x']), null);
  assert.equal(embeddedForm(['https://jobs.lever.co/acme/1/apply']), 'https://jobs.lever.co/acme/1/apply');
  assert.equal(await toBase64(new Blob([PDF])), PDF.toString('base64'));
  assert.equal(nativeBrowser({}), null);
  assert.equal(nativeBrowser({ Capacitor: { isNativePlatform: () => false, isPluginAvailable: () => true, Plugins: { ApplicationBrowser: {} } } }), null);
  const plugin = {};
  assert.equal(nativeBrowser({ Capacitor: { isNativePlatform: () => true, isPluginAvailable: name => name === 'ApplicationBrowser', Plugins: { ApplicationBrowser: plugin } } }), plugin);
});
