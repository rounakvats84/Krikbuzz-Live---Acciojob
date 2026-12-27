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
  computeBattingOrderState,
  getNextScriptedDelivery,
  MATCH_SCRIPTS,
  SECONDARY_MATCH_LINEUPS,
  type PriorInningsBall,
} from '../src/engine/scripts.js';
import {
  buildDeterministicInningsHighlights,
  buildDeterministicInningsSummary,
  buildFactSheetFromRows,
  pluralize,
  sanitizeBallCommentary,
  summaryMentionsExactScore,
  verifyAskDraft,
  verifyBallCommentaryGrounded,
  verifyInningsSummaryDraft,
} from '../src/services/aiVerifier.js';
import {
  generateBallCommentaryAsync,
  isHighExcitementBall,
  resetCommentaryCooldownForTests,
} from '../src/services/aiService.js';
import type { SerializedBall, WsHub } from '../src/ws/wsHub.js';
import { buildProviderRequestBody, callFastLLM, callSmartLLM } from '../src/config/ai.js';
import { buildMatchWsUrl, deriveWsBaseUrl } from '../../client/src/utils/wsUrl.js';
import {
  getNextPredictableTarget as clientGetNextPredictableTarget,
  isPredictionTargetOpen as clientIsPredictionTargetOpen,
} from '../../client/src/utils/predictionWindow.js';
import {
  getNextPredictableTarget,
  isPredictionTargetOpen,
  type PredictionMatchState,
} from '../src/engine/predictionWindow.js';
import { sanitizeDbLogMessage, withDbRetry } from '../src/config/db.js';
import { parseEnv } from '../src/config/env.js';
import { sanitizeRedisLogMessage } from '../src/config/redis.js';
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
    innings1Highlights: null,
    innings2Highlights: null,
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

  it('G2 3-Highlights Verifier & Deterministic Fallback enforce exact 3 valid grounded highlights', () => {
    const detHighlights = buildDeterministicInningsHighlights(factSheet, 1);
    expect(detHighlights).toHaveLength(3);
    for (const h of detHighlights) {
      expect(factSheet.validSeqSet.has(h.seq)).toBe(true);
      expect(h.ballLabel).toMatch(/^Ov \d+\.[1-6]( \((WD|NB)\))? · #\d+$/);
      expect(h.title.length).toBeGreaterThan(2);
      expect(h.detail.length).toBeGreaterThan(5);
    }

    // Valid LLM draft passes and attaches canonical Ov X.Y · #<seq> labels
    const valid = verifyInningsSummaryDraft(
      {
        summary: 'Mumbai Mavericks batted first and posted 18/0 in 1.0 overs, setting a target of 19.',
        highlights: [
          { title: 'Top Scorer', detail: 'R. Sharma scored 18 runs off 6 balls.', seq: 4 },
          { title: 'Opening Boundary', detail: 'R. Sharma hit 4 on 0.1.', seq: 1 },
          { title: 'Over 1 Surge', detail: 'Over 1 produced 18 runs.', seq: 5 },
        ],
      },
      factSheet,
      1
    );
    expect(valid.ok).toBe(true);
    expect(valid.highlights).toHaveLength(3);
    expect(valid.highlights[0]?.ballLabel).toBe('Ov 0.4 · #4');

    // Rejects fabricated seq (999)
    const badSeq = verifyInningsSummaryDraft(
      {
        summary: 'Mumbai Mavericks posted 18/0 in 1.0 overs.',
        highlights: [
          { title: 'A', detail: 'R. Sharma scored 18 runs.', seq: 999 },
          { title: 'B', detail: 'Over 1 produced 18 runs.', seq: 2 },
          { title: 'C', detail: 'R. Sharma hit 4.', seq: 3 },
        ],
      },
      factSheet,
      1
    );
    expect(badSeq.ok).toBe(false);
    expect(badSeq.errors.some((e) => e.includes('999'))).toBe(true);

    // Rejects fabricated numbers (e.g. 77 runs)
    const badNum = verifyInningsSummaryDraft(
      {
        summary: 'Mumbai Mavericks posted 18/0 in 1.0 overs.',
        highlights: [
          { title: 'A', detail: 'R. Sharma scored 77 runs.', seq: 1 },
          { title: 'B', detail: 'Over 1 produced 18 runs.', seq: 2 },
          { title: 'C', detail: 'R. Sharma hit 4.', seq: 3 },
        ],
      },
      factSheet,
      1
    );
    expect(badNum.ok).toBe(false);
    expect(badNum.errors.some((e) => e.includes('77'))).toBe(true);

    // Rejects wrong length (only 2 highlights)
    const wrongLen = verifyInningsSummaryDraft(
      {
        summary: 'Mumbai Mavericks posted 18/0 in 1.0 overs.',
        highlights: [
          { title: 'A', detail: 'R. Sharma scored 18 runs.', seq: 1 },
          { title: 'B', detail: 'Over 1 produced 18 runs.', seq: 2 },
        ],
      },
      factSheet,
      1
    );
    expect(wrongLen.ok).toBe(false);

    // Rejects Innings 1 "falling short" semantic hallucination
    const badSemantics = verifyInningsSummaryDraft(
      {
        summary: 'Mumbai Mavericks posted 18/0 in 1.0 overs, falling just short of the target.',
        highlights: [
          { title: 'A', detail: 'R. Sharma scored 18 runs.', seq: 1 },
          { title: 'B', detail: 'Over 1 produced 18 runs.', seq: 2 },
          { title: 'C', detail: 'R. Sharma hit 4.', seq: 3 },
        ],
      },
      factSheet,
      1
    );
    expect(badSemantics.ok).toBe(false);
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

  it('builds Groq qwen/qwen3.8-27b & openai/gpt-oss-safeguard-20b payloads safely without reasoning_format raw in JSON mode', async () => {
    const qwenBody = buildProviderRequestBody(
      {
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: 'test-groq-key-1234567890',
        model: 'qwen/qwen3.8-27b',
      },
      [{ role: 'user', content: 'summarize' }],
      {
        maxTokens: 512,
        jsonSchema: {
          name: 'test_schema',
          strict: true,
          schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
        },
      }
    );
    expect(qwenBody.max_completion_tokens).toBe(1024);
    expect(qwenBody.reasoning_effort).toBe('low');
    expect(qwenBody.reasoning_format).toBeUndefined();
    expect(qwenBody.response_format).toEqual(
      expect.objectContaining({ type: 'json_schema' })
    );

    const safeguardBody = buildProviderRequestBody(
      {
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: 'test-groq-key-1234567890',
        model: 'openai/gpt-oss-safeguard-20b',
      },
      [{ role: 'user', content: 'classify' }],
      { maxTokens: 512, jsonMode: true }
    );
    expect(safeguardBody.max_completion_tokens).toBe(512);
    expect(safeguardBody.reasoning_effort).toBe('low');
    expect(safeguardBody.reasoning_format).toBeUndefined();

    // Safeguard fallback is skipped for purpose='commentary' when primary fails so 3 RPM cap isn't burned
    await expect(
      callFastLLM([{ role: 'user', content: 'commentary' }], {
        purpose: 'commentary',
        overridePrimary: {
          baseUrl: 'http://127.0.0.1:1/dead',
          apiKey: 'test-key-12345678',
          model: 'openai/gpt-oss-20b',
        },
        overrideFallback: {
          baseUrl: 'http://127.0.0.1:1/should-not-call',
          apiKey: 'test-key-12345678',
          model: 'openai/gpt-oss-safeguard-20b',
        },
        timeoutMs: 300,
      })
    ).rejects.toThrow();

    // NVIDIA NIM request body sets stream:false, max_tokens>=1024, reasoning_budget, and strips Groq-only fields
    const nimBody = buildProviderRequestBody(
      {
        baseUrl: 'https://integrate.api.nvidia.com/v1',
        apiKey: 'nvapi-test-key-1234567890',
        model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      },
      [{ role: 'user', content: 'commentary' }],
      { maxTokens: 512, purpose: 'commentary', reasoningEffort: 'low' }
    );
    expect(nimBody.stream).toBe(false);
    expect(nimBody.max_tokens).toBe(1024);
    expect(nimBody.reasoning_budget).toBe(128);
    expect(nimBody.reasoning_effort).toBeUndefined();
    // NVIDIA NIM commentary sanitization & false-duck / foreign-team guardrail checks
    const glued =
      'V. Kohli smashes H. Rana for four, taking the total to 18!V. Kohli smashes H. Rana for four, taking the total to 18!';
    expect(sanitizeBallCommentary(glued)).toBe(
      'V. Kohli smashes H. Rana for four, taking the total to 18!'
    );
    const wicketBall = {
      over: 2,
      ballInOver: 4,
      legalBallNumber: 4,
      isLegal: true,
      runsOffBat: 0,
      extrasRuns: 0,
      totalRuns: 0,
      isWicket: true,
      batter: 'V. Kohli',
      bowler: 'H. Rana',
      scoreAfter: { runs: 18, wickets: 1, oversDisplay: '1.4', target: null, innings: 1, status: 'live' as const },
    };
    expect(verifyBallCommentaryGrounded(glued, wicketBall)).toBe(false);
    expect(
      verifyBallCommentaryGrounded('H. Rana strikes! V. Kohli caught for a duck at 18/1.', wicketBall)
    ).toBe(false);
    expect(
      verifyBallCommentaryGrounded('Perera departs as South Africa strike early!', wicketBall)
    ).toBe(false);
    expect(
      verifyBallCommentaryGrounded('H. Rana strikes! V. Kohli is caught as the score moves to 18/1!', wicketBall)
    ).toBe(true);
  });

  it('wsUrl helpers cleanly convert http:// -> ws:// and https:// -> wss:// for Phase 3 deployment portability', () => {
    expect(deriveWsBaseUrl('http://localhost:4000')).toBe('ws://localhost:4000');
    expect(deriveWsBaseUrl('http://localhost:4000/')).toBe('ws://localhost:4000');
    expect(deriveWsBaseUrl('https://krikbuzz.up.railway.app')).toBe('wss://krikbuzz.up.railway.app');
    expect(deriveWsBaseUrl('https://krikbuzz.up.railway.app/')).toBe('wss://krikbuzz.up.railway.app');

    expect(buildMatchWsUrl('http://localhost:4000', 'demo', 0)).toBe(
      'ws://localhost:4000/ws?matchId=demo&since=0'
    );
    expect(buildMatchWsUrl('https://krikbuzz.up.railway.app', 'demo', 42)).toBe(
      'wss://krikbuzz.up.railway.app/ws?matchId=demo&since=42'
    );
  });
});

describe('Unit Tests — 5. Phase 2A Cleanup (Batting Order Integrity, Pluralization, G2 Score Formats & Commentary Throttle)', () => {
  it('enforces unique 11-player lineups across all 3 rotating scripts and secondary matches', () => {
    for (const script of MATCH_SCRIPTS) {
      expect(script.teamABatters).toHaveLength(11);
      expect(new Set(script.teamABatters).size).toBe(11);
      expect(script.teamBBatters).toHaveLength(11);
      expect(new Set(script.teamBBatters).size).toBe(11);
    }
    const indAus = SECONDARY_MATCH_LINEUPS['ind-aus-t20']!;
    expect(indAus.teamABatters).toHaveLength(11);
    expect(new Set(indAus.teamABatters).size).toBe(11);
    expect(indAus.teamBBatters).toHaveLength(11);
    expect(new Set(indAus.teamBBatters).size).toBe(11);
  });

  it('never recycles a dismissed batter across every innings of all 3 rotating scripts and rotates strike on odd runs & over ends', () => {
    for (let cycle = 1; cycle <= MATCH_SCRIPTS.length; cycle++) {
      let state = baseMatchState({ cycle, innings: 1, oversPerInnings: 5 });

      for (const innings of [1, 2] as const) {
        if (innings === 2) {
          state = {
            ...state,
            innings: 2,
            status: 'innings_break',
            currentOver: 1,
            legalBallsInOver: 0,
            overStarted: false,
            runs: 0,
            wickets: 0,
          };
        }

        const priorBalls: PriorInningsBall[] = [];
        const dismissedBatters = new Set<string>();
        let safetyCap = 0;

        while (safetyCap < 60) {
          safetyCap += 1;
          const scripted = getNextScriptedDelivery({
            matchId: 'demo',
            cycle,
            innings,
            currentOver: state.status === 'live' ? state.currentOver : 1,
            wickets: state.status === 'live' ? state.wickets : 0,
            deliveryIndexInInnings: priorBalls.length,
            priorInningsBalls: priorBalls,
          });

          // Core invariant: NO already-dismissed batter may ever bat again in the same innings
          expect(
            dismissedBatters.has(scripted.batter),
            `Cycle ${cycle} Innings ${innings} Ball ${priorBalls.length + 1}: dismissed batter "${scripted.batter}" was recycled!`
          ).toBe(false);

          const res = applyDelivery(state, scripted);
          if (res.normalized.isWicket) {
            dismissedBatters.add(scripted.batter);
          }

          priorBalls.push({
            isLegal: res.normalized.isLegal,
            legalBallNumber: res.legalBallNumber,
            runsOffBat: res.normalized.runsOffBat,
            extrasRuns: res.normalized.extrasRuns,
            extrasType: res.normalized.extrasType,
            isWicket: res.normalized.isWicket,
            batter: scripted.batter,
          });

          state = res.nextState;
          if (res.inningsEnded) break;
        }

        expect(priorBalls.length).toBeGreaterThan(0);
      }
    }

    // Explicit strike-rotation check: odd run swaps strike, over-end swaps strike, wicket brings #3 (never #0/#1 back)
    const lineup = ['Opener A', 'Opener B', 'Bat 3', 'Bat 4', 'Bat 5'];
    // Ball 1: single -> Opener B takes strike
    const afterSingle = computeBattingOrderState(lineup, [
      { isLegal: true, legalBallNumber: 1, runsOffBat: 1, extrasRuns: 0, extrasType: null, isWicket: false, batter: 'Opener A' },
    ]);
    expect(lineup[afterSingle.strikerIndex]).toBe('Opener B');

    // Ball 2: Opener B gets out -> Bat 3 replaces Opener B (Opener B dismissed forever)
    const afterWicket = computeBattingOrderState(lineup, [
      { isLegal: true, legalBallNumber: 1, runsOffBat: 1, extrasRuns: 0, extrasType: null, isWicket: false, batter: 'Opener A' },
      { isLegal: true, legalBallNumber: 2, runsOffBat: 0, extrasRuns: 0, extrasType: null, isWicket: true, batter: 'Opener B' },
    ]);
    expect(lineup[afterWicket.strikerIndex]).toBe('Bat 3');
    expect(lineup[afterWicket.nonStrikerIndex]).toBe('Opener A');
    expect(afterWicket.dismissedIndices.has(1)).toBe(true);

    // Ball 6 (end of over, 0 runs): strike swaps to non-striker Opener A
    const afterOverEnd = computeBattingOrderState(lineup, [
      { isLegal: true, legalBallNumber: 6, runsOffBat: 0, extrasRuns: 0, extrasType: null, isWicket: false, batter: 'Opener A' },
    ]);
    expect(lineup[afterOverEnd.strikerIndex]).toBe('Opener B');
  });

  it('formats singular/plural cricket nouns cleanly and accepts standard score notation in G2 verifier', () => {
    expect(pluralize(1, 'four')).toBe('1 four');
    expect(pluralize(2, 'four')).toBe('2 fours');
    expect(pluralize(0, 'four')).toBe('0 fours');
    expect(pluralize(1, 'six', 'sixes')).toBe('1 six');
    expect(pluralize(2, 'six', 'sixes')).toBe('2 sixes');
    expect(pluralize(0, 'six', 'sixes')).toBe('0 sixes');
    expect(pluralize(1, 'run')).toBe('1 run');
    expect(pluralize(1, 'wicket')).toBe('1 wicket');
    expect(pluralize(1, 'extra')).toBe('1 extra');

    // Build an innings with exactly 1 four, 1 six, 1 wicket, 1 extra
    const oneEachMatch: MatchRow = {
      id: 'demo',
      title: 'Mumbai Mavericks vs Chennai Chargers',
      teamA: 'Mumbai Mavericks',
      teamB: 'Chennai Chargers',
      oversPerInnings: 5,
      cycle: 1,
      innings: 1,
      currentOver: 1,
      legalBallsInOver: 3,
      overStarted: true,
      runs: 11,
      wickets: 1,
      target: null,
      status: 'innings_break',
      lastSeq: 4,
      innings1Summary: null,
      innings2Summary: null,
      innings1Highlights: null,
      innings2Highlights: null,
      updatedAt: new Date(),
    };
    const oneEachBalls: BallRow[] = [
      {
        id: 'p1',
        matchId: 'demo',
        cycle: 1,
        seq: 1,
        innings: 1,
        over: 1,
        ballInOver: 1,
        legalBallNumber: 1,
        isLegal: true,
        runsOffBat: 4,
        extrasRuns: 0,
        totalRuns: 4,
        extrasType: null,
        isWicket: false,
        wicketType: null,
        batter: 'R. Sharma',
        bowler: 'D. Chahar',
        scoreAfter: { runs: 4, wickets: 0, oversDisplay: '0.1', target: null, innings: 1, status: 'live' },
        commentary: null,
        createdAt: new Date(),
      },
      {
        id: 'p2',
        matchId: 'demo',
        cycle: 1,
        seq: 2,
        innings: 1,
        over: 1,
        ballInOver: 2,
        legalBallNumber: 2,
        isLegal: true,
        runsOffBat: 6,
        extrasRuns: 0,
        totalRuns: 6,
        extrasType: null,
        isWicket: false,
        wicketType: null,
        batter: 'R. Sharma',
        bowler: 'D. Chahar',
        scoreAfter: { runs: 10, wickets: 0, oversDisplay: '0.2', target: null, innings: 1, status: 'live' },
        commentary: null,
        createdAt: new Date(),
      },
      {
        id: 'p3',
        matchId: 'demo',
        cycle: 1,
        seq: 3,
        innings: 1,
        over: 1,
        ballInOver: 3,
        legalBallNumber: 2,
        isLegal: false,
        runsOffBat: 0,
        extrasRuns: 1,
        totalRuns: 1,
        extrasType: 'wide',
        isWicket: false,
        wicketType: null,
        batter: 'R. Sharma',
        bowler: 'D. Chahar',
        scoreAfter: { runs: 11, wickets: 0, oversDisplay: '0.2', target: null, innings: 1, status: 'live' },
        commentary: null,
        createdAt: new Date(),
      },
      {
        id: 'p4',
        matchId: 'demo',
        cycle: 1,
        seq: 4,
        innings: 1,
        over: 1,
        ballInOver: 4,
        legalBallNumber: 3,
        isLegal: true,
        runsOffBat: 0,
        extrasRuns: 0,
        totalRuns: 0,
        extrasType: null,
        isWicket: true,
        wicketType: 'bowled',
        batter: 'R. Sharma',
        bowler: 'D. Chahar',
        scoreAfter: { runs: 11, wickets: 1, oversDisplay: '0.3', target: null, innings: 1, status: 'innings_break' },
        commentary: null,
        createdAt: new Date(),
      },
    ];
    const fs = buildFactSheetFromRows(oneEachMatch, oneEachBalls);
    const detSummary = buildDeterministicInningsSummary(fs, 1);
    const detHighlights = buildDeterministicInningsHighlights(fs, 1);

    expect(detSummary).toContain('1 four, 1 six');
    expect(detSummary).not.toMatch(/1 fours|1 sixes/);
    expect(detHighlights[0]!.detail).toContain('1 four, 1 six');
    expect(detHighlights[0]!.detail).not.toMatch(/1 fours|1 sixes/);
    expect(detHighlights[2]!.detail).toContain('1 wicket, 1 extra');

    // Score notation helper accepts both "11/1" and "11 runs for the loss of 1 wicket"
    expect(summaryMentionsExactScore('Team posted 11/1 in 0.3 overs.', 11, 1)).toBe(true);
    expect(summaryMentionsExactScore('Team scored 11 runs for the loss of 1 wicket in 0.3 overs.', 11, 1)).toBe(true);
    expect(summaryMentionsExactScore('Team finished on 11 for 1.', 11, 1)).toBe(true);
    expect(summaryMentionsExactScore('Team finished on 111/1.', 11, 1)).toBe(false);

    // Full G2 verifier passes "11 runs for the loss of 1 wicket" with grounded 3 highlights
    const verbalScoreVer = verifyInningsSummaryDraft(
      {
        summary: 'Mumbai Mavericks scored 11 runs for the loss of 1 wicket in 0.3 overs and set a target of 12.',
        highlights: [
          { title: 'Top Batter', detail: 'R. Sharma made 10 runs off 3 balls with 1 four and 1 six.', seq: 2 },
          { title: 'Key Wicket', detail: 'D. Chahar bowled R. Sharma at 11/1.', seq: 4 },
          { title: 'Opening Over', detail: 'Over 1 produced 11 runs including 1 extra.', seq: 1 },
        ],
      },
      fs,
      1
    );
    expect(verbalScoreVer.ok).toBe(true);
    expect(verbalScoreVer.highlights).toHaveLength(3);
  });

  it('throttles rapid non-wicket LLM ball commentary via cooldown while bypassing cooldown for wickets and Admin /simulate', async () => {
    resetCommentaryCooldownForTests();

    let llmCalls = 0;
    const mockServer = http.createServer((_req, res) => {
      llmCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'mock-fast',
          choices: [
            {
              message: {
                content: 'Cracking delivery from D. Chahar as the crowd erupts!',
              },
            },
          ],
        })
      );
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const port = (mockServer.address() as { port: number }).port;
    const fakeHub = {
      hasActiveViewers: async () => true,
      publish: async () => {},
    } as unknown as WsHub;

    const makeBall = (overrides: Partial<SerializedBall>): SerializedBall => ({
      id: 'b-throttle',
      matchId: 'throttle-test-match',
      cycle: 1,
      seq: 1,
      innings: 1,
      over: 1,
      ballInOver: 1,
      legalBallNumber: 1,
      isLegal: true,
      runsOffBat: 0,
      extrasRuns: 0,
      totalRuns: 0,
      extrasType: null,
      isWicket: false,
      wicketType: null,
      batter: 'R. Sharma',
      bowler: 'D. Chahar',
      scoreAfter: { runs: 4, wickets: 0, oversDisplay: '0.1', target: null, innings: 1, status: 'live' },
      commentary: null,
      createdAt: new Date().toISOString(),
      ...overrides,
    });

    const llmOptions = {
      overridePrimary: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: 'test-fast-key-123456',
        model: 'mock-fast',
      },
    };

    try {
      // High-excitement filter: ONLY 4s, 6s, and wickets qualify
      expect(isHighExcitementBall(makeBall({ runsOffBat: 4, totalRuns: 4 }))).toBe(true);
      expect(isHighExcitementBall(makeBall({ runsOffBat: 6, totalRuns: 6 }))).toBe(true);
      expect(isHighExcitementBall(makeBall({ isWicket: true, wicketType: 'bowled' }))).toBe(true);
      expect(isHighExcitementBall(makeBall({ runsOffBat: 0, totalRuns: 0 }))).toBe(false);
      expect(isHighExcitementBall(makeBall({ runsOffBat: 1, totalRuns: 1 }))).toBe(false);
      expect(isHighExcitementBall(makeBall({ runsOffBat: 0, extrasRuns: 1, totalRuns: 1, extrasType: 'wide', isLegal: false }))).toBe(false);
      expect(isHighExcitementBall(makeBall({ runsOffBat: 0, totalRuns: 0, legalBallNumber: 6 }))).toBe(false);

      // 1. First FOUR at t=100_000 -> calls LLM (llmCalls = 1)
      await generateBallCommentaryAsync({
        ball: makeBall({ seq: 1, runsOffBat: 4, totalRuns: 4 }),
        wsHub: fakeHub,
        llmOptions,
        cooldownMs: 20_000,
        nowMs: 100_000,
        skipPersist: true,
      });
      expect(llmCalls).toBe(1);

      // 2. Second SIX 5s later (t=105_000, inside 20s cooldown) -> suppressed (llmCalls still 1)
      await generateBallCommentaryAsync({
        ball: makeBall({ seq: 2, runsOffBat: 6, totalRuns: 6 }),
        wsHub: fakeHub,
        llmOptions,
        cooldownMs: 20_000,
        nowMs: 105_000,
        skipPersist: true,
      });
      expect(llmCalls).toBe(1);

      // 3. Wicket 2s later (t=107_000, inside 20s cooldown) -> BYPASSES cooldown (llmCalls = 2)
      await generateBallCommentaryAsync({
        ball: makeBall({ seq: 3, isWicket: true, wicketType: 'caught' }),
        wsHub: fakeHub,
        llmOptions,
        cooldownMs: 20_000,
        nowMs: 107_000,
        skipPersist: true,
      });
      expect(llmCalls).toBe(2);

      // 4. Manual Admin /simulate delivery 1s later (t=108_000, inside 20s cooldown, even a dot) -> BYPASSES cooldown (llmCalls = 3)
      await generateBallCommentaryAsync({
        ball: makeBall({ seq: 4, runsOffBat: 0, totalRuns: 0 }),
        wsHub: fakeHub,
        isAdminSimulated: true,
        llmOptions,
        cooldownMs: 20_000,
        nowMs: 108_000,
        skipPersist: true,
      });
      expect(llmCalls).toBe(3);

      // 5. Routine single after cooldown expires (t=135_000) -> deterministic template only (llmCalls still 3)
      await generateBallCommentaryAsync({
        ball: makeBall({ seq: 5, runsOffBat: 1, totalRuns: 1 }),
        wsHub: fakeHub,
        llmOptions,
        cooldownMs: 20_000,
        nowMs: 135_000,
        skipPersist: true,
      });
      expect(llmCalls).toBe(3);

      // 6. Next FOUR after 20s cooldown expires (t=135_000 >= 108_000 + 20_000) -> calls LLM (llmCalls = 4)
      await generateBallCommentaryAsync({
        ball: makeBall({ seq: 6, runsOffBat: 4, totalRuns: 4 }),
        wsHub: fakeHub,
        llmOptions,
        cooldownMs: 20_000,
        nowMs: 135_000,
        skipPersist: true,
      });
      expect(llmCalls).toBe(4);
    } finally {
      resetCommentaryCooldownForTests();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });
});

