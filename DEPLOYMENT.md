# Krikbuzz Live — External Backend Deployment Guide (Supabase PostgreSQL)

This guide covers deploying the **Express + TypeScript backend** to **Render** or **Railway** while keeping your database on **Supabase PostgreSQL** and preserving the React/Vite frontend (including its strict Preview Mode vs. Live Mode separation).

> **Important honesty note:** Live PostgreSQL migrations, seeds, and end-to-end DB auth tests have **not** been executed in the AI Studio sandbox because `DATABASE_URL` is not injected into this container. Complete Steps 4–6 against your deployed service before starting Phase 3.

---

## Architecture Overview

```
React / Vite Frontend (AI Studio or Static Host)
  │  uses public VITE_API_BASE_URL (https://...)
  │  uses public VITE_WS_BASE_URL  (wss://..., Phase 3)
  ▼
Express API Server (Render or Railway, binds 0.0.0.0:$PORT)
  │  strict verified TLS (rejectUnauthorized: true)
  │  server-side secrets only (DATABASE_URL, JWT_SECRET, ADMIN_BOOTSTRAP_SECRET)
  ▼
Supabase PostgreSQL (Session Pooler recommended for IPv4 hosts)
```

- **No secrets in frontend env vars.** Never prefix `DATABASE_URL`, `JWT_SECRET`, `ADMIN_BOOTSTRAP_SECRET`, or `DATABASE_SSL_CA` with `VITE_`.
- **No silent fallback.** If the deployed API is unreachable or misconfigured, Live Mode surfaces an error; Preview Mode runs only when explicitly selected or when no backend is available on initial load.
- **Compiled production output.** `npm run build:server` bundles the backend and database scripts into `dist-server/` and copies `server/src/database/migrations/` so production runs with plain `node` (`dist-server/server.js`) without needing `tsx` at runtime.

---

## 1. Supabase PostgreSQL Connection String Setup

1. Open your Supabase project → **Connect** (or **Project Settings → Database**).
2. Choose the **Session pooler** URI (port `5432`, host like `aws-0-<region>.pooler.supabase.com`) — **recommended for Render and Railway**, because many PaaS containers use IPv4-only egress while Supabase's direct `db.<ref>.supabase.co` endpoint is IPv6-only by default.
   - *(Alternatively, Transaction pooler port `6543` also works with standard parameterized `pg` queries used in Phase 2.)*
3. Append `?sslmode=require` (or copy the URI as provided; the backend automatically enforces verified TLS for `*.supabase.co` and `*.pooler.supabase.com` hosts).
4. **TLS behavior (`server/src/config/database.ts`):**
   - `rejectUnauthorized: true` is always enforced on Supabase and remote PostgreSQL hosts.
   - `sslmode=disable` is explicitly rejected for Supabase connections.
   - `DATABASE_SSL_CA` is **optional** — leave it unset unless your PostgreSQL TLS connection explicitly fails with an untrusted/self-signed CA error. If needed, paste the Supabase Root CA PEM certificate into `DATABASE_SSL_CA`.

---

## 2. Environment Variables (Backend Service)

Configure these as server-side secrets/environment variables in **Render** or **Railway**. Never commit them to Git.

| Variable | Required | Description |
| --- | --- | --- |
| `NODE_ENV` | Yes | Set to `production`. Enables strict startup checks for `DATABASE_URL` and `JWT_SECRET`. |
| `DATABASE_URL` | Yes | Supabase PostgreSQL connection string (Session Pooler recommended). |
| `JWT_SECRET` | Yes | Random string, **minimum 32 characters** (e.g. `openssl rand -hex 32`). |
| `ADMIN_BOOTSTRAP_SECRET` | Yes (for admin setup) | Random string, **minimum 16 characters** (e.g. `openssl rand -hex 24`). Required only when running `admin:bootstrap:prod`. |
| `CLIENT_ORIGIN` | Yes | Comma-separated allowed frontend origin(s), no wildcard `*`. Example: `https://ais-pre-rmyq5zohrnv77y7hkz43by-747692240989.asia-southeast1.run.app,https://ais-dev-rmyq5zohrnv77y7hkz43by-747692240989.asia-southeast1.run.app` (trailing slashes are stripped automatically). |
| `PORT` | Managed by host | Render and Railway inject `PORT` automatically. The server binds to `0.0.0.0:$PORT` (defaults to `3001` locally). |
| `JWT_EXPIRES_IN` | Optional | Defaults to `1d`. |
| `BCRYPT_ROUNDS` | Optional | Defaults to `12` (valid range `4`–`15`). |
| `DATABASE_SSL_CA` | Optional | Leave empty unless TLS verification requires a custom CA PEM certificate. |
| `AUTO_SIMULATE_ENABLED` | Optional | Defaults to `true` in `production`, `false` in `development`/`test`. Set `false` to pause continuous `demo` simulation. |
| `AUTO_SIMULATE_MATCH_ID` | Optional | Defaults to `demo`. |
| `AUTO_SIMULATE_INTERVAL_MS` | Optional | Defaults to `3000` (ms between deliveries). |
| `AUTO_SIMULATE_LOOP_ON_COMPLETE` | Optional | Defaults to `true` (resets and restarts `demo` automatically after completion). |

