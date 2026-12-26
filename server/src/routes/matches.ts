import { asc } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../config/db.js';
import { matches } from '../db/schema.js';
import { processDelivery } from '../engine/ballProcessor.js';
import { optionalAuth, requireAdmin, requireAuth } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { askTheMatch } from '../services/aiService.js';
import { getRecentChatMessages, postChatMessage } from '../services/chatService.js';
import { getMatchLeaderboard } from '../services/leaderboardService.js';
import { getUserMatchPredictions, submitPrediction } from '../services/predictionService.js';
import { defaultFetchReplay, serializeMatch, type WsHub } from '../ws/wsHub.js';

const simulateBodySchema = z.object({
  runs: z.coerce.number().int().min(0).max(7).optional().default(0),
  runsOffBat: z.coerce.number().int().min(0).max(7).optional(),
  extrasRuns: z.coerce.number().int().min(0).max(7).optional(),
  extrasType: z.enum(['wide', 'no_ball', 'bye', 'leg_bye']).nullable().optional(),
  isWicket: z.boolean().optional().default(false),
  wicketType: z.string().trim().max(40).nullable().optional(),
  batter: z.string().trim().min(1).max(60).optional(),
  bowler: z.string().trim().min(1).max(60).optional(),
});

export function createMatchesRouter(wsHub: WsHub): Router {
  const router = Router();

  // GET /api/matches — Public
  router.get('/', async (_req, res, next) => {
    try {
      const rows = await db.select().from(matches).orderBy(asc(matches.id));
      // Keep 'demo' first for convenience
      const sorted = rows.sort((a, b) => (a.id === 'demo' ? -1 : b.id === 'demo' ? 1 : a.id.localeCompare(b.id)));
      res.status(200).json({
        matches: sorted.map(serializeMatch),
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/matches/:id/balls?since=<seq> — Public
  router.get('/:id/balls', async (req, res, next) => {
    try {
      const matchId = req.params.id;
      wsHub.recordHttpActivity(matchId);

      const sinceRaw = typeof req.query.since === 'string' ? req.query.since : '0';
      const parsedSince = Number.parseInt(sinceRaw, 10);
      const since = Number.isFinite(parsedSince) && parsedSince > 0 ? parsedSince : 0;

      const replay = await defaultFetchReplay(matchId, since);
      if (!replay) {
        throw new HttpError(404, `Match '${matchId}' not found`);
      }

      res.status(200).json({
        matchId: replay.match.id,
        cycle: replay.match.cycle,
        lastSeq: replay.match.lastSeq,
        cycleReset: replay.cycleReset,
        match: replay.match,
        balls: replay.balls,
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/matches/:id/predictions — Bearer JWT
  router.post('/:id/predictions', requireAuth, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      wsHub.recordHttpActivity(matchId);
      const created = await submitPrediction(matchId, req.user!.id, req.body);
      res.status(201).json({
        ...created,
        prediction: created,
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/matches/:id/predictions — Bearer JWT
  router.get('/:id/predictions', requireAuth, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      wsHub.recordHttpActivity(matchId);
      const result = await getUserMatchPredictions(matchId, req.user!.id);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/matches/:id/leaderboard — Public
  router.get('/:id/leaderboard', async (req, res, next) => {
    try {
      const matchId = req.params.id;
      wsHub.recordHttpActivity(matchId);
      const result = await getMatchLeaderboard(matchId);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/matches/:id/chat — Public
  router.get('/:id/chat', async (req, res, next) => {
    try {
      const matchId = req.params.id;
      wsHub.recordHttpActivity(matchId);
      const messages = await getRecentChatMessages(matchId, 50);
      res.status(200).json({
        matchId,
        messages,
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/matches/:id/chat — Bearer JWT
  router.post('/:id/chat', requireAuth, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      wsHub.recordHttpActivity(matchId);
      const created = await postChatMessage({
        matchId,
        userId: req.user!.id,
        userName: req.user!.name,
        rawBody: req.body,
        wsHub,
      });
      res.status(201).json({
        ...created,
        message: created,
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/matches/:id/ask — Public or JWT
  router.post('/:id/ask', optionalAuth, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      wsHub.recordHttpActivity(matchId);
      const answer = await askTheMatch({
        matchId,
        rawBody: req.body,
      });
      res.status(200).json(answer);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/matches/:id/simulate — Admin JWT
  router.post('/:id/simulate', requireAuth, requireAdmin, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const parsed = simulateBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new HttpError(
          400,
          parsed.error.issues[0]?.message ?? 'Invalid simulated delivery payload'
        );
      }

      wsHub.recordHttpActivity(matchId);

      const result = await processDelivery({
        matchId,
        delivery: parsed.data,
        wsHub,
        isAdminSimulated: true,
      });

      res.status(201).json({
        ...result.ball,
        ball: result.ball,
        match: result.match,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
