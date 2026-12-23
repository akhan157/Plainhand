import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { digest, newId, now, postingIdentity } from './core/ids.mjs';
import { contactHash } from './core/store.mjs';
import { buildFillPlan } from './core/form-plan.mjs';
import { recordSubmission } from './core/insights.mjs';

const EXTENSION_ORIGIN = /^(chrome-extension|moz-extension):\/\/([a-z0-9-]{1,64})$/i;
const sha256b64 = value => createHash('sha256').update(String(value)).digest('base64url');
const safeEqual = (a, b) => {
  const l = Buffer.from(String(a)), r = Buffer.from(String(b));
  return l.length === r.length && timingSafeEqual(l, r);
};

export function checkExtensionCaller(headers = {}) {
  const origin = headers.origin;
  if (origin) return EXTENSION_ORIGIN.test(origin) ? origin.toLowerCase() : false;
  const site = headers['sec-fetch-site'];
  if (site && site !== 'none') return false;
  return null;
}

/**
 * Verifies BOTH approved PDF hashes AND live contactHash before serving any document
 * to the browser extension or Manual Kit.
 */
export async function readVerifiedApprovedFile({ workspace, state, job, kind }) {
  if (!job?.approval) {
    throw Object.assign(new Error('Approve this application in Plainhand before uploading documents.'), { status: 409 });
  }
  const liveContact = contactHash(state.profile);
  if (job.approval.contactHash !== liveContact) {
    throw Object.assign(new Error('Your contact details (phone/email/name) changed since this PDF was approved. Re-render and re-approve in Studio first.'), { status: 409 });
  }
  if (job.document && job.approval.documentHash !== job.document.documentHash) {
    throw Object.assign(new Error('This document was edited after approval. Re-render and re-approve in Studio first.'), { status: 409 });
  }

  const isCover = kind === 'cover' || kind === 'cover-letter';
  const filePath = isCover ? job.approval.coverPdfPath : job.approval.resumePdfPath;
  const expectedHash = isCover ? job.approval.coverPdfHash : job.approval.pdfHash;
  if (!filePath || !expectedHash) {
    throw Object.assign(new Error(`Approved ${isCover ? 'cover letter' : 'resume'} PDF is missing.`), { status: 409 });
  }

  let bytes;
  try {
    bytes = await workspace.readArtifact(filePath);
  } catch {
    throw Object.assign(new Error(`Approved ${isCover ? 'cover letter' : 'resume'} PDF file was not found on disk.`), { status: 409 });
  }

  const actualHash = digest(bytes);
  if (actualHash !== expectedHash) {
    throw Object.assign(new Error(`Approved ${isCover ? 'cover letter' : 'resume'} PDF failed integrity verification (hash mismatch). Re-approve in Plainhand.`), { status: 409 });
  }

  return {
    bytes,
    sha256: actualHash,
    filename: isCover ? 'cover-letter.pdf' : 'resume.pdf',
    mimeType: 'application/pdf',
  };
}

/**
 * Local 127.0.0.1 Extension Bridge:
 * - PKCE S256 pairing with desktop user approval + revocation
 * - Durable postingIdentity matching
 * - Pre-approval real form-field capture (`POST /api/extension/capture-fields`)
 * - Dual-hash verified document delivery (`GET /api/extension/file?jobId=...&kind=resume|cover`)
 * - Never auto-submits; pauses on CAPTCHAs
 */
