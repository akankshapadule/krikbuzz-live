import { Router } from 'express';
import { z } from 'zod';
import { commentaryController } from '../controllers/commentaryController.ts';
import { validateQuery } from '../middleware/validate.ts';

const CommentaryQuerySchema = z.object({
  since: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const commentaryRoutes = Router();

commentaryRoutes.get(
  '/:id/commentary',
  validateQuery(CommentaryQuerySchema),
  commentaryController.list
);
