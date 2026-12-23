import { formatOvers } from '../../../src/domain/cricket.ts';
import type {
  BallEvent,
  ExtraType,
  ExtrasBreakdown,
  MatchStatus,
  MatchSummary,
  ScoreboardSnapshot,
  SimulateBallRequest,
} from '../../../src/types/contract.ts';
import { ConflictError } from '../utils/errors.ts';

export interface SquadRoster {
  batters: string[];
  bowlers: string[];
  fielders: string[];
}

const TEAM_SQUADS: Record<string, SquadRoster> = {
  IND: {
    batters: [
      'R. Sharma',
      'Y. Jaiswal',
      'V. Kohli',
      'S. Yadav',
      'R. Pant',
      'H. Pandya',
      'R. Jadeja',
      'A. Patel',
      'K. Yadav',
      'J. Bumrah',
      'A. Singh',
    ],
    bowlers: ['J. Bumrah', 'A. Singh', 'H. Pandya', 'K. Yadav', 'A. Patel'],
    fielders: ['V. Kohli', 'R. Jadeja', 'S. Yadav', 'H. Pandya', 'Y. Jaiswal'],
  },
  AUS: {
    batters: [
      'T. Head',
      'M. Marsh',
      'S. Smith',
      'G. Maxwell',
      'J. Inglis',
      'M. Stoinis',
      'T. David',
      'P. Cummins',
      'M. Starc',
      'A. Zampa',
      'J. Hazlewood',
    ],
    bowlers: ['M. Starc', 'J. Hazlewood', 'P. Cummins', 'A. Zampa', 'M. Stoinis'],
    fielders: ['G. Maxwell', 'M. Marsh', 'T. David', 'S. Smith', 'T. Head'],
  },
  ENG: {
    batters: [
      'P. Salt',
      'J. Buttler',
      'W. Jacks',
      'J. Root',
      'H. Brook',
      'L. Livingstone',
      'S. Curran',
      'C. Woakes',
      'J. Archer',
      'A. Rashid',
      'M. Wood',
    ],
    bowlers: ['J. Archer', 'M. Wood', 'C. Woakes', 'A. Rashid', 'S. Curran'],
    fielders: ['H. Brook', 'P. Salt', 'S. Curran', 'W. Jacks', 'L. Livingstone'],
  },
  RSA: {
    batters: [
      'Q. de Kock',
      'R. Hendricks',
      'A. Markram',
      'H. Klaasen',
      'D. Miller',
      'T. Stubbs',
      'M. Jansen',
      'K. Maharaj',
      'K. Rabada',
      'A. Nortje',
      'T. Shamsi',
    ],
    bowlers: ['K. Rabada', 'A. Nortje', 'M. Jansen', 'K. Maharaj', 'T. Shamsi'],
    fielders: ['D. Miller', 'A. Markram', 'T. Stubbs', 'M. Jansen', 'H. Klaasen'],
  },
  NZ: {
    batters: [
      'F. Allen',
      'D. Conway',
      'K. Williamson',
      'D. Mitchell',
      'G. Phillips',
      'M. Chapman',
      'M. Santner',
      'T. Southee',
      'M. Henry',
      'L. Ferguson',
      'T. Boult',
    ],
    bowlers: ['T. Boult', 'L. Ferguson', 'M. Henry', 'M. Santner', 'T. Southee'],
    fielders: ['G. Phillips', 'D. Mitchell', 'K. Williamson', 'M. Santner', 'F. Allen'],
  },
  PAK: {
    batters: [
      'M. Rizwan',
      'B. Azam',
      'F. Zaman',
      'S. Ayub',
      'I. Ahmed',
      'S. Khan',
      'I. Wasim',
      'S. Afridi',
      'N. Shah',
      'H. Rauf',
      'A. Ahmed',
    ],
    bowlers: ['S. Afridi', 'N. Shah', 'H. Rauf', 'S. Khan', 'I. Wasim'],
    fielders: ['S. Khan', 'B. Azam', 'F. Zaman', 'I. Ahmed', 'M. Rizwan'],
  },
};

function getSquad(teamCode: string): SquadRoster {
  const key = teamCode.toUpperCase();
  if (TEAM_SQUADS[key]) return TEAM_SQUADS[key];
  return {
    batters: Array.from({ length: 11 }, (_, i) => `${key} Batter ${i + 1}`),
    bowlers: Array.from({ length: 5 }, (_, i) => `${key} Bowler ${i + 1}`),
    fielders: Array.from({ length: 5 }, (_, i) => `${key} Fielder ${i + 1}`),
  };
}

