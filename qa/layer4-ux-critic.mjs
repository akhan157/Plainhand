#!/usr/bin/env node
// Layer 4 — Automated fresh-eyes UX and visual critic.
//
//   node qa/layer4-ux-critic.mjs [--vision] [--vision-cmd "claude -p"] [--out output]
//
// Walks the key screens of a real local Plainhand (ephemeral port, throwaway workspace,
// the built-in sample workspace for realistic content) at desktop 1440×900 and mobile
// 390×844, in light and dark, plus the extension popup at 360×520. Saves every screen to
// output/qa-screenshots/ and runs deterministic gates on each:
//   P1  horizontal overflow · a primary button off-screen or clipped · interactive
//       controls covering each other · developer jargon or leaks (stack traces, Exit code,
//       TypeError:, undefined, NaN, [object Object], raw JSON) · a spinner still busy
//       after the page settles · an icon-only button or link with no accessible name ·
//       a broken image
//   P2  a loopback URL in plain copy · a dead "#" link · a literal "null"
// --vision also sends each screenshot to a local vision model (default: the Claude CLI)
// and adds its P0/P1/P2 findings. Exit code 1 on any P0 or P1.
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createRecorder, finishStandalone, scanJargon, parseArgs, isMain, ROOT, OUTPUT, LAYER_MIN_CHECKS } from './lib/common.mjs';

export const VIEWPORTS = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
export const SCREENS = ['home', 'jobs', 'applications', 'profile', 'campaigns', 'insights', 'activity', 'usage', 'connections', 'workspace', 'help'];
// The visible page heading each route must reach. A route that silently stays on the previous
// screen (or lands on the wrong one) never matches, so it cannot pass as a fresh screenshot.
export const SCREEN_HEADINGS = {
  home: /Welcome back|Your next chapter/, jobs: /^\s*(?:Jobs|Your roles)\b/, applications: /^\s*Applications\b/, profile: /Profile & brain/,
  campaigns: /^\s*Campaigns\b/, insights: /^\s*Insights\b/, activity: /^\s*Activity\b/, usage: /^\s*AI usage\b/,
  connections: /^\s*Connections\b/, workspace: /^\s*Settings\b/, help: /^\s*(?:Get help|Help)\b/,
};
// Every viewport × theme captures first run plus each screen; light adds the job packet; then the popup.
export const EXPECTED_SCREENS = Object.keys(VIEWPORTS).length * 2 * (1 + SCREENS.length) + Object.keys(VIEWPORTS).length + 1;

// Everything the deterministic gates need, measured in the page. Pure DOM; no app code.
export async function measurePage(page) {
  return page.evaluate(() => {
    const visible = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05 && !el.closest('[hidden],[aria-hidden="true"],.visually-hidden,.sr-only'); };
    const describe = el => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 60);
    const root = document.documentElement;
    const out = { width: innerWidth, overflowX: Math.max(root.scrollWidth, document.body.scrollWidth) - root.clientWidth, clipped: [], overlaps: [], unlabeled: [], brokenImages: [], deadLinks: [], busy: [], text: document.body.innerText };
    // Fixed, sticky and scroll containers clip on purpose; only the page itself must fit.
    const scrolls = el => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth) return true; } return false; };
    const controls = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=link]')].filter(visible);
    for (const el of controls.filter(el => el.matches('button.primary, .button.primary, a.primary, [data-primary]'))) {
      const r = el.getBoundingClientRect();
      if ((r.right > innerWidth + 1 || r.left < -1) && !scrolls(el)) out.clipped.push(`${describe(el)} (${Math.round(r.left)}–${Math.round(r.right)} of ${innerWidth}px)`);
    }
    const boxes = controls.filter(el => !el.closest('label') || el.matches('input,select,textarea')).map(el => ({ el, r: el.getBoundingClientRect() })).filter(b => b.r.width >= 8 && b.r.height >= 8);
    for (let i = 0; i < boxes.length && out.overlaps.length < 10; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (w <= 0 || h <= 0) continue;
      const smaller = Math.min(a.r.width * a.r.height, b.r.width * b.r.height);
      if (w * h / smaller < 0.5) continue;
      // Stacked layers (a sheet over the page) are not overlapping controls: at each control's
      // centre the hit test must land on one of the two controls, not on a third layer above both.
      const within = (hit, el) => hit && (el === hit || el.contains(hit) || hit.contains(el));
      const between = ({ r }) => { const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return within(hit, a.el) || within(hit, b.el); };
      if (!between(a) || !between(b)) continue;
      // A fixed or sticky bar (the phone tab bar, a sticky header) sits over scrolled content by design.
      const pinned = el => { for (let p = el; p && p !== document.body; p = p.parentElement) if (/fixed|sticky/.test(getComputedStyle(p).position)) return true; return false; };
      if (pinned(a.el) !== pinned(b.el)) continue;
      // A dialog or sheet covers the page behind it on purpose.
      const layer = el => el.closest('[role=dialog],[aria-modal=true],dialog');
      if (layer(a.el) !== layer(b.el)) continue;
      out.overlaps.push(`${describe(a.el)} ↔ ${describe(b.el)}`);
      if (out.overlaps.length >= 10) break;
    }
    for (const el of controls.filter(el => el.matches('button, a[href], [role=button]'))) {
      const name = (el.getAttribute('aria-label') || '').trim() || (el.textContent || '').trim() || (el.getAttribute('title') || '').trim()
        || [...(el.getAttribute('aria-labelledby') || '').split(/\s+/)].map(id => id && document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' ')
        || [...el.querySelectorAll('img[alt]')].map(img => img.alt.trim()).join(' ');
      if (!name) out.unlabeled.push(el.outerHTML.slice(0, 120));
    }
    for (const img of [...document.images].filter(visible)) if (img.complete && img.naturalWidth === 0) out.brokenImages.push(img.getAttribute('src')?.slice(0, 100) || '(no src)');
    for (const a of [...document.querySelectorAll('a[href="#"], a[href=""]')].filter(visible)) if (!a.getAttribute('role') && !a.onclick) out.deadLinks.push(describe(a));
    for (const el of [...document.querySelectorAll('[aria-busy="true"], .spinner, .loading, [role=progressbar]:not([aria-valuenow])')].filter(visible)) out.busy.push(describe(el) || el.className);
    return out;
  });
}

