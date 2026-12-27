import { Router } from 'express';
import { createAuthRateLimiter } from '../middleware/authRateLimit.js';
import { loginUser, signupUser } from '../services/authService.js';

export function createAuthRouter(): Router {
  const router = Router();
  const authRateLimit = createAuthRateLimiter({
    maxRequests: 20,
    windowMs: 15 * 60 * 1000,
    keyPrefix: 'rl:auth',
  });

  router.post('/signup', authRateLimit, async (req, res, next) => {
    try {
      const result = await signupUser(req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', authRateLimit, async (req, res, next) => {
    try {
      const result = await loginUser(req.body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
