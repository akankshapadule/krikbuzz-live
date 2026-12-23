-- Krikbuzz Live Phase 9: Shared PostgreSQL Chat Rate Limiting & Chronological Chat Index
-- Additive and idempotent: preserves all existing tables and data from 001_init.sql.

CREATE TABLE IF NOT EXISTS chat_rate_limits (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_rate_limits_user_created
  ON chat_rate_limits (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_rate_limits_created
  ON chat_rate_limits (created_at);

CREATE INDEX IF NOT EXISTS idx_chat_messages_match_approved_created_id
  ON chat_messages (match_id, created_at DESC, id DESC)
  WHERE moderation_status = 'approved';
