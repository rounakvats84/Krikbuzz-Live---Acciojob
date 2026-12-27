import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { closeDb, db, pool, sanitizeDbLogMessage } from '../config/db.js';
import { ensureSeedData } from './seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BOOTSTRAP_ADVISORY_LOCK_KEY = 74829104;

async function waitForPostgres(maxAttempts = 15): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      if (attempt === maxAttempts) {
        throw err;
      }
      const msg = err instanceof Error ? sanitizeDbLogMessage(err.message) : String(err);
      console.warn(
        `[bootstrap] Waiting for Postgres (attempt ${attempt}/${maxAttempts}): ${msg}`
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

async function runBootstrap(): Promise<void> {
  await waitForPostgres();

  // Acquire a session-level PostgreSQL advisory lock so concurrent replicas
  // (e.g., backend-1 + backend-2 booting together in Docker Compose) never race on migrations or seed.
  const lockClient = await pool.connect();
  try {
    await lockClient.query('SELECT pg_advisory_lock($1)', [BOOTSTRAP_ADVISORY_LOCK_KEY]);
    const migrationsFolder = path.resolve(__dirname, '../../drizzle');
    console.log(`[bootstrap] Running Drizzle migrations from ${migrationsFolder}...`);
    await migrate(db, { migrationsFolder });
    console.log('[bootstrap] Running idempotent seed...');
    await ensureSeedData();
    console.log('[bootstrap] Database migrations and seed are up to date.');
  } finally {
    await lockClient
      .query('SELECT pg_advisory_unlock($1)', [BOOTSTRAP_ADVISORY_LOCK_KEY])
      .catch(() => {});
    lockClient.release();
  }
}

runBootstrap()
  .catch((err) => {
    const msg = err instanceof Error ? sanitizeDbLogMessage(err.message) : String(err);
    console.error('[bootstrap] Fatal bootstrap error:', msg);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb().catch(() => {});
  });
