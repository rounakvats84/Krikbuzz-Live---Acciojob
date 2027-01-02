/**
 * Benchmark 02: 2-Instance WebSocket Fan-Out Scaling (100 / 250 / 500 Clients)
 * + 100-Client Simultaneous Reconnect Avalanche (Zero-Gap, Zero-Duplicate Catch-Up)
 * + Optional Lightweight Read-Only Prod Caddy Round-Robin Check (10 /api/health hits)
 *
 * Run standalone: npx tsx benchmarks/02-ws-fanout-scale.bench.ts
 */
import { fork, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket from 'ws';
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

interface WorkerMemory {
  rssBytes: number;
  heapUsedBytes: number;
  heapTotalBytes: number;
  externalBytes: number;
}

interface WorkerStats {
  pid: number;
  instanceId: string;
  port: number;
  connectedClients: number;
  memory: WorkerMemory;
}

interface BenchWorkerHandle {
  child: ChildProcess;
  instanceId: string;
  port: number;
  pid: number;
  initialMemory: WorkerMemory;
  getStats: (matchId: string) => Promise<WorkerStats>;
  shutdown: () => Promise<void>;
}

function spawnBenchWorker(options: {
  port: number;
  instanceId: string;
  runDemoSimulator: boolean;
  seedOnStart: boolean;
}): Promise<BenchWorkerHandle> {
  return new Promise((resolve, reject) => {
    const child = fork(WORKER_SCRIPT, [], {
      execArgv: process.execArgv,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...process.env,
        BENCH_PORT: String(options.port),
        BENCH_INSTANCE_ID: options.instanceId,
        BENCH_RUN_DEMO_SIMULATOR: String(options.runDemoSimulator),
        BENCH_SEED_ON_START: String(options.seedOnStart),
        BENCH_MODERATION_PROVIDER: 'local-only',
      },
    });

    const stderrChunks: string[] = [];
    child.stderr?.on('data', (chunk) => stderrChunks.push(String(chunk)));

    const readyTimeout = setTimeout(() => {
      child.kill();
      reject(
        new Error(
          `Worker ${options.instanceId} failed to become ready in 20s. stderr: ${stderrChunks.join('')}`
        )
      );
    }, 20_000);

    const pendingStats = new Map<string, (stats: WorkerStats) => void>();

    child.on('message', (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as Record<string, unknown>;
      if (msg.type === 'ready') {
        clearTimeout(readyTimeout);
        const handle: BenchWorkerHandle = {
          child,
          instanceId: String(msg.instanceId),
          port: Number(msg.port),
          pid: Number(msg.pid),
          initialMemory: msg.memory as WorkerMemory,
          getStats: (matchId: string) =>
            new Promise<WorkerStats>((resStats) => {
              const requestId = crypto.randomUUID();
              pendingStats.set(requestId, resStats);
              child.send({ type: 'stats', matchId, requestId });
            }),
          shutdown: () =>
            new Promise<void>((resStop) => {
              const timer = setTimeout(() => {
                child.kill();
                resStop();
              }, 5000);
              child.once('exit', () => {
                clearTimeout(timer);
                resStop();
              });
              child.send({ type: 'shutdown' });
            }),
        };
        resolve(handle);
      } else if (msg.type === 'stats' && typeof msg.requestId === 'string') {
        const cb = pendingStats.get(msg.requestId);
        if (cb) {
          pendingStats.delete(msg.requestId);
          cb(msg as unknown as WorkerStats);
        }
      }
    });

    child.once('error', (err) => {
      clearTimeout(readyTimeout);
      reject(err);
    });

    child.once('exit', (code) => {
      if (code !== 0 && code !== null) {
        clearTimeout(readyTimeout);
        reject(
          new Error(
            `Worker ${options.instanceId} exited early with code ${code}. stderr: ${stderrChunks.join('')}`
          )
        );
      }
    });
  });
}

interface ManagedWsClient {
  id: number;
  instanceIndex: 1 | 2;
  ws: WebSocket;
  receivedSeqs: number[];
  duplicateSeqs: number;
  onBall?: (seq: number, receivedAtMs: number) => void;
}

