import type { NextFunction, Request, Response } from 'express';
import { askMatchService } from '../services/askMatchService.ts';
import { BadRequestError } from '../utils/errors.ts';

function validateMatchIdParam(raw: unknown): string {
  const matchId = typeof raw === 'string' ? raw.trim() : '';
  if (!matchId || matchId.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(matchId)) {
    throw new BadRequestError('Invalid match ID.');
  }
  return matchId;
}

export const askController = {
  async ask(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const matchId = validateMatchIdParam(req.params.id);
      const response = await askMatchService.answerQuestion(matchId, req.body.question);
      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  },
};
