import { Router } from 'express';
import { z } from 'zod';
import { matchController } from '../controllers/matchController.ts';
import { authenticate } from '../middleware/authenticate.ts';
import { authorize } from '../middleware/authorize.ts';
import { validateBody, validateQuery } from '../middleware/validate.ts';

const ReplayQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(1000),
});

const SimulateBallSchema = z
  .object({
    outcome: z
      .enum(['auto', 'dot', 'single', 'double', 'triple', 'four', 'six', 'wicket', 'wide', 'noball'])
      .optional(),
  })
  .default({});

export const matchRoutes = Router();

matchRoutes.get('/', matchController.list);
matchRoutes.get('/:id', matchController.getById);
matchRoutes.get('/:id/balls', validateQuery(ReplayQuerySchema), matchController.getBalls);
matchRoutes.post(
  '/:id/simulate',
  authenticate,
  authorize('admin'),
  validateBody(SimulateBallSchema),
  matchController.simulate
);
