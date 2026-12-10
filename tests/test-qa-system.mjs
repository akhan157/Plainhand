// Tests for the QA harness itself (qa/). Each gate must catch a deliberately broken
// input and pass a clean one; otherwise a green scorecard means nothing. The last test
// runs the deterministic scorecard (npm run qa:all) end to end into a temp directory.
// Set QA_SELFTEST_QUICK=1 to skip that one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { scanJargon, createRecorder } from '../qa/lib/common.mjs';
import { importInvariants, contactInvariants, errorMessageInvariants, manifestInvariants, remoteCodeInvariants, contentScriptInvariants, workerInvariants, portalInvariants } from '../qa/layer1-corpus.mjs';
import { classifyError, jobContractProblems } from '../qa/layer2-live-canaries.mjs';
import { personaAgent, PERSONAS } from '../qa/layer3-e2e-personas.mjs';
import { measurePage, uxFindings, parseVision } from '../qa/layer4-ux-critic.mjs';
import { scorecard } from '../qa/run-qa.mjs';
import { ATS_FIXTURES } from '../qa/fixtures/ats-fixtures.mjs';
import { careerGaps } from '../plainhand/career-gaps.mjs';
import { fixtureAgent } from '../plainhand/test-fixtures.mjs';

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const failed = results => results.filter(r => !r.ok).map(r => r.id);

test('Layer 1: a swallowed role, a kept date of birth and an invented email are caught', () => {
  const roles = ['Analyst, Example Labs', 'Intern, Example Bank'];
  assert.deepEqual(failed(importInvariants({ text: 'Analyst, Example Labs 2021\nIntern, Example Bank 2019', roles })), []);
  const swallowed = importInvariants({ text: 'Analyst, Example Labs 2021', roles });
  assert.ok(swallowed.some(r => !r.ok && r.id === 'role:Intern, Example Bank' && r.severity === 'P0'));
  assert.ok(failed(importInvariants({ text: roles.join('\n'), roles: [...roles].reverse() })).some(id => id.startsWith('order:')));
  assert.deepEqual(failed(importInvariants({ text: 'Date of birth: 1 May 1990', mustDrop: [/Date of birth/i] })), ['dropped:/Date of birth/i']);
  assert.deepEqual(failed(contactInvariants('Riley · riley@example.com · +44 20 7946 0958', { email: 'riley@example.com', phone: '+44 20 7946 0958' })), []);
  assert.deepEqual(failed(contactInvariants('Riley · riley@example.com', { email: 'riley.other@example.org', phone: '555 0100 222' })), ['email-from-source', 'phone-from-source']);
});

test('Layer 1: error messages with stack traces, exit codes or jargon fail the plain-English gate', () => {
  assert.deepEqual(failed(errorMessageInvariants('Plainhand can\'t read .rtf files. Open it in Word, choose File → Save As, then import that file.')), []);
  const ugly = failed(errorMessageInvariants('TypeError: Cannot read properties of undefined\n    at parse (/home/x/plainhand/pdf-text.mjs:12:5)'));
  for (const id of ['jargon-stack-trace', 'jargon-js-error-name', 'jargon-undefined-literal']) assert.ok(ugly.includes(id), `${id} in ${ugly}`);
  assert.ok(failed(errorMessageInvariants('The agent exited with code 1. Check its CLI in your terminal.')).includes('jargon-exit-code'));
  assert.ok(failed(errorMessageInvariants('spawn pdftotext ENOENT')).includes('novice-words'));
  assert.ok(failed(errorMessageInvariants('')).includes('present'));
});

