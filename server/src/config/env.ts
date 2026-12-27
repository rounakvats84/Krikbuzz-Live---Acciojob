import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load root .env first, then server/.env (without clobbering explicit process.env overrides)
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const boolFromEnv = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') {
      return val.trim().toLowerCase() === 'true' || val.trim() === '1';
    }
    return true;
  });

const DEFAULT_DEV_JWT_SECRET = 'dev-fallback-secret-change-in-production-64-chars';

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  INSTANCE_ID: z
    .string()
    .optional()
    .transform((v) =>
      v && v.trim().length > 0
        ? v.trim()
        : `krikbuzz-${process.pid}-${crypto.randomBytes(3).toString('hex')}`
    ),
  RUN_DEMO_SIMULATOR: boolFromEnv.default(true),
  DEMO_TICK_MS: z.coerce.number().int().min(200).max(60000).default(3000),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  JWT_SECRET: z
    .string()
    .min(16, 'JWT_SECRET must be at least 16 characters')
    .default(DEFAULT_DEV_JWT_SECRET),
  JWT_EXPIRES_IN: z.string().default('7d'),

  VAPID_PUBLIC_KEY: z.string().default(''),
  VAPID_PRIVATE_KEY: z.string().default(''),
  VAPID_SUBJECT: z.string().default('mailto:admin@krikbuzz.test'),

  LLM_SMART_BASE_URL: z.string().default('https://api.groq.com/openai/v1'),
  LLM_SMART_API_KEY: z.string().default(''),
  LLM_SMART_MODEL: z.string().default('openai/gpt-oss-120b'),
  LLM_SMART_FALLBACK_BASE_URL: z.string().default(''),
  LLM_SMART_FALLBACK_API_KEY: z.string().default(''),
  LLM_SMART_FALLBACK_MODEL: z.string().default(''),

  LLM_FAST_BASE_URL: z.string().default('https://api.groq.com/openai/v1'),
  LLM_FAST_API_KEY: z.string().default(''),
  LLM_FAST_MODEL: z.string().default('openai/gpt-oss-20b'),
  LLM_FAST_FALLBACK_BASE_URL: z.string().default(''),
  LLM_FAST_FALLBACK_API_KEY: z.string().default(''),
  LLM_FAST_FALLBACK_MODEL: z.string().default(''),
  COMMENTARY_COOLDOWN_MS: z.coerce.number().int().min(0).max(300000).default(8000),

  MODERATION_PROVIDER: z.enum(['openai', 'llm-fast', 'local-only']).default('local-only'),
  OPENAI_MODERATION_API_KEY: z.string().default(''),
  OPENAI_MODERATION_MODEL: z.string().default('omni-moderation-latest'),
});

export type EnvConfig = z.infer<typeof envSchema>;

export function parseEnv(raw: NodeJS.ProcessEnv = process.env): EnvConfig {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }

  const data = parsed.data;
  if (data.NODE_ENV === 'production') {
    const jwtTrimmed = data.JWT_SECRET.trim();
    if (
      jwtTrimmed.length < 32 ||
      jwtTrimmed === DEFAULT_DEV_JWT_SECRET ||
      /^(dev-fallback|replace-|your-|changeme|placeholder|example|test-secret)/i.test(jwtTrimmed)
    ) {
      throw new Error(
        'Invalid environment configuration: JWT_SECRET must be a strong non-placeholder secret of at least 32 characters in production'
      );
    }

    const origins = data.CORS_ORIGIN.split(',')
      .map((o) => o.trim())
      .filter(Boolean);
    if (origins.length === 0 || origins.some((o) => o === '*')) {
      throw new Error(
        'Invalid environment configuration: CORS_ORIGIN must specify explicit origin(s) and cannot use wildcard "*" in production'
      );
    }
  }

  return data;
}

export function isConfiguredApiKey(value: string | undefined | null): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (trimmed.length < 8) return false;
  if (/^(your-|replace-|changeme|placeholder|sk-example)/i.test(trimmed)) {
    return false;
  }
  return true;
}

export const env: EnvConfig = parseEnv();
