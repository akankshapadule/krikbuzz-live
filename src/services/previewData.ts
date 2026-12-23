import { computeMatchState } from '../domain/cricket';
import type {
  AdminUserSummary,
  AICommentaryItem,
  AskMatchResponse,
  BallEvent,
  ChatMessage,
  ExtraType,
  LeaderboardEntry,
  MatchSummary,
  NotificationItem,
  PredictionRecord,
} from '../types/contract';

/**
 * Phase 1 Frontend Preview Dataset.
 * Clearly labeled as preview data until Phases 2–5 connect PostgreSQL,
 * Express, WebSockets, Redis Pub/Sub, and Gemini AI.
 */

export const HERO_STADIUM_IMAGE = '/src/assets/images/stadium_night_hero_1797902007280.jpg';
export const PITCH_NIGHT_IMAGE = '/src/assets/images/cricket_pitch_night_1797902007558.jpg';

export const PREVIEW_MATCHES: MatchSummary[] = [
  {
    id: 'demo',
    title: 'India vs Australia',
    series: '2nd T20I · Bilateral Series',
    format: 'T20I',
    venue: 'Wankhede Stadium, Mumbai',
    status: 'live',
    totalOvers: 20,
    inningsCount: 2,
    toss: 'Australia won the toss and elected to bat first',
    startTime: '19:00 IST',
    teams: [
      { code: 'IND', name: 'India', shortName: 'India', color: '#38BDF8' },
      { code: 'AUS', name: 'Australia', shortName: 'Australia', color: '#FACC15' },
    ],
    targetScore: 179,
    resultText: null,
    lastSeq: 1,
    currentInnings: 2,
    battingTeamCode: 'IND',
    bowlingTeamCode: 'AUS',
  },
  {
    id: 'eng-sa-odi',
    title: 'England vs South Africa',
    series: '1st ODI · Evening Fixture',
    format: 'ODI',
    venue: "Lord's, London",
    status: 'upcoming',
    totalOvers: 50,
    inningsCount: 2,
    toss: 'Toss at 12:30 BST',
    startTime: 'Today · 13:00 BST',
    teams: [
      { code: 'ENG', name: 'England', shortName: 'England', color: '#60A5FA' },
      { code: 'RSA', name: 'South Africa', shortName: 'South Africa', color: '#22C55E' },
    ],
    targetScore: null,
    resultText: null,
    lastSeq: 0,
    currentInnings: 1,
    battingTeamCode: 'ENG',
    bowlingTeamCode: 'RSA',
  },
  {
    id: 'nz-pak-t20',
    title: 'New Zealand vs Pakistan',
    series: '3rd T20I · Eden Park Series',
    format: 'T20I',
    venue: 'Eden Park, Auckland',
    status: 'upcoming',
    totalOvers: 20,
    inningsCount: 2,
    toss: 'Toss at 18:30 NZDT',
    startTime: 'Tomorrow · 19:00 NZDT',
    teams: [
      { code: 'NZ', name: 'New Zealand', shortName: 'New Zealand', color: '#94A3B8' },
      { code: 'PAK', name: 'Pakistan', shortName: 'Pakistan', color: '#10B981' },
    ],
    targetScore: null,
    resultText: null,
    lastSeq: 0,
    currentInnings: 1,
    battingTeamCode: 'NZ',
    bowlingTeamCode: 'PAK',
  },
  {
    id: 'ind-aus-t20-1',
    title: 'India vs Australia',
    series: '1st T20I · Bilateral Series',
    format: 'T20I',
    venue: 'M. Chinnaswamy Stadium, Bengaluru',
    status: 'completed',
    totalOvers: 20,
    inningsCount: 2,
    toss: 'India won the toss and elected to bowl first',
    startTime: 'Completed yesterday',
    teams: [
      { code: 'IND', name: 'India', shortName: 'India', color: '#38BDF8' },
      { code: 'AUS', name: 'Australia', shortName: 'Australia', color: '#FACC15' },
    ],
    targetScore: 185,
    resultText: 'India won by 4 wickets (3 balls remaining) — Demo result',
    lastSeq: 0,
    currentInnings: 2,
    battingTeamCode: 'IND',
    bowlingTeamCode: 'AUS',
  },
];

interface SeedBallInput {
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  isLegal: boolean;
  battingTeam: string;
  bowlingTeam: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  runsOffBat: number;
  extraRuns?: number;
  extraType?: ExtraType | null;
  isWicket?: boolean;
  wicketType?: string | null;
  dismissedBatter?: string | null;
  fielder?: string | null;
  commentary: string;
}

function buildBallEvents(matchId: string, inputs: SeedBallInput[]): BallEvent[] {
  const baseTime = Date.now() - inputs.length * 18_000;
  return inputs.map((item, idx) => {
    const seq = idx + 1;
    const extraRuns = item.extraRuns ?? 0;
    return {
      type: 'ball',
      seq,
      id: `${matchId}-ball-${seq}`,
      matchId,
      innings: item.innings,
      over: item.over,
      ballInOver: item.ballInOver,
      isLegal: item.isLegal,
      battingTeam: item.battingTeam,
      bowlingTeam: item.bowlingTeam,
      striker: item.striker,
      nonStriker: item.nonStriker,
      bowler: item.bowler,
      runsOffBat: item.runsOffBat,
      extraRuns,
      totalRuns: item.runsOffBat + extraRuns,
      extraType: item.extraType ?? null,
      isBoundaryFour: item.runsOffBat === 4,
      isBoundarySix: item.runsOffBat === 6,
      isWicket: Boolean(item.isWicket),
      wicketType: item.wicketType ?? null,
      dismissedBatter: item.dismissedBatter ?? null,
      fielder: item.fielder ?? null,
      commentary: item.commentary,
      commentarySource: 'preview',
      timestamp: new Date(baseTime + idx * 18_000).toISOString(),
    };
  });
}

