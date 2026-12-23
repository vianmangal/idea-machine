export type ProviderId = "gemini" | "openai" | "groq" | "openrouter";

export class ProviderError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
  }
}

type OpenAICompatConfig = {
  id: Exclude<ProviderId, "gemini">;
  label: string;
  keyEnv: string;
  modelEnv: string;
  defaultModel: string;
  url: string;
  extraHeaders?: Record<string, string>;
};

const OPENAI_COMPAT: OpenAICompatConfig[] = [
  {
    id: "openai",
    label: "OpenAI",
    keyEnv: "OPENAI_API_KEY",
    modelEnv: "OPENAI_MODEL",
    defaultModel: "gpt-4o-mini",
    url: "https://api.openai.com/v1/chat/completions",
  },
  {
    id: "groq",
    label: "Groq",
    keyEnv: "GROQ_API_KEY",
    modelEnv: "GROQ_MODEL",
    defaultModel: "llama-3.3-70b-versatile",
    url: "https://api.groq.com/openai/v1/chat/completions",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    keyEnv: "OPENROUTER_API_KEY",
    modelEnv: "OPENROUTER_MODEL",
    defaultModel: "openai/gpt-4o-mini",
    url: "https://openrouter.ai/api/v1/chat/completions",
    extraHeaders: {
      "HTTP-Referer": "https://github.com/vianmangal/idea-machine",
      "X-Title": "Idea Machine",
    },
  },
];

const GEMINI = {
  id: "gemini" as const,
  label: "Google Gemini",
  keyEnv: "GEMINI_API_KEY",
  modelEnv: "GEMINI_MODEL",
  defaultModel: "gemini-2.5-flash",
};

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

/**
 * Which provider will answer this request?
 * `AI_PROVIDER` wins when set; otherwise the first configured key in
 * Gemini -> OpenAI -> Groq -> OpenRouter order. Returns null when no key
 * is configured and the app should fall back to demo mode.
 */
export function resolveProvider(): ProviderId | null {
  const forced = env("AI_PROVIDER")?.toLowerCase();
  if (forced) {
    const known: ProviderId[] = ["gemini", "openai", "groq", "openrouter"];
    if (!known.includes(forced as ProviderId)) {
      throw new ProviderError(
        `AI_PROVIDER is set to "${forced}", which is not supported. Use gemini, openai, groq or openrouter.`,
        500,
      );
    }
    if (forced === "gemini" && !env(GEMINI.keyEnv)) {
      throw new ProviderError("AI_PROVIDER is set to gemini but GEMINI_API_KEY is missing.", 500);
    }
    const compat = OPENAI_COMPAT.find((c) => c.id === forced);
    if (compat && !env(compat.keyEnv)) {
      throw new ProviderError(`AI_PROVIDER is set to ${forced} but ${compat.keyEnv} is missing.`, 500);
    }
    return forced as ProviderId;
  }

  if (env(GEMINI.keyEnv)) return "gemini";
  for (const compat of OPENAI_COMPAT) {
    if (env(compat.keyEnv)) return compat.id;
  }
  return null;
}

export function providerLabel(provider: ProviderId): string {
  if (provider === "gemini") return GEMINI.label;
  return OPENAI_COMPAT.find((c) => c.id === provider)?.label ?? provider;
}

async function readError(res: Response, apiKey: string): Promise<string> {
  let detail = "";
  try {
    const body = await res.text();
    const parsed = JSON.parse(body) as {
      error?: { message?: string } | string;
      message?: string;
    };
    detail =
      typeof parsed.error === "string"
        ? parsed.error
        : parsed.error?.message ?? parsed.message ?? body;
  } catch {
    detail = "";
  }
  const safe = detail.replaceAll(apiKey, "[redacted]").replace(/\s+/g, " ").trim();
  return safe.length > 240 ? `${safe.slice(0, 240)}…` : safe;
}