describe('Unit Tests — 6. Prediction State Machine & Lookahead Window (Cases A–D + over_started Reset)', () => {
  it('resets overStarted to false after the 6th legal ball so Over 2 stays open until its first delivery', () => {
    let state = baseMatchState({ oversPerInnings: 5 });
    for (let i = 0; i < 6; i++) {
      const res = applyDelivery(state, { runs: 1 });
      state = res.nextState;
    }
    expect(state.currentOver).toBe(2);
    expect(state.legalBallsInOver).toBe(0);
    expect(state.overStarted).toBe(false);
    expect(state.status).toBe('live');

    const matchView: PredictionMatchState = {
      id: 'demo',
      ...state,
    };
    expect(getNextPredictableTarget(matchView)).toEqual({
      cycle: 1,
      innings: 1,
      over: 2,
      label: 'Over 2',
      isLookahead: false,
    });
    expect(isPredictionTargetOpen(matchView, { cycle: 1, innings: 1, over: 2 }).open).toBe(true);
    expect(isPredictionTargetOpen(matchView, { cycle: 1, innings: 1, over: 1 }).open).toBe(false);
    expect(clientGetNextPredictableTarget(matchView).over).toBe(2);
    expect(clientIsPredictionTargetOpen(matchView, { cycle: 1, innings: 1, over: 2 }).open).toBe(true);
  });

  it('opens lookahead targets identically on backend and frontend across Cases A, B, C, and D', () => {
    const base: PredictionMatchState = {
      id: 'demo',
      cycle: 7,
      innings: 1,
      currentOver: 1,
      legalBallsInOver: 0,
      overStarted: false,
      oversPerInnings: 5,
      status: 'live',
    };

    // Case A: Over 1 not started -> Over 1 open
    expect(getNextPredictableTarget(base)).toEqual(clientGetNextPredictableTarget(base));
    expect(getNextPredictableTarget(base)).toMatchObject({ cycle: 7, innings: 1, over: 1, label: 'Over 1', isLookahead: false });

    // Case B: Over 1 started -> Over 2 open
    const caseB: PredictionMatchState = { ...base, overStarted: true, legalBallsInOver: 1 };
    expect(getNextPredictableTarget(caseB)).toEqual(clientGetNextPredictableTarget(caseB));
    expect(getNextPredictableTarget(caseB)).toMatchObject({ cycle: 7, innings: 1, over: 2, label: 'Over 2', isLookahead: false });

    // Case C (live Over 5 started in Innings 1) -> Inn 2 · Over 1 open
    const caseCLive: PredictionMatchState = { ...base, innings: 1, currentOver: 5, overStarted: true, legalBallsInOver: 1 };
    expect(getNextPredictableTarget(caseCLive)).toEqual(clientGetNextPredictableTarget(caseCLive));
    expect(getNextPredictableTarget(caseCLive)).toMatchObject({ cycle: 7, innings: 2, over: 1, label: 'Inn 2 · Over 1', isLookahead: true });
    expect(isPredictionTargetOpen(caseCLive, { cycle: 7, innings: 2, over: 1 }).open).toBe(true);
    expect(isPredictionTargetOpen(caseCLive, { cycle: 7, innings: 1, over: 5 }).open).toBe(false);

    // Case C (innings_break) -> Inn 2 · Over 1 open
    const caseCBreak: PredictionMatchState = { ...base, innings: 1, currentOver: 6, overStarted: false, status: 'innings_break' };
    expect(getNextPredictableTarget(caseCBreak)).toEqual(clientGetNextPredictableTarget(caseCBreak));
    expect(getNextPredictableTarget(caseCBreak)).toMatchObject({ cycle: 7, innings: 2, over: 1, label: 'Inn 2 · Over 1', isLookahead: false });

    // Case D (live Over 5 started in Innings 2) -> Next Match · Over 1 (cycle 8) open
    const caseDLive: PredictionMatchState = { ...base, innings: 2, currentOver: 5, overStarted: true, legalBallsInOver: 2 };
    expect(getNextPredictableTarget(caseDLive)).toEqual(clientGetNextPredictableTarget(caseDLive));
    expect(getNextPredictableTarget(caseDLive)).toMatchObject({ cycle: 8, innings: 1, over: 1, label: 'Next Match · Over 1', isLookahead: true });
    expect(isPredictionTargetOpen(caseDLive, { cycle: 8, innings: 1, over: 1 }).open).toBe(true);
    expect(isPredictionTargetOpen(caseDLive, { cycle: 7, innings: 2, over: 5 }).open).toBe(false);

    // Case D (completed) -> Next Match · Over 1 (cycle 8) open
    const caseDComp: PredictionMatchState = { ...base, innings: 2, currentOver: 6, overStarted: false, status: 'completed' };
    expect(getNextPredictableTarget(caseDComp)).toEqual(clientGetNextPredictableTarget(caseDComp));
    expect(getNextPredictableTarget(caseDComp)).toMatchObject({ cycle: 8, innings: 1, over: 1, label: 'Next Match · Over 1', isLookahead: true });
    expect(isPredictionTargetOpen(caseDComp, { cycle: 8, innings: 1, over: 1 }).open).toBe(true);
  });
});

