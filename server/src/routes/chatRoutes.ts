import { Router } from 'express';
import { z } from 'zod';
import { chatController } from '../controllers/chatController.ts';
import { authenticate } from '../middleware/authenticate.ts';
import { validateBody, validateQuery } from '../middleware/validate.ts';
import { MAX_CHAT_MESSAGE_LENGTH } from '../services/chatService.ts';

const ChatSchema = z.object({
  text: z
    .string({ message: 'Message text is required.' })
    .trim()
    .min(1, 'Message cannot be empty.')
    .max(MAX_CHAT_MESSAGE_LENGTH, `Keep messages under ${MAX_CHAT_MESSAGE_LENGTH} characters.`),
});

const ChatHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z
    .string()
    .datetime({ offset: true, message: 'Cursor "before" must be a valid ISO timestamp.' })
    .optional(),
  beforeId: z.string().uuid('Cursor "beforeId" must be a valid UUID.').optional(),
});

export const chatRoutes = Router();

chatRoutes.get('/:id/chat', validateQuery(ChatHistoryQuerySchema), chatController.list);
chatRoutes.post('/:id/chat', authenticate, validateBody(ChatSchema), chatController.send);
