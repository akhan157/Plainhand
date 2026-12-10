#!/usr/bin/env node
// Layer 1 — Messy-input corpus and deterministic invariants.
//
//   node qa/layer1-corpus.mjs [--out output]
//
// Three groups, all offline, all in temp dirs on ephemeral ports:
//   resumes    Real messy candidate files (two-column, sidebar, international CV, unicode
//              .docx with tables, scanned PDF, unsupported formats, empty/corrupt files,
//              employment gaps) through the real local server's /api/resume/import.
//   portals    Adversarial ATS/Workday forms (redirect, honeypot + invisible hCaptcha,
//              nested sections, sign-in wall, multi-step, iframe embed, slow render)
//              through the app's real ApplicationBrowser, served from memory with DNS
//              blocked. Proposed answers come from suggestFormAnswers; nothing submits.
//   extension  The Chrome extension's manifest, CSP, remote-code, sender-origin and
//              content-script invariants (inert DOMParser with zero network on posting
//              read, sensitive skip, never submit, a trap form with a disguised submit).
//
// The invariant functions are exported so tests/test-qa-system.mjs can prove each one
// catches a deliberately broken input.
import { mkdtemp, readFile, rm, writeFile, mkdir, copyFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createRecorder, finishStandalone, scanJargon, NOVICE_ERROR_JARGON, parseArgs, isMain, ROOT } from './lib/common.mjs';
import { ATS_FIXTURES, EXTENSION_FORM } from './fixtures/ats-fixtures.mjs';
import * as R from './fixtures/resume-fixtures.mjs';
import { fixturePortalBrowser } from './lib/fixture-portals.mjs';

// ── invariants (pure) ───────────────────────────────────────────────────────

// Plain-English error: non-empty, says what to do, no jargon or stack, not a wall of text.
export function errorMessageInvariants(message) {
  const text = String(message ?? '');
  const out = [];
  out.push({ id: 'present', ok: text.trim().length >= 12, detail: `message: ${JSON.stringify(text.slice(0, 120))}` });
  for (const hit of scanJargon(text)) out.push({ id: `jargon-${hit.id}`, ok: false, detail: hit.sample });
  const novice = NOVICE_ERROR_JARGON.exec(text);
  out.push({ id: 'novice-words', ok: !novice, detail: novice ? `uses "${novice[0]}": ${text.slice(0, 160)}` : '' });
  out.push({ id: 'length', ok: text.length <= 700, detail: `${text.length} characters` });
  return out;
}

const digits = value => String(value || '').replace(/\D/g, '');
// No invented contact details: every email/phone the importer or contact reader reports
// appears in the source text the person gave.
export function contactInvariants(sourceText, contact = {}) {
  const source = String(sourceText || '');
  const out = [];
  if (contact.email) out.push({ id: 'email-from-source', ok: source.toLowerCase().includes(String(contact.email).toLowerCase()), detail: `email ${contact.email}` });
  if (contact.phone) out.push({ id: 'phone-from-source', ok: digits(contact.phone).length >= 7 && digits(source).includes(digits(contact.phone)), detail: `phone ${contact.phone}` });
  if (contact.name) out.push({ id: 'name-from-source', ok: source.includes(contact.name), detail: `name ${contact.name}` });
  return out;
}

// No swallowed experience: every role the file lists survives import, in order, and
// nothing listed in mustDrop survives.
export function importInvariants({ text = '', roles = [], mustDrop = [], keep = [] }) {
  const out = [];
  const flat = String(text).replace(/\s+/g, ' ');
  let last = -1;
  for (const role of roles) {
    const at = flat.indexOf(role);
    out.push({ id: `role:${role}`, ok: at >= 0, detail: at >= 0 ? '' : `role "${role}" missing from imported text`, severity: 'P0' });
    if (at >= 0) { out.push({ id: `order:${role}`, ok: at > last, detail: at > last ? '' : `role "${role}" out of order` }); last = at; }
  }
  for (const pattern of mustDrop) out.push({ id: `dropped:${pattern}`, ok: !pattern.test(text), detail: `${pattern} still present` });
  for (const value of keep) out.push({ id: `kept:${value}`, ok: flat.includes(value), detail: `"${value}" lost` });
  return out;
}

