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
  clientMessageId: z
    .string()
    .trim()
    .min(8, 'clientMessageId must be at least 8 characters.')
    .max(64, 'clientMessageId must be at most 64 characters.')
    .regex(/^[a-zA-Z0-9_-]+$/, 'clientMessageId contains invalid characters.')
    .optional(),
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
