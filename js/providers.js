// One adapter per API style. Every provider exposes listModels() and stream().
export const PROVIDERS = {
  anthropic:  { name: 'Claude (Anthropic)', type: 'anthropic', base: 'https://api.anthropic.com/v1' },
  openai:     { name: 'OpenAI (ChatGPT)',   type: 'openai', base: 'https://api.openai.com/v1', maxField: 'max_completion_tokens', includeUsage: true },
  gemini:     { name: 'Google Gemini',      type: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta' },
  deepseek:   { name: 'DeepSeek',           type: 'openai', base: 'https://api.deepseek.com', includeUsage: true },
  meta:       { name: 'Meta',               type: 'openai', base: 'https://api.meta.ai/v1' },
  openrouter: { name: 'OpenRouter (many models)', type: 'openai', base: 'https://openrouter.ai/api/v1' },
  groq:       { name: 'Groq',               type: 'openai', base: 'https://api.groq.com/openai/v1', includeUsage: true },
  together:   { name: 'Together AI',        type: 'openai', base: 'https://api.together.xyz/v1' },
  mistral:    { name: 'Mistral',            type: 'openai', base: 'https://api.mistral.ai/v1' },
  xai:        { name: 'xAI (Grok)',         type: 'openai', base: 'https://api.x.ai/v1', includeUsage: true },
  custom:     { name: 'Custom / local (OpenAI-compatible)', type: 'openai', base: 'http://localhost:11434/v1', keyOptional: true },
};

async function request(url, options) {
  let res;
  try {
    res = await (window.__TAURI__?.http?.fetch || fetch)(url, options);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('Could not reach the provider. Check your internet connection. The provider may also be blocking direct browser calls (CORS); try OpenRouter, or set a proxy address in Settings.');
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let detail = text;
    try { const j = JSON.parse(text); detail = j.error?.message || j.message || text; } catch {}
    throw new Error(`Error ${res.status}: ${String(detail).slice(0, 400) || res.statusText}`);
  }
  return res;
}

// Parses a Server-Sent Events response into JSON objects.
async function* sse(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    buffer += done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let json;
      try { json = JSON.parse(data); } catch { continue; }
      if (json.error) throw new Error(json.error.message || 'The provider reported an error.');
      yield json;
    }
    if (done) return;
  }
}

// Which models accept a thinking-effort setting. Anything not listed here is left alone.
export function supportsEffort(provider, model, reasoningModels = []) {
  if (!model) return false;
  if (provider === 'anthropic') return /^claude-(fable|mythos|opus-5|sonnet-5|haiku-5|opus-4-[5-8]|sonnet-4-6)/.test(model);
  if (provider === 'openai') return /^(o[134]|gpt-5)/.test(model) && !/chat|search|image|audio|pro/.test(model);
  if (provider === 'gemini') return /^gemini-(2\.5-(pro|flash)|[34])/.test(model) && !/image|tts|audio|live/.test(model);
  if (provider === 'openrouter') return reasoningModels.includes(model);
  return false;
}

// Drop empty turns, merge neighbours with the same role, and put text files into the message text.
function clean(messages) {
  const out = [];
  for (const m of messages) {
    const files = m.files || [];
    const text = [m.content, ...files.filter(f => f.kind === 'text').map(f => `Attached file "${f.name}":\n\n${f.data}`)].filter(Boolean).join('\n\n');
    const media = files.filter(f => f.kind !== 'text');
    if (!text && !media.length) continue;
    const last = out.at(-1);
    if (last?.role === m.role) {
      last.content = [last.content, text].filter(Boolean).join('\n\n');
      last.media.push(...media);
    } else out.push({ role: m.role, content: text, media: [...media] });
  }
  return out;
}
const splitData = url => {
  const [head, data] = url.split(',');
  return { type: head.slice(5).split(';')[0], data };
};
const openaiMessage = ({ role, content, media }) => ({
  role,
  content: media.length
    ? [...(content ? [{ type: 'text', text: content }] : []), ...media.filter(f => f.kind === 'image').map(f => ({ type: 'image_url', image_url: { url: f.data } }))]
    : content,
});
const anthropicMessage = ({ role, content, media }) => ({
  role,
  content: media.length
    ? [...media.map(f => {
        const { type, data } = splitData(f.data);
        return { type: f.kind === 'pdf' ? 'document' : 'image', source: { type: 'base64', media_type: type, data } };
      }), ...(content ? [{ type: 'text', text: content }] : [])]
    : content,
});
const geminiMessage = ({ role, content, media }) => ({
  role: role === 'assistant' ? 'model' : 'user',
  parts: [...media.map(f => {
    const { type, data } = splitData(f.data);
    return { inlineData: { mimeType: type, data } };
  }), ...(content ? [{ text: content }] : [])],
});