// Deterministic, mathematically realistic demo deliveries including wides, no-balls, wickets, 4s, and 6s
const DEMO_SEED_INPUTS: SeedBallInput[] = [
  // First innings summary overs (compact realistic 1st innings reaching 178/7 via final 4 overs + anchor balls)
  // Actually let's represent 18 full balls of innings 1 across key overs? Better: full exact 1st innings total = 178
  // by creating exact realistic innings 1 overs 1-16? No, 120 balls is compact and ensures 100% mathematically authentic scorecard!
  // Let's generate 20 crisp overs of AUS innings totaling 178/6, plus 15.2 overs of IND chase at 142/3.
];

function generateInnings1Balls(): SeedBallInput[] {
  const out: SeedBallInput[] = [];
  const patterns: Array<{
    bowler: string;
    balls: Array<{
      r: number;
      ext?: ExtraType;
      extRuns?: number;
      w?: boolean;
      wt?: string;
      fielder?: string;
      text: string;
    }>;
  }> = [
    {
      bowler: 'J. Bumrah',
      balls: [
        { r: 0, text: 'Tight back-of-a-length seam delivery, tapped straight back to Bumrah.' },
        { r: 1, text: 'Angled across off, nudged softly behind square for a single.' },
        { r: 0, text: 'Sharp outswinger past the outside edge, beaten cleanly.' },
        { r: 4, text: 'Fraction too full on middle, clipped crisply through midwicket for four.' },
        { r: 0, text: 'Hard length outside off, defended watchfully toward cover.' },
        { r: 1, text: 'Whipped off the pads to deep backward square leg.' },
      ],
    },
    {
      bowler: 'A. Singh',
      balls: [
        { r: 2, text: 'Flicked cleanly through square leg, hard running gets two.' },
        { r: 0, ext: 'wide', extRuns: 1, text: 'Swings down the leg side, umpire signals wide.' },
        { r: 4, text: 'Short and wide, cut fiercely past backward point for four.' },
        { r: 0, text: 'Good length on off stump, solid forward defense.' },
        { r: 1, text: 'Driven along the carpet to mid-off for a quick single.' },
        { r: 0, text: 'Swing away from the left-hander, left alone.' },
        { r: 2, text: 'Driven wide of extra cover, sprints back for the second.' },
      ],
    },
    {
      bowler: 'J. Bumrah',
      balls: [
        { r: 0, text: 'Yorker length, dug out neatly back toward the crease.' },
        { r: 6, text: 'Picked up off the hip, sailing deep over fine leg for six.' },
        { r: 0, w: true, wt: 'caught', fielder: 'S. Yadav', text: 'Skied off a crisp slower bouncer, Yadav settles underneath at mid-on.' },
        { r: 0, text: 'New batter takes guard and defends solidly off the front foot.' },
        { r: 1, text: 'Pushed gently into the off-side gap to open his account.' },
        { r: 0, text: 'Nips back off the seam, beats the inside edge onto the thigh pad.' },
      ],
    },
    {
      bowler: 'M. Siraj',
      balls: [
        { r: 4, text: 'Overpitched outside off, gloriously punched through the covers.' },
        { r: 1, text: 'Turned off the toes toward deep midwicket.' },
        { r: 4, text: 'Drifts onto leg stump, glanced effortlessly to the fine leg rope.' },
        { r: 0, text: 'Hits the deck hard, punched straight to mid-off.' },
        { r: 2, text: 'Timed through extra cover, good chase near the boundary.' },
        { r: 1, text: 'Worked to third man with soft hands.' },
      ],
    },
    {
      bowler: 'A. Singh',
      balls: [
        { r: 1, text: 'Short ball pulled calmly to deep square leg.' },
        { r: 6, text: 'Full in the slot, lofted straight back over the bowler for six.' },
        { r: 0, text: 'Clever slower ball, checked back into the pitch.' },
        { r: 1, text: 'Steered down to deep third for a single.' },
        { r: 4, text: 'Swatted flat past mid-on before the fielder can dive.' },
        { r: 0, text: 'Length ball angling across, left safely.' },
      ],
    },
    {
      bowler: 'K. Yadav',
      balls: [
        { r: 1, text: 'Flighted outside off, swept in front of square.' },
        { r: 0, text: 'Wrong-un spins sharply back in, defended inside the line.' },
        { r: 2, text: 'Lofted gently over cover into open outfield.' },
        { r: 1, text: 'Milked down to long-on to rotate strike.' },
        { r: 0, w: true, wt: 'bowled', text: 'Googly sneaks between bat and pad and clips the top of off stump.' },
        { r: 1, text: 'Pushed square on the off side to get off the mark.' },
      ],
    },
    {
      bowler: 'R. Jadeja',
      balls: [
        { r: 1, text: 'Quick arm ball, worked off the back foot to long-on.' },
        { r: 0, text: 'Flat and accurate, tapped back to the bowler.' },
        { r: 1, text: 'Guided smoothly to backward point.' },
        { r: 2, text: 'Swept fine past short fine leg for two.' },
        { r: 1, text: 'Struck crisp along the turf to long-off.' },
        { r: 0, text: 'Darted into middle stump, blocked.' },
      ],
    },
    {
      bowler: 'K. Yadav',
      balls: [
        { r: 4, text: 'Dropped slightly short, pulled firmly into the midwicket gap.' },
        { r: 1, text: 'Driven down to long-off.' },
        { r: 1, text: 'Turned around the corner to square leg.' },
        { r: 6, text: 'Dances down the track and launches it high over long-on for six.' },
        { r: 0, text: 'Pulled length back nicely, defended cautiously.' },
        { r: 1, text: 'Worked to deep cover.' },
      ],
    },
    {
      bowler: 'R. Jadeja',
      balls: [
        { r: 0, text: 'Skids onto the pads, appeal turned down — sliding down leg.' },
        { r: 1, text: 'Driven to long-off with calm control.' },
        { r: 2, text: 'Cut neatly behind point, fast running brings two.' },
        { r: 0, text: 'Tossed slightly flatter, pushed to cover.' },
        { r: 1, text: 'Flicked through midwicket.' },
        { r: 1, text: 'Steered down to short third for a single.' },
      ],
    },
    {
      bowler: 'H. Pandya',
      balls: [
        { r: 1, text: 'Short of a length, pulled to deep backward square.' },
        { r: 0, w: true, wt: 'caught', fielder: 'R. Pant', text: 'Thick outside edge behind the stumps, sharp low take by Pant.' },
        { r: 0, text: 'Solid defense first ball from the incoming all-rounder.' },
        { r: 1, text: 'Steered past gully to get underway.' },
        { r: 4, text: 'Full outside off, hammered through extra cover for four.' },
        { r: 0, text: 'Banged into the surface, ducks cleanly underneath.' },
      ],
    },
    {
      bowler: 'K. Yadav',
      balls: [
        { r: 1, text: 'Driven smoothly down the ground.' },
        { r: 1, text: 'Swept neatly to deep square leg.' },
        { r: 0, text: 'Beat the outside edge with lovely loop and dip.' },
        { r: 4, text: 'Inside-out lofted drive clears extra cover and runs away for four.' },
        { r: 1, text: 'Pushed to long-on.' },
        { r: 2, text: 'Late cut finds the gap behind point for a brace.' },
      ],
    },
    {
      bowler: 'H. Pandya',
      balls: [
        { r: 1, text: 'Clipped off the pads to deep midwicket.' },
        { r: 0, ext: 'wide', extRuns: 1, text: 'Bouncer climbs too high over off, wide signaled.' },
        { r: 2, text: 'Slog-swept wide of long-on for two.' },
        { r: 1, text: 'Sliced out toward deep point.' },
        { r: 6, text: 'Right in the hitting arc, dispatched ten rows back over midwicket.' },
        { r: 0, text: 'Sharp yorker tucked straight back.' },
        { r: 1, text: 'Angled past point to retain strike.' },
      ],
    },
    {
      bowler: 'R. Jadeja',
      balls: [
        { r: 1, text: 'Nudged neatly into the leg side.' },
        { r: 0, text: 'Skids through quickly, defended off the crease.' },
        { r: 4, text: 'Reverse-swept with precision past backward point for four.' },
        { r: 0, w: true, wt: 'lbw', text: 'Fires flat into the front pad right in front of middle stump — given out.' },
        { r: 0, text: 'Watchfully pressed back down the pitch.' },
        { r: 1, text: 'Tucked square for a comfortable single.' },
      ],
    },
    {
      bowler: 'M. Siraj',
      balls: [
        { r: 1, text: 'Full toss driven straight to long-on.' },
        { r: 4, text: 'Width offered outside off, carved fiercely through cover point.' },
        { r: 0, text: 'Hits the hard length and cramps the batter.' },
        { r: 1, text: 'Dropped toward midwicket for a brisk single.' },
        { r: 2, text: 'Crunched past backward point, agile stop near the rope saves two.' },
        { r: 1, text: 'Guided safely down to deep third.' },
      ],
    },
    {
      bowler: 'J. Bumrah',
      balls: [
        { r: 0, text: 'Searing yorker at 142 km/h, jammed down right under the bat.' },
        { r: 1, text: 'Toe-ended toward long-on for a single.' },
        { r: 0, w: true, wt: 'caught', fielder: 'A. Patel', text: 'Slower cutter grips the surface, mistimed high to long-off.' },
        { r: 1, text: 'Squeezed cleanly past point off the mark.' },
        { r: 0, text: 'Wide yorker misses the outside edge by a whisker.' },
        { r: 2, text: 'Clipped off the toes behind square leg for two.' },
      ],
    },
    {
      bowler: 'A. Singh',
      balls: [
        { r: 4, text: 'Full outside off, slammed over extra cover on one bounce for four.' },
        { r: 1, text: 'Pulled calmly to deep midwicket.' },
        { r: 6, text: 'Picked up off a length, launched high over square leg for six.' },
        { r: 0, ext: 'noball', extRuns: 1, text: 'Oversteps the popping crease — no-ball called, free hit coming up.' },
        { r: 1, text: 'Free hit drilled hard straight to deep cover for just one.' },
        { r: 2, text: 'Driven between cover and mid-off, pushes back for two.' },
        { r: 1, text: 'Low full toss worked toward long-on.' },
      ],
    },
    {
      bowler: 'M. Siraj',
      balls: [
        { r: 2, text: 'Pulled into deep midwicket, sprints hard to make the second.' },
        { r: 1, text: 'Steered behind square.' },
        { r: 0, text: 'Smart slower ball deceives the heave.' },
        { r: 4, text: 'Smeared wide of long-off, races across the wet outfield.' },
        { r: 1, text: 'Nudged to deep square.' },
        { r: 0, w: true, wt: 'caught', fielder: 'S. Yadav', text: 'Slogged flat to cow corner where Yadav holds a calm catch.' },
      ],
    },
    {
      bowler: 'J. Bumrah',
      balls: [
        { r: 0, text: 'Pinpoint blockhole delivery, jammed out for zero.' },
        { r: 1, text: 'Dug out to cover for a single.' },
        { r: 1, text: 'Low full toss clipped to midwicket.' },
        { r: 2, text: 'Guided sharply past backward point for two.' },
        { r: 0, ext: 'legbye', extRuns: 1, text: 'Off the thigh pad toward square leg, stolen leg bye.' },
        { r: 1, text: 'Crunched down to long-off.' },
      ],
    },
    {
      bowler: 'A. Singh',
      balls: [
        { r: 4, text: 'Drifts onto leg stump, flicked cleanly past fine leg for four.' },
        { r: 1, text: 'Heaved straight to deep midwicket.' },
        { r: 1, text: 'Low full toss pushed to long-on.' },
        { r: 2, text: 'Chipped over extra cover into the gap.' },
        { r: 0, text: 'Clever wide cutter misses the sweeping bat.' },
        { r: 1, text: 'Driven along the turf to long-off.' },
      ],
    },
    {
      bowler: 'M. Siraj',
      balls: [
        { r: 1, text: 'Yorker jammed into the off side.' },
        { r: 0, ext: 'wide', extRuns: 1, text: 'Wide yorker drifts past the tramline.' },
        { r: 6, text: 'In the arc and launched high over wide long-on to finish strong.' },
        { r: 1, text: 'Squeezed down to deep third.' },
        { r: 2, text: 'Flicked through square leg, hard hustle for two.' },
        { r: 0, w: true, wt: 'run out', fielder: 'R. Pant', text: 'Short final delivery, desperate sprint back and Pant whips the bails off.' },
        { r: 1, text: 'Final ball clipped to deep midwicket — Australia set a competitive total.' },
      ],
    },
  ];

  const battingOrder = [
    'T. Head',
    'M. Marsh',
    'J. Inglis',
    'G. Maxwell',
    'M. Stoinis',
    'T. David',
    'M. Wade',
    'P. Cummins',
    'M. Starc',
  ];

  let nextIdx = 2;
  let striker = battingOrder[0];
  let nonStriker = battingOrder[1];

  patterns.forEach((overData, overIdx) => {
    let legalCount = 0;
    for (const ball of overData.balls) {
      const isLegal = ball.ext !== 'wide' && ball.ext !== 'noball';
      if (isLegal) legalCount += 1;
      out.push({
        innings: 1,
        over: overIdx,
        ballInOver: legalCount,
        isLegal,
        battingTeam: 'AUS',
        bowlingTeam: 'IND',
        striker,
        nonStriker,
        bowler: overData.bowler,
        runsOffBat: ball.r,
        extraRuns: ball.extRuns ?? 0,
        extraType: ball.ext ?? null,
        isWicket: Boolean(ball.w),
        wicketType: ball.wt ?? null,
        dismissedBatter: ball.w ? striker : null,
        fielder: ball.fielder ?? null,
        commentary: ball.text,
      });

      if (ball.w) {
        striker = battingOrder[Math.min(nextIdx, battingOrder.length - 1)];
        nextIdx += 1;
      } else if (ball.r % 2 === 1) {
        [striker, nonStriker] = [nonStriker, striker];
      }
    }
    [striker, nonStriker] = [nonStriker, striker];
  });

  return out;
}

