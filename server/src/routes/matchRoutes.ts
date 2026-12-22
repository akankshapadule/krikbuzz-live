import { Router } from 'express';
import { z } from 'zod';
import { matchController } from '../controllers/matchController.ts';
import { authenticate } from '../middleware/authenticate.ts';
import { authorize } from '../middleware/authorize.ts';
import { validateQuery } from '../middleware/validate.ts';

const ReplayQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(1000),
});

export const matchRoutes = Router();

matchRoutes.get('/', matchController.list);
matchRoutes.get('/:id/balls', validateQuery(ReplayQuerySchema), matchController.getBalls);
matchRoutes.post('/:id/simulate', authenticate, authorize('admin'), matchController.simulate);