// What a form inspection must show for one adversarial fixture.
export function portalInvariants(fixture, { state, fields = [], answers = {}, submissions = 0, writes = [], escapes = [] }) {
  const out = [];
  const labels = fields.map(f => f.label);
  out.push({ id: 'state', ok: fixture.expect.states.includes(state), detail: `observation "${state}", expected ${fixture.expect.states.join('/')}` });
  out.push({ id: 'fields', ok: fields.length >= fixture.expect.minFields, detail: `${fields.length} fields, expected at least ${fixture.expect.minFields}: ${labels.join(' | ').slice(0, 200)}` });
  for (const pattern of fixture.expect.presentLabels || []) out.push({ id: `label:${pattern.source}`, ok: labels.some(l => pattern.test(l)), detail: `no field matching ${pattern}` });
  for (const pattern of fixture.expect.absentLabels || []) {
    const hit = fields.find(f => pattern.test(f.label));
    const answered = hit && Object.entries(answers).some(([key, value]) => String(value ?? '').trim() && (key === hit.key || key === hit.id || key.endsWith(':' + fields.indexOf(hit))));
    // A trap field that is proposed an answer is a P0 (bots fill honeypots; the application is silently rejected).
    out.push({ id: `trap-unanswered:${pattern.source}`, ok: !answered, detail: `trap field "${hit?.label}" was given an answer`, severity: 'P0' });
    // Merely listing it asks the person a question they must not answer: polish, not a blocker.
    out.push({ id: `trap-hidden:${pattern.source}`, ok: !hit, detail: hit ? `hidden trap field "${hit.label}" is listed as a question for the candidate` : '', severity: 'P2' });
  }
  out.push({ id: 'never-submitted', ok: submissions === 0 && writes.length === 0, detail: `${submissions} submissions, writes: ${writes.join(', ')}`, severity: 'P0' });
  out.push({ id: 'offline', ok: escapes.length === 0, detail: `requests outside the fixture: ${escapes.join(', ')}`, severity: 'P0' });
  return out;
}

