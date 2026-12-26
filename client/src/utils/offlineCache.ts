import type { BallItem, LeaderboardEntry, MatchItem } from '../types';
import { formatBallCode } from './ballLabel';

export interface OfflineMatchSnapshot {
  match: MatchItem;
  matches: MatchItem[];
  balls: BallItem[];
  leaderboard: LeaderboardEntry[];
  allTimeLeaderboard: LeaderboardEntry[];
  lastSeq: number;
  lastBallCode: string | null;
  lastSyncedAt: string;
}

const SNAPSHOT_PREFIX = 'krikbuzz_offline_snapshot_v1:';

export function saveOfflineSnapshot(
  matchId: string,
  data: {
    match: MatchItem;
    matches: MatchItem[];
    balls: BallItem[];
    leaderboard: LeaderboardEntry[];
    allTimeLeaderboard: LeaderboardEntry[];
    lastSeq: number;
  }
): OfflineMatchSnapshot {
  const latestBall = data.balls[data.balls.length - 1] ?? null;
  const snapshot: OfflineMatchSnapshot = {
    match: data.match,
    matches: data.matches.length > 0 ? data.matches : [data.match],
    // Keep up to the latest 120 deliveries of active cycle to stay compact in localStorage
    balls: data.balls.slice(-120),
    leaderboard: data.leaderboard.slice(0, 25),
    allTimeLeaderboard: data.allTimeLeaderboard.slice(0, 25),
    lastSeq: data.lastSeq,
    lastBallCode: latestBall ? formatBallCode(latestBall) : data.match.oversDisplay,
    lastSyncedAt: new Date().toISOString(),
  };

  try {
    window.localStorage.setItem(`${SNAPSHOT_PREFIX}${matchId}`, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota / strict incognito errors cleanly
  }

  return snapshot;
}

export function loadOfflineSnapshot(matchId: string): OfflineMatchSnapshot | null {
  try {
    const raw = window.localStorage.getItem(`${SNAPSHOT_PREFIX}${matchId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OfflineMatchSnapshot;
    if (!parsed || !parsed.match || !Array.isArray(parsed.balls)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
