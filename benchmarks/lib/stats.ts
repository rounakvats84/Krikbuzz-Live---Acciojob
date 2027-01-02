import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '../..');
export const RESULTS_DIR = path.resolve(__dirname, '../results');

export interface LatencyStats {
  count: number;
  minMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  stdDevMs: number;
  opsPerSec: number;
  totalMs: number;
}

export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const rank = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return sorted[lower]!;
  const weight = rank - lower;
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight;
}

export function computeLatencyStats(
  samplesMs: number[],
  wallClockTotalMs?: number
): LatencyStats {
  if (samplesMs.length === 0) {
    return {
      count: 0,
      minMs: 0,
      meanMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      maxMs: 0,
      stdDevMs: 0,
      opsPerSec: 0,
      totalMs: 0,
    };
  }

  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / sorted.length;
  const variance =
    sorted.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / sorted.length;
  const effectiveTotalMs = wallClockTotalMs ?? sum;
  const opsPerSec = effectiveTotalMs > 0 ? (sorted.length / effectiveTotalMs) * 1000 : 0;

  return {
    count: sorted.length,
    minMs: round3(sorted[0]!),
    meanMs: round3(mean),
    p50Ms: round3(percentile(sorted, 50)),
    p95Ms: round3(percentile(sorted, 95)),
    p99Ms: round3(percentile(sorted, 99)),
    maxMs: round3(sorted[sorted.length - 1]!),
    stdDevMs: round3(Math.sqrt(variance)),
    opsPerSec: round2(opsPerSec),
    totalMs: round2(effectiveTotalMs),
  };
}

export function percentReduction(baseline: number, optimized: number): number {
  if (baseline <= 0) return 0;
  return round2(((baseline - optimized) / baseline) * 100);
}

export function nowMs(): number {
  return Number(process.hrtime.bigint()) / 1_000_000;
}

export interface EnvironmentMeta {
  timestampIso: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  osRelease: string;
  cpuModel: string;
  logicalCores: number;
  totalMemoryGb: number;
  postgresVersion?: string;
  redisVersion?: string;
}

export function collectEnvironmentMeta(extra?: {
  postgresVersion?: string;
  redisVersion?: string;
}): EnvironmentMeta {
  const cpus = os.cpus();
  return {
    timestampIso: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuModel: cpus[0]?.model?.trim() ?? 'unknown',
    logicalCores: cpus.length,
    totalMemoryGb: round2(os.totalmem() / (1024 * 1024 * 1024)),
    ...extra,
  };
}

const SECRET_PATTERNS: Array<{ re: RegExp; replacement: string }> = [
  { re: /gsk_[A-Za-z0-9_-]{12,}/g, replacement: '[REDACTED_GROQ_KEY]' },
  { re: /nvapi-[A-Za-z0-9_-]{12,}/g, replacement: '[REDACTED_NVIDIA_KEY]' },
  { re: /sk-proj-[A-Za-z0-9_-]{12,}/g, replacement: '[REDACTED_OPENAI_KEY]' },
  { re: /sk-[A-Za-z0-9_-]{24,}/g, replacement: '[REDACTED_API_KEY]' },
  { re: /AIzaSy[A-Za-z0-9_-]{20,}/g, replacement: '[REDACTED_GEMINI_KEY]' },
  { re: /npg_[A-Za-z0-9_-]{10,}/g, replacement: '[REDACTED_NEON_PASS]' },
  { re: /Bearer\s+[A-Za-z0-9._-]{20,}/gi, replacement: 'Bearer [REDACTED_JWT]' },
  {
    re: /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:@/\s]+):([^@/\s]+)@/g,
    replacement: '$1[REDACTED]:[REDACTED]@',
  },
];

export function redactString(input: string): string {
  let out = input;
  for (const { re, replacement } of SECRET_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out;
}

export function sanitizeForJson(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForJson(item));
  }
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (
        /(api_?key|secret|password|auth_?token|access_?token|refresh_?token|jwt_?token|^token$|authorization|private_?key|database_url|redis_url)/i.test(
          k
        )
      ) {
        clean[k] = '[REDACTED]';
      } else {
        clean[k] = sanitizeForJson(v);
      }
    }
    return clean;
  }
  return value;
}

export function writeJsonProof(filename: string, payload: unknown): string {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const target = path.join(RESULTS_DIR, filename);
  const sanitized = sanitizeForJson(payload);
  fs.writeFileSync(target, `${JSON.stringify(sanitized, null, 2)}\n`, 'utf8');
  return target;
}