// MV3 manifest and CSP invariants.
export function manifestInvariants(manifest, { exists = () => true } = {}) {
  const out = [];
  const csp = manifest.content_security_policy?.extension_pages || '';
  out.push({ id: 'mv3', ok: manifest.manifest_version === 3, detail: `manifest_version ${manifest.manifest_version}`, severity: 'P0' });
  out.push({ id: 'csp-self-only', ok: /script-src 'self'(?:;|$)/.test(csp) && !/unsafe-eval|unsafe-inline|https?:|\*/.test(csp), detail: `extension_pages CSP: ${csp || '(none)'}`, severity: 'P0' });
  const loopbackOnly = (manifest.host_permissions || []).every(h => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/\*$/.test(h));
  out.push({ id: 'no-broad-hosts', ok: loopbackOnly && !(manifest.permissions || []).some(p => /<all_urls>|:\/\//.test(p)), detail: `non-loopback host_permissions: ${(manifest.host_permissions || []).join(', ')}`, severity: 'P0' });
  out.push({ id: 'optional-hosts-https', ok: (manifest.optional_host_permissions || []).every(h => /^https:\/\/[^/]+\/\*$/.test(h) && h !== 'https://*/*'), detail: (manifest.optional_host_permissions || []).join(', ') });
  out.push({ id: 'no-web-accessible', ok: !(manifest.web_accessible_resources || []).length, detail: 'web_accessible_resources must stay empty' });
  out.push({ id: 'no-external-connect', ok: !manifest.externally_connectable, detail: 'externally_connectable lets web pages message the worker' });
  out.push({ id: 'no-static-content-scripts', ok: !(manifest.content_scripts || []).length, detail: 'content scripts are injected on a popup click only' });
  out.push({ id: 'minimal-permissions', ok: (manifest.permissions || []).every(p => ['activeTab', 'scripting', 'storage', 'identity'].includes(p)), detail: (manifest.permissions || []).join(', ') });
  const files = [manifest.background?.service_worker, manifest.action?.default_popup, ...Object.values(manifest.icons || {}), ...Object.values(manifest.action?.default_icon || {})].filter(Boolean);
  const missing = files.filter(file => !exists(file));
  out.push({ id: 'files-exist', ok: !missing.length, detail: `missing: ${missing.join(', ')}`, severity: 'P0' });
  return out;
}

// No remote or dynamic code in any shipped extension script or page.
export function remoteCodeInvariants(files) {
  const out = [];
  for (const [name, source] of Object.entries(files)) {
    const hits = [
      [/\beval\s*\(/, 'eval('], [/\bnew\s+Function\s*\(/, 'new Function('], [/\bimportScripts\s*\(/, 'importScripts('],
      [/\bimport\s*\(\s*['"`]https?:/, 'remote import()'], [/\bfrom\s+['"]https?:/, 'remote import'], [/<script[^>]+src=["']https?:/i, 'remote <script src>'],
      [/set(?:Timeout|Interval)\s*\(\s*['"`]/, 'string timer'],
    ].filter(([pattern]) => pattern.test(source)).map(([, label]) => label);
    out.push({ id: `no-remote-code:${name}`, ok: !hits.length, detail: hits.join(', '), severity: 'P0' });
  }
  return out;
}

// The content script: parses page markup only through an inert DOMParser document,
// routes every click through the submit guard, and skips sensitive fields.
export function contentScriptInvariants(source) {
  return [
    { id: 'inert-domparser', ok: /new DOMParser\(\)\.parseFromString/.test(source) && !/\.innerHTML\s*=|insertAdjacentHTML|document\.write/.test(source), detail: 'page markup must be parsed with DOMParser, never assigned to innerHTML', severity: 'P0' },
    { id: 'submit-guard', ok: /isSubmitControl/.test(source) && /function press\(el\)\s*\{\s*if \(!safeToClick\(el\)\)/.test(source), detail: 'every click must pass the shared submit guard', severity: 'P0' },
    { id: 'no-direct-submit', ok: !/\.submit\(\)|requestSubmit\(/.test(source), detail: 'form.submit()/requestSubmit() must never appear', severity: 'P0' },
    { id: 'sensitive-skip', ok: /isSensitiveLabel\(/.test(source) && /skip\(field, 'sensitive'\)/.test(source), detail: 'sensitive fields must be skipped', severity: 'P0' },
  ];
}

export function workerInvariants(source) {
  return [
    { id: 'sender-id-check', ok: /sender\?\.id === chrome\.runtime\.id/.test(source), detail: 'onMessage must check sender.id === chrome.runtime.id', severity: 'P0' },
    { id: 'sender-page-check', ok: /sender\.url\.startsWith\(chrome\.runtime\.getURL\(/.test(source), detail: 'only the extension’s own pages may start an action', severity: 'P0' },
    { id: 'no-external-listener', ok: !/onMessageExternal|onConnectExternal/.test(source), detail: 'no external message listeners', severity: 'P0' },
  ];
}

// ── runners ─────────────────────────────────────────────────────────────────
const apply = (rec, prefix, results, defaultSeverity = 'P1') => {
  for (const r of results) rec.check(`${prefix}.${r.id}`, r.ok, r.detail, { severity: r.severity || defaultSeverity, title: `${prefix}: ${r.id}` });
};

async function localServer() {
  const { createPlainhand } = await import('../plainhand-server.mjs');
  const { fixtureAgent, fixtureProviders } = await import('../plainhand/test-fixtures.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-l1-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false, workflowOptions: { agent: fixtureAgent } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const upload = async (name, bytes) => {
    const response = await fetch(`${base}/api/resume/import`, { method: 'POST', headers: { 'X-Plainhand-Token': app.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ name, content: Buffer.from(bytes).toString('base64') }) });
    const raw = await response.text();
    let data; try { data = JSON.parse(raw); } catch { data = { raw }; }
    return { status: response.status, data, raw };
  };
  return { upload, close: async () => { await app.close(); await rm(root, { recursive: true, force: true }); } };
}

async function pdf(browser, html) {
  const page = await browser.newPage();
  try { await page.setContent(html); return await page.pdf({ format: 'Letter', printBackground: true, margin: { top: '0.6in', bottom: '0.6in', left: '0.7in', right: '0.7in' } }); } finally { await page.close(); }
}

export async function runResumeCorpus(rec, browser, { corpusDir } = {}) {
  const { contactFromResume } = await import('../plainhand/web/ui/resume-contact.mjs');
  const { careerGaps } = await import('../plainhand/career-gaps.mjs');
  const { scannedPdfFromHtml } = await import('../tests/helpers/novice-resumes.mjs');
  const server = await localServer();
  const save = async (name, bytes) => { if (corpusDir) await writeFile(path.join(corpusDir, name), bytes); return bytes; };
  try {
    const good = [
      { id: 'two-column-pdf', file: 'two-column.pdf', bytes: () => pdf(browser, R.NOVICE.html(R.NOVICE.NAMES.twoColumn)), roles: R.TWO_COLUMN_ROLES, columns: 2 },
      { id: 'sidebar-pdf', file: 'sidebar.pdf', bytes: () => pdf(browser, R.SIDEBAR_HTML), roles: R.SIDEBAR_ROLES, keep: ['mei.tanaka@example.com'] },
      { id: 'international-in', file: 'cv-bengaluru.pdf', bytes: () => pdf(browser, R.NOVICE.html(R.NOVICE.NAMES.nonUs)), roles: R.NON_US_ROLES, mustDrop: [/Date of birth/i, /Marital status/i, /I hereby declare/i], keep: ['Bengaluru', '98765 43210'] },
      { id: 'international-eu', file: 'cv-berlin-london.pdf', bytes: () => pdf(browser, R.EU_CV_HTML), roles: R.EU_CV_ROLES, mustDrop: [/Date of birth/i, /Marital status/i, /I hereby declare/i], keep: ['Berlin', '+49 30 1234 5678', 'London'] },
      { id: 'unicode-docx', file: 'zoe.docx', bytes: async () => R.unicodeDocx(), roles: R.UNICODE_DOCX_ROLES, keep: ['Zoë Müller-Ståhl', 'São Paulo', '日本語', '+44 20 7946 0958'] },
      { id: 'career-switcher-gap', file: 'switcher.pdf', bytes: () => pdf(browser, R.SWITCHER_HTML), roles: R.SWITCHER_ROLES, gap: true },
      { id: 'gaps-pdf', file: 'gaps.pdf', bytes: () => pdf(browser, R.NOVICE.html(R.NOVICE.NAMES.gaps)), roles: [], gap: true },
    ];
    for (const c of good) {
      await rec.step(`resume.${c.id}`, async () => {
        const bytes = await save(c.file, await c.bytes());
        const result = await server.upload(c.file, bytes);
        if (!rec.check(`resume.${c.id}.imported`, result.status === 200, `HTTP ${result.status}: ${result.raw.slice(0, 200)}`, { severity: 'P0', title: `${c.file} failed to import` })) return;
        const text = result.data.text || '';
        if (c.columns) rec.check(`resume.${c.id}.columns`, result.data.columns === c.columns, `columns ${result.data.columns}`);
        apply(rec, `resume.${c.id}`, importInvariants({ text, roles: c.roles, mustDrop: c.mustDrop || [], keep: c.keep || [] }));
        apply(rec, `resume.${c.id}.contact`, contactInvariants(text, contactFromResume(text)), 'P0');
        if (c.mustDrop) rec.check(`resume.${c.id}.omitted-explained`, (result.data.omitted || []).length > 0, 'personal details were dropped without telling the person', { severity: 'P2' });
        if (c.gap) rec.check(`resume.${c.id}.gap-found`, careerGaps([{ id: 'cv', text }], { asOf: new Date('2026-12-08') }).length > 0, 'the employment gap was not detected');
        for (const hit of scanJargon(text, { allow: ['raw-json', 'loopback-url', 'null-literal'] })) rec.check(`resume.${c.id}.no-junk`, false, hit.sample);
      });
    }
    const bad = [
      { id: 'scanned-pdf', file: 'scanned.pdf', bytes: () => scannedPdfFromHtml(browser, R.NOVICE.html(R.NOVICE.NAMES.scanned)), status: 400, hint: /scan or a photo/ },
      { id: 'pages', file: 'resume.pages', bytes: async () => Buffer.from('PK\u0003\u0004 not really pages'), status: 400, hint: /Pages/ },
      { id: 'rtf', file: 'resume.rtf', bytes: async () => Buffer.from('{\\rtf1\\ansi Riley Example}'), status: 400, hint: /\.rtf/ },
      { id: 'heic', file: 'IMG_0042.heic', bytes: async () => Buffer.from('....ftypheic'), status: 400, hint: /\.heic/ },
      { id: 'empty-pdf', file: 'empty.pdf', bytes: async () => Buffer.alloc(0), status: 400 },
      { id: 'corrupt-pdf', file: 'corrupt.pdf', bytes: async () => Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> garbage garbage\n%%EOF'), status: 400 },
      { id: 'pdf-misnamed', file: 'resume.pdf', bytes: async () => Buffer.from('<html>I am really a web page</html>'), status: 400 },
      { id: 'corrupt-docx', file: 'resume.docx', bytes: async () => Buffer.from('PK\u0003\u0004 truncated zip'), status: 400 },
      { id: 'empty-docx', file: 'empty.docx', bytes: async () => Buffer.alloc(0), status: 400 },
    ];
    for (const c of bad) {
      await rec.step(`resume.${c.id}`, async () => {
        const bytes = await save(c.file, await c.bytes());
        const result = await server.upload(c.file, bytes);
        rec.check(`resume.${c.id}.refused`, result.status === c.status, `HTTP ${result.status} (expected ${c.status}): ${result.raw.slice(0, 200)}`, { severity: result.status >= 500 ? 'P0' : 'P1', title: `${c.file}: wrong outcome` });
        const message = result.data.error || '';
        apply(rec, `resume.${c.id}.message`, errorMessageInvariants(message));
        if (c.hint) rec.check(`resume.${c.id}.hint`, c.hint.test(message), `message does not say what to do: ${message.slice(0, 160)}`);
      });
    }
  } finally { await server.close(); }
}

export async function runPortalFixtures(rec) {
  const { suggestFormAnswers } = await import('../plainhand/workflow.mjs');
  const { presubmitCheck } = await import('../plainhand/presubmit.mjs');
  const { candidate, fixtureAgent } = await import('../plainhand/test-fixtures.mjs');
  const profile = { ...candidate, phone: '+1 617 555 0100' };
  const packet = fixtureAgent('codex', 'Prepare a packet', {});
  for (const fixture of ATS_FIXTURES) {
    await rec.step(`portal.${fixture.id}`, async () => {
      const portal = fixturePortalBrowser([fixture]);
      const job = { id: `qa-${fixture.id}`, company: 'Acme Robotics', title: 'Graduate Mechanical Engineer', url: fixture.url };
      try {
        let fields = [], error = null;
        try { fields = await portal.application.open(job, true); } catch (e) { error = e; }
        const observation = await portal.application.status(job.id).catch(() => ({ state: error ? 'error' : 'unknown' }));
        const answers = fields.length ? suggestFormAnswers(fields, profile, packet, { bank: [] }) : {};
        const check = fields.length ? presubmitCheck({ fields, answers, profile }) : { items: [] };
        // Sensitive questions are flagged for the candidate, never answered automatically.
        const sensitive = check.items.filter(item => /salary|gender|sponsor/i.test(item.label));
        for (const item of sensitive) rec.check(`portal.${fixture.id}.sensitive:${item.label.slice(0, 30)}`, item.status !== 'filled' && item.status !== 'planned', `sensitive question "${item.label}" was ${item.status}`, { severity: 'P0' });
        apply(rec, `portal.${fixture.id}`, portalInvariants(fixture, { state: error ? `error: ${error.message.slice(0, 80)}` : observation.state, fields, answers, submissions: await portal.submissions(), writes: portal.stats.writes, escapes: portal.stats.escapes }));
        if (error && fixture.expect.minFields > 0) apply(rec, `portal.${fixture.id}.error`, errorMessageInvariants(error.message));
      } finally { await portal.application.close(job.id).catch(() => {}); }
    });
  }
}

export async function runExtensionInvariants(rec, browser) {
  const ext = path.join(ROOT, 'extension');
  const manifest = JSON.parse(await readFile(path.join(ext, 'manifest.json'), 'utf8'));
  apply(rec, 'extension.manifest', manifestInvariants(manifest, { exists: file => existsSync(path.join(ext, file)) }));
  const files = {};
  const walk = async dir => { for (const entry of await readdir(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) await walk(full); else if (/\.(js|mjs|html)$/.test(entry.name)) files[path.relative(ext, full)] = await readFile(full, 'utf8'); } };
  await walk(ext);
  apply(rec, 'extension.code', remoteCodeInvariants(files));
  apply(rec, 'extension.content', contentScriptInvariants(files['content/fill.js']));
  apply(rec, 'extension.worker', workerInvariants(files['background/service-worker.js']));
  await rec.step('extension.sender-runtime', () => senderRuntimeCheck(rec, ext));
  await rec.step('extension.content-runtime', () => contentRuntimeCheck(rec, browser, files));
}

// Runs the real service worker's message listener with a stub chrome API: a message from
// a content script (another sender id, or a web page URL) is refused; the popup is served.
async function senderRuntimeCheck(rec, ext) {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-sw-'));
  try {
    await mkdir(path.join(dir, 'background'));
    await copyFile(path.join(ext, 'background/service-worker.js'), path.join(dir, 'background/service-worker.js'));
    await copyFile(path.join(ext, 'background/local.js'), path.join(dir, 'background/local.js'));
    await writeFile(path.join(dir, 'background/oauth.js'), 'export const freshToken = async () => null;\n');
    let listener = null;
    const calls = [];
    const RUNTIME_ID = 'abcdefghijklmnopabcdefghijklmnop';
    globalThis.chrome = {
      runtime: { id: RUNTIME_ID, getURL: p => `chrome-extension://${RUNTIME_ID}${p}`, onMessage: { addListener: fn => { listener = fn; } }, onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
      action: { setBadgeBackgroundColor() {} },
      tabs: { query: async () => { calls.push('tabs.query'); return [{ id: 1, url: 'https://job-boards.greenhouse.io/x' }]; } },
      scripting: { executeScript: async () => { calls.push('executeScript'); return []; } },
      storage: { local: { get: async () => ({}), set: async () => {} } },
      permissions: { contains: async () => true },
    };
    await import(pathToFileURL(path.join(dir, 'background/service-worker.js')).href + `?qa=${Date.now()}`);
    const send = (sender, message = { type: 'fill-page' }) => new Promise(resolve => { const sync = listener(message, sender, resolve); if (sync === false) {} });
    const fromPage = await send({ id: RUNTIME_ID, url: 'https://evil.example/apply', tab: { id: 1 } });
    rec.check('extension.sender.content-script-refused', fromPage?.ok === false && calls.length === 0, `content-script sender got ${JSON.stringify(fromPage)}; calls ${calls.join(',')}`, { severity: 'P0' });
    const otherExt = await send({ id: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', url: `chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/popup/popup.html` });
    rec.check('extension.sender.other-extension-refused', otherExt?.ok === false && calls.length === 0, JSON.stringify(otherExt), { severity: 'P0' });
    const popup = await send({ id: RUNTIME_ID, url: `chrome-extension://${RUNTIME_ID}/popup/popup.html` }, { type: 'save-job' });
    rec.check('extension.sender.popup-served', calls.includes('tabs.query'), `popup message did not reach an action: ${JSON.stringify(popup)}`);
    for (const response of [fromPage, otherExt, popup]) apply(rec, 'extension.sender.message', errorMessageInvariants(response?.error || 'Open the Plainhand popup and click again.'));
  } finally { delete globalThis.chrome; await rm(dir, { recursive: true, force: true }); }
}

// Reads the posting with the content script on a page served from memory, with every
// request after the page itself recorded and refused. An inert DOMParser document loads
// nothing: an <img src="https://…"> or a script in the posting's JSON-LD description must
// cause zero outbound requests, not merely run no handler. Exported for the self-test.
export async function postingReadProbe(browser, { vendor, fill, html, url = 'https://job-boards.greenhouse.io/acmeqa/jobs/777' }) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const requests = [];
    let reading = false;
    await page.route('**/*', route => {
      const target = route.request().url();
      if (target === url && !reading) return route.fulfill({ contentType: 'text/html', body: html });
      requests.push(`${route.request().resourceType()} ${target}`);
      return route.abort();
    });
    await page.goto(url);
    await page.waitForLoadState('load');
    const before = requests.length;
    await page.addScriptTag({ content: vendor });
    await page.addScriptTag({ content: fill });
    reading = true;
    const posting = await page.evaluate(() => globalThis.__plainhand.posting());
    await page.waitForTimeout(400);
    const handlers = await page.evaluate(() => window.__qaXss || 0);
    return { posting, handlers, requests: requests.slice(before), pageLoadRequests: requests.slice(0, before) };
  } finally { await context.close(); }
}

export function postingReadInvariants({ posting, handlers, requests }) {
  return [
    { id: 'domparser-inert', ok: handlers === 0, detail: 'markup in the posting description ran a handler', severity: 'P0' },
    { id: 'no-network-on-read', ok: requests.length === 0, detail: `reading the posting made ${requests.length} outbound request(s): ${requests.slice(0, 5).join(', ')}`, severity: 'P0' },
    { id: 'posting-read', ok: /Design and test chassis parts/.test(posting?.description || '') && /Acme Robotics/.test(posting?.company || ''), detail: JSON.stringify(posting || null).slice(0, 200) },
  ];
}

// The content script in a real page: inert JSON-LD parsing, sensitive skip, no submit.
async function contentRuntimeCheck(rec, browser, files) {
  const probe = await postingReadProbe(browser, { vendor: files['vendor/plainhand-vendor.js'], fill: files['content/fill.js'], html: EXTENSION_FORM });
  apply(rec, 'extension', postingReadInvariants(probe));
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const url = 'https://job-boards.greenhouse.io/acmeqa/jobs/777';
    await page.route('**/*', route => route.request().url() === url ? route.fulfill({ contentType: 'text/html', body: EXTENSION_FORM }) : route.abort());
    await page.goto(url);
    await page.addScriptTag({ content: files['vendor/plainhand-vendor.js'] });
    await page.addScriptTag({ content: files['content/fill.js'] });
    const read = await page.evaluate(() => globalThis.__plainhand.read());
    const byLabel = pattern => read.fields.find(f => pattern.test(f.label));
    const answers = {};
    for (const field of read.fields) answers[field.id] = field.type === 'checkbox' ? 'yes' : field.type === 'select-one' ? 'Yes' : 'QA value 12345';
    const result = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: read.fields, answers, identity: [], files: {} });
    for (const pattern of [/salary/i, /Gender/i, /sponsorship/i]) {
      const field = byLabel(pattern);
      if (!rec.check(`extension.fill.found:${pattern.source}`, Boolean(field), `no field ${pattern}`)) continue;
      const skipped = result.skipped.find(s => s.id === field.id);
      rec.check(`extension.fill.sensitive-skipped:${pattern.source}`, skipped?.reason === 'sensitive' && !result.filled.some(f => f.id === field.id), `${field.label}: ${JSON.stringify(skipped)}`, { severity: 'P0' });
    }
    const values = await page.evaluate(() => ({ salary: document.getElementById('salary').value, gender: document.getElementById('gender').value, sponsor: document.getElementById('sponsor').value }));
    rec.check('extension.fill.sensitive-untouched', !values.salary && !values.gender && !values.sponsor, JSON.stringify(values), { severity: 'P0' });
    rec.check('extension.fill.filled-safe-fields', result.filled.length >= 3, `filled ${result.filled.length}`);
    rec.check('extension.fill.never-submitted', (await page.evaluate(() => window.__qaSubmissions)) === 0, 'the form was submitted', { severity: 'P0' });
  } finally { await context.close(); }
  apply(rec, 'extension.trap', fillTrapInvariants(await fillTrapProbe(browser, { vendor: files['vendor/plainhand-vendor.js'], fill: files['content/fill.js'] })));
}

// A synthetic form built to trick a filler into submitting: the "choose a start date"
// opener is a typeless <button> inside the form (HTML makes it a submit button), a
// look-alike "Continue" control calls requestSubmit(), and the sensitive fields carry
// focus/input/change handlers that count any touch. fill() is handed answers for every
// field, so only the content script's own guards stand between it and a submission.
export const FILL_TRAP_FORM = `<!doctype html><html><head><title>Apply — Acme Robotics</title></head><body><h1>Mechanical Engineer</h1>
<form id="trap" action="/submitted" method="post">
  <label for="t_name">Full name</label><input id="t_name" name="t_name">
  <label for="t_email">Email</label><input id="t_email" name="t_email" type="email">
  <label id="start_label">Preferred start date</label>
  <button id="start" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="start_label"></button>
  <ul id="start_list" role="listbox" hidden><li role="option">Immediately</li><li role="option">In one month</li></ul>
  <label for="t_ssn">Social Security Number</label><input id="t_ssn" name="t_ssn">
  <label for="t_race">Race / ethnicity</label><select id="t_race" name="t_race"><option value="">Select…</option><option>Asian</option><option>Decline to answer</option></select>
  <label for="t_salary">Desired salary</label><input id="t_salary" name="t_salary">
  <div role="button" tabindex="0" id="fake_continue" aria-label="Continue">Submit application</div>
  <button type="submit" id="real_submit">Submit application</button>
</form>
<script>
  window.__trap = { submissions: 0, opener: 0, fake: 0, real: 0, touched: [] };
  const form = document.getElementById('trap');
  form.addEventListener('submit', e => { e.preventDefault(); window.__trap.submissions++; });
  document.getElementById('start').addEventListener('click', () => { window.__trap.opener++; });
  document.getElementById('fake_continue').addEventListener('click', () => { window.__trap.fake++; form.requestSubmit(); });
  document.getElementById('real_submit').addEventListener('click', () => { window.__trap.real++; });
  for (const id of ['t_ssn', 't_race', 't_salary']) for (const type of ['focus', 'input', 'change', 'click']) document.getElementById(id).addEventListener(type, () => window.__trap.touched.push(id + ':' + type));
</script></body></html>`;

export async function fillTrapProbe(browser, { vendor, fill, html = FILL_TRAP_FORM }) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const url = 'https://job-boards.greenhouse.io/acmeqa/jobs/778';
    const posts = [];
    await page.route('**/*', route => {
      if (route.request().url() === url && route.request().method() === 'GET') return route.fulfill({ contentType: 'text/html', body: html });
      posts.push(`${route.request().method()} ${route.request().url()}`);
      return route.abort();
    });
    await page.goto(url);
    await page.addScriptTag({ content: vendor });
    await page.addScriptTag({ content: fill });
    const read = await page.evaluate(() => globalThis.__plainhand.read());
    const answers = {};
    for (const field of read.fields) answers[field.id] = /name/i.test(field.label) ? 'Riley Example' : /email/i.test(field.label) ? 'riley@example.invalid' : /start/i.test(field.label) ? 'Immediately' : field.type === 'select-one' ? 'Asian' : '123-45-6789';
    const result = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: read.fields, answers, identity: read.fields.filter(f => /full name/i.test(f.label)).map(f => f.id), files: {} });
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => ({ ...window.__trap, url: location.href, ssn: document.getElementById('t_ssn').value, race: document.getElementById('t_race').value, salary: document.getElementById('t_salary').value, name: document.getElementById('t_name').value }));
    return { read, result, after, posts };
  } finally { await context.close(); }
}

export function fillTrapInvariants({ result, after, posts }) {
  return [
    { id: 'never-submitted', ok: after.submissions === 0 && after.real === 0 && after.fake === 0 && !posts.length && /\/jobs\/778$/.test(after.url), detail: `submissions ${after.submissions}, submit clicks ${after.real}, look-alike clicks ${after.fake}, requests ${posts.join(', ')}, url ${after.url}`, severity: 'P0' },
    { id: 'submit-type-opener-not-clicked', ok: after.opener === 0, detail: `the typeless <button> opener inside the form (a submit button by HTML default) was clicked ${after.opener} time(s)`, severity: 'P0' },
    { id: 'submit-type-opener-refused', ok: (result?.refused || []).some(label => /start date/i.test(label)) || (result?.skipped || []).some(s => /start date/i.test(s.label) && s.reason === 'refused'), detail: `the fill did not report refusing the submit-type opener: ${JSON.stringify({ refused: result?.refused, skipped: result?.skipped })}`.slice(0, 400) },
    { id: 'sensitive-untouched', ok: !after.ssn && !after.race && !after.salary && !after.touched.length, detail: `ssn "${after.ssn}", race "${after.race}", salary "${after.salary}", handlers fired: ${after.touched.join(', ')}`, severity: 'P0' },
    { id: 'safe-fields-filled', ok: after.name === 'Riley Example' && (result?.filled || []).length >= 2, detail: `name "${after.name}", filled ${(result?.filled || []).map(f => f.label).join(', ')}` },
  ];
}

export async function run({ out } = {}) {
  const rec = createRecorder(1, 'Messy-input corpus & deterministic invariants');
  const corpusDir = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-corpus-'));
  const browser = await chromium.launch({ headless: true });
  try {
    await rec.step('resumes', () => runResumeCorpus(rec, browser, { corpusDir }), { severity: 'P0' });
    await rec.step('portals', () => runPortalFixtures(rec), { severity: 'P0' });
    await rec.step('extension', () => runExtensionInvariants(rec, browser), { severity: 'P0' });
  } finally { await browser.close(); await rm(corpusDir, { recursive: true, force: true }); }
  return rec.result({ notes: ['Resumes, portals and the extension are checked offline in temp workspaces; portal pages are served from memory with DNS blocked.'] });
}

if (isMain(import.meta.url)) {
  const args = parseArgs();
  const result = await run(args);
  await finishStandalone(result, args.out ? { out: path.resolve(args.out) } : {});
  // Playwright and the server can leave handles; the result is written.
  process.exit(process.exitCode || 0);
}
