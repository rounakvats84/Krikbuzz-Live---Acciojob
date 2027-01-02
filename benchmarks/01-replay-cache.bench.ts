/**
 * Benchmark 01: Redis ZSET Hot Replay Cache vs. PostgreSQL Direct Query (A/B Proof)
 * + PostgreSQL EXPLAIN (ANALYZE, BUFFERS) Index Verification
 * + Atomic Redis Lua G2 Summary Merge, Distributed Lock Overhead & Retention Sweep Bound
 *
 * Run standalone: npx tsx benchmarks/01-replay-cache.bench.ts
 */
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { configureLocalBenchEnv, ensureBenchSchemaAndSeed } from './lib/bench-env.js';
import {
  collectEnvironmentMeta,
  computeLatencyStats,
  nowMs,
  percentReduction,
  round2,
  round3,
  writeJsonProof,
} from './lib/stats.js';

configureLocalBenchEnv({ moderationProvider: 'local-only', nodeEnv: 'test' });

function extractExplainSummary(planJson: unknown): {
  nodeTypes: string[];
  indexesUsed: string[];
  hasSeqScan: boolean;
  planningTimeMs: number;
  executionTimeMs: number;
  sharedHitBlocks: number;
  sharedReadBlocks: number;
} {
  const arr = planJson as Array<{
    Plan: Record<string, unknown>;
    'Planning Time'?: number;
    'Execution Time'?: number;
  }>;
  const root = arr[0];
  const nodeTypes: string[] = [];
  const indexesUsed: string[] = [];
  let sharedHitBlocks = 0;
  let sharedReadBlocks = 0;

  const walk = (node: Record<string, unknown> | undefined) => {
    if (!node) return;
    if (typeof node['Node Type'] === 'string') nodeTypes.push(node['Node Type']);
    if (typeof node['Index Name'] === 'string') indexesUsed.push(node['Index Name']);
    if (typeof node['Shared Hit Blocks'] === 'number') {
      sharedHitBlocks += node['Shared Hit Blocks'];
    }
    if (typeof node['Shared Read Blocks'] === 'number') {
      sharedReadBlocks += node['Shared Read Blocks'];
    }
    if (Array.isArray(node['Plans'])) {
      for (const child of node['Plans']) {
        walk(child as Record<string, unknown>);
      }
    }
  };

  walk(root?.Plan);

  return {
    nodeTypes,
    indexesUsed,
    hasSeqScan: nodeTypes.some((t) => t === 'Seq Scan'),
    planningTimeMs: round3(root?.['Planning Time'] ?? 0),
    executionTimeMs: round3(root?.['Execution Time'] ?? 0),
    sharedHitBlocks,
    sharedReadBlocks,
  };
}