function friendlyHttpError(status: number, label: string, detail: string): ProviderError {
  const suffix = detail ? ` (${detail})` : "";
  if (status === 401 || status === 403) {
    return new ProviderError(`${label} rejected the API key. Check the key in your environment variables.${suffix}`, 502);
  }
  if (status === 400 && /api key not valid|api_key_invalid|incorrect api key|invalid api key|invalid_api_key/i.test(detail)) {
    return new ProviderError(`${label} rejected the API key. Check the key in your environment variables.`, 502);
  }
  if (status === 429) {
    return new ProviderError(`${label} is rate-limiting requests or the account is out of credits. Wait a moment and try again.`, 429);
  }
  if (status === 404) {
    return new ProviderError(`The configured ${label} model was not found. Check the model name in your environment variables.${suffix}`, 502);
  }
  if (status === 400) {
    return new ProviderError(`${label} rejected the request${suffix ? `: ${detail}` : "."}`, 502);
  }
  return new ProviderError(`${label} returned an error (HTTP ${status}).${suffix}`, 502);
}

async function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new ProviderError("The AI provider took too long to respond. Try again.", 504);
    }
    throw new ProviderError("Could not reach the AI provider. Check your network connection and try again.", 502);
  }
}

async function callGemini(system: string, user: string): Promise<string> {
  const apiKey = env(GEMINI.keyEnv)!;
  const model = env(GEMINI.modelEnv) ?? GEMINI.defaultModel;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  // Flash models let us switch thinking off for fast, cheap copywriting.
  const supportsNoThinking = /^gemini-2\.5-flash/.test(model);

  const res = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: {
          temperature: 0.95,
          topP: 0.95,
          maxOutputTokens: 2048,
          responseMimeType: "application/json",
          ...(supportsNoThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
        },
      }),
    },
    45_000,
  );

  if (!res.ok) {
    throw friendlyHttpError(res.status, GEMINI.label, await readError(res, apiKey));
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      finishReason?: string;
      content?: { parts?: Array<{ text?: string }> };
    }>;
    promptFeedback?: { blockReason?: string };
  };

  if (data.promptFeedback?.blockReason) {
    throw new ProviderError("The AI provider blocked this request. Try rewording the topic.", 422);
  }

  const candidate = data.candidates?.[0];
  const text = candidate?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  if (!text.trim()) {
    throw new ProviderError(
      candidate?.finishReason === "MAX_TOKENS"
        ? "The AI response was cut off. Try a shorter topic."
        : "The AI provider returned an empty response. Try again.",
      502,
    );
  }
  return text;
}

async function callOpenAICompat(config: OpenAICompatConfig, system: string, user: string): Promise<string> {
  const apiKey = env(config.keyEnv)!;
  const model = env(config.modelEnv) ?? config.defaultModel;

  const res = await fetchWithTimeout(
    config.url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        ...config.extraHeaders,
      },
      body: JSON.stringify({
        model,
        temperature: 0.95,
        max_tokens: 2048,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    },
    45_000,
  );

  if (!res.ok) {
    const detail = await readError(res, apiKey);
    // Some models behind OpenRouter/Groq don't support response_format: retry without it.
    if (res.status === 400 && /response_format|json_object/i.test(detail)) {
      return callOpenAICompatNoJsonMode(config, system, user);
    }
    throw friendlyHttpError(res.status, config.label, detail);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content ?? "";
  if (!text.trim()) {
    throw new ProviderError(`${config.label} returned an empty response. Try again.`, 502);
  }
  return text;
}

async function callOpenAICompatNoJsonMode(config: OpenAICompatConfig, system: string, user: string): Promise<string> {
  const apiKey = env(config.keyEnv)!;
  const model = env(config.modelEnv) ?? config.defaultModel;
  const res = await fetchWithTimeout(
    config.url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        ...config.extraHeaders,
      },
      body: JSON.stringify({
        model,
        temperature: 0.95,
        max_tokens: 2048,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    },
    45_000,
  );
  if (!res.ok) {
    throw friendlyHttpError(res.status, config.label, await readError(res, apiKey));
  }
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const text = data.choices?.[0]?.message?.content ?? "";
  if (!text.trim()) {
    throw new ProviderError(`${config.label} returned an empty response. Try again.`, 502);
  }
  return text;
}

export async function generateText(provider: ProviderId, system: string, user: string): Promise<string> {
  if (provider === "gemini") return callGemini(system, user);
  const config = OPENAI_COMPAT.find((c) => c.id === provider);
  if (!config) throw new ProviderError("Unknown AI provider.", 500);
  return callOpenAICompat(config, system, user);
}
