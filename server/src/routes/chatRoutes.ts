import { Router } from 'express';
import { z } from 'zod';
import { chatController } from '../controllers/chatController.ts';
import { authenticate } from '../middleware/authenticate.ts';
import { chatLimiter } from '../middleware/rateLimiter.ts';
import { validateBody } from '../middleware/validate.ts';

const ChatSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty.').max(280, 'Keep messages under 280 characters.'),
});

export const chatRoutes = Router();

chatRoutes.post('/:id/chat', authenticate, chatLimiter, validateBody(ChatSchema), chatController.send);
