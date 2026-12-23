import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPlainhandServer } from '../src/server.mjs';

test('Studio HTTP endpoints serve Desktop UI assets and execute live-page edits, fit-to-page, preview HTML, and PDF download', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-studio-http-'));
  const app = createPlainhandServer({ dataDir: dir });
  const { url, sessionToken } = await app.listen(0);
  const headers = { 'Content-Type': 'application/json', 'X-Plainhand-Token': sessionToken };

  try {
    // Static Studio UI loads cleanly with session cookie
    const indexRes = await fetch(`${url}/`);
    assert.equal(indexRes.status, 200);
    assert.match(await indexRes.text(), /Plainhand Studio/);
    assert.match(indexRes.headers.get('set-cookie') || '', /plainhand_session=/);

    const studioAsset = await fetch(`${url}/studio.mjs`);
    assert.equal(studioAsset.status, 200);
    assert.match(await studioAsset.text(), /export function StudioView/);

    // Unauthenticated API access is blocked
    const unauth = await fetch(`${url}/api/state`);
    assert.equal(unauth.status, 401);

    // Full flow: profile -> import -> job -> evaluate -> override -> prepare -> live edit -> fit -> preview -> download
    await fetch(`${url}/api/profile`, { method: 'POST', headers, body: JSON.stringify({ profile: { name: 'Riley Park', email: 'riley@example.com', phone: '555-321-0987' } }) });
    await fetch(`${url}/api/sources/import`, { method: 'POST', headers, body: JSON.stringify({ label: 'CV', text: 'EXPERIENCE\nEngineer | Nova | 2024-2025\n- Built thermal validation rig cutting test time by 22%.' }) });
    const job = (await (await fetch(`${url}/api/jobs`, { method: 'POST', headers, body: JSON.stringify({ company: 'Nova', title: 'Thermal Engineer', url: 'https://boards.greenhouse.io/nova/jobs/444', description: 'Thermal validation rig design.' }) })).json()).job;

    await fetch(`${url}/api/jobs/evaluate`, { method: 'POST', headers, body: JSON.stringify({ jobId: job.id }) });
    await fetch(`${url}/api/jobs/override`, { method: 'POST', headers, body: JSON.stringify({ jobId: job.id, reason: 'Testing Studio' }) });
    const prep = await (await fetch(`${url}/api/jobs/prepare`, { method: 'POST', headers, body: JSON.stringify({ jobId: job.id }) })).json();
    const bulletId = prep.job.document.resume.sections[0].items[0].bullets[0].id;

    // Live inline edit via /api/studio/edit
    const editRes = await (await fetch(`${url}/api/studio/edit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jobId: job.id, op: 'edit-bullet', bulletId, text: 'Built thermal validation rig cutting test time by 22% for flight units.' }),
    })).json();
    assert.equal(editRes.ok, true);
    assert.equal(editRes.document.resume.sections[0].items[0].bullets[0].provenance, 'edited');

    // Fit to 1 page
    const fitRes = await (await fetch(`${url}/api/studio/edit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jobId: job.id, op: 'fit-to-page', targetPages: 1 }),
    })).json();
    assert.equal(fitRes.pageEstimate.fits, true);

    // Preview HTML & render/download PDF
    const previewHtml = await (await fetch(`${url}/api/studio/preview-html?jobId=${job.id}&kind=resume`, { headers })).text();
    assert.match(previewHtml, /Riley Park/);
    assert.match(previewHtml, /flight units/);

    await fetch(`${url}/api/studio/render-pdf`, { method: 'POST', headers, body: JSON.stringify({ jobId: job.id }) });
    const pdfRes = await fetch(`${url}/api/studio/download-pdf?jobId=${job.id}&kind=resume`, { headers });
    assert.equal(pdfRes.status, 200);
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBuf.toString('latin1').startsWith('%PDF-1.4'));
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
