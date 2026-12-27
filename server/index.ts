import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import cors from 'cors';
import { config } from './config.ts';
import { KrikbuzzDB } from './db.ts';
import { MatchEventBus } from './pubsub.ts';
import { BallSimulator } from './simulator.ts';
import { MatchWebSocketHub } from './ws.ts';
import { createApiRouter } from './routes.ts';

export interface AppInstance {
  app: express.Express;
  server: http.Server;
  db: KrikbuzzDB;
  bus: MatchEventBus;
  simulator: BallSimulator;
  wsHub: MatchWebSocketHub;
  close: () => Promise<void>;
}

export async function createServer(options?: {
  sqlitePath?: string;
  startSimulator?: boolean;
}): Promise<AppInstance> {
  const db = new KrikbuzzDB(options?.sqlitePath ?? config.sqlitePath);
  const bus = new MatchEventBus();
  await bus.connect();

  const simulator = new BallSimulator(db, bus);
  const app = express();
  app.set('trust proxy', 1);

  const corsOrigins =
    config.corsOrigin === '*'
      ? true
      : config.corsOrigin.split(',').map((o) => o.trim()).filter(Boolean);

  app.use(cors({ origin: corsOrigins, credentials: true }));
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'microphone=(self)');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  let wsHubRef: MatchWebSocketHub | null = null;
  app.use('/api', createApiRouter(db, bus, simulator, () => wsHubRef));

  // Serve built frontend static assets in production (single-host deployment!)
  const clientDir = path.resolve(process.cwd(), 'dist', 'client');
  if (fs.existsSync(clientDir)) {
    app.use(express.static(clientDir, { maxAge: '1h', index: false }));
    app.get(/^(?!\/api(?:\/|$)|\/ws(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(clientDir, 'index.html'));
    });
  }

  // Global JSON error handler
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof SyntaxError && 'body' in (err as unknown as Record<string, unknown>)) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    console.error('[server:error]', err);
    if (res.headersSent) return;
    res.status(500).json({ error: 'Internal server error.' });
  });

  const server = http.createServer(app);
  const wsHub = new MatchWebSocketHub(server, db, bus, (matchId) => simulator.isPaused(matchId));
  wsHubRef = wsHub;

  if (options?.startSimulator ?? config.simulatorEnabled) {
    simulator.start();
  }

  const close = async () => {
    simulator.stop();
    wsHub.close();
    await bus.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  };

  return { app, server, db, bus, simulator, wsHub, close };
}

// Direct CLI entrypoint
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase().includes(path.join('server', 'index').toLowerCase());

if (isMain) {
  createServer()
    .then(({ server, close }) => {
      server.listen(config.port, '0.0.0.0', () => {
        console.log(
          `[krikbuzz-live] Server listening on http://localhost:${config.port} (ws://localhost:${config.port}/ws, ai=${config.llm.provider}, instance=${config.instanceId})`
        );
      });

      const shutdown = async () => {
        console.log('[krikbuzz-live] Shutting down gracefully...');
        await close();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[krikbuzz-live] Fatal startup error:', err);
      process.exit(1);
    });
}
