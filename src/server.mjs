import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceStore, contactHash, defaultDataDir } from './core/store.mjs';
import { SecretStore } from './core/secrets.mjs';
import { newId, now, postingIdentity, normalizeUrl } from './core/ids.mjs';
import { extractFactsFromText, createFact, analyzeFactImpact } from './core/evidence.mjs';
import { checkSelectionPolicy } from './core/requirements.mjs';
import {
  editBullet, editSummary, editHeading, addBullet, removeBullet,
  toggleItem, toggleBullet, toggleMasterFact,
  reorderSections, reorderItems, reorderBullets,
  editCoverParagraph, updateCoverFrame, updateFormat,
  undoDocument, redoDocument, estimateResumePages, fitToTargetPages,
  renderResumeHtml, renderLetterHtml,
} from './core/document.mjs';
import { evaluateJob, prepareApplication, renderAndStoreArtifacts, copilotEditItem, draftFormAnswers } from './core/tailor.mjs';
import { scanBoardSource, reconcileBoardLifecycle } from './core/discovery.mjs';
import { recordSubmission, revertSubmission, updateOutcome, computeInsights } from './core/insights.mjs';
import { createChatgptOAuth } from './ai/chatgpt-oauth.mjs';
import { createAiRouter, PROVIDER_CATALOG } from './ai/providers.mjs';
import { createExtensionBridge, readVerifiedApprovedFile } from './extension-bridge.mjs';

const UI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'ui');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

const safeEq = (a, b) => {
  const l = Buffer.from(String(a || '')), r = Buffer.from(String(b || ''));
  return l.length === r.length && timingSafeEqual(l, r);
};

