// Anthropic, OpenAI and Gemini with the candidate's own API key. Plain HTTPS requests, so
// the app ships no vendor SDKs. The key travels only in a header, to that provider only.
import { UserError } from '../workspace.mjs';
import { request, stopped } from './http.mjs';
import { sseEvents } from './chatgpt-agent.mjs';

const cut = name => new UserError(`${name} stopped before finishing. Try again.`, { status: 502, code: 'cut' });
const declined = name => new UserError(`${name} declined to answer this one. Try again, or use another AI in Settings.`, { status: 502, code: 'declined' });
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

export const ANTHROPIC_DEFAULT = 'claude-opus-5-6';
const anthropicHeaders = key => ({ 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21' });
const anthropic = {
  id: 'anthropic', name: 'Claude', company: 'Anthropic', keyHint: 'sk-ant-…', keyPage: 'https://platform.claude.com/settings/keys',
  note: 'Claude Opus 5.6 keeps requests for 30 days. If Claude declines a request, Anthropic may answer it with another Claude model.',
  async complete({ key, model = ANTHROPIC_DEFAULT, effort = 'medium', system, user, signal, fetchImpl }) {
    const older = /^claude-(?:haiku-4|sonnet-4-5|opus-4-5|sonnet-3|haiku-3|opus-3)/.test(model);
    const fallback = /^claude-(?:opus-5|sonnet-5|fable-5)/.test(model);
    const response = await request(this.name, fetchImpl, 'https://api.anthropic.com/v1/messages', {
      method: 'POST', signal,
      headers: { ...anthropicHeaders(key), ...(fallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}) },
      body: JSON.stringify({ model, max_tokens: older ? 16000 : 64000, stream: true, system, messages: [{ role: 'user', content: user }], ...(older ? {} : { output_config: { effort } }), ...(fallback ? { fallbacks: 'default' } : {}) }),
    });
    let text = '', stop = null, used = model;
    const usage = { input: null, output: null, cached: null };
    try {
      for await (const { event, data } of sseEvents(response.body, signal, signal)) {
        if (event === 'message_start') { used = data.message?.model || used; usage.input = data.message?.usage?.input_tokens ?? null; usage.cached = data.message?.usage?.cache_read_input_tokens ?? null; }
        else if (event === 'content_block_delta' && data.delta?.type === 'text_delta') text += data.delta.text;
        else if (event === 'message_delta') { stop = data.delta?.stop_reason ?? stop; usage.output = data.usage?.output_tokens ?? usage.output; }
        else if (event === 'error') throw data.error?.type === 'overloaded_error' ? new UserError('Claude is busy right now. Your work is saved. Try again in a few minutes.', { status: 502, code: 'busy' }) : cut(this.name);
      }
    } catch (error) { throw stopped(this.name, error, signal); }
    if (stop === 'refusal') throw declined(this.name);
    if (stop !== 'end_turn' && stop !== 'stop_sequence') throw cut(this.name);
    return { text, usage, model: used };
  },
  async models({ key, signal, fetchImpl }) {
    const body = await (await request(this.name, fetchImpl, 'https://api.anthropic.com/v1/models?limit=100', { headers: anthropicHeaders(key), signal, timeout: 20000 })).json();
    return (body.data || []).map(m => ({ id: m.id, name: m.display_name || m.id }));
  },
  choose: list => list.some(m => m.id === ANTHROPIC_DEFAULT) ? ANTHROPIC_DEFAULT : list.find(m => /opus/.test(m.id))?.id || list[0]?.id,
};

// The newest general model by version number, never a preview, dated or special-purpose one.
const newest = (list, rx) => list.map(m => ({ id: m.id, v: m.id.match(rx) })).filter(m => m.v).sort((a, b) => Number(b.v[1]) - Number(a.v[1]))[0]?.id;
const openai = {
  id: 'openai', name: 'OpenAI', company: 'OpenAI', keyHint: 'sk-…', keyPage: 'https://platform.openai.com/api-keys', note: '',
  async complete({ key, model, system, user, signal, fetchImpl }) {
    const body = await (await request(this.name, fetchImpl, 'https://api.openai.com/v1/chat/completions', {
      method: 'POST', signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], response_format: { type: 'json_object' }, store: false }),
    })).json();
    const choice = body.choices?.[0];
    if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') throw declined(this.name);
    if (!choice?.message?.content || choice.finish_reason === 'length') throw cut(this.name);
    return { text: choice.message.content, usage: { input: body.usage?.prompt_tokens ?? null, output: body.usage?.completion_tokens ?? null, cached: body.usage?.prompt_tokens_details?.cached_tokens ?? null }, model: body.model || model };
  },
  async models({ key, signal, fetchImpl }) {
    const body = await (await request(this.name, fetchImpl, 'https://api.openai.com/v1/models', { headers: { authorization: `Bearer ${key}` }, signal, timeout: 20000 })).json();
    return (body.data || []).filter(m => /^gpt-\d/.test(m.id) && !/audio|realtime|image|search|transcribe|tts|instruct|codex/.test(m.id)).map(m => ({ id: m.id, name: m.id })).sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }));
  },
  choose: list => newest(list, /^gpt-(\d+(?:\.\d+)?)$/) || list[0]?.id,
};
const gemini = {
  id: 'gemini', name: 'Gemini', company: 'Google', keyHint: 'AIza…', keyPage: 'https://aistudio.google.com/apikey', note: "On Gemini's free tier, Google may use what you send to improve its products.",
  async complete({ key, model, system, user, signal, fetchImpl }) {
    const body = await (await request(this.name, fetchImpl, `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { responseMimeType: 'application/json' } }),
    })).json();
    const candidate = body.candidates?.[0];
    if (body.promptFeedback?.blockReason || /SAFETY|RECITATION|BLOCKLIST|PROHIBITED/.test(candidate?.finishReason || '')) throw declined(this.name);
    const text = (candidate?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
    if (!text || candidate.finishReason === 'MAX_TOKENS') throw cut(this.name);
    return { text, usage: { input: body.usageMetadata?.promptTokenCount ?? null, output: body.usageMetadata?.candidatesTokenCount ?? null, cached: body.usageMetadata?.cachedContentTokenCount ?? null }, model: body.modelVersion || model };
  },
  async models({ key, signal, fetchImpl }) {
    const body = await (await request(this.name, fetchImpl, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key }, signal, timeout: 20000 })).json();
    return (body.models || []).filter(m => m.supportedGenerationMethods?.includes('generateContent') && /^models\/gemini-/.test(m.name) && !/image|tts|audio|live|embedding|robotics|computer/.test(m.name)).map(m => ({ id: m.name.replace(/^models\//, ''), name: m.displayName || m.name })).sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }));
  },
  choose: list => newest(list, /^gemini-(\d+(?:\.\d+)?)-pro$/) || newest(list, /^gemini-(\d+(?:\.\d+)?)-flash$/) || list[0]?.id,
};
export const DIRECT = { anthropic, openai, gemini };
export const validModel = model => MODEL.test(String(model || ''));
export function cleanKey(value) {
  const key = String(value ?? '').trim().replace(/^["']|["']$/g, '');
  if (!/^[\x21-\x7e]{16,400}$/.test(key)) throw new UserError('That does not look like an API key. Copy the whole key and paste it again.', { code: 'key' });
  return key;
}
