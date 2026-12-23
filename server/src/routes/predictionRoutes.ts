import { Router } from 'express';
import { z } from 'zod';
import { predictionController } from '../controllers/predictionController.ts';
import { authenticate } from '../middleware/authenticate.ts';
import { authorize } from '../middleware/authorize.ts';
import { validateBody, validateQuery } from '../middleware/validate.ts';

const PredictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1).max(50),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

const LeaderboardQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const predictionRoutes = Router();

predictionRoutes.post(
  '/:id/predictions',
  authenticate,
  authorize('fan'),
  validateBody(PredictionSchema),
  predictionController.create
);
predictionRoutes.get(
  '/:id/predictions',
  authenticate,
  predictionController.listMine
);
predictionRoutes.get(
  '/:id/leaderboard',
  validateQuery(LeaderboardQuerySchema),
  predictionController.leaderboard
);
