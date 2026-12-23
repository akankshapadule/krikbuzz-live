import type { PoolClient } from 'pg';
import { query } from '../config/database.ts';
import type { MatchStatus, MatchSummary } from '../../../src/types/contract.ts';
import type { MatchStatePatch } from '../services/cricketSimulator.ts';

interface DbMatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  team_a_name: string;
  team_b_name: string;
  team_a_color: string;
  team_b_color: string;
  format: 'T20I' | 'ODI' | 'T20';
  tournament: string;
  venue: string;
  status: MatchStatus;
  total_overs: number;
  innings_count: number;
  toss: string;
  start_time: string;
  target_score: number | null;
  result_text: string | null;
  current_innings: 1 | 2;
  batting_team_code: string;
  bowling_team_code: string;
  last_seq?: string | number | null;
}

function toMatchSummary(row: DbMatchRow, lastSeqOverride?: number): MatchSummary {
  return {
    id: row.id,
    title: row.title,
    series: row.tournament,
    format: row.format,
    venue: row.venue,
    status: row.status,
    totalOvers: row.total_overs,
    inningsCount: row.innings_count,
    toss: row.toss,
    startTime: row.start_time,
    teams: [
      {
        code: row.team_a,
        name: row.team_a_name,
        shortName: row.team_a_name,
        color: row.team_a_color,
      },
      {
        code: row.team_b,
        name: row.team_b_name,
        shortName: row.team_b_name,
        color: row.team_b_color,
      },
    ],
    targetScore: row.target_score,
    resultText: row.result_text,
    lastSeq: lastSeqOverride ?? (row.last_seq ? Number(row.last_seq) : 0),
    currentInnings: row.current_innings,
    battingTeamCode: row.batting_team_code,
    bowlingTeamCode: row.bowling_team_code,
  };
}

export const matchRepository = {
  async listAll(): Promise<MatchSummary[]> {
    const result = await query<DbMatchRow>(
      `SELECT
         m.*,
         COALESCE(MAX(b.seq), 0) AS last_seq
       FROM matches m
       LEFT JOIN balls b ON b.match_id = m.id
       GROUP BY m.id
       ORDER BY
         CASE m.status
           WHEN 'live' THEN 0
           WHEN 'innings_break' THEN 1
           WHEN 'upcoming' THEN 2
           ELSE 3
         END,
         m.created_at ASC`
    );
    return result.rows.map((r) => toMatchSummary(r));
  },

  async findById(id: string): Promise<MatchSummary | null> {
    const result = await query<DbMatchRow>(
      `SELECT
         m.*,
         COALESCE(MAX(b.seq), 0) AS last_seq
       FROM matches m
       LEFT JOIN balls b ON b.match_id = m.id
       WHERE m.id = $1
       GROUP BY m.id
       LIMIT 1`,
      [id]
    );
    return result.rows[0] ? toMatchSummary(result.rows[0]) : null;
  },

  /** Lock a single match row inside a transaction to serialize sequence assignment and state updates. */
  async findByIdForUpdate(client: PoolClient, id: string): Promise<MatchSummary | null> {
    const result = await client.query<DbMatchRow>(
      `SELECT *
       FROM matches
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );
    return result.rows[0] ? toMatchSummary(result.rows[0], 0) : null;
  },

  /**
   * Transaction-scoped advisory lock (`pg_try_advisory_xact_lock`) preventing concurrent
   * auto-simulator ticks across multiple backend instances. Automatically released on
   * COMMIT/ROLLBACK and safe with both Supabase Session Pooler and Transaction Pooler.
   */
  async tryAcquireSimulatorLock(client: PoolClient, lockKey: number): Promise<boolean> {
    const result = await client.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_xact_lock($1) AS acquired`,
      [lockKey]
    );
    return Boolean(result.rows[0]?.acquired);
  },

  async updateState(
    client: PoolClient,
    matchId: string,
    patch: MatchStatePatch,
    lastSeq: number
  ): Promise<MatchSummary> {
    const result = await client.query<DbMatchRow>(
      `UPDATE matches
       SET
         status = $2,
         current_innings = $3,
         batting_team_code = $4,
         bowling_team_code = $5,
         target_score = $6,
         result_text = $7,
         updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        matchId,
        patch.status,
        patch.currentInnings,
        patch.battingTeamCode,
        patch.bowlingTeamCode,
        patch.targetScore,
        patch.resultText,
      ]
    );
    return toMatchSummary(result.rows[0], lastSeq);
  },
};