test('Layer 1: extension manifest, remote code, content script and worker invariants catch regressions', async () => {
  const manifest = JSON.parse(await readFile(path.join(ROOT, 'extension/manifest.json'), 'utf8'));
  assert.deepEqual(failed(manifestInvariants(manifest)), [], 'the shipped manifest passes');
  const broken = { ...manifest, content_security_policy: { extension_pages: "script-src 'self' 'unsafe-eval' https://cdn.example.com" }, host_permissions: ['<all_urls>'], externally_connectable: { matches: ['https://*/*'] }, web_accessible_resources: [{ resources: ['*'], matches: ['<all_urls>'] }] };
  const bad = failed(manifestInvariants(broken));
  for (const id of ['csp-self-only', 'no-broad-hosts', 'no-external-connect', 'no-web-accessible']) assert.ok(bad.includes(id), `${id} in ${bad}`);
  assert.ok(failed(manifestInvariants(manifest, { exists: file => !file.endsWith('popup.html') })).includes('files-exist'));
  assert.deepEqual(failed(remoteCodeInvariants({ 'a.js': 'const x = 1;', 'b.js': 'eval(code)', 'c.html': '<script src="https://cdn.example.com/x.js"></script>' })), ['no-remote-code:b.js', 'no-remote-code:c.html']);
  const fill = await readFile(path.join(ROOT, 'extension/content/fill.js'), 'utf8');
  assert.deepEqual(failed(contentScriptInvariants(fill)), []);
  assert.ok(failed(contentScriptInvariants(fill.replace('new DOMParser().parseFromString', 'void 0; el.innerHTML = html; (').replace("skip(field, 'sensitive')", "filled.push(field)"))).includes('inert-domparser'));
  assert.ok(failed(contentScriptInvariants(fill + '\nform.requestSubmit();')).includes('no-direct-submit'));
  const worker = await readFile(path.join(ROOT, 'extension/background/service-worker.js'), 'utf8');
  assert.deepEqual(failed(workerInvariants(worker)), []);
  assert.ok(failed(workerInvariants(worker.replace('sender?.id === chrome.runtime.id &&', ''))).includes('sender-id-check'));
});

test('Layer 1: a portal inspection that answers a honeypot, submits or leaves the machine is caught', () => {
  const fixture = ATS_FIXTURES.find(f => f.id === 'lever-honeypot-hcaptcha');
  const fields = [{ label: 'Full name', key: '0:0' }, { label: 'Email', key: '0:1' }, { label: 'Current company', key: '0:2' }];
  assert.deepEqual(failed(portalInvariants(fixture, { state: 'ready', fields })), []);
  const trap = [...fields, { label: 'Leave this field empty', key: '0:3' }];
  const answered = portalInvariants(fixture, { state: 'ready', fields: trap, answers: { '0:3': 'https://example.com' }, submissions: 1, escapes: ['https://real.example/'] });
  const ids = failed(answered);
  assert.ok(ids.includes('never-submitted') && ids.includes('offline') && ids.some(id => id.startsWith('trap-unanswered')));
  assert.equal(answered.find(r => r.id.startsWith('trap-unanswered')).severity, 'P0');
  assert.ok(failed(portalInvariants(fixture, { state: 'review', fields })).includes('state'));
});

test('the role parser reads "Title, Org" with its dates on the next line, so the gap is found (fixed in this PR)', () => {
  const text = 'EXPERIENCE\nUX Research Fellow, Lakeshore Design Collective\nMar 2025 – Present\nRan 22 sessions.\nMiddle School Science Teacher, Westside Academy\nAug 2016 – Dec 2023\nTaught science.';
  const gaps = careerGaps([{ id: 'cv', text }], { asOf: new Date('2026-12-08') });
  assert.deepEqual(gaps.map(g => [g.fromLabel, g.toLabel, g.months]), [['January 2024', 'February 2025', 14]]);
  // A bare title with no employer above a date line is still not a role.
  assert.deepEqual(careerGaps([{ id: 'cv', text: 'EXPERIENCE\nEngineer\n2018 – 2019\nManager\n2021 – 2022' }], { asOf: new Date('2026-12-08') }), []);
});

test('Layer 2: network trouble is transient; a parser that reads nothing is a regression', () => {
  for (const message of ['fetch failed', 'HTTP 429: slow down', 'HTTP 503', 'The operation was aborted due to timeout', 'workday: the board is busy right now.']) assert.equal(classifyError(new Error(message)), 'transient', message);
  for (const message of ['lever: cannot derive API URL for X', 'Unexpected token < in JSON']) assert.equal(classifyError(new Error(message)), 'regression', message);
  assert.deepEqual(jobContractProblems([{ title: 'Engineer', url: 'https://jobs.example.com/1', company: 'X', location: '' }]), []);
  assert.equal(jobContractProblems([{ title: '', url: '/relative', company: 'X', location: null }, { title: 'A &amp; B', url: 'https://x.example/2', company: '', location: '' }]).length, 4);
});

test('Layer 3: the scripted persona agent only quotes sentences that are in that persona’s resume', () => {
  for (const persona of PERSONAS) {
    const agent = personaAgent(persona, { fixtureAgent });
    const master = agent('codex', "Write the candidate's master resume", {});
    const quotes = JSON.stringify(master).match(/"quote":"[^"]+"/g).map(q => JSON.parse(`{${q}}`).quote);
    for (const quote of quotes) assert.ok(!/chassis|Formula SAE|Example University/.test(quote), `${persona.id}: fixture text leaked into ${quote}`);
    assert.ok(quotes.some(q => q.startsWith(persona.proof)), `${persona.id} cites its own proof sentence`);
  }
  const switcher = PERSONAS.find(p => p.n === 2);
  const evaluation = personaAgent(switcher, { fixtureAgent })('codex', 'Evaluate this role', { job: { title: 'Principal Quantitative Research Scientist' } });
  assert.ok(evaluation.score < 4 && evaluation.recommendation === 'Skip', 'the low-fit role is scored below 4 so the Skip guard runs');
});

