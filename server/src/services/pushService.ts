import { eq } from 'drizzle-orm';
import * as webpushNs from 'web-push';
import { z } from 'zod';

const webpush =
  (webpushNs as unknown as { default?: typeof webpushNs }).default ?? webpushNs;
import { db } from '../config/db.js';
import { env } from '../config/env.js';
import { pushSubscriptions, type PushSubscriptionRow } from '../db/schema.js';
import { formatBallCode } from '../engine/cricketRules.js';
import { HttpError } from '../middleware/errors.js';
import type { SerializedBall, SerializedMatch } from '../ws/wsHub.js';

export interface WicketPushPayload {
  title: string;
  body: string;
  tag: string;
  url: string;
  matchId: string;
  seq: number;
}

export type PushTransport = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string
) => Promise<unknown>;

let vapidConfigured = false;
let customTransport: PushTransport | null = null;

function ensureVapidConfigured(): boolean {
  if (vapidConfigured) return true;
  if (
    env.VAPID_PUBLIC_KEY.trim().length > 20 &&
    env.VAPID_PRIVATE_KEY.trim().length > 20
  ) {
    webpush.setVapidDetails(
      env.VAPID_SUBJECT || 'mailto:admin@krikbuzz.test',
      env.VAPID_PUBLIC_KEY.trim(),
      env.VAPID_PRIVATE_KEY.trim()
    );
    vapidConfigured = true;
    return true;
  }
  return false;
}

export function isPushEnabled(): boolean {
  return ensureVapidConfigured();
}

export function getVapidPublicKeyInfo(): { publicKey: string; enabled: boolean } {
  const enabled = ensureVapidConfigured();
  return {
    publicKey: enabled ? env.VAPID_PUBLIC_KEY.trim() : '',
    enabled,
  };
}

/**
 * Allows automated tests to inject a deterministic push transport (e.g. testing 201 delivery & 410 Gone auto-pruning).
 */
export function setPushTransportForTests(transport: PushTransport | null): void {
  customTransport = transport;
}

const subscribeSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .url('Valid push endpoint URL is required')
    .max(2048),
  keys: z.object({
    p256dh: z.string().trim().min(8, 'Valid p256dh key is required').max(512),
    auth: z.string().trim().min(4, 'Valid auth key is required').max(256),
  }),
  matchId: z.string().trim().min(1).max(64).optional().default('demo'),
});

const unsubscribeSchema = z.object({
  endpoint: z.string().trim().url('Valid push endpoint URL is required'),
});

export async function subscribePush(
  rawBody: unknown,
  userId?: string | null
): Promise<PushSubscriptionRow> {
  const parsed = subscribeSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new HttpError(
      400,
      parsed.error.issues[0]?.message ?? 'Invalid push subscription payload'
    );
  }

  const { endpoint, keys, matchId } = parsed.data;
  const [row] = await db
    .insert(pushSubscriptions)
    .values({
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      matchId,
      userId: userId ?? null,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        p256dh: keys.p256dh,
        auth: keys.auth,
        matchId,
        userId: userId ?? null,
      },
    })
    .returning();

  if (!row) {
    throw new HttpError(500, 'Failed to persist push subscription');
  }
  return row;
}

export async function unsubscribePush(rawBody: unknown): Promise<{ deleted: boolean }> {
  const parsed = unsubscribeSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Valid endpoint is required');
  }

  const deleted = await db
    .delete(pushSubscriptions)
    .where(eq(pushSubscriptions.endpoint, parsed.data.endpoint))
    .returning({ id: pushSubscriptions.id });

  return { deleted: deleted.length > 0 };
}

export function buildWicketPushPayload(
  ball: SerializedBall,
  match: SerializedMatch
): WicketPushPayload {
  const wicketLabel = (ball.wicketType ?? 'out').replace(/_/g, ' ');
  const ballCode = formatBallCode(ball);
  const battingTeam = ball.innings === 1 ? match.teamA : match.teamB;

  return {
    title: `WICKET! ${ball.batter} out`,
    body: `${wicketLabel} · ${ball.scoreAfter.runs}/${ball.scoreAfter.wickets} (${ballCode}) — ${battingTeam}`,
    tag: `wicket-${ball.matchId}-${ball.seq}`,
    url: `/?matchId=${encodeURIComponent(ball.matchId)}&seq=${ball.seq}`,
    matchId: ball.matchId,
    seq: ball.seq,
  };
}

/**
 * Single-writer async non-blocking wicket push dispatcher.
 * Automatically prunes stale/expired subscriptions when the push service returns 410 or 404.
 */
export async function dispatchWicketPushAsync(params: {
  ball: SerializedBall;
  match: SerializedMatch;
}): Promise<{ sent: number; pruned: number; failed: number }> {
  const { ball, match } = params;
  if (!ball.isWicket) {
    return { sent: 0, pruned: 0, failed: 0 };
  }

  const ready = customTransport !== null || ensureVapidConfigured();
  if (!ready) {
    return { sent: 0, pruned: 0, failed: 0 };
  }

  try {
    const subs = await db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.matchId, ball.matchId));

    if (subs.length === 0) {
      return { sent: 0, pruned: 0, failed: 0 };
    }

    const payloadStr = JSON.stringify(buildWicketPushPayload(ball, match));
    const transport: PushTransport =
      customTransport ??
      ((sub, body) =>
        webpush.sendNotification(sub, body, {
          TTL: 60,
          urgency: 'high',
        }));

    let sent = 0;
    let pruned = 0;
    let failed = 0;

    await Promise.allSettled(
      subs.map(async (sub) => {
        try {
          await transport(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            payloadStr
          );
          sent += 1;
        } catch (err) {
          const statusCode =
            err && typeof err === 'object' && 'statusCode' in err
              ? Number((err as { statusCode?: unknown }).statusCode)
              : 0;

          if (statusCode === 410 || statusCode === 404) {
            await db
              .delete(pushSubscriptions)
              .where(eq(pushSubscriptions.endpoint, sub.endpoint))
              .catch(() => {});
            pruned += 1;
          } else {
            failed += 1;
            if (env.NODE_ENV !== 'test') {
              console.warn(
                `[push] Failed to notify subscriber (${statusCode || 'err'}):`,
                err instanceof Error ? err.message : String(err)
              );
            }
          }
        }
      })
    );

    return { sent, pruned, failed };
  } catch (err) {
    if (env.NODE_ENV !== 'test') {
      console.warn('[push] Wicket push dispatch error:', (err as Error).message);
    }
    return { sent: 0, pruned: 0, failed: 1 };
  }
}
