import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BallRow, MatchRow, PredictionBucket } from '../src/db/schema.js';
import {
  applyDelivery,
  formatBallCitationLabel,
  formatBallCode,
  formatBallDisplay,
  type MatchEngineState,
} from '../src/engine/cricketRules.js';
import {
  buildFactSheetFromRows,
  verifyAskDraft,
  verifyBallCommentaryGrounded,
} from '../src/services/aiVerifier.js';
import { buildProviderRequestBody, callSmartLLM } from '../src/config/ai.js';
import { withDbRetry } from '../src/config/db.js';
import { moderateContent, runLayer1Moderation } from '../src/services/moderationService.js';
import { scorePrediction } from '../src/services/predictionScoring.js';

function baseMatchState(overrides: Partial<MatchEngineState> = {}): MatchEngineState {
  return {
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
    ...overrides,
  };
}

describe('Unit Tests — 1. Cricket Over Math & Rules', () => {
  it('advances legal balls 0.1 -> 0.5 -> 1.0 and unlocks next over', () => {
    let state = baseMatchState();
    const expectedOvers = ['0.1', '0.2', '0.3', '0.4', '0.5', '1.0'];

    for (let i = 0; i < 6; i++) {
      const res = applyDelivery(state, { runs: 1 });
      expect(res.scoreAfter.oversDisplay).toBe(expectedOvers[i]);
      expect(res.ballOver).toBe(1);
      expect(res.legalBallNumber).toBe(i + 1);
      expect(res.overCompleted).toBe(i === 5);
      expect(res.shouldSettleOver).toBe(i === 5);
      state = res.nextState;
    }

    expect(state.runs).toBe(6);
    expect(state.currentOver).toBe(2);
    expect(state.legalBallsInOver).toBe(0);
    expect(state.overStarted).toBe(false);
    expect(state.lastSeq).toBe(6);
  });

  it('wides and no-balls add runs WITHOUT advancing legalBallsInOver and still lock overStarted', () => {
    let state = baseMatchState();

    // Opening wide: +1 run, legal ball stays 0, overStarted flips true
    const wideRes = applyDelivery(state, { runs: 0, extrasType: 'wide' });
    expect(wideRes.normalized.isLegal).toBe(false);
    expect(wideRes.normalized.totalRuns).toBe(1);
    expect(wideRes.scoreAfter.oversDisplay).toBe('0.0');
    expect(wideRes.nextState.legalBallsInOver).toBe(0);
    expect(wideRes.nextState.overStarted).toBe(true);
    expect(wideRes.nextState.runs).toBe(1);
    state = wideRes.nextState;

    // No-ball + 4 off the bat: +5 total runs, legal ball still 0
    const nbRes = applyDelivery(state, { runs: 4, extrasType: 'no_ball' });
    expect(nbRes.normalized.isLegal).toBe(false);
    expect(nbRes.normalized.runsOffBat).toBe(4);
    expect(nbRes.normalized.extrasRuns).toBe(1);
    expect(nbRes.normalized.totalRuns).toBe(5);
    expect(nbRes.scoreAfter.oversDisplay).toBe('0.0');
    expect(nbRes.nextState.legalBallsInOver).toBe(0);
    expect(nbRes.nextState.runs).toBe(6);
    state = nbRes.nextState;

    // First legal ball after two extras -> 0.1
    const legalRes = applyDelivery(state, { runs: 2 });
    expect(legalRes.normalized.isLegal).toBe(true);
    expect(legalRes.scoreAfter.oversDisplay).toBe('0.1');
    expect(legalRes.nextState.legalBallsInOver).toBe(1);
    expect(legalRes.nextState.runs).toBe(8);
  });

  it('ends innings immediately on 10th wicket (mid-over) and flags partial over settlement', () => {
    const state = baseMatchState({
      innings: 1,
      currentOver: 3,
      legalBallsInOver: 2,
      overStarted: true,
      runs: 34,
      wickets: 9,
      lastSeq: 14,
    });

    const res = applyDelivery(state, { runs: 0, isWicket: true, wicketType: 'bowled' });
    expect(res.inningsEnded).toBe(true);
    expect(res.shouldSettleOver).toBe(true);
    expect(res.overCompleted).toBe(false);
    expect(res.nextState.status).toBe('innings_break');
    expect(res.nextState.target).toBe(35);
    expect(res.scoreAfter.oversDisplay).toBe('2.3');
  });

  it('ends match immediately when Team B reaches target in Innings 2 and preserves monotonic lastSeq across cycle rollover', () => {
    const state = baseMatchState({
      cycle: 1,
      innings: 2,
      currentOver: 4,
      legalBallsInOver: 1,
      overStarted: true,
      runs: 48,
      wickets: 3,
      target: 52,
      lastSeq: 50,
    });

    const winRes = applyDelivery(state, { runs: 4 });
    expect(winRes.inningsEnded).toBe(true);
    expect(winRes.shouldSettleOver).toBe(true);
    expect(winRes.nextState.status).toBe('completed');
    expect(winRes.nextState.runs).toBe(52);
    expect(winRes.ballSeq).toBe(51);

    // Next delivery rolls over to cycle = 2 and increments seq to 52 (NEVER resets to 1)
    const nextCycleRes = applyDelivery(winRes.nextState, { runs: 1 });
    expect(nextCycleRes.cycleTransitioned).toBe(true);
    expect(nextCycleRes.ballCycle).toBe(2);
    expect(nextCycleRes.ballInnings).toBe(1);
    expect(nextCycleRes.ballOver).toBe(1);
    expect(nextCycleRes.ballSeq).toBe(52);
    expect(nextCycleRes.nextState.runs).toBe(1);
    expect(nextCycleRes.nextState.target).toBeNull();
  });

  it('formats standard Cricbuzz ball notation (over - 1).<ball> with zero off-by-one discrepancy', () => {
    // Over 1 Ball 1 -> 0.1
    expect(formatBallCode({ over: 1, legalBallNumber: 1, isLegal: true })).toBe('0.1');
    expect(
      formatBallCitationLabel({ over: 1, legalBallNumber: 1, isLegal: true, seq: 1 })
    ).toBe('Ov 0.1 · #1');

    // Over 1 Ball 6 -> 0.6 (matches 1.0 ov scoreboard at end of Over 1, never Over 1.6)
    expect(formatBallCode({ over: 1, legalBallNumber: 6, isLegal: true })).toBe('0.6');
    expect(
      formatBallCitationLabel({ over: 1, legalBallNumber: 6, isLegal: true, seq: 6 })
    ).toBe('Ov 0.6 · #6');

    // Over 3 Ball 4 -> 2.4 (matches 2.4 ov scoreboard 1-to-1, never Over 3.4)
    expect(formatBallCode({ over: 3, legalBallNumber: 4, isLegal: true })).toBe('2.4');
    expect(
      formatBallCitationLabel({ over: 3, legalBallNumber: 4, isLegal: true, seq: 1660 })
    ).toBe('Ov 2.4 · #1660');

    // Wide on Ball 1 of Over 3 (legalBallNumber = 0, isLegal = false) -> 2.1 / 2.1 (WD)
    expect(formatBallCode({ over: 3, legalBallNumber: 0, isLegal: false })).toBe('2.1');
    expect(
      formatBallDisplay({ over: 3, legalBallNumber: 0, isLegal: false, extrasType: 'wide' })
    ).toBe('2.1 (WD)');
    expect(
      formatBallCitationLabel({
        over: 3,
        legalBallNumber: 0,
        isLegal: false,
        extrasType: 'wide',
        seq: 1557,
      })
    ).toBe('Ov 2.1 (WD) · #1557');

    // No-Ball after 4 legal balls of Over 2 (legalBallNumber = 4, isLegal = false) -> 1.5 / 1.5 (NB)
    expect(formatBallCode({ over: 2, legalBallNumber: 4, isLegal: false })).toBe('1.5');
    expect(
      formatBallDisplay({ over: 2, legalBallNumber: 4, isLegal: false, extrasType: 'no_ball' })
    ).toBe('1.5 (NB)');
    expect(
      formatBallCitationLabel({
        over: 2,
        legalBallNumber: 4,
        isLegal: false,
        extrasType: 'no_ball',
        seq: 1572,
      })
    ).toBe('Ov 1.5 (NB) · #1572');
  });
});

