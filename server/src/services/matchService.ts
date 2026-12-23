import { withTransaction } from '../config/database.ts';
import { publishCommittedDelivery, publishCommittedReset } from '../realtime/broadcaster.ts';
import { ballRepository } from '../repositories/ballRepository.ts';
import { matchRepository } from '../repositories/matchRepository.ts';
import { buildScoreboardSnapshot, planNextDelivery } from './cricketSimulator.ts';
import type {
  BallEvent,
  MatchDetailResponse,
  MatchSummary,
  ScoreboardSnapshot,
  SimulateBallRequest,
  SimulateBallResponse,
} from '../../../src/types/contract.ts';
import { ConflictError, NotFoundError, isPgUniqueViolation } from '../utils/errors.ts';

export type AutoTickResult =
  | { action: 'simulated'; ball: BallEvent; match: MatchSummary; scoreboard: ScoreboardSnapshot }
  | { action: 'reset'; match: MatchSummary; scoreboard: ScoreboardSnapshot }
  | { action: 'skipped_locked' | 'skipped_recent' | 'skipped_missing' | 'skipped_completed' };

export interface AutoTickOptions {
  minIntervalMs?: number;
  loopOnComplete?: boolean;
  now?: () => number;
  rng?: () => number;
}

/** Deterministic signed 32-bit FNV-1a hash for PostgreSQL pg_try_advisory_xact_lock. */
export function computeSimulatorLockKey(matchId: string): number {
  const input = `krikbuzz:auto-sim:${matchId}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash | 0;
}

function resolveInitialTeams(match: MatchSummary): {
  battingTeamCode: string;
  bowlingTeamCode: string;
} {
  const tossLower = (match.toss ?? '').toLowerCase();
  const teamA = match.teams[0];
  const teamB = match.teams[1];
  const mentionsA = tossLower.includes(teamA.name.toLowerCase()) || tossLower.includes(teamA.code.toLowerCase());
  const mentionsB = tossLower.includes(teamB.name.toLowerCase()) || tossLower.includes(teamB.code.toLowerCase());
  if (mentionsA && !mentionsB) {
    return { battingTeamCode: teamA.code, bowlingTeamCode: teamB.code };
  }
  if (mentionsB && !mentionsA) {
    return { battingTeamCode: teamB.code, bowlingTeamCode: teamA.code };
  }
  return { battingTeamCode: teamA.code, bowlingTeamCode: teamB.code };
}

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

  /**
   * Multi-instance-safe tick for the continuous automatic demo match simulator.
   *
   * Safety guarantees:
   * 1. Acquires a transaction-scoped PostgreSQL advisory lock (`pg_try_advisory_xact_lock`)
   *    plus a `FOR UPDATE` row lock on `matches` — compatible with both Supabase Session Pooler
   *    and Transaction Pooler.
   * 2. Checks the latest persisted ball timestamp to avoid double-ticking across instances.
   * 3. Reuses the exact `planNextDelivery` and `buildScoreboardSnapshot` domain logic.
   * 4. When `loopOnComplete` is true and the match completes, atomically resets only this
   *    match's `balls` and state (preventing unbounded Supabase table growth) and broadcasts
   *    a `match_reset` event strictly after COMMIT.
   * 5. Never broadcasts anything if the transaction rolls back or fails.
   */
  async simulateAutoTick(
    matchId: string,
    options: AutoTickOptions = {}
  ): Promise<AutoTickResult> {
    const minIntervalMs = options.minIntervalMs ?? 0;
    const loopOnComplete = options.loopOnComplete ?? true;
    const nowMs = (options.now ?? Date.now)();
    const rng = options.rng ?? Math.random;
    const lockKey = computeSimulatorLockKey(matchId);

    const committed: AutoTickResult = await withTransaction(async (client) => {
      const acquired = await matchRepository.tryAcquireSimulatorLock(client, lockKey);
      if (!acquired) {
        return { action: 'skipped_locked' };
      }

      const lockedMatch = await matchRepository.findByIdForUpdate(client, matchId);
      if (!lockedMatch) {
        return { action: 'skipped_missing' };
      }

      if (minIntervalMs > 0) {
        const latestAt = await ballRepository.getLatestBallTimestampWithClient(client, matchId);
        if (latestAt && nowMs - latestAt.getTime() < minIntervalMs) {
          return { action: 'skipped_recent' };
        }
      }

      if (lockedMatch.status === 'completed') {
        if (!loopOnComplete) {
          return { action: 'skipped_completed' };
        }
        const initialTeams = resolveInitialTeams(lockedMatch);
        await ballRepository.deleteAllForMatchWithClient(client, matchId);
        const resetMatch = await matchRepository.updateState(
          client,
          matchId,
          {
            status: 'live',
            currentInnings: 1,
            battingTeamCode: initialTeams.battingTeamCode,
            bowlingTeamCode: initialTeams.bowlingTeamCode,
            targetScore: null,
            resultText: null,
          },
          0
        );
        const resetScoreboard = buildScoreboardSnapshot(resetMatch, []);
        return {
          action: 'reset',
          match: resetMatch,
          scoreboard: resetScoreboard,
        };
      }

      const existingBalls = await ballRepository.listAllForMatchWithClient(client, matchId);
      const nextSeq = await ballRepository.getNextSeq(client, matchId);

      const plan = planNextDelivery(lockedMatch, existingBalls, nextSeq, { outcome: 'auto' }, rng);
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
        action: 'simulated',
        ball: insertedBall,
        match: updatedMatch,
        scoreboard,
      };
    });

    // Strictly AFTER PostgreSQL COMMIT: broadcast to WebSocket subscribers
    if (committed.action === 'simulated') {
      publishCommittedDelivery(committed.ball, committed.match, committed.scoreboard);
    } else if (committed.action === 'reset') {
      publishCommittedReset(committed.match, committed.scoreboard);
    }

    return committed;
  },
};
