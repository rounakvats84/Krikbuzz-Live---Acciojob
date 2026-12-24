import { and, asc, eq, sql } from 'drizzle-orm';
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
import { HttpError } from '../middleware/errors.js';
import { scorePrediction } from './predictionScoring.js';

const submitPredictionSchema = z.object({
  over: z.coerce.number().int().min(1, 'Over must be >= 1'),
  bucket: z.enum(['0-5', '6-10', '11+']),
  innings: z.coerce.number().int().min(1).max(2).optional(),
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

  const { over, bucket, innings: requestedInnings } = parsed.data;

  return withMatchLock(matchId, async () => {
    const [match] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);

    if (!match) {
      throw new HttpError(404, `Match '${matchId}' not found`);
    }

    if (over > match.oversPerInnings) {
      throw new HttpError(
        400,
        `Over ${over} exceeds match limit of ${match.oversPerInnings} overs`
      );
    }

    if (match.status === 'completed') {
      throw new HttpError(
        409,
        'Match has completed; predictions open again once the next match starts'
      );
    }

    // During innings_break, default to Innings 2 if innings wasn't explicitly specified
    const targetInnings =
      requestedInnings ?? (match.status === 'innings_break' ? 2 : match.innings);

    if (match.status === 'innings_break') {
      if (targetInnings === 1) {
        throw new HttpError(409, 'Innings 1 has already ended');
      }
      // Innings 2 hasn't started yet, so any over 1..oversPerInnings in Innings 2 is open
    } else {
      // status === 'live'
      if (targetInnings < match.innings) {
        throw new HttpError(409, `Innings ${targetInnings} has already ended`);
      }

      if (targetInnings === match.innings) {
        if (over < match.currentOver) {
          throw new HttpError(409, `Over ${over} has already completed`);
        }
        if (over === match.currentOver && match.overStarted) {
          throw new HttpError(
            409,
            `Over ${over} has already started and is locked for predictions`
          );
        }
      }
    }

    try {
      const [created] = await db
        .insert(predictions)
        .values({
          matchId,
          cycle: match.cycle,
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
          `You already submitted a prediction for Innings ${targetInnings}, Over ${over}`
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

  const rows = await db
    .select()
    .from(predictions)
    .where(
      and(
        eq(predictions.matchId, matchId),
        eq(predictions.cycle, match.cycle),
        eq(predictions.userId, userId)
      )
    )
    .orderBy(asc(predictions.innings), asc(predictions.over));

  return {
    matchId: match.id,
    cycle: match.cycle,
    predictions: rows,
  };
}

export interface SettlementResult {
  settledCount: number;
  actualRuns: number;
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
    return { settledCount: 0, actualRuns };
  }

  const now = new Date();
  let settledCount = 0;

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
    }
  }

  return { settledCount, actualRuns };
}

export async function settleOverPredictions(params: {
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
}): Promise<SettlementResult> {
  return db.transaction(async (tx) => settleOverPredictionsInTx(tx, params));
}
