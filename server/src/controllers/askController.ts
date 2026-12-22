import type { NextFunction, Request, Response } from 'express';
import { askMatchService } from '../services/askMatchService.ts';

export const askController = {
  async ask(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const matchId = String(req.params.id);
      const response = await askMatchService.answerQuestion(matchId, req.body.question);
      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  },
};
