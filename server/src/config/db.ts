import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from './env.js';
import * as schema from '../db/schema.js';

function shouldEnableSsl(url: string): boolean {
  return (
    url.includes('sslmode=require') ||
    url.includes('sslmode=verify-full') ||
    url.includes('.neon.tech')
  );
}

function normalizeConnectionString(rawUrl: string): string {
  // Prevent pg v8 sslmode=require deprecation warning while preserving libpq semantics
  if (rawUrl.includes('sslmode=require') && !rawUrl.includes('uselibpqcompat=')) {
    const sep = rawUrl.includes('?') ? '&' : '?';
    return `${rawUrl}${sep}uselibpqcompat=true`;
  }
  return rawUrl;
}

export const pool = new Pool({
  connectionString: normalizeConnectionString(env.DATABASE_URL),
  ssl: shouldEnableSsl(env.DATABASE_URL) ? { rejectUnauthorized: false } : undefined,
  max: 12,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 15_000,
  query_timeout: 20_000,
  statement_timeout: 20_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
});

export function sanitizeDbLogMessage(message: string): string {
  return message
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:@/\s]+):([^@/\s]+)@/g, '$1***:***@')
    .replace(/(password=)([^&\s]+)/gi, '$1***');
}

// Handle errors on idle pool clients
pool.on('error', (err) => {
  console.error(
    '[db] Idle Postgres pool client error (recovered automatically):',
    sanitizeDbLogMessage(err.message)
  );
});

// CRITICAL: Also attach an error listener to EVERY checked-out client so a mid-query
// network drop / Wi-Fi toggle (ECONNRESET) rejects the query promise cleanly instead
// of throwing an uncaught EventEmitter 'error' that crashes the Node process.
pool.on('connect', (client) => {
  client.on('error', (err) => {
    console.error(
      '[db] Active Postgres client socket error (handled):',
      sanitizeDbLogMessage(err.message)
    );
  });
});

export const db = drizzle(pool, { schema });

const TRANSIENT_DB_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ECONNREFUSED',
  '57P01', // Postgres admin_shutdown
  '57P03', // Postgres cannot_connect_now
  '08006', // Postgres connection_failure
  '08001', // Postgres sqlclient_unable_to_establish_sqlconnection
]);

export function extractErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}

export function isTransientDbError(err: unknown): boolean {
  const code = extractErrorCode(err);
  if (code && TRANSIENT_DB_CODES.has(code)) return true;
  if (err instanceof Error) {
    return /ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|Connection terminated unexpectedly/i.test(
      err.message
    );
  }
  return false;
}

/**
 * Lightweight retry wrapper for Neon Postgres reads on transient DNS/network hiccups.
 * Retries up to 2 times with 200ms and 500ms backoff.
 */
export async function withDbRetry<T>(
  fn: () => Promise<T>,
  delaysMs: readonly number[] = [200, 500]
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= delaysMs.length || !isTransientDbError(err)) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]));
    }
  }
  throw lastErr;
}

export async function checkDbHealth(): Promise<boolean> {
  try {
    const res = await pool.query('SELECT 1 AS ok');
    return res.rowCount === 1;
  } catch {
    return false;
  }
}

export async function closeDb(): Promise<void> {
  await pool.end();
}
