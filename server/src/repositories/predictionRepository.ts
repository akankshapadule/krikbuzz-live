import type { PoolClient } from 'pg';
import { query } from '../config/database.ts';
import type {
  LeaderboardEntry,
  PredictionBucket,
  PredictionRecord,
} from '../../../src/types/contract.ts';
import { classifyBucket } from '../services/predictionEngine.ts';

interface DbPredictionRow {
  id: string;
  user_id: string;
  match_id: string;
  innings: 1 | 2;
  over_number: number;
  bucket: PredictionBucket;
  points: 0 | 3 | 10;
  is_scored: boolean;
  actual_runs: number | null;
  created_at: Date | string;
}

interface DbLeaderboardRow {
  user_id: string;
  name: string;
  points: string | number;
  exact_hits: string | number;
  adjacent_hits: string | number;
  predictions_count: string | number;
}

function toPredictionRecord(row: DbPredictionRow): PredictionRecord {
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    innings: row.innings,
    over: row.over_number,
    bucket: row.bucket,
    status: row.is_scored ? 'scored' : 'pending',
    actualRuns: row.actual_runs ?? undefined,
    actualBucket: row.actual_runs !== null ? classifyBucket(row.actual_runs) : undefined,
    pointsAwarded: row.is_scored ? row.points : undefined,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

function mapLeaderboardRows(rows: DbLeaderboardRow[], offset = 0): LeaderboardEntry[] {
  return rows.map((row, idx) => ({
    rank: offset + idx + 1,
    userId: row.user_id,
    name: row.name,
    points: Number(row.points),
    exactHits: Number(row.exact_hits),
    adjacentHits: Number(row.adjacent_hits),
    predictionsCount: Number(row.predictions_count),
    streak: 0,
  }));
}

const LEADERBOARD_SQL = `
  SELECT
    u.id AS user_id,
    u.name,
    COALESCE(SUM(p.points), 0) AS points,
    COUNT(*) FILTER (WHERE p.is_scored AND p.points = 10) AS exact_hits,
    COUNT(*) FILTER (WHERE p.is_scored AND p.points = 3) AS adjacent_hits,
    COUNT(p.id) AS predictions_count,
    COALESCE(MAX(p.created_at) FILTER (WHERE p.is_scored), MAX(p.created_at)) AS achieved_at
  FROM predictions p
  INNER JOIN users u ON u.id = p.user_id
  WHERE p.match_id = $1
  GROUP BY u.id, u.name
  ORDER BY points DESC, exact_hits DESC, achieved_at ASC, predictions_count ASC, u.name ASC
  LIMIT $2 OFFSET $3
`;

export const predictionRepository = {
  async create(input: {
    userId: string;
    matchId: string;
    innings: 1 | 2;
    over: number;
    bucket: PredictionBucket;
  }): Promise<PredictionRecord> {
    const result = await query<DbPredictionRow>(
      `INSERT INTO predictions (user_id, match_id, innings, over_number, bucket)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [input.userId, input.matchId, input.innings, input.over, input.bucket]
    );
    return toPredictionRecord(result.rows[0]);
  },

  async createWithClient(
    client: PoolClient,
    input: {
      userId: string;
      matchId: string;
      innings: 1 | 2;
      over: number;
      bucket: PredictionBucket;
    }
  ): Promise<PredictionRecord> {
    const result = await client.query<DbPredictionRow>(
      `INSERT INTO predictions (user_id, match_id, innings, over_number, bucket)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [input.userId, input.matchId, input.innings, input.over, input.bucket]
    );
    return toPredictionRecord(result.rows[0]);
  },

  /**
   * Atomically score every unscored prediction for one completed over.
   * Because of `AND is_scored = FALSE`, every prediction is scored strictly ONCE.
   * Bucket distance rule:
   * - Exact bucket match: 10 points
   * - Adjacent bucket (one away): 3 points
   * - Distant bucket (0-5 vs 11+): 0 points
   */
  async scoreOverWithClient(
    client: PoolClient,
    matchId: string,
    innings: 1 | 2,
    overNumber: number,
    actualRuns: number,
    actualBucket: PredictionBucket
  ): Promise<PredictionRecord[]> {
    const result = await client.query<DbPredictionRow>(
      `UPDATE predictions
       SET
         actual_runs = $4,
         points = CASE
           WHEN bucket = $5 THEN 10
           WHEN ($5 = '6-10') OR (bucket = '6-10') THEN 3
           ELSE 0
         END,
         is_scored = TRUE
       WHERE match_id = $1
         AND innings = $2
         AND over_number = $3
         AND is_scored = FALSE
       RETURNING *`,
      [matchId, innings, overNumber, actualRuns, actualBucket]
    );
    return result.rows.map(toPredictionRecord);
  },

  async listByMatchAndUser(matchId: string, userId: string): Promise<PredictionRecord[]> {
    const result = await query<DbPredictionRow>(
      `SELECT *
       FROM predictions
       WHERE match_id = $1 AND user_id = $2
       ORDER BY innings DESC, over_number DESC`,
      [matchId, userId]
    );
    return result.rows.map(toPredictionRecord);
  },

  async getLeaderboard(matchId: string, limit = 50, offset = 0): Promise<LeaderboardEntry[]> {
    const result = await query<DbLeaderboardRow>(LEADERBOARD_SQL, [matchId, limit, offset]);
    return mapLeaderboardRows(result.rows, offset);
  },

  async getLeaderboardWithClient(
    client: PoolClient,
    matchId: string,
    limit = 50,
    offset = 0
  ): Promise<LeaderboardEntry[]> {
    const result = await client.query<DbLeaderboardRow>(LEADERBOARD_SQL, [matchId, limit, offset]);
    return mapLeaderboardRows(result.rows, offset);
  },
};
