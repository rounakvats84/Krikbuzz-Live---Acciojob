import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { URL } from 'node:url';
import { asc, eq, and } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { WebSocket, WebSocketServer } from 'ws';
import { db, extractErrorCode, withDbRetry } from '../config/db.js';
import {
  createRedisClient,
  getBallsZsetKey,
  getMatchChannel,
  getMatchMetaKey,
  redis,
  warmHotReplayCache,
} from '../config/redis.js';
import {
  balls,
  matches,
  type BallRow,
  type InningsHighlight,
  type MatchRow,
  type PredictionBucket,
} from '../db/schema.js';
import { formatOversDisplay } from '../engine/cricketRules.js';

export interface SerializedMatch {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  oversPerInnings: number;
  cycle: number;
  innings: number;
  currentOver: number;
  legalBallsInOver: number;
  overStarted: boolean;
  runs: number;
  wickets: number;
  target: number | null;
  status: MatchRow['status'];
  lastSeq: number;
  oversDisplay: string;
  innings1Summary: string | null;
  innings2Summary: string | null;
  innings1Highlights: InningsHighlight[] | null;
  innings2Highlights: InningsHighlight[] | null;
  updatedAt: string;
}

export interface SerializedBall {
  id: string;
  matchId: string;
  cycle: number;
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  legalBallNumber: number;
  isLegal: boolean;
  runsOffBat: number;
  extrasRuns: number;
  totalRuns: number;
  extrasType: BallRow['extrasType'];
  isWicket: boolean;
  wicketType: string | null;
  batter: string;
  bowler: string;
  scoreAfter: BallRow['scoreAfter'];
  commentary: string | null;
  createdAt: string;
}

export interface LeaderboardEntry {
  userId: string;
  userName: string;
  totalPoints: number;
  correctCount: number;
  nearCount: number;
  totalPredictions: number;
  earliestPredictedAt: string | null;
}