function generateInnings2Balls(): SeedBallInput[] {
  const out: SeedBallInput[] = [];
  const patterns: Array<{
    bowler: string;
    balls: Array<{
      r: number;
      ext?: ExtraType;
      extRuns?: number;
      w?: boolean;
      wt?: string;
      fielder?: string;
      text: string;
    }>;
  }> = [
    {
      bowler: 'M. Starc',
      balls: [
        { r: 0, text: 'Fast inswinger at 146 km/h, blocked solidly back down the track.' },
        { r: 4, text: 'Overpitched searching for swing, crisply driven past mid-off for four.' },
        { r: 0, text: 'Hits a challenging hard length on off stump.' },
        { r: 1, text: 'Angled into the hip, tucked neatly toward fine leg.' },
        { r: 0, ext: 'wide', extRuns: 1, text: 'Swings too far down the leg side, wide called.' },
        { r: 2, text: 'Flicked through midwicket for two comfortable runs.' },
        { r: 4, text: 'Short and wide, slashed over backward point for four.' },
      ],
    },
    {
      bowler: 'P. Cummins',
      balls: [
        { r: 1, text: 'Tucked calmly behind square leg for a single.' },
        { r: 0, text: 'Wobble-seam delivery zips past the edge.' },
        { r: 4, text: 'Too full on middle, clipped majestically through midwicket.' },
        { r: 1, text: 'Guided gently to deep third.' },
        { r: 0, text: 'Defended right under the eyes toward cover.' },
        { r: 1, text: 'Driven down to long-off.' },
      ],
    },
    {
      bowler: 'M. Starc',
      balls: [
        { r: 6, text: 'Pick-up shot off the pads sails smoothly over deep backward square for six.' },
        { r: 0, text: 'Good response, hits the splice on a hard length.' },
        { r: 1, text: 'Punched into the off-side gap.' },
        { r: 0, w: true, wt: 'caught', fielder: 'J. Inglis', text: 'Skies a pull off a sharp lifter, Inglis jogs in to take the catch.' },
        { r: 4, text: 'First ball full outside off, gloriously leaned on through extra cover.' },
        { r: 0, text: 'Sharp bounce outside off, respected safely.' },
      ],
    },
    {
      bowler: 'J. Hazlewood',
      balls: [
        { r: 0, text: 'Relentless top-of-off channel, pushed back to the bowler.' },
        { r: 1, text: 'Steered behind point for a single.' },
        { r: 2, text: 'On the up through cover, races to the deep fence before being cut off.' },
        { r: 0, text: 'Tight back-of-a-length seam ball, defended.' },
        { r: 1, text: 'Worked quietly to deep square leg.' },
        { r: 4, text: 'Whipped effortlessly off middle stump past mid-on for four.' },
      ],
    },
    {
      bowler: 'M. Stoinis',
      balls: [
        { r: 1, text: 'Guided softly past point.' },
        { r: 6, text: 'Short and sat up, hooked cleanly over the fine leg rope for six.' },
        { r: 1, text: 'Driven along the turf to long-on.' },
        { r: 0, ext: 'noball', extRuns: 1, text: 'Front foot over the line — no-ball signaled, free hit next.' },
        { r: 4, text: 'Free hit crunched flat past extra cover into the advertising boards.' },
        { r: 1, text: 'Pulled calmly to deep midwicket.' },
        { r: 0, text: 'Off-cutter grips and deceives the attempted steer.' },
      ],
    },
    {
      bowler: 'A. Zampa',
      balls: [
        { r: 1, text: 'Driven firmly down to long-off.' },
        { r: 2, text: 'Cut neatly behind square on the off side for two.' },
        { r: 0, text: 'Flat leg-break defended cleanly off the back foot.' },
        { r: 1, text: 'Swept squarely to deep backward square.' },
        { r: 1, text: 'Worked through midwicket with soft hands.' },
        { r: 0, text: 'Wrong-un spins sharply past the outside edge.' },
      ],
    },
    {
      bowler: 'G. Maxwell',
      balls: [
        { r: 1, text: 'Punched easily to long-on.' },
        { r: 4, text: 'Dropped slightly short, whipped fiercely behind square for four.' },
        { r: 1, text: 'Guided past backward point.' },
        { r: 0, w: true, wt: 'caught', fielder: 'T. David', text: 'Tossed up wider, lofted flatter and David takes a crisp catch on the rope.' },
        { r: 1, text: 'New batter opens up the face to steer behind point.' },
        { r: 1, text: 'Nudged smoothly to long-off.' },
      ],
    },
    {
      bowler: 'A. Zampa',
      balls: [
        { r: 0, text: 'Well-disguised slider hits the pad outside the line.' },
        { r: 1, text: 'Pushed firmly to deep cover.' },
        { r: 6, text: 'Skips down the pitch and launches it cleanly over long-on for six.' },
        { r: 1, text: 'Milked straight back down the ground.' },
        { r: 2, text: 'Late dab behind point finds open grass.' },
        { r: 0, text: 'Pulled back nicely, blocked into the pitch.' },
      ],
    },
    {
      bowler: 'P. Cummins',
      balls: [
        { r: 1, text: 'Dabbed square on the off side for a quick single.' },
        { r: 4, text: 'Short ball dispatched with wristy authority past midwicket.' },
        { r: 1, text: 'Flicked neatly to deep backward square.' },
        { r: 0, text: 'Slower bouncer forces a watchful duck.' },
        { r: 2, text: 'Driven between extra cover and mid-off, sprints hard for two.' },
        { r: 1, text: 'Angled past point to keep strike rotating.' },
      ],
    },
    {
      bowler: 'J. Hazlewood',
      balls: [
        { r: 0, text: 'Tight hard length, pressed straight back to cover.' },
        { r: 1, text: 'Tapped into the leg side gap.' },
        { r: 4, text: 'Picked up off the toes with effortless timing past deep square.' },
        { r: 0, text: 'Beats the drive outside off with subtle seam movement.' },
        { r: 1, text: 'Steered cleanly to deep third.' },
        { r: 1, text: 'Punched smoothly to long-on.' },
      ],
    },
    {
      bowler: 'A. Zampa',
      balls: [
        { r: 1, text: 'Whipped down to long-on.' },
        { r: 6, text: 'Gets down on one knee and sweeps cleanly high over deep midwicket.' },
        { r: 0, text: 'Tossed wider, checked back gently to extra cover.' },
        { r: 1, text: 'Worked off the pads to square leg.' },
        { r: 2, text: 'Crisp inside-out loft clears mid-off for two.' },
        { r: 0, w: true, wt: 'bowled', text: 'Googly sneaks past the sweep and shatters leg stump.' },
      ],
    },
    {
      bowler: 'M. Stoinis',
      balls: [
        { r: 1, text: 'Worked smoothly off the pads first ball.' },
        { r: 4, text: 'Classic pick-up pull crashes into the midwicket fence.' },
        { r: 1, text: 'Angled into the gap at deep cover.' },
        { r: 0, ext: 'wide', extRuns: 1, text: 'Pushed outside the wide guideline off stump.' },
        { r: 1, text: 'Low full toss driven to long-off.' },
        { r: 2, text: 'Flicked wide of fine leg, quick turnaround for two.' },
        { r: 0, text: 'Cutter dips low, defended back cleanly.' },
      ],
    },
    {
      bowler: 'P. Cummins',
      balls: [
        { r: 4, text: 'Short and outside off, sliced expertly over backward point for four.' },
        { r: 1, text: 'Pulled along the carpet to deep midwicket.' },
        { r: 0, text: 'Wide yorker well outside reach, dug out straight to point.' },
        { r: 6, text: 'Swings smoothly through the line — massive six over long-off.' },
        { r: 1, text: 'Pushed safely to mid-on.' },
        { r: 1, text: 'Steered down to deep third.' },
      ],
    },
    {
      bowler: 'J. Hazlewood',
      balls: [
        { r: 2, text: 'Clipped cleanly between long-on and deep midwicket.' },
        { r: 0, text: 'Nagging length just outside off, blocked toward cover.' },
        { r: 4, text: 'Waited deeply in the crease and punched past extra cover for four.' },
        { r: 1, text: 'Dropped softly near point for a single.' },
        { r: 0, ext: 'legbye', extRuns: 1, text: 'Skims the front pad toward square leg for a leg bye.' },
        { r: 1, text: 'Whipped to deep backward square.' },
      ],
    },
    {
      bowler: 'M. Starc',
      balls: [
        { r: 0, text: 'Thunderous yorker jammed out right at the base of the stumps.' },
        { r: 1, text: 'Tucked quietly into the leg side.' },
        { r: 4, text: 'Full and drifting, whipped cleanly to the deep midwicket rope.' },
        { r: 2, text: 'Driven firmly past cover into deep open outfield.' },
        { r: 1, text: 'Steered behind square to keep the board ticking.' },
        { r: 0, text: 'Sharp bounce outside off, leaves safely to keep wickets in hand.' },
      ],
    },
    // Over 16 in progress (15.2 overs bowled) — Over 17 is open for prediction!
    {
      bowler: 'P. Cummins',
      balls: [
        { r: 1, text: 'Hard length pulled smoothly to deep midwicket.' },
        { r: 4, text: 'Slower ball picked early and dispatched straight back past the non-striker for four.' },
      ],
    },
  ];

  const battingOrder = [
    'Y. Jaiswal',
    'R. Sharma',
    'S. Yadav',
    'V. Kohli',
    'R. Pant',
    'H. Pandya',
    'R. Jadeja',
  ];

  let nextIdx = 2;
  let striker = battingOrder[0];
  let nonStriker = battingOrder[1];

  patterns.forEach((overData, overIdx) => {
    let legalCount = 0;
    for (const ball of overData.balls) {
      const isLegal = ball.ext !== 'wide' && ball.ext !== 'noball';
      if (isLegal) legalCount += 1;
      out.push({
        innings: 2,
        over: overIdx,
        ballInOver: legalCount,
        isLegal,
        battingTeam: 'IND',
        bowlingTeam: 'AUS',
        striker,
        nonStriker,
        bowler: overData.bowler,
        runsOffBat: ball.r,
        extraRuns: ball.extRuns ?? 0,
        extraType: ball.ext ?? null,
        isWicket: Boolean(ball.w),
        wicketType: ball.wt ?? null,
        dismissedBatter: ball.w ? striker : null,
        fielder: ball.fielder ?? null,
        commentary: ball.text,
      });

      if (ball.w) {
        striker = battingOrder[Math.min(nextIdx, battingOrder.length - 1)];
        nextIdx += 1;
      } else if (ball.r % 2 === 1) {
        [striker, nonStriker] = [nonStriker, striker];
      }
    }
    if (legalCount === 6) {
      [striker, nonStriker] = [nonStriker, striker];
    }
  });

  return out;
}