export interface GeneratedBallInsert {
  matchId: string;
  seq: number;
  innings: 1 | 2;
  overNumber: number; // 0-indexed
  ballNumber: number; // 1–6 for legal balls; repeats current count on illegal balls
  battingTeam: string;
  bowlingTeam: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  runsBatter: number;
  runsExtras: number;
  totalRuns: number;
  extrasType: ExtraType | null;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: string | null;
  dismissedPlayer: string | null;
  fielder: string | null;
  commentary: string;
  commentarySource: 'fallback';
}

export interface MatchStatePatch {
  status: MatchStatus;
  currentInnings: 1 | 2;
  battingTeamCode: string;
  bowlingTeamCode: string;
  targetScore: number | null;
  resultText: string | null;
}

export interface SimulationPlan {
  ball: GeneratedBallInsert;
  matchPatch: MatchStatePatch;
}

interface DerivedCreaseState {
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  extras: ExtrasBreakdown;
  striker: string;
  nonStriker: string;
  bowler: string;
  overNumber: number;
  completedInOver: number;
}

function deriveCreaseState(
  inningsBalls: BallEvent[],
  battingTeam: string,
  bowlingTeam: string
): DerivedCreaseState {
  const battingSquad = getSquad(battingTeam);
  const bowlingSquad = getSquad(bowlingTeam);

  const extras: ExtrasBreakdown = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };
  let totalRuns = 0;
  let wickets = 0;
  let legalBalls = 0;

  let striker = battingSquad.batters[0];
  let nonStriker = battingSquad.batters[1];
  let nextBatterIdx = 2;
  const dismissed = new Set<string>();

  for (const ball of inningsBalls) {
    totalRuns += ball.totalRuns;
    if (ball.extraRuns > 0 && ball.extraType) {
      extras.total += ball.extraRuns;
      if (ball.extraType === 'wide') extras.wides += ball.extraRuns;
      if (ball.extraType === 'noball') extras.noBalls += ball.extraRuns;
      if (ball.extraType === 'bye') extras.byes += ball.extraRuns;
      if (ball.extraType === 'legbye') extras.legByes += ball.extraRuns;
    }

    // Align local crease with authoritative ball participants before advancing
    striker = ball.striker;
    nonStriker = ball.nonStriker;

    if (ball.isWicket) {
      wickets += 1;
      const outBatter = ball.dismissedBatter ?? ball.striker;
      dismissed.add(outBatter);
      if (nextBatterIdx < battingSquad.batters.length) {
        const replacement = battingSquad.batters[nextBatterIdx++];
        if (outBatter === striker) {
          striker = replacement;
        } else {
          nonStriker = replacement;
        }
      }
    }

    // Strike rotation on odd runs off the bat (or odd bye/legbye)
    const rotatingRuns =
      ball.extraType === 'wide'
        ? Math.max(0, ball.extraRuns - 1)
        : ball.extraType === 'bye' || ball.extraType === 'legbye'
        ? ball.extraRuns
        : ball.runsOffBat;
    if (rotatingRuns % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }

    if (ball.isLegal) {
      legalBalls += 1;
      // Rotate strike at end of every completed legal over (6 legal balls)
      if (legalBalls % 6 === 0) {
        [striker, nonStriker] = [nonStriker, striker];
      }
    }
  }

  const overNumber = Math.floor(legalBalls / 6);
  const completedInOver = legalBalls % 6;
  const bowler = bowlingSquad.bowlers[overNumber % bowlingSquad.bowlers.length];

  return {
    totalRuns,
    wickets,
    legalBalls,
    extras,
    striker,
    nonStriker,
    bowler,
    overNumber,
    completedInOver,
  };
}

function chooseAutoOutcome(rng: () => number): Exclude<NonNullable<SimulateBallRequest['outcome']>, 'auto'> {
  const r = rng();
  if (r < 0.28) return 'dot';
  if (r < 0.56) return 'single';
  if (r < 0.68) return 'double';
  if (r < 0.71) return 'triple';
  if (r < 0.83) return 'four';
  if (r < 0.89) return 'six';
  if (r < 0.94) return 'wicket';
  if (r < 0.975) return 'wide';
  return 'noball';
}