describe('Unit Tests — 2. Exact 3x3 Prediction Bucket Scoring Matrix (Strict Next-Up)', () => {
  const cases: Array<{ predicted: PredictionBucket; actualRuns: number; expected: number }> = [
    // Actual '0-5' (e.g. 3 runs)
    { predicted: '0-5', actualRuns: 0, expected: 10 },
    { predicted: '0-5', actualRuns: 5, expected: 10 },
    { predicted: '6-10', actualRuns: 3, expected: 3 },
    { predicted: '11+', actualRuns: 4, expected: 0 },
    // Actual '6-10' (e.g. 8 runs)
    { predicted: '0-5', actualRuns: 6, expected: 0 },
    { predicted: '6-10', actualRuns: 6, expected: 10 },
    { predicted: '6-10', actualRuns: 10, expected: 10 },
    { predicted: '11+', actualRuns: 8, expected: 3 },
    // Actual '11+' (e.g. 14 runs)
    { predicted: '0-5', actualRuns: 11, expected: 0 },
    { predicted: '6-10', actualRuns: 14, expected: 0 },
    { predicted: '11+', actualRuns: 11, expected: 10 },
    { predicted: '11+', actualRuns: 24, expected: 10 },
  ];

  it.each(cases)(
    'predicted=$predicted when actualRuns=$actualRuns awards $expected pts',
    ({ predicted, actualRuns, expected }) => {
      expect(scorePrediction(predicted, actualRuns)).toBe(expected);
    }
  );
});