export const PREVIEW_BALLS: Record<string, BallEvent[]> = {
  demo: buildBallEvents('demo', [...DEMO_SEED_INPUTS, ...generateInnings1Balls(), ...generateInnings2Balls()]),
  'eng-sa-odi': [],
};

// Synchronize target score from computed 1st innings so preview matches never contradict themselves
const initialDemoState = computeMatchState(PREVIEW_MATCHES[0], PREVIEW_BALLS.demo);
if (initialDemoState.firstInningsTotal !== null) {
  PREVIEW_MATCHES[0].targetScore = initialDemoState.firstInningsTotal + 1;
}
PREVIEW_MATCHES[0].lastSeq = PREVIEW_BALLS.demo.length;

export const PREVIEW_LEADERBOARD: LeaderboardEntry[] = [
  { rank: 1, userId: 'u-1', name: 'Aarav Kulkarni', points: 46, exactHits: 4, adjacentHits: 2, predictionsCount: 8, streak: 3 },
  { rank: 2, userId: 'u-2', name: 'Meera Nair', points: 39, exactHits: 3, adjacentHits: 3, predictionsCount: 9, streak: 2 },
  { rank: 3, userId: 'u-3', name: 'Rohan Deshmukh', points: 33, exactHits: 3, adjacentHits: 1, predictionsCount: 7, streak: 1 },
  { rank: 4, userId: 'u-4', name: 'Liam Cooper', points: 29, exactHits: 2, adjacentHits: 3, predictionsCount: 8, streak: 0 },
  { rank: 5, userId: 'u-5', name: 'Priya Menon', points: 23, exactHits: 2, adjacentHits: 1, predictionsCount: 6, streak: 2 },
  { rank: 6, userId: 'u-6', name: 'Kabir Sharma', points: 19, exactHits: 1, adjacentHits: 3, predictionsCount: 7, streak: 0 },
];

