import { env, isConfiguredApiKey } from './env.js';

export interface ChatMessageParam {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmEndpointConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface JsonSchemaSpec {
  name: string;
  schema: Record<string, unknown>;
  strict?: boolean;
}

export interface LlmCallOptions {
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  jsonSchema?: JsonSchemaSpec;
  timeoutMs?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  purpose?: 'commentary' | 'moderation' | 'general';
  overridePrimary?: LlmEndpointConfig;
  overrideFallback?: LlmEndpointConfig;
}

export interface LlmCallResult {
  content: string;
  model: string;
  provider: string;
  usedFallback: boolean;
}

export function detectProviderName(baseUrl: string): string {
  const lower = baseUrl.toLowerCase();
  if (lower.includes('api.groq.com')) return 'groq';
  if (lower.includes('integrate.api.nvidia.com') || lower.includes('api.nvidia.com')) {
    return 'nvidia';
  }
  if (lower.includes('generativelanguage.googleapis.com')) return 'gemini';
  if (lower.includes('openrouter.ai')) return 'openrouter';
  if (lower.includes('api.openai.com')) return 'openai';
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return 'custom';
  }
}

export function isSafeguardModel(model: string): boolean {
  return /safeguard/i.test(model);
}

export function isQwenReasoningModel(model: string): boolean {
  return /qwen/i.test(model);
}

function getSmartEndpoints(options?: LlmCallOptions): {
  primary: LlmEndpointConfig;
  fallback?: LlmEndpointConfig;
} {
  const primary = options?.overridePrimary ?? {
    baseUrl: env.LLM_SMART_BASE_URL,
    apiKey: env.LLM_SMART_API_KEY,
    model: env.LLM_SMART_MODEL,
  };
  const fallback =
    options?.overrideFallback ??
    (isConfiguredApiKey(env.LLM_SMART_FALLBACK_API_KEY) &&
    env.LLM_SMART_FALLBACK_BASE_URL &&
    env.LLM_SMART_FALLBACK_MODEL
      ? {
          baseUrl: env.LLM_SMART_FALLBACK_BASE_URL,
          apiKey: env.LLM_SMART_FALLBACK_API_KEY,
          model: env.LLM_SMART_FALLBACK_MODEL,
        }
      : undefined);

  return { primary, fallback };
}

function getFastEndpoints(options?: LlmCallOptions): {
  primary: LlmEndpointConfig;
  fallback?: LlmEndpointConfig;
} {
  const primary = options?.overridePrimary ?? {
    baseUrl: env.LLM_FAST_BASE_URL,
    apiKey: env.LLM_FAST_API_KEY,
    model: env.LLM_FAST_MODEL,
  };
  const fallback =
    options?.overrideFallback ??
    (isConfiguredApiKey(env.LLM_FAST_FALLBACK_API_KEY) &&
    env.LLM_FAST_FALLBACK_BASE_URL &&
    env.LLM_FAST_FALLBACK_MODEL
      ? {
          baseUrl: env.LLM_FAST_FALLBACK_BASE_URL,
          apiKey: env.LLM_FAST_FALLBACK_API_KEY,
          model: env.LLM_FAST_FALLBACK_MODEL,
        }
      : undefined);

  return { primary, fallback };
}

