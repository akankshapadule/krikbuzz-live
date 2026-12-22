import { Router } from 'express';
import { z } from 'zod';
import { predictionController } from '../controllers/predictionController.ts';
import { authenticate } from '../middleware/authenticate.ts';
import { validateBody } from '../middleware/validate.ts';

const PredictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1).max(50),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

export const predictionRoutes = Router();

predictionRoutes.post(
  '/:id/predictions',
  authenticate,
  validateBody(PredictionSchema),
  predictionController.create
);
predictionRoutes.get('/:id/leaderboard', predictionController.leaderboard);
