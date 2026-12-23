// Provider credentials are read by the main process only.
const SAFE_MODEL = /^[A-Za-z0-9._:-]{1,80}$/
export const models = { anthropic: 'claude-sonnet-4-5', openai: 'gpt-4.1', gemini: 'gemini-2.5-flash' }
export async function executeDirectApi(
  id,
  { system, prompt, key: apiKey, model = models[id], fetchImpl = fetch },
) {
  if (!Object.hasOwn(models, id) || !apiKey || !SAFE_MODEL.test(model))
    throw Error('Check your model and key in Connections.')
  const combinedSignal = AbortSignal.timeout(120000)
  let url
  let headers
  let body

  if (id === 'anthropic') {
    const base = 'https://api.anthropic.com'
    url = `${base}/v1/messages`
    headers = { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    body = { model, max_tokens: 8192, system, messages: [{ role: 'user', content: prompt }] }
  } else if (id === 'openai') {
    const base = 'https://api.openai.com'
    url = `${base}/v1/chat/completions`
    headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` }
    body = {
      model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }
  } else if (id === 'gemini') {
    const base = 'https://generativelanguage.googleapis.com'
    url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`
    headers = { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }
    body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json' },
    }
  }
  const res = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: combinedSignal,
    redirect: 'error',
  })
  if (!res.ok) throw Error(id + ' returned HTTP ' + res.status + '. Check your model, key and quota.')
  const payload = await res.json()
  if (id === 'anthropic') return payload.content.map((b) => b.text).join('')
  if (id === 'openai') return payload.choices[0].message.content
  return payload.candidates[0].content.parts.map((p) => p.text).join('')
}