export const PREVIEW_WEEKLY_LEADERBOARD: LeaderboardEntry[] = [
  { rank: 1, userId: 'u-2', name: 'Meera Nair', points: 184, exactHits: 14, adjacentHits: 10, predictionsCount: 31, streak: 5 },
  { rank: 2, userId: 'u-1', name: 'Aarav Kulkarni', points: 171, exactHits: 13, adjacentHits: 9, predictionsCount: 29, streak: 3 },
  { rank: 3, userId: 'u-5', name: 'Priya Menon', points: 154, exactHits: 11, adjacentHits: 12, predictionsCount: 30, streak: 2 },
  { rank: 4, userId: 'u-3', name: 'Rohan Deshmukh', points: 142, exactHits: 10, adjacentHits: 11, predictionsCount: 27, streak: 1 },
  { rank: 5, userId: 'u-4', name: 'Liam Cooper', points: 129, exactHits: 9, adjacentHits: 9, predictionsCount: 25, streak: 0 },
  { rank: 6, userId: 'u-6', name: 'Kabir Sharma', points: 112, exactHits: 8, adjacentHits: 8, predictionsCount: 24, streak: 0 },
];

export const PREVIEW_AI_COMMENTARY: AICommentaryItem[] = [
  {
    id: 'ai-1',
    matchId: 'demo',
    contextLabel: 'After Over 15.2 · IND chasing 173',
    text: 'India is steadily turning pressure back onto the bowlers with a composed partnership. If they take 10+ from the next over, the required rate dips well below a run a ball.',
    timestamp: new Date(Date.now() - 40_000).toISOString(),
    isDemo: true,
  },
  {
    id: 'ai-2',
    matchId: 'demo',
    contextLabel: 'End of Over 15 · Death overs phase',
    text: 'Australia tightened the squeeze with a crisp yorker and smart change of pace, keeping the chase alive heading into the final five overs.',
    timestamp: new Date(Date.now() - 3 * 60_000).toISOString(),
    isDemo: true,
  },
];