export function buildProviderRequestBody(
  endpoint: LlmEndpointConfig,
  messages: ChatMessageParam[],
  options: LlmCallOptions
): Record<string, unknown> {
  const provider = detectProviderName(endpoint.baseUrl);
  const isGroq = provider === 'groq';
  const isNvidia = provider === 'nvidia';
  const isGemini = provider === 'gemini';
  const isGptOss = /gpt-oss/i.test(endpoint.model);
  const isQwen = isQwenReasoningModel(endpoint.model);
  const usesJson = Boolean(options.jsonMode || options.jsonSchema);

  // Qwen3.8 in JSON mode and NVIDIA NIM reasoning models (Nemotron 3.5) need >= 1024 tokens
  // so reasoning_content never starves message.content; Groq gpt-oss-* needs >= 512.
  const minBudget = isNvidia || (isQwen && usesJson) ? 1024 : 512;
  const safeTokenBudget = Math.max(minBudget, options.maxTokens ?? minBudget);

  const body: Record<string, unknown> = {
    model: endpoint.model,
    messages,
    temperature: options.temperature ?? 0.2,
  };

  if (isNvidia) {
    body.stream = false;
    body.max_tokens = safeTokenBudget;
    // Cap NVIDIA Nemotron reasoning tokens so fast commentary/moderation complete in ~2–3s
    // with non-empty message.content and full JSON-mode compatibility.
    body.reasoning_budget =
      options.purpose === 'commentary' || options.purpose === 'moderation' ? 128 : 256;
    delete body.reasoning_effort;
    delete body.reasoning_format;
  } else if (isGroq || isGptOss || isQwen) {
    body.max_completion_tokens = safeTokenBudget;
    if (isGroq) {
      body.reasoning_effort = options.reasoningEffort ?? 'low';
      // NEVER send reasoning_format: "raw" in JSON mode on qwen/qwen3.8-27b (Groq returns HTTP 400).
      // Omitting reasoning_format (or using "hidden") works cleanly with JSON/schema mode.
      delete body.reasoning_format;
    }
  } else {
    body.max_tokens = safeTokenBudget;
  }

  if (options.jsonSchema) {
    body.response_format = {
      type: 'json_schema',
      json_schema: {
        name: options.jsonSchema.name,
        strict: options.jsonSchema.strict ?? true,
        schema: options.jsonSchema.schema,
      },
    };
  } else if (options.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  // Gemini OpenAI-compatible endpoint rejects unsupported penalty/reasoning fields — guarantee stripped
  if (isGemini) {
    delete body.frequency_penalty;
    delete body.presence_penalty;
    delete body.reasoning_effort;
    delete body.reasoning_format;
  }

  return body;
}

async function callOpenAiCompatible(
  endpoint: LlmEndpointConfig,
  messages: ChatMessageParam[],
  options: LlmCallOptions
): Promise<{ content: string; model: string; provider: string }> {
  const normalizedBase = endpoint.baseUrl.replace(/\/+$/, '');
  const url = `${normalizedBase}/chat/completions`;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const provider = detectProviderName(endpoint.baseUrl);
  const body = buildProviderRequestBody(endpoint, messages, options);

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${endpoint.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    const error = new Error(
      `LLM HTTP ${res.status} (${provider}/${endpoint.model}): ${errBody.slice(0, 240)}`
    ) as Error & {
      status?: number;
      retryable?: boolean;
    };
    error.status = res.status;
    error.retryable = res.status === 429 || res.status >= 500;
    throw error;
  }

  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
    model?: string;
  };
  const content = json.choices?.[0]?.message?.content?.trim() ?? '';
  if (!content) {
    throw new Error(`LLM returned empty content (${provider}/${endpoint.model})`);
  }

  return {
    content,
    model: json.model ?? endpoint.model,
    provider,
  };
}

