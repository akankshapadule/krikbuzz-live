import { query } from '../config/database.ts';
import type { BallEvent, ExtraType } from '../../../src/types/contract.ts';

interface DbBallRow {
  id: string;
  match_id: string;
  seq: string | number;
  innings: 1 | 2;
  over_number: number;
  ball_number: number;
  batting_team: string;
  bowling_team: string;
  striker: string;
  non_striker: string;
  bowler: string;
  runs_batter: number;
  runs_extras: number;
  total_runs: number;
  extras_type: ExtraType | null;
  is_legal: boolean;
  is_wicket: boolean;
  wicket_type: string | null;
  dismissed_player: string | null;
  fielder: string | null;
  commentary: string | null;
  commentary_source: 'ai' | 'fallback' | 'manual' | null;
  created_at: Date | string;
}

function toBallEvent(row: DbBallRow): BallEvent {
  return {
    type: 'ball',
    seq: Number(row.seq),
    id: row.id,
    matchId: row.match_id,
    innings: row.innings,
    over: row.over_number,
    ballInOver: row.ball_number,
    isLegal: row.is_legal,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    striker: row.striker,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    runsOffBat: row.runs_batter,
    extraRuns: row.runs_extras,
    totalRuns: row.total_runs,
    extraType: row.extras_type,
    isBoundaryFour: row.runs_batter === 4,
    isBoundarySix: row.runs_batter === 6,
    isWicket: row.is_wicket,
    wicketType: row.wicket_type,
    dismissedBatter: row.dismissed_player,
    fielder: row.fielder,
    commentary: row.commentary ?? '',
    commentarySource:
      row.commentary_source === 'ai'
        ? 'ai'
        : row.commentary_source === 'fallback'
        ? 'fallback'
        : undefined,
    timestamp: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export const ballRepository = {
  async listSince(matchId: string, sinceSeq: number, limit = 1000): Promise<BallEvent[]> {
    const result = await query<DbBallRow>(
      `SELECT *
       FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC
       LIMIT $3`,
      [matchId, sinceSeq, limit]
    );
    return result.rows.map(toBallEvent);
  },

  async listAllForMatch(matchId: string): Promise<BallEvent[]> {
    return this.listSince(matchId, 0, 5000);
  },
};