describe('Unit Tests — 7. Pre-Deploy Grounding & Production Safety (Innings 2 battingTeam + Log Sanitization)', () => {
  function buildInnings2ChaseFactSheet() {
    const match: MatchRow = {
      id: 'demo',
      title: 'Bengaluru Blasters vs Kolkata Knights (5-Over Blitz)',
      teamA: 'Bengaluru Blasters',
      teamB: 'Kolkata Knights',
      oversPerInnings: 5,
      cycle: 80,
      innings: 2,
      currentOver: 4,
      legalBallsInOver: 5,
      overStarted: true,
      runs: 39,
      wickets: 3,
      target: 52,
      status: 'live',
      lastSeq: 4008,
      innings1Summary: 'Bengaluru Blasters scored 51/3 in 5.0 overs.',
      innings1Highlights: null,
      innings2Summary: null,
      innings2Highlights: null,
      updatedAt: new Date(),
    };

    const sampleBalls: BallRow[] = [
      // Representative Innings 1 summary ball (51/3 in 5.0)
      {
        id: 'b-inn1',
        matchId: 'demo',
        cycle: 80,
        seq: 3985,
        innings: 1,
        over: 5,
        ballInOver: 6,
        legalBallNumber: 6,
        isLegal: true,
        runsOffBat: 51,
        extrasRuns: 0,
        totalRuns: 51,
        extrasType: null,
        isWicket: false,
        wicketType: null,
        batter: 'V. Kohli',
        bowler: 'M. Starc',
        scoreAfter: { runs: 51, wickets: 3, oversDisplay: '5.0', target: 52, innings: 1, status: 'innings_break' },
        commentary: null,
        createdAt: new Date(),
      },
      // Representative Innings 2 balls totaling 39/3 in 3.5 overs
      {
        id: 'b-inn2-1',
        matchId: 'demo',
        cycle: 80,
        seq: 4006,
        innings: 2,
        over: 4,
        ballInOver: 3,
        legalBallNumber: 3,
        isLegal: true,
        runsOffBat: 35,
        extrasRuns: 0,
        totalRuns: 35,
        extrasType: null,
        isWicket: false,
        wicketType: null,
        batter: 'S. Narine',
        bowler: 'M. Siraj',
        scoreAfter: { runs: 35, wickets: 2, oversDisplay: '3.3', target: 52, innings: 2, status: 'live' },
        commentary: null,
        createdAt: new Date(),
      },
      {
        id: 'b-inn2-2',
        matchId: 'demo',
        cycle: 80,
        seq: 4007,
        innings: 2,
        over: 4,
        ballInOver: 4,
        legalBallNumber: 4,
        isLegal: true,
        runsOffBat: 0,
        extrasRuns: 0,
        totalRuns: 0,
        extrasType: null,
        isWicket: true,
        wicketType: 'caught',
        batter: 'S. Narine',
        bowler: 'M. Siraj',
        scoreAfter: { runs: 35, wickets: 3, oversDisplay: '3.4', target: 52, innings: 2, status: 'live' },
        commentary: null,
        createdAt: new Date(),
      },
      {
        id: 'b-inn2-3',
        matchId: 'demo',
        cycle: 80,
        seq: 4008,
        innings: 2,
        over: 4,
        ballInOver: 5,
        legalBallNumber: 5,
        isLegal: true,
        runsOffBat: 4,
        extrasRuns: 0,
        totalRuns: 4,
        extrasType: null,
        isWicket: false,
        wicketType: null,
        batter: 'A. Russell',
        bowler: 'M. Siraj',
        scoreAfter: { runs: 39, wickets: 3, oversDisplay: '3.5', target: 52, innings: 2, status: 'live' },
        commentary: null,
        createdAt: new Date(),
      },
    ];

    return buildFactSheetFromRows(match, sampleBalls);
  }

  it('exposes explicit battingTeam, bowlingTeam, innings1Team, and innings2Team on Stage 2 Fact Sheet', () => {
    const factSheet = buildInnings2ChaseFactSheet();
    expect(factSheet.match.innings1Team).toBe('Bengaluru Blasters');
    expect(factSheet.match.innings2Team).toBe('Kolkata Knights');
    expect(factSheet.match.battingTeam).toBe('Kolkata Knights');
    expect(factSheet.match.bowlingTeam).toBe('Bengaluru Blasters');
  });

  it('Stage 4 rejects Innings 2 current-score answer blaming bowlingTeam and accepts exact battingTeam', () => {
    const factSheet = buildInnings2ChaseFactSheet();

    // Exact bug reproduced from Phase 2B audit: blaming Innings 1 team (bowlingTeam) for Innings 2 score
    const badDraft = verifyAskDraft(
      {
        status: 'answered',
        answer: 'Bengaluru Blasters are 39 for 3 in 3.5 overs.',
        cited_seqs: [4008],
      },
      factSheet
    );
    expect(badDraft.ok).toBe(false);
    expect(badDraft.errors.join(' ')).toMatch(/Wrong batting team attribution/i);

    // Also catches compact slash notation attributed to bowlingTeam
    const badSlash = verifyAskDraft(
      {
        status: 'answered',
        answer: 'Bengaluru Blasters are currently 39/3 after 3.5 overs against Kolkata Knights.',
        cited_seqs: [4008],
      },
      factSheet
    );
    expect(badSlash.ok).toBe(false);
    expect(badSlash.errors.join(' ')).toMatch(/Wrong batting team attribution/i);

    // Accepts exact battingTeam
    const goodDraft = verifyAskDraft(
      {
        status: 'answered',
        answer: 'Kolkata Knights are 39/3 in 3.5 overs chasing 52.',
        cited_seqs: [4008],
      },
      factSheet
    );
    expect(goodDraft.ok).toBe(true);

    // Accepts comparative answer mentioning both teams properly
    const goodComparative = verifyAskDraft(
      {
        status: 'answered',
        answer: 'Kolkata Knights are 39/3 in 3.5 overs, chasing Bengaluru Blasters\' target of 52.',
        cited_seqs: [4008],
      },
      factSheet
    );
    expect(goodComparative.ok).toBe(true);

    // Accepts an Innings 1 retrospective question naming Bengaluru Blasters with Innings 1 score
    const goodInn1 = verifyAskDraft(
      {
        status: 'answered',
        answer: 'Bengaluru Blasters scored 51 in Innings 1.',
        cited_seqs: [3985],
      },
      factSheet
    );
    expect(goodInn1.ok).toBe(true);
  });

  it('sanitizes Postgres and Redis connection credentials out of error log messages', () => {
    const pgMsg =
      'connect ECONNREFUSED postgresql://neondb_owner:superSecretPass123@ep-demo.aws.neon.tech/neondb?password=leak';
    const sanitizedPg = sanitizeDbLogMessage(pgMsg);
    expect(sanitizedPg).not.toContain('superSecretPass123');
    expect(sanitizedPg).not.toContain('leak');
    expect(sanitizedPg).toContain('postgresql://***:***@ep-demo.aws.neon.tech');

    const redisMsg = 'Failed connecting to rediss://default:upstashSecretToken@us1-example.upstash.io:6379';
    const sanitizedRedis = sanitizeRedisLogMessage(redisMsg);
    expect(sanitizedRedis).not.toContain('upstashSecretToken');
    expect(sanitizedRedis).toContain('rediss://***:***@us1-example.upstash.io:6379');
  });

  it('refuses weak/default JWT_SECRET and wildcard CORS_ORIGIN when NODE_ENV=production', () => {
    const baseProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://krikbuzz:strongpass@postgres:5432/krikbuzz',
      REDIS_URL: 'redis://redis:6379',
      CORS_ORIGIN: 'https://krikbuzz.vercel.app',
      JWT_SECRET: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    };

    // Valid production env passes
    expect(() => parseEnv(baseProdEnv)).not.toThrow();

    // Missing/default placeholder JWT_SECRET rejected in production
    expect(() => parseEnv({ ...baseProdEnv, JWT_SECRET: undefined })).toThrow(/JWT_SECRET/i);
    expect(() =>
      parseEnv({ ...baseProdEnv, JWT_SECRET: 'replace-with-strong-random-64-char-secret' })
    ).toThrow(/JWT_SECRET/i);
    expect(() => parseEnv({ ...baseProdEnv, JWT_SECRET: 'short-secret-16c' })).toThrow(/JWT_SECRET/i);

    // Wildcard CORS_ORIGIN rejected in production
    expect(() => parseEnv({ ...baseProdEnv, CORS_ORIGIN: '*' })).toThrow(/CORS_ORIGIN/i);
    expect(() =>
      parseEnv({ ...baseProdEnv, CORS_ORIGIN: 'https://krikbuzz.vercel.app, *' })
    ).toThrow(/CORS_ORIGIN/i);
  });
});
