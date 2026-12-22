import type {
  BallEvent,
  BatterLine,
  BowlerLine,
  ExtrasBreakdown,
  FallOfWicket,
  InningsScorecard,
  MatchComputedState,
  MatchSummary,
  OverSummary,
  PredictionBucket,
} from '../types/contract';

/** Format legal delivery count as cricket overs (e.g., 87 -> "14.3"). */
export function formatOvers(legalBalls: number): string {
  const safe = Math.max(0, Math.floor(legalBalls));
  const completed = Math.floor(safe / 6);
  const remainder = safe % 6;
  return `${completed}.${remainder}`;
}

export function classifyBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

const BUCKET_ORDER: PredictionBucket[] = ['0-5', '6-10', '11+'];

/**
 * Scoring contract:
 * - Exact bucket match: 10 points
 * - Adjacent bucket match: 3 points
 * - Non-adjacent bucket: 0 points
 */
export function scorePredictionBucket(
  predicted: PredictionBucket,
  actualRuns: number
): { actualBucket: PredictionBucket; points: 0 | 3 | 10 } {
  const actualBucket = classifyBucket(actualRuns);
  const diff = Math.abs(
    BUCKET_ORDER.indexOf(predicted) - BUCKET_ORDER.indexOf(actualBucket)
  );
  if (diff === 0) return { actualBucket, points: 10 };
  if (diff === 1) return { actualBucket, points: 3 };
  return { actualBucket, points: 0 };
}

/**
 * Sequence-safe ingestion: prevents duplicate event delivery and
 * guarantees balls remain in strictly increasing sequence order.
 */
export function mergeBallsBySeq(existing: BallEvent[], incoming: BallEvent[]): BallEvent[] {
  if (incoming.length === 0) return existing;
  const bySeq = new Map<number, BallEvent>();
  for (const ball of existing) {
    bySeq.set(ball.seq, ball);
  }
  let changed = false;
  for (const ball of incoming) {
    if (!bySeq.has(ball.seq)) {
      bySeq.set(ball.seq, ball);
      changed = true;
    } else {
      const prev = bySeq.get(ball.seq)!;
      // Allow late AI commentary enrichment for the same seq without duplicating the ball
      if (prev.commentarySource !== 'ai' && ball.commentarySource === 'ai') {
        bySeq.set(ball.seq, { ...prev, commentary: ball.commentary, commentarySource: 'ai' });
        changed = true;
      }
    }
  }
  if (!changed) return existing;
  return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
}

export function formatBallBadge(ball: BallEvent): {
  label: string;
  tone: 'dot' | 'run' | 'four' | 'six' | 'wicket' | 'extra';
  accessibleLabel: string;
} {
  if (ball.isWicket) {
    const suffix = ball.runsOffBat > 0 ? `+${ball.runsOffBat}` : '';
    return {
      label: `W${suffix}`,
      tone: 'wicket',
      accessibleLabel: `Wicket, ${ball.dismissedBatter ?? 'batter'} out`,
    };
  }
  if (ball.extraType === 'wide') {
    const label = ball.extraRuns > 1 ? `${ball.extraRuns}Wd` : 'Wd';
    return { label, tone: 'extra', accessibleLabel: `${ball.extraRuns} wide` };
  }
  if (ball.extraType === 'noball') {
    const label = ball.totalRuns > 1 ? `${ball.totalRuns}Nb` : 'Nb';
    return { label, tone: 'extra', accessibleLabel: `No ball, ${ball.totalRuns} runs` };
  }
  if (ball.extraType === 'bye') {
    return { label: `${ball.extraRuns}B`, tone: 'extra', accessibleLabel: `${ball.extraRuns} bye` };
  }
  if (ball.extraType === 'legbye') {
    return {
      label: `${ball.extraRuns}Lb`,
      tone: 'extra',
      accessibleLabel: `${ball.extraRuns} leg bye`,
    };
  }
  if (ball.isBoundarySix) {
    return { label: '6', tone: 'six', accessibleLabel: 'Six runs' };
  }
  if (ball.isBoundaryFour) {
    return { label: '4', tone: 'four', accessibleLabel: 'Four runs' };
  }
  if (ball.totalRuns === 0) {
    return { label: '0', tone: 'dot', accessibleLabel: 'Dot ball' };
  }
  return {
    label: String(ball.totalRuns),
    tone: 'run',
    accessibleLabel: `${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'}`,
  };
}

