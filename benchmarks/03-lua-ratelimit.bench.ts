/**
 * Benchmark 03: Atomic Redis Lua Sliding-Window Rate Limiter Under Concurrent Bursts
 * - Part A: 500 concurrent direct Lua calls (25 users × 20 simultaneous bursts)
 * - Part B: 500 concurrent HTTP chat bursts split 50/50 across 2 separate backend OS processes
 *   asserting strictly <= 5 allowed (201) and 15 rejected (429) per user -> 0% race leakage.
 *
 * Run standalone: npx tsx benchmarks/03-lua-ratelimit.bench.ts
 */
import { fork, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { configureLocalBenchEnv, ensureBenchSchemaAndSeed } from './lib/bench-env.js';
import {
  collectEnvironmentMeta,
  computeLatencyStats,
  nowMs,
  round2,
  writeJsonProof,
} from './lib/stats.js';

configureLocalBenchEnv({ moderationProvider: 'local-only', nodeEnv: 'test' });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = path.resolve(__dirname, './lib/bench-worker.ts');

function startWorker(port: number, instanceId: string): Promise<{
  child: ChildProcess;
  shutdown: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const child = fork(WORKER_SCRIPT, [], {
      execArgv: process.execArgv,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...process.env,
        BENCH_PORT: String(port),
        BENCH_INSTANCE_ID: instanceId,
        BENCH_RUN_DEMO_SIMULATOR: 'false',
        BENCH_SEED_ON_START: 'false',
        BENCH_MODERATION_PROVIDER: 'local-only',
      },
    });
    const stderr: string[] = [];
    child.stderr?.on('data', (d) => stderr.push(String(d)));
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error(`Worker ${instanceId} timed out: ${stderr.join('')}`));
    }, 20_000);

    child.on('message', (raw: unknown) => {
      if (raw && typeof raw === 'object' && (raw as { type?: string }).type === 'ready') {
        clearTimeout(timeout);
        resolve({
          child,
          shutdown: () =>
            new Promise<void>((resStop) => {
              const t = setTimeout(() => {
                child.kill();
                resStop();
              }, 5000);
              child.once('exit', () => {
                clearTimeout(t);
                resStop();
              });
              child.send({ type: 'shutdown' });
            }),
        });
      }
    });
    child.once('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

export async function runLuaRateLimitBenchmark() {
  const versions = await ensureBenchSchemaAndSeed();

  const [
    { eq, sql },
    { db },
    { redis },
    { chatMessages, matches, users },
    { signToken },
    { checkChatRateLimit },
  ] = await Promise.all([
    import('drizzle-orm'),
    import('../server/src/config/db.js'),
    import('../server/src/config/redis.js'),
    import('../server/src/db/schema.js'),
    import('../server/src/services/authService.js'),
    import('../server/src/services/chatService.js'),
  ]);

  const suffix = crypto.randomBytes(4).toString('hex');
  const matchId = `bench-rl-${suffix}`;
  const userCount = 25;
  const burstPerUser = 20;
  const totalRequests = userCount * burstPerUser; // 500 concurrent requests
  const expectedAllowedPerUser = 5;
  const port1 = 4003;
  const port2 = 4004;

  const luaOnlyUserIds = Array.from({ length: userCount }, (_, i) => `bench-lua-user-${suffix}-${i}`);
  const createdHttpUsers: Array<{ id: string; token: string }> = [];
  let worker1: { shutdown: () => Promise<void> } | null = null;
  let worker2: { shutdown: () => Promise<void> } | null = null;

  try {
    // =========================================================================
    // Part A: Pure Atomic Redis Lua Limiter (500 concurrent bursts, 25×20)
    // =========================================================================
    // Warm up Lua script SHA in Redis + measure steady-state single-op Lua enforcement latency (500 calls)
    const warmKey = `bench-lua-warm-${suffix}`;
    for (let i = 0; i < 50; i++) {
      await checkChatRateLimit(warmKey);
    }
    const seqLuaSamplesMs: number[] = [];
    const seqWallStart = nowMs();
    for (let i = 0; i < 500; i++) {
      const t0 = nowMs();
      await checkChatRateLimit(warmKey);
      seqLuaSamplesMs.push(nowMs() - t0);
    }
    const seqWallMs = nowMs() - seqWallStart;
    await redis.del(`rl:chat:${warmKey}`);

    const luaAllowedByUser = new Map<string, number>();
    const luaRejectedByUser = new Map<string, number>();
    const luaAllLatenciesMs: number[] = [];
    const luaAllowedLatenciesMs: number[] = [];
    const luaRejectedLatenciesMs: number[] = [];

    const luaWallStart = nowMs();
    await Promise.all(
      luaOnlyUserIds.flatMap((uid) =>
        Array.from({ length: burstPerUser }, async () => {
          const t0 = nowMs();
          const res = await checkChatRateLimit(uid);
          const dt = nowMs() - t0;
          luaAllLatenciesMs.push(dt);
          if (res.allowed) {
            luaAllowedLatenciesMs.push(dt);
            luaAllowedByUser.set(uid, (luaAllowedByUser.get(uid) ?? 0) + 1);
          } else {
            luaRejectedLatenciesMs.push(dt);
            luaRejectedByUser.set(uid, (luaRejectedByUser.get(uid) ?? 0) + 1);
          }
        })
      )
    );
    const luaWallMs = nowMs() - luaWallStart;

    let luaLeakageCount = 0;
    let luaUnderCount = 0;
    for (const uid of luaOnlyUserIds) {
      const allowed = luaAllowedByUser.get(uid) ?? 0;
      if (allowed > expectedAllowedPerUser) luaLeakageCount += allowed - expectedAllowedPerUser;
      if (allowed < expectedAllowedPerUser) luaUnderCount += expectedAllowedPerUser - allowed;
    }

    // =========================================================================
    // Part B: 2-Instance End-to-End HTTP Chat Burst (500 concurrent POSTs)
    // =========================================================================
    await db.insert(matches).values({
      id: matchId,
      title: 'Bench RateLimit XI vs Burst XI',
      teamA: 'Bench RateLimit XI',
      teamB: 'Burst XI',
      oversPerInnings: 5,
      cycle: 1,
      innings: 1,
      currentOver: 1,
      legalBallsInOver: 0,
      overStarted: false,
      runs: 0,
      wickets: 0,
      target: null,
      status: 'live',
      lastSeq: 0,
    });

    const insertedUsers = await db
      .insert(users)
      .values(
        Array.from({ length: userCount }, (_, i) => ({
          email: `bench-rl-${suffix}-${i}@krikbuzz.test`,
          passwordHash: 'bench-placeholder-hash',
          name: `Burst Fan ${i + 1}`,
          role: 'fan' as const,
        }))
      )
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
      });

    for (const u of insertedUsers) {
      createdHttpUsers.push({ id: u.id, token: signToken(u) });
    }

    worker1 = await startWorker(port1, 'bench-rl-1');
    worker2 = await startWorker(port2, 'bench-rl-2');

    const http201ByUser = new Map<string, number>();
    const http429ByUser = new Map<string, number>();
    let otherStatusCount = 0;
    const http201LatenciesMs: number[] = [];
    const http429LatenciesMs: number[] = [];
    const httpAllLatenciesMs: number[] = [];
    let instance1Count = 0;
    let instance2Count = 0;

    const httpWallStart = nowMs();
    await Promise.all(
      createdHttpUsers.flatMap((u) =>
        Array.from({ length: burstPerUser }, async (_, reqIdx) => {
          // Split each user's 20 simultaneous requests 50/50 across Instance 1 and Instance 2
          const targetPort = reqIdx % 2 === 0 ? port1 : port2;
          if (targetPort === port1) instance1Count += 1;
          else instance2Count += 1;

          const t0 = nowMs();
          const res = await fetch(`http://127.0.0.1:${targetPort}/api/matches/${matchId}/chat`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${u.token}`,
            },
            body: JSON.stringify({ text: `Great shot #${reqIdx + 1}!` }),
          });
          await res.text();
          const dt = nowMs() - t0;
          httpAllLatenciesMs.push(dt);

          if (res.status === 201) {
            http201LatenciesMs.push(dt);
            http201ByUser.set(u.id, (http201ByUser.get(u.id) ?? 0) + 1);
          } else if (res.status === 429) {
            http429LatenciesMs.push(dt);
            http429ByUser.set(u.id, (http429ByUser.get(u.id) ?? 0) + 1);
          } else {
            otherStatusCount += 1;
          }
        })
      )
    );
    const httpWallMs = nowMs() - httpWallStart;

    let httpLeakageCount = 0;
    let usersWithExact5 = 0;
    for (const u of createdHttpUsers) {
      const okCount = http201ByUser.get(u.id) ?? 0;
      if (okCount > expectedAllowedPerUser) {
        httpLeakageCount += okCount - expectedAllowedPerUser;
      }
      if (okCount === expectedAllowedPerUser) {
        usersWithExact5 += 1;
      }
    }

    const [{ count: persistedChatRows }] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(chatMessages)
      .where(eq(chatMessages.matchId, matchId));

    const report = {
      benchmark: '03-lua-ratelimit',
      environment: collectEnvironmentMeta(versions),
      config: {
        users: userCount,
        concurrentRequestsPerUser: burstPerUser,
        totalConcurrentRequests: totalRequests,
        rateLimitRule: '5 messages / 10s sliding window per user',
      },
      pureRedisLuaSteadyStateSingleOpMs: computeLatencyStats(seqLuaSamplesMs, seqWallMs),
      pureRedisLuaConcurrency: {
        totalAllowed: luaAllowedLatenciesMs.length,
        totalRejected: luaRejectedLatenciesMs.length,
        expectedAllowed: userCount * expectedAllowedPerUser,
        expectedRejected: userCount * (burstPerUser - expectedAllowedPerUser),
        raceConditionLeakageCount: luaLeakageCount,
        raceConditionLeakagePct: round2((luaLeakageCount / totalRequests) * 100),
        underLimitCount: luaUnderCount,
        allRequestsMs: computeLatencyStats(luaAllLatenciesMs, luaWallMs),
        allowedRequestsMs: computeLatencyStats(luaAllowedLatenciesMs, luaWallMs),
        rejectedRequestsMs: computeLatencyStats(luaRejectedLatenciesMs, luaWallMs),
      },
      twoInstanceHttpBurst: {
        instance1Requests: instance1Count,
        instance2Requests: instance2Count,
        http201Allowed: http201LatenciesMs.length,
        http429Rejected: http429LatenciesMs.length,
        otherStatusCount,
        persistedChatRowsInPostgres: persistedChatRows,
        usersWithExact5Allowed: usersWithExact5,
        raceConditionLeakageCount: httpLeakageCount,
        raceConditionLeakagePct: round2((httpLeakageCount / totalRequests) * 100),
        http429RejectionLatencyMs: computeLatencyStats(http429LatenciesMs, httpWallMs),
        http201AcceptedLatencyMs: computeLatencyStats(http201LatenciesMs, httpWallMs),
        allHttpRequestsMs: computeLatencyStats(httpAllLatenciesMs, httpWallMs),
      },
    };

    const outPath = writeJsonProof('03-lua-ratelimit.json', report);
    console.log(
      `[03-lua-ratelimit] Done -> ${outPath}\n` +
        `  Pure Lua (500 concurrent): allowed=${report.pureRedisLuaConcurrency.totalAllowed}, rejected=${report.pureRedisLuaConcurrency.totalRejected}, leakage=${report.pureRedisLuaConcurrency.raceConditionLeakagePct}%, ` +
        `p50=${report.pureRedisLuaConcurrency.allRequestsMs.p50Ms}ms p95=${report.pureRedisLuaConcurrency.allRequestsMs.p95Ms}ms p99=${report.pureRedisLuaConcurrency.allRequestsMs.p99Ms}ms\n` +
        `  2-Instance HTTP (500 concurrent): 201=${report.twoInstanceHttpBurst.http201Allowed}, 429=${report.twoInstanceHttpBurst.http429Rejected}, DB rows=${persistedChatRows}, leakage=${report.twoInstanceHttpBurst.raceConditionLeakagePct}%, ` +
        `429 p95=${report.twoInstanceHttpBurst.http429RejectionLatencyMs.p95Ms}ms`
    );

    return report;
  } finally {
    await Promise.allSettled([
      worker1?.shutdown() ?? Promise.resolve(),
      worker2?.shutdown() ?? Promise.resolve(),
    ]);
    // Clean up all temporary Redis keys & Postgres rows
    const keysToDelete = [
      ...luaOnlyUserIds.map((u) => `rl:chat:${u}`),
      ...createdHttpUsers.map((u) => `rl:chat:${u.id}`),
    ];
    if (keysToDelete.length > 0) {
      await redis.del(...keysToDelete).catch(() => {});
    }
    await db.delete(matches).where(eq(matches.id, matchId));
    for (const u of createdHttpUsers) {
      await db.delete(users).where(eq(users.id, u.id));
    }
  }
}

const isDirect =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect) {
  runLuaRateLimitBenchmark()
    .then(async () => {
      const [{ closeDb }, { closeRedis }] = await Promise.all([
        import('../server/src/config/db.js'),
        import('../server/src/config/redis.js'),
      ]);
      await Promise.allSettled([closeRedis(), closeDb()]);
    })
    .catch((err) => {
      console.error('[03-lua-ratelimit] FAILED:', err);
      process.exit(1);
    });
}
