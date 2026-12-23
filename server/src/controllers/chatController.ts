import type { NextFunction, Request, Response } from 'express';
import { chatService } from '../services/chatService.ts';
import { BadRequestError, UnauthorizedError } from '../utils/errors.ts';

function validateMatchIdParam(raw: unknown): string {
  const matchId = typeof raw === 'string' ? raw.trim() : '';
  if (!matchId || matchId.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(matchId)) {
    throw new BadRequestError('Invalid match ID.');
  }
  return matchId;
}

export const chatController = {
  async send(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        next(new UnauthorizedError());
        return;
      }
      const matchId = validateMatchIdParam(req.params.id);
      const result = await chatService.postMessage({
        userId: req.user.id,
        matchId,
        text: req.body.text,
      });

      if (result.rateLimit) {
        res.setHeader('X-RateLimit-Limit', String(result.rateLimit.limit));
        res.setHeader('X-RateLimit-Remaining', String(result.rateLimit.remaining));
      }

      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  },

  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const matchId = validateMatchIdParam(req.params.id);
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
      const before = typeof req.query.before === 'string' ? req.query.before : undefined;
      const beforeId = typeof req.query.beforeId === 'string' ? req.query.beforeId : undefined;

      const history = await chatService.listMessages(matchId, { limit, before, beforeId });
      res.status(200).json(history);
    } catch (err) {
      next(err);
    }
  },
};
