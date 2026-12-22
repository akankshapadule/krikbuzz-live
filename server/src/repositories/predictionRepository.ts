import { query } from '../config/database.ts';
import type {
  LeaderboardEntry,
  PredictionBucket,
  PredictionRecord,
} from '../../../src/types/contract.ts';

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

function classifyBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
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

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    const result = await query<DbLeaderboardRow>(
      `SELECT
         u.id AS user_id,
         u.name,
         COALESCE(SUM(p.points), 0) AS points,
         COUNT(*) FILTER (WHERE p.is_scored AND p.points = 10) AS exact_hits,
         COUNT(*) FILTER (WHERE p.is_scored AND p.points = 3) AS adjacent_hits,
         COUNT(p.id) AS predictions_count
       FROM predictions p
       INNER JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1
       GROUP BY u.id, u.name
       ORDER BY points DESC, exact_hits DESC, predictions_count ASC, u.name ASC`,
      [matchId]
    );

    return result.rows.map((row, idx) => ({
      rank: idx + 1,
      userId: row.user_id,
      name: row.name,
      points: Number(row.points),
      exactHits: Number(row.exact_hits),
      adjacentHits: Number(row.adjacent_hits),
      predictionsCount: Number(row.predictions_count),
      streak: 0,
    }));
  },
};
