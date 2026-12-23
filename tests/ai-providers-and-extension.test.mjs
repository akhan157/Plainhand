import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { SecretStore } from '../src/core/secrets.mjs';
import { createAiRouter } from '../src/ai/providers.mjs';
import { createPlainhandServer } from '../src/server.mjs';
import { isSensitiveLabel } from '../src/core/form-plan.mjs';

const sha256b64 = v => createHash('sha256').update(String(v)).digest('base64url');

test('SecretStore encrypts API keys at rest and AI router calls direct HTTPS providers cleanly', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-secrets-'));
  try {
    const secrets = new SecretStore({ dataDir: dir });
    await secrets.set('apikey:anthropic', 'sk-ant-test-123456');
    assert.equal(await secrets.get('apikey:anthropic'), 'sk-ant-test-123456');
    assert.deepEqual(await secrets.listKeys(), ['apikey:anthropic']);

    // Verify encrypted on disk (plaintext key never appears in file)
    const rawDisk = await import('node:fs/promises').then(fs => fs.readFile(secrets.filePath, 'utf8'));
    assert.equal(rawDisk.includes('sk-ant-test-123456'), false);

    // Direct Anthropic API call via fetch mock (zero CLI!)
    let calledUrl = '';
    const ai = createAiRouter({
      secrets,
      fetchImpl: async (url, init) => {
        calledUrl = url;
        assert.equal(init.headers['x-api-key'], 'sk-ant-test-123456');
        return {
          ok: true,
          status: 200,
          json: async () => ({ content: [{ type: 'text', text: '{"ok":true,"answer":42}' }] }),
        };
      },
    });
    const res = await ai.call({ providerId: 'anthropic-api', instruction: 'Return JSON', payload: { a: 1 } });
    assert.equal(calledUrl, 'https://api.anthropic.com/v1/messages');
    assert.deepEqual(res, { ok: true, answer: 42 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('E2E server + extension: PKCE pairing, form capture, DUAL-HASH verification (cover tamper blocked!), and live contact staleness', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-e2e-'));
  const app = createPlainhandServer({ dataDir: dir });
  const { url, sessionToken } = await app.listen(0);
  const uiHeaders = { 'Content-Type': 'application/json', 'X-Plainhand-Token': sessionToken };
  const extOrigin = 'chrome-extension://kafecnhjgmknlkcjebangjmbldhokpab';

  try {
    // 1. Profile + Resume facts + Job
    await fetch(`${url}/api/profile`, {
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({ profile: { name: 'Morgan Diaz', email: 'morgan@example.com', phone: '555-100-2000', location: 'Boston, MA' } }),
    });
    await fetch(`${url}/api/sources/import`, {
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({ label: 'CV', text: 'EXPERIENCE\nEngineer | Acme | 2024 - 2025\n- Built CNC hydraulic test stand rated to 500 psi.' }),
    });
    const jobRes = await (await fetch(`${url}/api/jobs`, {
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({ company: 'Acme', title: 'Test Engineer', url: 'https://boards.greenhouse.io/acme/jobs/98765', description: 'Must build CNC hydraulic test stands.' }),
    })).json();
    const jobId = jobRes.job.id;

    // 2. PKCE Extension Pairing
    const verifier = 'test-verifier-secret-value-123456';
    const challenge = sha256b64(verifier);
    const startPair = await (await fetch(`${url}/api/extension/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: extOrigin },
      body: JSON.stringify({ challenge }),
    })).json();
    assert.ok(startPair.requestId);
    assert.ok(startPair.connectUrl.startsWith('/'));

    // Before approval -> 202 waiting
    const waiting = await fetch(`${url}/api/extension/pair/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: extOrigin },
      body: JSON.stringify({ requestId: startPair.requestId, verifier }),
    });
    assert.equal(waiting.status, 202);

    // Desktop approves pairing
    await fetch(`${url}/api/extension-pairing/approve`, {
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({ requestId: startPair.requestId }),
    });

    // Claim succeeds with bearer token
    const claimed = await (await fetch(`${url}/api/extension/pair/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: extOrigin },
      body: JSON.stringify({ requestId: startPair.requestId, verifier }),
    })).json();
    assert.ok(claimed.token);
    const extHeaders = { 'Content-Type': 'application/json', Origin: extOrigin, Authorization: `Bearer ${claimed.token}` };

    // 3. Health check returns app === 'plainhand' & connected === true
    const health = await (await fetch(`${url}/api/extension/health`, { headers: extHeaders })).json();
    assert.equal(health.app, 'plainhand');
    assert.equal(health.connected, true);

    // 4. Pre-approval form field capture from extension
    const capRes = await (await fetch(`${url}/api/extension/capture-fields`, {
      method: 'POST',
      headers: extHeaders,
      body: JSON.stringify({
        jobId,
        fields: [
          { key: 'email', label: 'Email', type: 'email' },
          { key: 'salary', label: 'Expected salary', type: 'text' },
          { key: 'resume', label: 'Resume', type: 'file' },
          { key: 'cover', label: 'Cover Letter', type: 'file' },
        ],
      }),
    })).json();
    assert.equal(capRes.capturedCount, 4);

    // 5. Evaluate, override if needed, prepare, and approve
    await fetch(`${url}/api/jobs/evaluate`, { method: 'POST', headers: uiHeaders, body: JSON.stringify({ jobId }) });
    await fetch(`${url}/api/jobs/override`, { method: 'POST', headers: uiHeaders, body: JSON.stringify({ jobId, reason: 'Offline local preview' }) });
    await fetch(`${url}/api/jobs/prepare`, { method: 'POST', headers: uiHeaders, body: JSON.stringify({ jobId }) });
    const approved = await (await fetch(`${url}/api/jobs/approve`, { method: 'POST', headers: uiHeaders, body: JSON.stringify({ jobId }) })).json();
    assert.ok(approved.job.approval.pdfHash);
    assert.ok(approved.job.approval.coverPdfHash);

    // 6. Plan verifies sensitive field is skipped & dual hashes attached
    const planRes = await (await fetch(`${url}/api/extension/plan`, {
      method: 'POST',
      headers: extHeaders,
      body: JSON.stringify({
        jobId,
        fields: [
          { key: 'email', label: 'Email', type: 'email' },
          { key: 'salary', label: 'Expected salary', type: 'text' },
          { key: 'resume', label: 'Resume', type: 'file' },
          { key: 'cover', label: 'Cover Letter', type: 'file' },
        ],
      }),
    })).json();
    assert.equal(planRes.plan.answers.email, 'morgan@example.com');
    assert.equal(planRes.plan.answers.salary, undefined);
    assert.equal(isSensitiveLabel('Expected salary'), true);
    assert.equal(planRes.plan.files.coverPdfHash, approved.job.approval.coverPdfHash);

    // 7. Serving approved cover letter works when intact
    const covOk = await fetch(`${url}/api/extension/file?jobId=${jobId}&kind=cover`, { headers: extHeaders });
    assert.equal(covOk.status, 200);

    // 8. CRITICAL DUAL-HASH TEST: Tampering cover-letter.pdf on disk MUST be rejected with 409!
    const coverDiskPath = app.workspace.resolveArtifact(approved.job.approval.coverPdfPath);
    await writeFile(coverDiskPath, Buffer.from('%PDF-1.4 TAMPERED COVER LETTER'));
    const covTampered = await fetch(`${url}/api/extension/file?jobId=${jobId}&kind=cover`, { headers: extHeaders });
    assert.equal(covTampered.status, 409);

    // 9. CRITICAL CONTACT-STALE TEST: Re-approve, then change phone number -> old PDF MUST be rejected (409)!
    await fetch(`${url}/api/jobs/approve`, { method: 'POST', headers: uiHeaders, body: JSON.stringify({ jobId }) });
    await fetch(`${url}/api/profile`, {
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({ profile: { phone: '555-999-0000' } }),
    });
    const staleRes = await fetch(`${url}/api/extension/file?jobId=${jobId}&kind=resume`, { headers: extHeaders });
    assert.equal(staleRes.status, 409);

    // Web-page origin MUST be rejected with 403
    const webBlocked = await fetch(`${url}/api/extension/health`, { headers: { Origin: 'https://evil.example.com' } });
    assert.equal(webBlocked.status, 403);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
