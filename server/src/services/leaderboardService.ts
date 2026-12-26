import { and, eq, sql } from 'drizzle-orm';
import { db } from '../config/db.js';
import { matches, predictions, users } from '../db/schema.js';
import { HttpError } from '../middleware/errors.js';
import type { LeaderboardEntry } from '../ws/wsHub.js';

export interface LeaderboardResponse {
  matchId: string;
  cycle: number;
  entries: LeaderboardEntry[];
  leaderboard: LeaderboardEntry[];
  cycleEntries: LeaderboardEntry[];
  allTimeEntries: LeaderboardEntry[];
}

async function queryLeaderboardRows(
  matchId: string,
  cycle?: number
): Promise<LeaderboardEntry[]> {
  const whereClause =
    cycle !== undefined
      ? and(eq(predictions.matchId, matchId), eq(predictions.cycle, cycle))
      : eq(predictions.matchId, matchId);

  const rows = await db
    .select({
      userId: predictions.userId,
      userName: users.name,
      totalPoints: sql<number>`COALESCE(SUM(${predictions.pointsAwarded}), 0)::int`,
      correctCount: sql<number>`COALESCE(SUM(CASE WHEN ${predictions.pointsAwarded} = 10 THEN 1 ELSE 0 END), 0)::int`,
      nearCount: sql<number>`COALESCE(SUM(CASE WHEN ${predictions.pointsAwarded} = 3 THEN 1 ELSE 0 END), 0)::int`,
      totalPredictions: sql<number>`COUNT(*)::int`,
      earliestPredictedAt: sql<Date | null>`MIN(${predictions.createdAt})`,
    })
    .from(predictions)
    .innerJoin(users, eq(predictions.userId, users.id))
    .where(whereClause)
    .groupBy(predictions.userId, users.name)
    .orderBy(
      sql`COALESCE(SUM(${predictions.pointsAwarded}), 0) DESC`,
      sql`MIN(${predictions.createdAt}) ASC`
    );

  return rows.map((r) => ({
    userId: r.userId,
    userName: r.userName,
    totalPoints: Number(r.totalPoints),
    correctCount: Number(r.correctCount),
    nearCount: Number(r.nearCount),
    totalPredictions: Number(r.totalPredictions),
    earliestPredictedAt: r.earliestPredictedAt
      ? new Date(r.earliestPredictedAt).toISOString()
      : null,
  }));
}

export async function getMatchLeaderboard(matchId: string): Promise<LeaderboardResponse> {
  const [match] = await db
    .select({ id: matches.id, cycle: matches.cycle })
    .from(matches)
    .where(eq(matches.id, matchId))
    .limit(1);

  if (!match) {
    throw new HttpError(404, `Match '${matchId}' not found`);
  }

  // Aggregate across retained cycles of the match as the primary leaderboard (`entries` & `leaderboard`)
  // so points earned on Innings 2 Over 5 NEVER vanish 3 seconds later when `demo` rolls over to cycle + 1.
  const [matchEntries, cycleEntries] = await Promise.all([
    queryLeaderboardRows(matchId),
    queryLeaderboardRows(matchId, match.cycle),
  ]);

  return {
    matchId: match.id,
    cycle: match.cycle,
    entries: matchEntries,
    leaderboard: matchEntries,
    cycleEntries,
    allTimeEntries: matchEntries,
  };
}
