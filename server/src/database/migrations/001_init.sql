-- Krikbuzz Live Phase 2 Initial PostgreSQL Schema
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(128) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(120) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role VARCHAR(16) NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users (LOWER(email));

CREATE TABLE IF NOT EXISTS matches (
  id VARCHAR(64) PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  team_a VARCHAR(16) NOT NULL,
  team_b VARCHAR(16) NOT NULL,
  team_a_name VARCHAR(100) NOT NULL,
  team_b_name VARCHAR(100) NOT NULL,
  team_a_color VARCHAR(16) NOT NULL DEFAULT '#38BDF8',
  team_b_color VARCHAR(16) NOT NULL DEFAULT '#FACC15',
  format VARCHAR(16) NOT NULL CHECK (format IN ('T20I', 'ODI', 'T20')),
  tournament VARCHAR(180) NOT NULL,
  venue VARCHAR(200) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'upcoming'
    CHECK (status IN ('upcoming', 'live', 'innings_break', 'completed')),
  total_overs INTEGER NOT NULL DEFAULT 20 CHECK (total_overs > 0),
  innings_count INTEGER NOT NULL DEFAULT 2 CHECK (innings_count BETWEEN 1 AND 2),
  toss VARCHAR(255) NOT NULL DEFAULT '',
  start_time VARCHAR(80) NOT NULL DEFAULT '',
  target_score INTEGER NULL,
  result_text TEXT NULL,
  current_innings INTEGER NOT NULL DEFAULT 1 CHECK (current_innings IN (1, 2)),
  batting_team_code VARCHAR(16) NOT NULL,
  bowling_team_code VARCHAR(16) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS balls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq BIGINT NOT NULL CHECK (seq > 0),
  innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
  over_number INTEGER NOT NULL CHECK (over_number >= 0),
  ball_number INTEGER NOT NULL CHECK (ball_number >= 0),
  batting_team VARCHAR(16) NOT NULL,
  bowling_team VARCHAR(16) NOT NULL,
  striker VARCHAR(120) NOT NULL,
  non_striker VARCHAR(120) NOT NULL,
  bowler VARCHAR(120) NOT NULL,
  runs_batter INTEGER NOT NULL DEFAULT 0 CHECK (runs_batter >= 0),
  runs_extras INTEGER NOT NULL DEFAULT 0 CHECK (runs_extras >= 0),
  total_runs INTEGER NOT NULL DEFAULT 0 CHECK (total_runs >= 0),
  extras_type VARCHAR(16) NULL CHECK (extras_type IN ('wide', 'noball', 'bye', 'legbye')),
  is_legal BOOLEAN NOT NULL DEFAULT TRUE,
  is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type VARCHAR(32) NULL,
  dismissed_player VARCHAR(120) NULL,
  fielder VARCHAR(120) NULL,
  commentary TEXT NULL,
  commentary_source VARCHAR(16) NULL CHECK (commentary_source IN ('ai', 'fallback', 'manual')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_balls_match_seq UNIQUE (match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls (match_id, seq ASC);
CREATE INDEX IF NOT EXISTS idx_balls_match_innings_over ON balls (match_id, innings, over_number);

CREATE TABLE IF NOT EXISTS predictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
  over_number INTEGER NOT NULL CHECK (over_number >= 1),
  bucket VARCHAR(8) NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points INTEGER NOT NULL DEFAULT 0 CHECK (points IN (0, 3, 10)),
  is_scored BOOLEAN NOT NULL DEFAULT FALSE,
  actual_runs INTEGER NULL CHECK (actual_runs IS NULL OR actual_runs >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_predictions_user_match_over UNIQUE (user_id, match_id, innings, over_number)
);

CREATE INDEX IF NOT EXISTS idx_predictions_match_user ON predictions (match_id, user_id);
CREATE INDEX IF NOT EXISTS idx_predictions_match_scored ON predictions (match_id, is_scored);

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
  moderation_status VARCHAR(16) NOT NULL DEFAULT 'approved'
    CHECK (moderation_status IN ('approved', 'rejected', 'pending')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_match_created ON chat_messages (match_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_commentary (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  ball_seq BIGINT NULL,
  innings INTEGER NULL CHECK (innings IS NULL OR innings IN (1, 2)),
  over_number INTEGER NULL CHECK (over_number IS NULL OR over_number >= 0),
  context_label VARCHAR(200) NULL,
  commentary TEXT NOT NULL,
  source VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (source IN ('ai', 'fallback', 'pending')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_ai_commentary_match_seq UNIQUE (match_id, ball_seq)
);

CREATE INDEX IF NOT EXISTS idx_ai_commentary_match_created ON ai_commentary (match_id, created_at DESC);
