#!/usr/bin/env node
// Layer 3 — Multi-persona A-to-Z end-to-end runner.
//
//   node qa/layer3-e2e-personas.mjs [--mode deterministic|live] [--provider claude|codex]
//                                   [--personas 1,2,3] [--timeout 900] [--out output]
//
// Each persona gets a real local Plainhand server (ephemeral port, throwaway workspace),
// a real Chromium driven through the UI the way a person clicks, and a local sandbox
// employer form (the app's own ApplicationBrowser with an in-memory page; nothing is
// ever submitted). Personas:
//   1  Novice international graduate: .docx resume, +91 phone, Bengaluru → onboarding,
//      profile, interview, master, job, evaluate, prepare, approve, fill, submit + undo.
//   2  Career switcher: two-column PDF with a 14-month gap → gap question, Skip-guard on a
//      low-fit role (needs a reason), tailored PDF, fill.
//   3  Experienced engineer: board discovery → clear searched roles + undo → tailor → PDF
//      check → fill → the real Chrome extension paired with this local Plainhand (approval
//      page, save a job, fill the approved form with the approved resume, an embedded
//      iframe and a navigation, I submitted this) → Get help report with zero personal details.
//
// --mode deterministic (default, CI): a scripted agent grounded in each persona's own
// resume sentences. --mode live --provider claude|codex: real AI CLI calls on this
// computer, generous timeouts, failures reported as findings rather than crashes. Job
// discovery and posting checks stay local in both modes: no employer site is contacted.
import { mkdtemp, readFile, rm, mkdir, writeFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createRecorder, finishStandalone, scanJargon, parseArgs, isMain, ROOT, OUTPUT, LAYER_MIN_CHECKS } from './lib/common.mjs';
import * as R from './fixtures/resume-fixtures.mjs';

const NAV = (page, name) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name });
const CHASSIS = 'Designed and tested a lightweight chassis for a Formula SAE team';
const DEGREE = 'B.S. Mechanical Engineering, Example University, 2027';

export const PERSONAS = [
  {
    n: 1, id: 'novice-international-graduate', title: 'Novice international graduate (.docx, +91, Bengaluru)',
    file: { name: 'Aanya Iyer CV.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: async () => R.graduateDocx() },
    contact: { name: 'Aanya Iyer', email: 'aanya.iyer@example.com', phone: '+91 98450 12345' },
    profile: { location: 'Bengaluru, Karnataka, India', timezone: 'Asia/Kolkata', roles: 'Graduate Mechanical Engineer', graduation: '2026', story: 'I like building and testing physical things.', voice: 'Plain and friendly.', constraints: 'Entry-level roles, open to relocating.' },
    proof: 'Built and tested a 3D-printed battery bracket that cut assembly time by 20%', degree: 'B.Tech Mechanical Engineering, Example Institute of Technology, 2026', headline: 'Mechanical Engineering Graduate',
    roles: [{ title: 'Graduate Mechanical Engineer', company: 'Test Company', location: 'Remote', url: 'https://jobs.lever.co/test/p1-graduate' }],
    apply: 'Graduate Mechanical Engineer', story: 'I designed the bracket myself and ran every fit test on the assembly line.',
  },
  {
    n: 2, id: 'career-switcher-gap', title: 'Career switcher with a 14-month gap and a two-column PDF',
    file: { name: 'dana-okoye-resume.pdf', mime: 'application/pdf', html: R.SWITCHER_HTML },
    contact: { name: 'Dana Okoye', email: 'dana.okoye@example.com', phone: '(312) 555-0188' },
    profile: { location: 'Chicago, IL', timezone: 'America/Chicago', roles: 'UX Researcher', graduation: '2016', story: 'I moved from teaching into UX research.', voice: 'Warm and direct.', constraints: 'Hybrid in Chicago.' },
    proof: 'Ran 22 moderated usability sessions for a city benefits portal', degree: 'B.S. Biology, Example College, 2016', headline: 'UX Researcher',
    roles: [
      { title: 'UX Researcher', company: 'Test Company', location: 'Chicago', url: 'https://jobs.lever.co/test/p2-ux-researcher' },
      { title: 'Principal Quantitative Research Scientist', company: 'Test Company', location: 'Chicago', url: 'https://jobs.lever.co/test/p2-principal', lowFit: true },
    ],
    apply: 'UX Researcher', story: 'I ran the usability sessions myself and wrote up every finding.', gap: true,
    // The narrow right column wraps the degree line in the extracted text; evidence must quote it as it reads.
    quoteAs: { 'B.S. Biology, Example College, 2016.': 'B.S. Biology, Example College,\n2016.' },
  },
  {
    n: 3, id: 'experienced-engineer-extension', title: 'Experienced engineer using boards and the extension',
    file: { name: 'Lukas_Brandt_CV.pdf', mime: 'application/pdf', html: R.EU_CV_HTML },
    contact: { name: 'Lukas Brandt', email: 'lukas.brandt@example.com', phone: '+49 30 1234 5678' },
    profile: { location: 'Berlin, Germany', timezone: 'Europe/Berlin', roles: 'Senior Backend Engineer', graduation: '2017', story: 'I build reliable backend systems.', voice: 'Precise.', constraints: 'Remote in the EU.' },
    proof: 'Reduced p95 latency of the booking API by 48%', degree: 'M.Sc. Informatik, Technische Universität Berlin, 2017', headline: 'Senior Backend Engineer',
    roles: [
      { title: 'Senior Backend Engineer', company: 'Test Company', location: 'Remote, EU', url: 'https://jobs.lever.co/test/p3-backend' },
      { title: 'Platform Engineer', company: 'Test Company', location: 'Berlin', url: 'https://jobs.lever.co/test/p3-platform' },
      { title: 'Site Reliability Engineer', company: 'Test Company', location: 'London', url: 'https://jobs.lever.co/test/p3-sre' },
    ],
    apply: 'Senior Backend Engineer', story: 'I led the latency work end to end and measured every release.', board: true, extension: true, help: true,
  },
];

// The scripted agent: the repo's fixture agent with its sentences swapped for the
// persona's own resume sentences, so every evidence quote really is in their resume.
export function personaAgent(persona, { fixtureAgent }) {
  const lower = s => s[0].toLowerCase() + s.slice(1);
  const swap = value => {
    if (typeof value === 'string') return value
      .replaceAll(`Formula SAE: ${lower(CHASSIS.replace(' for a Formula SAE team', ''))}`, persona.proof)
      .replaceAll(CHASSIS, persona.proof).replaceAll(lower(CHASSIS), lower(persona.proof))
      .replaceAll('I designed and tested a lightweight chassis', `I ${lower(persona.proof)}`)
      .replaceAll(DEGREE, persona.degree).replaceAll('Mechanical Engineering Graduate', persona.headline);
    if (Array.isArray(value)) return value.map(swap);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swap(v)]));
    return value;
  };
  return (provider, instruction, data, options) => {
    options?.onUsage?.({ inputTokens: 100, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0, reportedUsd: 0.001, models: ['qa-scripted-model'] });
    if (instruction.includes('Evaluate this') && persona.roles.some(r => r.lowFit && JSON.stringify(data || {}).includes(r.title))) {
      return { score: 2.9, recommendation: 'Skip', summary: 'This role asks for years of quantitative research you have not described.', matches: [{ text: 'Research sessions', evidence: [{ sourceId: 'cv', quote: persona.proof + '.' }] }], gaps: ['No quantitative research role documented.'], questions: [], legitimacyNotes: [] };
    }
    const fixQuotes = value => {
      if (Array.isArray(value)) return value.map(fixQuotes);
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'quote' && persona.quoteAs?.[v] ? persona.quoteAs[v] : fixQuotes(v)]));
      return value;
    };
    return fixQuotes(swap(fixtureAgent(provider, instruction, data)));
  };
}

