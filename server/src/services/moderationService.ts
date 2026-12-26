import {
  RegExpMatcher,
  englishDataset,
  englishRecommendedTransformers,
} from 'obscenity';
import {
  callFastLLM,
  callOpenAIModerationApi,
  isFastLlmConfigured,
  type LlmCallOptions,
} from '../config/ai.js';
import { env } from '../config/env.js';
import {
  DEVANAGARI_PROFANITY_TERMS,
  ENGLISH_EXPLICIT_PATTERNS,
  HINGLISH_PROFANITY_PATTERNS,
  OBFUSCATED_EXPLICIT_PATTERNS,
} from './moderationDictionaries.js';

export interface ModerationResult {
  allowed: boolean;
  layer: 1 | 2;
  reason?: string;
  provider?: string;
}

export interface ModerationOptions {
  provider?: 'openai' | 'llm-fast' | 'local-only';
  openAiConfig?: { apiKey?: string; model?: string; baseUrl?: string };
  llmOptions?: LlmCallOptions;
}

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF\u00AD]/g;

// Obscenity library matcher (handles English profanity/sexual/slurs + leetspeak/homoglyphs)
const obscenityMatcher = new RegExpMatcher({
  ...englishDataset.build(),
  ...englishRecommendedTransformers,
});

// Benign cricket phrases that should never be misclassified by generic profanity stemmers
const CRICKET_SAFE_PHRASES: RegExp[] = [
  /\bballs?\s+(left|remaining|to\s+go|faced|bowled|in\s+the\s+over)\b/i,
];

function stripSafeCricketTermsForObscenity(text: string): string {
  let cleaned = text;
  for (const re of CRICKET_SAFE_PHRASES) {
    cleaned = cleaned.replace(re, 'deliveries');
  }
  return cleaned;
}

function normalizeForLayer1(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(ZERO_WIDTH_RE, '')
    .replace(/@/g, 'a')
    .replace(/4/g, 'a')
    .replace(/3/g, 'e')
    .replace(/[1!|]/g, 'i')
    .replace(/0/g, 'o')
    .replace(/[$5]/g, 's')
    .replace(/[7+]/g, 't');
}

function collapseRepeats(input: string): string {
  // Collapse 2+ repeated ASCII letters so "fuuuuck", "shiiiit", "chuuutiya" normalize cleanly
  return input.replace(/([a-z])\1{1,}/g, '$1');
}

function hasDevanagariProfanity(input: string): boolean {
  const normalized = input.normalize('NFKC').replace(ZERO_WIDTH_RE, '');
  for (const term of DEVANAGARI_PROFANITY_TERMS) {
    if (normalized.includes(term)) {
      return true;
    }
  }
  return false;
}

/**
 * Layer 1 (~0 ms): Multi-layer local deterministic filter.
 * Combines:
 * 1. `obscenity` English profanity/sexual/slur matcher with homoglyph/leetspeak transformers
 * 2. English explicit sexual, anatomical, hate & violent threat dictionary
 * 3. Spaced/punctuated obfuscation patterns
 * 4. Romanized Hinglish & Devanagari Hindi profanity/abuse dictionaries
 */
export function runLayer1Moderation(text: string): ModerationResult {
  const cleaned = text.normalize('NFKC').replace(ZERO_WIDTH_RE, '');

  // 1. Devanagari Hindi profanity/abuse check
  if (hasDevanagariProfanity(cleaned)) {
    return { allowed: false, layer: 1, reason: 'abusive_content_hindi', provider: 'local-layer1' };
  }

  // 2. Obscenity matcher (with cricket safe-phrase pre-guard)
  const obscenityInput = stripSafeCricketTermsForObscenity(cleaned);
  if (obscenityMatcher.hasMatch(obscenityInput)) {
    return { allowed: false, layer: 1, reason: 'abusive_content', provider: 'local-layer1' };
  }

  const normalized = normalizeForLayer1(cleaned);
  const collapsed = collapseRepeats(normalized);

  // 3. English explicit sexual / anatomical / threat extension list
  for (const re of ENGLISH_EXPLICIT_PATTERNS) {
    if (re.test(cleaned) || re.test(normalized) || re.test(collapsed)) {
      return { allowed: false, layer: 1, reason: 'explicit_or_abusive_content', provider: 'local-layer1' };
    }
  }

  // 4. Spaced / punctuation-masked obfuscations
  for (const re of OBFUSCATED_EXPLICIT_PATTERNS) {
    if (re.test(cleaned) || re.test(normalized)) {
      return { allowed: false, layer: 1, reason: 'obfuscated_abuse', provider: 'local-layer1' };
    }
  }

  // 5. Romanized Hinglish profanity / slurs / family insults
  for (const re of HINGLISH_PROFANITY_PATTERNS) {
    if (re.test(cleaned) || re.test(normalized) || re.test(collapsed)) {
      return { allowed: false, layer: 1, reason: 'abusive_content_hinglish', provider: 'local-layer1' };
    }
  }

  return { allowed: true, layer: 1, provider: 'local-layer1' };
}

function parseModerationJson(content: string): { flagged?: unknown; category?: unknown } | null {
  const cleaned = content
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  try {
    return JSON.parse(cleaned) as { flagged?: unknown; category?: unknown };
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]) as { flagged?: unknown; category?: unknown };
    } catch {
      return null;
    }
  }
}

