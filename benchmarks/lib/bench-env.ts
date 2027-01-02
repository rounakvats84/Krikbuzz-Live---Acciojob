import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_BENCH_DATABASE_URL =
  'postgresql://krikbuzz_bench:benchpass@127.0.0.1:15433/krikbuzz_bench';
export const DEFAULT_BENCH_REDIS_URL = 'redis://127.0.0.1:6380';

/**
 * Sets local Docker Postgres & Redis overrides in process.env BEFORE importing
 * any module from `server/src/` (since `server/src/config/env.ts` loads `.env`
 * without overriding already-defined process.env variables).
 *
 * This guarantees 100% fair loopback benchmarking against local PostgreSQL 16
 * and Redis 7 without touching `.env`, Neon quotas, or production infrastructure.
 */
export function configureLocalBenchEnv(options: {
  moderationProvider?: 'local-only' | 'openai' | 'llm-fast';
  nodeEnv?: 'development' | 'test' | 'production';
} = {}): { databaseUrl: string; redisUrl: string } {
  const databaseUrl = process.env.BENCH_DATABASE_URL || DEFAULT_BENCH_DATABASE_URL;
  const redisUrl = process.env.BENCH_REDIS_URL || DEFAULT_BENCH_REDIS_URL;

  process.env.DATABASE_URL = databaseUrl;
  process.env.REDIS_URL = redisUrl;
  process.env.NODE_ENV = options.nodeEnv ?? 'test';
  process.env.RUN_DEMO_SIMULATOR = 'false';
  process.env.MODERATION_PROVIDER = options.moderationProvider ?? 'local-only';
  process.env.JWT_SECRET =
    process.env.BENCH_JWT_SECRET ||
    'bench-local-only-jwt-secret-0123456789abcdef0123456789abcdef';

  return { databaseUrl, redisUrl };
}

export async function ensureBenchSchemaAndSeed(): Promise<{
  postgresVersion: string;
  redisVersion: string;
}> {
  const [{ migrate }, { db, pool }, { redis }, { ensureSeedData }] = await Promise.all([
    import('drizzle-orm/node-postgres/migrator'),
    import('../../server/src/config/db.js'),
    import('../../server/src/config/redis.js'),
    import('../../server/src/db/seed.js'),
  ]);

  const migrationsFolder = path.resolve(__dirname, '../../server/drizzle');
  await migrate(db, { migrationsFolder });
  await ensureSeedData();

  const pgRes = await pool.query<{ version: string }>('SELECT version()');
  const pgFull = pgRes.rows[0]?.version ?? 'PostgreSQL (unknown)';
  const pgShort = pgFull.split(' on ')[0]?.trim() ?? pgFull;

  const redisInfo = await redis.info('server');
  const redisMatch = redisInfo.match(/redis_version:([^\r\n]+)/);
  const redisVersion = redisMatch ? `Redis ${redisMatch[1]!.trim()}` : 'Redis (unknown)';

  return {
    postgresVersion: pgShort,
    redisVersion,
  };
}
