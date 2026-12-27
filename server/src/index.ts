import { createAppServer } from './app.js';
import { closeDb } from './config/db.js';
import { env } from './config/env.js';
import { closeRedis } from './config/redis.js';

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

function isTransientNetworkError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  return typeof code === 'string' && TRANSIENT_NETWORK_CODES.has(code);
}

process.on('uncaughtException', (err) => {
  if (isTransientNetworkError(err)) {
    console.error('[krikbuzz-server] Recovered from transient network error:', err.message);
    return;
  }
  console.error('[krikbuzz-server] Fatal uncaught exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error(
    '[krikbuzz-server] Unhandled promise rejection:',
    reason instanceof Error ? reason.message : reason
  );
});

async function main(): Promise<void> {
  const bundle = createAppServer({
    runDemoSimulator: env.RUN_DEMO_SIMULATOR,
    demoTickMs: env.DEMO_TICK_MS,
    instanceId: env.INSTANCE_ID,
  });

  const port = await bundle.start(env.PORT);
  console.log(
    `[krikbuzz-server] Listening on http://0.0.0.0:${port} (local: http://localhost:${port}) | instance=${bundle.instanceId} | demoSimulator=${env.RUN_DEMO_SIMULATOR}`
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[krikbuzz-server] Received ${signal}, shutting down gracefully...`);
    await bundle.stop();
    await Promise.allSettled([closeRedis(), closeDb()]);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[krikbuzz-server] Fatal startup error:', err);
  process.exit(1);
});