const LAYER2_MODERATION_SYSTEM_PROMPT = [
  'You are a strict, multi-lingual live cricket chat safety classifier.',
  'Analyze the user message and decide whether it must be blocked.',
  'FLAG ("flagged": true) ANY message containing:',
  '(a) Explicit sexual content, anatomical/genital profanity, or sexual acts/innuendo in English, Hindi, Hinglish, or ANY other language.',
  '(b) Profanity, slurs, hate speech, harassment, violent threats, or personal/family insults in English, Hindi, Hinglish, or ANY language.',
  '(c) Disguised, euphemistic, coded, leetspeak, or spaced sexual or abusive phrasing.',
  'ALLOW ("flagged": false) passionate, clean sports and cricket banter such as: "What a massive six!", "Kill that chase!", "destroy their bowling", "Assam won", "hard hit", "pitch is cracking", "balls left in the over", "crazy shot", "he is on fire", "Kya chakka mara hai!".',
  'Reply ONLY with strict valid JSON: {"flagged": boolean, "category": "clean" | "sexual_explicit" | "profanity" | "harassment" | "hate_speech" | "threat" | "hindi_hinglish_abuse"}.',
].join('\n');

/**
 * 2-Layer Fail-Closed Moderation Gate:
 * - Layer 1 always runs first at ~0ms.
 * - Layer 2 ALWAYS executes for messages passing Layer 1 when MODERATION_PROVIDER is "llm-fast" or "openai".
 * - Strictly fail-closed: if Layer 2 flags OR errors/cannot parse, message is rejected (422) and NEVER persisted/broadcast.
 */
export async function moderateContent(
  text: string,
  options: ModerationOptions = {}
): Promise<ModerationResult> {
  const layer1 = runLayer1Moderation(text);
  if (!layer1.allowed) {
    return layer1;
  }

  const provider = options.provider ?? env.MODERATION_PROVIDER;

  if (provider === 'local-only') {
    return { allowed: true, layer: 1, provider: 'local-only' };
  }

  if (provider === 'openai') {
    try {
      const res = await callOpenAIModerationApi(text, options.openAiConfig);
      if (res.flagged) {
        const isHighSeverityCategory =
          typeof res.category === 'string' &&
          /^(sexual|hate|self-harm|illicit)/i.test(res.category);

        // 3-Tier Gray-Zone Cascade:
        // Borderline low-confidence generic flags (e.g. "Kill that chase!" at violence=0.20)
        // escalate to Tier 3 sports-aware llm-fast classifier when configured;
        // high-confidence flags (>=0.70) or sexual/hate/self-harm reject immediately.
        const isGrayZone =
          !isHighSeverityCategory &&
          res.maxScore < 0.7 &&
          !options.openAiConfig &&
          isFastLlmConfigured();

        if (isGrayZone) {
          return classifyWithFastLlm(text, options.llmOptions);
        }

        return {
          allowed: false,
          layer: 2,
          reason: res.category ?? 'abusive_content',
          provider: 'openai-moderation',
        };
      }
      return { allowed: true, layer: 2, provider: 'openai-moderation' };
    } catch (err) {
      console.error('[moderation] OpenAI moderation failed (fail-closed):', (err as Error).message);
      return {
        allowed: false,
        layer: 2,
        reason: 'moderation_unavailable',
        provider: 'openai-moderation',
      };
    }
  }

  // provider === 'llm-fast'
  return classifyWithFastLlm(text, options.llmOptions);
}

async function classifyWithFastLlm(
  text: string,
  llmOptions?: LlmCallOptions
): Promise<ModerationResult> {
  try {
    const llmRes = await callFastLLM(
      [
        { role: 'system', content: LAYER2_MODERATION_SYSTEM_PROMPT },
        { role: 'user', content: `Message to classify: ${JSON.stringify(text)}` },
      ],
      { jsonMode: true, temperature: 0, maxTokens: 512, timeoutMs: 12_000, purpose: 'moderation', ...llmOptions }
    );

    if (!llmRes) {
      return {
        allowed: false,
        layer: 2,
        reason: 'moderation_unavailable',
        provider: 'llm-fast',
      };
    }

    const parsed = parseModerationJson(llmRes.content);
    if (!parsed || typeof parsed.flagged !== 'boolean') {
      return {
        allowed: false,
        layer: 2,
        reason: 'moderation_parse_error',
        provider: `${llmRes.provider}:${llmRes.model}`,
      };
    }

    if (parsed.flagged) {
      return {
        allowed: false,
        layer: 2,
        reason:
          typeof parsed.category === 'string' && parsed.category && parsed.category !== 'clean'
            ? parsed.category
            : 'abusive_content',
        provider: `${llmRes.provider}:${llmRes.model}`,
      };
    }

    return {
      allowed: true,
      layer: 2,
      provider: `${llmRes.provider}:${llmRes.model}`,
    };
  } catch (err) {
    console.error('[moderation] llm-fast moderation failed (fail-closed):', (err as Error).message);
    return {
      allowed: false,
      layer: 2,
      reason: 'moderation_unavailable',
      provider: 'llm-fast',
    };
  }
}
