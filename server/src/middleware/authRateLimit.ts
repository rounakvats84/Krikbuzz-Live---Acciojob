import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { redis } from '../config/redis.js';
import { HttpError } from './errors.js';

export interface AuthRateLimitOptions {
  maxRequests?: number;
  windowMs?: number;
  keyPrefix?: string;
}

const AUTH_RATE_LIMIT_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryMs = window
  if oldest and oldest[2] then
    retryMs = math.max(1000, window - (now - tonumber(oldest[2])))
  end
  return {0, count, retryMs}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window + 1000)
return {1, count + 1, 0}
`;

// In-memory sliding-window fallback if Redis is temporarily unavailable
const memoryBuckets = new Map<string, number[]>();

function checkMemoryRateLimit(
  bucketKey: string,
  now: number,
  windowMs: number,
  maxRequests: number
): { allowed: boolean; retryAfterSeconds: number } {
  const existing = memoryBuckets.get(bucketKey) ?? [];
  const cutoff = now - windowMs;
  const fresh = existing.filter((ts) => ts > cutoff);

  if (fresh.length >= maxRequests) {
    memoryBuckets.set(bucketKey, fresh);
    const oldest = fresh[0] ?? now;
    const retryMs = Math.max(1000, windowMs - (now - oldest));
    return { allowed: false, retryAfterSeconds: Math.ceil(retryMs / 1000) };
  }

  fresh.push(now);
  memoryBuckets.set(bucketKey, fresh);

  // Opportunistic cleanup so memory stays bounded
  if (memoryBuckets.size > 5000) {
    for (const [k, stamps] of memoryBuckets.entries()) {
      if (stamps.length === 0 || stamps[stamps.length - 1]! <= cutoff) {
        memoryBuckets.delete(k);
      }
    }
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

function getClientIp(req: Request): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return ip.replace(/^::ffff:/, '').trim() || 'unknown';
}

export function createAuthRateLimiter(options: AuthRateLimitOptions = {}) {
  const maxRequests = options.maxRequests ?? 20;
  const windowMs = options.windowMs ?? 15 * 60 * 1000;
  const keyPrefix = options.keyPrefix ?? 'rl:auth';

  return async function authRateLimitMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const clientIp = getClientIp(req);
    const key = `${keyPrefix}:${clientIp}`;
    const now = Date.now();
    const member = `${now}:${crypto.randomUUID()}`;

    let allowed = true;
    let retryAfterSeconds = 0;

    try {
      const result = (await redis.eval(
        AUTH_RATE_LIMIT_LUA,
        1,
        key,
        String(now),
        String(windowMs),
        String(maxRequests),
        member
      )) as [number, number, number];

      allowed = Number(result[0]) === 1;
      const retryMs = Number(result[2] ?? windowMs);
      retryAfterSeconds = Math.max(1, Math.ceil(retryMs / 1000));
    } catch {
      const fallback = checkMemoryRateLimit(key, now, windowMs, maxRequests);
      allowed = fallback.allowed;
      retryAfterSeconds = fallback.retryAfterSeconds;
    }

    if (!allowed) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
      next(
        new HttpError(
          429,
          `Too many authentication attempts. Please try again in ${retryAfterSeconds}s.`,
          { retryAfterSeconds },
          'RATE_LIMITED'
        )
      );
      return;
    }

    next();
  };
}
