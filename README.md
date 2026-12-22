# Krikbuzz Live

Mobile-first real-time cricket match centre built with **React + TypeScript + Vite**, **Node.js + Express**, and **PostgreSQL**.

> **Current Stage:** Phase 2 complete (Express API, PostgreSQL schema/migrations/seeds, bcrypt + JWT auth, role enforcement, frontend Live/Preview separation, automated API contract & domain unit tests).
> **Note:** No PostgreSQL instance is provisioned in the sandbox container, so live database execution remains unverified until `DATABASE_URL` is configured.

## Architecture

### Frontend (`src/`)
- Hash-routed React SPA preserving all 11 views: `#/home`, `#/matches`, `#/match`, `#/predictions`, `#/leaderboard`, `#/community`, `#/ask`, `#/admin`, `#/settings`, `#/login`, `#/signup`.
- Pure cricket domain engine (`src/domain/cricket.ts`) computing legal-ball overs, run rates, scorecards, partnerships, extras, fall of wickets, prediction buckets, and sequence deduplication.
- Clean separation between **Live Mode** (real Express + PostgreSQL endpoints) and **Preview Mode** (explicit local demo data in `src/services/previewData.ts`). Never silently falls back to mock data when Live Mode encounters an error.
- Auth bearer tokens are kept strictly in JavaScript memory (`src/services/storage.ts`), never in `localStorage`.

### Backend (`server/src/`)
- `config/`: Zod-validated environment config (`env.ts`) and `pg` connection pool (`database.ts`) with transactions and graceful shutdown.
- `database/`: Versioned SQL migration (`migrations/001_init.sql`), transactional migrator (`migrate.ts`), idempotent match seed (`seeds/seedMatches.ts`), and protected admin bootstrap script (`bootstrapAdmin.ts`).
- `repositories/`: Parameterized SQL repositories for `users`, `matches`, `balls`, `predictions`, and `chat_messages`.
- `services/`: Business logic for auth, match replay, predictions/leaderboard, chat, and grounded match Q&A.
- `middleware/`: JWT Bearer auth, role authorization, Zod validation, Helmet/CORS/rate limiting, and safe centralized error handling.
- `controllers/` & `routes/`: Exact backend contract routers.

## PostgreSQL Schema (`001_init.sql`)
- `users`: UUID PK, `name`, unique `email`, `password_hash`, `role` (`fan` | `admin`, default `fan`), timestamps.
- `matches`: String PK (`demo` seeded), teams, format, tournament, venue, status, overs, innings metadata.
- `balls`: UUID PK, `match_id` FK, `seq BIGINT`, innings/over/ball, batter/bowler, runs/extras/wicket fields, `UNIQUE(match_id, seq)`, indexed `(match_id, seq)`.
- `predictions`: UUID PK, `user_id` FK, `match_id` FK, `innings`, `over_number`, `bucket` (`0-5` | `6-10` | `11+`), `points`, `is_scored`, `UNIQUE(user_id, match_id, innings, over_number)`.
- `chat_messages`: UUID PK, `user_id` FK, `match_id` FK, `text`, `moderation_status`.
- `ai_commentary`: UUID PK, `match_id` FK, `ball_seq`, `commentary`, `source`.

## Environment Variables (`.env.example`)
Copy `.env.example` to `.env` and populate values (never commit real secrets):
```env
NODE_ENV=development
PORT=3001
CLIENT_ORIGIN=http://localhost:3000
DATABASE_URL=postgres://user:pass@localhost:5432/krikbuzz
JWT_SECRET=replace-with-32+-char-random-secret
JWT_EXPIRES_IN=1d
BCRYPT_ROUNDS=12
ADMIN_BOOTSTRAP_SECRET=replace-with-16+-char-random-secret
```

## Setup & Commands

```bash
# 1. Run versioned PostgreSQL migrations
npm run db:migrate

# 2. Seed matches (includes match ID "demo")
npm run db:seed

# 3. Bootstrap first admin account (never hardcoded)
ADMIN_SETUP_TOKEN="<matches ADMIN_BOOTSTRAP_SECRET>" \
ADMIN_EMAIL="admin@example.com" \
ADMIN_PASSWORD="StrongAdminPassword123" \
ADMIN_NAME="Match Operator" \
npm run admin:bootstrap

# 4. Start Express backend (port 3001)
npm run dev:server

# 5. Start Vite frontend (port 3000, proxies /api -> localhost:3001)
npm run dev

# 6. Run automated tests, TypeScript check, and production build
npm test
npm run lint
npm run build
```

## API Contract
- `GET /api/health` → `{ "status": "ok" }`
- `GET /api/health/ready` → PostgreSQL connectivity check (`200` / `503`)
- `POST /api/auth/signup` → `{ token, user }` (forces `fan` role)
- `POST /api/auth/login` → `{ token, user }`
- `GET /api/matches` → `{ matches: [...] }`
- `GET /api/matches/:id/balls?since=<seq>` → `{ balls: [...] }`
- `POST /api/matches/:id/predictions` → authenticated, unique per user/match/innings/over
- `GET /api/matches/:id/leaderboard` → database-aggregated rankings
- `POST /api/matches/:id/chat` → authenticated, rate-limited 5 messages / 10 seconds
- `POST /api/matches/:id/ask` → deterministic answer from persisted balls (no fabrication)
- `POST /api/matches/:id/simulate` → admin-only (`401` unauth, `403` fan, `501` until Phase 3 simulator)

## Production Deployment (Option A: Supabase + Render / Railway)
See **[DEPLOYMENT.md](./DEPLOYMENT.md)** for full instructions, environment variables, Render Blueprint (`render.yaml`), Railway config (`railway.json`), production build/migration commands (`npm run build:server`, `npm run db:migrate:prod`, `npm run db:seed:prod`, `npm run start:server:prod`), CORS, `VITE_API_BASE_URL` / `VITE_WS_BASE_URL`, and secure admin bootstrap.

## Remaining Limitations (Phase 2)
- Live PostgreSQL connection, migrations, seeds, and DB-backed integration tests have **not** been executed in this sandbox because `DATABASE_URL` is not available here. Complete deployment verification via `DEPLOYMENT.md` before Phase 3.
- Continuous 3-second match simulator, WebSocket hub (`/ws?matchId=<id>&since=<seq>`), and gap-free reconnect replay are scheduled for **Phase 3**.
- Gemini AI ball commentary, AI chat moderation (`422`), and natural-language Ask the Match are scheduled for later phases.
- Redis Pub/Sub multi-instance scaling and Docker/load testing are scheduled for later phases.

## Next Phase
**Phase 3 — Always-Running Cricket Simulator, Persistent Ball Events, Real-Time WebSocket Hub, Sequence Numbers & Gap-Free Reconnect Replay.**
