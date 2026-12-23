import { classifyBucket, scorePredictionBucket } from '../../../src/domain/cricket.ts';
import type {
  BallEvent,
  MatchSummary,
  PredictionBucket,
  PredictionWindow,
} from '../../../src/types/contract.ts';
import { BadRequestError, ConflictError } from '../utils/errors.ts';

export { classifyBucket, scorePredictionBucket };

/**
 * Derive authoritative server-side prediction window & locked overs directly
 * from persisted match state and ball events.
 *
 * Rules:
 * - Wides and no-balls do NOT increment legal ball count.
 * - Any delivery (legal OR illegal extra) in an over marks that over as started & LOCKED.
 * - Predictions are allowed strictly before the first delivery of the target over.
 */
export function derivePredictionWindow(
  match: MatchSummary,
  balls: BallEvent[]
): PredictionWindow {
  const currentInnings: 1 | 2 = match.currentInnings;
  const inningsBalls = balls.filter((b) => b.matchId === match.id && b.innings === currentInnings);

  const startedOversSet = new Set<number>();
  let legalBalls = 0;

  for (const ball of inningsBalls) {
    // 0-indexed over -> 1-indexed over number; even a wide/no-ball starts & locks the over
    startedOversSet.add(ball.over + 1);
    if (ball.isLegal) {
      legalBalls += 1;
    }
  }

  const maxLegalBalls = match.totalOvers * 6;
  const ballsInCurrentOver = legalBalls % 6;
  const rawCurrentOver = Math.floor(legalBalls / 6) + 1;
  const currentOver = Math.min(match.totalOvers, rawCurrentOver);
  const lockedOvers = Array.from(startedOversSet).sort((a, b) => a - b);

  if (match.status === 'completed' || legalBalls >= maxLegalBalls) {
    return {
      matchId: match.id,
      matchStatus: match.status,
      currentInnings,
      currentOver,
      ballsInCurrentOver,
      nextOpenOver: null,
      lockedOvers,
      isOpen: false,
    };
  }

  let nextOpenOver: number | null = null;
  for (let over = 1; over <= match.totalOvers; over += 1) {
    if (!startedOversSet.has(over)) {
      nextOpenOver = over;
      break;
    }
  }

  return {
    matchId: match.id,
    matchStatus: match.status,
    currentInnings,
    currentOver,
    ballsInCurrentOver,
    nextOpenOver,
    lockedOvers,
    isOpen: nextOpenOver !== null,
  };
}

/**
 * Strictly validate that a prediction targets a valid, not-yet-started over
 * in the active innings. Throws HTTP 400 or 409 errors on any violation.
 */
export function validatePredictionTarget(
  match: MatchSummary,
  balls: BallEvent[],
  targetInnings: 1 | 2,
  targetOver: number
): void {
  if (match.status === 'completed') {
    throw new ConflictError(`Match "${match.id}" is already completed. Predictions are closed.`);
  }

  if (targetInnings < 1 || targetInnings > match.inningsCount) {
    throw new BadRequestError(`Innings ${targetInnings} is not valid for this match.`);
  }

  if (targetOver < 1 || targetOver > match.totalOvers) {
    throw new BadRequestError(
      `Over ${targetOver} is out of range. Valid overs are 1 to ${match.totalOvers}.`
    );
  }

  if (targetInnings < match.currentInnings) {
    throw new ConflictError(`Innings ${targetInnings} has already ended and predictions are locked.`);
  }

  if (targetInnings > match.currentInnings) {
    throw new BadRequestError(`Innings ${targetInnings} has not started yet.`);
  }

  const inningsBalls = balls.filter((b) => b.matchId === match.id && b.innings === targetInnings);
  const legalBalls = inningsBalls.filter((b) => b.isLegal).length;
  const wickets = inningsBalls.filter((b) => b.isWicket).length;

  if (legalBalls >= match.totalOvers * 6 || wickets >= 10) {
    throw new ConflictError(`Innings ${targetInnings} is already complete. Predictions are locked.`);
  }

  const targetOverIndex = targetOver - 1;
  const overHasStarted = inningsBalls.some((b) => b.over === targetOverIndex);
  if (overHasStarted) {
    throw new ConflictError(
      `Over ${targetOver} in innings ${targetInnings} has already started and is locked.`
    );
  }
}

export interface OverLifecycleCheck {
  lockedOver: { innings: 1 | 2; over: number } | null;
  completedOver: {
    innings: 1 | 2;
    over: number;
    actualRuns: number;
    actualBucket: PredictionBucket;
  } | null;
}

/**
 * Inspect a newly persisted delivery against the full match ball history to detect:
 * 1. Whether this delivery just STARTED (and thus locked) its over.
 * 2. Whether this delivery just COMPLETED its over (strictly 6 legal balls; wides/no-balls excluded).
 */
export function evaluateOverLifecycleAfterBall(
  insertedBall: BallEvent,
  allBallsAfter: BallEvent[]
): OverLifecycleCheck {
  const overBalls = allBallsAfter.filter(
    (b) =>
      b.matchId === insertedBall.matchId &&
      b.innings === insertedBall.innings &&
      b.over === insertedBall.over
  );
  const overNumber = insertedBall.over + 1;
  const legalBallsInOver = overBalls.filter((b) => b.isLegal).length;

  const lockedOver =
    overBalls.length === 1
      ? { innings: insertedBall.innings, over: overNumber }
      : null;

  let completedOver: OverLifecycleCheck['completedOver'] = null;
  if (insertedBall.isLegal && legalBallsInOver === 6) {
    // Include ALL runs credited to the batting team (bat runs + wides + no-balls + byes + leg byes)
    const actualRuns = overBalls.reduce((sum, b) => sum + b.totalRuns, 0);
    completedOver = {
      innings: insertedBall.innings,
      over: overNumber,
      actualRuns,
      actualBucket: classifyBucket(actualRuns),
    };
  }

  return { lockedOver, completedOver };
}
