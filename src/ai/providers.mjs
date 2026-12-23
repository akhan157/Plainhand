import { spawn } from 'node:child_process';
import { SYSTEM_PREAMBLE } from './prompts.mjs';
import { CHATGPT_RESPONSES_URL } from './chatgpt-oauth.mjs';

export const PROVIDER_CATALOG = [
  { id: 'chatgpt', name: 'ChatGPT', mode: 'oauth', tier: 'primary', description: 'Sign in with your ChatGPT Plus or Pro account (zero CLI).' },
  { id: 'anthropic-api', name: 'Claude (API Key)', mode: 'api-key', secretKey: 'apikey:anthropic', defaultModel: 'claude-sonnet-4-5', tier: 'primary', description: 'Direct Anthropic Messages API stored in OS Keychain.' },
  { id: 'openai-api', name: 'OpenAI (API Key)', mode: 'api-key', secretKey: 'apikey:openai', defaultModel: 'gpt-4.1', tier: 'primary', description: 'Direct OpenAI API stored in OS Keychain.' },
  { id: 'gemini-api', name: 'Gemini (API Key)', mode: 'api-key', secretKey: 'apikey:gemini', defaultModel: 'gemini-2.5-flash', tier: 'primary', description: 'Direct Google Gemini API stored in OS Keychain.' },
  { id: 'claude-cli', name: 'Claude Subscription (Managed)', mode: 'managed-cli', command: 'claude', tier: 'fallback', description: 'Optional hidden managed Claude CLI fallback for Pro/Max subscriptions.' },
  { id: 'codex-cli', name: 'Codex Subscription (Managed)', mode: 'managed-cli', command: 'codex', tier: 'fallback', description: 'Optional hidden managed Codex CLI fallback.' },
];

export function parseJsonReply(rawText) {
  const trimmed = String(rawText ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(trimmed); } catch {}
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(trimmed.slice(start, end + 1)); } catch {}
  }
  throw new Error('The AI response was not valid JSON. Please try again.');
}

function runCli(command, args, input, { timeout = 120_000, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`${command} timed out.`)); }, timeout);
    const onAbort = () => { child.kill('SIGTERM'); reject(new Error('Task canceled.')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', d => { stdout += String(d); });
    child.stderr.on('data', d => { stderr += String(d); });
    child.on('error', err => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(err); });
    child.on('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (code !== 0) reject(new Error(stderr.trim() || `${command} exited with code ${code}.`));
      else resolve(stdout);
    });
    child.stdin.end(input);
  });
}

/**
 * Zero-CLI-first AI router:
 * 1. Sign in with ChatGPT (OAuth + Responses API)
 * 2. Direct API keys encrypted in OS Keychain / SecretStore (Anthropic, OpenAI, Gemini)
 * 3. Optional hidden managed CLI fallback (Claude/Codex)
 */
export function createAiRouter({ secrets, chatgptOAuth = null, fetchImpl = globalThis.fetch, cliRunner = runCli, customAdapter = null } = {}) {
  async function listStatus(state) {
    const cg = chatgptOAuth ? await chatgptOAuth.status() : { connected: false, email: null };
    const results = [];
    for (const p of PROVIDER_CATALOG) {
      if (p.id === 'chatgpt') {
        results.push({ ...p, configured: cg.connected, detail: cg.email ? `Signed in as ${cg.email}` : 'Not signed in', active: state?.settings?.provider === p.id });
      } else if (p.mode === 'api-key') {
        const hasKey = await secrets.has(p.secretKey);
        results.push({ ...p, configured: hasKey, model: state?.settings?.models?.[p.id] || p.defaultModel, detail: hasKey ? `Key saved in ${secrets.backendLabel()}` : 'No key saved', active: state?.settings?.provider === p.id });
      } else {
        results.push({ ...p, configured: false, detail: 'Optional managed connector', active: state?.settings?.provider === p.id });
      }
    }
    return results;
  }

  async function call({ providerId, instruction, payload, model = null, timeout = 120_000, signal = null }) {
    if (typeof customAdapter === 'function') {
      return customAdapter({ providerId, instruction, payload, model });
    }
    const spec = PROVIDER_CATALOG.find(p => p.id === providerId);
    if (!spec) throw new Error('Connect an AI provider in Settings first.');

    const prompt = `TASK:\n${instruction}\n\nINPUT:\n${JSON.stringify(payload)}`;
    const abort = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);

    if (spec.id === 'chatgpt') {
      if (!chatgptOAuth) throw new Error('Sign in with ChatGPT is not configured.');
      const token = await chatgptOAuth.getAccessToken();
      const res = await fetchImpl(CHATGPT_RESPONSES_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ model: model || 'gpt-5', instructions: SYSTEM_PREAMBLE, input: prompt }),
        signal: abort,
      });
      if (!res.ok) throw new Error(`ChatGPT returned HTTP ${res.status}.`);
      const body = await res.json();
      const text = body.output_text || body.output?.[0]?.content?.[0]?.text || JSON.stringify(body);
      return parseJsonReply(text);
    }

    if (spec.id === 'anthropic-api') {
      const apiKey = await secrets.get(spec.secretKey);
      if (!apiKey) throw new Error('Add your Anthropic API key in Settings.');
      const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: model || spec.defaultModel, max_tokens: 4096, system: SYSTEM_PREAMBLE, messages: [{ role: 'user', content: prompt }] }),
        signal: abort,
      });
      if (!res.ok) throw new Error(`Anthropic API returned HTTP ${res.status}.`);
      const body = await res.json();
      const text = (body.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
      return parseJsonReply(text);
    }

    if (spec.id === 'openai-api') {
      const apiKey = await secrets.get(spec.secretKey);
      if (!apiKey) throw new Error('Add your OpenAI API key in Settings.');
      const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: model || spec.defaultModel,
          response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: SYSTEM_PREAMBLE }, { role: 'user', content: prompt }],
        }),
        signal: abort,
      });
      if (!res.ok) throw new Error(`OpenAI API returned HTTP ${res.status}.`);
      const body = await res.json();
      return parseJsonReply(body.choices?.[0]?.message?.content || '');
    }

    if (spec.id === 'gemini-api') {
      const apiKey = await secrets.get(spec.secretKey);
      if (!apiKey) throw new Error('Add your Gemini API key in Settings.');
      const chosen = model || spec.defaultModel;
      const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chosen)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PREAMBLE }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
        signal: abort,
      });
      if (!res.ok) throw new Error(`Gemini API returned HTTP ${res.status}.`);
      const body = await res.json();
      const text = body.candidates?.[0]?.content?.parts?.map(p => p.text).join('\n') || '';
      return parseJsonReply(text);
    }

    if (spec.id === 'claude-cli') {
      const out = await cliRunner('claude', ['-p', '--output-format', 'json', '--tools', '', '--no-session-persistence', '--system-prompt', SYSTEM_PREAMBLE], prompt, { timeout, signal });
      const env = parseJsonReply(out);
      return typeof env.result === 'string' ? parseJsonReply(env.result) : env;
    }

    if (spec.id === 'codex-cli') {
      const out = await cliRunner('codex', ['exec', '--skip-git-repo-check', '--ephemeral', '-'], `${SYSTEM_PREAMBLE}\n\n${prompt}`, { timeout, signal });
      return parseJsonReply(out);
    }

    throw new Error(`Unsupported provider: ${providerId}`);
  }

  return { listStatus, call };
}
