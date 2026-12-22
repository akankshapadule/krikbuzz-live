import type { NextFunction, Request, Response } from 'express';
import { chatService } from '../services/chatService.ts';
import { UnauthorizedError } from '../utils/errors.ts';

export const chatController = {
  async send(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        next(new UnauthorizedError());
        return;
      }
      const matchId = String(req.params.id);
      const message = await chatService.postMessage({
        userId: req.user.id,
        matchId,
        text: req.body.text,
      });
      res.status(201).json({ message });
    } catch (err) {
      next(err);
    }
  },
};