export const PREVIEW_NOTIFICATIONS: NotificationItem[] = [
  {
    id: 'n-1',
    title: 'Over 17 prediction open',
    detail: 'Pick 0–5, 6–10, or 11+ runs before Over 17 begins (demo).',
    time: 'Just now',
    read: false,
  },
  {
    id: 'n-2',
    title: 'Over 15 scored',
    detail: 'Actual runs: 8 (bucket 6–10). Adjacent pick earned +3 pts (demo).',
    time: '5m ago',
    read: false,
  },
  {
    id: 'n-3',
    title: 'Phase 1 preview active',
    detail: 'Backend API, PostgreSQL, WebSockets, and Gemini AI connect in Phases 2–5.',
    time: '12m ago',
    read: true,
  },
];

export const PREVIEW_ADMIN_USERS: AdminUserSummary[] = [
  { id: 'u-1', name: 'Aarav Kulkarni', email: 'aarav@example.com', role: 'fan', predictions: 8, status: 'active' },
  { id: 'u-2', name: 'Meera Nair', email: 'meera@example.com', role: 'fan', predictions: 9, status: 'active' },
  { id: 'u-3', name: 'Rohan Deshmukh', email: 'rohan@example.com', role: 'fan', predictions: 7, status: 'active' },
  { id: 'u-admin', name: 'Match Operator', email: 'admin@krikbuzz.local', role: 'admin', predictions: 0, status: 'active' },
  { id: 'u-6', name: 'Kabir Sharma', email: 'kabir@example.com', role: 'fan', predictions: 7, status: 'restricted' },
];

