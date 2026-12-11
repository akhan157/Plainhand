// Optional direct HTTPS API providers (Anthropic, OpenAI, Gemini) alongside Plainhand's
// subscription CLI connectors. Zero extra npm dependencies: uses Node 22 built-in fetch.
//
// Activated only when the user sets an API key in their environment (ANTHROPIC_API_KEY,
// OPENAI_API_KEY, or GEMINI_API_KEY). API keys are sent only in request headers — never
// in URLs, error messages, or usage receipts.
const SAFE_MODEL = /^[A-Za-z0-9._:-]{1,80}$/;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export const DIRECT_API_PROVIDERS = [
  {
    id: 'anthropic-api',
    name: 'Claude (API key)',
    engine: 'Anthropic Messages API',
    envKey: 'ANTHROPIC_API_KEY',
    modelEnv: 'PLAINHAND_ANTHROPIC_MODEL',
    defaultModel: 'claude-sonnet-4-5',
    command: null,
    bin: null,
    package: null,
    login: null,
    install: null,
    docs: 'https://docs.anthropic.com/en/api/messages',
    description: 'Call Anthropic directly with your ANTHROPIC_API_KEY (no CLI subprocess).',
    directApi: true,
  },
  {
    id: 'openai-api',
    name: 'OpenAI (API key)',
    engine: 'OpenAI Chat Completions API',
    envKey: 'OPENAI_API_KEY',
    modelEnv: 'PLAINHAND_OPENAI_MODEL',
    defaultModel: 'gpt-4.1',
    command: null,
    bin: null,
    package: null,
    login: null,
    install: null,
    docs: 'https://platform.openai.com/docs/api-reference/chat',
    description: 'Call OpenAI directly with your OPENAI_API_KEY (no CLI subprocess).',
    directApi: true,
  },
  {
    id: 'gemini-api',
    name: 'Gemini (API key)',
    engine: 'Google Gemini API',
    envKey: 'GEMINI_API_KEY',
    modelEnv: 'PLAINHAND_GEMINI_MODEL',
    defaultModel: 'gemini-2.5-flash',
    command: null,
    bin: null,
    package: null,
    login: null,
    install: null,
    docs: 'https://ai.google.dev/api/generate-content',
    description: 'Call Google Gemini directly with your GEMINI_API_KEY (no CLI subprocess).',
    directApi: true,
  },
];

export function configuredDirectProviders(env = process.env) {
  return DIRECT_API_PROVIDERS
    .filter(p => typeof env?.[p.envKey] === 'string' && env[p.envKey].trim().length > 0)
    .map(p => ({ ...p, installed: true, installable: false, auth: 'signed-in' }));
}

function resolveModel(provider, env) {
  const configured = String(env?.[provider.modelEnv] || '').trim();
  return SAFE_MODEL.test(configured) ? configured : provider.defaultModel;
}

function classifyHttpError(provider, status) {
  if (status === 401 || status === 403) return new Error(`${provider.name} rejected your ${provider.envKey}. Check that the key is valid and active.`);
  if (status === 429) return new Error(`${provider.name} rate limit or quota was reached. Wait a moment and try again.`);
  if (status >= 500) return new Error(`${provider.name} is temporarily unavailable (HTTP ${status}). Wait a moment and try again.`);
  return new Error(`${provider.name} returned HTTP ${status}. Try again.`);
}

export async function executeDirectApi(provider, { system, prompt, env = process.env, signal, timeout = 180000, fetchImpl = fetch, onUsage, parseJson }) {
  const apiKey = String(env?.[provider.envKey] || '').trim();
  if (!apiKey) throw new Error(`Set ${provider.envKey} in your environment to use ${provider.name}.`);

  const model = resolveModel(provider, env);
  const timeoutSignal = AbortSignal.timeout(timeout);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  let url;
  let headers;
  let body;

  if (provider.id === 'anthropic-api') {
    const base = String(env?.PLAINHAND_ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
    url = `${base}/v1/messages`;
    headers = { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
    body = { model, max_tokens: 8192, system, messages: [{ role: 'user', content: prompt }] };
  } else if (provider.id === 'openai-api') {
    const base = String(env?.PLAINHAND_OPENAI_BASE_URL || 'https://api.openai.com').replace(/\/$/, '');
    url = `${base}/v1/chat/completions`;
    headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };
    body = { model, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] };
  } else if (provider.id === 'gemini-api') {
    const base = String(env?.PLAINHAND_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
    url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    headers = { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey };
    body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json' },
    };
  } else {
    throw new Error(`Unsupported direct API provider: ${provider.id}`);
  }

  let res;
  try {
    res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: combinedSignal });
  } catch (error) {
    if (signal?.aborted) throw new Error('Task canceled.');
    if (error?.name === 'TimeoutError') throw new Error(`${provider.name} timed out after ${Math.round(timeout / 1000)}s. Try again.`);
    throw new Error(`Could not reach ${provider.name}. Check your internet connection and try again.`);
  }

  if (!res.ok) throw classifyHttpError(provider, res.status);

  const payload = await res.json();
  let text = '';
  const usage = {
    inputTokens: null,
    uncachedInputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
    reportedUsd: null,
    models: [model],
  };

  if (provider.id === 'anthropic-api') {
    text = (payload?.content || []).filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');
    const u = payload?.usage || {};
    usage.inputTokens = count(u.input_tokens);
    usage.uncachedInputTokens = usage.inputTokens;
    usage.outputTokens = count(u.output_tokens);
    usage.cacheReadTokens = count(u.cache_read_input_tokens);
    usage.cacheWriteTokens = count(u.cache_creation_input_tokens);
    if (typeof payload?.model === 'string' && payload.model) usage.models = [payload.model];
  } else if (provider.id === 'openai-api') {
    text = String(payload?.choices?.[0]?.message?.content || '');
    const u = payload?.usage || {};
    usage.inputTokens = count(u.prompt_tokens);
    usage.outputTokens = count(u.completion_tokens);
    usage.cacheReadTokens = count(u.prompt_tokens_details?.cached_tokens);
    usage.reasoningTokens = count(u.completion_tokens_details?.reasoning_tokens);
    if (typeof payload?.model === 'string' && payload.model) usage.models = [payload.model];
  } else if (provider.id === 'gemini-api') {
    text = (payload?.candidates?.[0]?.content?.parts || []).map(p => (typeof p?.text === 'string' ? p.text : '')).join('\n');
    const u = payload?.usageMetadata || {};
    usage.inputTokens = count(u.promptTokenCount);
    usage.outputTokens = count(u.candidatesTokenCount);
    usage.cacheReadTokens = count(u.cachedContentTokenCount);
    usage.reasoningTokens = count(u.thoughtsTokenCount);
  }

  try { await onUsage?.(usage); } catch { /* metering never replaces the outcome */ }
  return parseJson(text, provider.name);
}
