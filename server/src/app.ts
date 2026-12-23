import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { checkDatabaseHealth } from './config/database.ts';
import { env } from './config/env.ts';
import { errorHandler } from './middleware/errorHandler.ts';
import { globalLimiter } from './middleware/rateLimiter.ts';
import { askRoutes } from './routes/askRoutes.ts';
import { authRoutes } from './routes/authRoutes.ts';
import { chatRoutes } from './routes/chatRoutes.ts';
import { commentaryRoutes } from './routes/commentaryRoutes.ts';
import { matchRoutes } from './routes/matchRoutes.ts';
import { predictionRoutes } from './routes/predictionRoutes.ts';
import { ForbiddenError, NotFoundError } from './utils/errors.ts';

export function createApp(): Express {
  const app = express();

  app.set('trust proxy', 1);

  // Security headers
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  // Explicit CORS allowlist (never wildcard with credentials)
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        const normalizedOrigin = origin.trim().replace(/\/+$/, '');
        if (env.clientOrigins.includes(normalizedOrigin)) {
          callback(null, true);
          return;
        }
        callback(new ForbiddenError('Origin not permitted by CORS policy.'));
      },
      credentials: false,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    })
  );

  // Strict JSON body limit
  app.use(express.json({ limit: '64kb' }));
  app.use('/api', globalLimiter);

  // Liveness endpoint (exact contract)
  app.get('/api/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  // Readiness endpoint verifying PostgreSQL connectivity
  // Detailed sanitized error diagnostics are written to server logs, never exposed publicly.
  app.get('/api/health/ready', async (_req, res) => {
    const db = await checkDatabaseHealth('readiness');
    if (!db.connected) {
      res.status(503).json({
        status: 'unavailable',
        database: 'disconnected',
      });
      return;
    }
    res.status(200).json({ status: 'ok', database: 'connected' });
  });

  // API routers matching mandatory contract
  app.use('/api/auth', authRoutes);
  app.use('/api/matches', matchRoutes);
  app.use('/api/matches', predictionRoutes);
  app.use('/api/matches', chatRoutes);
  app.use('/api/matches', commentaryRoutes);
  app.use('/api/matches', askRoutes);

  app.use('/api/*', (_req, _res, next) => {
    next(new NotFoundError('API endpoint not found.'));
  });

  app.use(errorHandler);
  return app;
}
