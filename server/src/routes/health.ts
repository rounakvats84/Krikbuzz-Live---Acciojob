import { Router } from 'express';
import { checkDbHealth } from '../config/db.js';
import { env } from '../config/env.js';
import { checkRedisHealth } from '../config/redis.js';

export function createHealthRouter(options: {
  getDemoActive: () => boolean;
  instanceId?: string;
}): Router {
  const router = Router();
  const instanceId = options.instanceId ?? env.INSTANCE_ID;

  router.get('/health', async (_req, res) => {
    const [dbUp, redisUp] = await Promise.all([checkDbHealth(), checkRedisHealth()]);
    const healthy = dbUp && redisUp;

    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      db: dbUp ? 'up' : 'down',
      redis: redisUp ? 'up' : 'down',
      demoActive: options.getDemoActive(),
      instanceId,
    });
  });

  return router;
}
