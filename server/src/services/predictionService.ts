import { predictionRepository } from '../repositories/predictionRepository.ts';
import type {
  LeaderboardEntry,
  PredictionBucket,
  PredictionRecord,
} from '../../../src/types/contract.ts';
import { ConflictError, isPgUniqueViolation } from '../utils/errors.ts';
import { matchService } from './matchService.ts';

export const predictionService = {
  async createPrediction(input: {
    userId: string;
    matchId: string;
    innings: 1 | 2;
    over: number;
    bucket: PredictionBucket;
  }): Promise<PredictionRecord> {
    await matchService.requireMatch(input.matchId);
    try {
      return await predictionRepository.create(input);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictError(
          `A prediction has already been submitted for innings ${input.innings}, over ${input.over}.`
        );
      }
      throw err;
    }
  },

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    await matchService.requireMatch(matchId);
    return predictionRepository.getLeaderboard(matchId);
  },
};
