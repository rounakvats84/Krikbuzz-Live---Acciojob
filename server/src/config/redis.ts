import crypto from 'node:crypto';
import { Redis, type RedisOptions } from 'ioredis';
import { env } from './env.js';

function buildRedisOptions(url: string): RedisOptions {
  const isTls = url.startsWith('rediss://');
  return {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: false,
    retryStrategy(times) {
      return Math.min(times * 150, 3000);
    },
    ...(isTls ? { tls: { rejectUnauthorized: false } } : {}),
  };
}

export function sanitizeRedisLogMessage(message: string): string {
  return message
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:@/\s]*):([^@/\s]+)@/g, '$1***:***@')
    .replace(/(password=)([^&\s]+)/gi, '$1***');
}

export function createRedisClient(url: string = env.REDIS_URL): Redis {
  const client = new Redis(url, buildRedisOptions(url));
  client.on('error', (err) => {
    if (env.NODE_ENV !== 'test') {
      console.error('[redis] client error:', sanitizeRedisLogMessage(err.message));
    }
  });
  return client;
}

export const redis = createRedisClient();
export const redisSub = createRedisClient();

export async function checkRedisHealth(): Promise<boolean> {
  try {
    const pong = await redis.ping();
    return pong === 'PONG';
  } catch {
    return false;
  }
}

export async function closeRedis(): Promise<void> {
  await Promise.allSettled([redis.quit(), redisSub.quit()]);
}

// ==========================================
// Per-Match Distributed Lock (Redis NX PX + In-Process Mutex Fallback)
// ==========================================

const inProcessTail = new Map<string, Promise<void>>();

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withMatchLock<T>(
  matchId: string,
  fn: () => Promise<T>,
  options: { ttlMs?: number; acquireTimeoutMs?: number } = {}
): Promise<T> {
  const ttlMs = options.ttlMs ?? 10_000;
  const acquireTimeoutMs = options.acquireTimeoutMs ?? 8_000;

  // Layer 1: In-process FIFO mutex per matchId
  const prev = inProcessTail.get(matchId) ?? Promise.resolve();
  let releaseInProcess!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseInProcess = resolve;
  });
  const chained = prev.then(() => current);
  inProcessTail.set(matchId, chained);

  await prev;

  // Layer 2: Cross-instance Redis SET NX PX lock (graceful fallback if Redis unreachable)
  const lockKey = `krikbuzz:lock:match:${matchId}`;
  const token = `${env.INSTANCE_ID}:${crypto.randomUUID()}`;
  let acquiredRedisLock = false;

  try {
    const deadline = Date.now() + acquireTimeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await redis.set(lockKey, token, 'PX', ttlMs, 'NX');
        if (res === 'OK') {
          acquiredRedisLock = true;
          break;
        }
        await sleep(25 + Math.floor(Math.random() * 25));
      } catch {
        // Redis temporarily unavailable: proceed safely under in-process mutex
        break;
      }
    }

    return await fn();
  } finally {
    if (acquiredRedisLock) {
      try {
        await redis.eval(RELEASE_LOCK_LUA, 1, lockKey, token);
      } catch {
        // Lock will auto-expire via TTL
      }
    }
    releaseInProcess();
    if (inProcessTail.get(matchId) === chained) {
      inProcessTail.delete(matchId);
    }
  }
}

// ==========================================
// Hot Ball Ring-Buffer Cache Helpers (Sorted Set by seq + Match Metadata)
// ==========================================

export function getMatchChannel(matchId: string): string {
  return `krikbuzz:match:${matchId}`;
}

export function getBallsZsetKey(matchId: string): string {
  return `krikbuzz:balls:${matchId}`;
}

export function getMatchMetaKey(matchId: string): string {
  return `krikbuzz:meta:${matchId}`;
}

export interface CachedMatchMeta {
  match: unknown;
  cacheComplete: boolean;
}

