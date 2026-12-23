import { Router } from 'express';
import { z } from 'zod';
import { askController } from '../controllers/askController.ts';
import { askLimiter } from '../middleware/rateLimiter.ts';
import { validateBody } from '../middleware/validate.ts';

const AskSchema = z.object({
  question: z.string().trim().min(2, 'Please enter a question.').max(300),
});

export const askRoutes = Router();

askRoutes.post('/:id/ask', askLimiter, validateBody(AskSchema), askController.ask);