function buildDeliveryDetails(
  outcome: Exclude<NonNullable<SimulateBallRequest['outcome']>, 'auto'>,
  striker: string,
  bowler: string,
  bowlingFielders: string[],
  rng: () => number
): {
  runsBatter: number;
  runsExtras: number;
  extrasType: ExtraType | null;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: string | null;
  dismissedPlayer: string | null;
  fielder: string | null;
  commentary: string;
} {
  switch (outcome) {
    case 'dot':
      return {
        runsBatter: 0,
        runsExtras: 0,
        extrasType: null,
        isLegal: true,
        isWicket: false,
        wicketType: null,
        dismissedPlayer: null,
        fielder: null,
        commentary: `${bowler} hits a tight length; ${striker} defends solidly back down the pitch.`,
      };
    case 'single':
      return {
        runsBatter: 1,
        runsExtras: 0,
        extrasType: null,
        isLegal: true,
        isWicket: false,
        wicketType: null,
        dismissedPlayer: null,
        fielder: null,
        commentary: `${striker} works ${bowler} into the gap at deep cover for a quick single.`,
      };
    case 'double':
      return {
        runsBatter: 2,
        runsExtras: 0,
        extrasType: null,
        isLegal: true,
        isWicket: false,
        wicketType: null,
        dismissedPlayer: null,
        fielder: null,
        commentary: `Well placed wide of midwicket — sharp running brings back two for ${striker}.`,
      };
    case 'triple':
      return {
        runsBatter: 3,
        runsExtras: 0,
        extrasType: null,
        isLegal: true,
        isWicket: false,
        wicketType: null,
        dismissedPlayer: null,
        fielder: null,
        commentary: `${striker} punches it past extra cover and pushes hard to collect three.`,
      };
    case 'four':
      return {
        runsBatter: 4,
        runsExtras: 0,
        extrasType: null,
        isLegal: true,
        isWicket: false,
        wicketType: null,
        dismissedPlayer: null,
        fielder: null,
        commentary: `FOUR! ${striker} leans into the drive and threads it cleanly to the boundary.`,
      };
    case 'six':
      return {
        runsBatter: 6,
        runsExtras: 0,
        extrasType: null,
        isLegal: true,
        isWicket: false,
        wicketType: null,
        dismissedPlayer: null,
        fielder: null,
        commentary: `SIX! Launched deep over long-on off ${bowler} by ${striker}!`,
      };
    case 'wicket': {
      const modes = ['caught', 'bowled', 'lbw'] as const;
      const wicketType = modes[Math.floor(rng() * modes.length)];
      const fielder =
        wicketType === 'caught'
          ? bowlingFielders[Math.floor(rng() * bowlingFielders.length)]
          : null;
      const commentary =
        wicketType === 'caught'
          ? `OUT! ${striker} mistimes a lofted shot and ${fielder} completes a safe catch off ${bowler}.`
          : wicketType === 'bowled'
          ? `BOWLED! ${bowler} beats ${striker}'s defense and shatters the stumps.`
          : `OUT LBW! ${bowler} traps ${striker} right in front — umpire raises the finger.`;
      return {
        runsBatter: 0,
        runsExtras: 0,
        extrasType: null,
        isLegal: true,
        isWicket: true,
        wicketType,
        dismissedPlayer: striker,
        fielder,
        commentary,
      };
    }
    case 'wide':
      return {
        runsBatter: 0,
        runsExtras: 1,
        extrasType: 'wide',
        isLegal: false,
        isWicket: false,
        wicketType: null,
        dismissedPlayer: null,
        fielder: null,
        commentary: `Wide ball! ${bowler} drifts outside the tramline; extra run added and ball re-bowled.`,
      };
    case 'noball': {
      const offBat = rng() < 0.5 ? 1 : 0;
      return {
        runsBatter: offBat,
        runsExtras: 1,
        extrasType: 'noball',
        isLegal: false,
        isWicket: false,
        wicketType: null,
        dismissedPlayer: null,
        fielder: null,
        commentary:
          offBat > 0
            ? `No-ball! ${bowler} oversteps and ${striker} takes a single off it — free delivery to come.`
            : `No-ball! ${bowler} oversteps the popping crease — extra run added and ball re-bowled.`,
      };
    }
  }
}

