#!/usr/bin/env node
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { Workspace, digest, now, requireText, cleanText, syncTracker, hasEvidence, storyKey } from './plainhand/store.mjs';
import { Workflow, assertPacketFresh, packetIdentity, packetIsStale, suggestFormAnswers } from './plainhand/workflow.mjs';
import { AnswerBank } from './plainhand/answer-bank.mjs';
import { Corrections, offerTypedAnswers } from './plainhand/corrections.mjs';
import { AuditLog } from './plainhand/audit.mjs';
import { followUpQueue } from './plainhand/application-record.mjs';
import { providerDescription } from './plainhand/posting-integrity.mjs';
import { createRegistry, STATUS_VALUES, CORE_ATTENTION } from './plainhand/actions.mjs';
import { profileStrength } from './plainhand/profile-strength.mjs';
import { memoryReport } from './plainhand/memory-checks.mjs';
import { currentCalibration } from './plainhand/claim-calibration.mjs';
import { candidateLine } from './plainhand/claim-line.mjs';
import { employmentStatus, presubmitCheck, indistinctChoices } from './plainhand/presubmit.mjs';
import { extractText as extractPdfBytes } from './plainhand/pdf-text.mjs';
import { docxText, DocxError } from './plainhand/docx-text.mjs';
import { classifyResumeFile, isPdfBytes, isPngBytes, isJpegBytes, SCAN_HELP } from './plainhand/resume-files.mjs';
import { readScanWithClaude, canReadScans } from './plainhand/resume-scan.mjs';
import { cleanImportedText } from './plainhand/web/ui/resume-clean.mjs';
import { deriveFormatReport, cleanFormat, DEFAULT_FORMAT, renderResumeHtml } from './plainhand/resume-format.mjs';
import { isSensitiveLabel } from './plainhand/field-policy.mjs';
import { standardStatus, autonomyOf, roleOrderOf } from './plainhand/standard.mjs';
import { AgentEngine } from './plainhand/agent.mjs';
import { FEATURES } from './plainhand/features/index.mjs';
import { markStalePrep } from './plainhand/features/interview-prep.mjs';
import { importWorkspace, preview as previewImport, exportWorkspace, recoverInterruptedImport } from './plainhand/workspace-import.mjs';
import { migrateWorkspace, saveLastStartCopy } from './plainhand/migrations.mjs';
import { applicationsCsv, calendarIcs } from './plainhand/exports.mjs';
import { providerById, inspectProviders, installProvider, providerCommand, runProcess, executeAgent, FORM_INSTRUCTION } from './plainhand/agents.mjs';
import { createLocalChatgpt } from './plainhand/chatgpt-local.mjs';
import { NAVIGATION_INSTRUCTION } from './plainhand/browser-driver.mjs';
import { configuredBrowserLaunch } from './plainhand/browser-backends.mjs';
import { ApplicationBrowser, applicationTarget, isBoardUrl, jobUrl, populatedField, validFieldAnswer, plannedAnswer } from './plainhand/jobs.mjs';
import { lookupPosting } from './plainhand/posting-lookup.mjs';
import { versionedServiceWorker } from './plainhand/web-revision.mjs';
import { buildProblemReport, serverLog, captureConsole } from './plainhand/support-report.mjs';
import { createLocalExtension } from './plainhand/local-extension.mjs';
import { remoteStatus, beginVercelLogin, cancelVercelLogin, publishDashboard, updateRemoteSettings, forgetRemote, rotateRemotePassword, startAutoPublish } from './plainhand/remote.mjs';
import { createLocalUpdater } from './plainhand/local-update.mjs';
import { isUpdateLockActive, updateLockPath, processIdentity } from './lib/update-lock.mjs';
import { restartErrorPath } from './lib/plainhand-restart.mjs';

const APP_ROOT = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.join(APP_ROOT, 'plainhand/web');
const ASSET_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.png': 'image/png' };
let workerContent;
const EVENT_HEARTBEAT_MS = 5000;
const CODE_BAD = 'That code didn’t work. Press Sign in to get a new code, then paste the whole code.';
// How long Claude gets to accept a pasted code before it is called wrong.
const codeWaitMs = () => Number(process.env.PLAINHAND_CODE_WAIT_MS) || 60_000;
const appVersion = () => { try { return readFileSync(path.join(APP_ROOT, 'VERSION'), 'utf8').trim().split(/\s+/)[0] || 'unknown'; } catch { return 'unknown'; } };
const NOT_FOUND_PAGE = (port) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Plainhand</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><h1>That page isn’t part of Plainhand</h1><p>Open Plainhand here: <a href="http://127.0.0.1:${port}/">http://127.0.0.1:${port}/</a></p></body></html>`;
export const LOCAL_API_FILE = 'data/plainhand/local-api.json';
// Static front-end files: anything under plainhand/web with a known type, no traversal or dotfiles.
function assetFile(pathname) {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  if (relative.split('/').some(part => !part || part.startsWith('.'))) return null;
  const file = path.resolve(WEB_ROOT, relative);
  if (!file.startsWith(WEB_ROOT + path.sep) || !ASSET_TYPES[path.extname(file)]) return null;
  return file;
}

// Fictional content for previewing a resume format before a master resume exists.
const FORMAT_SAMPLE = {
  profile: { name: 'Riley Example', email: 'riley@example.invalid', phone: '+1 617 555 0100', location: 'Boston, MA', links: '' },
  resume: [
    { section: 'Education', heading: { org: 'Example University', title: 'B.S. Mechanical Engineering', location: 'Boston, MA', dates: 'May 2027' }, text: 'Coursework: Machine Design, Heat Transfer, Controls' },
    { section: 'Experience', heading: { org: 'Example Pumps', title: 'Engineering Intern', location: 'Boston, MA', dates: 'Jun 2026 – Aug 2026' }, text: 'Wrote an impeller-wear test procedure the lab still uses; ran 40 bench tests on it' },
    { section: 'Experience', heading: { org: 'Example Pumps', title: 'Engineering Intern', location: 'Boston, MA', dates: 'Jun 2026 – Aug 2026' }, text: 'Added a clearance check every 10 hours that caught two bad batches' },
    { section: 'Projects', heading: { org: 'Formula SAE', title: 'Suspension Lead', location: '', dates: '2024 – 2026' }, text: 'Redesigned the rear upright in SolidWorks, cutting its weight 18% at the same load rating' },
    { section: 'Skills', heading: null, text: 'SolidWorks, ANSYS, MATLAB, GD&T (coursework), machining' },
  ],
};

