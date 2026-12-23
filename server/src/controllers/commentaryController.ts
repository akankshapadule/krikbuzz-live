import type { NextFunction, Request, Response } from 'express';
import { commentaryService } from '../services/commentaryService.ts';
import { matchService } from '../services/matchService.ts';
import { BadRequestError } from '../utils/errors.ts';

function validateMatchIdParam(raw: unknown): string {
  const matchId = typeof raw === 'string' ? raw.trim() : '';
  if (!matchId || matchId.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(matchId)) {
    throw new BadRequestError('Invalid match ID.');
  }
  return matchId;
}

export const commentaryController = {
  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const matchId = validateMatchIdParam(req.params.id);
      await matchService.requireMatch(matchId);

      const rawSince = req.query.since;
      const hasSince = rawSince !== undefined && String(rawSince).trim() !== '';
      const limit = Number(req.query.limit ?? (hasSince ? 100 : 30));

      const response = hasSince
        ? await commentaryService.getCommentarySince(matchId, Number(rawSince), limit)
        : await commentaryService.getRecentCommentary(matchId, limit);

      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  },
};
