import { Router } from 'express';
import { optionalAuth } from '../middleware/auth.js';
import {
  getVapidPublicKeyInfo,
  subscribePush,
  unsubscribePush,
} from '../services/pushService.js';

export function createPushRouter(): Router {
  const router = Router();

  // GET /api/push/vapid-public-key — Public
  router.get('/vapid-public-key', (_req, res) => {
    res.status(200).json(getVapidPublicKeyInfo());
  });

  // POST /api/push/subscribe — Public or Bearer JWT (optionalAuth)
  router.post('/subscribe', optionalAuth, async (req, res, next) => {
    try {
      const saved = await subscribePush(req.body, req.user?.id ?? null);
      res.status(201).json({
        subscription: {
          id: saved.id,
          endpoint: saved.endpoint,
          matchId: saved.matchId,
          createdAt: saved.createdAt.toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // DELETE /api/push/unsubscribe — Public
  router.delete('/unsubscribe', async (req, res, next) => {
    try {
      const result = await unsubscribePush(req.body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
