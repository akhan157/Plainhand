import test from 'node:test';
import assert from 'node:assert/strict';
import { executeAgent, providerById } from '../plainhand/agents.mjs';
import { configuredDirectProviders } from '../plainhand/direct-api.mjs';

test('configuredDirectProviders surfaces only providers whose API key env var is set', () => {
  assert.deepEqual(configuredDirectProviders({}), []);
  const active = configuredDirectProviders({ ANTHROPIC_API_KEY: 'sk-ant-test', GEMINI_API_KEY: 'AIza-test' });
  assert.deepEqual(active.map(p => p.id), ['anthropic-api', 'gemini-api']);
  assert.ok(active.every(p => p.installed && p.auth === 'signed-in'));
});

test('anthropic-api sends headers, parses JSON, and records token usage without leaking the key', async () => {
  const seen = [];
  let recordedUsage = null;
  const fetchImpl = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({
      model: 'claude-sonnet-4-5-20250929',
      content: [{ type: 'text', text: '{"score": 4.5, "recommendation": "Apply"}' }],
      usage: { input_tokens: 420, output_tokens: 95, cache_read_input_tokens: 10 },
    }), { status: 200 });
  };

  const result = await executeAgent('anthropic-api', 'Score fit.', { company: 'Northstar' }, {
    env: { ANTHROPIC_API_KEY: 'sk-ant-secret' },
    fetchImpl,
    onUsage: u => { recordedUsage = u; },
  });

  assert.deepEqual(result, { score: 4.5, recommendation: 'Apply' });
  assert.equal(seen[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen[0].headers['x-api-key'], 'sk-ant-secret');
  assert.equal(recordedUsage.inputTokens, 420);
  assert.equal(recordedUsage.outputTokens, 95);
  assert.deepEqual(recordedUsage.models, ['claude-sonnet-4-5-20250929']);
});

test('openai-api uses json_object format and records usage cleanly', async () => {
  const seen = [];
  let recordedUsage = null;
  const fetchImpl = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({
      model: 'gpt-4.1',
      choices: [{ message: { content: '{"passed": true, "issues": []}' } }],
      usage: { prompt_tokens: 300, completion_tokens: 40 },
    }), { status: 200 });
  };

  const result = await executeAgent('openai-api', 'Review packet.', { job: 'Eng' }, {
    env: { OPENAI_API_KEY: 'sk-openai-secret' },
    fetchImpl,
    onUsage: u => { recordedUsage = u; },
  });

  assert.deepEqual(result, { passed: true, issues: [] });
  assert.equal(seen[0].body.response_format.type, 'json_object');
  assert.equal(seen[0].headers.Authorization, 'Bearer sk-openai-secret');
  assert.equal(recordedUsage.inputTokens, 300);
  assert.equal(recordedUsage.outputTokens, 40);
});

test('gemini-api sends key in x-goog-api-key header (never query string) and classifies HTTP errors safely', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, headers: init.headers });
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: '{"summary": "Strong match"}' }] } }],
      usageMetadata: { promptTokenCount: 210, candidatesTokenCount: 55 },
    }), { status: 200 });
  };

  const result = await executeAgent('gemini-api', 'Summarize.', { role: 'MechE' }, {
    env: { GEMINI_API_KEY: 'AIza-secret-value' },
    fetchImpl,
  });

  assert.deepEqual(result, { summary: 'Strong match' });
  assert.ok(!seen[0].url.includes('AIza-secret-value'), 'API key must never appear in URL');
  assert.equal(seen[0].headers['x-goog-api-key'], 'AIza-secret-value');

  // 401 surfaces a plain-English message without leaking the secret
  await assert.rejects(
    executeAgent('gemini-api', 'Summarize.', {}, {
      env: { GEMINI_API_KEY: 'AIza-secret-value' },
      fetchImpl: async () => new Response('unauthorized', { status: 401 }),
    }),
    err => {
      assert.match(err.message, /rejected your GEMINI_API_KEY/);
      assert.ok(!err.message.includes('AIza-secret-value'));
      return true;
    },
  );
  assert.equal(providerById('anthropic-api').directApi, true);
});