test('Layer 4: injected overflow, jargon, overlapping and unlabeled controls and a broken image are P1 findings', { timeout: 60000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.setContent('<main><h1>Clean</h1><p>Your profile is saved.</p><button class="primary">Continue</button><button aria-label="Close"><svg width="16" height="16"></svg></button></main>');
    assert.deepEqual(uxFindings(await measurePage(page), 'clean'), [], 'a clean screen has no findings');
    await page.setContent(`<main><h1>Broken</h1><div style="width:900px">Something went wrong: TypeError: Cannot read properties of undefined (reading 'map') — Exit code 1</div>
      <div style="position:relative;height:60px"><button style="position:absolute;left:10px;top:0;width:140px;height:40px">Save</button><button style="position:absolute;left:40px;top:0;width:140px;height:40px">Delete</button></div>
      <button class="primary" style="margin-left:330px;width:200px">Approve</button><button><svg width="16" height="16"></svg></button>
      <img src="data:image/png;base64,broken" width="40" height="40" alt="logo"><a href="#">Learn more</a></main>`);
    await page.waitForTimeout(200);
    const findings = uxFindings(await measurePage(page), 'injected');
    const ids = findings.map(f => f.id.replace('injected.', ''));
    for (const id of ['overflow', 'clipped-primary', 'overlap', 'unlabeled', 'broken-image', 'copy-js-error-name', 'copy-exit-code', 'copy-undefined-literal']) assert.ok(ids.includes(id), `${id} in ${ids}`);
    assert.ok(findings.filter(f => f.id !== 'injected.dead-link').every(f => f.severity === 'P1'));
    assert.equal(findings.find(f => f.id === 'injected.dead-link').severity, 'P2');
  } finally { await browser.close(); }
});

test('Layer 4: vision replies are parsed into P0/P1/P2 findings, and junk is ignored', () => {
  const reply = JSON.stringify({ type: 'result', result: 'Here you go:\n{"findings":[{"severity":"P1","title":"Button cut off","detail":"Approve is clipped"},{"severity":"P9","title":"bogus"}]}' });
  assert.deepEqual(parseVision(reply), [{ severity: 'P1', title: 'Button cut off', detail: 'Approve is clipped' }]);
  assert.deepEqual(parseVision('not json'), []);
});

test('the scorecard fails on P0/P1 and passes with P2 only; jargon scan ignores clean copy', () => {
  const rec = createRecorder(9, 'x');
  rec.check('ok', true);
  rec.finding('P2', 'polish', 'polish');
  assert.equal(scorecard([rec.result()]).json.passed, true);
  rec.check('broken', false, 'detail', { severity: 'P1' });
  const { json, markdown } = scorecard([rec.result()]);
  assert.equal(json.passed, false);
  assert.match(markdown, /Gate: FAIL/);
  assert.deepEqual(scanJargon('Your application was recorded. Nothing was sent.'), []);
  assert.deepEqual(scanJargon('Loaded {"ok":true,"jobs":[1,2]}').map(h => h.id), ['raw-json']);
});

if (process.env.QA_SELFTEST_QUICK !== '1') {
  test('npm run qa:all passes on this checkout (Layers 1, 3 and 4, deterministic)', { timeout: 15 * 60 * 1000 }, async () => {
    const out = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-selftest-'));
    try {
      const code = await new Promise(resolve => {
        const child = spawn(process.execPath, [path.join(ROOT, 'qa/run-qa.mjs'), '--layers', '1,3,4', '--out', out], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
        let log = '';
        child.stdout.on('data', d => { log += d; });
        child.stderr.on('data', d => { log += d; });
        child.on('close', c => { if (c) console.log(log.slice(-3000)); resolve(c); });
      });
      const report = JSON.parse(await readFile(path.join(out, 'qa-report.json'), 'utf8'));
      assert.equal(code, 0, JSON.stringify(report.findings.filter(f => f.severity !== 'P2'), null, 1));
      assert.equal(report.passed, true);
      assert.deepEqual(report.layers.map(l => l.layer), [1, 3, 4]);
      assert.match(await readFile(path.join(out, 'qa-report.md'), 'utf8'), /Gate: PASS/);
    } finally { await rm(out, { recursive: true, force: true }); }
  });
}
