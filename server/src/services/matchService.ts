import { ballRepository } from '../repositories/ballRepository.ts';
import { matchRepository } from '../repositories/matchRepository.ts';
import type { BallEvent, MatchSummary } from '../../../src/types/contract.ts';
import { NotFoundError } from '../utils/errors.ts';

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

  async getBallsSince(matchId: string, sinceSeq: number, limit = 1000): Promise<BallEvent[]> {
    await this.requireMatch(matchId);
    return ballRepository.listSince(matchId, sinceSeq, limit);
  },
};