export async function cacheHotBallAndState(
  matchId: string,
  seq: number,
  serializedBall: string,
  serializedMatch: string,
  options: { maxItems?: number; cycleStartedFresh?: boolean } = {}
): Promise<void> {
  const maxItems = options.maxItems ?? 300;
  try {
    const ballsKey = getBallsZsetKey(matchId);
    const metaKey = getMatchMetaKey(matchId);

    // Preserve cacheComplete=true & any async G2 summaries/highlights on the same cycle
    let cacheComplete = Boolean(options.cycleStartedFresh);
    const nextMatch = JSON.parse(serializedMatch) as Record<string, unknown>;
    if (!options.cycleStartedFresh) {
      const existingRaw = await redis.get(metaKey);
      if (existingRaw) {
        const parsed = JSON.parse(existingRaw) as {
          match?: Record<string, unknown>;
          cacheComplete?: boolean;
        };
        cacheComplete = Boolean(parsed.cacheComplete);
        if (parsed.match && parsed.match.cycle === nextMatch.cycle) {
          for (const field of [
            'innings1Summary',
            'innings1Highlights',
            'innings2Summary',
            'innings2Highlights',
          ]) {
            if (!nextMatch[field] && parsed.match[field]) {
              nextMatch[field] = parsed.match[field];
            }
          }
        }
      }
    }

    const pipeline = redis.pipeline();
    // Ensure idempotent score replacement for this seq
    pipeline.zremrangebyscore(ballsKey, seq, seq);
    pipeline.zadd(ballsKey, seq, serializedBall);
    pipeline.zremrangebyrank(ballsKey, 0, -(maxItems + 1));
    pipeline.expire(ballsKey, 3600);
    pipeline.set(
      metaKey,
      JSON.stringify({ match: nextMatch, cacheComplete }),
      'EX',
      3600
    );
    await pipeline.exec();
  } catch {
    // Non-fatal cache write
  }
}

export async function warmHotReplayCache(
  matchId: string,
  matchObj: unknown,
  ballsWithSeq: Array<{ seq: number; serialized: string }>,
  maxItems = 300
): Promise<void> {
  try {
    const ballsKey = getBallsZsetKey(matchId);
    const metaKey = getMatchMetaKey(matchId);
    const pipeline = redis.pipeline();
    pipeline.del(ballsKey);
    const sliced = ballsWithSeq.slice(-maxItems);
    if (sliced.length > 0) {
      const args: Array<number | string> = [];
      for (const item of sliced) {
        args.push(item.seq, item.serialized);
      }
      pipeline.zadd(ballsKey, ...args);
      pipeline.expire(ballsKey, 3600);
    }
    pipeline.set(
      metaKey,
      JSON.stringify({ match: matchObj, cacheComplete: ballsWithSeq.length <= maxItems }),
      'EX',
      3600
    );
    await pipeline.exec();
  } catch {
    // Non-fatal cache warm
  }
}

export async function updateCachedBallCommentary(
  matchId: string,
  seq: number,
  commentary: string
): Promise<void> {
  try {
    const ballsKey = getBallsZsetKey(matchId);
    const matchesAtSeq = await redis.zrangebyscore(ballsKey, seq, seq);
    if (matchesAtSeq.length === 0) return;
    const ballObj = JSON.parse(matchesAtSeq[0]!) as Record<string, unknown>;
    ballObj.commentary = commentary;
    const pipeline = redis.pipeline();
    pipeline.zremrangebyscore(ballsKey, seq, seq);
    pipeline.zadd(ballsKey, seq, JSON.stringify(ballObj));
    pipeline.expire(ballsKey, 3600);
    await pipeline.exec();
  } catch {
    // Non-fatal cache update
  }
}

const UPDATE_META_SUMMARY_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local ok, parsed = pcall(cjson.decode, raw)
if not ok or not parsed or not parsed.match then return 0 end
if tostring(parsed.match.cycle) ~= tostring(ARGV[1]) then return 0 end
local okH, highlights = pcall(cjson.decode, ARGV[4])
if not okH then highlights = nil end
if tonumber(ARGV[2]) == 1 then
  parsed.match.innings1Summary = ARGV[3]
  parsed.match.innings1Highlights = highlights
else
  parsed.match.innings2Summary = ARGV[3]
  parsed.match.innings2Highlights = highlights
end
redis.call('SET', KEYS[1], cjson.encode(parsed), 'EX', 3600)
return 1
`;

export async function updateCachedMatchInningsSummary(
  matchId: string,
  cycle: number,
  innings: number,
  summary: string,
  highlights: unknown[]
): Promise<void> {
  try {
    const metaKey = getMatchMetaKey(matchId);
    await redis.eval(
      UPDATE_META_SUMMARY_LUA,
      1,
      metaKey,
      String(cycle),
      String(innings),
      summary,
      JSON.stringify(highlights)
    );
  } catch {
    // Non-fatal cache update
  }
}

export async function clearHotBalls(matchId: string): Promise<void> {
  try {
    await redis.del(getBallsZsetKey(matchId), getMatchMetaKey(matchId));
  } catch {
    // Non-fatal cache clear
  }
}