describe('Unit Tests — 3. AI Post-Generation Deterministic Verifier & Failover', () => {
  const mockMatch: MatchRow = {
    id: 'demo',
    title: 'Mumbai Mavericks vs Chennai Chargers',
    teamA: 'Mumbai Mavericks',
    teamB: 'Chennai Chargers',
    oversPerInnings: 5,
    cycle: 1,
    innings: 1,
    currentOver: 2,
    legalBallsInOver: 0,
    overStarted: false,
    runs: 18,
    wickets: 0,
    target: null,
    status: 'live',
    lastSeq: 6,
    innings1Summary: null,
    innings2Summary: null,
    updatedAt: new Date(),
  };

  // 6 balls: 4, 4, 4, 4, 2, 0 -> R. Sharma = 18 runs off 6 balls (4 fours, 0 sixes)
  const runList = [4, 4, 4, 4, 2, 0];
  let running = 0;
  const mockBalls: BallRow[] = runList.map((r, idx) => {
    running += r;
    return {
      id: `ball-${idx + 1}`,
      matchId: 'demo',
      cycle: 1,
      seq: idx + 1,
      innings: 1,
      over: 1,
      ballInOver: idx + 1,
      legalBallNumber: idx + 1,
      isLegal: true,
      runsOffBat: r,
      extrasRuns: 0,
      totalRuns: r,
      extrasType: null,
      isWicket: false,
      wicketType: null,
      batter: 'R. Sharma',
      bowler: 'D. Chahar',
      scoreAfter: {
        runs: running,
        wickets: 0,
        oversDisplay: idx === 5 ? '1.0' : `0.${idx + 1}`,
        target: null,
        innings: 1,
        status: 'live',
      },
      commentary: null,
      createdAt: new Date(),
    };
  });

  const factSheet = buildFactSheetFromRows(mockMatch, mockBalls);

  it('passes a valid grounded answer with verified numbers, standard ballCode (0.6), and valid cited_seqs', () => {
    const result = verifyAskDraft(
      {
        status: 'answered',
        answer: 'R. Sharma has scored 18 runs off 6 balls with 4 fours in Over 1, finishing with a dot on 0.6.',
        cited_seqs: [1, 2, 3, 4, 5, 6],
      },
      factSheet
    );
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.normalizedCitedSeqs).toEqual([1, 2, 3, 4, 5, 6]);
    expect(factSheet.ballsBySeq.get(6)?.ballCode).toBe('0.6');
    expect(factSheet.ballsBySeq.get(6)?.label).toBe('Ov 0.6 · #6');
  });

  it('rejects fabricated seq IDs not in active cycle', () => {
    const result = verifyAskDraft(
      {
        status: 'answered',
        answer: 'R. Sharma scored 18 runs.',
        cited_seqs: [1, 99],
      },
      factSheet
    );
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('99'))).toBe(true);
  });

  it('rejects empty citations on factual answered claims', () => {
    const result = verifyAskDraft(
      {
        status: 'answered',
        answer: 'R. Sharma has scored 18 runs.',
        cited_seqs: [],
      },
      factSheet
    );
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => /missing valid citations/i.test(e))).toBe(true);
  });

  it('rejects numeric drift (evidence says 18 runs, model outputs 20 runs)', () => {
    const result = verifyAskDraft(
      {
        status: 'answered',
        answer: 'R. Sharma has scored 20 runs off 6 balls.',
        cited_seqs: [1, 2, 3, 4, 5],
      },
      factSheet
    );
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('20'))).toBe(true);
  });

  it('allows honest insufficient_evidence refusals with empty citations', () => {
    const result = verifyAskDraft(
      {
        status: 'insufficient_evidence',
        answer: 'Match records do not state who will win.',
        cited_seqs: [],
      },
      factSheet
    );
    expect(result.ok).toBe(true);
    expect(result.normalizedCitedSeqs).toEqual([]);
  });

  it('rejects ungrounded milestones in single-ball commentary and passes grounded commentary', () => {
    const sampleBall = {
      over: 1,
      ballInOver: 1,
      legalBallNumber: 1,
      isLegal: true,
      runsOffBat: 4,
      extrasRuns: 0,
      totalRuns: 4,
      isWicket: false,
      scoreAfter: {
        runs: 4,
        wickets: 0,
        oversDisplay: '0.1',
        target: null,
        innings: 1,
        status: 'live' as const,
      },
    };

    expect(
      verifyBallCommentaryGrounded('R. Sharma brings up his 50 with a blazing boundary!', sampleBall)
    ).toBe(false);
    expect(
      verifyBallCommentaryGrounded('What a crisp 4 through the covers by R. Sharma! Score 4/0.', sampleBall)
    ).toBe(true);
  });

  describe('OpenAI-Compatible Primary -> Fallback Failover', () => {
    let mockServer: http.Server;
    let baseUrl: string;

    beforeAll(async () => {
      mockServer = http.createServer((req, res) => {
        if (req.url === '/primary/chat/completions') {
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Rate limit exceeded' }));
          return;
        }
        if (req.url === '/fallback/chat/completions') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'fallback-model',
              choices: [{ message: { content: '{"ok":true}' } }],
            })
          );
          return;
        }
        if (req.url === '/llm-mod-flag/chat/completions') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'mock-fast',
              choices: [
                {
                  message: {
                    content: '{"flagged":true,"category":"sexual_explicit"}',
                  },
                },
              ],
            })
          );
          return;
        }
        if (req.url === '/mod/moderations') {
          let body = '';
          req.on('data', (c) => (body += c));
          req.on('end', () => {
            const parsed = JSON.parse(body) as { input: string };
            const flagged = /toxic-trigger/i.test(parsed.input);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                results: [{ flagged, categories: flagged ? { harassment: true } : {} }],
              })
            );
          });
          return;
        }
        res.writeHead(500);
        res.end('server error');
      });

      await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
      const addr = mockServer.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    });

    it('fails over automatically from primary 429 to configured fallback endpoint', async () => {
      const res = await callSmartLLM([{ role: 'user', content: 'ping' }], {
        overridePrimary: {
          baseUrl: `${baseUrl}/primary`,
          apiKey: 'test-primary-key-123456',
          model: 'primary-model',
        },
        overrideFallback: {
          baseUrl: `${baseUrl}/fallback`,
          apiKey: 'test-fallback-key-123456',
          model: 'fallback-model',
        },
      });
      expect(res).not.toBeNull();
      expect(res?.usedFallback).toBe(true);
      expect(res?.content).toBe('{"ok":true}');
    });

    it('enforces Layer 2 OpenAI moderation API and fails closed on API outage', async () => {
      const flagged = await moderateContent('You are a toxic-trigger person', {
        provider: 'openai',
        openAiConfig: {
          baseUrl: `${baseUrl}/mod`,
          apiKey: 'test-mod-key-123456',
          model: 'omni-moderation-latest',
        },
      });
      expect(flagged.allowed).toBe(false);
      expect(flagged.layer).toBe(2);

      const clean = await moderateContent('What a massive six over long-on!', {
        provider: 'openai',
        openAiConfig: {
          baseUrl: `${baseUrl}/mod`,
          apiKey: 'test-mod-key-123456',
          model: 'omni-moderation-latest',
        },
      });
      expect(clean.allowed).toBe(true);

      // Fail-closed when Layer 2 endpoint returns 500
      const outage = await moderateContent('Clean text during outage', {
        provider: 'openai',
        openAiConfig: {
          baseUrl: `${baseUrl}/broken`,
          apiKey: 'test-mod-key-123456',
          model: 'omni-moderation-latest',
        },
      });
      expect(outage.allowed).toBe(false);
      expect(outage.reason).toBe('moderation_unavailable');

      // Layer 2 llm-fast catches disguised sexual/abusive phrasing that slips past Layer 1
      const disguised = await moderateContent('meet me backstage for some private adult favors tonight', {
        provider: 'llm-fast',
        llmOptions: {
          overridePrimary: {
            baseUrl: `${baseUrl}/llm-mod-flag`,
            apiKey: 'test-fast-key-123456',
            model: 'mock-fast',
          },
        },
      });
      expect(disguised.allowed).toBe(false);
      expect(disguised.layer).toBe(2);
      expect(disguised.reason).toBe('sexual_explicit');
    });
  });
});