export const UPDATE_IN_PROGRESS_MESSAGE = 'Plainhand is updating right now. Wait a moment for it to finish and restart.';
const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// Routes that only remove access, allowed through the update freeze (see the handler).
const ACCESS_REMOVAL_ROUTES = new Set(['/api/extension/disconnect', '/api/extension-pairing/revoke']);
const EXTENSION_ORIGIN = /^(chrome-extension|moz-extension):\/\/[a-z0-9-]{1,64}$/i;
// The 409 "updating" answer to the browser extension carries CORS headers, so the
// extension can read it and say "Plainhand is updating" instead of "not running".
function extensionUpdateCors(req, res) {
  const origin = req.headers.origin;
  if (!origin || !EXTENSION_ORIGIN.test(origin)) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Vary', 'Origin');
}
// What the last restart left behind (lib/plainhand-restart.mjs): an error when Plainhand
// could not restart, a warning when it restarted on another version than expected.
export function readRestartError(dataRoot) {
  try {
    const record = JSON.parse(readFileSync(restartErrorPath(dataRoot), 'utf8'));
    if (!record || typeof record !== 'object' || typeof record.error !== 'string') return null;
    return { at: typeof record.at === 'string' ? record.at : null, kind: record.kind === 'warning' ? 'warning' : 'error', error: record.error.slice(0, 600), log: typeof record.log === 'string' ? record.log : null, ...(record.version ? { version: String(record.version) } : {}), ...(record.expectedVersion ? { expectedVersion: String(record.expectedVersion) } : {}) };
  } catch { return null; }
}
const autofillBudgetMs = () => Number(process.env.PLAINHAND_AUTOFILL_BUDGET_MS) || 150_000;
export async function createPlainhand({ root = APP_ROOT, workflowOptions = {}, browser, providers = inspectProviders, features = FEATURES, startFeatures = true, chatgptOptions = {}, releaseNotices = false, resumeScanner = readScanWithClaude, localUpdateOptions = {}, autoPublishOptions = {} } = {}) {
  const workspace = new Workspace(root);
  // A workspace written by an older Plainhand is migrated before anything reads it. The
  // state file is backed up first; a corrupt or newer-than-this-code state is refused.
  const migration = await migrateWorkspace(workspace);
  if (migration.status === 'migrated') console.log(`Workspace state migrated ${migration.from} → ${migration.to} (backup: ${migration.backup}).`);
  // An import that crashed before its state commit is rolled back (or finished) before
  // anything reads this workspace.
  await recoverInterruptedImport(workspace);
  // The state file read cleanly: keep a copy the start-up message can point to if it is
  // ever damaged. A failure to write the copy never stops Plainhand.
  if (migration.status !== 'empty') await saveLastStartCopy(workspace).catch(error => console.error(`Plainhand could not save its start-up copy of the workspace: ${error.message}`));
  browser ||= new ApplicationBrowser({ storage: workspace, launch: configuredBrowserLaunch() });
  // Sign in with ChatGPT: tokens live encrypted in this workspace; executeAgent runs the
  // 'chatgpt' provider through this agent.
  const chatgpt = createLocalChatgpt({ workspace, ...chatgptOptions });
  const workflow = new Workflow(workspace, { agent: (id, instruction, data, options = {}) => executeAgent(id, instruction, data, { ...options, chatgpt: chatgpt.agent }), ...workflowOptions });
  await workflow.recover();
  const token = randomBytes(32).toString('hex');
  // A separate secret for the local MCP bridge, handed over through an owner-only file.
  const mcpToken = randomBytes(32).toString('hex');
  const logins = new Map();
  const loginControllers = new Map();
  const loginInputs = new Map();
  const loginTimers = new Map();
  for (const feature of features) for (const [kind, task] of Object.entries(feature.tasks || {})) workflow.registerTask(kind, task);
  const registry = createRegistry({ workspace, workflow, features, onSubmitted: id => browser.close?.(id) });
  const ui = async (name, input, whole = false) => { const run = await registry.run(name, input, { actor: 'ui' }); return whole ? run : run.result; };
  const streams = new Set();
  const broadcast = (event, data) => { for (const stream of streams) stream.send(event, data); };
  const agent = new AgentEngine({ workspace, workflow, registry, emit: broadcast });
  const stops = [];
  const appBrowserPlans = new Map();
  // The browser extension's routes and its one-click pairing (plainhand/local-extension.mjs).
  // isUpdateFrozen lets the extension routes refuse writes during an update.
  const localExtension = createLocalExtension({ workspace, registry, sessionToken: token, version: appVersion(), webRoot: WEB_ROOT, isUpdateFrozen: () => updateFrozen() });
  let providerCache = null;
  let server;
  async function updateBusyReason() {
    const state = await workspace.load();
    if (state.tasks.some(t => ['queued', 'running'].includes(t.status))) {
      return 'A task is still running. Wait for it to finish or cancel it in Activity, then try Update & restart again.';
    }
    if (agent.turn) {
      return 'Plainhand is still answering in chat. Wait for it to finish, then try Update & restart again.';
    }
    if ([...logins.values()].some(l => l.status === 'running') || (await chatgpt.status().catch(() => null))?.status === 'waiting') {
      return 'Finish or cancel your AI sign-in first, then try Update & restart again.';
    }
    if (browser?.sessions instanceof Map && [...browser.sessions.values()].some(s => s && !s.page?.isClosed?.())) {
      return 'An application browser window is still open. Finish submitting or close it first, then try Update & restart again.';
    }
    return null;
  }
  const localUpdater = createLocalUpdater({
    appRoot: APP_ROOT,
    dataRoot: workspace.root,
    getPort: () => server?.address?.()?.port,
    isBusy: updateBusyReason,
    emit: broadcast,
    log: message => serverLog.add(message),
    // Writes admitted before the freeze, and an automatic publish already under way,
    // finish before the updater starts (the same wait as /api/internal/freeze-drain).
    // drainAutoPublish is defined below; it is only called once an update starts.
    drain: () => Promise.all([workspace.drain(), drainAutoPublish()]),
    ...localUpdateOptions,
  });
  // While an update installs or restarts, nothing may change the workspace: the updater is
  // migrating it, and work started now would be cut off by the restart. That covers this
  // server's own Update & Restart and a CLI `plainhand update` / `rollback` holding the
  // install lock on disk. A lock handed to the restart helper is ignored: the server it
  // starts is the update's result. The disk lock is read on every check, never cached: a
  // write must never slip through because an earlier check said "no update".
  // externalFreeze is set by a CLI update's freeze-drain request (below) the moment it
  // arrives, and lifts by itself once that update's lock is gone.
  const lockFile = updateLockPath(workspace.root);
  const diskLockActive = () => isUpdateLockActive(lockFile, { ignoreRestart: true });
  let externalFreeze = false;
  const updateFrozen = () => {
    if (localUpdater.isUpdating?.()) return true;
    if (externalFreeze) {
      if (isUpdateLockActive(lockFile)) return true;
      externalFreeze = false;
    }
    return diskLockActive();
  };
  let remotePublisher = null;
  const drainAutoPublish = () => Promise.resolve(remotePublisher?.drain?.());
  workspace.writeGuard = () => (updateFrozen() ? UPDATE_IN_PROGRESS_MESSAGE : null);
  const updateInProgressError = () => Object.assign(new Error(UPDATE_IN_PROGRESS_MESSAGE), { statusCode: 409, code: 'UPDATE_IN_PROGRESS' });
  const enqueueTask = workflow.enqueue.bind(workflow);
  workflow.enqueue = async (...args) => {
    if (updateFrozen()) throw updateInProgressError();
    return enqueueTask(...args);
  };
  function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); }
  async function body(req) {
    let text = '';
    for await (const chunk of req) { text += chunk; if (text.length > 8 * 1024 * 1024) throw new Error('Upload is too large. Maximum request size is 8 MB.'); }
    try { return JSON.parse(text || '{}'); } catch { throw new Error('Invalid JSON request.'); }
  }
  // The approved packet's rendered cover letter, when there is one.
  async function coverLetterPath(job) {
    const file = (job.artifacts || []).find(f => /cover-letter.*\.pdf$/.test(f));
    return file ? workspace.safe(file) : null;
  }
  async function formPlan(state, job, fields) {
    const empty = fields.filter(field => !populatedField(field));
    const answers = suggestFormAnswers(empty, state.profile, job.packet, { bank: await new AnswerBank(workspace).load(), job });
    // Legal, demographic and pay questions, by their wording or their options.
    const sensitive = f => isSensitiveLabel([f.label, ...(['radio', 'checkbox'].includes(f.type) ? (f.options || []).map(o => typeof o === 'string' ? o : (o.label || '')) : [])].join(' '));
    // Plainhand never ticks a box or picks a sensitive radio (fillNativeChoices refuses
    // them), so the review form shows those as the candidate's, not as a text box.
    const candidateOnly = f => f.type === 'checkbox' || (f.type === 'radio' && (sensitive(f) || indistinctChoices(f)));
    for (const field of empty) {
      const listedChoice = field.type === 'select-one' || field.type === 'radio' || (field.type === 'combobox' && field.options?.length);
      // The answer in the portal's own words: "United States" for a list that says "US", a
      // school without its graduation year.
      const planned = field.type === 'checkbox' ? '' : plannedAnswer(field, answers[field.key]);
      if (planned) answers[field.key] = planned;
      else if (listedChoice || field.type === 'checkbox') delete answers[field.key];
    }
    const plan = { id: job.id, fields: fields.map(f => candidateOnly(f) ? { ...f, candidateOnly: true } : f), observation: browser.status ? await browser.status(job.id) : { state: 'ready' }, answers, approval: job.approvedHash };
    // Options that cannot be told apart are the candidate's pick; the model is not asked,
    // so it cannot write its own explanation of the form's internals.
    const unanswered = empty.filter(f => !answers[f.key] && f.type !== 'file' && f.type !== 'checkbox' && !sensitive(f) && !indistinctChoices(f));
    if (unanswered.length) {
      try {
        // This role's own answers are evidence for its own form, like its packet.
        const context = await workspace.context(state, { jobId: job.id });
        const descriptors = unanswered.map(({ key, label, type, required, maxLength, options, sectionContext }) => ({
          key, label, type, required, maxLength, sectionContext,
          options: options?.map(option => typeof option === 'string' ? { value: option, label: option } : { value: option.value, label: option.label }),
        }));
        const result = await workflow.agent(state.provider, FORM_INSTRUCTION, { context, job: { company: job.company, title: job.title, description: providerDescription(job.description || '') }, packet: job.packet, fields: descriptors }, { usageContext: { jobId: job.id, purpose: 'form-answers' } });
        if (!Array.isArray(result.suggestions) || !Array.isArray(result.questions)) throw new Error('Invalid form suggestions.');
        for (const suggestion of result.suggestions) {
          const field = unanswered.find(f => f.key === suggestion.key);
          const planned = field && hasEvidence(suggestion, context) && validFieldAnswer(field, suggestion.answer) ? plannedAnswer(field, suggestion.answer) : '';
          if (planned) plan.answers[suggestion.key] = planned.slice(0, 15000);
        }
        plan.questions = result.questions.filter(q => unanswered.some(f => f.key === q.key) && typeof q.question === 'string').map(q => ({ key: q.key, question: q.question.slice(0, 2000) }));
      } catch { plan.warning = 'The AI could not finish the remaining answers. The common fields are ready; add your own answers below or inspect the form again.'; }
    }
    plan.check = presubmitCheck({ fields: plan.fields, answers: plan.answers, questions: plan.questions || [], profile: state.profile, atsCheck: job.atsCheck, employment: employmentStatus(job.packet?.resume?.length ? job.packet.resume : state.standard?.draft?.resume) });
    appBrowserPlans.set(job.id, plan); return plan;
  }
  async function fillPage(state, job, plan, answers) {
    const fill = await browser.fill(job, answers, await workspace.safe(job.pdf), await coverLetterPath(job));
    const check = presubmitCheck({ fields: plan.fields, answers, questions: plan.questions || [], fill, profile: state.profile, atsCheck: job.atsCheck, employment: employmentStatus(job.packet?.resume?.length ? job.packet.resume : state.standard?.draft?.resume) });
    // Readback is only needed for the check. Candidate-entered values stay out of checkpoints.
    const { expected, readback, attachments, ...result } = fill;
    return { result, check };
  }
  server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const host = req.headers.host;
      if (!/^127\.0\.0\.1:\d+$/.test(host || '')) {
        // "localhost" is the address people type. Send them to the one Plainhand answers on;
        // nothing is served under the name itself, so a rebinding page gains nothing.
        const typed = /^localhost:(\d+)$/i.exec(host || '');
        if (typed && ['GET', 'HEAD'].includes(req.method) && !String(req.url).startsWith('/api/')) { res.writeHead(307, { Location: `http://127.0.0.1:${typed[1]}${req.url}` }); return res.end(); }
        return json(res, 403, { error: typed ? `Open Plainhand at http://127.0.0.1:${typed[1]} instead.` : 'Open Plainhand using its 127.0.0.1 address.' });
      }
      const url = new URL(req.url, `http://${host}`);
      if (url.pathname === '/api/internal/freeze-drain') {
        // A CLI update or rollback (lib/plainhand-update.mjs) holding the install lock asks
        // this server to stop accepting changes now and to finish the ones it already
        // started. Only a process that can read the owner-only local-api.json may ask.
        const suppliedMcp = Buffer.from(req.headers['x-plainhand-mcp-token'] || '');
        if (suppliedMcp.length !== mcpToken.length || !timingSafeEqual(suppliedMcp, Buffer.from(mcpToken))) return json(res, 403, { error: 'Unknown client.' });
        if (req.method !== 'POST') return json(res, 405, { error: 'Use POST.' });
        if (req.headers.origin) return json(res, 403, { error: 'Cross-origin requests are not permitted.' });
        externalFreeze = true;
        await Promise.all([workspace.drain(), drainAutoPublish()]);
        return json(res, 200, { ok: true, frozen: updateFrozen() });
      }
      // Disconnect and revoke only take a browser's access away. They must work during an
      // update (a stuck update must never keep a browser connected), so they go to
      // localExtension.handle, which still checks their bearer or session token and origin,
      // runs them one at a time, and writes the pairing file straight to storage.
      if (!READ_ONLY_METHODS.has(req.method) && url.pathname.startsWith('/api/') && url.pathname !== '/api/update/apply' && !ACCESS_REMOVAL_ROUTES.has(url.pathname) && updateFrozen()) {
        if (url.pathname.startsWith('/api/extension/')) extensionUpdateCors(req, res);
        return json(res, 409, { error: UPDATE_IN_PROGRESS_MESSAGE, code: 'UPDATE_IN_PROGRESS' });
      }
      // Extension requests carry the extension's own Origin; the module enforces its own rules.
      if (await localExtension.handle(req, res, url)) return;
      if (req.headers.origin && req.headers.origin !== `http://${host}`) return json(res, 403, { error: 'Cross-origin requests are not permitted.' });
      if (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return json(res, 403, { error: 'Open Plainhand directly in your browser.' });
      const asset = req.method === 'GET' && !url.pathname.startsWith('/api/') ? assetFile(url.pathname) : null;
      if (asset) {
        let content;
        try {
          content = asset === path.join(WEB_ROOT, 'sw.js')
            ? await (workerContent ||= versionedServiceWorker(WEB_ROOT).catch(error => { workerContent = null; throw error; }))
            : await readFile(asset);
        } catch { return json(res, 404, { error: 'Not found.' }); }
        if (path.basename(asset) === 'index.html') content = Buffer.from(content.toString().replace('__SESSION_TOKEN__', token));
        const type = ASSET_TYPES[path.extname(asset)];
        const headers = { 'Content-Type': type + (/^text\/|json|svg/.test(type) ? '; charset=utf-8' : '') };
        if (path.basename(asset) === 'sw.js') {
          headers['Cache-Control'] = 'no-cache';
          headers['Service-Worker-Allowed'] = '/';
        }
        res.writeHead(200, headers); return res.end(content);
      }
      if (url.pathname.startsWith('/api/mcp/')) {
        // The MCP server (plainhand-mcp.mjs) forwards its tool calls here so this process
        // stays the only writer of the workspace. Same Host/Origin checks as the UI.
        const suppliedMcp = Buffer.from(req.headers['x-plainhand-mcp-token'] || '');
        if (suppliedMcp.length !== mcpToken.length || !timingSafeEqual(suppliedMcp, Buffer.from(mcpToken))) return json(res, 403, { error: 'Unknown MCP client.' });
        if (req.method === 'GET' && url.pathname === '/api/mcp/actions') return json(res, 200, { actions: registry.list({ tiers: ['read', 'write', 'candidate'] }) });
        if (req.method !== 'POST' || !/^application\/json\b/.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'Send application/json.' });
        const input = await body(req);
        if (url.pathname === '/api/mcp/action') {
          const { result, undoToken, taintSources } = await registry.run(cleanText(input.name, 100), input.input ?? {}, { actor: 'mcp', reason: cleanText(input.reason, 200) || null });
          return json(res, 200, { ok: true, result, undoToken, taintSources });
        }
        if (url.pathname === '/api/mcp/undo') return json(res, 200, await registry.undo(cleanText(input.undoToken, 100), { actor: 'mcp' }));
        return json(res, 404, { error: 'Not found.' });
      }
      // A person who types a wrong address gets a page, not a line of code.
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(NOT_FOUND_PAGE(new URL(`http://${host}`).port));
      }
      const supplied = Buffer.from(req.headers['x-plainhand-token'] || url.searchParams.get('token') || '');
      if (supplied.length !== token.length || !timingSafeEqual(supplied, Buffer.from(token))) return json(res, 403, { error: 'Your session expired. Reload Plainhand.' });
      if (req.method === 'GET' && url.pathname === '/api/update/check' && !process.env.PLAINHAND_RUNTIME) {
        const force = url.searchParams.get('force') === '1' || req.headers['x-plainhand-check-force'] === '1';
        return json(res, 200, await localUpdater.check({ force }));
      }
      if (req.method === 'GET' && url.pathname === '/api/update/status' && !process.env.PLAINHAND_RUNTIME) {
        return json(res, 200, { ...localUpdater.status(), restartError: readRestartError(workspace.root), lockedByOtherUpdate: !localUpdater.isUpdating?.() && diskLockActive() });
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        const state = await workspace.load();
        const context = await workspace.context(state);
        for (const job of state.jobs) job.stale = packetIsStale(job, context);
        // A fit check made before the profile changed: preparing refuses it until the role is
        // evaluated again, so the page offers that instead of a Prepare button that fails.
        for (const job of state.jobs) job.fitStale = !!job.evaluation && !job.packet && job.contextHash !== context.hash;
        for (const job of state.jobs) markStalePrep(job);
        // Calibration as seen through the candidate's current line and choices.
        for (const job of state.jobs) if (job.calibration) job.calibration = currentCalibration(state, job);
        // Detection reads every local source, including excluded ones; only the card
        // receives it. The provider context above still honours the exclusions.
        const fullContext = await workspace.context({ ...state, contextPrefs: {} });
        const memory = memoryReport(state, fullContext.sources);
        return json(res, 200, { ...state, desktop: Boolean(process.env.PLAINHAND_RUNTIME), releaseNotices, memory: { conflicts: memory.conflicts, questions: memory.questions }, memoryConflicts: memory.open,
          // Each story carries the key the edit and delete routes accept, including an
          // older message that has no id of its own.
          conversation: (state.conversation || []).map(message => ({ ...message, key: storyKey(message) })),
          answerBank: await new AnswerBank(workspace).load(),
          corrections: await new Corrections(workspace).list(),
          audit: await new AuditLog(workspace).list({ limit: 20 }),
          followUps: followUpQueue(state.jobs).map(({ job, ...item }) => ({ ...item, jobId: job.id })),
          agent: { available: Boolean(state.provider), running: agent.turn?.id || null },
          profileStrength: profileStrength(state),
          claimLineView: candidateLine(state),
          resumeFormat: state.resumeFormat || null,
          standardStatus: standardStatus(state, context.hash),
          autonomy: autonomyOf(state),
          roleOrder: roleOrderOf(state),
          featureAttention: registry.digest(state).attention.filter(item => !CORE_ATTENTION.includes(item.kind)),
          usage: await workflow.usage.summary(state), contextHash: context.hash, sourceManifest: context.sources.map(s => ({ id: s.id, characters: s.text.length })), tracker: await workspace.read('data/applications.md'), loginSessions: [...logins.values()], applicationSessions: [...appBrowserPlans.keys()], localCaptchaSolver: { installed: !!(browser.solver && await browser.solver.ready()), type: 'recaptcha-audio', feePerSolve: 0 }, remote: await remoteStatus(workspace) });
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        // Live updates: `state` after every workspace change, `tick` as a heartbeat so the
        // page can also notice files edited outside Plainhand (tracker, usage receipts).
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        const send = (event, data) => { if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
        send('state', { revision: (await workspace.load()).revision });
        const stop = workspace.onChange(revision => send('state', { revision }));
        const heartbeat = setInterval(() => send('tick', { at: now() }), EVENT_HEARTBEAT_MS);
        const stream = { send, end: () => { streams.delete(stream); res.end(); } };
        streams.add(stream);
        req.on('close', () => { stop(); clearInterval(heartbeat); streams.delete(stream); });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/support/report') {
        // The problem report: versions, the connected AI, recent task outcomes and server
        // lines, with personal details removed (plainhand/support-report.mjs).
        const state = await workspace.load();
        // A copied report should reflect the same profile changes as the Fit tab.
        // Keep Help available even when a local profile source cannot be read.
        const context = await workspace.context(state).catch(() => null);
        if (context) {
          state.contextHash = context.hash;
          for (const job of state.jobs) job.stale = packetIsStale(job, context);
        }
        const ai = state.provider ? providerById(state.provider) : null;
        let aiVersion = null;
        if (ai && !ai.builtIn) {
          try { const cmd = providerCommand(ai); aiVersion = (await runProcess(cmd.command, [...cmd.prefix, '--version'], { timeout: 6000, shell: cmd.shell, label: ai.name })).stdout.trim().split('\n')[0].slice(0, 60); } catch { aiVersion = 'could not be read'; }
        }
        return json(res, 200, { report: buildProblemReport({ state, version: appVersion(), ai: ai ? ai.name : null, aiVersion, platform: process.platform, osRelease: os.release(), restartError: readRestartError(workspace.root), update: localUpdater.status() }) });
      }
      if (req.method === 'GET' && url.pathname === '/api/agent/history') return json(res, 200, await agent.history({ limit: Number(url.searchParams.get('limit')) || 50 }));
      if (req.method === 'GET' && url.pathname === '/api/remote/status') return json(res, 200, await remoteStatus(workspace, { refresh: true }));
      if (req.method === 'GET' && url.pathname === '/api/providers') {
        providerCache = await providers();
        const state = await workspace.load();
        const signIn = providerCache.some(p => p.id === 'chatgpt') ? await chatgpt.status() : null;
        return json(res, 200, providerCache.map(p => ({ ...p, ...(p.id === 'chatgpt' ? { auth: signIn.status === 'signed-in' ? 'signed-in' : 'sign-in-needed', signIn } : {}), lastVerifiedAt: state.connectionChecks?.[p.id]?.verifiedAt || null })));
      }
      if (req.method === 'GET' && url.pathname === '/api/providers/chatgpt/status') return json(res, 200, await chatgpt.status());
      if (req.method === 'GET' && url.pathname === '/api/export') {
        res.setHeader('Content-Disposition', 'attachment; filename="plainhand-workspace.json"');
        const conversation = await agent.history({ limit: 500 });
        return json(res, 200, await exportWorkspace(workspace, { agentUsage: await workflow.usage.records(), agentConversation: conversation.messages, agentProposals: await agent.proposals(), exportedAt: now() }));
      }
      if (req.method === 'GET' && url.pathname === '/api/applications.csv') {
        const state = await workspace.load();
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="plainhand-applications.csv"', 'Cache-Control': 'no-store' });
        return res.end(applicationsCsv({ ...state, tracker: await workspace.read('data/applications.md') }));
      }
      if (req.method === 'GET' && url.pathname === '/api/calendar.ics') {
        const state = await workspace.load();
        res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="plainhand-calendar.ics"', 'Cache-Control': 'no-store' });
        return res.end(calendarIcs(state));
      }
      if (req.method === 'GET' && url.pathname === '/api/artifact') {
        const requested = url.searchParams.get('path');
        const state = await workspace.load();
        if (!state.jobs.some(j => j.artifacts?.includes(requested) || j.reportPath === requested)) return json(res, 404, { error: 'Artifact not found.' });
        const data = await workspace.readBinary(requested);
        if (!data) return json(res, 404, { error: 'Artifact not found.' });
        res.setHeader('Content-Disposition', `attachment; filename="${path.basename(requested)}"`);
        res.setHeader('Content-Type', requested.endsWith('.pdf') ? 'application/pdf' : 'text/markdown; charset=utf-8');
        return res.end(data);
      }
      if (req.method !== 'POST') return json(res, 404, { error: 'Not found.' });
      if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'Send application/json.' });
      const input = await body(req);
      if (url.pathname === '/api/update/apply' && !process.env.PLAINHAND_RUNTIME) {
        const { status } = await localUpdater.start();
        return json(res, 202, status);
      }
      if (url.pathname === '/api/update/restart-error/dismiss' && !process.env.PLAINHAND_RUNTIME) {
        await rm(restartErrorPath(workspace.root), { force: true });
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/profile') {
        await workspace.saveProfile(input.profile, input.revision);
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/resume/import' || url.pathname === '/api/resume/scan') {
        const name = requireText(input.name, 'filename', 200);
        const file = classifyResumeFile(name);
        const buffer = Buffer.from(requireText(input.content, 'file data', 7000000), 'base64');
        if (buffer.length > 5 * 1024 * 1024) throw new Error('Resume files must be under 5 MB.');
        // Whether this file has to be read by looking at it (a photo, or a PDF with no text).
        const scanKind = kind => {
          if (!canReadScans(state.provider)) throw new Error(state.provider ? SCAN_HELP.otherAi : SCAN_HELP.noClaude);
          return json(res, 200, { text: '', scan: kind });
        };
        const state = await workspace.load();
        const done = (text, extra = {}) => { const cleaned = cleanImportedText(String(text).slice(0, 100000)); return json(res, 200, { text: cleaned.text, omitted: cleaned.omitted, ...extra }); };
        if (url.pathname === '/api/resume/scan') {
          // The scan step: Claude reads a photo or a no-text PDF and the text comes back to be checked.
          if (!['pdf', 'image'].includes(file.kind)) throw new Error('Only a PDF or a picture needs reading this way.');
          if (file.kind === 'pdf' ? !isPdfBytes(buffer) : !(file.type === 'png' ? isPngBytes(buffer) : isJpegBytes(buffer))) throw new Error(file.kind === 'pdf' ? 'This file is not a PDF.' : `This file is not a ${file.type === 'png' ? 'PNG' : 'JPEG'} picture.`);
          if (!canReadScans(state.provider)) throw new Error(state.provider ? SCAN_HELP.otherAi : SCAN_HELP.noClaude);
          const { text } = await workflow.usage.track((provider, instruction, data, options) => resumeScanner(options.file.bytes, { kind: options.file.kind, onUsage: options.onUsage }), 'claude', 'resume-scan', {}, { file: { bytes: buffer, kind: file.kind === 'pdf' ? 'pdf' : file.type }, usageContext: { purpose: 'resume-scan' } });
          return done(text, { scanned: true });
        }
        if (file.kind === 'text') return done(buffer.toString('utf8'));
        if (file.kind === 'docx') {
          try { return done(await docxText(buffer)); }
          catch (error) { if (error instanceof DocxError) throw new Error(error.message); throw error; }
        }
        if (file.kind === 'image') {
          if (!(file.type === 'png' ? isPngBytes(buffer) : isJpegBytes(buffer))) throw new Error(`This file is not a ${file.type === 'png' ? 'PNG' : 'JPEG'} picture. Save it as a .png or .jpg, then import that.`);
          return scanKind('image');
        }
        if (!isPdfBytes(buffer)) throw new Error('This file is not a PDF.');
        // Poppler's pdftotext when it works, the built-in pdfjs reader otherwise (and for pages with columns).
        let extracted;
        try { extracted = await extractPdfBytes(buffer, { layout: true, columns: true, maxPages: 20 }); }
        catch (error) {
          if (error?.code === 'TOO_MANY_PAGES') throw new Error('This PDF has more than 20 pages. Import a shorter version of your resume, or paste the text of the parts you want.');
          if (error?.name === 'PdfReadError') throw error;
          throw new Error('Plainhand could not read this PDF. Paste your resume text instead, or save the file as a new PDF and try again.');
        }
        const { text, columns } = extracted;
        if (text.trim().length < 30) return scanKind('pdf');
        return done(text, { columns: columns || 1 });
      }
      if (url.pathname === '/api/provider') {
        const p = providerById(input.id);
        await workspace.mutate(state => { state.provider = p.id; });
        return json(res, 200, { ok: true });
      }
      // Sign in with ChatGPT: the browser opens the returned URL; OpenAI redirects back
      // to a one-shot listener on 127.0.0.1 that this process runs.
      if (url.pathname === '/api/providers/chatgpt/signin') return json(res, 202, await chatgpt.start());
      if (url.pathname === '/api/providers/chatgpt/signout') {
        const result = await chatgpt.signOut();
        await workspace.mutate(state => { if (state.connectionChecks?.chatgpt) delete state.connectionChecks.chatgpt; if (state.provider === 'chatgpt') state.provider = null; state.events.unshift({ at: now(), text: 'Signed out of ChatGPT.' }); });
        return json(res, 200, result);
      }
      if (url.pathname === '/api/provider/setup') {
        const p = providerById(input.id);
        if (!p.builtIn) await installProvider(p);
        providerCache = null;
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/provider/login') {
        const p = providerById(input.id);
        if (p.id === 'chatgpt') return json(res, 202, await chatgpt.start());
        if (p.id === 'antigravity') return json(res, 200, { manual: true, command: p.login, message: 'Antigravity needs its official app. Follow the setup guide, then test the connection here.' });
        if ([...logins.values()].some(l => l.provider === p.id && l.status === 'running')) throw new Error('Sign-in is already running. Complete it in your browser.');
        const login = { id: randomUUID(), provider: p.id, status: 'running', url: null, message: 'Opening the account sign-in. If no browser opens, use the link below.' };
        logins.set(login.id, login);
        const controller = new AbortController(); loginControllers.set(login.id, controller);
        const failLogin = message => { if (login.status !== 'running') return; login.status = 'failed'; login.message = message; controller.abort(); };
        const cmd = providerCommand(p);
        // Claude can show a code in the browser instead of returning to this computer;
        // the page then sends that code to the waiting sign-in through stdin.
        runProcess(cmd.command, [...cmd.prefix, ...(p.id === 'codex' ? ['login'] : ['auth', 'login'])], { timeout: 600000, signal: controller.signal, shell: cmd.shell, keepStdin: p.id === 'claude', onSpawn: child => loginInputs.set(login.id, child.stdin), onOutput: chunk => {
          if (p.id === 'claude' && /paste code/i.test(chunk)) login.acceptsCode = true;
          // After a code was pasted, Claude saying anything like "invalid" means it was wrong.
          if (login.codeSent && /invalid|incorrect|expired|not valid|try again|failed|error/i.test(chunk)) failLogin(CODE_BAD);
          for (const match of chunk.matchAll(/https:\/\/[^\s<>"'\x1b]+/g)) {
            try { const target = new URL(match[0]); if (['auth.openai.com', 'chatgpt.com', 'claude.ai', 'console.anthropic.com', 'platform.claude.com'].includes(target.hostname)) login.url = target.href; } catch {}
          }
        } }).then(() => { login.status = 'complete'; login.message = 'Sign-in completed. Test the connection to confirm access.'; }).catch(() => { if (login.status === 'canceled' || login.status === 'failed') return; login.status = 'failed'; login.message = login.codeSent ? CODE_BAD : 'Sign-in did not finish. Press Sign in to try again.'; }).finally(() => { loginControllers.delete(login.id); clearTimeout(loginTimers.get(login.id)); loginTimers.delete(login.id); loginInputs.get(login.id)?.end(); loginInputs.delete(login.id); });
        return json(res, 202, login);
      }
      if (url.pathname === '/api/provider/login/cancel') {
        const login = logins.get(requireText(input.id, 'sign-in', 100));
        if (login?.status === 'running') { loginControllers.get(login.id)?.abort(); login.status = 'canceled'; login.message = 'Sign-in canceled.'; }
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/provider/login/code') {
        const login = logins.get(requireText(input.id, 'sign-in', 100));
        const stdin = login && loginInputs.get(login.id);
        if (!login || login.status !== 'running' || !stdin) throw new Error('That sign-in is no longer waiting. Start the sign-in again.');
        const code = cleanText(input.code || '').trim();
        if (!/^[\w.#~+/=-]{8,4096}$/.test(code)) throw new Error('Paste the whole code that Claude showed you.');
        stdin.write(code + '\n');
        login.codeSent = true;
        login.message = 'Code sent. Waiting for Claude to finish signing in…';
        // A wrong code used to leave this message on screen for the whole ten-minute limit.
        clearTimeout(loginTimers.get(login.id));
        loginTimers.set(login.id, setTimeout(() => { if (login.status === 'running') { login.status = 'failed'; login.message = CODE_BAD; loginControllers.get(login.id)?.abort(); } }, codeWaitMs()));
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/provider/test') {
        const p = providerById(input.id);
        if ([...logins.values()].some(l => l.provider === p.id && l.status === 'running')) throw new Error(`Finish signing in first. Complete the sign-in in your browser (or paste the code ${p.name} shows you), then press Check and use again.`);
        const result = await workflow.agent(p.id, 'Return {"ok":true}. This is a connection test; no candidate data is included.', {}, { usageContext: { purpose: 'connection-test' } });
        if (result.ok !== true) throw new Error('The provider did not return a successful connection test.');
        await workspace.mutate(state => { state.provider = p.id; state.connectionChecks ||= {}; state.connectionChecks[p.id] = { verifiedAt: now() }; state.events.unshift({ at: now(), text: `${p.name} connection tested successfully.` }); });
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/conversation') {
        const text = requireText(input.text, 'message', 15000);
        await workspace.mutate(state => { state.conversation.push({ id: randomUUID(), role: 'user', text, at: now() }); state.understanding = null; for (const j of state.jobs) j.approvedHash = null; });
        const { taskId } = await ui('tasks.interview', {});
        return json(res, 202, { taskId });
      }
      if (url.pathname === '/api/agent/message') return json(res, 202, await agent.message(input.text));
      if (url.pathname === '/api/agent/confirm') return json(res, 200, await agent.confirm({ proposalId: cleanText(input.proposalId, 100), accept: input.accept === true, edits: input.edits && typeof input.edits === 'object' ? input.edits : {} }));
      if (url.pathname === '/api/agent/undo') return json(res, 200, await agent.undo(cleanText(input.undoToken, 100)));
      if (url.pathname === '/api/agent/cancel') return json(res, 200, agent.cancel(cleanText(input.turnId, 100)));
      if (url.pathname === '/api/agent/clear') { await agent.clear(); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/import/preview') return json(res, 200, previewImport(input.data));
      if (url.pathname === '/api/import') {
        if (input.confirm !== true) throw new Error('Confirm that this export should replace the current workspace.');
        const busy = Boolean(agent.turn) || (await workspace.load()).tasks.some(t => ['queued', 'running'].includes(t.status));
        return json(res, 200, await importWorkspace({ workspace, data: input.data, busy }));
      }
      if (url.pathname === '/api/action') {
        const { result, undoToken } = await registry.run(cleanText(input.name, 100), input.input ?? {}, { actor: 'ui' });
        return json(res, 200, { ok: true, result, undoToken });
      }
      if (url.pathname === '/api/action/undo') return json(res, 200, await registry.undo(cleanText(input.undoToken, 100)));
      if (url.pathname === '/api/understanding/approve') { await ui('understanding.approve'); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/understanding/feedback') {
        // The note is saved first; the rebuild that uses it is queued after. A rebuild that
        // cannot start (no AI account yet) leaves the note saved for the next one.
        const { id } = await ui('understanding.feedback', { text: input.text });
        try { const { taskId } = await ui('tasks.interview', { fromFeedback: true }); return json(res, 202, { id, taskId }); }
        catch (error) { return json(res, 200, { id, taskId: null, message: error.message }); }
      }
      if (url.pathname === '/api/understanding/feedback/remove') { await ui('understanding.removeFeedback', { id: input.id }); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/sources') { await ui('sources.add', { name: input.name, url: input.url }); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/sources/remove') { await ui('sources.remove', { sourceId: input.id }); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/jobs/lookup') {
        // The posting's company, role and location from its public ATS data, so Add a job
        // needs only the link. Nothing found is not an error: the person types them.
        let found = null;
        try { found = await lookupPosting(jobUrl(input.url)); } catch {}
        return json(res, 200, { found: Boolean(found?.title), company: found?.company || '', title: found?.title || '', location: found?.location || '' });
      }
      if (url.pathname === '/api/jobs') {
        let { company, title, location } = input;
        // A link alone is enough for a Greenhouse, Lever or Ashby posting.
        if (!String(company || '').trim() || !String(title || '').trim()) {
          let found = null;
          try { found = await lookupPosting(jobUrl(input.url)); } catch {}
          company = String(company || '').trim() || found?.company || '';
          title = String(title || '').trim() || found?.title || '';
          location = String(location || '').trim() || found?.location || '';
          if (!company || !title) throw new Error('Plainhand could not read the company and role from that link. Type them in, then save.');
        }
        const { id } = await ui('jobs.add', { company, title, url: input.url, description: input.description, location });
        return json(res, 201, { id });
      }
      if (url.pathname === '/api/jobs/update') {
        // One legacy request can carry several changes; apply them in the original order.
        const jobId = input.id;
        // Reject an invalid status before anything is saved, as the single-transaction route did.
        if (input.status && !STATUS_VALUES.has(input.status)) throw new Error('Invalid application status.');
        if (input.status === 'Applied' && input.confirmSubmitted !== true) throw new Error('Confirm that you personally submitted this application.');
        const context = Object.fromEntries(['description', 'roleAnswers', 'overrideReason'].filter(key => typeof input[key] === 'string').map(key => [key, input[key]]));
        if (Object.keys(context).length) await ui('jobs.setContext', { jobId, ...context });
        if (typeof input.selected === 'boolean') await ui('jobs.select', { jobId, selected: input.selected });
        let undoToken = null;
        if (input.status === 'Applied') {
          // What Plainhand saw in the application window, read here from its own session (never
          // taken from the request): the confirmation time and application ID, when it saw them.
          const seen = (await browser.sessionInfo?.(jobId).catch(() => null))?.confirmation;
          const detected = seen?.detectedAt ? { detectedAt: seen.detectedAt, ...(seen.applicationId ? { applicationId: seen.applicationId } : {}), ...(seen.lines?.length ? { evidence: seen.lines } : {}) } : {};
          ({ undoToken } = await ui('jobs.confirmSubmitted', { jobId, ...detected }, true));
        } else if (input.status) await ui('jobs.setStatus', { jobId, status: input.status });
        if (!Object.keys(context).length && typeof input.selected !== 'boolean' && !input.status) await ui('jobs.get', { jobId });
        return json(res, 200, { ok: true, ...(undoToken ? { undoToken } : {}) });
      }
      if (url.pathname === '/api/jobs/unsubmit') { await ui('jobs.unconfirmSubmitted', { jobId: input.id }); return json(res, 200, { ok: true }); }
      // What the application window is doing, for the Apply tab. Read only.
      if (url.pathname === '/api/apply/status') return json(res, 200, (await browser.sessionInfo?.(String(input.id || '')).catch(() => null)) || { state: 'none' });
      if (url.pathname.startsWith('/api/jobs/record/')) {
        const action = url.pathname.slice('/api/jobs/record/'.length), jobId = input.id;
        // The route's job id always wins; unknown nested fields are ignored as before.
        const fields = (name, value) => Object.fromEntries(Object.entries(value && typeof value === 'object' ? value : {}).filter(([key]) => key !== 'jobId' && Object.hasOwn(registry.get(name).input, key)));
        const calls = {
          contact: () => ui('record.addContact', { ...fields('record.addContact', input.contact), jobId }),
          interview: () => ui('record.addInterview', { ...fields('record.addInterview', input.interview), jobId }),
          'interview-status': () => ui('record.setInterviewStatus', { jobId, entryId: input.entryId, status: input.status }),
          'remove-contact': () => ui('record.removeContact', { jobId, entryId: input.entryId }),
          'remove-interview': () => ui('record.removeInterview', { jobId, entryId: input.entryId }),
          'next-action': () => ui('record.setNextAction', { jobId, text: input.text, due: input.due }),
        };
        if (!calls[action]) throw new Error('Unknown application record action.');
        return json(res, 200, { ok: true, entry: (await calls[action]()) ?? null });
      }
      if (url.pathname === '/api/answer-bank/remove') {
        const removed = await new AnswerBank(workspace).remove(cleanText(input.id, 100));
        if (!removed) throw new Error('Reusable answer not found.');
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/corrections') {
        return json(res, 200, { corrections: await new Corrections(workspace).list() });
      }
      if (url.pathname === '/api/corrections/propose') {
        return json(res, 201, { correction: await ui('corrections.propose', { jobId: input.jobId, question: input.question, previous: input.previous, answer: input.answer, evidence: input.evidence, scope: input.scope === 'global' ? 'global' : undefined }) });
      }
      if (url.pathname === '/api/corrections/approve' || url.pathname === '/api/corrections/reject') {
        return json(res, 200, { correction: await ui(url.pathname.endsWith('/approve') ? 'corrections.approve' : 'corrections.reject', { id: input.id }) });
      }
      if (url.pathname === '/api/tasks') {
        const inputs = { interview: ['retryOf'], discover: ['filter', 'location', 'retryOf'], evaluate: ['jobId', 'retryOf'], prepare: ['jobId', 'retryOf'], standard: ['retryOf'], revise: ['jobId', 'request', 'retryOf'] };
        // Feature tasks start through their own actions; here they can only be retried, with the
        // failed task's own input (the queue checks the retry matches a failed task of that kind).
        if (!inputs[input.kind] && workflow.handlers.has(input.kind) && input.retryOf) {
          const failed = (await workspace.load()).tasks.find(t => t.id === input.retryOf);
          if (!failed) throw new Error('Only a failed task can be retried.');
          return json(res, 202, { taskId: await workflow.enqueue(input.kind, failed.jobId || null, { ...(failed.input || {}), retryOf: failed.id }) });
        }
        if (!inputs[input.kind]) throw new Error('Unknown task type.');
        // A failed revision is retried with its own request.
        if (['revise', 'standard'].includes(input.kind) && input.retryOf && !input.request) { const failed = (await workspace.load()).tasks.find(t => t.id === input.retryOf); if (failed?.input?.request) input.request = failed.input.request; }
        if (input.kind === 'standard' && input.request) input.kind = 'revise';
        const { taskId } = await ui('tasks.' + input.kind, Object.fromEntries(inputs[input.kind].filter(key => input[key] != null && input[key] !== '').map(key => [key, String(input[key])])));
        return json(res, 202, { taskId });
      }
      if (url.pathname === '/api/tasks/cancel') { await ui('tasks.cancel', { taskId: input.id }); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/jobs/apply-link') return json(res, 200, await ui('jobs.setApplyLink', { jobId: input.id, applyUrl: input.applyUrl }));
      if (url.pathname === '/api/jobs/manual-kit') return json(res, 200, await ui('jobs.manualKit', { jobId: input.id }));
      if (url.pathname === '/api/format/derive') {
        // Reads layout from the candidate's own resume PDF; nothing is saved until they choose to.
        const pdf = Buffer.from(String(input.content || ''), 'base64');
        if (pdf.length < 100 || pdf.length > 5 * 1024 * 1024 || pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Choose a PDF of your resume under 5 MB.');
        return json(res, 200, await deriveFormatReport(pdf));
      }
      if (url.pathname === '/api/format/save') return json(res, 200, await ui('format.save', input.reset ? { reset: true } : { format: input.format }));
      if (url.pathname === '/api/format/preview') {
        // A first-page image of the master resume (or a fictional sample) in this format.
        const state = await workspace.load(), format = cleanFormat(input.format || state.resumeFormat || DEFAULT_FORMAT);
        const sample = state.standard?.draft?.resume?.length ? state.standard.draft : FORMAT_SAMPLE;
        const profile = sample === FORMAT_SAMPLE ? FORMAT_SAMPLE.profile : state.profile;
        const { chromium } = await import('playwright');
        const browserInstance = await chromium.launch({ headless: true });
        try {
          const page = await browserInstance.newPage({ viewport: format.page === 'a4' ? { width: 794, height: 1123 } : { width: 816, height: 1056 } });
          const html = renderResumeHtml(format, profile, sample).replace(/@page\{[^}]*\}/, '').replace('<body>', `<body style="padding:${format.margins.top}in ${format.margins.right}in ${format.margins.bottom}in ${format.margins.left}in">`);
          await page.setContent(html);
          const png = await page.screenshot({ type: 'png' });
          return json(res, 200, { image: 'data:image/png;base64,' + png.toString('base64') });
        } finally { await browserInstance.close(); }
      }
      if (url.pathname === '/api/standard/approve') { await ui('standard.approve', {}); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/standard/override') return json(res, 200, await ui('standard.overrideFactCheck', { confirm: input.confirm === true, ...(typeof input.note === 'string' ? { note: input.note } : {}) }));
      if (url.pathname === '/api/settings/autonomy') return json(res, 200, await ui('settings.autonomy', { enabled: input.enabled === true, ...(input.perDay != null ? { perDay: Number(input.perDay) } : {}), ...(input.minScore != null ? { minScore: Number(input.minScore) } : {}) }));
      if (url.pathname === '/api/settings/role-order') return json(res, 200, await ui('settings.roleOrder', { order: input.order }));

      // Read-only remote view through the candidate's own Vercel account. The
      // dashboard snapshot is the only thing that leaves this computer; the
      // interactive app, provider calls and application browser stay local.
      if (url.pathname === '/api/remote/connect') return json(res, 202, await beginVercelLogin(workspace, { emit: broadcast }));
      if (url.pathname === '/api/remote/publish') return json(res, 200, await publishDashboard(workspace, { reason: 'requested from Workspace' }));
      if (url.pathname === '/api/remote/settings') return json(res, 200, await updateRemoteSettings(workspace, input));
      if (url.pathname === '/api/remote/forget') return json(res, 200, await forgetRemote(workspace));
      if (url.pathname === '/api/remote/rotate') {
        await rotateRemotePassword(workspace);
        return json(res, 200, await publishDashboard(workspace, { reason: 'password rotation' }));
      }
      if (url.pathname === '/api/samples/add') return json(res, 200, await ui('profile.addWritingSample', { title: input.title || '', text: input.text }));
      if (url.pathname === '/api/samples/remove') { await ui('profile.removeWritingSample', { id: input.id }); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/story/edit') return json(res, 200, await ui('profile.editStory', { key: input.key, text: input.text }));
      if (url.pathname === '/api/story/remove') { await ui('profile.removeStory', { key: input.key }); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/story/add') return json(res, 200, await ui('profile.addStory', { text: input.text, ...(typeof input.topic === 'string' && input.topic ? { topic: input.topic } : {}) }));
      if (url.pathname === '/api/conflicts/record') return json(res, 200, await ui('conflicts.record', { id: input.id, sourceId: input.sourceId }));
      if (url.pathname === '/api/calibration/decide') { return json(res, 200, (await ui('calibration.decide', { jobId: input.id, claimId: input.claimId, decision: input.decision })) || { ok: true }); }
      if (url.pathname === '/api/line/remove') { await ui('line.removeStatement', { index: input.index }); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/packet/approve') { await ui('packet.approve', { jobId: input.id }); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/packet/override') return json(res, 200, await ui('packet.overrideFactCheck', { jobId: input.id, confirm: input.confirm === true, ...(typeof input.note === 'string' ? { note: input.note } : {}) }));
      if (url.pathname.startsWith('/api/browser/')) {
        const result = await workspace.mutate(async state => {
          const job = state.jobs.find(j => j.id === input.id);
          assertPacketFresh(job, await workspace.context(state));
          if (job.approvedHash !== packetIdentity(job)) throw new Error('Review and approve this exact application packet first.');
          if (!job.selected) throw new Error('Select this job before continuing.');
          if (job.evaluation?.score < 4 && !job.overrideReason) throw new Error('Record a specific reason for pursuing this role below 4/5.');
          if (job.submittedAt || ['Applied', 'Responded', 'Interview', 'Offer', 'Rejected'].includes(job.status)) throw new Error('This application was already submitted. Browser assistance cannot start a duplicate.');
          applicationTarget(job);
          if (job.verification?.state !== 'active') throw new Error('This posting is not verified active. Re-evaluate it or apply manually.');
          if (url.pathname === '/api/browser/attention') return browser.attention(job.id);
          // The person has the browser to submit. Plainhand does not touch the form again, and
          // does not put its guard back on its own: that would swallow their Submit click.
          if (['/api/browser/open', '/api/browser/autofill'].includes(url.pathname) && browser.isHandedOver?.(job.id) && input.rearm !== true) {
            return { id: job.id, fields: [], answers: {}, observation: await browser.status(job.id) };
          }
          if (url.pathname === '/api/browser/hold') {
            await browser.hold(job.id); appBrowserPlans.delete(job.id);
            return formPlan(state, job, await browser.inspect(job));
          }
          if (url.pathname === '/api/browser/resume' && browser.resume) {
            if (browser.isHandedOver(job.id)) return { id: job.id, fields: [], answers: {}, observation: await browser.status(job.id) };
            const fields = await browser.resume(job);
            if (fields === null) {
              const info = await browser.sessionInfo(job.id);
              return { id: job.id, fields: [], answers: {}, observation: info.state === 'closed' ? browser.closedObservation(info) : { state: 'closed', message: 'No application window is open. Press “Open & inspect application” to start one.' } };
            }
            return formPlan(state, job, fields);
          }
          if (url.pathname === '/api/browser/autofill') {
            if (digest(await workspace.readBinary(job.pdf)) !== job.pdfHash) throw new Error('The resume file changed. Regenerate and review the packet.');
            const steps = [], navigation = job.browserCheckpoint?.packetHash === job.approvedHash ? [...job.browserCheckpoint.navigation || []].slice(-30) : [];
            let navigationCalls = 0;
            // The request itself is cut off at four minutes with nothing shown, so no new
            // step or model call starts after this deadline; progress so far is saved.
            const budget = autofillBudgetMs(), deadline = Date.now() + budget;
            const overtime = { id: job.id, fields: [], answers: {}, steps, navigation, observation: { state: 'paused', message: `Autofill stopped after ${Math.max(1, Math.round(budget / 1000))} seconds so this page would not hang. Completed steps are saved; run Autofill again to continue.` } };
            const planner = data => ++navigationCalls <= 10 && Date.now() < deadline ? workflow.agent(state.provider, NAVIGATION_INSTRUCTION, data, { usageContext: { jobId: job.id, purpose: 'navigation' } }) : { action: 'stop', reason: 'Navigation model-call budget reached.' };
            // A form that cannot be opened is said so on this screen, in the page's own
            // terms, instead of an error the button swallows.
            let fields;
            try { fields = await browser.open(job); } catch (error) { return { id: job.id, fields: [], answers: {}, steps, navigation, observation: { state: 'unsupported', message: String(error?.message || 'The application could not be opened.').slice(0, 400) } }; }
            if (!fields.length && browser.navigate) {
              const result = await browser.navigate(job, planner); navigation.push(...result.trace);
              fields = await browser.inspect(job);
              if (result.state !== 'ready') return { id: job.id, fields, answers: {}, observation: result, steps, navigation };
            }
            try {
            for (let i = 0; i < 6; i++) {
              if (Date.now() > deadline) return overtime;
              let plan = await formPlan(state, job, fields);
              if (plan.observation.state === 'challenge') {
                const resolution = await browser.resolveChallenge(job);
                fields = await browser.inspect(job);
                plan = await formPlan(state, job, fields);
                if (resolution.solver) plan.observation.solver = resolution.solver;
              }
              if (plan.observation.state !== 'ready') return { ...plan, steps, navigation };
              // A question Plainhand cannot answer (a LinkedIn URL the profile lacks) is
              // left for the candidate; it never holds back the answers it does have.
              // The run stops on this page so the candidate answers before moving on.
              const waiting = Boolean(plan.warning || plan.questions?.length);
              const { result, check } = await fillPage(state, job, plan, plan.answers);
              steps.push({ at: now(), filled: result.filled, skipped: result.skipped });
              job.browserCheckpoint = { at: now(), packetHash: job.approvedHash, result, steps, navigation, check };
              // Persist each finished page before navigating; a process interruption
              // must not erase evidence just because this request has not returned.
              await workspace.saveBrowserCheckpoint(job);
              if (result.failed?.length || result.validation?.length || (!result.formChanged && check.summary.mismatched)) return { ...plan, check, steps, navigation, observation: { state: 'needs-answers', message: 'Some fields did not retain their answers or reported validation errors. Review them before continuing.' } };
              if (result.formChanged) { fields = await browser.inspect(job); continue; }
              if (waiting) {
                job.stage = 'awaiting-user-submit';
                await syncTracker(workspace, state);
                return { ...plan, check, steps, navigation, observation: { state: 'needs-answers', message: 'Plainhand filled what it could on this page. Answer the questions left for you in the application browser, then continue.' } };
              }
              job.stage = 'awaiting-user-submit';
              await syncTracker(workspace, state);
              const next = await browser.advance(job);
              if (!next.advanced) {
                if (next.state === 'review' && browser.navigate) {
                  const driven = await browser.navigate(job, planner, { requireTransition: true }); navigation.push(...driven.trace);
                  if (driven.state === 'ready') { fields = await browser.inspect(job); continue; }
                  return { ...plan, check, observation: driven, steps, navigation };
                }
                return { ...plan, check, observation: next, steps, navigation };
              }
              fields = await browser.inspect(job);
            }
            return { ...await formPlan(state, job, fields), steps, observation: { state: 'paused', message: 'Six form steps processed. Review progress or run autofill again to continue.' } };
            } catch (error) {
              // Say what stopped it, not only that it stopped.
              return { id: job.id, fields: [], answers: {}, steps, observation: { state: 'paused', message: `Automatic filling stopped${error?.message ? `: ${String(error.message).slice(0, 300)}` : ''}. Completed steps are saved; resume inspection to check the current page.` } };
            }
          }
          if (['/api/browser/open', '/api/browser/resume', '/api/browser/advance'].includes(url.pathname)) {
            if (url.pathname === '/api/browser/advance') {
              const result = await browser.advance(job);
              if (!result.advanced) return { id: job.id, fields: [], answers: {}, observation: result };
            }
            const fields = url.pathname === '/api/browser/open' ? await browser.open(job) : await browser.inspect(job);
            return formPlan(state, job, fields);
          }
          const plan = appBrowserPlans.get(job.id);
          const windowInfo = await browser.sessionInfo?.(job.id);
          if (windowInfo?.state === 'closed') throw new Error(`The application window was closed. ${windowInfo.confirmation ? 'Plainhand saw signs that it was sent: if you submitted it, press “I submitted this application”. Otherwise ' : 'If you submitted it, press “I submitted this application”. Otherwise '}press “Open & inspect application” to start again.`);
          if (!plan || plan.approval !== job.approvedHash) throw new Error('Plainhand lost track of this form (the application window or your packet changed). Press “Open & inspect application” to read it again. Your approved packet and answers are kept.');
          if (url.pathname === '/api/browser/fill') {
            if (digest(await workspace.readBinary(job.pdf)) !== job.pdfHash) throw new Error('The resume file changed. Regenerate and review the packet.');
            if (!input.answers || typeof input.answers !== 'object' || Array.isArray(input.answers)) throw new Error('Review the form answers first.');
            const { result, check } = await fillPage(state, job, plan, input.answers);
            job.browserCheckpoint = { at: now(), packetHash: job.approvedHash, result, check, navigation: job.browserCheckpoint?.navigation || [] }; job.stage = 'awaiting-user-submit'; await syncTracker(workspace, state);
            await workspace.saveBrowserCheckpoint(job);
            // Answers the candidate typed are offered for reuse; they reach the answer bank only after approval.
            const offered = await offerTypedAnswers(new Corrections(workspace), { job, fields: plan?.fields || [], answers: input.answers, planned: plan?.answers || {} });
            return { ...result, check, offered };
          }
          if (url.pathname === '/api/browser/handoff') {
            if (!job.browserCheckpoint || job.browserCheckpoint.packetHash !== job.approvedHash) throw new Error('Fill and review the current form before taking over the browser.');
            await browser.handoff(job.id); appBrowserPlans.delete(job.id);
            return { ok: true, message: 'The browser is yours. Review the form and submit it yourself, then confirm submission in Plainhand.' };
          }
          throw new Error('Unknown browser action.');
        });
        return json(res, 200, result);
      }
      return json(res, 404, { error: 'Not found.' });
    } catch (error) { serverLog.add(`${req.method} ${String(req.url).split('?')[0]} failed: ${error.message}`); const status = error?.code === 'UPDATE_IN_PROGRESS' ? 409 : Number.isInteger(error.statusCode) ? error.statusCode : 400; if (status === 409 && error?.code === 'UPDATE_IN_PROGRESS' && String(req.url).startsWith('/api/extension/') && !res.headersSent) extensionUpdateCors(req, res); return json(res, status, { error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.panel ? { panel: error.panel } : {}), ...(error.undoConsumed ? { undoConsumed: true } : {}) }); }
  });
  server.requestTimeout = 240000;
  // Tell a local MCP bridge where this server is. Owner-only, removed on shutdown. The
  // boot id and process start time (where the platform reports them) let an updater or
  // `plainhand stop` tell this server from an unrelated process that reused its pid.
  // Written straight to storage: it describes this process, not the person's work, so it is
  // written even while a CLI update holds the install lock.
  server.on('listening', () => { Promise.resolve().then(() => workspace.storage.write(LOCAL_API_FILE, Buffer.from(JSON.stringify({ port: server.address().port, mcpToken, pid: process.pid, ...processIdentity(process.pid), startedAt: now() }) + '\n', 'utf8'))).catch(() => {}); });
  server.headersTimeout = 15000;
  let closing = null;
  const close = () => (closing ||= (async () => {
    const stopped = workflow.stop();
    agent.turn?.controller.abort();
    cancelVercelLogin();
    for (const controller of loginControllers.values()) controller.abort();
    // The aborted task writes "stopped when Plainhand closed" before the app goes away.
    // A completed queue must not keep a caller's event loop alive for the full grace period.
    let stopTimer;
    try {
      const deadline = new Promise(resolve => { stopTimer = setTimeout(resolve, 8000); });
      await Promise.race([stopped, deadline]);
    } finally {
      clearTimeout(stopTimer);
    }
    chatgpt.close();
    // A stop may return nothing (automatic publishing) or a promise; neither may break close.
    for (const stop of stops.splice(0)) { try { await stop?.(); } catch { /* keep closing */ } }
    for (const stream of streams) stream.end();
    await rm(path.join(workspace.root, LOCAL_API_FILE), { force: true }).catch(() => {});
    await browser.closeAll();
    // A tab reconnects its live stream the moment it is dropped; never wait for it.
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections?.();
    await closed;
  })());
  // Background feature work (e.g. scheduled scans) starts once the app is assembled.
  if (startFeatures) {
    for (const feature of features) { const stop = await feature.start?.({ workspace, workflow, registry, emit: broadcast }); if (stop) stops.push(stop); }
    const stopRemote = await startAutoPublish({ ...autoPublishOptions, workspace, emit: broadcast, isUpdateFrozen: updateFrozen });
    if (stopRemote) { remotePublisher = stopRemote; stops.push(stopRemote); }
  }
  return { server, workspace, workflow, registry, agent, token, close, chatgpt, localUpdater };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  captureConsole();
  const portIndex = process.argv.indexOf('--port');
  const rootIndex = process.argv.indexOf('--data-root');
  const port = portIndex >= 0 ? Number(process.argv[portIndex + 1]) : Number(process.env.PLAINHAND_PORT || 3210);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Choose a port between 1 and 65535.');
  const dataRoot = rootIndex >= 0 ? path.resolve(process.argv[rootIndex + 1]) : APP_ROOT;
  // In installer mode, keep cwd out of the replaceable app directory (matters on Windows).
  if (!existsSync(path.join(APP_ROOT, '.git')) && dataRoot !== APP_ROOT && process.cwd() === APP_ROOT) {
    try { process.chdir(dataRoot); } catch { /* ignore if dataRoot does not exist yet */ }
  }
  // Downloaded AI programs live with the person's workspace, which updates never replace.
  process.env.PLAINHAND_CONNECTORS ||= path.join(dataRoot, 'data', 'plainhand', 'connectors');
  let app;
  // A start that fails says why in one plain line first (the launcher shows that line to
  // the person); the technical details follow for whoever helps them.
  const startFailed = error => {
    console.error(`Plainhand could not start: ${error?.message || error}`);
    if (error?.name !== 'MigrationError' && error?.stack) console.error(`Details for whoever helps you:\n${error.stack}`);
    process.exit(1);
  };
  app = await createPlainhand({
    root: dataRoot,
    releaseNotices: true,
    localUpdateOptions: {
      onRestart: async result => {
        const version = result?.version ? ` ${result.version}` : '';
        console.log(`\n  Plainhand updated to${version} and is restarting on http://127.0.0.1:${port}.\n`);
        await app.close();
        process.exit(0);
      },
    },
  }).catch(startFailed);
  app.server.on('error', error => {
    console.error(error.code === 'EADDRINUSE'
      ? `Plainhand could not start because something is already using this address. Plainhand may already be running: open http://127.0.0.1:${port} in your browser. Otherwise start it on another address with --port ${port + 1}.`
      : `Plainhand could not start: ${error.message}`);
    process.exit(1);
  });
  app.server.listen(port, '127.0.0.1', () => console.log(`\n  Plainhand is ready → http://127.0.0.1:${port}\n  Workspace files are saved locally. Ctrl+C to stop.\n`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0); });
}