/**
 * Pure deterministic simulation planner.
 * Computes the next delivery and resulting match state transition strictly from
 * persisted match metadata and ordered BallEvent history.
 */
export function planNextDelivery(
  match: MatchSummary,
  existingBalls: BallEvent[],
  nextSeq: number,
  options: SimulateBallRequest = {},
  rng: () => number = Math.random
): SimulationPlan {
  if (match.status === 'completed') {
    throw new ConflictError(`Match "${match.id}" is already completed.`);
  }

  const ordered = [...existingBalls].sort((a, b) => a.seq - b.seq);
  const maxLegalBalls = match.totalOvers * 6;
  const activeInnings: 1 | 2 = match.currentInnings;
  const battingTeam = match.battingTeamCode;
  const bowlingTeam = match.bowlingTeamCode;

  const inningsBalls = ordered.filter((b) => b.innings === activeInnings);
  const crease = deriveCreaseState(inningsBalls, battingTeam, bowlingTeam);

  // Guard against inconsistent state where innings already finished without status transition
  if (activeInnings === 1 && (crease.wickets >= 10 || crease.legalBalls >= maxLegalBalls)) {
    throw new ConflictError('First innings is already complete; transition pending.');
  }
  if (
    activeInnings === 2 &&
    (crease.wickets >= 10 ||
      crease.legalBalls >= maxLegalBalls ||
      (match.targetScore !== null && match.targetScore !== undefined && crease.totalRuns >= match.targetScore))
  ) {
    throw new ConflictError(`Match "${match.id}" has already reached a result.`);
  }

  const chosenOutcome =
    options.outcome && options.outcome !== 'auto' ? options.outcome : chooseAutoOutcome(rng);
  const bowlingSquad = getSquad(bowlingTeam);
  const details = buildDeliveryDetails(
    chosenOutcome,
    crease.striker,
    crease.bowler,
    bowlingSquad.fielders,
    rng
  );

  const totalRunsOnBall = details.runsBatter + details.runsExtras;
  const newLegalBalls = crease.legalBalls + (details.isLegal ? 1 : 0);
  const newWickets = crease.wickets + (details.isWicket ? 1 : 0);
  const newTotalRuns = crease.totalRuns + totalRunsOnBall;
  const ballNumber = details.isLegal ? crease.completedInOver + 1 : crease.completedInOver;

  const ball: GeneratedBallInsert = {
    matchId: match.id,
    seq: nextSeq,
    innings: activeInnings,
    overNumber: crease.overNumber,
    ballNumber,
    battingTeam,
    bowlingTeam,
    striker: crease.striker,
    nonStriker: crease.nonStriker,
    bowler: crease.bowler,
    runsBatter: details.runsBatter,
    runsExtras: details.runsExtras,
    totalRuns: totalRunsOnBall,
    extrasType: details.extrasType,
    isLegal: details.isLegal,
    isWicket: details.isWicket,
    wicketType: details.wicketType,
    dismissedPlayer: details.dismissedPlayer,
    fielder: details.fielder,
    commentary: details.commentary,
    commentarySource: 'fallback',
  };

  // Compute resulting match status, innings transition, target, and completion result
  let status: MatchStatus = 'live';
  let currentInnings: 1 | 2 = activeInnings;
  let nextBattingTeam = battingTeam;
  let nextBowlingTeam = bowlingTeam;
  let targetScore: number | null = match.targetScore ?? null;
  let resultText: string | null = match.resultText ?? null;

  if (activeInnings === 1) {
    const inningsEnded = newWickets >= 10 || newLegalBalls >= maxLegalBalls;
    if (inningsEnded) {
      if (match.inningsCount <= 1) {
        status = 'completed';
        resultText = `${battingTeam} finished on ${newTotalRuns}/${newWickets}`;
      } else {
        targetScore = newTotalRuns + 1;
        status = 'innings_break';
        currentInnings = 2;
        nextBattingTeam = bowlingTeam;
        nextBowlingTeam = battingTeam;
      }
    }
  } else {
    const firstInningsRuns = ordered
      .filter((b) => b.innings === 1)
      .reduce((sum, b) => sum + b.totalRuns, 0);
    const resolvedTarget = targetScore ?? firstInningsRuns + 1;
    targetScore = resolvedTarget;

    if (newTotalRuns >= resolvedTarget) {
      status = 'completed';
      const wicketsRemaining = Math.max(0, 10 - newWickets);
      resultText = `${battingTeam} won by ${wicketsRemaining} wicket${wicketsRemaining === 1 ? '' : 's'}`;
    } else if (newWickets >= 10 || newLegalBalls >= maxLegalBalls) {
      status = 'completed';
      const firstScore = resolvedTarget - 1;
      if (newTotalRuns === firstScore) {
        resultText = 'Match tied';
      } else {
        const margin = Math.max(0, firstScore - newTotalRuns);
        resultText = `${bowlingTeam} won by ${margin} run${margin === 1 ? '' : 's'}`;
      }
    }
  }

  return {
    ball,
    matchPatch: {
      status,
      currentInnings,
      battingTeamCode: nextBattingTeam,
      bowlingTeamCode: nextBowlingTeam,
      targetScore,
      resultText,
    },
  };
}

