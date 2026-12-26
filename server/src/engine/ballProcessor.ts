import { and, asc, eq, lt, sql } from 'drizzle-orm';
import { db } from '../config/db.js';
import { cacheHotBallAndState, clearHotBalls, withMatchLock } from '../config/redis.js';
import { balls, chatMessages, matches, predictions } from '../db/schema.js';
import { HttpError } from '../middleware/errors.js';
import {
  generateBallCommentaryAsync,
  generateInningsSummaryAsync,
} from '../services/aiService.js';
import { getMatchLeaderboard } from '../services/leaderboardService.js';
import { settleOverPredictionsInTx, type SettlementResult } from '../services/predictionService.js';
import { dispatchWicketPushAsync } from '../services/pushService.js';
import {
  serializeBall,
  serializeMatch,
  type SerializedBall,
  type SerializedMatch,
  type WsHub,
} from '../ws/wsHub.js';
import { applyDelivery, type DeliveryInput } from './cricketRules.js';
import { getNextScriptedDelivery, getScriptForCycle } from './scripts.js';

export interface ProcessDeliveryResult {
  ball: SerializedBall;
  match: SerializedMatch;
  overCompleted: boolean;
  inningsEnded: boolean;
  settledPredictionsCount: number;
  cycleTransitioned: boolean;
}

/**
 * Automatic Retention Sweep (PRD Section 4 & Task 1):
 * Whenever `demo` transitions to `newCycle`, asynchronously prune balls, chat_messages,
 * and predictions where `cycle < newCycle - 2` (retains recent cycles AND NEVER deletes
 * pre-submitted predictions for `newCycle` or `newCycle + 1`).
 * NEVER resets matches.last_seq!
 */
export async function runRetentionSweep(matchId: string, newCycle: number): Promise<void> {
  const cutoffCycle = newCycle - 2;
  if (cutoffCycle <= 1) return;

  try {
    await Promise.all([
      db.delete(balls).where(and(eq(balls.matchId, matchId), lt(balls.cycle, cutoffCycle))),
      db
        .delete(chatMessages)
        .where(and(eq(chatMessages.matchId, matchId), lt(chatMessages.cycle, cutoffCycle))),
      db
        .delete(predictions)
        .where(and(eq(predictions.matchId, matchId), lt(predictions.cycle, cutoffCycle))),
    ]);
  } catch (err) {
    console.error('[retention] Sweep failed:', (err as Error).message);
  }
}

/**
 * Single-Writer Ball Processing Pipeline:
 * Both the 3-second demo simulator AND POST /api/matches/:id/simulate MUST call this
 * exact function under the per-match distributed lock (`withMatchLock`).
 */
