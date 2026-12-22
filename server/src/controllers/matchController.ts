import type { NextFunction, Request, Response } from 'express';
import { matchService } from '../services/matchService.ts';
import { NotImplementedError } from '../utils/errors.ts';

export const matchController = {
  async list(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const matches = await matchService.listMatches();
      res.status(200).json({ matches });
    } catch (err) {
      next(err);
    }
  },

  async getBalls(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const matchId = String(req.params.id);
      const since = Number(req.query.since ?? 0);
      const limit = Number(req.query.limit ?? 1000);
      const balls = await matchService.getBallsSince(matchId, since, limit);
      res.status(200).json({ balls });
    } catch (err) {
      next(err);
    }
  },

  async simulate(req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const matchId = String(req.params.id);
      await matchService.requireMatch(matchId);
      // Admin role already verified by authenticate + authorize('admin')
      // Phase 3 will attach the always-running simulator and WebSocket broadcaster here.
      next(
        new NotImplementedError(
          'Admin access verified. The match simulator and live delivery publishing are scheduled for Phase 3.'
        )
      );
    } catch (err) {
      next(err);
    }
  },
};
