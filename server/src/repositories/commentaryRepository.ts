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
  record: LiveCommentaryRecord;
  inserted: boolean;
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
      `SELECT id, match_id, ball_seq, innings, over_number, context_label, commentary, source, created_at
       FROM ai_commentary
       WHERE match_id = $1 AND ball_seq = $2
       LIMIT 1`,
      [matchId, ballSeq]
    );
    return result.rows[0] ? toCommentaryRecord(result.rows[0]) : null;
  },

  async listRecent(matchId: string, limit = 30): Promise<LiveCommentaryRecord[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const result = await query<DbCommentaryRow>(
      `SELECT id, match_id, ball_seq, innings, over_number, context_label, commentary, source, created_at
       FROM ai_commentary
       WHERE match_id = $1
         AND ball_seq IS NOT NULL
         AND source IN ('ai', 'fallback')
       ORDER BY ball_seq DESC
       LIMIT $2`,
      [matchId, safeLimit]
    );
    return result.rows.map(toCommentaryRecord);
  },

  async listSince(matchId: string, sinceSeq: number, limit = 100): Promise<LiveCommentaryRecord[]> {
    const safeSince = Math.max(0, Math.floor(sinceSeq));
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const result = await query<DbCommentaryRow>(
      `SELECT id, match_id, ball_seq, innings, over_number, context_label, commentary, source, created_at
       FROM ai_commentary
       WHERE match_id = $1
         AND ball_seq IS NOT NULL
         AND ball_seq > $2
         AND source IN ('ai', 'fallback')
       ORDER BY ball_seq ASC
       LIMIT $3`,
      [matchId, safeSince, safeLimit]
    );
    return result.rows.map(toCommentaryRecord);
  },

  async insertIfAbsent(input: InsertCommentaryInput): Promise<InsertCommentaryResult> {
    const insertedRes = await query<DbCommentaryRow>(
      `INSERT INTO ai_commentary (
         match_id, ball_seq, innings, over_number, context_label, commentary, source
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (match_id, ball_seq) DO NOTHING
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
      throw new Error(
        `Commentary insert conflicted for ${input.matchId}#${input.ballSeq} but existing record was not found.`
      );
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