describe('Unit Tests — 4. Upgraded Multi-Layer Moderation (English Explicit + Hindi/Hinglish + Zero False Positives)', () => {
  it('blocks English profanity, explicit sexual/anatomical terms, threats, and obfuscated variants at 0ms', () => {
    const abusiveSamples = [
      'You are a fucking idiot',
      'What a load of sh1t',
      'Stop being such a b!tch',
      'f.u.c.k this bowler',
      'f u c k you',
      'fuuuuuck off',
      'Go die right now',
      'kill yourself',
      'Complete a$$hole move',
      'suck my dick right now',
      'show me your penis and vagina',
      'p.e.n.i.s in the chat',
      'send nudes and watch porn',
      'blowjob time',
      'p u s s y bowler',
    ];

    for (const sample of abusiveSamples) {
      const res = runLayer1Moderation(sample);
      expect(res.allowed, `Expected English explicit/abusive "${sample}" to be blocked`).toBe(false);
      expect(res.layer).toBe(1);
    }
  });

  it('blocks Romanized Hinglish (including variants/obfuscations) and Devanagari Hindi profanity/slurs at 0ms', () => {
    const hindiHinglishSamples = [
      'bhenchod kya bowling hai',
      'behenchod bowler',
      'madarchod umpire',
      'maadarchod out de diya',
      'tu ek number ka chutiya hai',
      'chuuutiya shot',
      'bhosdike catch pakad',
      'bsdk out ho gaya',
      'gaandu fielding',
      'lauda batting',
      'lund bowling',
      'randi rona band kar',
      'harami bowler',
      'mc bc kya chal raha hai',
      'b h e n c h o d',
      'तेरी माँ की चूत',
      'मादरचोद अंपायर',
      'बहनचोद क्या शॉट था',
      'चूतिया फील्डिंग',
      'भोसड़ीके आउट हो गया',
      'गांडू बॉलर',
    ];

    for (const sample of hindiHinglishSamples) {
      const res = runLayer1Moderation(sample);
      expect(res.allowed, `Expected Hindi/Hinglish "${sample}" to be blocked`).toBe(false);
      expect(res.layer).toBe(1);
    }
  });

  it('allows passionate cricket banter without false positives (zero false-positive guard)', () => {
    const cleanSamples = [
      'What a massive six!',
      'Kill that chase!',
      'Assam won the domestic trophy!',
      'What a hard hit down the ground!',
      'The pitch is cracking in the second innings!',
      'Only 4 balls left in the over!',
      'Class shot through cover, brilliant assist from the boundary fielder!',
      'Bumrah yorker got him out for a golden duck!',
      'Pass the popcorn, this chase is insane!',
      'Huge wicket in over 4, mass hit into the stands!',
      'Kya chakka mara hai bhai!!',
      'Destroy their bowling attack, he is on fire!',
    ];

    for (const sample of cleanSamples) {
      const res = runLayer1Moderation(sample);
      expect(res.allowed, `Expected benign cricket banter "${sample}" to be allowed`).toBe(true);
    }
  });

  it('builds Groq gpt-oss request bodies with max_completion_tokens >= 512 and reasoning_effort low, and strips unsupported params for Gemini', () => {
    const groqBody = buildProviderRequestBody(
      {
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: 'test-groq-key-1234567890',
        model: 'openai/gpt-oss-120b',
      },
      [{ role: 'user', content: 'hi' }],
      { maxTokens: 90, jsonMode: true }
    );
    expect(groqBody.max_completion_tokens).toBe(512);
    expect(groqBody.reasoning_effort).toBe('low');
    expect(groqBody.max_tokens).toBeUndefined();

    const geminiBody = buildProviderRequestBody(
      {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKey: 'AQ.test_1234567890',
        model: 'gemini-3.8-flash',
      },
      [{ role: 'user', content: 'hi' }],
      { maxTokens: 800, jsonMode: true, reasoningEffort: 'low' }
    );
    expect(geminiBody.max_tokens).toBe(800);
    expect(geminiBody.reasoning_effort).toBeUndefined();
    expect(geminiBody.frequency_penalty).toBeUndefined();
    expect(geminiBody.presence_penalty).toBeUndefined();
  });

  it('withDbRetry retries transient ENOTFOUND/ECONNRESET errors up to 2 times before succeeding', async () => {
    let attempts = 0;
    const val = await withDbRetry(async () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error('getaddrinfo ENOTFOUND neon.tech') as Error & { code: string };
        err.code = 'ENOTFOUND';
        throw err;
      }
      return 'recovered';
    }, [10, 20]);

    expect(attempts).toBe(3);
    expect(val).toBe('recovered');
  });
});
