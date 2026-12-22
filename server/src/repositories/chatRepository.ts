import { query } from '../config/database.ts';
import type { ChatMessage, UserRole } from '../../../src/types/contract.ts';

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

export const chatRepository = {
  async create(input: {
    userId: string;
    matchId: string;
    text: string;
    moderationStatus?: 'approved' | 'rejected' | 'pending';
  }): Promise<ChatMessage> {
    const result = await query<DbChatRow>(
      `WITH inserted AS (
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
       INNER JOIN users u ON u.id = i.user_id`,
      [input.userId, input.matchId, input.text, input.moderationStatus ?? 'approved']
    );
    return toChatMessage(result.rows[0]);
  },

  async listRecent(matchId: string, limit = 50): Promise<ChatMessage[]> {
    const result = await query<DbChatRow>(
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
       WHERE c.match_id = $1 AND c.moderation_status = 'approved'
       ORDER BY c.created_at DESC
       LIMIT $2`,
      [matchId, limit]
    );
    return result.rows.reverse().map(toChatMessage);
  },
};