async function connectClient(
  id: number,
  instanceIndex: 1 | 2,
  url: string
): Promise<ManagedWsClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const client: ManagedWsClient = {
      id,
      instanceIndex,
      ws,
      receivedSeqs: [],
      duplicateSeqs: 0,
    };
    const seen = new Set<number>();
    let settled = false;

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        ws.terminate();
        reject(new Error(`WS client #${id} timed out connecting to ${url}`));
      }
    }, 15_000);

    ws.on('message', (data) => {
      const receivedAtMs = nowMs();
      try {
        const frame = JSON.parse(String(data)) as { type?: string; ball?: { seq?: number } };
        if (frame.type === 'match_state' && !settled) {
          settled = true;
          clearTimeout(timeout);
          resolve(client);
        } else if (frame.type === 'ball' && typeof frame.ball?.seq === 'number') {
          const seq = frame.ball.seq;
          if (seen.has(seq)) {
            client.duplicateSeqs += 1;
          } else {
            seen.add(seq);
            client.receivedSeqs.push(seq);
          }
          client.onBall?.(seq, receivedAtMs);
        }
      } catch {
        // ignore parse issues
      }
    });

    ws.once('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(err);
      }
    });
  });
}

async function closeClients(clients: ManagedWsClient[]): Promise<void> {
  await Promise.all(
    clients.map(
      (c) =>
        new Promise<void>((resolve) => {
          if (c.ws.readyState === WebSocket.CLOSED) {
            resolve();
            return;
          }
          const timer = setTimeout(() => {
            c.ws.terminate();
            resolve();
          }, 2000);
          c.ws.once('close', () => {
            clearTimeout(timer);
            resolve();
          });
          c.ws.close();
        })
    )
  );
}

