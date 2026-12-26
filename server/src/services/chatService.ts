import crypto from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../config/db.js';
import { redis } from '../config/redis.js';
import { chatMessages, matches } from '../db/schema.js';
import { HttpError } from '../middleware/errors.js';
import type { SerializedChatMessage, WsHub } from '../ws/wsHub.js';
import { moderateContent, type ModerationOptions } from './moderationService.js';

const chatBodySchema = z.object({
  text: z
    .string()
    .transform((s) => s.trim())
    .pipe(
      z
        .string()
        .min(1, 'Chat message cannot be empty')
        .max(300, 'Chat message must be 300 characters or fewer')
    ),
});

const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_MSGS = 5;

const SLIDING_WINDOW_LUA = `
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
    retryMs = math.max(200, window - (now - tonumber(oldest[2])))
  end
  return {0, count, retryMs}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window + 1000)
return {1, count + 1, 0}
`;

export async function checkChatRateLimit(userId: string): Promise<{
  allowed: boolean;
  retryAfterSeconds: number;
}> {
  const key = `rl:chat:${userId}`;
  const now = Date.now();
  const member = `${now}:${crypto.randomUUID()}`;

  const result = (await redis.eval(
    SLIDING_WINDOW_LUA,
    1,
    key,
    String(now),
    String(RATE_LIMIT_WINDOW_MS),
    String(RATE_LIMIT_MAX_MSGS),
    member
  )) as [number, number, number];

  const allowed = Number(result[0]) === 1;
  const retryMs = Number(result[2] ?? RATE_LIMIT_WINDOW_MS);
  const retryAfterSeconds = Math.max(1, Math.ceil(retryMs / 1000));

  return { allowed, retryAfterSeconds };
}

export async function getRecentChatMessages(
  matchId: string,
  limit = 50
): Promise<SerializedChatMessage[]> {
  const [match] = await db
    .select({ id: matches.id })
    .from(matches)
    .where(eq(matches.id, matchId))
    .limit(1);

  if (!match) {
    throw new HttpError(404, `Match '${matchId}' not found`);
  }

  const rows = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.matchId, matchId))
    .orderBy(desc(chatMessages.createdAt))
    .limit(limit);

  // Return in chronological order (oldest -> newest)
  return rows.reverse().map((r) => ({
    id: r.id,
    matchId: r.matchId,
    cycle: r.cycle,
    userId: r.userId,
    userName: r.userName,
    text: r.text,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function postChatMessage(params: {
  matchId: string;
  userId: string;
  userName: string;
  rawBody: unknown;
  wsHub: WsHub;
  moderationOptions?: ModerationOptions;
}): Promise<SerializedChatMessage> {
  // 1. Validate payload
  const parsed = chatBodySchema.safeParse(params.rawBody);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid chat message');
  }

  // 2. Per-user sliding-window rate limit (5 msgs / 10s -> 429) BEFORE moderation and Neon DB
  const rate = await checkChatRateLimit(params.userId);
  if (!rate.allowed) {
    throw new HttpError(
      429,
      `Rate limit exceeded. Maximum 5 messages per 10 seconds. Please wait ${rate.retryAfterSeconds}s.`,
      { retryAfterSeconds: rate.retryAfterSeconds },
      'RATE_LIMITED'
    );
  }

  const [match] = await db
    .select({ id: matches.id, cycle: matches.cycle })
    .from(matches)
    .where(eq(matches.id, params.matchId))
    .limit(1);

  if (!match) {
    throw new HttpError(404, `Match '${params.matchId}' not found`);
  }

  // 3. 2-Layer fail-closed moderation gate (422 -> NEVER saved or broadcast)
  const mod = await moderateContent(parsed.data.text, params.moderationOptions);
  if (!mod.allowed) {
    throw new HttpError(
      422,
      'Message rejected by moderation',
      { reason: mod.reason ?? 'abusive_content' },
      'MODERATION_REJECTED'
    );
  }

  // 4. Persist approved message to Neon & publish over Redis Pub/Sub -> WS
  const [inserted] = await db
    .insert(chatMessages)
    .values({
      matchId: match.id,
      cycle: match.cycle,
      userId: params.userId,
      userName: params.userName,
      text: parsed.data.text,
    })
    .returning();

  if (!inserted) {
    throw new HttpError(500, 'Failed to store chat message');
  }

  const serialized: SerializedChatMessage = {
    id: inserted.id,
    matchId: inserted.matchId,
    cycle: inserted.cycle,
    userId: inserted.userId,
    userName: inserted.userName,
    text: inserted.text,
    createdAt: inserted.createdAt.toISOString(),
  };

  await params.wsHub.publish({
    type: 'chat',
    matchId: match.id,
    message: serialized,
  });

  return serialized;
}
