import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createConnectors, antigravityArgs, parseAntigravityStream } from '../core/ai/connectors.mjs';
import { createGateway } from '../core/ai/gateway.mjs';
import { createSecretStore } from '../core/ai/secrets.mjs';
import { MemoryStorage } from '../core/storage.mjs';
import { Workspace } from '../core/workspace.mjs';
import { createPairing } from '../core/server/pairing.mjs';
import { createServer } from '../core/server/http.mjs';
import { createService } from '../core/service.mjs';

test('Antigravity connector auto-detects agy, sends stream-json prompt, and parses NDJSON result through gateway', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-agy-'));
  try {
    const storage = new MemoryStorage();
    const workspace = await new Workspace(storage).open();
    const secrets = createSecretStore({ storage });
    let captured = null;
    const connectors = createConnectors({
      root: path.join(dir, 'connectors'),
      run: async (file, args, opts) => {
        if (args[0] === '--help') return { stdout: 'Antigravity CLI', stderr: '' };
        captured = { file, args, input: opts.input };
        const ndjson = [
          JSON.stringify({ event: 'progress', text: 'thinking' }),
          JSON.stringify({ event: 'result', result: { result: '{"ok":true,"source":"agy"}', model: 'gemini-4-neon' } }),
        ].join('\n');
        return { stdout: ndjson, stderr: '' };
      },
    });

    assert.equal(connectors.has('antigravity'), true);
    const st = await connectors.status('antigravity');
    assert.equal(st.state, 'ready');
    assert.equal(st.systemOnly, true);
    assert.deepEqual(antigravityArgs().slice(0, 4), ['--input-format', 'stream-json', '--output-format', 'stream-json']);

    const gateway = createGateway({ workspace, secrets, connectors });
    await workspace.update(s => { s.settings.ai.provider = 'antigravity'; });
    const reply = await gateway.ask('connection-check', 'Reply with {"ok":true}', {});
    assert.deepEqual(reply, { ok: true, source: 'agy' });
    assert.ok(captured.file.startsWith('agy'));
    assert.equal(JSON.parse(captured.input.trim()).event, 'user');

    // Disconnecting antigravity never deletes a system binary
    await connectors.remove('antigravity');
    assert.equal((await connectors.status('antigravity')).state, 'ready');
    assert.equal(parseAntigravityStream('{"event":"result","result":"plain"}').text, 'plain');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Extension 1.4.3 compatibility: pair/start returns connectUrl, /extension-connect loads cleanly, and /api/extension/questions maps into capture', async () => {
  const storage = new MemoryStorage();
  const workspace = await new Workspace(storage).open();
  const secrets = createSecretStore({ storage });
  const pairing = createPairing({ workspace });
  const service = createService({
    workspace,
    storage,
    render: async () => Buffer.from('%PDF-1.4\n'),
    gateway: createGateway({ workspace, secrets }),
    secrets,
    pairing,
  });
  const server = createServer({ service, workspace, storage, pairing, appRoot: path.resolve('app'), version: '2.0.0' });
  const { origin } = await server.listen([0]);
  const extOrigin = 'chrome-extension://kafecnhjgmknlkcjebangjmbldhokpab';

  try {
    const verifier = 'v'.repeat(43);
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    // 1. pair/start includes connectUrl for 1.4.3 alongside 2.0.0 code
    const startRes = await (await fetch(`${origin}/api/extension/pair/start`, {
      method: 'POST',
      headers: { Origin: extOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge }),
    })).json();
    assert.ok(startRes.requestId);
    assert.ok(startRes.code);
    assert.equal(startRes.connectUrl, '/extension-connect');

    // 2. /extension-connect serves safe informational page without requiring Desktop session header
    const pageRes = await fetch(`${origin}${startRes.connectUrl}`);
    assert.equal(pageRes.status, 200);
    assert.match(await pageRes.text(), /Approve in the Plainhand desktop app/);

    // 3. Approve & claim pairing token
    pairing.decide(startRes.requestId, true);
    const claim = await (await fetch(`${origin}/api/extension/pair/claim`, {
      method: 'POST',
      headers: { Origin: extOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: startRes.requestId, verifier }),
    })).json();
    assert.ok(claim.token);
    const authHeaders = { Origin: extOrigin, Authorization: `Bearer ${claim.token}`, 'Content-Type': 'application/json' };

    // 4. Save job & post legacy 1.4.3 /api/extension/questions payload
    const saved = await (await fetch(`${origin}/api/extension/save-job`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ company: 'Acme', title: 'Test Engineer', url: 'https://boards.greenhouse.io/acme/jobs/12345', description: 'Build pressure test rigs.' }),
    })).json();
    const match = await (await fetch(`${origin}/api/extension/match`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ url: 'https://boards.greenhouse.io/acme/jobs/12345' }),
    })).json();
    assert.equal(match.matched, true);
    assert.equal(match.approved, false);

    const qRes = await (await fetch(`${origin}/api/extension/questions`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        jobId: saved.jobId,
        url: 'https://boards.greenhouse.io/acme/jobs/12345',
        questions: ['Describe a pressure test rig you built.'],
      }),
    })).json();
    assert.equal(qRes.questions, 1);
    assert.equal(qRes.open, 1);
  } finally {
    await server.close();
  }
});