export function createPlainhandServer({
  dataDir = defaultDataDir(),
  secrets = null,
  printHtmlToPdf = null,
  aiAdapter = null,
  fetchImpl = globalThis.fetch,
  sessionToken = randomBytes(24).toString('base64url'),
} = {}) {
  const workspace = new WorkspaceStore(dataDir);
  const secretStore = secrets || new SecretStore({ dataDir });
  const chatgptOAuth = createChatgptOAuth({ secrets: secretStore, fetchImpl });
  const ai = createAiRouter({ secrets: secretStore, chatgptOAuth, fetchImpl, customAdapter: aiAdapter });
  const extension = createExtensionBridge({ workspace, secrets: secretStore });

  const sseClients = new Set();
  workspace.onChange(evt => {
    const payload = `data: ${JSON.stringify(evt)}\n\n`;
    for (const res of sseClients) {
      try { res.write(payload); } catch { sseClients.delete(res); }
    }
  });

  async function readJsonBody(req, limit = 5 * 1024 * 1024) {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > limit) throw Object.assign(new Error('Request body too large.'), { status: 413 });
    }
    if (!raw.trim()) return {};
    try { return JSON.parse(raw); } catch { throw Object.assign(new Error('Invalid JSON body.'), { status: 400 }); }
  }

  function sendJson(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }

  function checkSession(req) {
    const header = req.headers['x-plainhand-token'] || '';
    const cookie = String(req.headers.cookie || '').match(/plainhand_session=([^;]+)/)?.[1] || '';
    return safeEq(header, sessionToken) || safeEq(cookie, sessionToken);
  }

  async function approveJob(jobId) {
    const state = await workspace.load();
    const job = state.jobs.find(j => j.id === jobId);
    if (!job) throw Object.assign(new Error('Job not found.'), { status: 404 });
    if (!job.document) throw Object.assign(new Error('Prepare a document before approving.'), { status: 400 });

    const liveContact = contactHash(state.profile);
    let artifacts = job.artifacts;
    let ats = job.ats;
    // If contact info or document changed since last render, re-render fresh PDFs automatically before approval!
    if (!artifacts || artifacts.contactHash !== liveContact || artifacts.documentHash !== job.document.documentHash) {
      const rendered = await renderAndStoreArtifacts({ workspace, state, job, doc: job.document, printHtmlToPdf });
      artifacts = rendered.artifacts;
      ats = rendered.ats;
    }

    // Verify BOTH PDF files on disk match their recorded SHA-256 hashes
    const resBytes = await workspace.readArtifact(artifacts.resumePdfPath);
    const covBytes = await workspace.readArtifact(artifacts.coverPdfPath);
    const resActual = await import('./core/ids.mjs').then(m => m.digest(resBytes));
    const covActual = await import('./core/ids.mjs').then(m => m.digest(covBytes));
    if (resActual !== artifacts.pdfHash || covActual !== artifacts.coverPdfHash) {
      throw Object.assign(new Error('Rendered PDF integrity check failed. Re-render and try again.'), { status: 409 });
    }

    const approval = {
      approvedAt: now(),
      documentHash: job.document.documentHash,
      contactHash: liveContact,
      pdfHash: artifacts.pdfHash,
      coverPdfHash: artifacts.coverPdfHash,
      resumePdfPath: artifacts.resumePdfPath,
      coverPdfPath: artifacts.coverPdfPath,
    };

    const { result } = await workspace.mutate(s => {
      const target = s.jobs.find(j => j.id === jobId);
      target.artifacts = artifacts;
      target.ats = ats;
      target.approval = approval;
      for (const ans of target.formAnswers || []) ans.approved = true;
      if (!target.submittedAt) target.status = 'Ready';
      s.events.unshift({ at: now(), text: `Approved ${target.company} — ${target.title} (${artifacts.pageCount}p PDF, dual-hash verified).` });
      return target;
    });
    return result;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    try {
      // Extension loopback routes
      if (url.pathname.startsWith('/api/extension/')) {
        const handled = await extension.handle(req, res, url, () => readJsonBody(req));
        if (handled) return;
      }

      // Health endpoint (no auth, no secrets)
      if (url.pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, version: '2.0.0-neon', keychain: secretStore.backendLabel(), nativePdf: Boolean(printHtmlToPdf) });
      }

      // Live Server-Sent Events
      if (url.pathname === '/api/events' && req.method === 'GET') {
        if (!checkSession(req)) return sendJson(res, 401, { error: 'Session required.' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify({ connected: true })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      // Static Desktop Studio UI
      if (!url.pathname.startsWith('/api/')) {
        const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
        const full = path.resolve(UI_DIR, rel);
        if (!full.startsWith(UI_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
        try {
          const content = await readFile(full);
          const headers = { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' };
          if (rel === 'index.html') {
            headers['Set-Cookie'] = `plainhand_session=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`;
          }
          res.writeHead(200, headers);
          res.end(content);
          return;
        } catch {
          res.writeHead(404); res.end('Not found'); return;
        }
      }

      // All /api/* UI endpoints require session token
      if (!checkSession(req)) return sendJson(res, 401, { error: 'Unauthorized session.' });

      // ── Workspace State ───────────────────────────────────────────────────
      if (url.pathname === '/api/state' && req.method === 'GET') {
        const state = await workspace.load();
        const providers = await ai.listStatus(state);
        const extClients = await extension.listClients();
        const insights = computeInsights(state);
        const liveContact = contactHash(state.profile);
        const jobs = (state.jobs || []).map(j => ({
          ...j,
          selectionPolicy: checkSelectionPolicy(j),
          pageEstimate: j.document ? estimateResumePages(j.document) : null,
          contactStale: Boolean(j.artifacts && j.artifacts.contactHash !== liveContact),
          approvalValid: Boolean(j.approval && j.approval.contactHash === liveContact && (!j.document || j.approval.documentHash === j.document.documentHash)),
        }));
        return sendJson(res, 200, {
          state: { ...state, jobs },
          providers,
          extension: extClients,
          insights,
          keychainBackend: secretStore.backendLabel(),
          nativePdf: Boolean(printHtmlToPdf),
        });
      }

      // ── Profile & Contact Updates (Fine-Grained: never wipes unrelated jobs!) ──
      if (url.pathname === '/api/profile' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { state } = await workspace.mutate(s => {
          const prevContact = contactHash(s.profile);
          Object.assign(s.profile, body.profile || {});
          if (body.privacy) Object.assign(s.privacy, body.privacy);
          if (body.resumeFormat) s.resumeFormat = { ...s.resumeFormat, ...body.resumeFormat };
          const nextContact = contactHash(s.profile);
          if (prevContact !== nextContact) {
            // Contact change invalidates ONLY approvals/PDF contact freshness, NOT evaluations!
            for (const j of s.jobs) if (!j.submittedAt) j.approval = null;
            s.events.unshift({ at: now(), text: 'Contact details updated. Rendered PDFs will refresh with your new info before approval.' });
          }
        });
        return sendJson(res, 200, { ok: true, profile: state.profile, contactHash: contactHash(state.profile) });
      }

      // ── Sources & Structured Facts (Fine-Grained Dependency Impact!) ──────
      if (url.pathname === '/api/sources/import' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const label = String(body.label || 'Resume').trim();
        const kind = String(body.kind || 'resume');
        const text = String(body.text || '').trim();
        if (!text) return sendJson(res, 400, { error: 'Source text is required.' });
        const sourceId = body.id || newId('src');
        const parsedFacts = extractFactsFromText(text, { sourceId });
        const { result } = await workspace.mutate(s => {
          const existingIdx = s.sources.findIndex(x => x.id === sourceId);
          const record = { id: sourceId, kind, label, text, excluded: false, updatedAt: now(), createdAt: now() };
          if (existingIdx >= 0) s.sources[existingIdx] = record;
          else s.sources.push(record);
          const existingFactIds = new Set(s.facts.map(f => f.id));
          const addedFacts = [];
          for (const f of parsedFacts) {
            if (!existingFactIds.has(f.id)) {
              s.facts.push(f);
              addedFacts.push(f);
            }
          }
          const impact = analyzeFactImpact({ jobs: s.jobs, addedFacts });
          for (const jid of impact.opportunityJobIds) {
            const j = s.jobs.find(x => x.id === jid);
            if (j) j.newEvidenceAvailable = true;
          }
          s.events.unshift({ at: now(), text: `Imported "${label}" (${addedFacts.length} new career facts).` });
          return { source: record, addedFacts, impact };
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (url.pathname === '/api/sources/exclude' && req.method === 'POST') {
        const body = await readJsonBody(req);
        await workspace.mutate(s => {
          const src = s.sources.find(x => x.id === body.sourceId);
          if (src) src.excluded = Boolean(body.excluded);
          const set = new Set(s.privacy.excludedSourceIds || []);
          if (body.excluded) set.add(body.sourceId); else set.delete(body.sourceId);
          s.privacy.excludedSourceIds = [...set];
        });
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname === '/api/facts' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { result } = await workspace.mutate(s => {
          const fact = createFact({
            id: body.id,
            section: body.section || 'Experience',
            heading: body.heading || null,
            text: body.text,
            quote: body.quote || body.text,
            sourceId: body.sourceId || 'story',
            tags: body.tags || [],
          });
          if (!s.sources.some(x => x.id === fact.sourceId)) {
            s.sources.push({ id: fact.sourceId, kind: 'story', label: 'Candidate Stories', text: fact.quote, excluded: false, createdAt: now(), updatedAt: now() });
          } else {
            const src = s.sources.find(x => x.id === fact.sourceId);
            if (!src.text.includes(fact.quote)) src.text += `\n${fact.quote}`;
          }
          const idx = s.facts.findIndex(f => f.id === fact.id);
          const isUpdate = idx >= 0;
          if (isUpdate) s.facts[idx] = fact;
          else s.facts.push(fact);
          const impact = analyzeFactImpact({
            jobs: s.jobs,
            changedFactIds: isUpdate ? [fact.id] : [],
            addedFacts: isUpdate ? [] : [fact],
          });
          for (const jid of impact.invalidatedJobIds) {
            const j = s.jobs.find(x => x.id === jid);
            if (j) { j.approval = null; j.needsRefresh = true; }
          }
          for (const jid of impact.opportunityJobIds) {
            const j = s.jobs.find(x => x.id === jid);
            if (j) j.newEvidenceAvailable = true;
          }
          return { fact, impact };
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (url.pathname === '/api/writing-samples' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { result } = await workspace.mutate(s => {
          const sample = { id: newId('ws'), label: String(body.label || 'Writing Sample').trim(), text: String(body.text || '').trim(), excluded: false, createdAt: now() };
          s.writingSamples.push(sample);
          return sample;
        });
        return sendJson(res, 200, { ok: true, sample: result });
      }

      // ── AI Connections (Zero-CLI Keychain API Keys + ChatGPT OAuth) ───────
      if (url.pathname === '/api/ai/provider' && req.method === 'POST') {
        const body = await readJsonBody(req);
        await workspace.mutate(s => {
          if (body.provider) s.settings.provider = body.provider;
          if (body.provider && body.model) s.settings.models[body.provider] = body.model;
        });
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname === '/api/ai/api-key' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const spec = PROVIDER_CATALOG.find(p => p.id === body.provider && p.mode === 'api-key');
        if (!spec) return sendJson(res, 400, { error: 'Unknown API key provider.' });
        await secretStore.set(spec.secretKey, body.apiKey || null);
        if (body.apiKey) {
          await workspace.mutate(s => {
            s.settings.provider = spec.id;
            if (body.model) s.settings.models[spec.id] = body.model;
          });
        }
        return sendJson(res, 200, { ok: true, backend: secretStore.backendLabel() });
      }

      if (url.pathname === '/api/ai/chatgpt/start' && req.method === 'POST') {
        const started = await chatgptOAuth.start();
        return sendJson(res, 200, started);
      }

      if (url.pathname === '/api/ai/chatgpt/disconnect' && req.method === 'POST') {
        await chatgptOAuth.disconnect();
        await workspace.mutate(s => { if (s.settings.provider === 'chatgpt') s.settings.provider = null; });
        return sendJson(res, 200, { ok: true });
      }

      // ── Extension Pairing Management ──────────────────────────────────────
      if (url.pathname === '/api/extension-pairing/approve' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await extension.approvePairing(body.requestId));
      }
      if (url.pathname === '/api/extension-pairing/deny' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await extension.denyPairing(body.requestId));
      }
      if (url.pathname === '/api/extension-pairing/revoke' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await extension.revokeClient(body.clientId));
      }

      // ── Jobs: Add, Evaluate, Override, Prepare, Approve, Submit ───────────
      if (url.pathname === '/api/jobs' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const cleanUrl = body.url ? normalizeUrl(body.url) : '';
        const company = String(body.company || '').trim() || 'Employer';
        const title = String(body.title || '').trim() || 'Role';
        const key = postingIdentity(cleanUrl, company, title);
        const { result } = await workspace.mutate(s => {
          const existing = s.jobs.find(j => j.postingKey === key);
          if (existing) return existing;
          const job = {
            id: newId('job'),
            postingKey: key,
            company,
            title,
            location: String(body.location || '').trim(),
            url: cleanUrl,
            description: String(body.description || '').trim(),
            status: 'Inbox',
            sourceBoard: body.sourceBoard || 'manual',
            createdAt: now(),
            capturedFormFields: [],
            formAnswers: [],
          };
          s.jobs.unshift(job);
          return job;
        });
        return sendJson(res, 200, { ok: true, job: result });
      }

      if (url.pathname === '/api/jobs/evaluate' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const state = await workspace.load();
        const job = state.jobs.find(j => j.id === body.jobId);
        if (!job) return sendJson(res, 404, { error: 'Job not found.' });
        const { evaluation, integrity } = await evaluateJob({ state, job, ai });
        const { result } = await workspace.mutate(s => {
          const t = s.jobs.find(j => j.id === body.jobId);
          t.evaluation = evaluation;
          t.integrity = integrity;
          if (t.status === 'Inbox') t.status = 'Evaluated';
          return t;
        });
        return sendJson(res, 200, { ok: true, job: result });
      }

      if (url.pathname === '/api/jobs/override' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { result } = await workspace.mutate(s => {
          const t = s.jobs.find(j => j.id === body.jobId);
          if (!t) throw Object.assign(new Error('Job not found.'), { status: 404 });
          t.overrideReason = String(body.reason || '').trim();
          return t;
        });
        return sendJson(res, 200, { ok: true, job: result });
      }

      if (url.pathname === '/api/jobs/prepare' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const state = await workspace.load();
        const job = state.jobs.find(j => j.id === body.jobId);
        if (!job) return sendJson(res, 404, { error: 'Job not found.' });
        const prepared = await prepareApplication({ state, job, ai, workspace, printHtmlToPdf });
        const { result } = await workspace.mutate(s => {
          const t = s.jobs.find(j => j.id === body.jobId);
          t.document = prepared.document;
          t.formAnswers = prepared.formAnswers;
          t.usedFactIds = prepared.usedFactIds;
          t.selectionNotes = prepared.selectionNotes;
          t.humanizerReport = prepared.humanizerReport;
          t.reviewReport = prepared.reviewReport;
          t.artifacts = prepared.artifacts;
          t.ats = prepared.ats;
          t.approval = null;
          t.needsRefresh = false;
          t.newEvidenceAvailable = false;
          if (!t.submittedAt) t.status = 'Draft';
          return t;
        });
        return sendJson(res, 200, { ok: true, job: result, fallbackUsed: prepared.fallbackUsed });
      }

      if (url.pathname === '/api/jobs/draft-form-answers' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const state = await workspace.load();
        const job = state.jobs.find(j => j.id === body.jobId);
        if (!job) return sendJson(res, 404, { error: 'Job not found.' });
        const drafted = await draftFormAnswers({ state, job, ai, fields: job.capturedFormFields || [] });
        const { result } = await workspace.mutate(s => {
          const t = s.jobs.find(j => j.id === body.jobId);
          t.formAnswers = drafted;
          t.approval = null; // Newly drafted answers require explicit review/approval!
          return t;
        });
        return sendJson(res, 200, { ok: true, formAnswers: result.formAnswers });
      }

      if (url.pathname === '/api/jobs/approve' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const job = await approveJob(body.jobId);
        return sendJson(res, 200, { ok: true, job });
      }

      if (url.pathname === '/api/jobs/submit' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { result } = await workspace.mutate(s => {
          const t = s.jobs.find(j => j.id === body.jobId);
          if (!t) throw Object.assign(new Error('Job not found.'), { status: 404 });
          return recordSubmission(s, t);
        });
        return sendJson(res, 200, { ok: true, submission: result });
      }

      if (url.pathname === '/api/jobs/unsubmit' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { result } = await workspace.mutate(s => {
          const t = s.jobs.find(j => j.id === body.jobId);
          if (!t) throw Object.assign(new Error('Job not found.'), { status: 404 });
          return revertSubmission(s, t);
        });
        return sendJson(res, 200, { ok: true, reverted: Boolean(result) });
      }

      if (url.pathname === '/api/jobs/outcome' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { result } = await workspace.mutate(s => {
          const t = s.jobs.find(j => j.id === body.jobId);
          if (!t) throw Object.assign(new Error('Job not found.'), { status: 404 });
          return updateOutcome(s, t, body.outcome);
        });
        return sendJson(res, 200, { ok: true, outcome: result });
      }

      // ── Live-Page Document Studio Endpoints (Zero-AI Instant Editing!) ────
      if (url.pathname === '/api/studio/edit' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { result } = await workspace.mutate(s => {
          const job = s.jobs.find(j => j.id === body.jobId);
          if (!job?.document) throw Object.assign(new Error('Job document not found.'), { status: 404 });
          const doc = job.document;
          switch (body.op) {
            case 'edit-bullet': editBullet(doc, { bulletId: body.bulletId, text: body.text, state: s, job }); break;
            case 'edit-summary': editSummary(doc, { text: body.text, state: s }); break;
            case 'edit-heading': editHeading(doc, { itemId: body.itemId, heading: body.heading, state: s }); break;
            case 'add-bullet': addBullet(doc, { itemId: body.itemId, text: body.text, factId: body.factId || null, state: s, job }); break;
            case 'remove-bullet': removeBullet(doc, { bulletId: body.bulletId, state: s }); break;
            case 'toggle-item': toggleItem(doc, { itemId: body.itemId, included: body.included, state: s }); break;
            case 'toggle-bullet': toggleBullet(doc, { bulletId: body.bulletId, included: body.included, state: s }); break;
            case 'toggle-master-fact': {
              const fact = s.facts.find(f => f.id === body.factId);
              if (!fact) throw Object.assign(new Error('Fact not found.'), { status: 404 });
              toggleMasterFact(doc, { fact, included: body.included, state: s });
              break;
            }
            case 'reorder-sections': reorderSections(doc, { fromIndex: body.fromIndex, toIndex: body.toIndex, state: s }); break;
            case 'reorder-items': reorderItems(doc, { sectionId: body.sectionId, fromIndex: body.fromIndex, toIndex: body.toIndex, state: s }); break;
            case 'reorder-bullets': reorderBullets(doc, { itemId: body.itemId, fromIndex: body.fromIndex, toIndex: body.toIndex, state: s }); break;
            case 'edit-paragraph': editCoverParagraph(doc, { paraId: body.paraId, text: body.text, state: s, job }); break;
            case 'update-cover-frame': updateCoverFrame(doc, { greeting: body.greeting, closing: body.closing, signature: body.signature, state: s }); break;
            case 'update-format': updateFormat(doc, { patch: body.patch, state: s }); break;
            case 'fit-to-page': fitToTargetPages(doc, { targetPages: body.targetPages || 1, state: s }); break;
            case 'undo': undoDocument(doc, s.profile); break;
            case 'redo': redoDocument(doc, s.profile); break;
            default: throw Object.assign(new Error(`Unknown studio operation: ${body.op}`), { status: 400 });
          }
          // Any edit revokes prior approval so stale PDFs can never be uploaded!
          job.approval = null;
          return { document: doc, pageEstimate: estimateResumePages(doc) };
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (url.pathname === '/api/studio/copilot' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const state = await workspace.load();
        const job = state.jobs.find(j => j.id === body.jobId);
        if (!job?.document) return sendJson(res, 404, { error: 'Job document not found.' });
        const edited = await copilotEditItem({ state, job, ai, targetType: body.targetType, targetId: body.targetId, action: body.action });
        await workspace.mutate(s => {
          const t = s.jobs.find(j => j.id === body.jobId);
          t.document = edited.document;
          t.approval = null;
        });
        return sendJson(res, 200, { ok: true, text: edited.text, note: edited.note, document: edited.document, pageEstimate: estimateResumePages(edited.document) });
      }

      if (url.pathname === '/api/studio/render-pdf' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const state = await workspace.load();
        const job = state.jobs.find(j => j.id === body.jobId);
        if (!job?.document) return sendJson(res, 404, { error: 'Job document not found.' });
        const rendered = await renderAndStoreArtifacts({ workspace, state, job, doc: job.document, printHtmlToPdf });
        await workspace.mutate(s => {
          const t = s.jobs.find(j => j.id === body.jobId);
          t.artifacts = rendered.artifacts;
          t.ats = rendered.ats;
        });
        return sendJson(res, 200, { ok: true, artifacts: rendered.artifacts, ats: rendered.ats, pageCount: rendered.pageCount });
      }

      if (url.pathname === '/api/studio/preview-html' && req.method === 'GET') {
        const jobId = url.searchParams.get('jobId') || '';
        const kind = url.searchParams.get('kind') || 'resume';
        const state = await workspace.load();
        const job = state.jobs.find(j => j.id === jobId);
        if (!job?.document) { res.writeHead(404); res.end('Not found'); return; }
        const html = kind === 'cover' ? renderLetterHtml(job.document, state.profile, job) : renderResumeHtml(job.document, state.profile);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (url.pathname === '/api/studio/download-pdf' && req.method === 'GET') {
        const jobId = url.searchParams.get('jobId') || '';
        const kind = url.searchParams.get('kind') || 'resume';
        const state = await workspace.load();
        const job = state.jobs.find(j => j.id === jobId);
        if (!job) return sendJson(res, 404, { error: 'Job not found.' });
        const file = job.approval
          ? await readVerifiedApprovedFile({ workspace, state, job, kind })
          : {
              bytes: await workspace.readArtifact(kind === 'cover' ? job.artifacts?.coverPdfPath : job.artifacts?.resumePdfPath),
              filename: kind === 'cover' ? 'cover-letter-draft.pdf' : 'resume-draft.pdf',
              mimeType: 'application/pdf',
              sha256: kind === 'cover' ? job.artifacts?.coverPdfHash : job.artifacts?.pdfHash,
            };
        res.writeHead(200, {
          'Content-Type': file.mimeType,
          'Content-Disposition': `attachment; filename="${file.filename}"`,
          'X-Plainhand-Sha256': file.sha256 || '',
        });
        res.end(file.bytes);
        return;
      }

      // ── Discovery Boards ──────────────────────────────────────────────────
      if (url.pathname === '/api/discovery/boards' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { result } = await workspace.mutate(s => {
          const board = { id: newId('brd'), name: String(body.name || 'Company').trim(), url: normalizeUrl(body.url), seenPostingKeys: [], gonePostingKeys: [], lastCheckedAt: null, lastObservedComplete: false };
          s.boardSources.push(board);
          return board;
        });
        return sendJson(res, 200, { ok: true, board: result });
      }

      if (url.pathname === '/api/discovery/scan' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const state = await workspace.load();
        const board = state.boardSources.find(b => b.id === body.boardId);
        if (!board) return sendJson(res, 404, { error: 'Board not found.' });
        const scan = await scanBoardSource({ source: board, titleFilter: body.titleFilter || '', locationFilter: body.locationFilter || '', limit: body.limit || 200, fetcher: fetchImpl });
        const { result } = await workspace.mutate(s => {
          const target = s.boardSources.find(b => b.id === body.boardId);
          const lifecycle = reconcileBoardLifecycle(target, scan);
          let addedCount = 0;
          for (const item of scan.jobs) {
            if (!s.jobs.some(j => j.postingKey === item.postingKey)) {
              s.jobs.push({
                id: newId('job'),
                postingKey: item.postingKey,
                company: item.company,
                title: item.title,
                location: item.location,
                url: item.url,
                description: item.description || '',
                status: 'Inbox',
                sourceBoard: target.name,
                createdAt: now(),
                capturedFormFields: [],
                formAnswers: [],
              });
              addedCount++;
            }
          }
          return { scan, lifecycle, addedCount };
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      // ── Workspace Export / Import ─────────────────────────────────────────
      if (url.pathname === '/api/workspace/export' && req.method === 'GET') {
        return sendJson(res, 200, await workspace.exportBundle());
      }
      if (url.pathname === '/api/workspace/import' && req.method === 'POST') {
        const bundle = await readJsonBody(req, 20 * 1024 * 1024);
        await workspace.importBundle(bundle);
        return sendJson(res, 200, { ok: true });
      }

      sendJson(res, 404, { error: 'Endpoint not found.' });
    } catch (err) {
      sendJson(res, err?.status || 500, { error: err?.message || 'Internal server error.' });
    }
  });

  async function listen(port = 3210) {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        const addr = server.address();
        resolve({ port: addr.port, url: `http://127.0.0.1:${addr.port}`, sessionToken });
      });
    });
  }

  async function close() {
    chatgptOAuth.stopPending();
    for (const res of sseClients) try { res.end(); } catch {}
    sseClients.clear();
    const done = new Promise(resolve => server.close(() => resolve()));
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await done;
  }

  return { server, listen, close, workspace, secrets: secretStore, sessionToken, extension, ai, approveJob };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3210);
  const app = createPlainhandServer();
  const info = await app.listen(port);
  console.log(`Plainhand Studio v2 running at ${info.url}`);
}