function formatDismissal(ball: BallEvent): string {
  const type = (ball.wicketType ?? 'out').toLowerCase();
  if (type === 'bowled') return `b ${ball.bowler}`;
  if (type === 'lbw') return `lbw b ${ball.bowler}`;
  if (type === 'caught') {
    return ball.fielder ? `c ${ball.fielder} b ${ball.bowler}` : `c & b ${ball.bowler}`;
  }
  if (type === 'run out') {
    return ball.fielder ? `run out (${ball.fielder})` : 'run out';
  }
  if (type === 'stumped') {
    return ball.fielder ? `st ${ball.fielder} b ${ball.bowler}` : `st b ${ball.bowler}`;
  }
  return `${ball.wicketType ?? 'out'} b ${ball.bowler}`;
}

export function computeInningsScorecard(
  innings: 1 | 2,
  balls: BallEvent[],
  fallbackBattingTeam: string,
  fallbackBowlingTeam: string
): InningsScorecard {
  const inningsBalls = balls
    .filter((b) => b.innings === innings)
    .sort((a, b) => a.seq - b.seq);

  if (inningsBalls.length === 0) {
    return {
      innings,
      battingTeam: fallbackBattingTeam,
      bowlingTeam: fallbackBowlingTeam,
      totalRuns: 0,
      wickets: 0,
      legalBalls: 0,
      oversDisplay: '0.0',
      runRate: 0,
      dotBalls: 0,
      totalFours: 0,
      totalSixes: 0,
      partnership: { runs: 0, balls: 0, batters: [] },
      extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 },
      batters: [],
      bowlers: [],
      fallOfWickets: [],
      overSummaries: [],
      currentStriker: null,
      currentNonStriker: null,
      currentBowler: null,
    };
  }

  let totalRuns = 0;
  let wickets = 0;
  let legalBalls = 0;
  const extras: ExtrasBreakdown = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };

  const batterMap = new Map<string, Omit<BatterLine, 'strikeRate' | 'isOnStrike' | 'isAtCrease'>>();
  const batterOrder: string[] = [];
  const ensureBatter = (name: string) => {
    if (!batterMap.has(name)) {
      batterMap.set(name, {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        isOut: false,
        dismissal: 'not out',
      });
      batterOrder.push(name);
    }
    return batterMap.get(name)!;
  };

  const bowlerMap = new Map<string, Omit<BowlerLine, 'overs' | 'economy' | 'isCurrent'>>();
  const bowlerOrder: string[] = [];
  const ensureBowler = (name: string) => {
    if (!bowlerMap.has(name)) {
      bowlerMap.set(name, {
        name,
        legalBalls: 0,
        maidens: 0,
        runsConceded: 0,
        wickets: 0,
        wides: 0,
        noBalls: 0,
      });
      bowlerOrder.push(name);
    }
    return bowlerMap.get(name)!;
  };

  const fallOfWickets: FallOfWicket[] = [];
  const overMap = new Map<number, OverSummary>();

  for (const ball of inningsBalls) {
    totalRuns += ball.totalRuns;
    if (ball.isLegal) {
      legalBalls += 1;
    }

    // Extras accounting
    if (ball.extraRuns > 0 && ball.extraType) {
      extras.total += ball.extraRuns;
      if (ball.extraType === 'wide') extras.wides += ball.extraRuns;
      if (ball.extraType === 'noball') extras.noBalls += ball.extraRuns;
      if (ball.extraType === 'bye') extras.byes += ball.extraRuns;
      if (ball.extraType === 'legbye') extras.legByes += ball.extraRuns;
    }

    // Batter accounting
    const striker = ensureBatter(ball.striker);
    ensureBatter(ball.nonStriker);
    striker.runs += ball.runsOffBat;
    if (ball.extraType !== 'wide') {
      striker.balls += 1;
    }
    if (ball.isBoundaryFour) striker.fours += 1;
    if (ball.isBoundarySix) striker.sixes += 1;

    // Bowler accounting (byes & leg byes are not charged to bowler)
    const bowler = ensureBowler(ball.bowler);
    const bowlerConceded =
      ball.extraType === 'bye' || ball.extraType === 'legbye' ? 0 : ball.totalRuns;
    bowler.runsConceded += bowlerConceded;
    if (ball.isLegal) bowler.legalBalls += 1;
    if (ball.extraType === 'wide') bowler.wides += 1;
    if (ball.extraType === 'noball') bowler.noBalls += 1;

    // Wicket accounting
    if (ball.isWicket) {
      wickets += 1;
      const outName = ball.dismissedBatter ?? ball.striker;
      const outBatter = ensureBatter(outName);
      outBatter.isOut = true;
      const dismissalText = formatDismissal(ball);
      outBatter.dismissal = dismissalText;
      if ((ball.wicketType ?? '').toLowerCase() !== 'run out') {
        bowler.wickets += 1;
      }
      fallOfWickets.push({
        wicketNumber: wickets,
        score: totalRuns,
        overs: formatOvers(legalBalls),
        batter: outName,
        bowler: ball.bowler,
        method: dismissalText,
      });
    }

    // Over grouping
    if (!overMap.has(ball.over)) {
      overMap.set(ball.over, {
        innings,
        overNumber: ball.over + 1,
        overIndex: ball.over,
        bowler: ball.bowler,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        isComplete: false,
        bucket: '0-5',
        balls: [],
      });
    }
    const overSummary = overMap.get(ball.over)!;
    overSummary.runs += ball.totalRuns;
    if (ball.isWicket) overSummary.wickets += 1;
    if (ball.isLegal) overSummary.legalBalls += 1;
    overSummary.isComplete = overSummary.legalBalls >= 6;
    overSummary.bucket = classifyBucket(overSummary.runs);
    overSummary.balls.push(ball);
  }

  // Maiden overs calculation
  for (const over of overMap.values()) {
    if (over.isComplete) {
      const chargedToBowler = over.balls.reduce((sum, b) => {
        if (b.extraType === 'bye' || b.extraType === 'legbye') return sum;
        return sum + b.totalRuns;
      }, 0);
      if (chargedToBowler === 0) {
        const b = bowlerMap.get(over.bowler);
        if (b) b.maidens += 1;
      }
    }
  }

  // Determine current batters at crease from last delivery
  const lastBall = inningsBalls[inningsBalls.length - 1];
  const currentStriker =
    lastBall.isWicket && lastBall.dismissedBatter === lastBall.striker
      ? null
      : lastBall.striker;
  const currentNonStriker =
    lastBall.isWicket && lastBall.dismissedBatter === lastBall.nonStriker
      ? null
      : lastBall.nonStriker;
  const currentBowler = lastBall.bowler;

  // Resolve next ball strike position preview: simply show latest striker/non-striker who are not out
  const activeSet = new Set(
    [currentStriker, currentNonStriker].filter((n): n is string => Boolean(n))
  );

  const batters: BatterLine[] = batterOrder.map((name) => {
    const b = batterMap.get(name)!;
    return {
      ...b,
      strikeRate: b.balls > 0 ? Number(((b.runs / b.balls) * 100).toFixed(1)) : 0,
      isOnStrike: name === currentStriker && !b.isOut,
      isAtCrease: activeSet.has(name) && !b.isOut,
    };
  });

  const bowlers: BowlerLine[] = bowlerOrder.map((name) => {
    const b = bowlerMap.get(name)!;
    const oversDecimal = b.legalBalls / 6;
    return {
      ...b,
      overs: formatOvers(b.legalBalls),
      economy: oversDecimal > 0 ? Number((b.runsConceded / oversDecimal).toFixed(2)) : 0,
      isCurrent: name === currentBowler,
    };
  });

  const runRate = legalBalls > 0 ? Number(((totalRuns / legalBalls) * 6).toFixed(2)) : 0;
  const dotBalls = inningsBalls.filter((b) => b.isLegal && b.totalRuns === 0 && !b.isWicket).length;
  const totalFours = inningsBalls.filter((b) => b.isBoundaryFour).length;
  const totalSixes = inningsBalls.filter((b) => b.isBoundarySix).length;

  // Current partnership computed from deliveries after the last wicket
  let lastWicketIdx = -1;
  for (let i = inningsBalls.length - 1; i >= 0; i -= 1) {
    if (inningsBalls[i].isWicket) {
      lastWicketIdx = i;
      break;
    }
  }
  const partnershipBalls = inningsBalls.slice(lastWicketIdx + 1);
  const partnershipRuns = partnershipBalls.reduce((sum, b) => sum + b.totalRuns, 0);
  const partnershipLegalBalls = partnershipBalls.filter((b) => b.isLegal).length;
  const partnershipBatters = [currentStriker, currentNonStriker].filter(
    (n): n is string => Boolean(n)
  );

  return {
    innings,
    battingTeam: lastBall.battingTeam,
    bowlingTeam: lastBall.bowlingTeam,
    totalRuns,
    wickets,
    legalBalls,
    oversDisplay: formatOvers(legalBalls),
    runRate,
    dotBalls,
    totalFours,
    totalSixes,
    partnership: {
      runs: partnershipRuns,
      balls: partnershipLegalBalls,
      batters: partnershipBatters,
    },
    extras,
    batters,
    bowlers,
    fallOfWickets,
    overSummaries: Array.from(overMap.values()).sort((a, b) => a.overIndex - b.overIndex),
    currentStriker,
    currentNonStriker,
    currentBowler,
  };
}

