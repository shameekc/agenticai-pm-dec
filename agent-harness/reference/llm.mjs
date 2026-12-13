// STAGE 1 — one model call. Nothing here is an agent yet.
// Speaks the OpenAI-style "chat completions" format, which Gemini, OpenAI,
// Ollama and most other providers accept. Settings come from .env.
const BASE_URL = (process.env.LLM_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, '');
const API_KEY = process.env.LLM_API_KEY;
export const MODEL = process.env.LLM_MODEL;

export async function callModel(messages, tools = [], model = MODEL) {
  if (!API_KEY || !model) throw new Error('Set LLM_API_KEY and LLM_MODEL in .env (see .env.example)');
  const body = { model, messages };
  if (tools.length) body.tools = tools.map(t => ({ type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters } }));
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${BASE_URL}/chat/completions`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify(body) });
    if (res.ok) {
      const data = await res.json();
      return { message: data.choices[0].message,
        usage: { input: data.usage?.prompt_tokens ?? 0, output: data.usage?.completion_tokens ?? 0 } };
    }
    // Retry rate limits and server errors a few times; fail loudly on the rest.
    if (attempt < 4 && (res.status === 429 || res.status >= 500)) {
      await new Promise(r => setTimeout(r, [5000, 15000, 30000][attempt - 1])); // free tiers rate-limit hard
      continue;
    }
    throw new Error(`Model call failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  }
}
