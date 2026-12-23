import type { PoolClient } from 'pg';
import { withTransaction } from '../config/database.ts';
import {
  publishCommittedDelivery,
  publishCommittedReset,
  publishLeaderboardUpdated,
  publishPredictionLocked,
  publishPredictionScored,
  type PredictionScoredEvent,
} from '../realtime/broadcaster.ts';
import { ballRepository } from '../repositories/ballRepository.ts';
import { commentaryRepository } from '../repositories/commentaryRepository.ts';
import { matchRepository } from '../repositories/matchRepository.ts';
import { predictionRepository } from '../repositories/predictionRepository.ts';
import { commentaryService } from './commentaryService.ts';
import { geminiQuota } from './geminiQuota.ts';
import { buildScoreboardSnapshot, planNextDelivery } from './cricketSimulator.ts';
import { evaluateOverLifecycleAfterBall } from './predictionEngine.ts';
import type {
  BallEvent,
  LeaderboardEntry,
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

interface PredictionPostCommitEvents {
  lockedOver: { matchId: string; innings: 1 | 2; over: number } | null;
  scoredEvent: PredictionScoredEvent | null;
  leaderboard: LeaderboardEntry[] | null;
}

async function processOverPredictionsInTx(
  client: PoolClient,
  insertedBall: BallEvent,
  allBallsAfter: BallEvent[]
): Promise<PredictionPostCommitEvents> {
  const lifecycle = evaluateOverLifecycleAfterBall(insertedBall, allBallsAfter);
  const lockedOver = lifecycle.lockedOver
    ? {
        matchId: insertedBall.matchId,
        innings: lifecycle.lockedOver.innings,
        over: lifecycle.lockedOver.over,
      }
    : null;

  let scoredEvent: PredictionScoredEvent | null = null;
  let leaderboard: LeaderboardEntry[] | null = null;

  if (lifecycle.completedOver && typeof predictionRepository.scoreOverWithClient === 'function') {
    const scoredRows = await predictionRepository.scoreOverWithClient(
      client,
      insertedBall.matchId,
      lifecycle.completedOver.innings,
      lifecycle.completedOver.over,
      lifecycle.completedOver.actualRuns,
      lifecycle.completedOver.actualBucket
    );
    if (scoredRows.length > 0) {
      scoredEvent = {
        matchId: insertedBall.matchId,
        innings: lifecycle.completedOver.innings,
        over: lifecycle.completedOver.over,
        actualRuns: lifecycle.completedOver.actualRuns,
        actualBucket: lifecycle.completedOver.actualBucket,
        scoredCount: scoredRows.length,
      };
      if (typeof predictionRepository.getLeaderboardWithClient === 'function') {
        leaderboard = await predictionRepository.getLeaderboardWithClient(
          client,
          insertedBall.matchId
        );
      }
    }
  }

  return { lockedOver, scoredEvent, leaderboard };
}

function emitPostCommitPredictionEvents(events: PredictionPostCommitEvents): void {
  if (events.lockedOver) {
    publishPredictionLocked(
      events.lockedOver.matchId,
      events.lockedOver.innings,
      events.lockedOver.over
    );
  }
  if (events.scoredEvent) {
    publishPredictionScored(events.scoredEvent);
  }
  if (events.leaderboard && events.scoredEvent) {
    publishLeaderboardUpdated(events.scoredEvent.matchId, events.leaderboard);
  }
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
   * Serializes concurrent calls using `SELECT ... FOR UPDATE` on the match row,
   * scores completed overs atomically inside the same transaction, and broadcasts
   * to WebSocket subscribers ONLY after the transaction commits.
   */
  async simulateNextBall(
    matchId: string,
    options: SimulateBallRequest = {},
    rng: () => number = Math.random
  ): Promise<SimulateBallResponse> {
    let committed: {
      response: SimulateBallResponse;
      predictionEvents: PredictionPostCommitEvents;
    };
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
        const predictionEvents = await processOverPredictionsInTx(
          client,
          insertedBall,
          allBallsAfter
        );

        return {
          response: {
            ball: insertedBall,
            match: updatedMatch,
            scoreboard,
          },
          predictionEvents,
        };
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictError('Concurrent delivery conflict. Please retry simulation.');
      }
      throw err;
    }

    // Strictly AFTER PostgreSQL COMMIT: broadcast persisted delivery & prediction updates
    publishCommittedDelivery(
      committed.response.ball,
      committed.response.match,
      committed.response.scoreboard
    );
    emitPostCommitPredictionEvents(committed.predictionEvents);
    try {
      commentaryService.scheduleForBall(
        committed.response.ball,
        committed.response.match,
        committed.response.scoreboard
      );
    } catch (schedErr) {
      console.error(
        `[commentary] Failed to schedule commentary for ${committed.response.ball.matchId}#${committed.response.ball.seq}:`,
        schedErr instanceof Error ? schedErr.message : 'Unknown error'
      );
    }
    return committed.response;
  },

  /**
   * Multi-instance-safe tick for the continuous automatic demo match simulator.
   *
   * Safety guarantees:
   * 1. Acquires a transaction-scoped PostgreSQL advisory lock (`pg_try_advisory_xact_lock`)
   *    plus a `FOR UPDATE` row lock on `matches` — compatible with both Supabase Session Pooler
   *    and Transaction Pooler.
   * 2. Checks the latest persisted ball timestamp to avoid double-ticking across instances.
   * 3. Reuses the exact `planNextDelivery`, `buildScoreboardSnapshot`, and over prediction
   *    scoring logic atomically inside the same transaction.
   * 4. When `loopOnComplete` is true and the match completes, atomically resets only this
   *    match's `balls` and state — prediction history is NEVER deleted — and broadcasts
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

    const committed = await withTransaction(
      async (
        client
      ): Promise<{ result: AutoTickResult; predictionEvents: PredictionPostCommitEvents | null }> => {
        const acquired = await matchRepository.tryAcquireSimulatorLock(client, lockKey);
        if (!acquired) {
          return { result: { action: 'skipped_locked' }, predictionEvents: null };
        }

        const lockedMatch = await matchRepository.findByIdForUpdate(client, matchId);
        if (!lockedMatch) {
          return { result: { action: 'skipped_missing' }, predictionEvents: null };
        }

        if (minIntervalMs > 0) {
          const latestAt = await ballRepository.getLatestBallTimestampWithClient(client, matchId);
          if (latestAt && nowMs - latestAt.getTime() < minIntervalMs) {
            return { result: { action: 'skipped_recent' }, predictionEvents: null };
          }
        }

        if (lockedMatch.status === 'completed') {
          if (!loopOnComplete) {
            return { result: { action: 'skipped_completed' }, predictionEvents: null };
          }
          const initialTeams = resolveInitialTeams(lockedMatch);
          // Only delete balls & commentary for this match; prediction history is preserved permanently
          await ballRepository.deleteAllForMatchWithClient(client, matchId);
          if (typeof commentaryRepository.deleteAllForMatchWithClient === 'function') {
            await commentaryRepository.deleteAllForMatchWithClient(client, matchId);
          }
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
            result: {
              action: 'reset',
              match: resetMatch,
              scoreboard: resetScoreboard,
            },
            predictionEvents: null,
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
        const predictionEvents = await processOverPredictionsInTx(
          client,
          insertedBall,
          allBallsAfter
        );

        return {
          result: {
            action: 'simulated',
            ball: insertedBall,
            match: updatedMatch,
            scoreboard,
          },
          predictionEvents,
        };
      }
    );

    // Strictly AFTER PostgreSQL COMMIT: broadcast to WebSocket subscribers
    if (committed.result.action === 'simulated') {
      publishCommittedDelivery(
        committed.result.ball,
        committed.result.match,
        committed.result.scoreboard
      );
      if (committed.predictionEvents) {
        emitPostCommitPredictionEvents(committed.predictionEvents);
      }
      try {
        commentaryService.scheduleForBall(
          committed.result.ball,
          committed.result.match,
          committed.result.scoreboard
        );
      } catch (schedErr) {
        console.error(
          `[commentary] Failed to schedule commentary for ${committed.result.ball.matchId}#${committed.result.ball.seq}:`,
          schedErr instanceof Error ? schedErr.message : 'Unknown error'
        );
      }
    } else if (committed.result.action === 'reset') {
      geminiQuota.resetMatchCommentaryBudget(committed.result.match.id);
      publishCommittedReset(committed.result.match, committed.result.scoreboard);
    }

    return committed.result;
  },
};