async function callWithFailover(
  primary: LlmEndpointConfig,
  fallback: LlmEndpointConfig | undefined,
  messages: ChatMessageParam[],
  options: LlmCallOptions
): Promise<LlmCallResult | null> {
  const primaryReady = Boolean(
    primary.baseUrl && primary.model && isConfiguredApiKey(primary.apiKey)
  );
  // Protect safety-classification safeguard models (3 RPM / 2K TPM cap) from being burned
  // on async ball commentary; allow safeguard models cleanly for moderation/general probes.
  const skipSafeguardForCommentary =
    options.purpose === 'commentary' && fallback && isSafeguardModel(fallback.model);

  const fallbackReady = Boolean(
    !skipSafeguardForCommentary &&
      fallback &&
      fallback.baseUrl &&
      fallback.model &&
      isConfiguredApiKey(fallback.apiKey)
  );

  if (!primaryReady && !fallbackReady) {
    return null;
  }

  if (primaryReady) {
    try {
      const result = await callOpenAiCompatible(primary, messages, options);
      return { ...result, usedFallback: false };
    } catch (err) {
      if (!fallbackReady || !fallback) {
        throw err;
      }
      if (env.NODE_ENV !== 'test') {
        console.warn(
          `[ai] Primary ${detectProviderName(primary.baseUrl)}/${primary.model} failed (${(err as Error).message}); failing over to ${detectProviderName(fallback.baseUrl)}/${fallback.model}`
        );
      }
    }
  }

  if (fallbackReady && fallback) {
    const result = await callOpenAiCompatible(fallback, messages, options);
    return { ...result, usedFallback: true };
  }

  return null;
}

export function isSmartLlmConfigured(): boolean {
  return (
    (Boolean(env.LLM_SMART_BASE_URL && env.LLM_SMART_MODEL) &&
      isConfiguredApiKey(env.LLM_SMART_API_KEY)) ||
    (Boolean(env.LLM_SMART_FALLBACK_BASE_URL && env.LLM_SMART_FALLBACK_MODEL) &&
      isConfiguredApiKey(env.LLM_SMART_FALLBACK_API_KEY))
  );
}

export function isFastLlmConfigured(): boolean {
  return (
    (Boolean(env.LLM_FAST_BASE_URL && env.LLM_FAST_MODEL) &&
      isConfiguredApiKey(env.LLM_FAST_API_KEY)) ||
    (Boolean(env.LLM_FAST_FALLBACK_BASE_URL && env.LLM_FAST_FALLBACK_MODEL) &&
      isConfiguredApiKey(env.LLM_FAST_FALLBACK_API_KEY))
  );
}

export async function callSmartLLM(
  messages: ChatMessageParam[],
  options: LlmCallOptions = {}
): Promise<LlmCallResult | null> {
  const { primary, fallback } = getSmartEndpoints(options);
  return callWithFailover(primary, fallback, messages, options);
}

export async function callFastLLM(
  messages: ChatMessageParam[],
  options: LlmCallOptions = {}
): Promise<LlmCallResult | null> {
  const { primary, fallback } = getFastEndpoints(options);
  return callWithFailover(primary, fallback, messages, options);
}

export async function callOpenAIModerationApi(
  text: string,
  config?: { apiKey?: string; model?: string; baseUrl?: string; timeoutMs?: number }
): Promise<{ flagged: boolean; category?: string; maxScore: number }> {
  const apiKey = config?.apiKey ?? env.OPENAI_MODERATION_API_KEY;
  const model = config?.model ?? env.OPENAI_MODERATION_MODEL;
  const baseUrl = (config?.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
  const timeoutMs = config?.timeoutMs ?? 8_000;

  if (!isConfiguredApiKey(apiKey)) {
    throw new Error('OPENAI_MODERATION_API_KEY is not configured');
  }

  const res = await fetch(`${baseUrl}/moderations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ model, input: text }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    throw new Error(`OpenAI moderation HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    results?: Array<{
      flagged?: boolean;
      categories?: Record<string, boolean>;
      category_scores?: Record<string, number>;
    }>;
  };
  const first = data.results?.[0];
  if (!first) {
    throw new Error('OpenAI moderation returned empty results');
  }

  const flaggedCategory = first.categories
    ? Object.entries(first.categories).find(([, v]) => Boolean(v))?.[0]
    : undefined;

  const scores = first.category_scores ? Object.values(first.category_scores) : [];
  const maxScore = scores.length > 0 ? Math.max(...scores) : first.flagged ? 1 : 0;

  return {
    flagged: Boolean(first.flagged),
    category: flaggedCategory,
    maxScore,
  };
}