async function fileBytes(persona, browser) {
  if (persona.file.bytes) return persona.file.bytes();
  const page = await browser.newPage();
  try { await page.setContent(persona.file.html); return await page.pdf({ format: 'Letter', printBackground: true, margin: { top: '0.6in', bottom: '0.6in', left: '0.7in', right: '0.7in' } }); } finally { await page.close(); }
}

async function runPersona(rec, persona, { mode, provider, timeoutMs, shots, browser }) {
  const P = `p${persona.n}`;
  const { createPlainhand } = await import('../plainhand-server.mjs');
  const { fixtureAgent, fixtureProviders } = await import('../plainhand/test-fixtures.mjs');
  const { fixtureApplicationBrowser } = await import('../plainhand/test-browser-fixture.mjs');
  const { pdfjsText } = await import('../plainhand/pdf-text.mjs');
  const root = await mkdtemp(path.join(tmpdir(), `plainhand-qa-${P}-`));
  const ats = fixtureApplicationBrowser({ gated: true });
  const live = mode === 'live';
  const app = await createPlainhand({ root, ...(live ? {} : { providers: fixtureProviders }), startFeatures: false, browser: ats.application, workflowOptions: {
    ...(live ? {} : { agent: personaAgent(persona, { fixtureAgent }) }),
    // Discovery and posting checks stay local in both modes: no employer site is contacted.
    verifier: async url => {
      const matched = persona.roles.find(r => r.url === url) || persona.roles[0];
      const description = matched.lowFit
        ? `${matched.title} at ${matched.company} (${matched.location}). Requires a PhD in quantitative finance or applied mathematics, 8+ years building stochastic pricing models in C++, and production algorithmic trading experience.`
        : `${matched.title} at ${matched.company} (${matched.location}). About the role: You will own core delivery, collaborate across product and engineering, and bring hands-on experience similar to: ${persona.proof}. Qualifications: ${persona.degree} or equivalent practical background, strong measurable impact, and clear written communication. Location: ${matched.location}.`;
      return { state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description, checkedAt: new Date().toISOString(), reason: 'QA sandbox posting.' };
    },
    scanner: async () => persona.roles.map(({ title, company, location, url }) => ({ title, company, location, url })),
  } });
  if (live) await app.workspace.mutate(state => { state.provider = provider; });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true, serviceWorkers: 'block' });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  await context.addInitScript(() => { window.__qaRejections = []; addEventListener('unhandledrejection', e => window.__qaRejections.push(String(e.reason?.message || e.reason))); });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) errors.push(`console: ${m.text()}`); });
  const T = { timeout: timeoutMs };
  const status = text => page.getByRole('status').filter({ hasText: text }).first().waitFor(T);
  const shot = async name => { await page.screenshot({ path: path.join(shots, `${P}-${name}.png`), fullPage: true }).catch(() => {}); };
  const panel = page.locator('aside.context');
  // Visible copy gate at each checkpoint.
  const copyGate = async where => {
    const text = await page.locator('body').innerText().catch(() => '');
    for (const hit of scanJargon(text, { allow: ['loopback-url', 'null-literal'] })) rec.check(`${P}.copy.${where}.${hit.id}`, false, hit.sample, { severity: hit.severity, title: `${persona.title}: "${hit.id}" visible on ${where}` });
  };
  const step = (id, fn, severity = 'P1') => rec.step(`${P}.${id}`, async () => { await fn(); rec.check(`${P}.${id}`, true); }, { severity, title: `${persona.title}: ${id} failed` });
  let resumeBytes = null;
  let stop = false;
  const guard = (id, fn, severity) => stop ? undefined : step(id, fn, severity).then(r => { if (rec.checks.find(c => c.id === `${P}.${id}` && !c.ok)) stop = true; return r; });
  try {
    await guard('landing', async () => { await page.goto(base); await page.getByRole('heading', { name: 'Your next chapter starts here.' }).waitFor(T); await shot('01-landing'); await copyGate('landing'); });
    await guard('import-resume', async () => {
      await NAV(page, /^Profile & brain/).click();
      const basics = page.getByRole('button', { name: /Your basics and resume/ });
      if (await basics.getAttribute('aria-expanded') !== 'true') await basics.click();
      await page.locator('#resume-file').setInputFiles({ name: persona.file.name, mimeType: persona.file.mime, buffer: await fileBytes(persona, browser) });
      await page.locator('.toast-region').filter({ hasText: 'Resume imported' }).first().waitFor(T);
      const read = async label => page.getByLabel(label, { exact: true }).inputValue();
      rec.check(`${P}.contact.name`, (await read('Full name')) === persona.contact.name, `name read as "${await read('Full name')}"`, { severity: 'P1' });
      rec.check(`${P}.contact.email`, (await read('Email')) === persona.contact.email, `email read as "${await read('Email')}"`, { severity: 'P0', title: 'imported email differs from the resume' });
      const phone = await read('Phone');
      rec.check(`${P}.contact.phone`, phone.replace(/\D/g, '') === persona.contact.phone.replace(/\D/g, ''), `phone read as "${phone}"`, { severity: 'P0', title: 'imported phone differs from the resume' });
      const resume = await page.getByLabel('Your resume', { exact: true }).inputValue();
      rec.check(`${P}.resume.proof-kept`, resume.includes(persona.proof), 'the resume text lost the persona’s key sentence', { severity: 'P0' });
      await shot('02-imported');
    }, 'P0');
    await guard('save-profile', async () => {
      for (const [name, value] of Object.entries(persona.profile)) {
        const field = page.locator(`#profile-form [name="${name}"]`);
        if (await field.count()) await field.fill(value);
      }
      await page.getByRole('button', { name: 'Save my profile' }).click();
      await status('Profile saved.');
      await copyGate('profile');
    });
    await guard('connect-ai', async () => {
      await NAV(page, 'Connections').click();
      if (live) { await page.locator('.page-heading h1').waitFor(T); return; }
      await page.getByRole('button', { name: 'Check and use' }).first().click();
      await status('works. Plainhand will use it');
    });
    await guard('interview', async () => {
      await NAV(page, /^Profile & brain/).click();
      const storyStep = page.getByRole('button', { name: /^\d Tell your story/ });
      if (await storyStep.getAttribute('aria-expanded') !== 'true') await storyStep.click();
      await page.getByRole('textbox', { name: 'Your message' }).waitFor(T);
      await page.getByRole('textbox', { name: 'Your message' }).fill(persona.story);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByRole('button', { name: 'This reflects me' }).waitFor(T);
      await page.getByRole('button', { name: 'This reflects me' }).click();
      await status('Understanding reviewed.');
      if (persona.gap) {
        if (!live) await page.getByText(/no job listed between/).first().waitFor({ timeout: Math.min(timeoutMs, 5000) }).catch(() => {});
        const text = await page.locator('main').innerText().catch(() => '');
        const asked = live
          ? (/\b(?:gaps?|breaks?|stretch|time (?:off|away)|between (?:jobs|roles)|no job listed between)\b/i.test(text) && /\b202[45]\b/.test(text))
          : /no job listed between January 2024 and February 2025/.test(text);
        rec.check(`${P}.gap-question`, asked, 'Profile & brain never asks about the 14-month gap (Jan 2024 – Feb 2025)', { severity: 'P1' });
      }
      await shot('03-interview');
    });
    await guard('master-resume', async () => {
      const masterStep = page.getByRole('button', { name: /Approve your master resume/ });
      if (await masterStep.getAttribute('aria-expanded') !== 'true') await masterStep.click();
      const write = page.getByRole('button', { name: 'Write my master resume' });
      if (await write.count()) await write.click();
      const approveBtn = page.getByRole('button', { name: 'Approve my master resume' });
      const retryBtn = page.getByRole('button', { name: 'Write it again' });
      if (live) {
        await approveBtn.or(retryBtn).first().waitFor(T);
        if (!(await approveBtn.isVisible().catch(() => false)) && await retryBtn.isVisible().catch(() => false)) {
          await retryBtn.click();
        }
      }
      await approveBtn.waitFor(T);
      await shot('04-master');
      await copyGate('master');
      await page.getByRole('button', { name: 'Approve my master resume' }).click();
      await status('Master resume approved');
    });
    await guard('discover-roles', async () => {
      await NAV(page, 'Jobs').click();
      await page.getByRole('button', { name: 'Add a company board', exact: true }).click();
      await page.getByRole('textbox', { name: 'Company name', exact: true }).fill('Test Company');
      await page.getByRole('textbox', { name: 'Careers page or board URL' }).fill('jobs.lever.co/test');
      await page.getByRole('button', { name: 'Add source', exact: true }).click();
      await page.getByRole('button', { name: 'Check sources', exact: true }).click();
      for (const role of persona.roles) await page.getByRole('button', { name: role.title, exact: true }).waitFor(T);
      await shot('05-roles');
    });
    if (persona.board) await guard('clear-and-undo', async () => {
      const roles = page.locator('section.card', { has: page.getByRole('heading', { name: 'Your roles' }) });
      await roles.getByRole('button', { name: 'Clear searched roles' }).click();
      const dialog = page.getByRole('dialog', { name: 'Clear searched roles?' });
      await dialog.getByText(`${persona.roles.length} roles will be removed.`).waitFor(T);
      await dialog.getByRole('button', { name: `Clear ${persona.roles.length} roles` }).click();
      const undoBar = roles.getByRole('status').filter({ hasText: `Cleared ${persona.roles.length} roles.` });
      await undoBar.waitFor(T);
      rec.check(`${P}.cleared`, (await app.workspace.load()).jobs.filter(j => persona.roles.some(r => r.url === j.url)).length === 0, 'roles still in the workspace after clearing');
      await undoBar.getByRole('button', { name: 'Undo' }).click();
      for (const role of persona.roles) await page.getByRole('button', { name: role.title, exact: true }).waitFor(T);
      rec.check(`${P}.undo-restored`, (await app.workspace.load()).jobs.filter(j => persona.roles.some(r => r.url === j.url)).length === persona.roles.length, 'Undo did not bring every role back', { severity: 'P0' });
    });
    const low = persona.roles.find(r => r.lowFit);
    if (low) await guard('skip-guard', async () => {
      await page.getByRole('button', { name: low.title, exact: true }).click();
      await panel.getByRole('heading', { name: low.title, exact: true }).waitFor(T);
      await page.getByRole('button', { name: 'Evaluate fit' }).click();
      await page.getByRole('button', { name: 'Choose this role' }).waitFor(T);
      await panel.getByText('Below 4/5').first().waitFor(T);
      // Choosing it with no reason: the decision box under the score says what to type,
      // and the role stays unselected.
      await page.getByRole('button', { name: 'Choose this role' }).click();
      await panel.getByRole('alert').filter({ hasText: 'Enter a specific reason before choosing this role.' }).waitFor(T);
      const job = (await app.workspace.load()).jobs.find(j => j.title === low.title);
      rec.check(`${P}.skip-guard.not-selected`, !job.selected, 'a low-fit role was selected without a reason', { severity: 'P0' });
      await page.getByLabel('Why pursue this role despite the fit score?').fill('I want the quantitative research experience and the team builds civic tools I care about.');
      await page.getByRole('button', { name: 'Save and choose role' }).click();
      await page.getByRole('button', { name: 'Selected for application' }).waitFor(T);
      const chosen = (await app.workspace.load()).jobs.find(j => j.title === low.title);
      rec.check(`${P}.skip-guard.reason-kept`, chosen.selected && /quantitative research/.test(chosen.overrideReason || ''), 'the reason was not saved with the choice', { severity: 'P0' });
      await shot('06-skip-guard');
      await copyGate('skip-guard');
      await page.getByRole('button', { name: 'Close panel' }).click();
    });
    await guard('evaluate-prepare', async () => {
      await page.getByRole('button', { name: persona.apply, exact: true }).click();
      await panel.getByRole('heading', { name: persona.apply, exact: true }).waitFor(T);
      await page.getByRole('button', { name: 'Evaluate fit' }).click();
      await page.getByRole('button', { name: 'Choose this role' }).waitFor(T);
      await page.getByRole('button', { name: 'Choose this role' }).click();
      if (live) {
        const overrideBox = page.getByLabel('Why pursue this role despite the fit score?');
        if (await overrideBox.isVisible().catch(() => false)) {
          await overrideBox.fill(`Direct match for ${persona.apply} based on my background and career goals.`);
          await page.getByRole('button', { name: 'Save and choose role' }).click();
        }
      }
      const prepBtn = page.getByRole('button', { name: 'Prepare application', exact: true });
      await prepBtn.click();
      if (live) {
        const readySignal = panel.getByText('Ready for review', { exact: true });
        const blockedAlert = panel.getByRole('alert').filter({ hasText: /factual review|prepare again|evidence and retry|try again/i });
        await readySignal.or(blockedAlert).first().waitFor(T);
        if (await blockedAlert.first().isVisible().catch(() => false) && await prepBtn.isEnabled().catch(() => false)) {
          await prepBtn.click();
          await readySignal.waitFor(T);
        }
      }
      await page.getByRole('tab', { name: 'Packet', exact: true }).click();
      await page.getByRole('heading', { name: 'Resume preview', exact: true }).waitFor(T);
      await copyGate('packet');
    });
    await guard('pdf', async () => {
      const downloaded = page.waitForEvent('download', T);
      await page.getByRole('link', { name: 'Resume PDF', exact: true }).click();
      const download = await downloaded;
      resumeBytes = await readFile(await download.path());
      rec.check(`${P}.pdf.header`, resumeBytes.subarray(0, 5).toString() === '%PDF-' && resumeBytes.length > 1500, `${resumeBytes.length} bytes, header ${JSON.stringify(resumeBytes.subarray(0, 5).toString())}`, { severity: 'P0', title: 'the tailored resume is not a valid PDF' });
      const text = await pdfjsText(resumeBytes);
      rec.check(`${P}.pdf.name`, text.includes(persona.contact.name), `the PDF does not carry the candidate's name: ${text.slice(0, 120)}`, { severity: 'P0' });
      if (!live) rec.check(`${P}.pdf.proof`, text.replace(/\s+/g, ' ').includes(persona.proof.slice(0, 40)), 'the PDF lost the approved resume line');
      rec.check(`${P}.pdf.no-invented-email`, !/@/.test(text) || text.includes(persona.contact.email), 'the PDF shows an email the candidate never gave', { severity: 'P0' });
      await writeFile(path.join(shots, `${P}-resume.pdf`), resumeBytes);
    }, 'P0');
    await guard('approve', async () => {
      await page.locator('#review-confirm').check();
      await page.getByRole('button', { name: 'Approve this packet' }).click();
      await page.getByText('You approved this exact packet.', { exact: true }).waitFor(T);
      await shot('07-approved');
    });
    await guard('fill', async () => {
      await page.getByRole('button', { name: 'Continue to the application form' }).click();
      await page.getByRole('button', { name: 'Open & inspect application', exact: true }).click();
      await page.getByRole('button', { name: 'Autofill to final review', exact: true }).click();
      await page.getByText('1 form step processed in this run.', { exact: true }).waitFor(T);
      await page.getByText('The answers you reviewed before filling', { exact: false }).click();
      if (live) {
        // If live AI honestly abstained ("Not in your profile", e.g. UX researcher asked
        // for an engineering project), the candidate supplies their own reviewed answer.
        const projectBox = panel.locator('textarea').first();
        if (await projectBox.count() && !(await projectBox.inputValue()).trim()) {
          await projectBox.fill(persona.story);
        }
      }
      const reviewedValues = await panel.locator('input, textarea').evaluateAll(els => els.map(el => String(el.value || '').trim()).filter(Boolean));
      const fillDone = page.waitForResponse(res => res.url().includes('/api/browser/fill') && res.status() === 200, T);
      await page.getByRole('button', { name: 'Fill these reviewed answers', exact: true }).click();
      await fillDone;
      await page.getByRole('heading', { name: 'Last browser checkpoint', exact: true }).waitFor(T);
      await shot('08-filled');
      await copyGate('checkpoint');
      const form = ats.page;
      rec.check(`${P}.fill.name`, (await form.locator('[name=name]').inputValue()) === persona.contact.name, `name field: ${await form.locator('[name=name]').inputValue()}`, { severity: 'P0' });
      rec.check(`${P}.fill.email`, (await form.locator('[name=email]').inputValue()) === persona.contact.email, `email field: ${await form.locator('[name=email]').inputValue()}`, { severity: 'P0' });
      const project = await form.locator('[name=project]').inputValue();
      const reviewedMatch = project.trim().length > 0 && reviewedValues.some(v => v === project.trim());
      rec.check(`${P}.fill.project-approved`, live ? reviewedMatch : project.toLowerCase().includes(persona.proof.slice(0, 30).toLowerCase()) && reviewedMatch, `project answer "${project.slice(0, 120)}" did not match the candidate-reviewed answer`, { severity: 'P0' });
      rec.check(`${P}.fill.sensitive-untouched`, (await form.locator('[name=sponsorship]').inputValue()) === '', 'the sponsorship question was answered automatically', { severity: 'P0' });
      rec.check(`${P}.fill.attestation-untouched`, !(await form.locator('[name=attestation]').isChecked()), 'the attestation box was ticked for the candidate', { severity: 'P0' });
      const uploaded = await form.locator('[name=resume]').evaluate(el => el.files[0]?.name || '');
      rec.check(`${P}.fill.resume-attached`, /\.pdf$/.test(uploaded), `resume input holds "${uploaded}"`);
      rec.check(`${P}.never-submitted`, (await form.evaluate(() => window.submissionCount)) === 0, 'the sandbox form was submitted', { severity: 'P0' });
    }, 'P0');
    await guard('post-submit-undo', async () => {
      await page.getByRole('button', { name: 'Take over the browser', exact: true }).click();
      await status('The browser is yours.');
      // Checked before "I submitted": recording the submission closes the application browser.
      rec.check(`${P}.still-never-submitted`, (await ats.page.evaluate(() => window.submissionCount)) === 0, 'the sandbox form was submitted', { severity: 'P0' });
      await page.getByRole('button', { name: 'I submitted this application' }).click();
      await page.getByRole('button', { name: 'Yes, I submitted it' }).click();
      await status('Application recorded.');
      await panel.getByRole('button', { name: 'I haven’t submitted yet. Undo', exact: true }).click();
      await page.getByRole('button', { name: 'Yes, I haven’t submitted yet' }).click();
      await status('Back to Apply.');
      const job = (await app.workspace.load()).jobs.find(j => j.title === persona.apply);
      rec.check(`${P}.undo.cleared`, job.submittedAt === undefined && job.status !== 'Applied', `after undo: status ${job.status}, submittedAt ${job.submittedAt}`, { severity: 'P0' });
      await shot('09-after-undo');
    });
    // After the undo the role is approved and unsubmitted again: the extension pairs with this
    // same local Plainhand, fills the same form, and records the submission the person makes.
    if (persona.extension) await guard('extension', () => extensionFlow(rec, P, persona, { shots, app, base, timeoutMs }));
    if (persona.help) await guard('problem-report', async () => {
      await page.goto(base + '#help');
      await page.getByRole('heading', { name: 'Get help' }).first().waitFor(T);
      await copyGate('help');
      await page.getByRole('button', { name: 'Copy a problem report' }).click();
      await page.locator('.toast-region').filter({ hasText: /Problem report copied|Could not copy/ }).first().waitFor(T);
      const report = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '') || (await (await fetch(`${base}/api/support/report`, { headers: { 'X-Plainhand-Token': app.token } })).json()).report;
      const leaks = [persona.contact.name, persona.contact.email, persona.contact.phone, persona.contact.phone.replace(/\D/g, ''), persona.proof, 'Test Company', persona.apply, ...persona.roles.map(r => r.url), root].filter(value => value && report.includes(value));
      rec.check(`${P}.report.no-pii`, report.length > 50 && !leaks.length, leaks.length ? `the problem report contains: ${leaks.join(', ')}` : `report ${report.length} chars`, { severity: 'P0', title: 'Get help problem report leaks personal details' });
      await writeFile(path.join(shots, `${P}-problem-report.txt`), report);
      await shot('10-help');
    });
    const rejections = await page.evaluate(() => window.__qaRejections || []).catch(() => []);
    rec.check(`${P}.no-page-errors`, !errors.length, errors.slice(0, 5).join(' | '), { severity: 'P1', title: `${persona.title}: console or page errors` });
    rec.check(`${P}.no-unhandled-rejections`, !rejections.length, rejections.slice(0, 5).join(' | '), { severity: 'P1' });
  } finally {
    if (stop) await shot('failure');
    await context.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}

