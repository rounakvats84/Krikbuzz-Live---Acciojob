import { Router } from 'express';
import { loginUser, signupUser } from '../services/authService.js';

export function createAuthRouter(): Router {
  const router = Router();

  router.post('/signup', async (req, res, next) => {
    try {
      const result = await signupUser(req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const result = await loginUser(req.body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