export async function runReplayCacheBenchmark() {
  const versions = await ensureBenchSchemaAndSeed();

  const [
    { and, asc, eq, sql },
    { db, pool },
    {
      clearHotBalls,
      getBallsZsetKey,
      redis,
      updateCachedMatchInningsSummary,
      warmHotReplayCache,
      withMatchLock,
    },
    { balls, matches, predictions, users },
    { runRetentionSweep },
    { defaultFetchReplay, serializeBall, serializeMatch },
  ] = await Promise.all([
    import('drizzle-orm'),
    import('../server/src/config/db.js'),
    import('../server/src/config/redis.js'),
    import('../server/src/db/schema.js'),
    import('../server/src/engine/ballProcessor.js'),
    import('../server/src/ws/wsHub.js'),
  ]);

  const suffix = crypto.randomBytes(4).toString('hex');
  const matchId = `bench-replay-${suffix}`;
  const activeCycle = 5;
  const activeCycleBallCount = 240; // Realistic 40-over active cycle within 300-ball ZSET window
  const historicalCycleBallCount = 60; // 15 balls each in Cycles 1..4 to exercise composite index & retention
  const warmupIterations = 50;
  const timedIterations = 500;
  const createdUserIds: string[] = [];
  const backgroundMatchIds: string[] = [];

  try {
    // 0. Seed 5,000 realistic background ball rows across 10 archive matches so PostgreSQL's
    //    query planner reflects real multi-match cardinality and selects our B-tree indexes.
    const bgMatchCount = 10;
    const bgBallsPerMatch = 500;
    const bgMatchRows = Array.from({ length: bgMatchCount }, (_, idx) => {
      const id = `bench-bg-${suffix}-${idx}`;
      backgroundMatchIds.push(id);
      return {
        id,
        title: `Archive Match ${idx + 1}`,
        teamA: 'Archive A',
        teamB: 'Archive B',
        oversPerInnings: 20,
        cycle: 1,
        innings: 1,
        currentOver: 1,
        legalBallsInOver: 0,
        overStarted: false,
        runs: 100,
        wickets: 2,
        target: null,
        status: 'completed' as const,
        lastSeq: bgBallsPerMatch,
      };
    });
    await db.insert(matches).values(bgMatchRows);

    for (const bgId of backgroundMatchIds) {
      const rows = Array.from({ length: bgBallsPerMatch }, (_, i) => ({
        matchId: bgId,
        cycle: (i % 5) + 1,
        seq: i + 1,
        innings: 1,
        over: (i % 20) + 1,
        ballInOver: (i % 6) + 1,
        legalBallNumber: (i % 6) + 1,
        isLegal: true,
        runsOffBat: i % 4,
        extrasRuns: 0,
        totalRuns: i % 4,
        extrasType: null,
        isWicket: false,
        wicketType: null,
        batter: 'Archive Batter',
        bowler: 'Archive Bowler',
        scoreAfter: {
          runs: i + 1,
          wickets: 0,
          oversDisplay: '0.1',
          target: null,
          innings: 1,
          status: 'live' as const,
        },
        commentary: null,
      }));
      await db.insert(balls).values(rows);
    }

    // 1. Seed isolated match in Cycle 5 with 300 total balls (60 historical + 240 active cycle)
    const lastSeq = historicalCycleBallCount + activeCycleBallCount;
    await db.insert(matches).values({
      id: matchId,
      title: 'Bench XI vs Replay XI',
      teamA: 'Bench XI',
      teamB: 'Replay XI',
      oversPerInnings: 20,
      cycle: activeCycle,
      innings: 2,
      currentOver: 20,
      legalBallsInOver: 0,
      overStarted: false,
      runs: 184,
      wickets: 4,
      target: 192,
      status: 'live',
      lastSeq,
    });

    const ballInserts: Array<typeof balls.$inferInsert> = [];
    let seqCounter = 0;

    // Cycles 1..4 (15 balls each = 60 historical balls)
    for (let c = 1; c < activeCycle; c++) {
      for (let i = 0; i < 15; i++) {
        seqCounter += 1;
        const over = Math.floor(i / 6) + 1;
        const legalBallNumber = (i % 6) + 1;
        ballInserts.push({
          matchId,
          cycle: c,
          seq: seqCounter,
          innings: 1,
          over,
          ballInOver: legalBallNumber,
          legalBallNumber,
          isLegal: true,
          runsOffBat: i % 4 === 0 ? 4 : 1,
          extrasRuns: 0,
          totalRuns: i % 4 === 0 ? 4 : 1,
          extrasType: null,
          isWicket: false,
          wicketType: null,
          batter: 'V. Kohli',
          bowler: 'J. Bumrah',
          scoreAfter: {
            runs: (i + 1) * 2,
            wickets: 0,
            oversDisplay: `${over - 1}.${legalBallNumber}`,
            target: null,
            innings: 1,
            status: 'live',
          },
          commentary: 'Crisp stroke into the gap for runs.',
        });
      }
    }

    // Active Cycle 5 (240 balls across Innings 1 & 2)
    for (let i = 0; i < activeCycleBallCount; i++) {
      seqCounter += 1;
      const innings = i < 120 ? 1 : 2;
      const idxInInn = i % 120;
      const over = Math.floor(idxInInn / 6) + 1;
      const legalBallNumber = (idxInInn % 6) + 1;
      const isFour = i % 7 === 0;
      const isSix = i % 13 === 0;
      const runs = isSix ? 6 : isFour ? 4 : i % 3;
      ballInserts.push({
        matchId,
        cycle: activeCycle,
        seq: seqCounter,
        innings,
        over,
        ballInOver: legalBallNumber,
        legalBallNumber,
        isLegal: true,
        runsOffBat: runs,
        extrasRuns: 0,
        totalRuns: runs,
        extrasType: null,
        isWicket: i % 29 === 28,
        wicketType: i % 29 === 28 ? 'caught' : null,
        batter: innings === 1 ? 'R. Sharma' : 'V. Kohli',
        bowler: innings === 1 ? 'M. Starc' : 'J. Bumrah',
        scoreAfter: {
          runs: (idxInInn + 1) + 10,
          wickets: Math.floor(idxInInn / 30),
          oversDisplay: `${over - 1}.${legalBallNumber}`,
          target: innings === 2 ? 192 : null,
          innings,
          status: 'live',
        },
        commentary: isSix
          ? 'Smashed cleanly over long-on for a towering six!'
          : isFour
            ? 'Threaded through extra cover for a crisp boundary.'
            : 'Worked neatly into the leg side.',
      });
    }

    await db.insert(balls).values(ballInserts);

    // Seed 50 benchmark users & 250 predictions on target match + 1,000 background predictions
    const userRows = await db
      .insert(users)
      .values(
        Array.from({ length: 50 }, (_, idx) => ({
          email: `bench-replay-${suffix}-${idx}@krikbuzz.test`,
          passwordHash: 'bench-placeholder-hash',
          name: `Bench Fan ${idx + 1}`,
          role: 'fan' as const,
        }))
      )
      .returning({ id: users.id });
    for (const u of userRows) createdUserIds.push(u.id);

    const predInserts: Array<typeof predictions.$inferInsert> = [];
    for (let uIdx = 0; uIdx < userRows.length; uIdx++) {
      const uid = userRows[uIdx]!.id;
      for (const cyc of [1, 2, 4, 5, 6]) {
        predInserts.push({
          matchId,
          cycle: cyc,
          userId: uid,
          innings: cyc === 5 ? 2 : 1,
          over: cyc === 5 ? 20 : 1,
          bucket: uIdx % 3 === 0 ? '0-5' : uIdx % 3 === 1 ? '6-10' : '11+',
          pointsAwarded: cyc < 5 ? 10 : 0,
          status: cyc < 5 ? 'scored' : 'pending',
        });
      }
      // Background predictions across archive matches so predictions table has 1,250+ rows
      for (let mIdx = 0; mIdx < backgroundMatchIds.length; mIdx++) {
        for (const ov of [1, 2]) {
          predInserts.push({
            matchId: backgroundMatchIds[mIdx]!,
            cycle: 1,
            userId: uid,
            innings: 1,
            over: ov,
            bucket: '6-10',
            pointsAwarded: 10,
            status: 'scored',
          });
        }
      }
    }
    await db.insert(predictions).values(predInserts);

    // Update Postgres planner statistics so EXPLAIN ANALYZE reflects real index choices
    await pool.query('ANALYZE matches');
    await pool.query('ANALYZE balls');
    await pool.query('ANALYZE predictions');

    // Load authoritative rows and warm Redis hot replay cache via exact app function
    const [matchRow] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);
    const activeRows = await db
      .select()
      .from(balls)
      .where(and(eq(balls.matchId, matchId), eq(balls.cycle, activeCycle)))
      .orderBy(asc(balls.seq));

    const serializedMatch = serializeMatch(matchRow!);
    const serializedActive = activeRows.map(serializeBall);
    await warmHotReplayCache(
      matchId,
      serializedMatch,
      serializedActive.map((b) => ({ seq: b.seq, serialized: JSON.stringify(b) }))
    );

    // Helper: Baseline Direct PostgreSQL Replay (exact 2 queries from defaultFetchReplay fallback)
    async function directPostgresReplay(since: number) {
      const [m] = await db
        .select()
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1);
      if (!m) return null;
      const rows = await db
        .select()
        .from(balls)
        .where(and(eq(balls.matchId, matchId), eq(balls.cycle, m.cycle)))
        .orderBy(asc(balls.seq));
      const serialized = rows.map(serializeBall);
      return since > 0 ? serialized.filter((b) => b.seq > since) : serialized;
    }

    async function benchmarkOp(fn: () => Promise<unknown>) {
      for (let i = 0; i < warmupIterations; i++) {
        await fn();
      }
      const samples: number[] = [];
      const wallStart = nowMs();
      for (let i = 0; i < timedIterations; i++) {
        const t0 = nowMs();
        await fn();
        samples.push(nowMs() - t0);
      }
      return computeLatencyStats(samples, nowMs() - wallStart);
    }

    // Scenario A: Incremental Catch-Up (since = lastSeq - 20 -> 20 missed balls)
    const sinceIncremental = lastSeq - 20;
    const pgIncremental = await benchmarkOp(() => directPostgresReplay(sinceIncremental));
    const redisIncrementalAppPath = await benchmarkOp(async () => {
      const res = await defaultFetchReplay(matchId, sinceIncremental);
      if (!res || res.balls.length !== 20) {
        throw new Error(`Expected 20 missed balls, got ${res?.balls.length}`);
      }
    });
    const ballsKey = getBallsZsetKey(matchId);
    const redisZrangeByScorePure = await benchmarkOp(async () => {
      const raw = await redis.zrangebyscore(ballsKey, `(${sinceIncremental}`, '+inf');
      if (raw.length !== 20) {
        throw new Error(`Expected 20 ZRANGEBYSCORE entries, got ${raw.length}`);
      }
      return raw.map((s) => JSON.parse(s));
    });

    // Scenario B: Fresh Join (since = 0 -> full 240-ball active cycle)
    const pgFreshJoin = await benchmarkOp(() => directPostgresReplay(0));
    const redisFreshJoin = await benchmarkOp(async () => {
      const res = await defaultFetchReplay(matchId, 0);
      if (!res || res.balls.length !== activeCycleBallCount) {
        throw new Error(`Expected ${activeCycleBallCount} balls, got ${res?.balls.length}`);
      }
    });

    // Scenario C: Already Caught-Up Reconnect (since = lastSeq -> 0 missed balls, Redis Fast Path 1)
    const pgUpToDate = await benchmarkOp(() => directPostgresReplay(lastSeq));
    const redisUpToDate = await benchmarkOp(async () => {
      const res = await defaultFetchReplay(matchId, lastSeq);
      if (!res || res.balls.length !== 0) {
        throw new Error(`Expected 0 missed balls, got ${res?.balls.length}`);
      }
    });

    // Bonus Micro-Benchmarks: Atomic Redis Lua G2 Summary Merge & Per-Match Distributed Lock
    const luaG2Merge = await benchmarkOp(() =>
      updateCachedMatchInningsSummary(matchId, activeCycle, 1, 'Bench XI scored 191/5 in 20.0 overs.', [
        { title: 'Top Scorer', detail: 'R. Sharma hit 68 off 39 balls.', seq: 100, ballLabel: 'Ov 6.4 · #100' },
        { title: 'Key Wicket', detail: 'M. Starc struck in Over 12.', seq: 132, ballLabel: 'Ov 11.6 · #132' },
        { title: 'Biggest Over', detail: 'Over 19 yielded 18 runs.', seq: 174, ballLabel: 'Ov 18.6 · #174' },
      ])
    );

    const lockSamples: number[] = [];
    for (let i = 0; i < 20; i++) {
      await withMatchLock(matchId, async () => {});
    }
    const lockWallStart = nowMs();
    for (let i = 0; i < 200; i++) {
      const t0 = nowMs();
      await withMatchLock(matchId, async () => {});
      lockSamples.push(nowMs() - t0);
    }
    const matchLockOverhead = computeLatencyStats(lockSamples, nowMs() - lockWallStart);

    // PostgreSQL EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
    const explainBalls = await pool.query(
      'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC',
      [matchId, activeCycle]
    );
    const explainPredUnique = await pool.query(
      'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM predictions WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4 AND user_id = $5',
      [matchId, activeCycle, 2, 20, createdUserIds[0]]
    );
    const explainPredSettle = await pool.query(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM predictions WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4 AND status = 'pending'",
      [matchId, activeCycle, 2, 20]
    );

    // Retention Sweep Storage Bound Verification (Cycle 5 sweep prunes Cycles 1..2, preserves 3..5 + pre-submitted Cycle 6)
    const [{ count: ballsBeforeSweep }] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(balls)
      .where(eq(balls.matchId, matchId));
    const [{ count: predsBeforeSweep }] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(predictions)
      .where(eq(predictions.matchId, matchId));

    await runRetentionSweep(matchId, activeCycle);

    const [{ count: ballsAfterSweep }] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(balls)
      .where(eq(balls.matchId, matchId));
    const [{ count: predsAfterSweep }] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(predictions)
      .where(eq(predictions.matchId, matchId));
    const [{ count: cycle6Preserved }] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(predictions)
      .where(and(eq(predictions.matchId, matchId), eq(predictions.cycle, 6)));

    const report = {
      benchmark: '01-replay-cache',
      environment: collectEnvironmentMeta(versions),
      config: {
        activeCycleBallCount,
        historicalCycleBallCount,
        warmupIterations,
        timedIterations,
        databaseTarget: 'local-docker-postgres-16',
        redisTarget: 'local-docker-redis-7',
      },
      scenarios: {
        incrementalCatchup20Balls: {
          postgresDirect: pgIncremental,
          redisHotReplayAppPath: redisIncrementalAppPath,
          redisZrangeByScorePure,
          appPathReductionPct: {
            p50: percentReduction(pgIncremental.p50Ms, redisIncrementalAppPath.p50Ms),
            p95: percentReduction(pgIncremental.p95Ms, redisIncrementalAppPath.p95Ms),
            mean: percentReduction(pgIncremental.meanMs, redisIncrementalAppPath.meanMs),
          },
          zrangeByScoreReductionPct: {
            p50: percentReduction(pgIncremental.p50Ms, redisZrangeByScorePure.p50Ms),
            p95: percentReduction(pgIncremental.p95Ms, redisZrangeByScorePure.p95Ms),
            mean: percentReduction(pgIncremental.meanMs, redisZrangeByScorePure.meanMs),
          },
        },
        freshJoin240Balls: {
          postgresDirect: pgFreshJoin,
          redisHotReplayAppPath: redisFreshJoin,
          reductionPct: {
            p50: percentReduction(pgFreshJoin.p50Ms, redisFreshJoin.p50Ms),
            p95: percentReduction(pgFreshJoin.p95Ms, redisFreshJoin.p95Ms),
            mean: percentReduction(pgFreshJoin.meanMs, redisFreshJoin.meanMs),
          },
        },
        alreadySyncedReconnect0Missed: {
          postgresDirect: pgUpToDate,
          redisFastPath1: redisUpToDate,
          reductionPct: {
            p50: percentReduction(pgUpToDate.p50Ms, redisUpToDate.p50Ms),
            p95: percentReduction(pgUpToDate.p95Ms, redisUpToDate.p95Ms),
            mean: percentReduction(pgUpToDate.meanMs, redisUpToDate.meanMs),
          },
        },
      },
      microBenchmarks: {
        atomicRedisLuaG2SummaryMerge: luaG2Merge,
        perMatchDistributedLockRoundTrip: matchLockOverhead,
      },
      postgresExplainAnalyze: {
        ballsByMatchCycleSeq: extractExplainSummary(explainBalls.rows[0]?.['QUERY PLAN']),
        predictionsUniqueUserOver: extractExplainSummary(explainPredUnique.rows[0]?.['QUERY PLAN']),
        predictionsPendingSettlement: extractExplainSummary(explainPredSettle.rows[0]?.['QUERY PLAN']),
      },
      retentionSweepProof: {
        ballsBeforeSweep,
        ballsAfterSweep,
        ballsPruned: ballsBeforeSweep - ballsAfterSweep,
        predictionsBeforeSweep: predsBeforeSweep,
        predictionsAfterSweep: predsAfterSweep,
        preSubmittedNextCyclePredictionsPreserved: cycle6Preserved,
        boundedActiveWindowNote:
          'At 1 ball / 3s (~28,800 balls/day, ~480 cycles/day), retention sweep caps demo table size to <= 3 recent cycles (~180 balls) vs ~1.15M unbounded rows over 40 days (99.98% row reduction).',
        estimated40DayUnboundedBalls: 40 * 28800,
        boundedDemoBallsMax: 180,
        projected40DayReductionPct: round2(((40 * 28800 - 180) / (40 * 28800)) * 100),
      },
    };

    const outPath = writeJsonProof('01-replay-cache.json', report);
    console.log(
      `[01-replay-cache] Done -> ${outPath}\n` +
        `  Incremental (20 balls): PG p50=${pgIncremental.p50Ms}ms / p95=${pgIncremental.p95Ms}ms | ` +
        `Redis AppPath p50=${redisIncrementalAppPath.p50Ms}ms (-${report.scenarios.incrementalCatchup20Balls.appPathReductionPct.p50}%) / p95=${redisIncrementalAppPath.p95Ms}ms (-${report.scenarios.incrementalCatchup20Balls.appPathReductionPct.p95}%) | ` +
        `Redis ZRANGEBYSCORE p50=${redisZrangeByScorePure.p50Ms}ms (-${report.scenarios.incrementalCatchup20Balls.zrangeByScoreReductionPct.p50}%) / p95=${redisZrangeByScorePure.p95Ms}ms (-${report.scenarios.incrementalCatchup20Balls.zrangeByScoreReductionPct.p95}%)\n` +
        `  Up-To-Date Reconnect:   PG p95=${pgUpToDate.p95Ms}ms -> Redis Fast Path 1 p95=${redisUpToDate.p95Ms}ms (-${report.scenarios.alreadySyncedReconnect0Missed.reductionPct.p95}%)\n` +
        `  EXPLAIN balls scan:     indexes=[${report.postgresExplainAnalyze.ballsByMatchCycleSeq.indexesUsed.join(', ')}] exec=${report.postgresExplainAnalyze.ballsByMatchCycleSeq.executionTimeMs}ms`
    );

    return report;
  } finally {
    await clearHotBalls(matchId);
    await db.delete(matches).where(eq(matches.id, matchId));
    for (const bgId of backgroundMatchIds) {
      await db.delete(matches).where(eq(matches.id, bgId));
    }
    for (const uid of createdUserIds) {
      await db.delete(users).where(eq(users.id, uid));
    }
  }
}

const isDirect =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect) {
  runReplayCacheBenchmark()
    .then(async () => {
      const [{ closeDb }, { closeRedis }] = await Promise.all([
        import('../server/src/config/db.js'),
        import('../server/src/config/redis.js'),
      ]);
      await Promise.allSettled([closeRedis(), closeDb()]);
    })
    .catch((err) => {
      console.error('[01-replay-cache] FAILED:', err);
      process.exit(1);
    });
}