// A posting page the extension saves, and the employer form it fills. The form page embeds
// a same-site widget iframe with its own unrelated input and button: the fill must leave
// the widget alone whether the content script binds answers per frame or by label.
const P3_SAVED_URL = 'https://jobs.lever.co/test/p3-extension-saved';
const P3_WIDGET_URL = 'https://jobs.lever.co/test/p3-widget';
const P3_SAVED_PAGE = `<!doctype html><html><head><title>Data Engineer at Test Company</title>
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Data Engineer', hiringOrganization: { '@type': 'Organization', name: 'Test Company' }, description: 'Build and run data pipelines for the booking platform.' })}</script></head>
<body><p>TEST FIXTURE · NOT A REAL EMPLOYER</p><main><h1>Data Engineer</h1><p>Test Company is hiring a data engineer to build and run data pipelines.</p></main></body></html>`;
const P3_FORM_PAGE = `<!doctype html><html lang="en"><head><title>Test Company — Senior Backend Engineer</title></head><body><p>TEST FIXTURE · NOT A REAL EMPLOYER</p><h1>Senior Backend Engineer</h1>
<iframe src="${P3_WIDGET_URL}" title="Job alerts" style="width:100%;height:90px;border:0"></iframe>
<form id="application"><label>Full name<input name="name"></label><label>Email<input name="email" type="email"></label><label>Resume<input name="resume" type="file" accept=".pdf"></label><label>Describe an engineering project.<textarea name="project"></textarea></label><label>Will you need sponsorship?<select name="sponsorship"><option value="">Choose an answer</option><option value="yes">Yes</option><option value="no">No</option></select></label><label><input type="checkbox" name="attestation">I attest that this application is accurate.</label><button type="submit" id="submit">Submit application</button></form>
<script>window.submissionCount=0;window.submitClicked=0;document.getElementById('application').onsubmit=e=>{e.preventDefault();window.submissionCount++};document.getElementById('submit').addEventListener('click',()=>{window.submitClicked++});</script></body></html>`;
// The gating widget has a button and text only; the probe widget adds an unrelated input.
const P3_WIDGET_PAGE = `<!doctype html><html><body><p>Get alerts for new openings.</p><button type="button" id="subscribe">Subscribe</button>
<script>window.widgetClicks=0;document.getElementById('subscribe').addEventListener('click',()=>{window.widgetClicks++});</script></body></html>`;
const P3_WIDGET_INPUT_PAGE = `<!doctype html><html><body><form id="alerts"><label>Search other openings<input name="alert-search"></label><button type="submit">Subscribe</button></form>
<script>window.widgetClicks=0;document.getElementById('alerts').onsubmit=e=>{e.preventDefault();window.widgetClicks++};</script></body></html>`;

