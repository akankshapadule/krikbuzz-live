import type { PoolClient } from 'pg';
import { query } from '../config/database.ts';
import type { BallEvent, ExtraType } from '../../../src/types/contract.ts';
import type { GeneratedBallInsert } from '../services/cricketSimulator.ts';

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

export function toBallEvent(row: DbBallRow): BallEvent {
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

  async listAllForMatchWithClient(client: PoolClient, matchId: string): Promise<BallEvent[]> {
    const result = await client.query<DbBallRow>(
      `SELECT *
       FROM balls
       WHERE match_id = $1
       ORDER BY seq ASC`,
      [matchId]
    );
    return result.rows.map(toBallEvent);
  },

  async getMaxSeq(matchId: string): Promise<number> {
    const result = await query<{ max_seq: string | number }>(
      `SELECT COALESCE(MAX(seq), 0) AS max_seq
       FROM balls
       WHERE match_id = $1`,
      [matchId]
    );
    return Number(result.rows[0].max_seq);
  },

  async findByMatchAndSeq(matchId: string, seq: number): Promise<BallEvent | null> {
    const result = await query<DbBallRow>(
      `SELECT *
       FROM balls
       WHERE match_id = $1 AND seq = $2
       LIMIT 1`,
      [matchId, seq]
    );
    return result.rows[0] ? toBallEvent(result.rows[0]) : null;
  },

  async getNextSeq(client: PoolClient, matchId: string): Promise<number> {
    const result = await client.query<{ next_seq: string | number }>(
      `SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq
       FROM balls
       WHERE match_id = $1`,
      [matchId]
    );
    return Number(result.rows[0].next_seq);
  },

  async getLatestBallTimestampWithClient(
    client: PoolClient,
    matchId: string
  ): Promise<Date | null> {
    const result = await client.query<{ created_at: Date | string }>(
      `SELECT created_at
       FROM balls
       WHERE match_id = $1
       ORDER BY seq DESC
       LIMIT 1`,
      [matchId]
    );
    if (!result.rows[0]) return null;
    const raw = result.rows[0].created_at;
    return raw instanceof Date ? raw : new Date(raw);
  },

  async deleteAllForMatchWithClient(client: PoolClient, matchId: string): Promise<void> {
    await client.query(`DELETE FROM balls WHERE match_id = $1`, [matchId]);
  },

  async insertWithClient(client: PoolClient, ball: GeneratedBallInsert): Promise<BallEvent> {
    const result = await client.query<DbBallRow>(
      `INSERT INTO balls (
         match_id, seq, innings, over_number, ball_number,
         batting_team, bowling_team, striker, non_striker, bowler,
         runs_batter, runs_extras, total_runs, extras_type,
         is_legal, is_wicket, wicket_type, dismissed_player, fielder,
         commentary, commentary_source
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8, $9, $10,
         $11, $12, $13, $14,
         $15, $16, $17, $18, $19,
         $20, $21
       )
       RETURNING *`,
      [
        ball.matchId,
        ball.seq,
        ball.innings,
        ball.overNumber,
        ball.ballNumber,
        ball.battingTeam,
        ball.bowlingTeam,
        ball.striker,
        ball.nonStriker,
        ball.bowler,
        ball.runsBatter,
        ball.runsExtras,
        ball.totalRuns,
        ball.extrasType,
        ball.isLegal,
        ball.isWicket,
        ball.wicketType,
        ball.dismissedPlayer,
        ball.fielder,
        ball.commentary,
        ball.commentarySource,
      ]
    );
    return toBallEvent(result.rows[0]);
  },

  async updateCommentary(
    matchId: string,
    seq: number,
    commentary: string,
    source: 'ai' | 'fallback'
  ): Promise<void> {
    await query(
      `UPDATE balls
       SET commentary = $3,
           commentary_source = $4
       WHERE match_id = $1 AND seq = $2`,
      [matchId, seq, commentary, source]
    );
  },
};
