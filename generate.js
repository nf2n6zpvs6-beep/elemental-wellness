// Elemental Wellness: guidance generator (Netlify function)
//
// Model choice, in order:
//   1. The CLAUDE_MODEL environment variable in Netlify, if you set one
//   2. Otherwise DEFAULT_MODEL below
//   3. If that model is ever retired, the function asks Anthropic for the
//      list of current models, picks the newest Sonnet, and tries again.
//      So a retirement no longer breaks the app.

const DEFAULT_MODEL = "claude-sonnet-5-5";
const API = "https://api.anthropic.com/v1";

let cachedFallback = null; // remembered while the function instance stays warm

function headers() {
  return {
    "Content-Type": "application/json",
    "x-api-key": process.env.ANTHROPIC_API_KEY,
    "anthropic-version": "2023-06-01"
  };
}

async function callClaude(model, prompt) {
  const response = await fetch(`${API}/messages`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      model,
      max_tokens: 1000,
      messages: [{ role: "user", content: prompt }]
    })
  });
  const data = await response.json();
  return { response, data };
}

// Ask Anthropic which models are available now; the list comes newest first.
async function newestSonnet() {
  if (cachedFallback) return cachedFallback;
  const response = await fetch(`${API}/models?limit=100`, { headers: headers() });
  if (!response.ok) return null;
  const data = await response.json();
  const sonnet = (data.data || []).find(m => m.id.includes("sonnet"));
  cachedFallback = sonnet ? sonnet.id : null;
  return cachedFallback;
}

function isModelGone(response, data) {
  return response.status === 404 ||
    data?.error?.type === "not_found_error" ||
    /model/i.test(data?.error?.message || "") && response.status === 400;
}

exports.handler = async function (event) {
  try {
    const { prompt } = JSON.parse(event.body || "{}");
    if (!prompt) return { statusCode: 400, body: JSON.stringify({ error: "Prompt required" }) };
    if (!process.env.ANTHROPIC_API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Missing API key" }) };

    const preferred = process.env.CLAUDE_MODEL || DEFAULT_MODEL;
    let { response, data } = await callClaude(cachedFallback || preferred, prompt);

    if (!response.ok && isModelGone(response, data)) {
      console.warn(`Model "${preferred}" unavailable; looking up the newest Sonnet.`);
      cachedFallback = null;
      const fallback = await newestSonnet();
      if (fallback && fallback !== preferred) {
        console.warn(`Using fallback model "${fallback}". Update CLAUDE_MODEL when convenient.`);
        ({ response, data } = await callClaude(fallback, prompt));
      }
    }

    if (!response.ok) {
      console.error("Anthropic error:", JSON.stringify(data));
      return { statusCode: response.status, body: JSON.stringify({ error: data.error?.message || "Anthropic error" }) };
    }

    const text = data.content?.find(b => b.type === "text")?.text;
    if (!text) return { statusCode: 500, body: JSON.stringify({ error: "No text in response" }) };

    return { statusCode: 200, body: JSON.stringify({ text }) };
  } catch (e) {
    console.error("Function error:", e);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
