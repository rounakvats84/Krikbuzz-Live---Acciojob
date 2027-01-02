/**
 * Consolidated Benchmark Runner for Krikbuzz Live
 * Executes Benchmarks 01 -> 05 sequentially, cleans up all temporary DB rows & Redis keys,
 * and writes `benchmarks/results/summary.json`.
 *
 * Usage: npx tsx benchmarks/run-all.ts
 */
import { configureLocalBenchEnv } from './lib/bench-env.js';

// Set local Docker Postgres & Redis BEFORE importing any benchmark / server module
configureLocalBenchEnv({ moderationProvider: 'local-only', nodeEnv: 'test' });

import { nowMs, round2, writeJsonProof } from './lib/stats.js';
import { runReplayCacheBenchmark } from './01-replay-cache.bench.js';
import { runWsFanoutBenchmark } from './02-ws-fanout-scale.bench.js';
import { runLuaRateLimitBenchmark } from './03-lua-ratelimit.bench.js';
import { runAiGuardrailsAndLatencyBenchmark } from './04-ai-guardrails-and-latency.bench.js';
import { runFrontendPwaFootprintBenchmark } from './05-frontend-pwa-footprint.bench.js';

async function main(): Promise<void> {
  const startedAt = nowMs();
  console.log('==============================================================');
  console.log('  Krikbuzz Live — Reproducible Engineering Benchmark Suite');
  console.log('==============================================================\n');

  const r1 = await runReplayCacheBenchmark();
  console.log('');
  const r2 = await runWsFanoutBenchmark();
  console.log('');
  const r3 = await runLuaRateLimitBenchmark();
  console.log('');
  const r4 = await runAiGuardrailsAndLatencyBenchmark();
  console.log('');
  const r5 = await runFrontendPwaFootprintBenchmark();

  const totalElapsedSec = round2((nowMs() - startedAt) / 1000);
  const tier500 = r2.fanoutTiers.find(
    (t) => (t as { concurrentClients?: number }).concurrentClients === 500
  ) as Record<string, unknown> | undefined;

  const summary = {
    generatedAtIso: new Date().toISOString(),
    totalDurationSeconds: totalElapsedSec,
    environment: r1.environment,
    headlines: {
      replayCacheIncremental20Balls: {
        postgresDirectP50Ms: r1.scenarios.incrementalCatchup20Balls.postgresDirect.p50Ms,
        postgresDirectP95Ms: r1.scenarios.incrementalCatchup20Balls.postgresDirect.p95Ms,
        redisAppPathP50Ms: r1.scenarios.incrementalCatchup20Balls.redisHotReplayAppPath.p50Ms,
        redisAppPathP95Ms: r1.scenarios.incrementalCatchup20Balls.redisHotReplayAppPath.p95Ms,
        redisAppPathReductionPct: r1.scenarios.incrementalCatchup20Balls.appPathReductionPct,
        redisZrangeByScoreP50Ms: r1.scenarios.incrementalCatchup20Balls.redisZrangeByScorePure.p50Ms,
        redisZrangeByScoreP95Ms: r1.scenarios.incrementalCatchup20Balls.redisZrangeByScorePure.p95Ms,
        redisZrangeByScoreReductionPct:
          r1.scenarios.incrementalCatchup20Balls.zrangeByScoreReductionPct,
      },
      replayCacheUpToDateReconnect: {
        postgresDirectP95Ms: r1.scenarios.alreadySyncedReconnect0Missed.postgresDirect.p95Ms,
        redisFastPath1P95Ms: r1.scenarios.alreadySyncedReconnect0Missed.redisFastPath1.p95Ms,
        reductionPct: r1.scenarios.alreadySyncedReconnect0Missed.reductionPct,
      },
      wsFanout500Clients2Instances: tier500 ?? null,
      wsReconnectAvalanche100Clients: r2.reconnectAvalanche,
      prodCaddyReadOnlyHealth10Hits: r2.productionCaddyReadOnlyCheck,
      luaRateLimiter500Concurrent: {
        steadyStateSingleOpP50Ms: r3.pureRedisLuaSteadyStateSingleOpMs.p50Ms,
        steadyStateSingleOpP95Ms: r3.pureRedisLuaSteadyStateSingleOpMs.p95Ms,
        steadyStateSingleOpOpsPerSec: r3.pureRedisLuaSteadyStateSingleOpMs.opsPerSec,
        pureLuaLeakagePct: r3.pureRedisLuaConcurrency.raceConditionLeakagePct,
        pureLuaP50Ms: r3.pureRedisLuaConcurrency.allRequestsMs.p50Ms,
        pureLuaP95Ms: r3.pureRedisLuaConcurrency.allRequestsMs.p95Ms,
        twoInstanceHttpLeakagePct: r3.twoInstanceHttpBurst.raceConditionLeakagePct,
        twoInstanceHttp201: r3.twoInstanceHttpBurst.http201Allowed,
        twoInstanceHttp429: r3.twoInstanceHttpBurst.http429Rejected,
        twoInstanceHttp429P95Ms: r3.twoInstanceHttpBurst.http429RejectionLatencyMs.p95Ms,
      },
      aiGuardrailsAndLatency: {
        adversarialCatchCount: r4.adversarialDeterministicSuite.overall.adversarialCatchCount,
        adversarialCatchRatePct: r4.adversarialDeterministicSuite.overall.adversarialCatchRatePct,
        falsePositiveRatePct: r4.adversarialDeterministicSuite.overall.falsePositiveRatePct,
        verifierP95Ms: r4.adversarialDeterministicSuite.overall.verifierLatencyMs.p95Ms,
        verifierP99Ms: r4.adversarialDeterministicSuite.overall.verifierLatencyMs.p99Ms,
        nvidiaNimComparison: r4.nvidiaNimReasoningBudgetAB.comparison,
        nvidiaNimUncappedP50Ms: r4.nvidiaNimReasoningBudgetAB.uncappedBaseline.latencyMs.p50Ms,
        nvidiaNimTunedP50Ms:
          r4.nvidiaNimReasoningBudgetAB.reasoningBudget128Optimized.latencyMs.p50Ms,
        nvidiaNimUncappedNonEmptyPct:
          r4.nvidiaNimReasoningBudgetAB.uncappedBaseline.nonEmptySuccessRatePct,
        nvidiaNimTunedNonEmptyPct:
          r4.nvidiaNimReasoningBudgetAB.reasoningBudget128Optimized.nonEmptySuccessRatePct,
        activeViewerGuardIdleCalls: r4.activeViewerGuardProof.idleWindow0ClientsLlmCalls,
        activeViewerGuardActiveCalls: r4.activeViewerGuardProof.activeWindow1ClientLlmCalls,
        activeViewerGuardIdleReductionPct: r4.activeViewerGuardProof.idleReductionPct,
      },
      frontendPwaFootprint: r5.summary,
    },
    resultFiles: [
      'benchmarks/results/01-replay-cache.json',
      'benchmarks/results/02-ws-fanout-scale.json',
      'benchmarks/results/03-lua-ratelimit.json',
      'benchmarks/results/04-ai-guardrails-and-latency.json',
      'benchmarks/results/05-frontend-pwa-footprint.json',
      'benchmarks/results/summary.json',
    ],
  };

  const outPath = writeJsonProof('summary.json', summary);
  console.log('\n==============================================================');
  console.log(`  ALL 5 BENCHMARKS COMPLETED in ${totalElapsedSec}s -> ${outPath}`);
  console.log('==============================================================');

  const [{ closeDb }, { closeRedis }] = await Promise.all([
    import('../server/src/config/db.js'),
    import('../server/src/config/redis.js'),
  ]);
  await Promise.allSettled([closeRedis(), closeDb()]);
}

main().catch((err) => {
  console.error('[run-all] Benchmark suite failed:', err);
  process.exit(1);
});
