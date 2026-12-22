import type { NextFunction, Request, Response } from 'express';
import { predictionService } from '../services/predictionService.ts';
import { UnauthorizedError } from '../utils/errors.ts';

export const predictionController = {
  async create(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        next(new UnauthorizedError());
        return;
      }
      const matchId = String(req.params.id);
      const prediction = await predictionService.createPrediction({
        userId: req.user.id,
        matchId,
        innings: req.body.innings,
        over: req.body.over,
        bucket: req.body.bucket,
      });
      res.status(201).json({ prediction });
    } catch (err) {
      next(err);
    }
  },

  async leaderboard(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const matchId = String(req.params.id);
      const leaderboard = await predictionService.getLeaderboard(matchId);
      res.status(200).json({ leaderboard });
    } catch (err) {
      next(err);
    }
  },
};