export const PREVIEW_PREDICTIONS: PredictionRecord[] = [
  {
    id: 'pred-demo-14',
    matchId: 'demo',
    userId: 'preview-user',
    innings: 2,
    over: 14,
    bucket: '6-10',
    status: 'scored',
    actualRuns: 9,
    actualBucket: '6-10',
    pointsAwarded: 10,
    createdAt: new Date(Date.now() - 10 * 60_000).toISOString(),
  },
  {
    id: 'pred-demo-15',
    matchId: 'demo',
    userId: 'preview-user',
    innings: 2,
    over: 15,
    bucket: '11+',
    status: 'scored',
    actualRuns: 8,
    actualBucket: '6-10',
    pointsAwarded: 3,
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  },
];

export const PREVIEW_CHAT_MESSAGES: ChatMessage[] = [
  {
    id: 'chat-1',
    matchId: 'demo',
    userId: 'u-1',
    userName: 'Aarav Kulkarni',
    userRole: 'fan',
    text: 'Picking off that slower ball straight back past Cummins was pure class.',
    createdAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    moderationStatus: 'approved',
  },
  {
    id: 'chat-2',
    matchId: 'demo',
    userId: 'u-4',
    userName: 'Liam Cooper',
    userRole: 'fan',
    text: 'Cummins needs to hit that wide yorker line before this over gets away.',
    createdAt: new Date(Date.now() - 2 * 60_000).toISOString(),
    moderationStatus: 'approved',
  },
  {
    id: 'chat-3',
    matchId: 'demo',
    userId: 'u-2',
    userName: 'Meera Nair',
    userRole: 'fan',
    text: 'Locked 11+ for Over 17 already. Wankhede dew is kicking in hard.',
    createdAt: new Date(Date.now() - 55_000).toISOString(),
    moderationStatus: 'approved',
  },
];

/**
 * Deterministic preview answer builder derived strictly from the active
 * match's computed ball-by-ball statistics (no fabricated facts).
 * In Phase 4 this moves server-side with PostgreSQL queries + Gemini grounding.
 */
