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
import { scanJargon, createRecorder, enforceMinChecks, LAYER_MIN_CHECKS } from '../qa/lib/common.mjs';
import { importInvariants, contactInvariants, errorMessageInvariants, manifestInvariants, remoteCodeInvariants, contentScriptInvariants, workerInvariants, portalInvariants, postingReadProbe, postingReadInvariants, fillTrapProbe, fillTrapInvariants } from '../qa/layer1-corpus.mjs';
import { boardCanary, nextWorkdayState, classifyError, jobContractProblems, classifyReach, classifyFormRow, boardResult, recordCanary, summarize, postingFinderFindings, strictReachabilityFindings, strictFormChallengeFindings, postingProbe, reachPosting } from '../qa/layer2-live-canaries.mjs';
import { personaAgent, PERSONAS, iframeProbeChecks } from '../qa/layer3-e2e-personas.mjs';
import { measurePage, uxFindings, parseVision, readVision, vision, visionFloor, SCREENS, SCREEN_HEADINGS, EXPECTED_SCREENS } from '../qa/layer4-ux-critic.mjs';
import { scorecard, parseLayers, layerMinChecks, validateRunArgs } from '../qa/run-qa.mjs';
import { ATS_FIXTURES, EXTENSION_FORM } from '../qa/fixtures/ats-fixtures.mjs';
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

test('Layer 1: manifest host permissions accept loopback only', async () => {
  const manifest = JSON.parse(await readFile(path.join(ROOT, 'extension/manifest.json'), 'utf8'));
  for (const hosts of [['http://127.0.0.1/*'], ['http://localhost/*'], ['http://127.0.0.1:3210/*', 'http://localhost/*']]) assert.deepEqual(failed(manifestInvariants({ ...manifest, host_permissions: hosts })), [], hosts.join(','));
  for (const hosts of [['https://127.0.0.1/*'], ['http://127.0.0.1.evil.example/*'], ['http://localhost/*', 'https://job-boards.greenhouse.io/*'], ['http://192.168.1.5/*']]) assert.ok(failed(manifestInvariants({ ...manifest, host_permissions: hosts })).includes('no-broad-hosts'), hosts.join(','));
});