export function computeMatchState(match: MatchSummary, balls: BallEvent[]): MatchComputedState {
  const matchBalls = balls.filter((b) => b.matchId === match.id).sort((a, b) => a.seq - b.seq);
  const hasInnings1 = matchBalls.some((b) => b.innings === 1);
  const hasInnings2 = matchBalls.some((b) => b.innings === 2);

  const innings: Partial<Record<1 | 2, InningsScorecard>> = {};
  if (hasInnings1) {
    const firstTeam = matchBalls.find((b) => b.innings === 1)?.battingTeam ?? match.battingTeamCode;
    const firstBowl = matchBalls.find((b) => b.innings === 1)?.bowlingTeam ?? match.bowlingTeamCode;
    innings[1] = computeInningsScorecard(1, matchBalls, firstTeam, firstBowl);
  }
  if (hasInnings2) {
    const secondTeam = matchBalls.find((b) => b.innings === 2)?.battingTeam ?? match.battingTeamCode;
    const secondBowl = matchBalls.find((b) => b.innings === 2)?.bowlingTeam ?? match.bowlingTeamCode;
    innings[2] = computeInningsScorecard(2, matchBalls, secondTeam, secondBowl);
  }

  const activeInnings: 1 | 2 = hasInnings2 ? 2 : 1;
  const currentScorecard = innings[activeInnings] ?? null;
  const firstInningsTotal = innings[1]?.totalRuns ?? null;
  const target =
    match.targetScore ?? (activeInnings === 2 && firstInningsTotal !== null ? firstInningsTotal + 1 : null);

  let runsNeeded: number | null = null;
  let ballsRemaining: number | null = null;
  let requiredRunRate: number | null = null;

  if (target !== null && activeInnings === 2 && currentScorecard) {
    runsNeeded = Math.max(0, target - currentScorecard.totalRuns);
    ballsRemaining = Math.max(0, match.totalOvers * 6 - currentScorecard.legalBalls);
    requiredRunRate =
      ballsRemaining > 0 ? Number(((runsNeeded / ballsRemaining) * 6).toFixed(2)) : null;
  }

  return {
    innings,
    activeInnings,
    currentScorecard,
    firstInningsTotal,
    target,
    runsNeeded,
    ballsRemaining,
    requiredRunRate,
    lastSeq: matchBalls.length > 0 ? matchBalls[matchBalls.length - 1].seq : 0,
  };
}
