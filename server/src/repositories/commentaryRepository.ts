import type { PoolClient } from 'pg';
import { query } from '../config/database.ts';
import type { LiveCommentaryRecord, LiveCommentarySource } from '../../../src/types/contract.ts';

interface DbCommentaryRow {
  id: string;
  match_id: string;
  ball_seq: string | number | null;
  innings: 1 | 2 | null;
  over_number: number | null;
  context_label: string | null;
  commentary: string;
  source: 'ai' | 'fallback' | 'pending';
  created_at: Date | string;
}

export interface InsertCommentaryInput {
  matchId: string;
  ballSeq: number;
  innings: 1 | 2;
  overNumber: number;
  contextLabel: string;
  commentary: string;
  source: LiveCommentarySource;
}

export interface InsertCommentaryResult {
  record: LiveCommentaryRecord | null;
  inserted: boolean;
  skippedStale?: boolean;
}

export function toCommentaryRecord(row: DbCommentaryRow): LiveCommentaryRecord {
  return {
    id: row.id,
    matchId: row.match_id,
    ballSeq: row.ball_seq === null ? 0 : Number(row.ball_seq),
    innings: row.innings === 2 ? 2 : 1,
    overNumber: row.over_number ?? 0,
    contextLabel: row.context_label ?? '',
    commentary: row.commentary,
    source: row.source === 'ai' ? 'ai' : 'fallback',
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export const commentaryRepository = {
  async findByMatchAndSeq(matchId: string, ballSeq: number): Promise<LiveCommentaryRecord | null> {
    const result = await query<DbCommentaryRow>(
      `SELECT c.id, c.match_id, c.ball_seq, c.innings, c.over_number, c.context_label, c.commentary, c.source, c.created_at
       FROM ai_commentary c
       INNER JOIN balls b
         ON b.match_id = c.match_id
        AND b.seq = c.ball_seq
        AND (c.innings IS NULL OR b.innings = c.innings)
        AND (c.over_number IS NULL OR b.over_number = c.over_number)
       WHERE c.match_id = $1 AND c.ball_seq = $2
       LIMIT 1`,
      [matchId, ballSeq]
    );
    return result.rows[0] ? toCommentaryRecord(result.rows[0]) : null;
  },

  async listRecent(matchId: string, limit = 30): Promise<LiveCommentaryRecord[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const result = await query<DbCommentaryRow>(
      `SELECT c.id, c.match_id, c.ball_seq, c.innings, c.over_number, c.context_label, c.commentary, c.source, c.created_at
       FROM ai_commentary c
       INNER JOIN balls b
         ON b.match_id = c.match_id
        AND b.seq = c.ball_seq
        AND (c.innings IS NULL OR b.innings = c.innings)
        AND (c.over_number IS NULL OR b.over_number = c.over_number)
       WHERE c.match_id = $1
         AND c.ball_seq IS NOT NULL
         AND c.source IN ('ai', 'fallback')
       ORDER BY c.ball_seq DESC, c.created_at DESC
       LIMIT $2`,
      [matchId, safeLimit]
    );
    return result.rows.map(toCommentaryRecord);
  },

  async listSince(matchId: string, sinceSeq: number, limit = 100): Promise<LiveCommentaryRecord[]> {
    const safeSince = Math.max(0, Math.floor(sinceSeq));
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const result = await query<DbCommentaryRow>(
      `SELECT c.id, c.match_id, c.ball_seq, c.innings, c.over_number, c.context_label, c.commentary, c.source, c.created_at
       FROM ai_commentary c
       INNER JOIN balls b
         ON b.match_id = c.match_id
        AND b.seq = c.ball_seq
        AND (c.innings IS NULL OR b.innings = c.innings)
        AND (c.over_number IS NULL OR b.over_number = c.over_number)
       WHERE c.match_id = $1
         AND c.ball_seq IS NOT NULL
         AND c.ball_seq > $2
         AND c.source IN ('ai', 'fallback')
       ORDER BY c.ball_seq ASC
       LIMIT $3`,
      [matchId, safeSince, safeLimit]
    );
    return result.rows.map(toCommentaryRecord);
  },

  async insertIfAbsent(input: InsertCommentaryInput): Promise<InsertCommentaryResult> {
    const insertedRes = await query<DbCommentaryRow>(
      `INSERT INTO ai_commentary (
         match_id, ball_seq, innings, over_number, context_label, commentary, source
       )
       SELECT
         b.match_id,
         b.seq,
         b.innings,
         b.over_number,
         $5::varchar(200),
         $6::text,
         $7::varchar(16)
       FROM balls b
       WHERE b.match_id = $1
         AND b.seq = $2
         AND b.innings = $3
         AND b.over_number = $4
       LIMIT 1
       ON CONFLICT (match_id, ball_seq) DO UPDATE
         SET innings = EXCLUDED.innings,
             over_number = EXCLUDED.over_number,
             context_label = EXCLUDED.context_label,
             commentary = EXCLUDED.commentary,
             source = EXCLUDED.source,
             created_at = NOW()
       WHERE ai_commentary.innings IS DISTINCT FROM EXCLUDED.innings
          OR ai_commentary.over_number IS DISTINCT FROM EXCLUDED.over_number
       RETURNING id, match_id, ball_seq, innings, over_number, context_label, commentary, source, created_at`,
      [
        input.matchId,
        input.ballSeq,
        input.innings,
        input.overNumber,
        input.contextLabel.slice(0, 200),
        input.commentary,
        input.source,
      ]
    );

    if (insertedRes.rows[0]) {
      return {
        record: toCommentaryRecord(insertedRes.rows[0]),
        inserted: true,
      };
    }

    const existing = await this.findByMatchAndSeq(input.matchId, input.ballSeq);
    if (!existing) {
      // Ball was deleted/reset before commentary write completed; do not insert orphan rows.
      return {
        record: null,
        inserted: false,
        skippedStale: true,
      };
    }
    return {
      record: existing,
      inserted: false,
    };
  },

  async deleteAllForMatchWithClient(client: PoolClient, matchId: string): Promise<void> {
    await client.query(`DELETE FROM ai_commentary WHERE match_id = $1`, [matchId]);
  },
};