// Measurements → findings. Exported so the self-test can feed it injected bugs.
export function uxFindings(m, where) {
  const f = [];
  const add = (severity, id, title, detail) => f.push({ severity, id: `${where}.${id}`, title: `${where}: ${title}`, detail });
  if (m.overflowX > 1) add('P1', 'overflow', 'page scrolls sideways', `content is ${m.overflowX}px wider than the ${m.width}px viewport`);
  if (m.clipped.length) add('P1', 'clipped-primary', 'primary button off-screen', m.clipped.join('; '));
  if (m.overlaps.length) add('P1', 'overlap', 'interactive controls overlap', m.overlaps.join('; '));
  if (m.unlabeled.length) add('P1', 'unlabeled', `${m.unlabeled.length} button(s) or link(s) with no accessible name`, m.unlabeled.slice(0, 3).join(' | '));
  if (m.brokenImages.length) add('P1', 'broken-image', 'broken image', m.brokenImages.join(', '));
  if (m.busy.length) add('P1', 'stuck-spinner', 'still loading after the page settled', m.busy.join(', '));
  if (m.deadLinks.length) add('P2', 'dead-link', 'link goes nowhere (#)', m.deadLinks.join(', '));
  for (const hit of scanJargon(m.text)) add(hit.severity, `copy-${hit.id}`, `"${hit.id}" visible to the person`, hit.sample);
  return f;
}

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  // Spinners get 6 s to finish before they count as stuck.
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"], .spinner'), null, { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(250);
}

async function audit(rec, page, where, shots, captured) {
  await settle(page);
  const file = path.join(shots, `${where}.png`);
  await page.screenshot({ path: file, fullPage: true });
  captured.push({ where, file });
  const m = await measurePage(page);
  const found = uxFindings(m, where);
  rec.checks.push({ id: `screen.${where}`, ok: !found.some(x => x.severity !== 'P2'), detail: found.map(x => x.id).join(', ') });
  for (const x of found) rec.finding(x.severity, x.id, x.title, x.detail);
}

// A vision model's review of one screenshot, as { findings: [{ severity, title, detail }] }.
// Returns null when the reply is not that shape: a review that cannot be read is not a pass.
// Strict: a findings list with any entry that breaks the schema (an unknown severity, a
// missing or non-string title, a non-string detail) is unreadable as a whole, never quietly
// trimmed to the entries that happen to fit — a dropped entry could be the one real P0.
export function visionSchemaErrors(findings) {
  if (!Array.isArray(findings)) return ['"findings" is not an array'];
  const errors = [];
  findings.forEach((x, i) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) { errors.push(`findings[${i}] is not an object`); return; }
    if (!['P0', 'P1', 'P2'].includes(x.severity)) errors.push(`findings[${i}].severity ${JSON.stringify(x.severity)} is not P0, P1 or P2`);
    if (typeof x.title !== 'string' || !x.title.trim()) errors.push(`findings[${i}].title is missing or not a string`);
    if (x.detail !== undefined && typeof x.detail !== 'string') errors.push(`findings[${i}].detail is not a string`);
  });
  return errors;
}
export function readVision(text) {
  const match = String(text || '').match(/\{[\s\S]*\}/);
  if (!match) return { error: 'the reply holds no JSON object' };
  try {
    const data = JSON.parse(match[0]);
    let body = data;
    if (data && typeof data.result === 'string') {
      const inner = data.result.match(/\{[\s\S]*\}/)?.[0];
      if (!inner) return { error: 'the model result holds no JSON object' };
      body = JSON.parse(inner);
    }
    if (!body || typeof body !== 'object' || !('findings' in body)) return { error: 'the JSON has no "findings" field' };
    const errors = visionSchemaErrors(body.findings);
    if (errors.length) return { error: `schema-invalid findings: ${errors.slice(0, 4).join('; ')}` };
    return { findings: body.findings.map(x => ({ severity: x.severity, title: x.title, ...(x.detail !== undefined ? { detail: x.detail } : {}) })) };
  } catch (error) { return { error: `the JSON does not parse: ${error.message}` }; }
}
export function parseVision(text) {
  const read = readVision(text);
  return read.error ? null : read.findings;
}