export interface SerializedChatMessage {
  id: string;
  matchId: string;
  cycle: number;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface ScoredPredictionEventItem {
  userId: string;
  predictionId: string;
  bucket: PredictionBucket;
  pointsAwarded: number;
}

export type WsFrame =
  | { type: 'ball'; matchId: string; ball: SerializedBall; match: SerializedMatch }
  | { type: 'commentary_update'; matchId: string; seq: number; commentary: string }
  | { type: 'chat'; matchId: string; message: SerializedChatMessage }
  | {
      type: 'leaderboard_update';
      matchId: string;
      cycle: number;
      entries: LeaderboardEntry[];
      leaderboard: LeaderboardEntry[];
      cycleEntries: LeaderboardEntry[];
    }
  | {
      type: 'predictions_scored';
      matchId: string;
      cycle: number;
      innings: number;
      over: number;
      actualRuns: number;
      actualBucket: PredictionBucket;
      results: ScoredPredictionEventItem[];
    }
  | { type: 'match_state'; matchId: string; match: SerializedMatch }
  | { type: 'cycle_reset'; matchId: string; cycle: number; message: string }
  | {
      type: 'innings_summary';
      matchId: string;
      cycle: number;
      innings: number;
      summary: string;
      highlights: InningsHighlight[];
    }
  | { type: 'error'; matchId: string; code: string; retryable: boolean; message: string };

export function serializeMatch(m: MatchRow): SerializedMatch {
  return {
    id: m.id,
    title: m.title,
    teamA: m.teamA,
    teamB: m.teamB,
    oversPerInnings: m.oversPerInnings,
    cycle: m.cycle,
    innings: m.innings,
    currentOver: m.currentOver,
    legalBallsInOver: m.legalBallsInOver,
    overStarted: m.overStarted,
    runs: m.runs,
    wickets: m.wickets,
    target: m.target,
    status: m.status,
    lastSeq: m.lastSeq,
    oversDisplay: formatOversDisplay(m.currentOver, m.legalBallsInOver),
    innings1Summary: m.innings1Summary,
    innings2Summary: m.innings2Summary,
    innings1Highlights: m.innings1Highlights ?? null,
    innings2Highlights: m.innings2Highlights ?? null,
    updatedAt: m.updatedAt.toISOString(),
  };
}

export function serializeBall(b: BallRow): SerializedBall {
  return {
    id: b.id,
    matchId: b.matchId,
    cycle: b.cycle,
    seq: b.seq,
    innings: b.innings,
    over: b.over,
    ballInOver: b.ballInOver,
    legalBallNumber: b.legalBallNumber,
    isLegal: b.isLegal,
    runsOffBat: b.runsOffBat,
    extrasRuns: b.extrasRuns,
    totalRuns: b.totalRuns,
    extrasType: b.extrasType,
    isWicket: b.isWicket,
    wicketType: b.wicketType,
    batter: b.batter,
    bowler: b.bowler,
    scoreAfter: b.scoreAfter,
    commentary: b.commentary,
    createdAt: b.createdAt.toISOString(),
  };
}

export interface ReplayPayload {
  match: SerializedMatch;
  balls: SerializedBall[];
  cycleReset: boolean;
}

export type ReplayFetcher = (matchId: string, since: number) => Promise<ReplayPayload | null>;

interface TrackedSocket {
  ws: WebSocket;
  matchId: string;
  state: 'replaying' | 'live';
  buffer: WsFrame[];
  lastSentSeq: number;
  isAlive: boolean;
}

async function tryFetchReplayFromRedisCache(
  matchId: string,
  since: number
): Promise<ReplayPayload | null> {
  try {
    const rawMeta = await redis.get(getMatchMetaKey(matchId));
    if (!rawMeta) return null;

    const parsedMeta = JSON.parse(rawMeta) as {
      match?: SerializedMatch;
      cacheComplete?: boolean;
    };
    const cachedMatch = parsedMeta.match;
    if (!cachedMatch) return null;

    // Fast path 1: Reconnecting client is already at latest seq -> 0 DB queries!
    if (since > 0 && since === cachedMatch.lastSeq) {
      return {
        match: cachedMatch,
        balls: [],
        cycleReset: false,
      };
    }

    const rawBalls = await redis.zrange(getBallsZsetKey(matchId), 0, -1);
    const activeCycleBalls = rawBalls
      .map((s) => JSON.parse(s) as SerializedBall)
      .filter((b) => b.cycle === cachedMatch.cycle)
      .sort((a, b) => a.seq - b.seq);

    const first = activeCycleBalls[0];
    const last = activeCycleBalls[activeCycleBalls.length - 1];
    const cacheSyncedToLatest =
      (activeCycleBalls.length === 0 && cachedMatch.lastSeq === 0) ||
      (Boolean(last) && last!.seq === cachedMatch.lastSeq);

    // Fast path 2: Fresh join (since === 0) served directly from Redis when active cycle is complete in cache
    if (since <= 0) {
      if (parsedMeta.cacheComplete && cacheSyncedToLatest) {
        return {
          match: cachedMatch,
          balls: activeCycleBalls,
          cycleReset: false,
        };
      }
      return null;
    }

    // Fast path 3: Stale reconnect from an older completed cycle
    if (parsedMeta.cacheComplete && cacheSyncedToLatest && cachedMatch.cycle > 1) {
      const isOlderCycle =
        activeCycleBalls.length === 0 ? since <= cachedMatch.lastSeq : since < first!.seq;
      if (isOlderCycle) {
        return {
          match: cachedMatch,
          balls: activeCycleBalls,
          cycleReset: true,
        };
      }
    }

    // Fast path 4: Missed balls (since > 0) fully covered by Redis ZSET ring buffer
    if (since < cachedMatch.lastSeq && first && last && last.seq === cachedMatch.lastSeq) {
      if (since >= first.seq || (parsedMeta.cacheComplete && since < first.seq)) {
        return {
          match: cachedMatch,
          balls: activeCycleBalls.filter((b) => b.seq > since),
          cycleReset: false,
        };
      }
    }
  } catch {
    // Fall back to Neon Postgres cleanly on any Redis error
  }
  return null;
}

export async function defaultFetchReplay(
  matchId: string,
  since: number
): Promise<ReplayPayload | null> {
  // Check Redis-first hot replay cache for BOTH since=0 and since>0
  const cachedReplay = await tryFetchReplayFromRedisCache(matchId, since);
  if (cachedReplay) {
    return cachedReplay;
  }

  // Fallback to Neon Postgres with transient network/DNS retry wrapper (200ms / 500ms)
  const { matchRow, cycleBallRows } = await withDbRetry(async () => {
    const matchRows = await db
      .select()
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);

    const foundMatch = matchRows[0];
    if (!foundMatch) {
      return { matchRow: null, cycleBallRows: [] as BallRow[] };
    }

    const ballRows = await db
      .select()
      .from(balls)
      .where(and(eq(balls.matchId, matchId), eq(balls.cycle, foundMatch.cycle)))
      .orderBy(asc(balls.seq));

    return { matchRow: foundMatch, cycleBallRows: ballRows };
  });

