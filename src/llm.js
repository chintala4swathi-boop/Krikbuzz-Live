/** Minimal OpenAI-compatible client with provider fallback. Returns null instead of throwing. */
export function createLlm(config, fetchImpl = fetch) {
  const providers = [];
  if (config.groqKey) providers.push({ url: 'https://api.groq.com/openai/v1/chat/completions', key: config.groqKey, model: config.groqModel });
  if (config.geminiKey) providers.push({ url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', key: config.geminiKey, model: config.geminiModel });

  return {
    enabled: providers.length > 0,
    async complete(system, user, { timeoutMs = 4000, maxTokens = 600 } = {}) {
      for (const p of providers) {
        try {
          const res = await fetchImpl(p.url, {
            method: 'POST',
            signal: AbortSignal.timeout(timeoutMs),
            headers: { authorization: `Bearer ${p.key}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              model: p.model, temperature: 0.4, max_tokens: maxTokens,
              ...(p.model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
              messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
            }),
          });
          if (!res.ok) { console.warn('llm', p.model, res.status); continue; }
          const text = (await res.json()).choices?.[0]?.message?.content?.trim();
          if (text) return text;
        } catch (e) { console.warn('llm', p.model, e.message); }
      }
      return null;
    },
  };
}

export function parseJson(text) {
  try { return JSON.parse(text.match(/[[{][\s\S]*[\]}]/)[0]); } catch { return null; }
}