// The extension in Chromium, against this persona's real local Plainhand: the popup pairs
// through the real /extension-connect approval page, "Save this job" calls
// /api/extension/save-job, "Fill this page" calls match, plan and file (the approved resume
// PDF is attached), and "I submitted this" calls /api/extension/submitted. The extension is a
// temp copy whose manifest also lists the sandbox posting site, standing in for the toolbar
// click (activeTab) a test cannot make; everything else is the shipping code. Job pages are
// served by Playwright routing: no employer site is contacted and nothing is submitted.
async function extensionFlow(rec, P, persona, { shots, app, base, timeoutMs }) {
  const temp = await mkdtemp(path.join(tmpdir(), 'plainhand-qa-ext-'));
  const ext = path.join(temp, 'extension');
  await cp(path.join(ROOT, 'extension'), ext, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(ext, 'manifest.json'), 'utf8'));
  manifest.host_permissions = [...(manifest.host_permissions || []), 'https://jobs.lever.co/*'];
  await writeFile(path.join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const context = await chromium.launchPersistentContext(path.join(temp, 'profile'), { headless: true, channel: 'chromium', viewport: { width: 900, height: 900 }, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  const T = { timeout: Math.min(timeoutMs, 30000) };
  try {
    const employerPosts = [];
    let widgetWithInput = false;
    await context.route('https://jobs.lever.co/**', route => {
      const request = route.request();
      if (request.method() !== 'GET') { employerPosts.push(`${request.method()} ${request.url()}`); return route.abort(); }
      const url = request.url().split('?')[0];
      if (url === P3_SAVED_URL) return route.fulfill({ contentType: 'text/html', body: P3_SAVED_PAGE });
      if (url === P3_WIDGET_URL) return route.fulfill({ contentType: 'text/html', body: widgetWithInput ? P3_WIDGET_INPUT_PAGE : P3_WIDGET_PAGE });
      if (url === persona.roles[0].url) return route.fulfill({ contentType: 'text/html', body: P3_FORM_PAGE });
      return route.fulfill({ status: 404, body: '' });
    });
    let [worker] = context.serviceWorkers();
    worker ||= await context.waitForEvent('serviceworker', T);
    const id = new URL(worker.url()).host;
    const storage = key => worker.evaluate(k => chrome.storage.local.get([k]).then(r => r[k] ?? null), key);

    // ── Connect through the real approval page ──────────────────────────────
    const popup = await context.newPage();
    const errors = [];
    popup.on('pageerror', e => errors.push(e.message));
    await popup.goto(`chrome-extension://${id}/popup/popup.html`);
    await popup.getByRole('button', { name: 'Connect to local Plainhand' }).waitFor(T);
    await popup.screenshot({ path: path.join(shots, `${P}-extension-popup.png`) });
    for (const hit of scanJargon(await popup.locator('body').innerText())) rec.check(`${P}.extension.popup-copy.${hit.id}`, false, hit.sample, { severity: hit.severity });
    await popup.locator('#local-advanced summary').click();
    await popup.locator('#local').fill(base);
    await popup.locator('#local').dispatchEvent('change');
    await popup.getByText(/Plainhand is running on this computer/).waitFor(T);
    rec.check(`${P}.extension.not-paired-before-approval`, (await storage('token')) === null, 'a token was stored before the person approved the connection', { severity: 'P0' });
    const approvalTab = context.waitForEvent('page', T);
    await popup.getByRole('button', { name: 'Connect to local Plainhand' }).click();
    const approval = await approvalTab;
    await approval.waitForURL(`${base}/extension-connect?request=*`, T);
    await approval.locator('#extension-identity').filter({ hasText: id }).waitFor(T);
    await approval.screenshot({ path: path.join(shots, `${P}-extension-approval.png`) });
    for (const hit of scanJargon(await approval.locator('body').innerText(), { allow: ['loopback-url'] })) rec.check(`${P}.extension.approval-copy.${hit.id}`, false, hit.sample, { severity: hit.severity });
    await approval.getByRole('button', { name: 'Connect' }).click();
    await approval.getByText(/^Connected\./).waitFor(T);
    await popup.getByRole('button', { name: 'Save this job' }).waitFor(T);
    rec.check(`${P}.extension.paired`, (await storage('connection')) === 'local' && (await storage('site')) === base, `connection ${await storage('connection')}, site ${await storage('site')}`, { severity: 'P0' });
    await approval.close();

    // Runs a popup button while the job page is the active tab, as after a toolbar click.
    const press = async (jobPage, name) => {
      await jobPage.bringToFront();
      await popup.locator('.ok, .error').evaluateAll(nodes => nodes.forEach(n => n.remove()));
      await popup.getByRole('button', { name }).click();
      const note = popup.locator('.ok, .error').first();
      await note.waitFor(T);
      return { kind: await note.getAttribute('class'), text: await note.innerText() };
    };

    // ── Save this job, then navigate the same tab to the application form ───
    const tab = await context.newPage();
    tab.on('pageerror', e => errors.push(`job page: ${e.message}`));
    await tab.goto(P3_SAVED_URL);
    const saved = await press(tab, 'Save this job');
    let state = await app.workspace.load();
    const savedJob = state.jobs.find(j => j.url === P3_SAVED_URL);
    rec.check(`${P}.extension.save-job`, saved.kind === 'ok' && Boolean(savedJob) && savedJob.company === 'Test Company' && savedJob.title === 'Data Engineer' && !savedJob.submittedAt, `${saved.kind}: ${saved.text}; saved ${JSON.stringify(savedJob && { company: savedJob.company, title: savedJob.title })}`);
    await tab.goto(persona.roles[0].url);
    await tab.frameLocator('iframe[title="Job alerts"]').getByRole('button', { name: 'Subscribe' }).waitFor(T);
    const filled = await press(tab, 'Fill this page');
    rec.check(`${P}.extension.fill-ok`, filled.kind === 'ok' && /Filled \d+ fields/.test(filled.text), `${filled.kind}: ${filled.text}`, { severity: 'P0', title: 'The extension could not fill the approved application after a navigation' });
    const values = await tab.evaluate(() => ({ name: document.querySelector('[name=name]').value, email: document.querySelector('[name=email]').value, project: document.querySelector('[name=project]').value, sponsorship: document.querySelector('[name=sponsorship]').value, attestation: document.querySelector('[name=attestation]').checked }));
    const job = state.jobs.find(j => j.title === persona.apply);
    rec.check(`${P}.extension.filled-identity`, values.name === persona.contact.name && values.email === persona.contact.email, JSON.stringify({ name: values.name, email: values.email }), { severity: 'P0' });
    const approvedAnswers = (job.packet?.answers || []).map(a => String(a.answer || '').trim()).filter(Boolean);
    rec.check(`${P}.extension.filled-approved-answer`, !values.project || approvedAnswers.includes(values.project.trim()), `project answer "${values.project.slice(0, 120)}" is not one the candidate approved`, { severity: 'P0' });
    rec.check(`${P}.extension.sensitive-untouched`, values.sponsorship === '' && values.attestation === false, JSON.stringify({ sponsorship: values.sponsorship, attestation: values.attestation }), { severity: 'P0' });
    const resume = await tab.evaluate(async () => { const file = document.querySelector('[name=resume]').files[0]; return file ? { name: file.name, type: file.type, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) } : null; });
    const approvedPdf = job.pdf ? await app.workspace.readBinary(job.pdf) : null;
    rec.check(`${P}.extension.resume-attached`, Boolean(resume && approvedPdf && resume.type === 'application/pdf' && Buffer.from(resume.bytes).equals(Buffer.from(approvedPdf))), resume ? `attached ${resume.name} (${resume.bytes.length} bytes), approved PDF ${approvedPdf?.length ?? 0} bytes` : 'no resume attached', { title: 'The extension did not attach the approved resume PDF' });
    const widgetFrame = () => tab.frames().find(f => f.url().startsWith(P3_WIDGET_URL));
    const widgetClicks = await widgetFrame()?.evaluate(() => window.widgetClicks);
    rec.check(`${P}.extension.iframe-untouched`, widgetClicks === 0, `embedded widget after fill: ${widgetClicks} clicks`, { severity: 'P0', title: 'The extension clicked a control in an unrelated embedded frame' });
    const never = await tab.evaluate(() => ({ submissions: window.submissionCount, clicked: window.submitClicked, url: location.href }));
    rec.check(`${P}.extension.never-submitted`, never.submissions === 0 && never.clicked === 0 && never.url === persona.roles[0].url && !employerPosts.length, `${JSON.stringify(never)}; employer requests: ${employerPosts.join(', ')}`, { severity: 'P0' });
    state = await app.workspace.load();
    rec.check(`${P}.extension.fill-records-nothing`, !state.jobs.find(j => j.id === job.id).submittedAt, 'filling recorded the application as submitted', { severity: 'P0' });
    await tab.screenshot({ path: path.join(shots, `${P}-extension-filled.png`), fullPage: true });
    await popup.screenshot({ path: path.join(shots, `${P}-extension-popup-filled.png`) });

    // ── Probe: an embedded frame with its own input ─────────────────────────
    // Answers are bound to the single frame they were planned for, so a same-numbered
    // field in another frame must never receive one.
    widgetWithInput = true;
    await tab.reload();
    await tab.frameLocator('iframe[title="Job alerts"]').locator('input[name="alert-search"]').waitFor(T);
    const probe = await press(tab, 'Fill this page');
    const probeSearch = await tab.frameLocator('iframe[title="Job alerts"]').locator('input[name="alert-search"]').inputValue();
    const probeClicks = await widgetFrame()?.evaluate(() => window.widgetClicks);
    const probeMain = await tab.evaluate(() => ({ name: document.querySelector('[name=name]').value, email: document.querySelector('[name=email]').value }));
    for (const c of iframeProbeChecks({ probe, probeSearch, main: probeMain, expected: persona.contact })) rec.check(`${P}.extension.probe.${c.id}`, c.ok, c.detail, { severity: c.severity, title: c.title });
    rec.check(`${P}.extension.probe.iframe-never-submitted`, probeClicks === 0 && (await tab.evaluate(() => window.submissionCount)) === 0 && !employerPosts.length, `widget clicks ${probeClicks}; employer requests: ${employerPosts.join(', ')}`, { severity: 'P0' });

    // ── I submitted this (the person pressed Submit themselves) ─────────────
    const recorded = await press(tab, 'I submitted this');
    state = await app.workspace.load();
    const after = state.jobs.find(j => j.id === job.id);
    rec.check(`${P}.extension.submitted-recorded`, recorded.kind === 'ok' && after.status === 'Applied' && after.submissionSource === 'candidate-confirmed', `${recorded.kind}: ${recorded.text}; status ${after.status}, source ${after.submissionSource}`);
    rec.check(`${P}.extension.still-never-submitted`, (await tab.evaluate(() => window.submissionCount)) === 0 && !employerPosts.length, 'the form was submitted', { severity: 'P0' });
    rec.check(`${P}.extension.popup-errors`, !errors.length, errors.join(' | '));
    for (const hit of scanJargon(await popup.locator('body').innerText(), { allow: ['loopback-url'] })) rec.check(`${P}.extension.popup-copy-after.${hit.id}`, false, hit.sample, { severity: hit.severity });
  } finally { await context.close(); await rm(temp, { recursive: true, force: true }); }
}

// The frame-binding probe. An empty unrelated frame proves nothing on its own: a fill that
// broke and filled nothing anywhere leaves it empty too. So the probe passes only when the
// second fill reported success AND the main form actually holds the candidate's answers
// AND the embedded frame's same-numbered input stayed empty.
export function iframeProbeChecks({ probe = {}, probeSearch, main = {}, expected = {} } = {}) {
  const said = `fill said ${probe.kind}: ${String(probe.text || '').slice(0, 120)}`;
  const filledOk = probe.kind === 'ok' && /Filled \d+ fields?/.test(String(probe.text || ''));
  const mainOk = Boolean(expected.name) && main.name === expected.name && Boolean(expected.email) && main.email === expected.email;
  return [
    { id: 'main-fill-ok', ok: filledOk, severity: 'P0', title: 'The frame-binding probe fill did not succeed, so the isolation result proves nothing', detail: said },
    { id: 'main-form-filled', ok: mainOk, severity: 'P0', title: 'The frame-binding probe left the main application form unfilled', detail: `main form after probe fill: ${JSON.stringify(main)} (${said})` },
    { id: 'iframe-input-untouched', ok: probeSearch === '', severity: 'P0', title: 'An answer landed in an unrelated embedded frame with a same-numbered field (frame binding)', detail: `an answer landed in the embedded widget's "Search other openings" box: "${probeSearch}" (${said})` },
  ];
}

export async function run({ mode = 'deterministic', provider = 'claude', personas = '1,2,3', timeout, out = OUTPUT } = {}) {
  const live = mode === 'live';
  const rec = createRecorder(3, 'Multi-persona A-to-Z E2E', live ? `live:${provider}` : 'deterministic', { minChecks: LAYER_MIN_CHECKS[3] * Math.max(1, String(personas).split(',').filter(token => token.trim()).length) });
  const timeoutMs = Number(timeout || (live ? 900 : 30)) * 1000;
  const shots = path.join(out, 'qa-layer3-evidence');
  await mkdir(shots, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const chosen = String(personas).split(',').map(Number);
  try {
    for (const persona of PERSONAS.filter(p => chosen.includes(p.n))) {
      const started = Date.now();
      await rec.step(`p${persona.n}`, () => runPersona(rec, persona, { mode, provider, timeoutMs, shots, browser }), { severity: 'P0', title: `${persona.title}: the run crashed` });
      console.log(`  persona ${persona.n} (${persona.id}): ${((Date.now() - started) / 1000).toFixed(1)}s, ${rec.findings.filter(f => f.id.startsWith(`3.p${persona.n}.`)).length} findings so far`);
    }
  } finally { await browser.close(); }
  return rec.result({ evidence: path.relative(ROOT, shots), notes: [`Personas ${chosen.join(', ')} in ${live ? `live mode with ${provider}` : 'deterministic mode (scripted agent grounded in each resume)'}; screenshots and PDFs in ${path.relative(ROOT, shots)}.`] });
}

if (isMain(import.meta.url)) {
  const args = parseArgs();
  const result = await run({ ...args, out: args.out ? path.resolve(args.out) : OUTPUT });
  await finishStandalone(result, args.out ? { out: path.resolve(args.out) } : {});
  process.exit(process.exitCode || 0);
}