---

## 3. Deploy the Express Backend

### Option 1: Render (Blueprint or Manual Web Service)

This repository includes `render.yaml`.

**Via Blueprint:**
1. Push this repository to GitHub (confirm `.env` is **not** committed — it is ignored by `.gitignore`).
2. In Render → **New → Blueprint**, select the repository.
3. Render reads `render.yaml`:
   - Build command: `npm install --include=dev && npm run build:server`
   - Start command: `npm run start:server:prod`
   - Health check path: `/api/health`
4. Fill in the prompted `sync: false` secrets: `DATABASE_URL`, `JWT_SECRET`, `ADMIN_BOOTSTRAP_SECRET`, and `CLIENT_ORIGIN`. Leave `DATABASE_SSL_CA` blank unless needed.
5. Deploy and copy your service URL (e.g. `https://krikbuzz-live-api.onrender.com`).

*(Optional: this repo currently uses `bun.lock` rather than `package-lock.json`. After generating and committing `package-lock.json` via `npm install --package-lock-only`, you can tighten `npm install` to `npm ci` for deterministic installs.)*

### Option 2: Railway

This repository includes `railway.json`.

1. Push this repository to GitHub.
2. In Railway → **New Project → Deploy from GitHub repo**, select the repository.
3. Railway uses `railway.json`:
   - Build command: `npm install --include=dev && npm run build:server`
   - Start command: `npm run start:server:prod`
   - Health check path: `/api/health`
4. In the service **Variables** tab, add `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET`, `ADMIN_BOOTSTRAP_SECRET`, and `CLIENT_ORIGIN` (leave `DATABASE_SSL_CA` unset unless needed).
5. Generate a public domain under **Settings → Networking** (e.g. `https://krikbuzz-live-api.up.railway.app`).

---

## 4. Run Database Migrations & Seed Matches

Run these once from the deployed service shell (Render Shell / Railway CLI `railway run`) **or** from a trusted local machine with the production `DATABASE_URL` exported in your shell environment (never in a committed file):

```bash
# 1. Verify database schema migrations apply cleanly (idempotent)
npm run db:migrate:prod

# 2. Seed initial matches including match ID "demo" (idempotent, ON CONFLICT DO NOTHING)
npm run db:seed:prod
```

*(If running directly against TypeScript source locally, `npm run db:migrate` and `npm run db:seed` still work.)*

Expected tables created by `001_init.sql`:
- `schema_migrations`
- `users` (unique `email`, role check `fan` | `admin`)
- `matches` (seeded: `demo`, `eng-sa-odi`, `nz-pak-t20`)
- `balls` (`UNIQUE (match_id, seq)`, indexes on `(match_id, seq)` and `(match_id, innings, over_number)`)
- `predictions` (`UNIQUE (user_id, match_id, innings, over_number)`)
- `chat_messages`
- `ai_commentary` (`UNIQUE (match_id, ball_seq)`)

---

## 5. Verify Health, Readiness & Real Auth Against Supabase

Replace `<API_URL>` with your deployed Render/Railway HTTPS URL:

```bash
# Liveness (process up) -> 200 {"status":"ok"}
curl -i "<API_URL>/api/health"

# Readiness (real PostgreSQL SELECT 1) -> 200 {"status":"ok","database":"connected"}
curl -i "<API_URL>/api/health/ready"

# Seeded matches -> 200 {"matches":[...]} containing id="demo"
curl -s "<API_URL>/api/matches"
```

Then test real signup and login (use a disposable test email and delete that row in Supabase afterward):

```bash
curl -i -X POST "<API_URL>/api/auth/signup" \
  -H "Content-Type: application/json" \
  -d '{"name":"Smoke Test","email":"smoketest@example.com","password":"TestPassword123!"}'

curl -i -X POST "<API_URL>/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"smoketest@example.com","password":"TestPassword123!"}'
```

Verify in Supabase **Table Editor → `users`** that the test user row exists with a bcrypt `password_hash` and `role = 'fan'`, then delete the smoke-test row (leave seeded rows in `matches` untouched).

---

## 6. Secure One-Time Admin Bootstrap