  if (!matchRow) {
    return null;
  }

  const serializedMatch = serializeMatch(matchRow);
  const serializedCycleBalls = cycleBallRows.map(serializeBall);

  // Warm Redis ZSET + match metadata asynchronously so subsequent joins hit Redis in <1ms
  void warmHotReplayCache(
    matchId,
    serializedMatch,
    serializedCycleBalls.map((b) => ({ seq: b.seq, serialized: JSON.stringify(b) }))
  );

  if (since <= 0) {
    return {
      match: serializedMatch,
      balls: serializedCycleBalls,
      cycleReset: false,
    };
  }

  // Detect if `since` belongs to an older completed cycle
  const minCycleSeq = serializedCycleBalls[0]?.seq;
  const isOlderCycle =
    matchRow.cycle > 1 &&
    (serializedCycleBalls.length === 0 ? since <= matchRow.lastSeq : since < minCycleSeq!);

  if (isOlderCycle) {
    return {
      match: serializedMatch,
      balls: serializedCycleBalls,
      cycleReset: true,
    };
  }

  const missed = serializedCycleBalls.filter((b) => b.seq > since);

  return {
    match: serializedMatch,
    balls: missed,
    cycleReset: false,
  };
}

export interface WsHubOptions {
  replayFetcher?: ReplayFetcher;
  heartbeatMs?: number;
  redisPub?: Redis;
  redisSub?: Redis;
  beforeReplayComplete?: (matchId: string, since: number) => Promise<void>;
}

export class WsHub {
  private wss: WebSocketServer | null = null;
  private rooms = new Map<string, Set<TrackedSocket>>();
  private lastHttpActivity = new Map<string, number>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private pubClient: Redis;
  private subClient: Redis;
  private ownsSubClient: boolean;
  private replayFetcher: ReplayFetcher;
  private beforeReplayComplete?: (matchId: string, since: number) => Promise<void>;
  private heartbeatMs: number;
  private subscribedPromise: Promise<void>;

  constructor(options: WsHubOptions = {}) {
    this.replayFetcher = options.replayFetcher ?? defaultFetchReplay;
    this.beforeReplayComplete = options.beforeReplayComplete;
    this.heartbeatMs = options.heartbeatMs ?? 25_000;
    this.pubClient = options.redisPub ?? redis;
    if (options.redisSub) {
      this.subClient = options.redisSub;
      this.ownsSubClient = false;
    } else {
      this.subClient = createRedisClient();
      this.ownsSubClient = true;
    }

    this.subClient.on('pmessage', (_pattern: string, _channel: string, rawMessage: string) => {
      try {
        const frame = JSON.parse(rawMessage) as WsFrame;
        if (frame && typeof frame.matchId === 'string') {
          this.dispatchLocal(frame.matchId, frame);
        }
      } catch (err) {
        console.error('[ws] Failed to parse Redis pub/sub message:', err);
      }
    });

    this.subscribedPromise = new Promise<void>((resolve) => {
      this.subClient.psubscribe('krikbuzz:match:*', (err) => {
        if (err) {
          console.error('[ws] Redis psubscribe error:', err.message);
        }
        resolve();
      });
    });
  }