export function createExtensionBridge({ workspace, secrets, version = '2.0.0-neon' }) {
  const pending = new Map();
  const CLIENTS_KEY = 'extension:clients';

  async function loadClients() {
    const raw = await secrets.get(CLIENTS_KEY);
    if (!raw) return [];
    try { return JSON.parse(raw); } catch { return []; }
  }

  async function saveClients(clients) {
    await secrets.set(CLIENTS_KEY, JSON.stringify(clients));
  }

  async function authenticate(req) {
    const caller = checkExtensionCaller(req.headers);
    if (caller === false) return { error: 'Extension endpoints reject web-page origins.', status: 403 };
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token) return { error: 'Connect your browser extension to Plainhand first.', status: 401 };
    const hash = sha256b64(token);
    const clients = await loadClients();
    const client = clients.find(c => !c.revoked && safeEqual(c.tokenHash, hash) && (!caller || !c.origin || c.origin === caller));
    if (!client) return { error: 'This browser is not connected or was revoked. Connect again in Plainhand.', status: 401 };
    return { client, caller };
  }

  async function listClients() {
    const clients = await loadClients();
    return {
      clients: clients.filter(c => !c.revoked).map(({ id, label, origin, connectedAt }) => ({ id, label, origin, connectedAt })),
      pending: [...pending.values()].filter(p => !p.claimed && p.expiresAt > Date.now()).map(({ requestId, origin, createdAt, approved }) => ({ requestId, origin, createdAt, approved })),
    };
  }

  async function approvePairing(requestId) {
    const req = pending.get(requestId);
    if (!req || req.expiresAt <= Date.now()) throw new Error('Pairing request expired.');
    req.approved = true;
    return { requestId, approved: true };
  }

  async function denyPairing(requestId) {
    pending.delete(requestId);
    return { requestId, denied: true };
  }

  async function revokeClient(clientId) {
    const clients = await loadClients();
    for (const c of clients) if (c.id === clientId) c.revoked = true;
    await saveClients(clients);
    return { revoked: true };
  }

  function applyCors(req, res) {
    const caller = checkExtensionCaller(req.headers);
    if (typeof caller === 'string') {
      res.setHeader('Access-Control-Allow-Origin', caller);
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Vary', 'Origin');
    }
  }

  async function handle(req, res, url, readBody) {
    applyCors(req, res);
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }

    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };

    const caller = checkExtensionCaller(req.headers);
    if (caller === false) { json(403, { error: 'Forbidden origin.' }); return true; }

    if (url.pathname === '/api/extension/health' && req.method === 'GET') {
      const authCheck = req.headers.authorization ? await authenticate(req) : null;
      json(200, { ok: true, app: 'plainhand', version, connected: Boolean(authCheck && !authCheck.error) });
      return true;
    }

    if (url.pathname === '/api/extension/pair/start' && req.method === 'POST') {
      const body = await readBody();
      if (!body?.challenge || typeof body.challenge !== 'string') { json(400, { error: 'PKCE challenge required.' }); return true; }
      const requestId = newId('pair');
      pending.set(requestId, {
        requestId,
        challenge: body.challenge,
        origin: caller || null,
        approved: false,
        claimed: false,
        createdAt: now(),
        expiresAt: Date.now() + 10 * 60_000,
      });
      json(200, { requestId, connectUrl: `/#settings?pair=${encodeURIComponent(requestId)}`, expiresIn: 600 });
      return true;
    }

    if (url.pathname === '/api/extension/pair/claim' && req.method === 'POST') {
      const body = await readBody();
      const entry = pending.get(body?.requestId);
      if (!entry || entry.expiresAt <= Date.now()) { json(404, { error: 'Pairing request not found or expired.' }); return true; }
      if (!safeEqual(sha256b64(body?.verifier || ''), entry.challenge)) { json(403, { error: 'PKCE verifier mismatch.' }); return true; }
      if (!entry.approved) { json(202, { waiting: true }); return true; }
      entry.claimed = true;
      pending.delete(entry.requestId);
      const token = randomBytes(32).toString('base64url');
      const client = {
        id: newId('ext'),
        label: caller?.startsWith('moz-extension:') ? 'Firefox' : 'Chrome / Edge',
        origin: caller || entry.origin || null,
        tokenHash: sha256b64(token),
        connectedAt: now(),
        revoked: false,
      };
      const clients = await loadClients();
      clients.push(client);
      await saveClients(clients);
      json(200, { token, clientId: client.id });
      return true;
    }

    const auth = await authenticate(req);
    if (auth.error) { json(auth.status, { error: auth.error }); return true; }

    if (url.pathname === '/api/extension/disconnect' && req.method === 'POST') {
      await revokeClient(auth.client.id);
      json(200, { ok: true });
      return true;
    }

    if (url.pathname === '/api/extension/match' && req.method === 'POST') {
      const body = await readBody();
      const pageUrl = String(body?.url || '').trim();
      const key = postingIdentity(pageUrl);
      const state = await workspace.load();
      const matches = (state.jobs || []).filter(j => j.postingKey === key || j.url === pageUrl || j.applyUrl === pageUrl);
      if (matches.length !== 1) {
        json(200, { matched: false, count: matches.length, job: null });
        return true;
      }
      const job = matches[0];
      const approved = Boolean(job.approval && job.approval.contactHash === contactHash(state.profile));
      json(200, {
        matched: true,
        jobId: job.id,
        company: job.company,
        title: job.title,
        approved,
        hasCoverLetter: Boolean(job.approval?.coverPdfHash),
        job: {
          id: job.id,
          company: job.company,
          title: job.title,
          status: job.status,
          approved,
          hasCoverLetter: Boolean(job.approval?.coverPdfHash),
        },
      });
      return true;
    }

    if (url.pathname === '/api/extension/save-job' && req.method === 'POST') {
      const body = await readBody();
      const pageUrl = String(body?.url || '').trim();
      const company = String(body?.company || 'Employer').trim();
      const title = String(body?.title || 'Untitled Role').trim();
      const description = String(body?.description || '').trim();
      const postingKey = postingIdentity(pageUrl, company, title);
      const { result } = await workspace.mutate(state => {
        const existing = state.jobs.find(j => j.postingKey === postingKey);
        if (existing) {
          if (description && description.length > (existing.description || '').length) existing.description = description;
          return existing;
        }
        const created = {
          id: newId('job'),
          postingKey,
          company,
          title,
          location: String(body?.location || '').trim(),
          url: pageUrl,
          description,
          status: 'Inbox',
          sourceBoard: 'extension',
          createdAt: now(),
          capturedFormFields: [],
          formAnswers: [],
        };
        state.jobs.unshift(created);
        return created;
      });
      json(200, { saved: true, job: { id: result.id, company: result.company, title: result.title, postingKey: result.postingKey } });
      return true;
    }

    // Form-aware pre-approval: capture real employer fields BEFORE approval!
    if ((url.pathname === '/api/extension/capture-fields' || url.pathname === '/api/extension/questions') && req.method === 'POST') {
      const body = await readBody();
      const jobId = String(body?.jobId || '');
      const rawFields = Array.isArray(body?.fields) ? body.fields : Array.isArray(body?.questions) ? body.questions : [];
      const fields = rawFields.slice(0, 120);
      const { result } = await workspace.mutate(state => {
        const job = state.jobs.find(j => j.id === jobId);
        if (!job) throw Object.assign(new Error('Job not found.'), { status: 404 });
        job.capturedFormFields = fields.map(f => ({
          key: String(f.key || f.id || ''),
          label: String(f.label || '').slice(0, 300),
          type: String(f.type || 'text'),
          required: Boolean(f.required),
          options: Array.isArray(f.options) ? f.options.slice(0, 80) : undefined,
          sectionContext: f.sectionContext || null,
        })).filter(f => f.key);
        job.capturedFormAt = now();
        return { count: job.capturedFormFields.length };
      });
      json(200, { ok: true, capturedCount: result.count });
      return true;
    }

    if (url.pathname === '/api/extension/plan' && req.method === 'POST') {
      const body = await readBody();
      const state = await workspace.load();
      const job = state.jobs.find(j => j.id === body?.jobId);
      if (!job) { json(404, { error: 'Job not found.' }); return true; }
      // Verify BOTH approved files before issuing a fill plan!
      try {
        await readVerifiedApprovedFile({ workspace, state, job, kind: 'resume' });
        await readVerifiedApprovedFile({ workspace, state, job, kind: 'cover' });
      } catch (err) {
        json(err.status || 409, { error: err.message });
        return true;
      }
      const plan = buildFillPlan({
        job,
        profile: state.profile,
        fields: Array.isArray(body?.fields) ? body.fields : [],
        answerBank: state.answerBank || [],
      });
      json(200, { ok: true, plan });
      return true;
    }

    if (url.pathname === '/api/extension/file' && req.method === 'GET') {
      const jobId = url.searchParams.get('jobId') || '';
      const kind = url.searchParams.get('kind') || 'resume';
      const state = await workspace.load();
      const job = state.jobs.find(j => j.id === jobId);
      if (!job) { json(404, { error: 'Job not found.' }); return true; }
      try {
        const file = await readVerifiedApprovedFile({ workspace, state, job, kind });
        res.writeHead(200, {
          'Content-Type': file.mimeType,
          'Content-Disposition': `attachment; filename="${file.filename}"`,
          'X-Plainhand-Sha256': file.sha256,
          'Cache-Control': 'no-store',
        });
        res.end(file.bytes);
      } catch (err) {
        json(err.status || 409, { error: err.message });
      }
      return true;
    }

    if (url.pathname === '/api/extension/submitted' && req.method === 'POST') {
      const body = await readBody();
      const { result } = await workspace.mutate(state => {
        const job = state.jobs.find(j => j.id === body?.jobId);
        if (!job) throw Object.assign(new Error('Job not found.'), { status: 404 });
        return recordSubmission(state, job, { source: 'extension-confirmed' });
      });
      json(200, { ok: true, submission: result });
      return true;
    }

    return false;
  }

  return { handle, listClients, approvePairing, denyPairing, revokeClient };
}
