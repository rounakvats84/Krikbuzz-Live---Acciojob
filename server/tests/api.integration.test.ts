import crypto from 'node:crypto';
import http from 'node:http';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createAppServer, type ServerBundle } from '../src/app.js';
import { db } from '../src/config/db.js';
import { redis } from '../src/config/redis.js';
import { balls, chatMessages, inningsSummaries, matches, predictions, users } from '../src/db/schema.js';
import { SEEDED_ACCOUNTS } from '../src/db/seed.js';
import { askTheMatch } from '../src/services/aiService.js';
import { settleOverPredictions } from '../src/services/predictionService.js';

describe('API Contract & Integration Tests (Neon Postgres + Local Docker Redis)', () => {
  let bundle: ServerBundle;
  let port: number;
  let fanToken: string;
  let adminToken: string;

  const testSuffix = crypto.randomBytes(4).toString('hex');
  const testMatchId = `test-api-${testSuffix}`;
  const createdEmails: string[] = [];

  beforeAll(async () => {
    bundle = createAppServer({
      runDemoSimulator: false,
      instanceId: `test-api-instance-${testSuffix}`,
      seedOnStart: true,
    });
    port = await bundle.start(0);

    // Create dedicated isolated test match (2 overs per innings for quick full/partial over testing)
    await db.insert(matches).values({
      id: testMatchId,
      title: 'Test XI vs Integration XI',
      teamA: 'Test XI',
      teamB: 'Integration XI',
      oversPerInnings: 2,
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

    const fanLogin = await request(bundle.app)
      .post('/api/auth/login')
      .send({ email: SEEDED_ACCOUNTS.fan.email, password: SEEDED_ACCOUNTS.fan.password });
    expect(fanLogin.status).toBe(200);
    fanToken = fanLogin.body.token;

    const adminLogin = await request(bundle.app)
      .post('/api/auth/login')
      .send({ email: SEEDED_ACCOUNTS.admin.email, password: SEEDED_ACCOUNTS.admin.password });
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.body.token;
  });

  afterAll(async () => {
    await bundle.stop();
    await db.delete(matches).where(eq(matches.id, testMatchId));
    for (const email of createdEmails) {
      const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
      if (u) {
        await redis.del(`rl:chat:${u.id}`).catch(() => {});
      }
      await db.delete(users).where(eq(users.email, email));
    }
  });

  it('GET /api/health returns 200 with DB and Redis healthy', async () => {
    const res = await request(bundle.app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.db).toBe('up');
    expect(res.body.redis).toBe('up');
    expect(typeof res.body.demoActive).toBe('boolean');
    expect(res.body.instanceId).toBe(`test-api-instance-${testSuffix}`);
  });

  it('Auth flow: signup (201), duplicate signup (409), login (200), invalid login (401)', async () => {
    const email = `fan-${testSuffix}@krikbuzz.test`;
    createdEmails.push(email);

    const signup = await request(bundle.app)
      .post('/api/auth/signup')
      .send({ email, password: 'TestPassword123!', name: 'Test Fan' });
    expect(signup.status).toBe(201);
    expect(signup.body.token).toBeTruthy();
    expect(signup.body.user.role).toBe('fan');
    expect(signup.body.user.email).toBe(email);

    const dup = await request(bundle.app)
      .post('/api/auth/signup')
      .send({ email, password: 'TestPassword123!', name: 'Duplicate Fan' });
    expect(dup.status).toBe(409);

    const loginOk = await request(bundle.app)
      .post('/api/auth/login')
      .send({ email, password: 'TestPassword123!' });
    expect(loginOk.status).toBe(200);
    expect(loginOk.body.token).toBeTruthy();

    const loginFail = await request(bundle.app)
      .post('/api/auth/login')
      .send({ email, password: 'WrongPassword!' });
    expect(loginFail.status).toBe(401);
  });

  it('RBAC on POST /api/matches/:id/simulate: 401 unauth, 403 fan, 201 admin with monotonic seq', async () => {
    const unauth = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/simulate`)
      .send({ runs: 4 });
    expect(unauth.status).toBe(401);

    const asFan = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/simulate`)
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ runs: 4 });
    expect(asFan.status).toBe(403);

    const notFound = await request(bundle.app)
      .post('/api/matches/non-existent-match/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 4 });
    expect(notFound.status).toBe(404);

    // Before Over 1 starts, test valid prediction + double-submit + wide lock!
    const pred1 = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ over: 1, bucket: '6-10' });
    expect(pred1.status).toBe(201);
    expect(pred1.body.status).toBe('pending');

    // Duplicate prediction for same over -> 409
    const dupPred = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ over: 1, bucket: '0-5' });
    expect(dupPred.status).toBe(409);

    // Admin bowls Ball 1 of Over 1 as a WIDE (+1 run, legalBallsInOver still 0, overStarted = true!)
    const simWide = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 0, extrasType: 'wide', batter: 'V. Kohli', bowler: 'M. Starc' });
    expect(simWide.status).toBe(201);
    expect(simWide.body.ball.seq).toBe(1);
    expect(simWide.body.match.runs).toBe(1);
    expect(simWide.body.match.legalBallsInOver).toBe(0);
    expect(simWide.body.match.overStarted).toBe(true);

    // Another user tries to submit prediction for Over 1 AFTER the opening Wide -> MUST be locked (409)!
    const lockedPred = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ over: 1, bucket: '6-10' });
    expect(lockedPred.status).toBe(409);

    // Admin can still predict upcoming Over 2 (not started yet!)
    const predOver2 = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ over: 2, bucket: '0-5' });
    expect(predOver2.status).toBe(201);

    // Finish Over 1: 6 legal balls totaling 7 more runs -> Over 1 total = 1 (wide) + 7 = 8 runs ('6-10' -> exact 10 pts!)
    const over1Runs = [1, 2, 0, 4, 0, 0];
    for (let i = 0; i < over1Runs.length; i++) {
      const r = await request(bundle.app)
        .post(`/api/matches/${testMatchId}/simulate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runs: over1Runs[i], batter: 'V. Kohli', bowler: 'M. Starc' });
      expect(r.status).toBe(201);
      expect(r.body.ball.seq).toBe(i + 2);
    }

    // Verify Over 1 prediction automatically settled -> 10 pts
    const fanPreds = await request(bundle.app)
      .get(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${fanToken}`);
    expect(fanPreds.status).toBe(200);
    expect(fanPreds.body.predictions[0].status).toBe('scored');
    expect(fanPreds.body.predictions[0].pointsAwarded).toBe(10);

    // Verify Leaderboard reflects the 10 pts
    const lb1 = await request(bundle.app).get(`/api/matches/${testMatchId}/leaderboard`);
    expect(lb1.status).toBe(200);
    expect(lb1.body.entries[0].totalPoints).toBe(10);
    expect(lb1.body.entries[0].correctCount).toBe(1);

    // Verify idempotent re-run of settlement does NOT double-award points
    const rerun = await settleOverPredictions({
      matchId: testMatchId,
      cycle: 1,
      innings: 1,
      over: 1,
    });
    expect(rerun.settledCount).toBe(0);

    const lbAfterRerun = await request(bundle.app).get(`/api/matches/${testMatchId}/leaderboard`);
    expect(lbAfterRerun.body.entries[0].totalPoints).toBe(10);

    // Complete Over 2 (6 legal dots -> 0 runs -> Innings 1 ends at 8/0, target = 9)
    for (let i = 0; i < 6; i++) {
      const r = await request(bundle.app)
        .post(`/api/matches/${testMatchId}/simulate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runs: 0, batter: 'R. Sharma', bowler: 'P. Cummins' });
      expect(r.status).toBe(201);
    }

    // Verify Innings 1 ended -> status = 'innings_break', target = 9
    const ballsAfterInn1 = await request(bundle.app).get(`/api/matches/${testMatchId}/balls`);
    expect(ballsAfterInn1.body.match.status).toBe('innings_break');
    expect(ballsAfterInn1.body.match.target).toBe(9);

    // Partial-Over Settlement Test:
    // Fan predicts Innings 2, Over 1 = '11+' during innings_break
    const inn2Pred = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 2, over: 1, bucket: '11+' });
    expect(inn2Pred.status).toBe(201);

    // Team B chases target 9 in just 2 balls (6 + 6 = 12 runs -> '11+' -> match completes mid-over!)
    await request(bundle.app)
      .post(`/api/matches/${testMatchId}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 6, batter: 'T. Head', bowler: 'J. Bumrah' });
    const winningBall = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 6, batter: 'T. Head', bowler: 'J. Bumrah' });
    expect(winningBall.status).toBe(201);
    expect(winningBall.body.match.status).toBe('completed');

    // Verify partial Over 1 prediction was immediately settled (12 runs -> '11+' -> 10 pts)
    const fanPredsAfter = await request(bundle.app)
      .get(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${fanToken}`);
    const inn2Row = fanPredsAfter.body.predictions.find(
      (p: { innings: number; over: number }) => p.innings === 2 && p.over === 1
    );
    expect(inn2Row.status).toBe('scored');
    expect(inn2Row.pointsAwarded).toBe(10);

    // Ensure zero pending predictions remain on this match
    const pendingLeft = await db
      .select()
      .from(predictions)
      .where(eq(predictions.matchId, testMatchId));
    expect(pendingLeft.every((p) => p.status === 'scored')).toBe(true);
  });

  it('Chat: 5 clean messages succeed (201), 6th within 10s fails with 429; abusive message fails with 422 and is never saved or broadcast', async () => {
    const rateUserEmail = `chat-rl-${testSuffix}@krikbuzz.test`;
    const abuseUserEmail = `chat-ab-${testSuffix}@krikbuzz.test`;
    createdEmails.push(rateUserEmail, abuseUserEmail);

    const u1 = await request(bundle.app)
      .post('/api/auth/signup')
      .send({ email: rateUserEmail, password: 'ChatUser123!', name: 'Rate Test Fan' });
    const u2 = await request(bundle.app)
      .post('/api/auth/signup')
      .send({ email: abuseUserEmail, password: 'ChatUser123!', name: 'Mod Test Fan' });

    const token1 = u1.body.token as string;
    const token2 = u2.body.token as string;

    // Connect a WS listener to verify abusive message is NEVER broadcast
    const receivedChatTexts: string[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${testMatchId}&since=0`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as { type: string; message?: { text: string } };
      if (frame.type === 'chat' && frame.message) {
        receivedChatTexts.push(frame.message.text);
      }
    });

    // Wait briefly for initial replay handshake to enter 'live'
    await new Promise((r) => setTimeout(r, 150));

    // Send 5 clean cricket banter messages concurrently so all 5 land well inside the 10s sliding window
    const cleanBanter = [
      'What a massive six!',
      'Kill that chase!',
      'Assam won and this team is on fire!',
      'Hard hit, pitch is cracking now!',
      'Only 3 balls left in the over!',
    ];
    const cleanResults = await Promise.all(
      cleanBanter.map((text) =>
        request(bundle.app)
          .post(`/api/matches/${testMatchId}/chat`)
          .set('Authorization', `Bearer ${token1}`)
          .send({ text })
          .then((res) => ({ text, status: res.status }))
      )
    );
    for (const r of cleanResults) {
      expect(r.status, `Expected clean cricket phrase "${r.text}" to pass (201)`).toBe(201);
    }

    // 6th message within 10s returns 429 + Retry-After
    const sixth = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/chat`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ text: 'Sixth message within 10s should be rate limited' });
    expect(sixth.status).toBe(429);
    expect(sixth.headers['retry-after']).toBeTruthy();

    // Abusive messages (English explicit sexual/anatomical + Romanized Hinglish + Devanagari Hindi) all return 422
    const abusiveBatch = [
      'You fucking idiot, f.u.c.k off!',
      'Show your penis and vagina in chat',
      'Bhenchod kya bowling kar raha hai chutiya',
      'मादरचोद अंपायर ने गलत आउट दिया',
    ];
    for (const abusiveText of abusiveBatch) {
      const abusiveRes = await request(bundle.app)
        .post(`/api/matches/${testMatchId}/chat`)
        .set('Authorization', `Bearer ${token2}`)
        .send({ text: abusiveText });
      expect(abusiveRes.status, `Expected "${abusiveText}" to be rejected (422)`).toBe(422);
    }

    await new Promise((r) => setTimeout(r, 200));
    ws.close();

    // Verify ALL abusive messages are completely absent from Neon DB
    const dbMsgs = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.matchId, testMatchId));
    for (const abusiveText of abusiveBatch) {
      expect(dbMsgs.some((m) => m.text === abusiveText)).toBe(false);
    }
    expect(dbMsgs.length).toBe(5);

    // Verify abusive messages were NEVER broadcast over WS
    for (const abusiveText of abusiveBatch) {
      expect(receivedChatTexts).not.toContain(abusiveText);
    }
    expect(receivedChatTexts.length).toBe(5);
  });

  it('Ask the Match: returns grounded answer with valid citedSeqs matching real Neon rows and refuses future/out-of-scope questions', async () => {
    const realBalls = await db
      .select()
      .from(balls)
      .where(eq(balls.matchId, testMatchId));
    const realBallsBySeq = new Map(realBalls.map((b) => [b.seq, b]));
    expect(realBallsBySeq.size).toBeGreaterThan(0);

    const grounded = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/ask`)
      .send({ question: 'Who is the top scorer so far?' });
    expect(grounded.status).toBe(200);
    expect(grounded.body.status).toBe('answered');
    expect(Array.isArray(grounded.body.citedSeqs)).toBe(true);
    expect(grounded.body.citedSeqs.length).toBeGreaterThan(0);
    for (const seq of grounded.body.citedSeqs as number[]) {
      expect(realBallsBySeq.has(seq)).toBe(true);
    }
    expect(grounded.body.citations.length).toBe(grounded.body.citedSeqs.length);
    for (const cite of grounded.body.citations as Array<{ seq: number; label: string }>) {
      expect(cite.label).toMatch(/^Ov \d+\.[1-6]( \((WD|NB)\))? · #\d+$/);
      const b = realBallsBySeq.get(cite.seq)!;
      const expectedCompleted = b.over - 1;
      const expectedBallNum = b.isLegal ? b.legalBallNumber : Math.min(6, b.legalBallNumber + 1);
      expect(cite.label).toContain(`Ov ${expectedCompleted}.${expectedBallNum}`);
    }

    // Future / out-of-scope question must return insufficient_evidence
    const futureQ = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/ask`)
      .send({ question: 'Who will win the next match tomorrow?' });
    expect(futureQ.status).toBe(200);
    expect(futureQ.body.status).toBe('insufficient_evidence');
    expect(futureQ.body.citedSeqs).toEqual([]);

    // Abusive question returns 422
    const abusiveQ = await request(bundle.app)
      .post(`/api/matches/${testMatchId}/ask`)
      .send({ question: 'Why is this batter such a fucking idiot?' });
    expect(abusiveQ.status).toBe(422);
  });

  it('Ask the Match Stage 4 Verifier: retries once on numeric drift and fails closed if retry also hallucinates', async () => {
    let retryCalls = 0;
    let failCalls = 0;

    const mockLlmServer = http.createServer((req, res) => {
      if (req.url === '/retry-then-pass/chat/completions') {
        retryCalls += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (retryCalls === 1) {
          // Attempt 1: hallucinated numeric drift (999 runs)
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      status: 'answered',
                      answer: 'T. Head scored 999 runs in this match.',
                      cited_seqs: [14, 15],
                    }),
                  },
                },
              ],
            })
          );
        } else {
          // Attempt 2: corrected grounded answer (12 runs off 2 balls)
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      status: 'answered',
                      answer: 'T. Head scored 12 runs off 2 balls.',
                      cited_seqs: [14, 15],
                    }),
                  },
                },
              ],
            })
          );
        }
        return;
      }

      if (req.url === '/always-hallucinate/chat/completions') {
        failCalls += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    status: 'answered',
                    answer: 'Hallucinated secret score 888 runs!',
                    cited_seqs: [9999],
                  }),
                },
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockLlmServer.listen(0, '127.0.0.1', () => resolve()));
    const { port: llmPort } = mockLlmServer.address() as { port: number };

    try {
      const recovered = await askTheMatch({
        matchId: testMatchId,
        rawBody: { question: 'How many runs did T. Head score?' },
        llmOptions: {
          overridePrimary: {
            baseUrl: `http://127.0.0.1:${llmPort}/retry-then-pass`,
            apiKey: 'mock-smart-key-123456',
            model: 'mock-smart',
          },
        },
      });
      expect(retryCalls).toBe(2);
      expect(recovered.status).toBe('answered');
      expect(recovered.answer).toContain('12 runs');
      expect(recovered.citedSeqs).toEqual([14, 15]);

      const failedClosed = await askTheMatch({
        matchId: testMatchId,
        rawBody: { question: 'How many runs did T. Head score?' },
        llmOptions: {
          overridePrimary: {
            baseUrl: `http://127.0.0.1:${llmPort}/always-hallucinate`,
            apiKey: 'mock-smart-key-123456',
            model: 'mock-smart',
          },
        },
      });
      expect(failCalls).toBe(2);
      expect(failedClosed.status).toBe('insufficient_evidence');
      expect(failedClosed.answer).not.toContain('888');
      expect(failedClosed.citedSeqs).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => mockLlmServer.close(() => resolve()));
    }
  });

  it('G2 Auto Innings Summaries are persisted in Neon for completed innings', async () => {
    // Wait briefly for async G2 summary jobs triggered by earlier innings endings to flush
    let rows: Array<typeof inningsSummaries.$inferSelect> = [];
    for (let i = 0; i < 20; i++) {
      rows = await db
        .select()
        .from(inningsSummaries)
        .where(eq(inningsSummaries.matchId, testMatchId));
      if (rows.length >= 2) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    expect(rows.length).toBeGreaterThanOrEqual(2);
    const inn1 = rows.find((r) => r.innings === 1);
    const inn2 = rows.find((r) => r.innings === 2);
    expect(inn1?.summary).toContain('8/0');
    expect(inn2?.summary).toContain('12/0');
  });
});