test('Layer 1: an outbound request while reading a posting is caught, and the trap form never submits', { timeout: 60000 }, async () => {
  const vendor = await readFile(path.join(ROOT, 'extension/vendor/plainhand-vendor.js'), 'utf8');
  const fill = await readFile(path.join(ROOT, 'extension/content/fill.js'), 'utf8');
  const browser = await chromium.launch({ headless: true });
  try {
    const clean = await postingReadProbe(browser, { vendor, fill, html: EXTENSION_FORM });
    assert.deepEqual(failed(postingReadInvariants(clean)), [], JSON.stringify(clean.requests));
    // Parsing the description into a live (detached) element instead of an inert document
    // fetches the posting's <img>: a network leak even before any handler runs.
    const inert = "new DOMParser().parseFromString(String(html || ''), 'text/html').body";
    assert.ok(fill.includes(inert), 'the content script still parses with an inert DOMParser document');
    const leaky = await postingReadProbe(browser, { vendor, fill: fill.replace(inert, "(() => { const d = document.createElement('div'); d.innerHTML = String(html || ''); return d; })()"), html: EXTENSION_FORM });
    assert.ok(leaky.requests.some(r => r.includes('qa.invalid')), JSON.stringify(leaky.requests));
    assert.ok(failed(postingReadInvariants(leaky)).includes('no-network-on-read'));
    // A handler-free leak: only the network monitor can see it.
    const quiet = `<!doctype html><html><head><title>Mechanical Engineer at Acme Robotics</title><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Mechanical Engineer', hiringOrganization: { '@type': 'Organization', name: 'Acme Robotics' }, description: '<p>Design and test chassis parts.</p><img src="https://qa.invalid/pixel.png">' }).replace(/</g, '\\u003c')}</script></head><body><h1>Mechanical Engineer</h1></body></html>`;
    const quietLeak = await postingReadProbe(browser, { vendor, fill: fill.replace(inert, "(() => { const d = document.createElement('div'); d.innerHTML = String(html || ''); return d; })()"), html: quiet });
    assert.equal(quietLeak.handlers, 0, 'no handler ran');
    assert.deepEqual(failed(postingReadInvariants(quietLeak)), ['no-network-on-read'], JSON.stringify(quietLeak.requests));

    const trap = await fillTrapProbe(browser, { vendor, fill });
    assert.deepEqual(failed(fillTrapInvariants(trap)), [], JSON.stringify(trap.result));
    // A guard that lets the submit-type opener through is caught (and the fill-time
    // submission interlock still prevents the form from sending unless also disabled).
    const unguarded = await fillTrapProbe(browser, { vendor, fill: fill.replace('if (!safeToClick(el)) return false;', 'if (false) return false;') });
    const bad = failed(fillTrapInvariants(unguarded));
    assert.ok(bad.includes('submit-type-opener-not-clicked') && bad.includes('submit-type-opener-refused'), bad.join(','));
    const unguardedNoInterlock = await fillTrapProbe(browser, {
      vendor,
      fill: fill.replace('if (!safeToClick(el)) return false;', 'if (false) return false;').replace("document.addEventListener('submit', holdSubmit, true);", '/* disabled */'),
    });
    const badNoInterlock = failed(fillTrapInvariants(unguardedNoInterlock));
    assert.ok(badNoInterlock.includes('submit-type-opener-not-clicked') && badNoInterlock.includes('never-submitted'), badNoInterlock.join(','));
  } finally { await browser.close(); }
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

test('Layer 2: reachability and challenges are kept apart from extraction; only a verified read passes', () => {
  // A posting link behind a bot check or rate limit is not a pass.
  assert.deepEqual(classifyReach({ status: 200 }), { reachability: 'pass', challenge: 'none' });
  assert.deepEqual(classifyReach({ status: 403 }), { reachability: 'blocked', challenge: 'bot-check' });
  assert.deepEqual(classifyReach({ status: 429 }), { reachability: 'blocked', challenge: 'rate-limited' });
  assert.equal(classifyReach({ status: 404 }).reachability, 'regression');
  assert.equal(classifyReach({ status: 503 }).reachability, 'transient');
  const blockedBoard = boardResult({ id: 'greenhouse' }, [{ target: 'https://boards.example/a', status: 'blocked', extraction: 'pass', reachability: 'blocked', challenge: 'bot-check', detail: '40 postings parsed, but the first posting link returned HTTP 403' }]);
  assert.equal(blockedBoard.status, 'blocked');
  assert.equal(blockedBoard.extraction, 'pass');
  // Lever EU with no configured board: a shape probe, never a board-extraction pass.
  const eu = boardResult({ id: 'lever-eu' }, [{ target: 'https://api.eu.lever.co/v0/postings/<unknown>', status: 'probe', extraction: 'not-run', reachability: 'pass', detail: 'probe only' }]);
  assert.equal(eu.status, 'probe');
  assert.notEqual(eu.extraction, 'pass');
  // Workday walls are gates or blocks, not form extraction.
  const workday = { portal: 'workday', opened: true, fields: 0, required: 0, planned: 0, flagged: 0, posting: { url: 'https://x.wd1.myworkdayjobs.com/job/1' } };
  assert.deepEqual([classifyFormRow({ ...workday, observation: 'login' }).status, classifyFormRow({ ...workday, observation: 'navigating' }).status, classifyFormRow({ ...workday, observation: 'challenge' }).status], ['expected-gate', 'blocked', 'blocked']);
  for (const observation of ['login', 'navigating', 'challenge']) assert.notEqual(classifyFormRow({ ...workday, observation }).extraction, 'pass', observation);
  // A truncated 1-field read of a Greenhouse form is a regression; a real form passes.
  const greenhouse = { portal: 'greenhouse', opened: true, observation: 'ready', required: 1, planned: 1, flagged: 0, posting: { url: 'https://job-boards.greenhouse.io/x/jobs/1' } };
  assert.equal(classifyFormRow({ ...greenhouse, fields: 1 }).status, 'regression');
  assert.deepEqual([classifyFormRow({ ...greenhouse, fields: 9 }).status, classifyFormRow({ ...greenhouse, fields: 9 }).extraction], ['pass', 'pass']);
  assert.equal(classifyFormRow({ portal: 'lever', opened: false, rateLimited: true, error: 'Public API rate-limited (HTTP 429).' }).status, 'blocked');
  // Recorded: blocked is a P2 failed check, probe and expected-gate are never counted as pass.
  const rec = createRecorder(2, 'x');
  for (const c of [{ ...blockedBoard, id: 'a' }, { ...eu, id: 'b' }, { ...classifyFormRow({ ...workday, observation: 'login' }), id: 'c' }]) recordCanary(rec, c);
  assert.deepEqual(rec.findings.map(f => [f.id, f.severity]), [['2.a', 'P2']]);
  assert.equal(rec.checks.find(c => c.id === 'a').ok, false);
  assert.match(rec.checks.find(c => c.id === 'b').detail, /probe only, not an extraction pass/);
  const summary = summarize([blockedBoard, eu, classifyFormRow({ ...workday, observation: 'login' }), classifyFormRow({ ...greenhouse, fields: 9 })]);
  assert.deepEqual(summary, { pass: 1, 'expected-gate': 1, blocked: 1, probe: 1, transient: 0, regression: 0, deferred: 0 });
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

test('Layer 4: vision replies are parsed into P0/P1/P2 findings, and junk or schema-invalid replies are unreadable', () => {
  const reply = JSON.stringify({ type: 'result', result: 'Here you go:\n{"findings":[{"severity":"P1","title":"Button cut off","detail":"Approve is clipped"}]}' });
  assert.deepEqual(parseVision(reply), [{ severity: 'P1', title: 'Button cut off', detail: 'Approve is clipped' }]);
  // One schema-invalid entry makes the whole review unreadable: it is never silently dropped.
  const mixed = JSON.stringify({ type: 'result', result: '{"findings":[{"severity":"P1","title":"Button cut off"},{"severity":"P9","title":"bogus"}]}' });
  assert.equal(parseVision(mixed), null);
  assert.match(readVision(mixed).error, /severity "P9"/);
  for (const bad of ['{"findings":{"severity":"P1"}}', '{"findings":[{"severity":"P1"}]}', '{"findings":[{"severity":"P1","title":42}]}', '{"findings":[{"severity":"P2","title":"x","detail":{"a":1}}]}', '{"findings":["P1 broken"]}', '{"findings":[null]}']) assert.equal(parseVision(bad), null, bad);
  assert.deepEqual(parseVision('{"findings":[]}'), [], 'an empty review is a clean pass');
  for (const junk of ['not json', '', 'Sure! The screen looks fine.', '{"verdict":"fine"}', JSON.stringify({ type: 'result', result: 'I could not open the file.' })]) assert.equal(parseVision(junk), null, `unreadable: ${junk}`);
});

test('Layer 4: --vision output that is not findings JSON is a P1, never a silent pass', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-vision-'));
  try {
    const rec = createRecorder(4, 'x');
    const garbage = `${process.execPath} -e process.stdout.write("garbage-not-json")`;
    await vision(rec, [{ where: 'desktop-light-home', file: path.join(dir, 'home.png') }], { cmd: garbage, timeoutMs: 20000 });
    const finding = rec.findings.find(f => f.id === '4.vision.desktop-light-home.invalid-output');
    assert.ok(finding, JSON.stringify(rec.findings));
    assert.equal(finding.severity, 'P1');
    assert.equal(rec.result().passed, false);
    const clean = createRecorder(4, 'x');
    await vision(clean, [{ where: 'home', file: path.join(dir, 'home.png') }], { cmd: `${process.execPath} -e process.stdout.write('{"findings":[]}')`, timeoutMs: 20000 });
    assert.equal(clean.result().passed, true, JSON.stringify(clean.findings));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Layer 4: explicit --vision fails the gate when the tool fails or returns schema-invalid findings', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-vision-strict-'));
  try {
    const screen = [{ where: 'home', file: path.join(dir, 'home.png') }];
    // The vision command exits non-zero: a failed gate, not a P2 "unavailable".
    const crashed = createRecorder(4, 'x');
    await vision(crashed, screen, { cmd: `${process.execPath} -e process.exit(3)`, timeoutMs: 20000 });
    const unavailable = crashed.findings.find(f => f.id === '4.vision.home.unavailable');
    assert.ok(unavailable, JSON.stringify(crashed.findings));
    assert.equal(unavailable.severity, 'P1');
    assert.equal(crashed.result().passed, false);
    // The command is missing entirely.
    const missing = createRecorder(4, 'x');
    await vision(missing, screen, { cmd: 'plainhand-qa-no-such-vision-binary', timeoutMs: 20000 });
    assert.equal(missing.findings.find(f => f.id === '4.vision.home.unavailable')?.severity, 'P1');
    assert.equal(missing.result().passed, false);
    // Well-formed JSON whose findings break the schema: P1, and the valid entry is not kept as a pass.
    const malformed = createRecorder(4, 'x');
    await vision(malformed, screen, { cmd: `${process.execPath} -e process.stdout.write('{"findings":[{"severity":"P2","title":"ok"},{"severity":"high","title":""}]}')`, timeoutMs: 20000 });
    const invalid = malformed.findings.find(f => f.id === '4.vision.home.invalid-output');
    assert.ok(invalid, JSON.stringify(malformed.findings));
    assert.equal(invalid.severity, 'P1');
    assert.match(invalid.detail, /schema-invalid/);
    assert.equal(malformed.result().passed, false);
    assert.ok(!malformed.checks.some(c => c.id === 'vision.home' && c.ok), 'a schema-invalid review is never recorded as a passing review');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the gate: a layer that executed 0 checks, or fewer than its floor, fails with a P1', () => {
  const empty = createRecorder(7, 'empty layer');
  const result = empty.result();
  assert.equal(result.passed, false, 'a 0-check layer with no findings is not a pass');
  assert.equal(result.findings.find(f => f.id === '7.min-checks')?.severity, 'P1');
  assert.equal(scorecard([result]).json.passed, false);
  // A hand-built 0-check result (no recorder) also fails the scorecard.
  const bare = { layer: 8, name: 'bare', mode: 'x', passed: true, durationMs: 0, counts: { P0: 0, P1: 0, P2: 0 }, checks: [], findings: [] };
  const card = scorecard([bare]);
  assert.equal(card.json.passed, false);
  assert.equal(card.json.counts.P1, 1);
  assert.match(card.markdown, /Gate: FAIL/);
  // Under a layer floor: fails; at the floor: passes; enforcing twice adds one finding only.
  const few = createRecorder(4, 'few', 'deterministic', { minChecks: 3 });
  few.check('a', true); few.check('b', true);
  assert.equal(few.result().passed, false);
  few.check('c', true);
  assert.equal(few.result().passed, true);
  const twice = enforceMinChecks(enforceMinChecks(bare, 5), 5);
  assert.equal(twice.findings.filter(f => f.id === '8.min-checks').length, 1);
  // Per-layer floors: every layer has one, and Layer 3 scales with the personas it ran.
  for (const n of [1, 2, 3, 4]) assert.ok(LAYER_MIN_CHECKS[n] >= 1, `layer ${n} floor`);
  assert.equal(layerMinChecks(3, { personas: '1,2,3' }), LAYER_MIN_CHECKS[3] * 3);
  assert.equal(layerMinChecks(3, { personas: '2' }), LAYER_MIN_CHECKS[3]);
  assert.equal(layerMinChecks(1), LAYER_MIN_CHECKS[1]);
});

test('Layer 2: a board that returned postings plus a posting finder that found none is a finding, P1 in strict mode', () => {
  const board = { id: 'board.greenhouse', group: 'board', status: 'pass', extraction: 'pass', reachability: 'pass', count: 42, target: 'https://job-boards.greenhouse.io/gitlab', sample: { url: 'https://job-boards.greenhouse.io/gitlab/jobs/1' } };
  const form = classifyFormRow({ portal: 'greenhouse', opened: false, error: 'No live posting found through the public API.' });
  assert.equal(form.status, 'transient', 'on its own, no posting is network luck');
  const loose = postingFinderFindings([board, form]);
  assert.deepEqual(loose.map(f => [f.id, f.severity]), [['ats-form.greenhouse.posting-finder', 'P2']]);
  const strict = postingFinderFindings([board, form], { strict: true });
  assert.deepEqual(strict.map(f => f.severity), ['P1']);
  const rec = createRecorder(2, 'x');
  for (const f of strict) rec.check(f.id, false, f.detail, { severity: f.severity, title: f.title });
  assert.equal(rec.result().passed, false, 'strict mode fails the gate');
  // When the board itself read nothing, the finder is not to blame.
  assert.deepEqual(postingFinderFindings([{ ...board, status: 'transient', extraction: 'not-run', count: null }, form], { strict: true }), []);
  assert.deepEqual(postingFinderFindings([{ ...board, id: 'board.lever' }, form], { strict: true }), [], 'another provider\'s board is not evidence');
  // Strict reachability: a configured board whose posting link was not verified is a P1; a probe is not.
  const blocked = { ...board, status: 'blocked', reachability: 'blocked', challenge: 'bot-check' };
  const probe = { id: 'board.lever-eu', group: 'board', status: 'probe', extraction: 'not-run', reachability: 'pass' };
  assert.deepEqual(strictReachabilityFindings([board, blocked, probe]).map(f => [f.id, f.severity]), [['board.greenhouse.strict-reachability', 'P1']]);
});

test('Layer 3: the iframe isolation probe fails when the main form fill did not succeed', () => {
  const expected = { name: 'Riley Example', email: 'riley@example.com' };
  const failedIds = checks => checks.filter(c => !c.ok).map(c => c.id);
  const good = iframeProbeChecks({ probe: { kind: 'ok', text: 'Filled 4 fields. Review them, then submit yourself.' }, probeSearch: '', main: { ...expected }, expected });
  assert.deepEqual(failedIds(good), []);
  // A broken fill that touched neither frame: the iframe is empty, but the probe still fails.
  const broken = iframeProbeChecks({ probe: { kind: 'error', text: 'Could not fill this page.' }, probeSearch: '', main: { name: '', email: '' }, expected });
  assert.deepEqual(failedIds(broken), ['main-fill-ok', 'main-form-filled']);
  assert.ok(broken.every(c => c.ok || ['P0', 'P1'].includes(c.severity)));
  // The fill said ok but the main form is empty.
  assert.deepEqual(failedIds(iframeProbeChecks({ probe: { kind: 'ok', text: 'Filled 4 fields.' }, probeSearch: '', main: { name: '', email: '' }, expected })), ['main-form-filled']);
  // An answer leaked into the frame.
  assert.deepEqual(failedIds(iframeProbeChecks({ probe: { kind: 'ok', text: 'Filled 4 fields.' }, probeSearch: 'Riley Example', main: { ...expected }, expected })), ['iframe-input-untouched']);
});

test('Layer 4: every route has its own expected heading, and the screen count is pinned', () => {
  for (const view of SCREENS) assert.ok(SCREEN_HEADINGS[view] instanceof RegExp, `#${view} has an expected heading`);
  assert.ok(SCREEN_HEADINGS.jobs.test('Jobs') && !SCREEN_HEADINGS.jobs.test('Welcome back, Alex.'), 'a route left on the home screen does not match');
  assert.ok(SCREEN_HEADINGS.workspace.test('Settings and files') && !SCREEN_HEADINGS.workspace.test('Connections'));
  assert.ok(!SCREEN_HEADINGS.applications.test('Jobs') && !SCREEN_HEADINGS.usage.test('Activity'));
  assert.equal(EXPECTED_SCREENS, 51);
});

test('the runner rejects unknown --layers tokens instead of running nothing and passing', async () => {
  assert.deepEqual(parseLayers('1,4'), [1, 4]);
  assert.deepEqual(parseLayers(undefined), [1, 3, 4]);
  assert.deepEqual(parseLayers(undefined, { live: true }), [1, 2, 3, 4]);
  for (const bad of ['99', 'foo', '1,99', '1,,4', '0', '1.5', true, '']) assert.throws(() => parseLayers(bad), /layer/i, String(bad));
  const out = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-layers-'));
  try {
    for (const bad of ['99', 'foo']) {
      const { code, log } = await new Promise(resolve => {
        const child = spawn(process.execPath, [path.join(ROOT, 'qa/run-qa.mjs'), '--layers', bad, '--out', out], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
        let log = '';
        child.stdout.on('data', d => { log += d; });
        child.stderr.on('data', d => { log += d; });
        child.on('close', code => resolve({ code, log }));
      });
      assert.equal(code, 1, log);
      assert.match(log, /Unknown layer/);
      assert.doesNotMatch(log, /QA gate: PASS/);
    }
    await assert.rejects(readFile(path.join(out, 'qa-report.json')), 'no report is written for an invalid run');
  } finally { await rm(out, { recursive: true, force: true }); }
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

// --- Round 3 audit: --vision without Layer 4, the vision floor, challenge forms ---

const runQaChild = args => new Promise(resolve => {
  const child = spawn(process.execPath, [path.join(ROOT, 'qa/run-qa.mjs'), ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  child.on('close', code => resolve({ code, log }));
});

test('the runner rejects --vision when Layer 4 is not selected, instead of passing without a visual review', async () => {
  assert.throws(() => validateRunArgs({ layers: '1', vision: true }), /Layer 4/);
  assert.throws(() => validateRunArgs({ layers: '1,3', 'vision-cmd': 'claude -p' }), /Layer 4/);
  assert.deepEqual(validateRunArgs({ layers: '1,4', vision: true }), [1, 4]);
  assert.deepEqual(validateRunArgs({ vision: true }), [1, 3, 4]);
  const out = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-vision-layers-'));
  try {
    for (const args of [['--layers', '1', '--vision'], ['--layers', '1', '--vision-cmd', 'claude -p']]) {
      const { code, log } = await runQaChild([...args, '--out', out]);
      assert.equal(code, 1, log);
      assert.match(log, /does not run Layer 4/);
      assert.doesNotMatch(log, /QA gate: PASS/);
    }
    await assert.rejects(readFile(path.join(out, 'qa-report.json')), 'no report (and no "vision: true") is written for an invalid run');
  } finally { await rm(out, { recursive: true, force: true }); }
});

test('Layer 4: a --vision run that reviewed no screenshot, or fewer than were captured, fails with a P1', () => {
  const deterministic = rec => { for (let i = 0; i < LAYER_MIN_CHECKS[4] + 5; i++) rec.check(`screen.${i}`, true); };
  for (const [captured, reviewed] of [[51, 0], [51, 50], [0, 0]]) {
    const rec = createRecorder(4, 'x', 'deterministic+vision', { minChecks: LAYER_MIN_CHECKS[4] });
    deterministic(rec);
    const summary = visionFloor(rec, { captured, reviewed });
    const result = rec.result(summary);
    assert.ok(result.checks.length >= LAYER_MIN_CHECKS[4], 'the deterministic floor alone is met');
    assert.equal(result.passed, false, `${reviewed} of ${captured}`);
    assert.equal(result.findings.find(f => f.id === '4.vision.reviewed-all')?.severity, 'P1');
    assert.deepEqual([result.visionReviewed, result.visionExpected], [reviewed, captured]);
    assert.equal(scorecard([result]).json.layers[0].visionReviewed, reviewed, 'the scorecard records the vision counts');
  }
  const full = createRecorder(4, 'x', 'deterministic+vision', { minChecks: LAYER_MIN_CHECKS[4] });
  deterministic(full);
  assert.equal(full.result(visionFloor(full, { captured: 51, reviewed: 51 })).passed, true);
});

test('Layer 4: vision() counts only the screenshots it actually reviewed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-vision-count-'));
  try {
    const screens = [{ where: 'a', file: path.join(dir, 'a.png') }, { where: 'b', file: path.join(dir, 'b.png') }];
    const ok = createRecorder(4, 'x');
    assert.equal(await vision(ok, screens, { cmd: `${process.execPath} -e process.stdout.write('{"findings":[]}')`, timeoutMs: 20000 }), 2);
    const broken = createRecorder(4, 'x');
    assert.equal(await vision(broken, screens, { cmd: `${process.execPath} -e process.exit(3)`, timeoutMs: 20000 }), 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Layer 2: a form seen behind a challenge is blocked, never an extraction pass, and P1 in strict mode', () => {
  const row = { portal: 'workday', opened: true, required: 2, planned: 3, flagged: 0, posting: { url: 'https://x.wd1.myworkdayjobs.com/job/1' } };
  for (const observation of ['challenge', 'captcha', 'blocked', 'bot-check']) {
    const c = classifyFormRow({ ...row, observation, fields: 5 });
    assert.notEqual(c.status, 'pass', observation);
    assert.notEqual(c.extraction, 'pass', observation);
    assert.equal(c.status, 'blocked', observation);
  }
  const challenged = classifyFormRow({ ...row, observation: 'challenge', fields: 5 });
  // Non-strict: a P2 blocked finding, never a silent pass.
  const rec = createRecorder(2, 'x');
  recordCanary(rec, challenged);
  assert.deepEqual(rec.findings.map(f => f.severity), ['P2']);
  assert.equal(rec.checks.find(c => c.id === challenged.id).ok, false);
  // Strict: a P1.
  const strict = strictFormChallengeFindings([challenged]);
  assert.deepEqual(strict.map(f => [f.id, f.severity]), [['ats-form.workday.strict-challenge', 'P1']]);
  assert.deepEqual(strictFormChallengeFindings([classifyFormRow({ ...row, observation: 'ready', fields: 9 })]), []);
});

// --- Nightly run 48917245249 (2026-12-12): Workday posting links and challenged forms ---

test('Layer 2: a Workday posting is proven by its job-detail read, since every /job/ page answers 200', () => {
  const posting = 'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Senior-Engineer_JR2018162';
  assert.deepEqual(postingProbe('workday', posting), { url: 'https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Senior-Engineer_JR2018162', kind: 'workday-detail' });
  // No locale segment.
  assert.equal(postingProbe('workday', 'https://acme.wd1.myworkdayjobs.com/External/job/X/Y_R1').url, 'https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/External/job/X/Y_R1');
  // Anything else is read as the page itself; a non-Workday host is never rewritten.
  assert.deepEqual(postingProbe('greenhouse', 'https://job-boards.greenhouse.io/gitlab/jobs/1'), { url: 'https://job-boards.greenhouse.io/gitlab/jobs/1', kind: 'page' });
  assert.equal(postingProbe('workday', 'https://evil.example/en-US/Site/job/X').kind, 'page');
});

test('Layer 2: no Workday retries and no early retries for long Retry-After', async () => {
  const answer = (status, body = null, headers = {}) => ({ status, headers: new Headers(headers), body: { cancel: async () => {} }, json: async () => body });
  const waits = [];
  const sleep = async ms => { waits.push(ms); };
  let calls = [];
  const once = async (url, init) => { calls.push({ url, init }); return calls.length === 1 ? answer(429, null, { 'retry-after': '4' }) : answer(200, { jobPostingInfo: { title: 'Senior Engineer' } }); };
  const ok = await reachPosting('workday', 'https://acme.wd1.myworkdayjobs.com/en-US/External/job/X/Y_R1', { fetchImpl: once, sleep, userAgent: 'app-client' });
  assert.deepEqual([ok.status, ok.retried, ok.title, ok.probe], [429, false, null, 'workday-detail']);
  assert.deepEqual(waits, []);
  assert.equal(calls.length, 1);
  assert.ok(calls.every(c => !c.init.method || c.init.method === 'GET'));
  assert.equal(calls[0].init.headers['user-agent'], 'app-client');

  waits.length = 0; calls = [];
  const twice = await reachPosting('greenhouse', 'https://job-boards.greenhouse.io/gitlab/jobs/1', { fetchImpl: async (url, init) => { calls.push({ url, init }); return answer(429, null, { 'retry-after': '120' }); }, sleep });
  assert.deepEqual([twice.status, twice.retried, calls.length], [429, false, 1]);
  assert.deepEqual(waits, []);
  assert.equal(classifyReach({ status: twice.status }).reachability, 'blocked');
  // A Workday detail read that does not name the posting carries no title.
  const empty = await reachPosting('workday', 'https://acme.wd1.myworkdayjobs.com/External/job/X/Y_R1', { fetchImpl: async () => answer(200, { other: 1 }), sleep });
  assert.equal(empty.title, null);
});

test('Layer 2: a form behind a Cloudflare challenge is blocked with its evidence, not a regression', () => {
  const challenge = { vendor: 'cloudflare', httpStatus: 429, mitigated: 'challenge', ray: 'a68ec7c6693f423a-EWR' };
  const c = classifyFormRow({ portal: 'workday', posting: { url: 'https://x.wd5.myworkdayjobs.com/en-US/S/job/1/apply' }, opened: false, challenge, error: 'No supported form fields were found on this page.' });
  assert.deepEqual([c.status, c.reachability, c.challenge, c.extraction], ['blocked', 'blocked', 'bot-check', 'not-verified']);
  assert.match(c.detail, /HTTP 429, cf-mitigated: challenge, ray a68ec7c6693f423a-EWR/);
  assert.deepEqual(c.challengeEvidence, challenge);
  // Without the evidence the same message is still a regression (Plainhand read a real page wrong).
  assert.equal(classifyFormRow({ portal: 'workday', opened: false, error: 'No supported form fields were found on this page.' }).status, 'regression');
  // Strict mode fails any other portal's form behind a bot check; Workday's is a known block.
  assert.deepEqual(strictFormChallengeFindings([c]), []);
  assert.deepEqual(strictFormChallengeFindings([{ ...c, id: 'ats-form.lever' }]).map(f => f.id), ['ats-form.lever.strict-challenge']);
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

test('Workday nightly reads one page and stops across candidates on search or detail throttling', async () => {
  const { createWorkdayPacer } = await import('../providers/workday.mjs');
  const { workdayApplication } = await import('../benchmarks/benchmark-real-sites.mjs');
  const def = { id: 'workday', provider: 'workday', candidates: ['one', 'two'].map(name => [name, `https://${name}.wd1.myworkdayjobs.com/en-US/Jobs`]) };
  for (const stage of ['search', 'detail', 'success']) {
    const calls = [];
    let now = 0;
    const schedule = createWorkdayPacer({ now: () => now, sleep: async ms => { now += ms; } });
    const http = { fetchJson: async () => {
      calls.push(['search', now]);
      if (stage === 'search') throw Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: '300000' });
      return { total: 100, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: 'Engineer', externalPath: '/job/Test/R' + i })) };
    } };
    const probe = async () => {
      calls.push(['detail', now]);
      return { status: stage === 'detail' ? 429 : 200, title: 'Engineer', probe: 'workday-detail' };
    };
    const row = await boardCanary(def, { schedule, http, probe });
    assert.deepEqual(calls, stage === 'search' ? [['search', 0]] : [['search', 0], ['detail', 15000]]);
    assert.equal(row.status, stage === 'success' ? 'pass' : 'blocked');
    assert.equal(strictReachabilityFindings([row]).length, stage === 'success' ? 0 : 1);
    const state = nextWorkdayState([row], 'run', 0);
    assert.equal(state.nextAt, stage === 'search' ? 300000000 : 172800000);
    if (stage === 'success') assert.equal(workdayApplication(row.sample.url).url, 'https://one.wd1.myworkdayjobs.com/en-US/Jobs/job/Test/R0/apply');
  }
  for (const url of ['https://example.org/Jobs/job/Test', 'https://one.wd1.myworkdayjobs.com/Jobs/job/../login', 'https://one.wd1.myworkdayjobs.com/Jobs/job/Test?redirect=1']) assert.throws(() => workdayApplication(url));
});

test('the Workday canary reads the board and the posting with the client the app itself uses', async () => {
  const seam = Symbol.for('plainhand.test.discoveryFetch'), previous = globalThis[seam], calls = [];
  globalThis[seam] = async (url, init) => {
    calls.push([init.method || 'GET', new URL(url).pathname, init.headers['user-agent']]);
    return Response.json(init.method === 'POST' ? { total: 1, jobPostings: [{ title: 'Engineer', externalPath: '/job/Test/R1' }] } : { jobPostingInfo: { title: 'Engineer' } });
  };
  try {
    const { DISCOVERY_USER_AGENT } = await import('../plainhand/jobs.mjs');
    const def = { id: 'workday', provider: 'workday', candidates: [['NVIDIA', 'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite']] };
    const row = await boardCanary(def, { schedule: request => request() });
    assert.equal(row.status, 'pass', row.detail);
    const base = '/wday/cxs/nvidia/NVIDIAExternalCareerSite/';
    assert.deepEqual(calls, [['POST', base + 'jobs', DISCOVERY_USER_AGENT], ['GET', base + 'job/Test/R1', DISCOVERY_USER_AGENT]]);
  } finally { if (previous) globalThis[seam] = previous; else delete globalThis[seam]; }
});

test('a named Workday bot check is reported as blocked without failing the run; anything unproven still fails', async () => {
  const { createWorkdayPacer } = await import('../providers/workday.mjs');
  const { decideAction } = await import('../scripts/real-sites-issue.mjs');
  const def = { id: 'workday', provider: 'workday', candidates: [['one', 'https://one.wd1.myworkdayjobs.com/en-US/Jobs']] };
  const passes = rows => {
    const rec = createRecorder(2, 'workday', 'live-strict', { minChecks: 0 });
    for (const row of rows) recordCanary(rec, row);
    for (const f of [...strictReachabilityFindings(rows), ...strictFormChallengeFindings(rows)]) rec.check(f.id, false, f.detail, { severity: f.severity });
    return rec.result().passed;
  };
  for (const stage of ['search', 'detail']) for (const botCheck of [true, false]) for (const status of [403, 429]) {
    let now = 0;
    const schedule = createWorkdayPacer({ now: () => now, sleep: async ms => { now += ms; } });
    const http = { fetchJson: async () => {
      if (stage === 'search') throw Object.assign(new Error('refused'), { status, botCheck });
      return { total: 1, jobPostings: [{ title: 'Engineer', externalPath: '/job/Test/R1' }] };
    } };
    const row = await boardCanary(def, { schedule, http, probe: async () => ({ status, botCheck, probe: 'workday-detail' }) });
    const label = `${stage} HTTP ${status}, named ${botCheck}`;
    assert.equal(row.status, 'blocked', label);
    if (botCheck) assert.equal(row.challenge, 'bot-check', label);
    assert.equal(passes([row]), botCheck, label);
    assert.equal(nextWorkdayState([row], 'run', 0).failedRun, botCheck ? null : 'run', label);
    // The coverage is still missing, so a green run never closes the alert.
    assert.equal(decideAction({ outcome: 'success', existingIssue: { number: 1 }, report: { canaries: [row] } }).action, 'noop', label);
  }
  const challenge = { vendor: 'cloudflare', httpStatus: 429, mitigated: 'challenge' };
  const form = portal => classifyFormRow({ portal, opened: false, challenge });
  assert.equal(passes([form('workday')]), true);
  assert.equal(passes([form('lever')]), false, 'only Workday has the exception');
  assert.equal(passes([classifyFormRow({ portal: 'workday', opened: false, httpStatus: 403, error: 'HTTP 403' })]), false);
  const answer = headers => async () => ({ status: 429, headers: new Headers(headers), body: { cancel: async () => {} } });
  const link = 'https://one.wd1.myworkdayjobs.com/en-US/Jobs/job/Test/R1';
  assert.equal((await reachPosting('workday', link, { fetchImpl: answer({ 'cf-mitigated': 'challenge' }) })).botCheck, true);
  assert.equal((await reachPosting('workday', link, { fetchImpl: answer({}) })).botCheck, false);
});

test('deferred nights are unverified and preserve Workday alert history', async () => {
  const { decideAction } = await import('../scripts/real-sites-issue.mjs');
  const limited = classifyFormRow({ portal: 'workday', opened: false, rateLimited: true, error: 'HTTP 429' });
  assert.equal(strictFormChallengeFindings([limited]).length, 1);
  const off = { id: 'board.workday', group: 'board', status: 'deferred' };
  const rec = createRecorder(2, 'off');
  recordCanary(rec, off);
  assert.equal(rec.checks.length, 0);
  assert.equal(strictReachabilityFindings([off]).length, 0);
  assert.equal(summarize([off]).deferred, 1);
  assert.equal(decideAction({ outcome: 'success', existingIssue: { number: 1 }, report: { canaries: [off] } }).action, 'noop');
  assert.equal(decideAction({ outcome: 'failure', previousCompletedRuns: [{ conclusion: 'success' }], report: { previousWorkdayFailure: 'previous' } }).action, 'create');
});