const VISION_PROMPT = file => `You are a strict UX reviewer for Plainhand, a job-application app for non-technical people. Read the screenshot at ${file} and list real problems a first-time, non-technical user would hit: unreadable or overlapping text, cut-off buttons, confusing or technical wording, missing next step, broken layout, poor contrast. Severity: P0 = blocks the task or leaks private data; P1 = clearly broken or confusing; P2 = polish. Do not report taste. Reply with JSON only: {"findings":[{"severity":"P1","title":"...","detail":"..."}]}. Reply {"findings":[]} if nothing is wrong.`;

// Returns how many captured screenshots the vision model actually reviewed.
export async function vision(rec, captured, { cmd = process.env.QA_VISION_CMD || 'claude -p --output-format json --allowedTools Read', timeoutMs = 240000 } = {}) {
  const [bin, ...base] = cmd.split(/\s+/);
  let reviewed = 0;
  for (const { where, file } of captured) {
    const output = await new Promise(resolve => {
      const child = spawn(bin, [...base, VISION_PROMPT(file)], { cwd: path.dirname(file), stdio: ['ignore', 'pipe', 'pipe'] });
      let text = '';
      child.stdout.on('data', d => { text += d; });
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      child.on('error', error => { clearTimeout(timer); resolve({ error }); });
      child.on('close', code => { clearTimeout(timer); resolve(code === 0 ? { text } : { error: new Error(`exit ${code}`) }); });
    });
    // --vision was asked for explicitly: a review that did not run is a failed gate, not polish.
    if (output.error) { rec.check(`vision.${where}.unavailable`, false, `the vision command failed: ${output.error.message}`, { severity: 'P1', title: `vision review for ${where} could not run` }); continue; }
    const read = readVision(output.text);
    if (read.error) { rec.check(`vision.${where}.invalid-output`, false, `the vision model did not return valid {"findings":[...]} JSON (${read.error}): ${String(output.text || '').replace(/\s+/g, ' ').slice(0, 200)}`, { severity: 'P1', title: `vision review for ${where} returned unreadable output` }); continue; }
    const parsed = read.findings;
    rec.checks.push({ id: `vision.${where}`, ok: true, detail: `${parsed.length} findings` });
    reviewed++;
    for (const x of parsed) rec.finding(x.severity, `vision.${where}.${x.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`, `${where} (vision): ${x.title}`, x.detail || '');
  }
  return reviewed;
}

// The vision-specific floor. The deterministic checks alone clear the Layer 4 check floor, so
// a --vision run that reviewed no screenshot, or fewer than were captured, would otherwise
// pass on them: it is a P1 instead. Returns the counts the summary records.
export function visionFloor(rec, { captured = 0, reviewed = 0 } = {}) {
  const ok = captured > 0 && reviewed > 0 && reviewed >= captured;
  rec.check('vision.reviewed-all', ok, `the vision critic reviewed ${reviewed} of ${captured} captured screenshots`, { severity: 'P1', title: captured ? 'The vision critic did not review every captured screen' : 'No screens were captured for the vision critic to review' });
  return { visionReviewed: reviewed, visionExpected: captured };
}

