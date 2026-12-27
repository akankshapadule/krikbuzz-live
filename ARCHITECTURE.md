# Krikbuzz Live — System Architecture

## 1. Overview

Krikbuzz Live is a full-stack, real-time cricket match centre with AI-powered features.

The system combines a React frontend, Express backend, PostgreSQL database, WebSocket event delivery, and Google Gemini integration.

The main architectural goals are:

- Deliver live match updates to connected users.
- Persist match events and maintain consistent match state.
- Recover missed events after client reconnection.
- Provide secure authentication and role-based authorization.
- Integrate AI commentary and match Q&A without treating AI as the source of truth for scores.
- Maintain reliable behavior when AI services are unavailable.

## 2. Technology Stack

| Component | Technology | Responsibility |
|---|---|---|
| Frontend | React | UI and interactive components |
| Language | TypeScript | Type safety across application code |
| Frontend Build | Vite | Development server and production build |
| Backend | Node.js | Application runtime |
| API Framework | Express | HTTP endpoints and middleware |
| Database | PostgreSQL | Persistent application and match data |
| Database Hosting | Supabase | Managed PostgreSQL |
| Real-Time Communication | WebSockets | Live event delivery and replay |
| Authentication | JWT | Authenticated API access |
| Password Security | bcrypt | Password hashing |
| AI Integration | Google Gemini | Commentary, match Q&A, and moderation |
| Deployment | Render | Frontend and backend hosting |

## 3. High-Level Architecture

```mermaid
flowchart TD
    U[Fan / Admin] --> FE[React + TypeScript Frontend]

    FE --> REST[Express REST API]
    FE <--> WS[WebSocket Connection]

    REST --> AUTH[Authentication and Authorization]
    REST --> MATCH[Match and Prediction Services]
    REST --> CHAT[Fan Chat and Moderation]
    REST --> AI[AI Integration Service]

    MATCH --> DB[(PostgreSQL / Supabase)]
    CHAT --> DB
    AUTH --> DB
    AI --> GEMINI[Google Gemini API]
    AI --> DB

    MATCH --> PUB[WebSocket Event Publisher]
    PUB --> WS

    WS --> FE
    DB --> FE
```

### Architecture Layers

**Frontend Layer**

The React frontend displays match scores, ball events, predictions, leaderboards, fan chat, and AI features. It communicates with the backend through REST APIs and WebSockets.

**Backend Layer**

The Express backend handles authentication, validation, business logic, match simulation, prediction processing, chat moderation, and AI integration.

**Persistence Layer**

PostgreSQL stores persistent application data, match state, ball events, predictions, user information, and chat records.

**Real-Time Layer**

WebSockets deliver match events to connected clients. Sequence-based replay supports synchronization after reconnecting.

**AI Layer**

Gemini generates match-related commentary and answers questions using available context. Backend validation and fallback logic help prevent unsupported AI responses from becoming authoritative match information.

## 4. Real-Time Match Event Flow

The real-time system follows a persistence-first event delivery approach.

```mermaid
sequenceDiagram
    participant S as Match Service
    participant DB as PostgreSQL
    participant P as WebSocket Publisher
    participant C as Connected Clients

    S->>DB: Process ball and update match state
    DB-->>S: Transaction committed
    S->>P: Publish committed event
    P->>C: Broadcast ball event
    C->>C: Update scoreboard and feed
```

### Event Processing

1. The backend receives or processes a match delivery.
2. The match service updates the match state and stores the ball event.
3. The database transaction commits.
4. The backend publishes the committed event.
5. Connected WebSocket clients receive the update.
6. The frontend updates the scoreboard and ball-by-ball feed.

The database remains the persistent source of match data. WebSockets are used for event delivery rather than replacing database persistence.

## 5. WebSocket Synchronization and Replay

Live cricket events must remain ordered and recoverable.

The application uses sequence information to identify the order of match events.

### Reconnection Flow

```mermaid
flowchart TD
    A[Client connects] --> B[Request connection with last sequence]
    B --> C{Missed events available?}
    C -->|Yes| D[Send replay events in order]
    C -->|No| E[Continue live delivery]
    D --> F[Complete replay synchronization]
    F --> E
    E --> G[Receive new live events]
```

### Replay Responsibilities

- Identify the last sequence received by the client.
- Recover available missed events.
- Preserve event ordering.
- Synchronize the client before normal live delivery continues.
- Reduce duplicate or out-of-order event processing.

Replay helps reconnecting users recover missed match updates without relying only on a fresh page reload.

## 6. Database Model

The application uses PostgreSQL for persistent relational data.

### Logical Entities

| Entity | Responsibility |
|---|---|
| Users | User identity, password hash, and role |
| Matches | Match metadata and current match state |
| Ball Events | Ball-by-ball history and event sequencing |
| Predictions | User predictions and scoring information |
| Chat Messages | Fan messages and moderation status |
| AI Commentary | Match-related generated commentary |

### Data Integrity

The backend and database use validation, transactions, and appropriate constraints to help maintain consistency.

Important integrity requirements include:

- Match events must remain associated with their match.
- Predictions must be associated with the correct user and match context.
- Duplicate prediction submissions must be prevented.
- Match state and ball event persistence must remain consistent.
- Passwords must not be stored in plain text.

The exact table names and constraints are defined by the implemented database schema.

## 7. Authentication and Authorization

Krikbuzz Live uses JWT-based authentication and bcrypt password hashing.

### Authentication Flow

1. A user registers or logs in through the backend.
2. The backend verifies credentials.
3. Passwords are stored using bcrypt hashing.
4. The backend issues an authentication token.
5. The client sends the token with protected requests.
6. The backend verifies the token before processing authenticated operations.