  async ready(): Promise<void> {
    await this.subscribedPromise;
  }

  setBeforeReplayCompleteHook(
    hook?: (matchId: string, since: number) => Promise<void>
  ): void {
    this.beforeReplayComplete = hook;
  }

  attach(server: HttpServer): void {
    this.wss = new WebSocketServer({ server, path: '/ws' });

    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      void this.handleConnection(ws, req);
    });

    this.heartbeatTimer = setInterval(() => {
      for (const clients of this.rooms.values()) {
        for (const client of clients) {
          if (!client.isAlive) {
            client.ws.terminate();
            continue;
          }
          client.isAlive = false;
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.ping();
          }
        }
      }
    }, this.heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  private async handleConnection(ws: WebSocket, req: IncomingMessage): Promise<void> {
    const reqUrl = new URL(req.url ?? '/ws', 'http://localhost');
    const matchId = (reqUrl.searchParams.get('matchId') ?? 'demo').trim() || 'demo';
    const sinceRaw = reqUrl.searchParams.get('since') ?? '0';
    const parsedSince = Number.parseInt(sinceRaw, 10);
    const since = Number.isFinite(parsedSince) && parsedSince > 0 ? parsedSince : 0;

    // 1. Register synchronously BEFORE any await in 'replaying' state with empty buffer
    const client: TrackedSocket = {
      ws,
      matchId,
      state: 'replaying',
      buffer: [],
      lastSentSeq: 0,
      isAlive: true,
    };

    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Set<TrackedSocket>();
      this.rooms.set(matchId, room);
    }
    room.add(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('close', () => {
      this.removeClient(client);
    });

    ws.on('error', () => {
      this.removeClient(client);
    });

    try {
      // 2. Async DB replay fetch (live broadcasts during this await go into client.buffer)
      const replay = await this.replayFetcher(matchId, since);

      if (this.beforeReplayComplete) {
        await this.beforeReplayComplete(matchId, since);
      }

      if (ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        return;
      }

      if (!replay) {
        this.removeClient(client);
        ws.close(4404, 'Match not found');
        return;
      }

      // 3. Synchronously flush replay frames + drain buffer + flip to 'live' with ZERO awaits
      this.safeSend(ws, {
        type: 'match_state',
        matchId,
        match: replay.match,
      });

      if (replay.cycleReset) {
        this.safeSend(ws, {
          type: 'cycle_reset',
          matchId,
          cycle: replay.match.cycle,
          message: 'New match in progress',
        });
      }

      client.lastSentSeq = replay.cycleReset ? 0 : since;

      for (const ball of replay.balls) {
        if (ball.seq > client.lastSentSeq) {
          this.safeSend(ws, {
            type: 'ball',
            matchId,
            ball,
            match: {
              ...replay.match,
              runs: ball.scoreAfter.runs,
              wickets: ball.scoreAfter.wickets,
              oversDisplay: ball.scoreAfter.oversDisplay,
              target: ball.scoreAfter.target,
              innings: ball.scoreAfter.innings,
              status: ball.scoreAfter.status,
              cycle: ball.cycle,
              lastSeq: ball.seq,
            },
          });
          client.lastSentSeq = ball.seq;
        }
      }

      // Drain buffered frames in one synchronous turn
      for (const bufferedFrame of client.buffer) {
        if (bufferedFrame.type === 'ball') {
          if (bufferedFrame.ball.seq > client.lastSentSeq) {
            this.safeSend(ws, bufferedFrame);
            client.lastSentSeq = bufferedFrame.ball.seq;
          }
        } else {
          this.safeSend(ws, bufferedFrame);
        }
      }

      client.buffer = [];
      client.state = 'live';
    } catch (err) {
      const code = extractErrorCode(err) ?? 'UNKNOWN';
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[ws] Replay unavailable (matchId=${matchId}, since=${since}, code=${code}): ${message}`
      );
      this.removeClient(client);
      if (ws.readyState === WebSocket.OPEN) {
        const errorPayload = JSON.stringify({
          type: 'error',
          matchId,
          code: 'REPLAY_UNAVAILABLE',
          retryable: true,
          message: 'Replay temporarily unavailable; retrying shortly.',
        } satisfies WsFrame);
        ws.send(errorPayload, () => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.close(1013, 'Try Again Later');
          }
        });
      }
    }
  }

  private removeClient(client: TrackedSocket): void {
    const room = this.rooms.get(client.matchId);
    if (!room) return;
    room.delete(client);
    if (room.size === 0) {
      this.rooms.delete(client.matchId);
    }
  }

  private safeSend(ws: WebSocket, frame: WsFrame): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(frame));
    }
  }

  dispatchLocal(matchId: string, frame: WsFrame): void {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    for (const client of room) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        continue;
      }

      if (client.state === 'replaying') {
        client.buffer.push(frame);
      } else {
        if (frame.type === 'ball') {
          if (frame.ball.seq <= client.lastSentSeq) {
            continue;
          }
          client.lastSentSeq = frame.ball.seq;
        }
        this.safeSend(client.ws, frame);
      }
    }
  }

  async publish(frame: WsFrame): Promise<void> {
    const channel = getMatchChannel(frame.matchId);
    try {
      await this.pubClient.publish(channel, JSON.stringify(frame));
    } catch (err) {
      console.error('[ws] Redis publish failed, falling back to local fan-out:', err);
      this.dispatchLocal(frame.matchId, frame);
    }
  }

  recordHttpActivity(matchId: string): void {
    this.lastHttpActivity.set(matchId, Date.now());
    void this.pubClient.set(`krikbuzz:active:${matchId}`, '1', 'EX', 120).catch(() => {});
  }

  getConnectedCount(matchId: string): number {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  async hasActiveViewers(matchId: string): Promise<boolean> {
    if (this.getConnectedCount(matchId) > 0) {
      return true;
    }
    const lastLocal = this.lastHttpActivity.get(matchId);
    if (lastLocal && Date.now() - lastLocal < 120_000) {
      return true;
    }
    try {
      const remoteActive = await this.pubClient.get(`krikbuzz:active:${matchId}`);
      return remoteActive === '1';
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    const openSockets: WebSocket[] = [];
    for (const clients of this.rooms.values()) {
      for (const client of clients) {
        if (client.ws.readyState === WebSocket.OPEN) {
          openSockets.push(client.ws);
          client.ws.close(1001, 'Server shutting down');
        } else {
          client.ws.terminate();
        }
      }
    }
    this.rooms.clear();

    if (openSockets.length > 0) {
      await new Promise<void>((resolve) => {
        let remaining = openSockets.length;
        const timer = setTimeout(() => {
          for (const ws of openSockets) {
            if (ws.readyState !== WebSocket.CLOSED) {
              ws.terminate();
            }
          }
          resolve();
        }, 150);

        for (const ws of openSockets) {
          ws.once('close', () => {
            remaining -= 1;
            if (remaining <= 0) {
              clearTimeout(timer);
              resolve();
            }
          });
        }
      });
    }

    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = null;
    }

    if (this.ownsSubClient) {
      await this.subClient.quit().catch(() => {});
    }
  }
}
