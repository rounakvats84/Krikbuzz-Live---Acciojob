import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../config/db.js';
import { withMatchLock } from '../config/redis.js';
import {
  balls,
  matches,
  predictions,
  type PredictionBucket,
  type PredictionRow,
} from '../db/schema.js';
import { isPredictionTargetOpen } from '../engine/predictionWindow.js';
import { HttpError } from '../middleware/errors.js';
import { getBucketForRuns, scorePrediction } from './predictionScoring.js';

const submitPredictionSchema = z.object({
  over: z.coerce.number().int().min(1, 'Over must be >= 1'),
  bucket: z.enum(['0-5', '6-10', '11+']),
  innings: z.coerce.number().int().min(1).max(2).optional(),
  cycle: z.coerce.number().int().min(1).optional(),
});

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code === '23505' || e.cause?.code === '23505';
}

export async function submitPrediction(
  matchId: string,
  userId: string,
  rawBody: unknown
): Promise<PredictionRow> {
  const parsed = submitPredictionSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new HttpError(
      400,
      parsed.error.issues[0]?.message ?? 'Invalid prediction payload (expected { over, bucket })'
    );
  }

  const {
    over,
    bucket,
    innings: requestedInnings,
    cycle: requestedCycle,
  } = parsed.data;

  return withMatchLock(matchId, async () => {
    const [match] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);

    if (!match) {
      throw new HttpError(404, `Match '${matchId}' not found`);
    }

    // Resolve defaults while preserving full backward compatibility when only { over, bucket } is sent
    let targetCycle = requestedCycle ?? match.cycle;
    let targetInnings = requestedInnings ?? match.innings;

    if (requestedCycle === undefined && requestedInnings === undefined) {
      if (match.status === 'innings_break') {
        targetCycle = match.cycle;
        targetInnings = 2;
      } else if (match.status === 'completed') {
        targetCycle = match.cycle + 1;
        targetInnings = 1;
      }
    } else if (requestedCycle === undefined && requestedInnings !== undefined) {
      if (match.status === 'completed' && requestedInnings === 1 && over === 1) {
        targetCycle = match.cycle + 1;
      }
    } else if (requestedCycle !== undefined && requestedInnings === undefined) {
      if (requestedCycle === match.cycle + 1) {
        targetInnings = 1;
      } else if (match.status === 'innings_break') {
        targetInnings = 2;
      }
    }

    const check = isPredictionTargetOpen(match, {
      cycle: targetCycle,
      innings: targetInnings,
      over,
    });

    if (!check.open) {
      throw new HttpError(
        check.statusCode ?? 409,
        check.reason ?? `Over ${over} is locked for predictions`
      );
    }

    // Defensive DB check scoped strictly to exact (matchId, targetCycle, targetInnings, over):
    // guarantees zero race or premature lock even across rapid transitions.
    const existingBall = await db
      .select({ seq: balls.seq })
      .from(balls)
      .where(
        and(
          eq(balls.matchId, matchId),
          eq(balls.cycle, targetCycle),
          eq(balls.innings, targetInnings),
          eq(balls.over, over)
        )
      )
      .limit(1);

    if (existingBall.length > 0) {
      throw new HttpError(
        409,
        `Over ${over} (Cycle #${targetCycle}, Inn ${targetInnings}) has already started and is locked`
      );
    }

    try {
      const [created] = await db
        .insert(predictions)
        .values({
          matchId,
          cycle: targetCycle,
          userId,
          innings: targetInnings,
          over,
          bucket: bucket as PredictionBucket,
          pointsAwarded: 0,
          status: 'pending',
        })
        .returning();

      if (!created) {
        throw new HttpError(500, 'Failed to save prediction');
      }

      return created;
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new HttpError(
          409,
          `You already submitted a prediction for Cycle #${targetCycle}, Innings ${targetInnings}, Over ${over}`
        );
      }
      throw err;
    }
  });
}

export async function getUserMatchPredictions(
  matchId: string,
  userId: string
): Promise<{ matchId: string; cycle: number; predictions: PredictionRow[] }> {
  const [match] = await db
    .select({ id: matches.id, cycle: matches.cycle })
    .from(matches)
    .where(eq(matches.id, matchId))
    .limit(1);

  if (!match) {
    throw new HttpError(404, `Match '${matchId}' not found`);
  }

  // Return both current cycle AND pre-submitted next-cycle (cycle + 1) lookahead predictions
  const rows = await db
    .select()
    .from(predictions)
    .where(
      and(
        eq(predictions.matchId, matchId),
        inArray(predictions.cycle, [match.cycle, match.cycle + 1]),
        eq(predictions.userId, userId)
      )
    )
    .orderBy(asc(predictions.cycle), asc(predictions.innings), asc(predictions.over));

  return {
    matchId: match.id,
    cycle: match.cycle,
    predictions: rows,
  };
}

export interface ScoredPredictionResultItem {
  userId: string;
  predictionId: string;
  bucket: PredictionBucket;
  pointsAwarded: number;
}

export interface SettlementResult {
  settledCount: number;
  actualRuns: number;
  actualBucket: PredictionBucket;
  results: ScoredPredictionResultItem[];
}

type DbOrTx = Pick<typeof db, 'select' | 'update'>;

/**
 * Idempotently settles all pending predictions for (matchId, cycle, innings, over).
 * Runs safely inside an existing Postgres transaction or creates its own transaction.
 * Supports both full overs (6 legal balls) and partial final overs (all-out or target chased mid-over).
 */
export async function settleOverPredictionsInTx(
  tx: DbOrTx,
  params: {
    matchId: string;
    cycle: number;
    innings: number;
    over: number;
  }
): Promise<SettlementResult> {
  const [sumRow] = await tx
    .select({
      totalRuns: sql<number>`COALESCE(SUM(${balls.totalRuns}), 0)::int`,
    })
    .from(balls)
    .where(
      and(
        eq(balls.matchId, params.matchId),
        eq(balls.cycle, params.cycle),
        eq(balls.innings, params.innings),
        eq(balls.over, params.over)
      )
    );

  const actualRuns = Number(sumRow?.totalRuns ?? 0);
  const actualBucket = getBucketForRuns(actualRuns);

  const pendingRows = await tx
    .select()
    .from(predictions)
    .where(
      and(
        eq(predictions.matchId, params.matchId),
        eq(predictions.cycle, params.cycle),
        eq(predictions.innings, params.innings),
        eq(predictions.over, params.over),
        eq(predictions.status, 'pending')
      )
    );

  if (pendingRows.length === 0) {
    return { settledCount: 0, actualRuns, actualBucket, results: [] };
  }

  const now = new Date();
  let settledCount = 0;
  const results: ScoredPredictionResultItem[] = [];

  for (const pred of pendingRows) {
    const pts = scorePrediction(pred.bucket, actualRuns);
    const updated = await tx
      .update(predictions)
      .set({
        pointsAwarded: pts,
        status: 'scored',
        scoredAt: now,
      })
      .where(and(eq(predictions.id, pred.id), eq(predictions.status, 'pending')))
      .returning({ id: predictions.id });

    if (updated.length > 0) {
      settledCount += 1;
      results.push({
        userId: pred.userId,
        predictionId: pred.id,
        bucket: pred.bucket,
        pointsAwarded: pts,
      });
    }
  }

  return { settledCount, actualRuns, actualBucket, results };
}

export async function settleOverPredictions(params: {
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
}): Promise<SettlementResult> {
  return db.transaction(async (tx) => settleOverPredictionsInTx(tx, params));
}
