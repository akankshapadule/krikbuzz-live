import type { NextFunction, Request, Response } from 'express';
import type { SimulateBallRequest } from '../../../src/types/contract.ts';
import { matchService } from '../services/matchService.ts';

export const matchController = {
  async list(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const matches = await matchService.listMatches();
      res.status(200).json({ matches });
    } catch (err) {
      next(err);
    }
  },

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const matchId = String(req.params.id);
      const detail = await matchService.getMatchDetail(matchId);
      res.status(200).json(detail);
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

  async simulate(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const matchId = String(req.params.id);
      const body = (req.body ?? {}) as SimulateBallRequest;
      const result = await matchService.simulateNextBall(matchId, body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  },
};