const hasTemp = t => t !== '' && t !== null && t !== undefined;

const adapters = {
  openai: {
    headers: key => ({ 'content-type': 'application/json', ...(key && { authorization: `Bearer ${key}` }) }),
    async listModels({ base, key }) {
      const j = await (await request(`${base}/models`, { headers: this.headers(key) })).json();
      const list = Array.isArray(j) ? j : j.data || [];
      const ids = list.map(m => m.id);
      ids.reasoning = list.filter(m => m.supported_parameters?.includes('reasoning')).map(m => m.id);
      // OpenRouter lists prices per token; keep them as dollars per million tokens.
      ids.prices = {};
      for (const m of list) {
        const input = parseFloat(m.pricing?.prompt) * 1e6, output = parseFloat(m.pricing?.completion) * 1e6;
        if (input >= 0 && output >= 0) ids.prices[m.id] = { in: input, out: output };
      }
      return ids;
    },
    async *stream({ provider, base, key, model, messages, system, temperature, maxTokens, effort, maxField, includeUsage, onUsage, signal }) {
      const body = {
        model, stream: true,
        messages: [...(system ? [{ role: 'system', content: system }] : []), ...clean(messages).map(openaiMessage)],
      };
      if (hasTemp(temperature)) body.temperature = Number(temperature);
      if (maxTokens) body[maxField || 'max_tokens'] = Number(maxTokens);
      if (effort && provider === 'openrouter') body.reasoning = { effort };
      else if (effort) body.reasoning_effort = effort;
      if (includeUsage) body.stream_options = { include_usage: true };
      const res = await request(`${base}/chat/completions`, { method: 'POST', headers: this.headers(key), body: JSON.stringify(body), signal });
      for await (const j of sse(res)) {
        if (j.usage) onUsage?.({ input: j.usage.prompt_tokens, output: j.usage.completion_tokens });
        const text = j.choices?.[0]?.delta?.content;
        if (text) yield text;
      }
    },
  },
  anthropic: {
    headers: key => ({
      'content-type': 'application/json', 'x-api-key': key,
      'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true',
    }),
    async listModels({ base, key }) {
      const j = await (await request(`${base}/models?limit=1000`, { headers: this.headers(key) })).json();
      return j.data.map(m => m.id);
    },
    async *stream({ base, key, model, messages, system, temperature, maxTokens, effort, onUsage, signal }) {
      // Thinking counts toward the limit, so leave more room when effort is set.
      const body = { model, stream: true, max_tokens: Number(maxTokens) || (effort ? 16000 : 4096), messages: clean(messages).map(anthropicMessage) };
      if (effort) body.output_config = { effort };
      if (system) body.system = system;
      if (hasTemp(temperature)) body.temperature = Math.min(Number(temperature), 1);
      const res = await request(`${base}/messages`, { method: 'POST', headers: this.headers(key), body: JSON.stringify(body), signal });
      for await (const j of sse(res)) {
        if (j.type === 'message_start' && j.message?.usage) {
          const u = j.message.usage;
          onUsage?.({ input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) });
        }
        if (j.type === 'message_delta' && j.usage?.output_tokens) onUsage?.({ output: j.usage.output_tokens });
        if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') yield j.delta.text;
      }
    },
  },
  gemini: {
    headers: key => ({ 'content-type': 'application/json', 'x-goog-api-key': key }),
    async listModels({ base, key }) {
      const j = await (await request(`${base}/models?pageSize=1000`, { headers: this.headers(key) })).json();
      return (j.models || [])
        .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
        .map(m => m.name.replace(/^models\//, ''));
    },
    async *stream({ base, key, model, messages, system, temperature, maxTokens, effort, onUsage, signal }) {
      const body = { contents: clean(messages).map(geminiMessage) };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      const config = {};
      if (hasTemp(temperature)) config.temperature = Number(temperature);
      if (maxTokens) config.maxOutputTokens = Number(maxTokens);
      if (effort) {
        config.thinkingConfig = model.startsWith('gemini-2.5')
          ? { thinkingBudget: { low: 1024, medium: 8192, high: 24576 }[effort] }
          : { thinkingLevel: effort };
      }
      body.generationConfig = config;
      const res = await request(`${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, { method: 'POST', headers: this.headers(key), body: JSON.stringify(body), signal });
      for await (const j of sse(res)) {
        const u = j.usageMetadata;
        if (u) onUsage?.({ input: u.promptTokenCount, output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) });
        for (const part of j.candidates?.[0]?.content?.parts || []) {
          if (part.text && !part.thought) yield part.text;
        }
      }
    },
  },
};

function resolve(id, config = {}) {
  const p = PROVIDERS[id];
  const key = (config.key || '').trim();
  if (!key && !p.keyOptional) throw new Error(`Add your ${p.name} API key in Settings first.`);
  const base = (config.base || p.base).trim().replace(/\/+$/, '');
  return { adapter: adapters[p.type], opts: { provider: id, base, key, maxField: p.maxField, includeUsage: p.includeUsage } };
}
export function listModels(id, config) {
  const { adapter, opts } = resolve(id, config);
  return adapter.listModels(opts);
}
export function streamChat(id, config, params) {
  const { adapter, opts } = resolve(id, config);
  return adapter.stream({ ...opts, ...params });
}

/* ---------- image generation ---------- */
export const IMAGE_ORDER = ['openai', 'gemini', 'xai', 'together', 'openrouter'];
export const IMAGE_DEFAULTS = {
  openai: 'gpt-image-1', gemini: 'gemini-2.5-flash-image', xai: 'grok-2-image',
  together: 'black-forest-labs/FLUX.1-schnell', openrouter: 'google/gemini-2.5-flash-image',
};
// Names that point to an image model, minus audio, embedding and similar models that share the words.
export const isImageModel = m => /(image|imagen|dall-e|flux|stable-diffusion|sdxl)/i.test(m) && !/(tts|audio|embed|moderation|transcribe|realtime|vision|speech|whisper)/i.test(m);

async function urlToDataUrl(url, signal) {
  const res = await (window.__TAURI__?.http?.fetch || fetch)(url, { signal });
  if (!res.ok) throw new Error('The provider sent a link to the image, but it could not be downloaded.');
  const blob = await res.blob();
  return new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => fail(new Error('The image could not be read.')); r.readAsDataURL(blob); });
}
const asDataUrl = (b64, mime = 'image/png') => `data:${mime};base64,${b64}`;

// Returns { data: 'data:image/...;base64,...' }. Each provider uses its own API shape.
export async function generateImage(id, config, { model, prompt, signal }) {
  const { opts } = resolve(id, config);
  const json = body => ({ method: 'POST', signal, body: JSON.stringify(body) });
  const bearer = { 'content-type': 'application/json', authorization: `Bearer ${opts.key}` };
  if (id === 'gemini') {
    const imagen = /^imagen/i.test(model);
    const url = `${opts.base}/models/${encodeURIComponent(model)}:${imagen ? 'predict' : 'generateContent'}`;
    const headers = { 'content-type': 'application/json', 'x-goog-api-key': opts.key };
    const body = imagen
      ? { instances: [{ prompt }], parameters: { sampleCount: 1 } }
      : { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } };
    const j = await (await request(url, { ...json(body), headers })).json();
    if (imagen) {
      const p = j.predictions?.[0];
      if (p?.bytesBase64Encoded) return { data: asDataUrl(p.bytesBase64Encoded, p.mimeType) };
    } else {
      for (const part of j.candidates?.[0]?.content?.parts || []) {
        const d = part.inlineData || part.inline_data;
        if (d?.data) return { data: asDataUrl(d.data, d.mimeType || d.mime_type) };
      }
    }
    throw new Error('The model did not return an image. It may not be an image model, or it refused the request.');
  }
  if (id === 'openrouter') {
    const j = await (await request(`${opts.base}/chat/completions`, { ...json({ model, messages: [{ role: 'user', content: prompt }], modalities: ['image', 'text'] }), headers: bearer })).json();
    const url = j.choices?.[0]?.message?.images?.[0]?.image_url?.url;
    if (url) return { data: url.startsWith('data:') ? url : await urlToDataUrl(url, signal) };
    throw new Error('The model did not return an image. It may not be an image model.');
  }
  // OpenAI, xAI and Together share the /images/generations shape.
  const body = { model, prompt };
  if (id === 'openai') { if (!/^gpt-image|^chatgpt-image/i.test(model)) body.response_format = 'b64_json'; }
  else if (id === 'xai') body.response_format = 'b64_json';
  else if (id === 'together') { body.response_format = 'base64'; body.n = 1; if (/schnell/i.test(model)) body.steps = 4; }
  else throw new Error('This provider does not support image generation here.');
  const j = await (await request(`${opts.base}/images/generations`, { ...json(body), headers: bearer })).json();
  const item = j.data?.[0];
  if (item?.b64_json) return { data: asDataUrl(item.b64_json) };
  if (item?.url) return { data: await urlToDataUrl(item.url, signal) };
  throw new Error('The provider did not return an image.');
}