/** Build an authoritative scoreboard snapshot directly from persisted match & balls. */
export function buildScoreboardSnapshot(
  match: MatchSummary,
  balls: BallEvent[]
): ScoreboardSnapshot {
  const ordered = [...balls].sort((a, b) => a.seq - b.seq);
  const displayInnings: 1 | 2 = ordered.some((b) => b.innings === 2)
    ? 2
    : match.status === 'innings_break'
    ? 1
    : match.currentInnings;

  const inningsBalls = ordered.filter((b) => b.innings === displayInnings);
  const battingTeam =
    inningsBalls[0]?.battingTeam ?? match.battingTeamCode;
  const bowlingTeam =
    inningsBalls[0]?.bowlingTeam ?? match.bowlingTeamCode;

  const extras: ExtrasBreakdown = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };
  let totalRuns = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const b of inningsBalls) {
    totalRuns += b.totalRuns;
    if (b.isLegal) legalBalls += 1;
    if (b.isWicket) wickets += 1;
    if (b.extraRuns > 0 && b.extraType) {
      extras.total += b.extraRuns;
      if (b.extraType === 'wide') extras.wides += b.extraRuns;
      if (b.extraType === 'noball') extras.noBalls += b.extraRuns;
      if (b.extraType === 'bye') extras.byes += b.extraRuns;
      if (b.extraType === 'legbye') extras.legByes += b.extraRuns;
    }
  }

  const lastInningsBall = inningsBalls[inningsBalls.length - 1] ?? null;
  const firstInningsRuns = ordered.some((b) => b.innings === 1)
    ? ordered.filter((b) => b.innings === 1).reduce((s, b) => s + b.totalRuns, 0)
    : null;
  const targetScore =
    match.targetScore ??
    ((match.status === 'innings_break' || displayInnings === 2) && firstInningsRuns !== null
      ? firstInningsRuns + 1
      : null);

  let runsNeeded: number | null = null;
  let ballsRemaining: number | null = null;
  let requiredRunRate: number | null = null;

  if (displayInnings === 2 && targetScore !== null) {
    runsNeeded = Math.max(0, targetScore - totalRuns);
    ballsRemaining = Math.max(0, match.totalOvers * 6 - legalBalls);
    requiredRunRate =
      ballsRemaining > 0 && runsNeeded > 0
        ? Number(((runsNeeded / ballsRemaining) * 6).toFixed(2))
        : runsNeeded === 0
        ? 0
        : null;
  }

  const lastSeq = ordered.length > 0 ? ordered[ordered.length - 1].seq : match.lastSeq;
  const runRate = legalBalls > 0 ? Number(((totalRuns / legalBalls) * 6).toFixed(2)) : 0;

  return {
    matchId: match.id,
    status: match.status,
    currentInnings: match.currentInnings,
    battingTeam,
    bowlingTeam,
    totalRuns,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate,
    extras,
    striker:
      lastInningsBall &&
      !(lastInningsBall.isWicket && lastInningsBall.dismissedBatter === lastInningsBall.striker)
        ? lastInningsBall.striker
        : null,
    nonStriker:
      lastInningsBall &&
      !(lastInningsBall.isWicket && lastInningsBall.dismissedBatter === lastInningsBall.nonStriker)
        ? lastInningsBall.nonStriker
        : null,
    bowler: lastInningsBall ? lastInningsBall.bowler : null,
    targetScore,
    runsNeeded,
    ballsRemaining,
    requiredRunRate,
    resultText: match.resultText ?? null,
    lastSeq,
  };
}