Never hardcode admin credentials or allow public signup to pick `role: "admin"`. Run once from the backend shell (Render Shell or `railway run`) using strong credentials:

```bash
ADMIN_SETUP_TOKEN="<exact value of ADMIN_BOOTSTRAP_SECRET>" \
ADMIN_EMAIL="admin@yourdomain.com" \
ADMIN_PASSWORD="<10+ char strong password>" \
ADMIN_NAME="Krikbuzz Admin" \
npm run admin:bootstrap:prod
```

The script verifies `ADMIN_SETUP_TOKEN` with `crypto.timingSafeEqual`, refuses to run if an admin account already exists, and stores only a bcrypt hash. Remove `ADMIN_SETUP_TOKEN` / `ADMIN_PASSWORD` from your shell history after completion.

---

## 7. Frontend Configuration (`VITE_API_BASE_URL` & `VITE_WS_BASE_URL`)

Set only **public** URLs when building/serving the Vite frontend:

| Variable | Example Value | Purpose |
| --- | --- | --- |
| `VITE_API_BASE_URL` | `https://krikbuzz-live-api.onrender.com` | Base origin for REST calls in `src/services/apiClient.ts` (trailing slashes stripped automatically). Leave empty in local dev to use Vite's `/api` proxy → `http://localhost:3001`. |
| `VITE_WS_BASE_URL` | `wss://krikbuzz-live-api.onrender.com` | Base origin for WebSockets in `src/services/matchSocket.ts` (used in **Phase 3**; `https://` is normalized to `wss://` automatically). |

### Local Development
- Backend: `npm run dev:server` (listens on `http://0.0.0.0:3001`)
- Frontend: `npm run dev` (listens on `http://localhost:3000`, proxies `/api` to `http://localhost:3001`)
- `CLIENT_ORIGIN=http://localhost:3000`

### CORS & WebSocket Notes
- Set `CLIENT_ORIGIN` on the backend to match the exact frontend origin(s) (scheme + domain, comma-separated for dev/preview/prod domains). Disallowed origins return `403 Forbidden`.
- When deploying Phase 3 WebSockets (`/ws?matchId=<id>&since=<seq>`), Render and Railway terminate TLS automatically and upgrade HTTPS → `wss://` on the same service URL/port. Restrict WebSocket `Origin` checks against the same `CLIENT_ORIGIN` allowlist.

---

## Deployment-Ready Checklist

- [x] Express binds `0.0.0.0:$PORT` (supports host-injected `PORT`)
- [x] Production build compiles backend + copies SQL migrations (`npm run build:server` → `dist-server/`)
- [x] Production start & DB scripts use plain `node` (no `tsx` devDependency required at runtime)
- [x] Graceful `SIGINT` / `SIGTERM` shutdown closes HTTP server and PostgreSQL pool with bounded timeout
- [x] Strict verified TLS/SSL enforced for Supabase (`rejectUnauthorized: true`, `sslmode=disable` blocked)
- [x] `DATABASE_SSL_CA` remains optional
- [x] Strict `CLIENT_ORIGIN` CORS allowlist (trailing slashes normalized, `403` on rejected origin)
- [x] `GET /api/health` (liveness) and `GET /api/health/ready` (DB readiness) implemented without leaking secrets
- [x] Frontend normalizes `VITE_API_BASE_URL` and `VITE_WS_BASE_URL` with zero secrets in `VITE_*`
- [x] Preview Mode and Live Mode remain cleanly separated
- [x] `render.yaml` and `railway.json` added with no hardcoded credentials
- [ ] **Manual / Pending:** *(Optional)* Generate and commit `package-lock.json` if you later switch `render.yaml`/`railway.json` from `npm install --include=dev` to `npm ci --include=dev`
- [ ] **Manual / Pending:** Deploy Express service on Render or Railway with real Supabase `DATABASE_URL`, `JWT_SECRET`, `ADMIN_BOOTSTRAP_SECRET`, and `CLIENT_ORIGIN`
- [ ] **Manual / Pending:** Run `npm run db:migrate:prod` and `npm run db:seed:prod`
- [ ] **Manual / Pending:** Verify `GET /api/health/ready` returns `200 { "status": "ok", "database": "connected" }`
- [ ] **Manual / Pending:** Verify real signup/login persistence and clean up the smoke-test user
- [ ] **Manual / Pending:** Bootstrap initial admin account via `npm run admin:bootstrap:prod`

### Current Blockers Before Phase 3
1. Live Supabase PostgreSQL connection has not yet been verified because `DATABASE_URL` is not present in the AI Studio sandbox environment.
2. External Render/Railway backend deployment and live `/api/health/ready` + auth persistence checks have not yet been executed.