async function popupScreen(rec, shots, captured) {
  const ext = path.join(ROOT, 'extension');
  const profile = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-popup-'));
  const context = await chromium.launchPersistentContext(profile, { headless: true, channel: 'chromium', viewport: { width: 360, height: 520 }, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  try {
    let [worker] = context.serviceWorkers();
    worker ||= await context.waitForEvent('serviceworker', { timeout: 30000 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`chrome-extension://${new URL(worker.url()).host}/popup/popup.html`);
    await page.getByRole('button', { name: 'Connect to local Plainhand' }).waitFor({ timeout: 15000 });
    await audit(rec, page, 'extension-popup-signed-out', shots, captured);
    rec.check('extension-popup.no-errors', !errors.length, errors.join(' | '));
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
}

export async function run({ vision: withVision = false, 'vision-cmd': visionCmd, out = OUTPUT } = {}) {
  const rec = createRecorder(4, 'Fresh-eyes UX & visual critic', withVision ? 'deterministic+vision' : 'deterministic', { minChecks: LAYER_MIN_CHECKS[4] });
  const shots = path.join(out, 'qa-screenshots');
  await rm(shots, { recursive: true, force: true });
  await mkdir(shots, { recursive: true });
  const { createPlainhand } = await import('../plainhand-server.mjs');
  const { fixtureAgent, fixtureProviders } = await import('../plainhand/test-fixtures.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-l4-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false, workflowOptions: { agent: fixtureAgent } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const captured = [];
  const errors = [];
  let visionSummary = {};
  try {
    for (const [size, viewport] of Object.entries(VIEWPORTS)) {
      for (const theme of ['light', 'dark']) {
        const context = await browser.newContext({ viewport, colorScheme: theme, serviceWorkers: 'block' });
        const page = await context.newPage();
        page.on('pageerror', e => errors.push(`${size}/${theme}: ${e.message}`));
        await page.goto(base);
        await page.getByRole('heading', { name: 'Your next chapter starts here.' }).waitFor({ timeout: 20000 });
        await audit(rec, page, `${size}-${theme}-first-run`, shots, captured);
        // The built-in sample workspace: realistic content on every screen.
        await page.getByRole('button', { name: 'Take a look around' }).click();
        await page.getByRole('heading', { name: /Welcome back/ }).waitFor({ timeout: 20000 });
        for (const view of SCREENS) {
          await rec.step(`${size}-${theme}-${view}`, async () => {
            await page.evaluate(view => { location.hash = view; }, view);
            const heading = SCREEN_HEADINGS[view];
            if (!heading) throw new Error(`no expected heading is defined for #${view}`);
            await page.locator('h1').filter({ hasText: heading }).first().waitFor({ state: 'visible', timeout: 15000 })
              .catch(async () => { throw new Error(`#${view} never showed a heading matching ${heading}; visible h1: ${JSON.stringify(await page.locator('h1').allInnerTexts().catch(() => []))}`); });
            await audit(rec, page, `${size}-${theme}-${view}`, shots, captured);
          });
        }
        if (theme === 'light') await rec.step(`${size}-job-panel`, async () => {
          await page.evaluate(() => { location.hash = 'home'; });
          await page.getByRole('button', { name: 'Financial Analyst, Rotational Program', exact: true }).first().click();
          await page.getByRole('tab', { name: 'Packet', exact: true }).click();
          await page.getByRole('heading', { name: 'Resume preview', exact: true }).waitFor({ timeout: 15000 });
          await audit(rec, page, `${size}-light-job-packet`, shots, captured);
        });
        await context.close();
      }
    }
    await rec.step('extension-popup', () => popupScreen(rec, shots, captured));
    rec.check('no-page-errors', !errors.length, errors.slice(0, 5).join(' | '));
    rec.check('screens-captured', captured.length >= EXPECTED_SCREENS, `${captured.length} of ${EXPECTED_SCREENS} expected screens captured; skipped or failed screens are not reviewed`, { severity: 'P1', title: 'Some screens were never captured' });
    if (withVision) {
      const reviewed = await vision(rec, captured, visionCmd ? { cmd: visionCmd } : {});
      visionSummary = visionFloor(rec, { captured: captured.length, reviewed });
    }
  } finally { await browser.close(); await app.close(); await rm(root, { recursive: true, force: true }); }
  // A --vision run that never reached the review (a crash before it) still reports 0 reviewed.
  if (withVision && !('visionReviewed' in visionSummary)) visionSummary = visionFloor(rec, { captured: captured.length, reviewed: 0 });
  const visionNote = withVision ? [`Vision critic reviewed ${visionSummary.visionReviewed} of ${visionSummary.visionExpected} captured screens.`] : [];
  return rec.result({ screenshots: path.relative(ROOT, shots), screens: captured.length, ...visionSummary, notes: [`${captured.length} screens captured to ${path.relative(ROOT, shots)} (desktop 1440×900, mobile 390×844, light and dark, extension popup 360×520).`, ...visionNote] });
}

if (isMain(import.meta.url)) {
  const args = parseArgs();
  const result = await run({ ...args, out: args.out ? path.resolve(args.out) : OUTPUT });
  await finishStandalone(result, args.out ? { out: path.resolve(args.out) } : {});
  process.exit(process.exitCode || 0);
}
