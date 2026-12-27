# Krikbuzz Live 🏏

### Real-Time Cricket Match Centre with AI

Krikbuzz Live is a full-stack cricket match centre that delivers live scores, ball-by-ball updates, match predictions, leaderboards, fan chat, and AI-powered match insights.

The project focuses on reliable real-time delivery, persistent match data, secure user access, reconnect replay, and AI responses grounded in match context.

## 🚀 Live Application

- **Frontend:** https://krikbuzz-live-web-xplu.onrender.com
- **Backend API:** https://krikbuzz-live-4xty.onrender.com
- **Health Check:** https://krikbuzz-live-4xty.onrender.com/api/health
- **Readiness Check:** https://krikbuzz-live-4xty.onrender.com/api/health/ready

## 🛠️ Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| Backend | Node.js, Express, TypeScript |
| Database | PostgreSQL, Supabase |
| Real-time | WebSockets |
| Authentication | JWT, bcrypt |
| AI | Google Gemini |
| Validation | Zod |
| Testing | Automated unit and integration tests |
| Deployment | Render + Supabase |

## ✨ Features

### Live Match Centre
- Live scoreboard and ball-by-ball feed
- Automatic cricket match simulator
- Real-time score and match-state broadcasting
- Sequence-based event ordering
- Reconnect replay for missed updates
- Match reset and replay synchronization

### Predictions and Leaderboard
- Predict runs scored in an over
- Prediction buckets: 0–5, 6–10, and 11+
- Database-backed prediction storage
- Duplicate prediction protection
- Automatic prediction scoring
- Leaderboard rankings

### Fan Community
- Authenticated fan chat
- Message validation and moderation
- Gemini-powered moderation
- Backend rate limiting
- Persisted chat messages

### AI Match Insights
- Match-grounded AI commentary
- Ask the Match assistant
- Context-aware cricket questions
- AI response validation
- Verified fallback responses when AI generation is unavailable
- Honest refusal for questions unsupported by available match context

### Authentication and Security
- JWT bearer authentication
- bcrypt password hashing
- Fan and admin roles
- Backend role-based authorization
- Protected admin simulation endpoint
- Request validation and rate limiting
- Environment-based secrets and configuration

## 🏗️ Architecture

The application uses a layered full-stack architecture.

**Frontend:** React and TypeScript render match information, predictions, chat, and AI features.

**Backend:** Express APIs handle authentication, match logic, validation, prediction scoring, moderation, and database operations.

**Database:** PostgreSQL stores users, matches, ball events, predictions, chat messages, and AI commentary.

**Real-time delivery:** WebSocket connections deliver committed match events to connected clients. Sequence numbers support replay and synchronization after reconnection.

**AI integration:** Gemini provides commentary, match Q&A, and moderation assistance. Match data remains controlled by the backend, with validation and fallback safeguards around AI output.

See `ARCHITECTURE.md` for the detailed architecture, data model, and engineering trade-offs.

## 🔄 Real-Time Event Flow

1. A match delivery is processed by the backend.
2. Match state and ball event are persisted in PostgreSQL.
3. The database transaction commits.
4. The WebSocket publisher broadcasts the committed event.
5. Connected clients update their scoreboard and ball feed.
6. Reconnecting clients use sequence-based replay to recover missed events.

The application avoids broadcasting uncommitted match events.

## 🗄️ Database Design

The PostgreSQL schema includes:

- `users` — accounts, password hashes, and roles
- `matches` — match metadata and current state
- `balls` — persistent ball-by-ball events and sequence numbers
- `predictions` — user predictions and scoring status
- `chat_messages` — persisted fan messages and moderation status
- `ai_commentary` — match-linked commentary records

Database constraints and transactions help protect consistency and prevent duplicate records.

## 🔌 API Overview

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | Backend health |
| `GET /api/health/ready` | Database readiness |
| `POST /api/auth/signup` | User registration |
| `POST /api/auth/login` | User login |
| `GET /api/matches` | List matches |
| `GET /api/matches/:id` | Match and scoreboard |
| `GET /api/matches/:id/balls` | Ball event history |
| `POST /api/matches/:id/predictions` | Submit prediction |
| `GET /api/matches/:id/leaderboard` | Leaderboard |
| `POST /api/matches/:id/chat` | Submit chat message |
| `POST /api/matches/:id/ask` | Ask match-related questions |
| `POST /api/matches/:id/simulate` | Admin-only manual simulation |
| `WS /ws?matchId=:id&since=:seq` | Real-time updates and replay |

## 🧪 Testing and Verification

The project has undergone automated testing, build validation, and live deployment checks.

Recorded Phase 23 results:

- 15/15 test files passed
- 143/143 automated tests passed
- Backend production build successful
- Frontend production build successful
- TypeScript check completed without errors
- PostgreSQL readiness verified on the deployed backend
- Gemini commentary and moderation integration verified
- 50 concurrent WebSocket clients tested
- 50/50 clients received tested ball updates
- No dropped, duplicate, or out-of-order events in the recorded load test
- Broadcast latency p95 approximately 42 ms

These results describe the tested configuration and workload, not a guarantee of performance at every scale.

## ⚙️ Local Setup

### Prerequisites
- Node.js
- npm
- PostgreSQL
- Google Gemini API key for AI features

### Installation

```bash
git clone https://github.com/akankshapadule/krikbuzz-live.git
cd krikbuzz-live
npm install
```

Configure your environment using `.env.example`. Set the required database connection, JWT secret, admin bootstrap configuration, and AI settings.

Never commit real credentials or API keys.

### Database Setup

```bash
npm run db:migrate
npm run db:seed
```

### Development

```bash
npm run dev:server
npm run dev
```

### Testing and Build

```bash
npm test
npm run lint
npm run build:server
npm run build
```

Refer to `DEPLOYMENT.md` for production deployment configuration and instructions.

## ⚠️ Known Limitations

- The recorded concurrent WebSocket load test covered 50 clients, not 100,000.
- The current deployment uses a single backend instance.
- WebSocket fan-out across multiple instances requires shared event distribution such as Redis Pub/Sub or another messaging system.
- Production scalability requires further load testing and distributed infrastructure.
- AI responses depend on API availability, quotas, and available match context.

## 🔮 Future Improvements

- Horizontally scalable WebSocket gateways
- Shared event distribution with Redis Pub/Sub or NATS
- Larger concurrent-user load testing
- More production monitoring and observability
- Expanded automated end-to-end testing
- Improved distributed caching and database scaling

## 👩‍💻 Developer

**Akanksha Padule**

Full Stack Developer | React | TypeScript | Node.js | PostgreSQL | WebSockets | AI Integration

GitHub: https://github.com/akankshapadule

---

Krikbuzz Live demonstrates how a full-stack application can combine persistent cricket data, real-time event delivery, secure APIs, and AI-assisted match experiences.
