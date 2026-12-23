import { withTransaction } from '../config/database.ts';
import { publishCommittedDelivery } from '../realtime/broadcaster.ts';
import { ballRepository } from '../repositories/ballRepository.ts';
import { matchRepository } from '../repositories/matchRepository.ts';
import { buildScoreboardSnapshot, planNextDelivery } from './cricketSimulator.ts';
import type {
  BallEvent,
  MatchDetailResponse,
  MatchSummary,
  SimulateBallRequest,
  SimulateBallResponse,
} from '../../../src/types/contract.ts';
import { ConflictError, NotFoundError, isPgUniqueViolation } from '../utils/errors.ts';

export const matchService = {
  async listMatches(): Promise<MatchSummary[]> {
    return matchRepository.listAll();
  },

  async requireMatch(matchId: string): Promise<MatchSummary> {
    const match = await matchRepository.findById(matchId);
    if (!match) {
      throw new NotFoundError(`Match "${matchId}" was not found.`);
    }
    return match;
  },

  async getMatchDetail(matchId: string): Promise<MatchDetailResponse> {
    const match = await this.requireMatch(matchId);
    const balls = await ballRepository.listAllForMatch(matchId);
    const scoreboard = buildScoreboardSnapshot(match, balls);
    return { match, scoreboard };
  },

  async getBallsSince(matchId: string, sinceSeq: number, limit = 1000): Promise<BallEvent[]> {
    await this.requireMatch(matchId);
    return ballRepository.listSince(matchId, sinceSeq, limit);
  },

  /**
   * Simulate and persist a single delivery atomically inside a PostgreSQL transaction.
   * Serializes concurrent calls using `SELECT ... FOR UPDATE` on the match row and
   * broadcasts to WebSocket subscribers ONLY after the transaction commits.
   */
  async simulateNextBall(
    matchId: string,
    options: SimulateBallRequest = {},
    rng: () => number = Math.random
  ): Promise<SimulateBallResponse> {
    let committed: SimulateBallResponse;
    try {
      committed = await withTransaction(async (client) => {
        const lockedMatch = await matchRepository.findByIdForUpdate(client, matchId);
        if (!lockedMatch) {
          throw new NotFoundError(`Match "${matchId}" was not found.`);
        }

        const existingBalls = await ballRepository.listAllForMatchWithClient(client, matchId);
        const nextSeq = await ballRepository.getNextSeq(client, matchId);

        const plan = planNextDelivery(lockedMatch, existingBalls, nextSeq, options, rng);
        const insertedBall = await ballRepository.insertWithClient(client, plan.ball);
        const updatedMatch = await matchRepository.updateState(
          client,
          matchId,
          plan.matchPatch,
          insertedBall.seq
        );

        const allBallsAfter = [...existingBalls, insertedBall];
        const scoreboard = buildScoreboardSnapshot(updatedMatch, allBallsAfter);

        return {
          ball: insertedBall,
          match: updatedMatch,
          scoreboard,
        };
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictError('Concurrent delivery conflict. Please retry simulation.');
      }
      throw err;
    }

    // Strictly AFTER PostgreSQL COMMIT: broadcast persisted delivery to WebSocket hub
    publishCommittedDelivery(committed.ball, committed.match, committed.scoreboard);
    return committed;
  },
};
