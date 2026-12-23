import { withTransaction } from '../config/database.ts';
import { publishPredictionSubmitted } from '../realtime/broadcaster.ts';
import { ballRepository } from '../repositories/ballRepository.ts';
import { matchRepository } from '../repositories/matchRepository.ts';
import { predictionRepository } from '../repositories/predictionRepository.ts';
import type {
  LeaderboardEntry,
  PredictionBucket,
  PredictionRecord,
  PredictionWindow,
} from '../../../src/types/contract.ts';
import { ConflictError, NotFoundError, isPgUniqueViolation } from '../utils/errors.ts';
import { matchService } from './matchService.ts';
import { derivePredictionWindow, validatePredictionTarget } from './predictionEngine.ts';

export const predictionService = {
  /**
   * Race-safe prediction creation:
   * Locks the match row (`SELECT ... FOR UPDATE`) inside the same transaction as validation
   * and insertion so simultaneous simulator deliveries cannot bypass over locking, and the
   * database unique constraint prevents concurrent duplicate entries for the same fan/over.
   */
  async createPrediction(input: {
    userId: string;
    matchId: string;
    innings: 1 | 2;
    over: number;
    bucket: PredictionBucket;
  }): Promise<{ prediction: PredictionRecord; window: PredictionWindow }> {
    let committed: { prediction: PredictionRecord; window: PredictionWindow };
    try {
      committed = await withTransaction(async (client) => {
        const lockedMatch = await matchRepository.findByIdForUpdate(client, input.matchId);
        if (!lockedMatch) {
          throw new NotFoundError(`Match "${input.matchId}" was not found.`);
        }

        const balls = await ballRepository.listAllForMatchWithClient(client, input.matchId);
        validatePredictionTarget(lockedMatch, balls, input.innings, input.over);

        const prediction = await predictionRepository.createWithClient(client, {
          userId: input.userId,
          matchId: input.matchId,
          innings: input.innings,
          over: input.over,
          bucket: input.bucket,
        });

        const window = derivePredictionWindow(lockedMatch, balls);
        return { prediction, window };
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictError(
          `A prediction has already been submitted for innings ${input.innings}, over ${input.over}.`
        );
      }
      throw err;
    }

    // Broadcast strictly AFTER PostgreSQL COMMIT (never leak private user pick choice/email)
    publishPredictionSubmitted(input.matchId, input.innings, input.over);
    return committed;
  },

  async listUserPredictions(
    matchId: string,
    userId: string
  ): Promise<{ predictions: PredictionRecord[]; window: PredictionWindow }> {
    const match = await matchService.requireMatch(matchId);
    const [balls, rawPredictions] = await Promise.all([
      ballRepository.listAllForMatch(matchId),
      predictionRepository.listByMatchAndUser(matchId, userId),
    ]);
    const window = derivePredictionWindow(match, balls);

    // Derive 'locked' status dynamically for unscored predictions whose target over has started
    const predictions = rawPredictions.map((pred) => {
      if (pred.status === 'scored') return pred;
      const started = balls.some(
        (b) => b.innings === pred.innings && b.over === pred.over - 1
      );
      return started ? { ...pred, status: 'locked' as const } : pred;
    });

    return { predictions, window };
  },

  async getLeaderboard(
    matchId: string,
    limit = 50,
    offset = 0
  ): Promise<LeaderboardEntry[]> {
    await matchService.requireMatch(matchId);
    return predictionRepository.getLeaderboard(matchId, limit, offset);
  },
};