async function simulateDeliveryHttp(
  baseUrl: string,
  adminToken: string,
  matchId: string,
  runs: number
): Promise<{ seq: number; httpMs: number }> {
  const t0 = nowMs();
  const res = await fetch(`${baseUrl}/api/matches/${matchId}/simulate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ runs }),
  });
  const httpMs = nowMs() - t0;
  if (!res.ok) {
    throw new Error(`Simulate failed with HTTP ${res.status}: ${await res.text()}`);
  }
  const body = (await res.json()) as { seq: number };
  return { seq: body.seq, httpMs };
}

async function runLightweightProdCaddyCheck(): Promise<{
  skipped: boolean;
  url: string;
  hits: number;
  http200Count: number;
  instanceCounts: Record<string, number>;
  latencyMs?: ReturnType<typeof computeLatencyStats>;
  error?: string;
}> {
  const url = 'https://krikbuzz-live-prod.duckdns.org/api/health';
  if (process.env.SKIP_PROD_HEALTH_CHECK === '1') {
    return { skipped: true, url, hits: 0, http200Count: 0, instanceCounts: {} };
  }

  const samples: number[] = [];
  const instanceCounts: Record<string, number> = {};
  let http200Count = 0;

  try {
    for (let i = 0; i < 10; i++) {
      const t0 = nowMs();
      const res = await fetch(url, {
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
      samples.push(nowMs() - t0);
      if (res.status === 200) {
        http200Count += 1;
        const body = (await res.json()) as { instanceId?: string };
        const id = body.instanceId ?? 'unknown';
        instanceCounts[id] = (instanceCounts[id] ?? 0) + 1;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    return {
      skipped: false,
      url,
      hits: 10,
      http200Count,
      instanceCounts,
      latencyMs: computeLatencyStats(samples),
    };
  } catch (err) {
    return {
      skipped: false,
      url,
      hits: samples.length,
      http200Count,
      instanceCounts,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function runWsFanoutBenchmark() {
  const versions = await ensureBenchSchemaAndSeed();

  const [{ eq }, { db }, { clearHotBalls }, { matches }, { SEEDED_ACCOUNTS }] = await Promise.all([
    import('drizzle-orm'),
    import('../server/src/config/db.js'),
    import('../server/src/config/redis.js'),
    import('../server/src/db/schema.js'),
    import('../server/src/db/seed.js'),
  ]);

  const suffix = crypto.randomBytes(4).toString('hex');
  const matchId = `bench-ws-${suffix}`;
  const port1 = 4001;
  const port2 = 4002;

  await db.insert(matches).values({
    id: matchId,
    title: 'Bench Fanout XI vs Scale XI',
    teamA: 'Bench Fanout XI',
    teamB: 'Scale XI',
    oversPerInnings: 50,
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

  let worker1: BenchWorkerHandle | null = null;
  let worker2: BenchWorkerHandle | null = null;

  try {
    // Boot 2 real separate Node OS processes sharing local Redis + local Postgres
    worker1 = await spawnBenchWorker({
      port: port1,
      instanceId: 'bench-1',
      runDemoSimulator: true,
      seedOnStart: false,
    });
    worker2 = await spawnBenchWorker({
      port: port2,
      instanceId: 'bench-2',
      runDemoSimulator: false,
      seedOnStart: false,
    });

    // Authenticate seeded admin on Instance 1
    const loginRes = await fetch(`http://127.0.0.1:${port1}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: SEEDED_ACCOUNTS.admin.email,
        password: SEEDED_ACCOUNTS.admin.password,
      }),
    });
    if (!loginRes.ok) {
      throw new Error(`Admin login failed: HTTP ${loginRes.status}`);
    }
    const { token: adminToken } = (await loginRes.json()) as { token: string };

    // Capture baseline RSS with 0 WS connections
    const baseStats1 = await worker1.getStats(matchId);
    const baseStats2 = await worker2.getStats(matchId);

    const tiers = [100, 250, 500];
    const broadcastsPerTier = 20;
    const tierResults: Array<Record<string, unknown>> = [];

    for (const totalClients of tiers) {
      const half = totalClients / 2;
      const clients: ManagedWsClient[] = [];
      let connectionFailures = 0;

      // Connect in batches of 50 to avoid OS SYN queue bursts while reaching full concurrency
      for (let batchStart = 0; batchStart < totalClients; batchStart += 50) {
        const batchEnd = Math.min(batchStart + 50, totalClients);
        const batchPromises: Array<Promise<ManagedWsClient | null>> = [];
        for (let i = batchStart; i < batchEnd; i++) {
          const inst: 1 | 2 = i < half ? 1 : 2;
          const targetPort = inst === 1 ? port1 : port2;
          batchPromises.push(
            connectClient(i, inst, `ws://127.0.0.1:${targetPort}/ws?matchId=${matchId}&since=0`).catch(
              () => {
                connectionFailures += 1;
                return null;
              }
            )
          );
        }
        const connected = await Promise.all(batchPromises);
        for (const c of connected) {
          if (c) clients.push(c);
        }
      }

      // Reset seq tracking before timed broadcasts
      for (const c of clients) {
        c.receivedSeqs = [];
        c.duplicateSeqs = 0;
      }

      const fullFanoutLatenciesMs: number[] = [];
      const fanoutSpreadFirstToLastMs: number[] = [];
      const crossInstanceFanoutLatenciesMs: number[] = [];
      const sameInstanceFanoutLatenciesMs: number[] = [];
      const perClientDeliveryLatenciesMs: number[] = [];
      const httpSimulateLatenciesMs: number[] = [];
      let totalExpectedDeliveries = 0;
      let totalReceivedDeliveries = 0;
      const expectedSeqs: number[] = [];

      for (let b = 0; b < broadcastsPerTier; b++) {
        const publishStartMs = nowMs();
        let targetSeq: number | null = null;
        let receivedForThisBall = 0;
        let firstReceivedAtMs = Number.POSITIVE_INFINITY;
        let lastReceivedAtMs = publishStartMs;
        let lastInst1AtMs = publishStartMs;
        let lastInst2AtMs = publishStartMs;
        const earlyArrivals: Array<{ inst: 1 | 2; seq: number; at: number }> = [];

        const allReceivedPromise = new Promise<void>((resolve) => {
          const timer = setTimeout(() => resolve(), 5000);
          const checkDone = () => {
            if (receivedForThisBall >= clients.length) {
              clearTimeout(timer);
              resolve();
            }
          };

          for (const c of clients) {
            c.onBall = (seq: number, atMs: number) => {
              if (targetSeq === null) {
                earlyArrivals.push({ inst: c.instanceIndex, seq, at: atMs });
                return;
              }
              if (seq !== targetSeq) return;
              receivedForThisBall += 1;
              if (atMs < firstReceivedAtMs) firstReceivedAtMs = atMs;
              if (atMs > lastReceivedAtMs) lastReceivedAtMs = atMs;
              if (c.instanceIndex === 1 && atMs > lastInst1AtMs) lastInst1AtMs = atMs;
              if (c.instanceIndex === 2 && atMs > lastInst2AtMs) lastInst2AtMs = atMs;
              perClientDeliveryLatenciesMs.push(Math.max(0, atMs - publishStartMs));
              checkDone();
            };
          }

          // Trigger delivery on Instance 1 so Instance 2 clients MUST receive via Redis Pub/Sub
          void simulateDeliveryHttp(
            `http://127.0.0.1:${port1}`,
            adminToken,
            matchId,
            (b % 4) + 1
          ).then(({ seq, httpMs }) => {
            targetSeq = seq;
            expectedSeqs.push(seq);
            httpSimulateLatenciesMs.push(httpMs);

            for (const item of earlyArrivals) {
              if (item.seq === targetSeq) {
                receivedForThisBall += 1;
                if (item.at < firstReceivedAtMs) firstReceivedAtMs = item.at;
                if (item.at > lastReceivedAtMs) lastReceivedAtMs = item.at;
                if (item.inst === 1 && item.at > lastInst1AtMs) lastInst1AtMs = item.at;
                if (item.inst === 2 && item.at > lastInst2AtMs) lastInst2AtMs = item.at;
                perClientDeliveryLatenciesMs.push(Math.max(0, item.at - publishStartMs));
              }
            }
            checkDone();
          });
        });

        await allReceivedPromise;

        totalExpectedDeliveries += clients.length;
        totalReceivedDeliveries += receivedForThisBall;

        // End-to-end fan-out latency from publish initiation to the last client across both instances
        fullFanoutLatenciesMs.push(Math.max(0, lastReceivedAtMs - publishStartMs));
        if (Number.isFinite(firstReceivedAtMs)) {
          fanoutSpreadFirstToLastMs.push(Math.max(0, lastReceivedAtMs - firstReceivedAtMs));
        }
        sameInstanceFanoutLatenciesMs.push(Math.max(0, lastInst1AtMs - publishStartMs));
        crossInstanceFanoutLatenciesMs.push(Math.max(0, lastInst2AtMs - publishStartMs));
      }

      const duplicateCount = clients.reduce((sum, c) => sum + c.duplicateSeqs, 0);
      const droppedCount = totalExpectedDeliveries - totalReceivedDeliveries;

      // Measure peak memory on both instances while all N clients are connected
      const peakStats1 = await worker1.getStats(matchId);
      const peakStats2 = await worker2.getStats(matchId);

      const deltaRss1Kb = Math.max(0, (peakStats1.memory.rssBytes - baseStats1.memory.rssBytes) / 1024);
      const deltaRss2Kb = Math.max(0, (peakStats2.memory.rssBytes - baseStats2.memory.rssBytes) / 1024);
      const avgPerConnKb =
        totalClients > 0 ? round2((deltaRss1Kb + deltaRss2Kb) / totalClients) : 0;

      const tierResult = {
        concurrentClients: totalClients,
        splitPerInstance: {
          instance1Connected: peakStats1.connectedClients,
          instance2Connected: peakStats2.connectedClients,
        },
        broadcastsSent: broadcastsPerTier,
        connectionFailures,
        totalExpectedDeliveries,
        totalReceivedDeliveries,
        deliveryCompletenessPct: round2(
          totalExpectedDeliveries > 0
            ? (totalReceivedDeliveries / totalExpectedDeliveries) * 100
            : 0
        ),
        droppedFrames: droppedCount,
        duplicateFrames: duplicateCount,
        endToEndFanoutToLastClientMs: computeLatencyStats(fullFanoutLatenciesMs),
        pureFanoutSpreadFirstToLastClientMs: computeLatencyStats(fanoutSpreadFirstToLastMs),
        sameInstanceLastClientMs: computeLatencyStats(sameInstanceFanoutLatenciesMs),
        crossInstanceRedisPubSubLastClientMs: computeLatencyStats(crossInstanceFanoutLatenciesMs),
        perClientDeliveryMs: computeLatencyStats(perClientDeliveryLatenciesMs),
        adminSimulateHttpMs: computeLatencyStats(httpSimulateLatenciesMs),
        memory: {
          instance1BaselineRssMb: round2(baseStats1.memory.rssBytes / (1024 * 1024)),
          instance1PeakRssMb: round2(peakStats1.memory.rssBytes / (1024 * 1024)),
          instance2BaselineRssMb: round2(baseStats2.memory.rssBytes / (1024 * 1024)),
          instance2PeakRssMb: round2(peakStats2.memory.rssBytes / (1024 * 1024)),
          avgIncrementalRssKbPerConnection: avgPerConnKb,
        },
      };

      tierResults.push(tierResult);
      console.log(
        `[02-ws-fanout] Tier ${totalClients} clients (${peakStats1.connectedClients}+${peakStats2.connectedClients}): ` +
          `delivered=${totalReceivedDeliveries}/${totalExpectedDeliveries} (${tierResult.deliveryCompletenessPct}%), ` +
          `dups=${duplicateCount}, cross-instance last-client p50=${tierResult.crossInstanceRedisPubSubLastClientMs.p50Ms}ms ` +
          `p95=${tierResult.crossInstanceRedisPubSubLastClientMs.p95Ms}ms p99=${tierResult.crossInstanceRedisPubSubLastClientMs.p99Ms}ms, ` +
          `RSS=[${tierResult.memory.instance1PeakRssMb}MB, ${tierResult.memory.instance2PeakRssMb}MB]`
      );

      await closeClients(clients);
      await new Promise((r) => setTimeout(r, 250));
    }

    // ========================================================
    // Reconnect Avalanche Test: 100 Simultaneous Reconnects
    // ========================================================
    const avalancheCount = 100;
    const offlineBallsCount = 10;

    // 1. Connect 100 clients (50/50) and determine current seq
    const preClients = await Promise.all(
      Array.from({ length: avalancheCount }, (_, i) => {
        const inst: 1 | 2 = i < avalancheCount / 2 ? 1 : 2;
        const p = inst === 1 ? port1 : port2;
        return connectClient(i, inst, `ws://127.0.0.1:${p}/ws?matchId=${matchId}&since=0`);
      })
    );

    const stateRes = await fetch(`http://127.0.0.1:${port1}/api/matches/${matchId}/balls?since=0`);
    const stateBody = (await stateRes.json()) as { lastSeq: number };
    const disconnectSeq = stateBody.lastSeq;

    // 2. Disconnect all 100 clients simultaneously
    await closeClients(preClients);

    // 3. Bowl 10 balls while all 100 clients are offline
    const missedSeqsExpected: number[] = [];
    for (let i = 0; i < offlineBallsCount; i++) {
      const { seq } = await simulateDeliveryHttp(
        `http://127.0.0.1:${port1}`,
        adminToken,
        matchId,
        (i % 4) + 1
      );
      missedSeqsExpected.push(seq);
    }

    // 4. Reconnect all 100 clients concurrently with `?since=<disconnectSeq>`
    const avalancheWallStart = nowMs();
    const catchupLatenciesMs: number[] = [];
    let zeroGapClients = 0;
    let zeroDupClients = 0;
    let totalAvalancheFailures = 0;

    const reconnectResults = await Promise.all(
      Array.from({ length: avalancheCount }, (_, i) => {
        const inst: 1 | 2 = i < avalancheCount / 2 ? 1 : 2;
        const p = inst === 1 ? port1 : port2;
        const url = `ws://127.0.0.1:${p}/ws?matchId=${matchId}&since=${disconnectSeq}`;

        return new Promise<{ ws: WebSocket; seqs: number[]; dups: number; elapsedMs: number }>(
          (resolve, reject) => {
            const t0 = nowMs();
            const ws = new WebSocket(url);
            const seqs: number[] = [];
            const seen = new Set<number>();
            let dups = 0;
            let done = false;

            const timer = setTimeout(() => {
              if (!done) {
                done = true;
                resolve({ ws, seqs, dups, elapsedMs: nowMs() - t0 });
              }
            }, 10_000);

            ws.on('message', (raw) => {
              try {
                const frame = JSON.parse(String(raw)) as {
                  type?: string;
                  ball?: { seq?: number };
                };
                if (frame.type === 'ball' && typeof frame.ball?.seq === 'number') {
                  const s = frame.ball.seq;
                  if (seen.has(s)) {
                    dups += 1;
                  } else {
                    seen.add(s);
                    seqs.push(s);
                  }
                  if (seqs.length >= offlineBallsCount && !done) {
                    done = true;
                    clearTimeout(timer);
                    resolve({ ws, seqs, dups, elapsedMs: nowMs() - t0 });
                  }
                }
              } catch {
                // ignore
              }
            });

            ws.once('error', (err) => {
              if (!done) {
                done = true;
                clearTimeout(timer);
                reject(err);
              }
            });
          }
        ).catch(() => {
          totalAvalancheFailures += 1;
          return null;
        });
      })
    );
    const avalancheTotalWallMs = nowMs() - avalancheWallStart;

    const avalancheSocketsToClose: WebSocket[] = [];
    for (const r of reconnectResults) {
      if (!r) continue;
      avalancheSocketsToClose.push(r.ws);
      catchupLatenciesMs.push(r.elapsedMs);
      const exactMatch =
        r.seqs.length === missedSeqsExpected.length &&
        r.seqs.every((val, idx) => val === missedSeqsExpected[idx]);
      if (exactMatch) zeroGapClients += 1;
      if (r.dups === 0) zeroDupClients += 1;
    }

    await Promise.all(
      avalancheSocketsToClose.map(
        (ws) =>
          new Promise<void>((resolve) => {
            if (ws.readyState === WebSocket.CLOSED) return resolve();
            ws.once('close', () => resolve());
            ws.close();
          })
      )
    );

    const reconnectAvalanche = {
      simultaneousClients: avalancheCount,
      offlineBallsMissed: offlineBallsCount,
      expectedSeqRange: [missedSeqsExpected[0], missedSeqsExpected[missedSeqsExpected.length - 1]],
      connectionFailures: totalAvalancheFailures,
      zeroGapZeroOrderErrorClients: zeroGapClients,
      zeroDuplicateClients: zeroDupClients,
      perfectCatchupRatePct: round2((zeroGapClients / avalancheCount) * 100),
      catchupLatencyMs: computeLatencyStats(catchupLatenciesMs, avalancheTotalWallMs),
    };

    console.log(
      `[02-ws-fanout] 100-Client Reconnect Avalanche: perfect=${zeroGapClients}/${avalancheCount} (${reconnectAvalanche.perfectCatchupRatePct}%), ` +
        `zero-dup=${zeroDupClients}/${avalancheCount}, p50=${reconnectAvalanche.catchupLatencyMs.p50Ms}ms ` +
        `p95=${reconnectAvalanche.catchupLatencyMs.p95Ms}ms p99=${reconnectAvalanche.catchupLatencyMs.p99Ms}ms`
    );

    // Optional lightweight read-only production Caddy round-robin verification (10 GET /api/health calls)
    const prodCaddyCheck = await runLightweightProdCaddyCheck();

    const report = {
      benchmark: '02-ws-fanout-scale',
      environment: collectEnvironmentMeta(versions),
      config: {
        instances: [
          { instanceId: 'bench-1', port: port1, runDemoSimulator: true },
          { instanceId: 'bench-2', port: port2, runDemoSimulator: false },
        ],
        tiers,
        broadcastsPerTier,
        reconnectAvalancheClients: avalancheCount,
        reconnectOfflineBalls: offlineBallsCount,
      },
      fanoutTiers: tierResults,
      reconnectAvalanche,
      productionCaddyReadOnlyCheck: prodCaddyCheck,
    };

    const outPath = writeJsonProof('02-ws-fanout-scale.json', report);
    console.log(`[02-ws-fanout] Done -> ${outPath}`);
    return report;
  } finally {
    await Promise.allSettled([
      worker1?.shutdown() ?? Promise.resolve(),
      worker2?.shutdown() ?? Promise.resolve(),
    ]);
    await clearHotBalls(matchId);
    await db.delete(matches).where(eq(matches.id, matchId));
  }
}

const isDirect =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect) {
  runWsFanoutBenchmark()
    .then(async () => {
      const [{ closeDb }, { closeRedis }] = await Promise.all([
        import('../server/src/config/db.js'),
        import('../server/src/config/redis.js'),
      ]);
      await Promise.allSettled([closeRedis(), closeDb()]);
    })
    .catch((err) => {
      console.error('[02-ws-fanout] FAILED:', err);
      process.exit(1);
    });
}
