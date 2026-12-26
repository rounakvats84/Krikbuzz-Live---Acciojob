import http from 'node:http';
import cors from 'cors';
import express, { type Express } from 'express';
import { env } from './config/env.js';
import { ensureSeedData } from './db/seed.js';
import { DemoSimulator } from './engine/demoSimulator.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter } from './routes/health.js';
import { createMatchesRouter } from './routes/matches.js';
import { createPushRouter } from './routes/push.js';
import { WsHub, type WsHubOptions } from './ws/wsHub.js';

export interface ServerBundle {
  app: Express;
  server: http.Server;
  wsHub: WsHub;
  demoSimulator: DemoSimulator;
  instanceId: string;
  start: (port?: number) => Promise<number>;
  stop: () => Promise<void>;
}

export interface CreateServerOptions {
  runDemoSimulator?: boolean;
  demoTickMs?: number;
  instanceId?: string;
  wsHubOptions?: WsHubOptions;
  seedOnStart?: boolean;
}

export function createAppServer(options: CreateServerOptions = {}): ServerBundle {
  const instanceId = options.instanceId ?? env.INSTANCE_ID;
  const runDemoSimulator = options.runDemoSimulator ?? env.RUN_DEMO_SIMULATOR;
  const demoTickMs = options.demoTickMs ?? env.DEMO_TICK_MS;
  const seedOnStart = options.seedOnStart ?? true;

  const app = express();
  const wsHub = new WsHub(options.wsHubOptions);
  const demoSimulator = new DemoSimulator({
    wsHub,
    tickMs: demoTickMs,
    instanceId,
  });

  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        // Allow local 127.0.0.1 / localhost interchangeably in dev/test
        if (
          env.NODE_ENV !== 'production' &&
          /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
        ) {
          return callback(null, true);
        }
        return callback(new Error(`CORS origin not allowed: ${origin}`));
      },
      credentials: false,
      allowedHeaders: ['Content-Type', 'Authorization'],
    })
  );

  app.use(express.json({ limit: '256kb' }));

  app.use(
    '/api',
    createHealthRouter({
      getDemoActive: () => demoSimulator.isRunning(),
      instanceId,
    })
  );
  app.use('/api/auth', createAuthRouter());
  app.use('/api/matches', createMatchesRouter(wsHub));
  app.use('/api/push', createPushRouter());

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(errorHandler);

  const server = http.createServer(app);
  wsHub.attach(server);

  const start = async (port: number = env.PORT): Promise<number> => {
    if (seedOnStart) {
      await ensureSeedData();
    }
    await wsHub.ready();

    const boundPort = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, () => {
        server.off('error', reject);
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve(actualPort);
      });
    });

    if (runDemoSimulator) {
      demoSimulator.start();
    }

    return boundPort;
  };

  const stop = async (): Promise<void> => {
    await demoSimulator.stop();
    await wsHub.close();
    if (server.listening) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  };

  return {
    app,
    server,
    wsHub,
    demoSimulator,
    instanceId,
    start,
    stop,
  };
}
