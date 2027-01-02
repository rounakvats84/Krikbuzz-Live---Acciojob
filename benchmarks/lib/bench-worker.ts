/**
 * Ephemeral multi-instance benchmark worker process.
 * Boots the unmodified `createAppServer` from `server/src/app.ts` inside an
 * isolated OS process so 2-instance Redis Pub/Sub fan-out and memory RSS are
 * measured authentically without modifying any application source code.
 */
import { configureLocalBenchEnv } from './bench-env.js';

configureLocalBenchEnv({
  moderationProvider:
    (process.env.BENCH_MODERATION_PROVIDER as 'local-only' | 'openai' | 'llm-fast') ??
    'local-only',
  nodeEnv: 'test',
});

const port = Number(process.env.BENCH_PORT || 4001);
const instanceId = process.env.BENCH_INSTANCE_ID || `bench-${port}`;
const runDemoSimulator = process.env.BENCH_RUN_DEMO_SIMULATOR === 'true';
const seedOnStart = process.env.BENCH_SEED_ON_START === 'true';

async function startWorker(): Promise<void> {
  const [{ createAppServer }, { closeDb }, { closeRedis }] = await Promise.all([
    import('../../server/src/app.js'),
    import('../../server/src/config/db.js'),
    import('../../server/src/config/redis.js'),
  ]);

  const bundle = createAppServer({
    runDemoSimulator,
    instanceId,
    seedOnStart,
    demoTickMs: Number(process.env.BENCH_DEMO_TICK_MS || 3000),
  });

  const boundPort = await bundle.start(port);

  const send = (msg: Record<string, unknown>) => {
    if (typeof process.send === 'function') {
      process.send(msg);
    }
  };

  process.on('message', async (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as { type?: string; matchId?: string; requestId?: string };

    if (msg.type === 'stats') {
      const mem = process.memoryUsage();
      send({
        type: 'stats',
        requestId: msg.requestId,
        pid: process.pid,
        instanceId,
        port: boundPort,
        connectedClients: msg.matchId ? bundle.wsHub.getConnectedCount(msg.matchId) : 0,
        memory: {
          rssBytes: mem.rss,
          heapUsedBytes: mem.heapUsed,
          heapTotalBytes: mem.heapTotal,
          externalBytes: mem.external,
        },
      });
    } else if (msg.type === 'shutdown') {
      await bundle.stop();
      await Promise.allSettled([closeRedis(), closeDb()]);
      send({ type: 'stopped', instanceId });
      process.exit(0);
    }
  });

  const mem = process.memoryUsage();
  send({
    type: 'ready',
    pid: process.pid,
    instanceId,
    port: boundPort,
    memory: {
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      heapTotalBytes: mem.heapTotal,
      externalBytes: mem.external,
    },
  });
}

startWorker().catch((err) => {
  console.error(`[bench-worker:${instanceId}] Fatal error:`, err);
  process.exit(1);
});
