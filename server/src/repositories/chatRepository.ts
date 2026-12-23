import type { PoolClient } from 'pg';
import { query } from '../config/database.ts';
import type { ChatMessage, ChatPagination, UserRole } from '../../../src/types/contract.ts';

interface DbChatRow {
  id: string;
  match_id: string;
  user_id: string;
  user_name: string;
  user_role: UserRole;
  text: string;
  moderation_status: 'approved' | 'rejected' | 'pending';
  created_at: Date | string;
}

function toChatMessage(row: DbChatRow): ChatMessage {
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    userRole: row.user_role,
    text: row.text,
    moderationStatus: row.moderation_status,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

const INSERT_CHAT_SQL = `WITH inserted AS (
   INSERT INTO chat_messages (user_id, match_id, text, moderation_status)
   VALUES ($1, $2, $3, $4)
   RETURNING id, match_id, user_id, text, moderation_status, created_at
 )
 SELECT
   i.id,
   i.match_id,
   i.user_id,
   u.name AS user_name,
   u.role AS user_role,
   i.text,
   i.moderation_status,
   i.created_at
 FROM inserted i
 INNER JOIN users u ON u.id = i.user_id`;

export interface ChatHistoryQuery {
  limit?: number;
  before?: string;
  beforeId?: string;
}

export const chatRepository = {
  async createWithClient(
    client: PoolClient,
    input: {
      userId: string;
      matchId: string;
      text: string;
      moderationStatus?: 'approved' | 'rejected' | 'pending';
    }
  ): Promise<ChatMessage> {
    const result = await client.query<DbChatRow>(INSERT_CHAT_SQL, [
      input.userId,
      input.matchId,
      input.text,
      input.moderationStatus ?? 'approved',
    ]);
    return toChatMessage(result.rows[0]);
  },

  async create(input: {
    userId: string;
    matchId: string;
    text: string;
    moderationStatus?: 'approved' | 'rejected' | 'pending';
  }): Promise<ChatMessage> {
    const result = await query<DbChatRow>(INSERT_CHAT_SQL, [
      input.userId,
      input.matchId,
      input.text,
      input.moderationStatus ?? 'approved',
    ]);
    return toChatMessage(result.rows[0]);
  },

  async listHistory(
    matchId: string,
    options: ChatHistoryQuery = {}
  ): Promise<{ messages: ChatMessage[]; pagination: ChatPagination }> {
    const limit = Math.min(100, Math.max(1, options.limit ?? 50));
    const fetchLimit = limit + 1;

    let result;
    if (options.before && options.beforeId) {
      result = await query<DbChatRow>(
        `SELECT
           c.id,
           c.match_id,
           c.user_id,
           u.name AS user_name,
           u.role AS user_role,
           c.text,
           c.moderation_status,
           c.created_at
         FROM chat_messages c
         INNER JOIN users u ON u.id = c.user_id
         WHERE c.match_id = $1
           AND c.moderation_status = 'approved'
           AND (c.created_at, c.id) < ($2::timestamptz, $3::uuid)
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT $4`,
        [matchId, options.before, options.beforeId, fetchLimit]
      );
    } else if (options.before) {
      result = await query<DbChatRow>(
        `SELECT
           c.id,
           c.match_id,
           c.user_id,
           u.name AS user_name,
           u.role AS user_role,
           c.text,
           c.moderation_status,
           c.created_at
         FROM chat_messages c
         INNER JOIN users u ON u.id = c.user_id
         WHERE c.match_id = $1
           AND c.moderation_status = 'approved'
           AND c.created_at < $2::timestamptz
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT $3`,
        [matchId, options.before, fetchLimit]
      );
    } else {
      result = await query<DbChatRow>(
        `SELECT
           c.id,
           c.match_id,
           c.user_id,
           u.name AS user_name,
           u.role AS user_role,
           c.text,
           c.moderation_status,
           c.created_at
         FROM chat_messages c
         INNER JOIN users u ON u.id = c.user_id
         WHERE c.match_id = $1
           AND c.moderation_status = 'approved'
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT $2`,
        [matchId, fetchLimit]
      );
    }

    const hasMore = result.rows.length > limit;
    const pageRows = hasMore ? result.rows.slice(0, limit) : result.rows;
    const chronological = pageRows.reverse().map(toChatMessage);
    const oldest = chronological[0] ?? null;

    return {
      messages: chronological,
      pagination: {
        limit,
        hasMore,
        nextBefore: hasMore && oldest ? oldest.createdAt : null,
        nextBeforeId: hasMore && oldest ? oldest.id : null,
      },
    };
  },

  async listRecent(matchId: string, limit = 50): Promise<ChatMessage[]> {
    const history = await this.listHistory(matchId, { limit });
    return history.messages;
  },
};