### Authorization

Authentication identifies the user. Authorization determines what the user is allowed to do.

The backend checks user roles before permitting sensitive operations.

Examples include:

- Fans accessing normal match and community features.
- Authenticated users submitting predictions.
- Administrators accessing protected match simulation and administrative functions.

Authorization is enforced by the backend rather than relying only on frontend visibility controls.

## 8. Prediction Processing

The prediction system allows users to predict the runs scored in an over.

### Prediction Buckets

- 0–5 runs
- 6–10 runs
- 11 or more runs

### Processing Flow

1. The user submits a prediction.
2. The backend validates the request and user.
3. Duplicate submissions are checked and prevented.
4. The prediction is stored in PostgreSQL.
5. Once the over is completed, the system evaluates the prediction against the actual result.
6. Points are calculated according to the scoring rules.
7. The leaderboard displays accumulated results.

Transactions and database safeguards help protect prediction consistency under concurrent requests.

## 9. AI Integration

Google Gemini is integrated into the application for:

- Match-grounded AI commentary
- Ask the Match question answering
- Fan chat moderation

### AI Request Flow

```mermaid
flowchart TD
    A[User action or match event] --> B[Backend prepares match context]
    B --> C[AI service request]
    C --> D{AI response valid and available?}
    D -->|Yes| E[Validate and process response]
    D -->|No| F[Verified fallback or refusal]
    E --> G[Return or persist response]
    F --> G
```

### AI Safety and Reliability

- AI does not control the authoritative scoreboard.
- Match information is supplied through application context.
- Responses are validated where required.
- Unsupported questions can receive a refusal instead of fabricated information.
- Fallback behavior helps maintain availability during AI failures or quota limits.
- Moderation checks are performed through the backend before chat messages are accepted and broadcast.

## 10. API and Real-Time Contract

The backend provides HTTP endpoints for application operations and WebSocket communication for live events.

### Main API Responsibilities

| API Area | Responsibility |
|---|---|
| Health | Backend health and readiness |
| Authentication | Registration and login |
| Matches | Match listings and match details |
| Ball Events | Ball history and scoreboard information |
| Predictions | Prediction submission and results |
| Leaderboard | User ranking |
| Fan Chat | Message submission and moderation |
| Ask the Match | Match-related AI questions |
| Administration | Protected simulation and management operations |

The exact route definitions and request/response contracts are maintained in the backend source code and API documentation.

### WebSocket Responsibilities

- Live event broadcasting
- Match-specific event delivery
- Sequence-based synchronization
- Reconnect replay
- Recovery of missed match updates

## 11. Testing and Reliability

The project has undergone automated testing, build validation, and live deployment verification.

Recorded Phase 23 results:

- 15/15 test files passed
- 143/143 automated tests passed
- Backend production build successful
- Frontend production build successful
- TypeScript check completed without errors
- Live PostgreSQL readiness verified
- Gemini commentary and moderation integration verified
- 50 concurrent WebSocket clients tested
- All 50 clients received the tested ball updates
- No dropped, duplicated, or out-of-order events in the recorded load test
- Broadcast latency p95 approximately 42 milliseconds

These results represent the recorded test configuration and workload. They do not establish support for 100,000 concurrent users.

## 12. Deployment Architecture

The deployed application consists of:

**Frontend**

https://krikbuzz-live-web-xplu.onrender.com

**Backend**

https://krikbuzz-live-4xty.onrender.com

**Database**

Managed PostgreSQL hosted through Supabase.

The frontend communicates with the backend using REST APIs and WebSockets. The backend accesses PostgreSQL and integrates with Gemini through server-side configuration.

Secrets and API keys are configured through deployment environment variables and should never be committed to the public repository.

## 13. Engineering Trade-Offs

### REST APIs and WebSockets

REST APIs are suitable for request-response operations such as login, fetching match details, and submitting predictions.

WebSockets are more suitable for server-initiated live updates because clients do not need to continuously poll for every new ball.

### PostgreSQL

PostgreSQL provides persistent relational storage, transaction support, and database constraints. These features are useful for match state, user records, prediction consistency, and event history.

### AI Integration

Using Gemini provides language generation and question answering without training a custom model. The trade-off is external API dependency, latency, quota limitations, and the need for context validation and fallback behavior.

### Persistence Before Broadcast

Persisting match events before broadcasting helps ensure that live clients receive events representing committed match state. The trade-off is that database processing adds latency before event delivery.

## 14. Known Limitations and Future Scaling

The current deployment is a single backend instance and has been tested with 50 concurrent WebSocket clients.

It has not been verified for 100,000 concurrent users.

### Scaling Improvements

To support significantly higher traffic, future work would include:

- Horizontal scaling of WebSocket gateways
- Shared event distribution using Redis Pub/Sub, NATS, or Kafka
- Load balancing across backend instances
- Distributed caching for frequently accessed match data
- Bounded and controlled replay traffic
- PostgreSQL connection pooling and read replicas
- Distributed rate limiting and shared application state
- Monitoring and large-scale load testing

These changes would help remove single-instance limitations and improve reliability at larger scale.

## 15. Conclusion

Krikbuzz Live demonstrates a full-stack real-time cricket application combining React, Express, PostgreSQL, WebSockets, secure authentication, prediction processing, fan community features, and AI-assisted match experiences.

The architecture prioritizes persistent data, reliable event delivery, backend authorization, and AI responses grounded in available match context.

The project has verified functionality and performance at its tested scale, while larger distributed deployment remains a future engineering improvement.

---

**Developer:** Akanksha Padule

**Project:** Krikbuzz Live — Real-Time Cricket Match Centre with AI