export function buildPreviewGroundedAnswer(
  match: MatchSummary,
  balls: BallEvent[],
  question: string
): AskMatchResponse {
  const q = question.toLowerCase().trim();
  const state = computeMatchState(match, balls);
  const current = state.currentScorecard;

  if (!current || balls.length === 0) {
    return {
      answer:
        'No deliveries have been recorded for this match yet, so live statistics are not available.',
      grounded: true,
      refusalReason: 'empty_match_data',
    };
  }

  const allBatters = [
    ...(state.innings[1]?.batters ?? []).map((b) => ({ ...b, team: state.innings[1]!.battingTeam })),
    ...(state.innings[2]?.batters ?? []).map((b) => ({ ...b, team: state.innings[2]!.battingTeam })),
  ];

  const topScorer = [...allBatters].sort((a, b) => b.runs - a.runs)[0];
  const mostBoundaries = [...allBatters].sort(
    (a, b) => b.fours + b.sixes - (a.fours + a.sixes)
  )[0];

  const completedOvers = current.overSummaries.filter((o) => o.isComplete);
  const lastCompletedOver = completedOvers[completedOvers.length - 1];

  if (q.includes('top scorer') || q.includes('highest') || q.includes('most runs')) {
    return {
      answer: `${topScorer.name} (${topScorer.team}) is the top scorer so far with ${topScorer.runs} runs off ${topScorer.balls} balls (${topScorer.fours} fours, ${topScorer.sixes} sixes, SR ${topScorer.strikeRate.toFixed(1)}).`,
      grounded: true,
      citations: [
        { label: 'Batter', value: topScorer.name },
        { label: 'Runs (Balls)', value: `${topScorer.runs} (${topScorer.balls})` },
        { label: 'Strike Rate', value: topScorer.strikeRate.toFixed(1) },
      ],
    };
  }

  if (q.includes('score') || q.includes('total') || q.includes('status')) {
    const chaseNote =
      state.target !== null && state.runsNeeded !== null && state.ballsRemaining !== null
        ? ` They need ${state.runsNeeded} runs from ${state.ballsRemaining} legal deliveries to chase ${state.target}.`
        : '';
    return {
      answer: `${current.battingTeam} are ${current.totalRuns}/${current.wickets} after ${current.oversDisplay} overs (CRR ${current.runRate.toFixed(2)}).${chaseNote}`,
      grounded: true,
      citations: [
        { label: 'Score', value: `${current.totalRuns}/${current.wickets}` },
        { label: 'Overs', value: current.oversDisplay },
        { label: 'Current RR', value: current.runRate.toFixed(2) },
      ],
    };
  }

  if (q.includes('wicket')) {
    const bestBowler = [
      ...(state.innings[1]?.bowlers ?? []),
      ...(state.innings[2]?.bowlers ?? []),
    ].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0];
    return {
      answer: `${current.wickets} wicket${current.wickets === 1 ? '' : 's'} have fallen in the current innings (${current.battingTeam}). Best bowling figures so far belong to ${bestBowler.name} with ${bestBowler.wickets}/${bestBowler.runsConceded} in ${bestBowler.overs} overs.`,
      grounded: true,
      citations: [
        { label: 'Current Wickets', value: String(current.wickets) },
        { label: 'Leading Bowler', value: `${bestBowler.name} (${bestBowler.wickets}/${bestBowler.runsConceded})` },
      ],
    };
  }

  if (q.includes('run rate') || q.includes('crr') || q.includes('rrr') || q.includes('required')) {
    const rrrText =
      state.requiredRunRate !== null
        ? ` The required run rate to reach ${state.target} is ${state.requiredRunRate.toFixed(2)}.`
        : '';
    return {
      answer: `The current run rate for ${current.battingTeam} is ${current.runRate.toFixed(2)} runs per over.${rrrText}`,
      grounded: true,
      citations: [
        { label: 'Current RR', value: current.runRate.toFixed(2) },
        ...(state.requiredRunRate !== null
          ? [{ label: 'Required RR', value: state.requiredRunRate.toFixed(2) }]
          : []),
      ],
    };
  }

  if (q.includes('boundar') || q.includes('four') || q.includes('six')) {
    const totalB = mostBoundaries.fours + mostBoundaries.sixes;
    return {
      answer: `${mostBoundaries.name} (${mostBoundaries.team}) leads the match boundary count with ${totalB} boundaries (${mostBoundaries.fours} fours and ${mostBoundaries.sixes} sixes).`,
      grounded: true,
      citations: [
        { label: 'Leader', value: mostBoundaries.name },
        { label: 'Fours / Sixes', value: `${mostBoundaries.fours} / ${mostBoundaries.sixes}` },
      ],
    };
  }

  if (q.includes('last over') || q.includes('previous over')) {
    if (!lastCompletedOver) {
      return {
        answer: 'No completed over is recorded in the current innings yet.',
        grounded: true,
      };
    }
    return {
      answer: `Over ${lastCompletedOver.overNumber} bowled by ${lastCompletedOver.bowler} yielded ${lastCompletedOver.runs} runs and ${lastCompletedOver.wickets} wicket${lastCompletedOver.wickets === 1 ? '' : 's'} (bucket ${lastCompletedOver.bucket}).`,
      grounded: true,
      citations: [
        { label: 'Over', value: String(lastCompletedOver.overNumber) },
        { label: 'Runs', value: String(lastCompletedOver.runs) },
        { label: 'Bowler', value: lastCompletedOver.bowler },
      ],
    };
  }

  if (q.includes('bowling') || q.includes('bowler')) {
    const activeBowler = current.bowlers.find((b) => b.isCurrent);
    if (!activeBowler) {
      return {
        answer: 'No active bowler is recorded for the current innings.',
        grounded: false,
      };
    }
    return {
      answer: `${activeBowler.name} is currently bowling. Figures in this innings: ${activeBowler.wickets}/${activeBowler.runsConceded} in ${activeBowler.overs} overs (economy ${activeBowler.economy.toFixed(2)}).`,
      grounded: true,
      citations: [
        { label: 'Bowler', value: activeBowler.name },
        { label: 'Figures', value: `${activeBowler.wickets}/${activeBowler.runsConceded} (${activeBowler.overs})` },
        { label: 'Economy', value: activeBowler.economy.toFixed(2) },
      ],
    };
  }

  if (q.includes('venue') || q.includes('where') || q.includes('stadium') || q.includes('ground')) {
    return {
      answer: `${match.title} (${match.series}) is at ${match.venue}.`,
      grounded: true,
      citations: [
        { label: 'Venue', value: match.venue },
        { label: 'Format', value: match.format },
      ],
    };
  }

  if (q.includes('toss')) {
    return {
      answer: match.toss ? `Toss update: ${match.toss}.` : 'Toss information is not available yet.',
      grounded: Boolean(match.toss),
      citations: match.toss ? [{ label: 'Toss', value: match.toss }] : undefined,
    };
  }

  if (q.includes('which teams') || q.includes('teams playing') || q.includes('who is playing')) {
    return {
      answer: `${match.teams[0].name} (${match.teams[0].code}) vs ${match.teams[1].name} (${match.teams[1].code}) in ${match.series} (${match.format}).`,
      grounded: true,
      citations: [
        { label: 'Teams', value: `${match.teams[0].code} vs ${match.teams[1].code}` },
        { label: 'Format', value: match.format },
      ],
    };
  }

  if (q.includes('recent ball') || q.includes('last ball') || q.includes('latest ball')) {
    const recent = [...balls].sort((a, b) => a.seq - b.seq).slice(-6);
    const latest = recent[recent.length - 1];
    const summary = recent
      .map((b) =>
        b.isWicket
          ? `${b.over}.${b.ballInOver}: W`
          : b.isBoundarySix
          ? `${b.over}.${b.ballInOver}: 6`
          : b.isBoundaryFour
          ? `${b.over}.${b.ballInOver}: 4`
          : `${b.over}.${b.ballInOver}: ${b.totalRuns}`
      )
      .join(', ');
    return {
      answer: `Recent deliveries: ${summary}. Latest ball (${latest.over}.${latest.ballInOver}): ${latest.commentary}`,
      grounded: true,
      citations: [
        { label: 'Latest Over.Ball', value: `${latest.over}.${latest.ballInOver}` },
        { label: 'Runs', value: String(latest.totalRuns) },
      ],
    };
  }

  // Honest refusal for ungrounded or out-of-scope questions
  return {
    answer:
      'That information is not available in the recorded preview match data. Try asking about the score, wickets, run rate, recent balls, venue, teams, top scorer, boundaries, current bowler, or last completed over.',
    grounded: false,
    refusalReason: 'insufficient_match_context',
  };
}
