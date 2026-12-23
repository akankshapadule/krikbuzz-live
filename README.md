# Krikbuzz Live

Mobile-first real-time cricket match centre built with **React + TypeScript + Vite**, **Node.js + Express**, and **PostgreSQL**.

> **Current Stage:** Phase 7 complete (Persistent cricket simulator, automatic continuous `demo` match loop every 3 seconds, native `ws` WebSocket hub with replay & rollover sync, PostgreSQL advisory-lock coordination, HS256 JWT auth, and admin-only manual simulation).
> **Note:** No PostgreSQL instance is provisioned in this sandbox container, so live Supabase/Render execution must be verified on your deployed environment.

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
- `services/`: Business logic for auth, match replay, persistent cricket simulation (`cricketSimulator.ts`), continuous demo auto-simulator (`autoSimulator.ts`), predictions/leaderboard, chat, and grounded match Q&A.
- `realtime/`: Post-commit publisher (`broadcaster.ts`) and native `ws` WebSocket hub (`wsHub.ts`) mounted at `/ws`.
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
AUTO_SIMULATE_ENABLED=true
AUTO_SIMULATE_MATCH_ID=demo
AUTO_SIMULATE_INTERVAL_MS=3000
AUTO_SIMULATE_LOOP_ON_COMPLETE=true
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
- `GET /api/matches/:id` → `{ match, scoreboard }`
- `GET /api/matches/:id/balls?since=<seq>` → `{ balls: [...] }`
- `POST /api/matches/:id/predictions` → authenticated, unique per user/match/innings/over
- `GET /api/matches/:id/leaderboard` → database-aggregated rankings
- `POST /api/matches/:id/chat` → authenticated, rate-limited 5 messages / 10 seconds
- `POST /api/matches/:id/ask` → deterministic answer from persisted balls (no fabrication)
- `POST /api/matches/:id/simulate` → admin-only manual single-ball simulation (`401` unauth, `403` fan, `409` completed, `201 { ball, match, scoreboard }`)
- `WS /ws?matchId=<id>&since=<seq>` → replay-before-live stream emitting `replay_start`, `ball`, `replay_end`, `match_state`, `match_reset`, `error`

## Automatic Continuous Live Match Simulator (Phase 7)

### Architecture
- **`server/src/services/autoSimulator.ts`** manages a process-wide singleton (`Symbol.for('krikbuzz.autoSimulator.instance')`) using chained `setTimeout` scheduling (never overlapping `setInterval`). Calling `start()` multiple times or reloading modules cannot spawn duplicate loops.
- **`matchService.simulateAutoTick()`** reuses the exact same `planNextDelivery` and `buildScoreboardSnapshot` logic as manual admin simulation inside a single PostgreSQL transaction:
  1. Acquires a transaction-scoped advisory lock (`pg_try_advisory_xact_lock`) derived deterministically from `matchId` — safe on both Supabase Session Pooler and Transaction Pooler.
  2. Locks the `matches` row (`SELECT ... FOR UPDATE`).
  3. Checks the latest persisted ball timestamp against `75%` of `AUTO_SIMULATE_INTERVAL_MS` so multiple instances do not double-emit inside the same cycle.
  4. Persists the ball with strictly increasing `seq` and updates `matches` state (`status`, innings, teams, target, result).
  5. Broadcasts `ball` + `match_state` through the WebSocket hub **strictly after PostgreSQL `COMMIT`**.
- **Endless Demo Loop:** When `demo` reaches `status = 'completed'` and `AUTO_SIMULATE_LOOP_ON_COMPLETE=true`, the next cycle atomically deletes only that match's `balls`, resets `matches` to a fresh `live` innings 1 matching the toss, and broadcasts `match_reset` after `COMMIT`. Connected clients clear and sync seamlessly without refreshing. Reconnecting clients holding a stale `since > maxSeq` also receive `match_reset` and replay cleanly from `0`. This keeps Supabase Free Tier table size bounded (~260 rows for `demo`).
- **Error Resilience:** Temporary database outages are logged with sanitized error messages (never leaking `DATABASE_URL` or passwords), retried with capped exponential backoff (max 15s), and never crash the server or broadcast uncommitted balls.

### Startup & Configuration
The simulator starts automatically when `server.ts` boots if `AUTO_SIMULATE_ENABLED` evaluates to `true` and `DATABASE_URL` is configured:

| Variable | Default | Purpose |
| --- | --- | --- |
| `AUTO_SIMULATE_ENABLED` | `true` in `production`, `false` in `development`/`test` | Enable/disable automatic simulation (`true`/`false`). |
| `AUTO_SIMULATE_MATCH_ID` | `demo` | Target match ID for continuous simulation. |
| `AUTO_SIMULATE_INTERVAL_MS` | `3000` | Delay between deliveries in milliseconds (`250`–`60000`). |
| `AUTO_SIMULATE_LOOP_ON_COMPLETE` | `true` | Automatically reset and restart the match after completion. |

To **disable** it on Render, set `AUTO_SIMULATE_ENABLED=false` in the Render Environment tab and redeploy. Preview Mode and ordinary `npm test` runs never start the loop automatically.

### Testing Locally
```bash
# Run automated unit & integration tests (includes auto-simulator tests)
npm test

# Type check and build server + frontend
npm run lint
npm run build:server
npm run build

# Run locally with live PostgreSQL + auto-simulator explicitly enabled
NODE_ENV=development AUTO_SIMULATE_ENABLED=true DATABASE_URL="<your-url>" npm run dev:server
```

### Verifying on Deployed Render + Supabase
1. Push to `main` on GitHub so Render rebuilds (`npm install --include=dev && npm run build:server`) and restarts (`npm run start:server:prod`).
2. Check **Render Logs** for:
   - `[auto-sim] Started continuous simulator for match "demo" (interval=3000ms, loop=true).`
   - Repeating `[auto-sim] match=demo seq=<N> ...` lines every ~3 seconds.
3. Open `https://krikbuzz-live-web-xplu.onrender.com` and confirm the `demo` scoreboard updates live every ~3 seconds without manual admin clicks or page refreshes.
4. Poll `GET https://krikbuzz-live-4xty.onrender.com/api/matches/demo` twice ~6 seconds apart and confirm `lastSeq` increases.
5. Confirm manual admin simulation (`POST /api/matches/demo/simulate` with an admin JWT) still returns `201`, and fan tokens still return `403`.

### Known Limitations
- **Multi-instance WebSocket fan-out:** The PostgreSQL advisory lock guarantees single-writer safety and prevents duplicate deliveries across multiple backend instances, **but** the in-memory `wsHub` only broadcasts directly to sockets connected to the instance that performed the commit. If scaling horizontally across >1 instance, add Redis Pub/Sub in a future phase so every instance relays committed events to its local sockets.
- **No AI commentary yet:** Auto-simulated deliveries use deterministic cricket commentary (`commentary_source = 'fallback'`).

## Production Deployment (Option A: Supabase + Render / Railway)
See **[DEPLOYMENT.md](./DEPLOYMENT.md)** for full instructions, environment variables, Render Blueprint (`render.yaml`), Railway config (`railway.json`), production build/migration commands (`npm run build:server`, `npm run db:migrate:prod`, `npm run db:seed:prod`, `npm run start:server:prod`), CORS, `VITE_API_BASE_URL` / `VITE_WS_BASE_URL`, and secure admin bootstrap.
