import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createAppServer, type ServerBundle } from '../src/app.js';
import { db } from '../src/config/db.js';
import { redis } from '../src/config/redis.js';
import { matches } from '../src/db/schema.js';
import { SEEDED_ACCOUNTS } from '../src/db/seed.js';
import { processDelivery } from '../src/engine/ballProcessor.js';
import type { WsFrame } from '../src/ws/wsHub.js';

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  intervalMs = 20
): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
      }
    }, intervalMs);
  });
}

describe('Real-Time WebSocket, Concurrency, 50-Client Load & G1 Multi-Instance Tests', () => {
  const testSuffix = crypto.randomBytes(4).toString('hex');
  const raceMatchId = `test-race-${testSuffix}`;
  const rolloverMatchId = `test-rollover-${testSuffix}`;
  const lockMatchId = `test-lock-${testSuffix}`;

  let primary: ServerBundle;
  let primaryPort: number;
  let adminToken: string;

  beforeAll(async () => {
    primary = createAppServer({
      runDemoSimulator: false,
      instanceId: `ws-test-primary-${testSuffix}`,
      seedOnStart: true,
    });
    primaryPort = await primary.start(0);

    await db.insert(matches).values([
      {
        id: raceMatchId,
        title: 'Replay Race Test Match',
        teamA: 'Alpha',
        teamB: 'Beta',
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
      },
      {
        id: rolloverMatchId,
        title: 'Rollover Test Match',
        teamA: 'Gamma',
        teamB: 'Delta',
        oversPerInnings: 1,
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
      },
      {
        id: lockMatchId,
        title: 'Concurrency Lock Test Match',
        teamA: 'Epsilon',
        teamB: 'Zeta',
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
      },
    ]);

    const loginRes = await request(primary.app)
      .post('/api/auth/login')
      .send({ email: SEEDED_ACCOUNTS.admin.email, password: SEEDED_ACCOUNTS.admin.password });
    expect(loginRes.status).toBe(200);
    adminToken = loginRes.body.token;
  });

  afterAll(async () => {
    primary.wsHub.setBeforeReplayCompleteHook(undefined);
    await primary.stop();
    await db.delete(matches).where(eq(matches.id, raceMatchId));
    await db.delete(matches).where(eq(matches.id, rolloverMatchId));
    await db.delete(matches).where(eq(matches.id, lockMatchId));
    await redis.del('krikbuzz:leader:demo-simulator').catch(() => {});
  });

  it('1. Reconnect Replay Race Test (replaying -> live): since=5 + live balls 8 & 9 mid-DB-query yields [6, 7, 8, 9] with zero gaps & zero duplicates', async () => {
    // Seed balls 1..7 in DB
    for (let i = 1; i <= 7; i++) {
      await processDelivery({
        matchId: raceMatchId,
        delivery: { runs: 1 },
        wsHub: primary.wsHub,
        skipAsyncAi: true,
      });
    }

    // Inject live balls 8 and 9 right AFTER DB replay query finishes (while socket is still in 'replaying' state!)
    let injected = false;
    primary.wsHub.setBeforeReplayCompleteHook(async (mId) => {
      if (mId !== raceMatchId || injected) return;
      injected = true;
      await processDelivery({
        matchId: raceMatchId,
        delivery: { runs: 4 },
        wsHub: primary.wsHub,
        skipAsyncAi: true,
      });
      await processDelivery({
        matchId: raceMatchId,
        delivery: { runs: 6 },
        wsHub: primary.wsHub,
        skipAsyncAi: true,
      });
      // Allow Redis pub/sub messages for 8 & 9 to arrive into client.buffer before synchronous drain
      await new Promise((r) => setTimeout(r, 80));
    });

    const receivedSeqs: number[] = [];
    const ws = await openWs(`ws://127.0.0.1:${primaryPort}/ws?matchId=${raceMatchId}&since=5`);
    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as WsFrame;
      if (frame.type === 'ball') {
        receivedSeqs.push(frame.ball.seq);
      }
    });

    await waitForCondition(() => receivedSeqs.length >= 4, 5000);
    // Give extra time to ensure NO duplicate frames arrive after transition to 'live'
    await new Promise((r) => setTimeout(r, 150));

    ws.close();
    primary.wsHub.setBeforeReplayCompleteHook(undefined);

    expect(receivedSeqs).toEqual([6, 7, 8, 9]);
  });

  it('2. Fresh Join (since=0) & Cycle Rollover Test: monotonic seq never resets, fresh join gets only active cycle, stale reconnect gets cycle_reset', async () => {
    // Play full 1-over Innings 1 (6 legal balls -> seq 1..6, innings_break, target 7)
    for (let i = 0; i < 6; i++) {
      await processDelivery({
        matchId: rolloverMatchId,
        delivery: { runs: 1 },
        wsHub: primary.wsHub,
        skipAsyncAi: true,
      });
    }

    // Play Innings 2: 2 sixes chases target 7 -> seq 7..8, completed
    await processDelivery({
      matchId: rolloverMatchId,
      delivery: { runs: 6 },
      wsHub: primary.wsHub,
      skipAsyncAi: true,
    });
    const endCycle1 = await processDelivery({
      matchId: rolloverMatchId,
      delivery: { runs: 6 },
      wsHub: primary.wsHub,
      skipAsyncAi: true,
    });
    expect(endCycle1.match.status).toBe('completed');
    expect(endCycle1.ball.seq).toBe(8);

    // Roll over to Cycle 2 with 2 balls -> seq MUST continue at 9, 10 (NEVER reset to 1!)
    const c2b1 = await processDelivery({
      matchId: rolloverMatchId,
      delivery: { runs: 4 },
      wsHub: primary.wsHub,
      skipAsyncAi: true,
    });
    const c2b2 = await processDelivery({
      matchId: rolloverMatchId,
      delivery: { runs: 2 },
      wsHub: primary.wsHub,
      skipAsyncAi: true,
    });
    expect(c2b1.ball.cycle).toBe(2);
    expect(c2b1.ball.seq).toBe(9);
    expect(c2b2.ball.cycle).toBe(2);
    expect(c2b2.ball.seq).toBe(10);

    // Fresh join (since=0): receives ONLY active Cycle 2 balls [9, 10]
    const freshBalls: Array<{ cycle: number; seq: number }> = [];
    const freshWs = await openWs(
      `ws://127.0.0.1:${primaryPort}/ws?matchId=${rolloverMatchId}&since=0`
    );
    freshWs.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as WsFrame;
      if (frame.type === 'ball') {
        freshBalls.push({ cycle: frame.ball.cycle, seq: frame.ball.seq });
      }
    });
    await waitForCondition(() => freshBalls.length === 2, 4000);
    await new Promise((r) => setTimeout(r, 100));
    freshWs.close();

    expect(freshBalls).toEqual([
      { cycle: 2, seq: 9 },
      { cycle: 2, seq: 10 },
    ]);

    // Stale reconnect (since=3 from Cycle 1): receives cycle_reset + Cycle 2 balls [9, 10]
    const staleFrames: WsFrame[] = [];
    const staleWs = await openWs(
      `ws://127.0.0.1:${primaryPort}/ws?matchId=${rolloverMatchId}&since=3`
    );
    staleWs.on('message', (raw) => {
      staleFrames.push(JSON.parse(raw.toString()) as WsFrame);
    });
    await waitForCondition(
      () => staleFrames.filter((f) => f.type === 'ball').length === 2,
      4000
    );
    staleWs.close();

    const resetFrame = staleFrames.find((f) => f.type === 'cycle_reset');
    expect(resetFrame).toBeDefined();
    if (resetFrame && resetFrame.type === 'cycle_reset') {
      expect(resetFrame.cycle).toBe(2);
    }
    const staleBallSeqs = staleFrames
      .filter((f): f is Extract<WsFrame, { type: 'ball' }> => f.type === 'ball')
      .map((f) => f.ball.seq);
    expect(staleBallSeqs).toEqual([9, 10]);
  });

  it('3. Concurrency Lock Test: simultaneous demo + admin deliveries yield strictly sequential seq with zero unique-constraint crashes', async () => {
    const concurrentCount = 8;
    const tasks = Array.from({ length: concurrentCount }, (_, idx) =>
      idx % 2 === 0
        ? processDelivery({
            matchId: lockMatchId,
            delivery: { runs: 1 },
            wsHub: primary.wsHub,
            skipAsyncAi: true,
          })
        : request(primary.app)
            .post(`/api/matches/${lockMatchId}/simulate`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ runs: 2 })
            .then((res) => {
              expect(res.status).toBe(201);
              return { ball: res.body.ball };
            })
    );

    const results = await Promise.all(tasks);
    const seqs = results.map((r) => r.ball.seq as number).sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('4. 50 Concurrent WebSocket Clients Load Test: all 50 clients on /ws?matchId=demo receive the exact ball frame in < 1 second', async () => {
    const clientCount = 50;
    const currentRes = await request(primary.app).get('/api/matches/demo/balls?since=0');
    const startSeq = currentRes.body.lastSeq as number;

    const clients: WebSocket[] = [];
    const receivedByClient = Array.from({ length: clientCount }, () => new Set<number>());

    try {
      await Promise.all(
        Array.from({ length: clientCount }, async (_, idx) => {
          const ws = await openWs(
            `ws://127.0.0.1:${primaryPort}/ws?matchId=demo&since=${startSeq}`
          );
          clients.push(ws);
          ws.on('message', (raw) => {
            const frame = JSON.parse(raw.toString()) as WsFrame;
            if (frame.type === 'ball') {
              receivedByClient[idx]!.add(frame.ball.seq);
            }
          });
        })
      );

      // Give sockets a brief beat to complete handshake into 'live' state
      await new Promise((r) => setTimeout(r, 150));

      const sim = await request(primary.app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runs: 6 });
      expect(sim.status).toBe(201);
      const targetSeq = sim.body.ball.seq as number;
      expect(targetSeq).toBeGreaterThan(startSeq);

      const fanoutStart = Date.now();
      await waitForCondition(() => receivedByClient.every((set) => set.has(targetSeq)), 1000, 10);
      const elapsedMs = Date.now() - fanoutStart;

      expect(elapsedMs).toBeLessThan(1000);
      expect(receivedByClient.every((set) => set.has(targetSeq))).toBe(true);
    } finally {
      for (const ws of clients) {
        ws.close();
      }
    }
  });

  it('5. G1 Two-Instance Scaling Test: Instance 1 (RUN_DEMO_SIMULATOR=true) + Instance 2 (RUN_DEMO_SIMULATOR=false) fan out via Redis Pub/Sub in < 1s with zero duplicate ticks', async () => {
    await redis.del('krikbuzz:leader:demo-simulator').catch(() => {});

    const inst1 = createAppServer({
      runDemoSimulator: true,
      demoTickMs: 800,
      instanceId: `g1-inst-1-${testSuffix}`,
      seedOnStart: false,
    });
    const inst2 = createAppServer({
      runDemoSimulator: false,
      instanceId: `g1-inst-2-${testSuffix}`,
      seedOnStart: false,
    });

    let wsA: WebSocket | null = null;
    let wsB: WebSocket | null = null;

    try {
      const [port1, port2] = await Promise.all([inst1.start(0), inst2.start(0)]);

      const h1 = await request(inst1.app).get('/api/health');
      const h2 = await request(inst2.app).get('/api/health');
      expect(h1.body.demoActive).toBe(true);
      expect(h2.body.demoActive).toBe(false);

      const snapshot = await request(inst1.app).get('/api/matches/demo/balls?since=0');
      const baselineSeq = snapshot.body.lastSeq as number;

      const seqsA: number[] = [];
      const seqsB: number[] = [];

      [wsA, wsB] = await Promise.all([
        openWs(`ws://127.0.0.1:${port1}/ws?matchId=demo&since=${baselineSeq}`),
        openWs(`ws://127.0.0.1:${port2}/ws?matchId=demo&since=${baselineSeq}`),
      ]);

      wsA.on('message', (raw) => {
        const frame = JSON.parse(raw.toString()) as WsFrame;
        if (frame.type === 'ball') seqsA.push(frame.ball.seq);
      });
      wsB.on('message', (raw) => {
        const frame = JSON.parse(raw.toString()) as WsFrame;
        if (frame.type === 'ball') seqsB.push(frame.ball.seq);
      });

      await new Promise((r) => setTimeout(r, 120));

      // Trigger simulated ball on Instance 1 and verify BOTH clients receive it via Redis Pub/Sub in < 1s
      const simRes = await request(inst1.app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runs: 4 });
      expect(simRes.status).toBe(201);
      const pushedSeq = simRes.body.ball.seq as number;

      const tFanout = Date.now();
      await waitForCondition(
        () => seqsA.includes(pushedSeq) && seqsB.includes(pushedSeq),
        1000,
        10
      );
      expect(Date.now() - tFanout).toBeLessThan(1000);

      // Also wait for at least 1 automatic demo tick from Instance 1 to propagate to Instance 2
      await waitForCondition(
        () => seqsA.length >= 2 && seqsB.length >= 2,
        2500,
        25
      );

      // Assert strictly monotonic ascending seqs with zero duplicates on BOTH instances
      const isStrictlyAscending = (arr: number[]) =>
        arr.every((v, i) => i === 0 || v > arr[i - 1]!);

      expect(isStrictlyAscending(seqsA)).toBe(true);
      expect(isStrictlyAscending(seqsB)).toBe(true);
      expect(new Set(seqsA).size).toBe(seqsA.length);
      expect(new Set(seqsB).size).toBe(seqsB.length);
      // Both clients observed the pushed seq and the subsequent auto-tick seq
      expect(seqsB).toContain(pushedSeq);
    } finally {
      wsA?.close();
      wsB?.close();
      await Promise.all([inst1.stop(), inst2.stop()]);
    }
  });

  it('6. Replay Error Handling: emits REPLAY_UNAVAILABLE frame and closes with code 1013 (Try Again Later) on unrecoverable replay error', async () => {
    const failingServer = createAppServer({
      runDemoSimulator: false,
      seedOnStart: false,
      instanceId: `ws-err-test-${testSuffix}`,
      wsHubOptions: {
        replayFetcher: async () => {
          const err = new Error('getaddrinfo ENOTFOUND simulated-neon-host') as Error & { code: string };
          err.code = 'ENOTFOUND';
          throw err;
        },
      },
    });

    const failPort = await failingServer.start(0);
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${failPort}/ws?matchId=demo&since=0`);
      const receivedFrames: WsFrame[] = [];
      ws.on('message', (raw) => {
        receivedFrames.push(JSON.parse(raw.toString()) as WsFrame);
      });

      const closeCode = await new Promise<number>((resolve, reject) => {
        ws.once('error', reject);
        ws.once('close', (code) => resolve(code));
      });

      expect(closeCode).toBe(1013);
      expect(receivedFrames).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'error',
            code: 'REPLAY_UNAVAILABLE',
            retryable: true,
          }),
        ])
      );
    } finally {
      await failingServer.stop();
    }
  });
});