export async function processDelivery(params: {
  matchId: string;
  delivery?: DeliveryInput;
  wsHub: WsHub;
  skipAsyncAi?: boolean;
  isAdminSimulated?: boolean;
}): Promise<ProcessDeliveryResult> {
  const { matchId, wsHub, skipAsyncAi = false, isAdminSimulated = false } = params;

  const txResult = await withMatchLock(matchId, async () => {
    return db.transaction(async (tx) => {
      const [matchRow] = await tx
        .select()
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1);

      if (!matchRow) {
        throw new HttpError(404, `Match '${matchId}' not found`);
      }

      // Determine effective cycle/innings BEFORE transition to pick default batter/bowler
      const nextCyclePreview = matchRow.status === 'completed' ? matchRow.cycle + 1 : matchRow.cycle;
      const nextInningsPreview =
        matchRow.status === 'completed'
          ? 1
          : matchRow.status === 'innings_break'
            ? 2
            : matchRow.innings;
      const nextOverPreview =
        matchRow.status === 'live' ? matchRow.currentOver : 1;
      const nextWicketsPreview =
        matchRow.status === 'live' ? matchRow.wickets : 0;

      // Fetch prior balls in this (cycle, innings) in chronological order for authentic batting-order tracking
      const priorInningsBalls = await tx
        .select({
          isLegal: balls.isLegal,
          legalBallNumber: balls.legalBallNumber,
          runsOffBat: balls.runsOffBat,
          extrasRuns: balls.extrasRuns,
          extrasType: balls.extrasType,
          isWicket: balls.isWicket,
          batter: balls.batter,
        })
        .from(balls)
        .where(
          and(
            eq(balls.matchId, matchId),
            eq(balls.cycle, nextCyclePreview),
            eq(balls.innings, nextInningsPreview)
          )
        )
        .orderBy(asc(balls.seq));
      const deliveryIndexInInnings = priorInningsBalls.length;

      const [overCountRow] = await tx
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(balls)
        .where(
          and(
            eq(balls.matchId, matchId),
            eq(balls.cycle, nextCyclePreview),
            eq(balls.innings, nextInningsPreview),
            eq(balls.over, nextOverPreview)
          )
        );
      const ballInOver = Number(overCountRow?.count ?? 0) + 1;

      const scripted = getNextScriptedDelivery({
        matchId,
        cycle: nextCyclePreview,
        innings: nextInningsPreview,
        currentOver: nextOverPreview,
        wickets: nextWicketsPreview,
        deliveryIndexInInnings,
        priorInningsBalls,
      });

      const effectiveInput: DeliveryInput = params.delivery
        ? {
            ...params.delivery,
            batter: params.delivery.batter?.trim() || scripted.batter,
            bowler: params.delivery.bowler?.trim() || scripted.bowler,
          }
        : scripted;

      const transition = applyDelivery(
        {
          oversPerInnings: matchRow.oversPerInnings,
          cycle: matchRow.cycle,
          innings: matchRow.innings,
          currentOver: matchRow.currentOver,
          legalBallsInOver: matchRow.legalBallsInOver,
          overStarted: matchRow.overStarted,
          runs: matchRow.runs,
          wickets: matchRow.wickets,
          target: matchRow.target,
          status: matchRow.status,
          lastSeq: matchRow.lastSeq,
        },
        effectiveInput
      );

      // Rotate team names & title on `demo` cycle rollover
      let updatedTitle = matchRow.title;
      let updatedTeamA = matchRow.teamA;
      let updatedTeamB = matchRow.teamB;
      if (transition.cycleTransitioned && matchId === 'demo') {
        const nextScript = getScriptForCycle(transition.nextState.cycle);
        updatedTitle = nextScript.title;
        updatedTeamA = nextScript.teamA;
        updatedTeamB = nextScript.teamB;
      }

      const [insertedBall] = await tx
        .insert(balls)
        .values({
          matchId,
          cycle: transition.ballCycle,
          seq: transition.ballSeq,
          innings: transition.ballInnings,
          over: transition.ballOver,
          ballInOver,
          legalBallNumber: transition.legalBallNumber,
          isLegal: transition.normalized.isLegal,
          runsOffBat: transition.normalized.runsOffBat,
          extrasRuns: transition.normalized.extrasRuns,
          totalRuns: transition.normalized.totalRuns,
          extrasType: transition.normalized.extrasType,
          isWicket: transition.normalized.isWicket,
          wicketType: transition.normalized.wicketType,
          batter: effectiveInput.batter ?? scripted.batter,
          bowler: effectiveInput.bowler ?? scripted.bowler,
          scoreAfter: transition.scoreAfter,
          commentary: null,
        })
        .returning();

      if (!insertedBall) {
        throw new HttpError(500, 'Failed to persist ball delivery');
      }

      const [updatedMatch] = await tx
        .update(matches)
        .set({
          title: updatedTitle,
          teamA: updatedTeamA,
          teamB: updatedTeamB,
          cycle: transition.nextState.cycle,
          innings: transition.nextState.innings,
          currentOver: transition.nextState.currentOver,
          legalBallsInOver: transition.nextState.legalBallsInOver,
          overStarted: transition.nextState.overStarted,
          runs: transition.nextState.runs,
          wickets: transition.nextState.wickets,
          target: transition.nextState.target,
          status: transition.nextState.status,
          lastSeq: transition.nextState.lastSeq,
          innings1Summary: transition.cycleTransitioned ? null : matchRow.innings1Summary,
          innings2Summary: transition.cycleTransitioned ? null : matchRow.innings2Summary,
          innings1Highlights: transition.cycleTransitioned ? null : matchRow.innings1Highlights,
          innings2Highlights: transition.cycleTransitioned ? null : matchRow.innings2Highlights,
          updatedAt: new Date(),
        })
        .where(eq(matches.id, matchId))
        .returning();

      if (!updatedMatch) {
        throw new HttpError(500, 'Failed to update match state');
      }

      // Settle predictions immediately on (a) 6th legal ball completing over OR (b) innings ending mid-over
      let settlement: SettlementResult | null = null;
      if (transition.shouldSettleOver) {
        settlement = await settleOverPredictionsInTx(tx, {
          matchId,
          cycle: transition.ballCycle,
          innings: transition.settledInnings,
          over: transition.settledOver,
        });
      }

      return {
        ball: serializeBall(insertedBall),
        match: serializeMatch(updatedMatch),
        overCompleted: transition.overCompleted,
        inningsEnded: transition.inningsEnded,
        settledPredictionsCount: settlement?.settledCount ?? 0,
        settlement,
        settledInnings: transition.settledInnings,
        settledOver: transition.settledOver,
        cycleTransitioned: transition.cycleTransitioned,
        endedInnings: transition.inningsEnded ? transition.ballInnings : null,
      };
    });
  });

  // Update Redis hot ball ZSET & match-metadata cache (prevents DB read storms & transient DNS errors)
  const startedFreshCycle = txResult.cycleTransitioned || (txResult.ball.cycle === 1 && txResult.ball.seq === 1);
  if (txResult.cycleTransitioned) {
    await clearHotBalls(matchId);
  }
  await cacheHotBallAndState(
    matchId,
    txResult.ball.seq,
    JSON.stringify(txResult.ball),
    JSON.stringify(txResult.match),
    { maxItems: 300, cycleStartedFresh: startedFreshCycle }
  );

  // Broadcast live ball immediately over Redis Pub/Sub -> WS (strictly AFTER Postgres transaction committed!)
  await wsHub.publish({
    type: 'ball',
    matchId,
    ball: txResult.ball,
    match: txResult.match,
  });

  // Broadcast explicit live `predictions_scored` frame post-commit so clients flip Pending -> Scored instantaneously
  if (txResult.settlement && txResult.settlement.results.length > 0) {
    await wsHub.publish({
      type: 'predictions_scored',
      matchId,
      cycle: txResult.ball.cycle,
      innings: txResult.settledInnings,
      over: txResult.settledOver,
      actualRuns: txResult.settlement.actualRuns,
      actualBucket: txResult.settlement.actualBucket,
      results: txResult.settlement.results,
    });
  }

  // Broadcast refreshed post-commit leaderboard whenever predictions were settled or an over/innings completed
  if (txResult.settledPredictionsCount > 0 || txResult.overCompleted || txResult.inningsEnded) {
    try {
      const lb = await getMatchLeaderboard(matchId);
      await wsHub.publish({
        type: 'leaderboard_update',
        matchId,
        cycle: lb.cycle,
        entries: lb.entries,
        leaderboard: lb.leaderboard,
        cycleEntries: lb.cycleEntries,
      });
    } catch (err) {
      console.error('[engine] Failed to broadcast leaderboard update:', (err as Error).message);
    }
  }

  // Fire-and-forget async retention sweep on demo cycle rollover
  if (txResult.cycleTransitioned && matchId === 'demo') {
    void runRetentionSweep(matchId, txResult.match.cycle);
  }

  // Fire-and-forget single-writer Wicket Push Notifications (Bonus 1 — zero duplicates in G1)
  if (txResult.ball.isWicket) {
    void dispatchWicketPushAsync({
      ball: txResult.ball,
      match: txResult.match,
    });
  }

  // Fire-and-forget async non-blocking AI pipelines
  if (!skipAsyncAi) {
    void generateBallCommentaryAsync({
      ball: txResult.ball,
      wsHub,
      isAdminSimulated,
    });

    if (txResult.endedInnings !== null) {
      void generateInningsSummaryAsync({
        matchId,
        cycle: txResult.ball.cycle,
        innings: txResult.endedInnings,
        wsHub,
      });
    }
  }

  return {
    ball: txResult.ball,
    match: txResult.match,
    overCompleted: txResult.overCompleted,
    inningsEnded: txResult.inningsEnded,
    settledPredictionsCount: txResult.settledPredictionsCount,
    cycleTransitioned: txResult.cycleTransitioned,
  };
}
