# Architecture — Krikbuzz Live

> **Live Deployment:** https://kribuzz-puru.onrender.com  
> **Repository:** https://github.com/msingh7763/kribuzz  
> **Runtime:** Node.js `>= 22.5.0` (built-in `node:sqlite`), Express 5, native `ws`, React 19 + Vite, optional Redis pub/sub

---

## 1. System Overview

```mermaid
flowchart LR
    subgraph Clients["Mobile & Desktop Web Clients (PWA)"]
        UI["React 19 SPA + Service Worker\n(offline shell + localStorage cache)"]
        Voice["Web Speech API\n(client-side voice Q&A, en-IN)"]
        Notif["Wicket Alerts\n(Service Worker notifications)"]
    end

    LB["Nginx / Render Edge LB\n(HTTP + WSS Upgrade)"]

    subgraph Nodes["Stateless App Nodes (G1 Horizontal Scale)"]
        A1["Node 22 + Express 5 + ws\n(Instance 1 + Simulator)"]
        A2["Node 22 + Express 5 + ws\n(Instance 2)"]
    end

    Redis[("Redis Pub/Sub\nchannel: krikbuzz:events")]
    DB[("SQLite (WAL Mode)\nusers · matches · balls ·\npredictions · chat · summaries · push")]
    LLM["LLM Provider\n(Gemini 3.5 Flash-Lite / Groq / OpenRouter)\n+ Grounding Verifier"]

    UI <-->|"REST /api/* & WSS /ws"| LB
    Voice --> UI
    Notif --> UI
    LB <--> A1
    LB <--> A2
    A1 <--> Redis
    A2 <--> Redis
    A1 <--> DB
    A2 <--> DB
    A1 -.->|"Async non-blocking"| LLM
    A2 -.->|"Grounded /ask & Moderation"| LLM
```

---

## 2. Repository & Module Map

```text
server/
  index.ts       Express 5 + HTTP server + security headers + static SPA serving + graceful shutdown
  config.ts      Zero-dependency .env loader, LLM provider auto-detection (default: gemini-3.5-flash-lite)
  db.ts          KrikbuzzDB over built-in node:sqlite (WAL mode, FK constraints, migrations, seed data)
  auth.ts        scrypt salted password hashing, HS256 JWT sign/verify (timingSafeEqual), RBAC middleware
  cricket.ts     Deterministic cricket math (legal-balls overs, RR/RRR, SR, econ, buckets, buildMatchFacts)
  simulator.ts   Live ball loop (<= 3s), sync DB persist + WS broadcast, prediction scoring, async AI hooks
  pubsub.ts      MatchEventBus (auto-switches between Redis pub/sub and in-memory EventEmitter)
  ws.ts          MatchWebSocketHub (/ws?matchId=<id>&since=<seq>), replay buffering, single-pass fan-out
  ai.ts          LLM client + status logging, scope gate, numeric grounding verifier, moderation, summaries
  rateLimit.ts   SlidingWindowRateLimiter (5 published msgs / 10s + 20 attempts / 10s flood shield)
  routes.ts      All REST endpoints (/api/health, /auth/*, /matches/*, /predictions, /chat, /ask, /simulate)

shared/
  types.ts       Shared TypeScript contracts for REST payloads, WS frames, scoreboard, and AI responses

src/
  api.ts         Typed API client + localStorage auth & offline scoreboard snapshot cache
  useMatchSocket.ts  Reconnecting WebSocket hook with exponential backoff and seq tracking
  pwa.ts         Service Worker registration & local wicket notification trigger
  components/    Scoreboard, Scorecard, BallFeed, Predictions, FanChat, AskMatch, AdminPanel, AuthModal

public/
  sw.js          Network-first /api/matches cache + offline app-shell fallback
  manifest.webmanifest  PWA install metadata

tests/
  unit.test.ts       8 unit tests (cricket math, auth/JWT, grounding guard, out-of-scope, moderation)
  contract.test.ts   End-to-end REST & WS contract suite
  loadtest.mjs       50+ concurrent WebSocket fan-out latency & reconnect replay verifier
```

---

## 3. Data Model (SQLite WAL)

All state persists in SQLite (`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;`):

| Table | Primary Key | Key Columns & Constraints |
|---|---|---|
| `users` | `id` | `email UNIQUE`, `name`, `password_hash` (`scrypt` salt:hash), `role CHECK ('fan','admin')` |
| `matches` | `id` | `title`, `format`, `total_overs`, `team_a/b`, `toss`, `status`, `cycle`, `next_seq` |
| `balls` | `(match_id, seq)` | `cycle`, `innings`, `over_num`, `ball_in_over`, `is_legal`, `runs_batter`, `runs_extras`, `extra_type`, `is_wicket`, `score_runs/wickets`, `overs_display`, `run_rate`, `commentary`, `commentary_source` |
| `predictions` | `id` | `UNIQUE (match_id, cycle, user_id, innings, over_num)`, `bucket CHECK ('0-5','6-10','11+')`, `actual_runs`, `actual_bucket`, `points`, `status` |
| `chat_messages` | `id` | `match_id`, `user_id`, `user_name`, `user_role`, `text`, `created_at` (retains latest 500/match) |
| `innings_summaries` | `(match_id, cycle, innings)` | `total_runs`, `wickets`, `headline`, `highlights_json` (exactly 3 strings), `source` |
| `push_subscriptions` | `endpoint` | `user_id`, `match_id`, `keys_json`, `created_at` |

### Why `next_seq` Never Resets on Match Loop
The always-live `demo` match loops forever by incrementing `cycle` while keeping `seq` **strictly monotonically increasing**:
- Any reconnecting client sending `?since=<old_seq>` always sees ascending `seq` values with zero collisions.
- Scoreboard computation rebuilds accurately from balls belonging to the active `cycle`.
- Old cycles beyond the latest 4 are pruned to keep disk usage bounded (`server/db.ts`).
- `predictions` enforces uniqueness per `(match_id, cycle, user_id, innings, over_num)` **atomically in SQLite**, preventing double-click race conditions and returning HTTP `409`.

---

## 4. Zero-Drop Reconnect & Replay Protocol (Walkthrough Q1)

```mermaid
sequenceDiagram
    participant C as Reconnecting Fan Client
    participant WS as MatchWebSocketHub (/ws)
    participant DB as SQLite (balls)
    participant Bus as EventBus / Redis

    C->>WS: Connect /ws?matchId=demo&since=14
    Note over WS: Mark client.replaying = true<br/>Buffer any live broadcast frames
    WS->>DB: SELECT * FROM balls WHERE match_id='demo' AND seq > 14 ORDER BY seq ASC LIMIT 1000
    DB-->>WS: Balls [15, 16, 17]
    WS-->>C: { type: "snapshot", latestSeq: 17, replayCount: 3 }
    WS-->>C: { type: "ball", seq: 15 }
    WS-->>C: { type: "ball", seq: 16 }
    WS-->>C: { type: "ball", seq: 17 }
    Note over Bus,WS: Live ball seq=18 arrived during replay (buffered!)
    Note over WS: Mark client.replaying = false<br/>Flush buffer where seq > lastSentBallSeq (17)
    WS-->>C: { type: "ball", seq: 18 }
    Note over C: Client sees [15, 16, 17, 18] in exact order,<br/>zero gaps and zero duplicates.
```

### Fan-Out Optimization
- `broadcastLocal()` in `server/ws.ts` runs `JSON.stringify(payload)` **once per event** and writes the pre-serialized frame to every open socket in the room.
- `perMessageDeflate: false` avoids per-socket compression CPU overhead during bursts.
- A 25-second ping/pong heartbeat removes stale sockets cleanly.
- Client hook `src/useMatchSocket.ts` tracks `lastSeqRef` and reconnects with exponential backoff passing `?since=${lastSeqRef.current}`.

---

## 5. Non-Blocking Live Pipeline & Grounded AI Guardrails (Walkthrough Q2)

### Delivery Pipeline (`server/simulator.ts`)
```mermaid
sequenceDiagram
    participant Sim as BallSimulator
    participant DB as SQLite WAL
    participant Bus as EventBus / WS
    participant AI as Gemini LLM

    Sim->>DB: 1. insertBall(ball) [synchronous]
    Sim->>Bus: 2. publish(ball) + publish(scoreboard) [instant, deterministic text]
    opt Over completed
        Sim->>DB: 3. Score pending predictions (10 / 3 / 0)
        Sim->>Bus: publish(prediction_scored + leaderboard)
    end
    opt Innings ended
        Sim--)AI: 4. generateInningsSummary() [async, 3 highlights]
        AI-->>DB: saveInningsSummary()
        AI-->>Bus: publish(innings_summary)
    end
    Sim--)AI: 5. generateBallCommentary(ball) [async, never blocks feed]
    AI-->>DB: updateBallCommentary(seq, commentary, 'llm')
    AI-->>Bus: publish({ type: "commentary", seq, commentary, source: "llm" })
```

### Anti-Hallucination & Safety Layers (`server/ai.ts`)
1. **Data-first context:** `buildMatchFacts()` computes exact batting, bowling, extras, fall of wickets, run rates, target, and over summaries directly from stored ball rows before any LLM call.
2. **Pre-LLM scope gate:** `detectOutOfScope()` immediately refuses questions the stored ball data cannot answer (weather, pitch reports, career/historical stats, player bio/salaries, future win predictions, officials/crowd) — zero latency, zero wasted tokens.
3. **Strict system prompt:** Instructs the LLM to answer using ONLY the supplied JSON facts and prefix unanswerable questions with `CANNOT_ANSWER:`.
4. **Post-LLM numeric grounding verifier (`verifyNumbersGrounded`):** Extracts every numeric token (`\b\d+(?:\.\d+)?\b`) from generated commentary, Q&A answers, or innings summaries and checks each exists inside the grounded facts JSON (or the user's question). On `/ask`, `allowCricketLiterals = false` for strict checking. If **any** ungrounded number appears, the output is rejected and replaced by the deterministic SQL-computed answer.
5. **Non-blocking commentary & honest status:** Seeded boot balls (`triggerAsyncAi = false`) are labeled `'deterministic'` immediately rather than staying `'pending'`. Live balls are enriched asynchronously after broadcast.
6. **Observability & deterministic fallback:** Non-2xx LLM HTTP responses log concise warnings (status code + model name, never API keys) and fall back seamlessly to deterministic generation within `LLM_TIMEOUT_MS` (default `4500` ms).
7. **Provider auto-detection (`server/config.ts`):** Priority order `GEMINI_API_KEY` (default `gemini-3.5-flash-lite`) → `GROQ_API_KEY` → `OPENROUTER_API_KEY` → `LLM_API_KEY` (any OpenAI-compatible endpoint).

---

## 6. Security, Auth & Moderation

- **Password storage (`server/auth.ts`):** Node built-in `scryptSync` with a 16-byte random salt per user; verification uses `crypto.timingSafeEqual`.
- **JWT auth (`server/auth.ts`):** HS256 signed token with explicit header algorithm validation (blocks `alg: none`), constant-time signature check, 7-day TTL.
- **RBAC (`server/routes.ts`):** Public `/api/auth/signup` always assigns `'fan'` role (ignores client-supplied roles). Admin endpoints (`/api/matches/:id/simulate`) enforce `requireAuth` (`401`) + `requireRole('admin')` (`403`).
- **Two-tier chat moderation & rate limiting (`server/routes.ts`, `server/rateLimit.ts`):**
  1. Flood shield: `20 attempts / 10s` protects LLM quota before moderation runs.
  2. Obfuscation-aware rule filter (`0→o`, `1→i`, `3→e`, `4→a`, `5→s`, `@→a`, `$→s`, strips `*`, collapses repeats) catches profanity/threats in `< 1 ms`, returning HTTP `422` without consuming valid chat slots; clean messages escalate to optional LLM moderation.
  3. Published rate limiter: `5 published messages / 10s` per user per match → HTTP `429` with `Retry-After`.
- **HTTP security headers (`server/index.ts`):** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: microphone=(self)`.

---

## 7. Multi-Instance Scaling & Deployment

### Single-Host Production (Render — `render.yaml`)
- `buildCommand: npm ci --include=dev && npm run build` (ensures Vite & TypeScript install even when `NODE_ENV=production`)
- `NODE_VERSION: "22.20.0"` (guarantees built-in `node:sqlite`)
- `startCommand: npm start` serving `/api/*`, `/ws`, and static `dist/client` from one origin
- Auto-generated `JWT_SECRET`, health check at `/api/health`

### Multi-Instance Redis Demo (`docker-compose.yml`)
- `redis` (`redis:7-alpine`) — pub/sub broker on channel `krikbuzz:events`
- `app-1` — runs the live simulator (`SIMULATOR_ENABLED=true`) and publishes events to Redis
- `app-2` — simulator disabled (`SIMULATOR_ENABLED=false`), fans out every event received from Redis to its local WS clients
- `nginx` (`nginx:1.27-alpine`) — `least_conn` upstream + HTTP/1.1 WebSocket upgrade proxy on `:8080`
- Graceful degradation: if Redis is unreachable, `MatchEventBus` falls back automatically to in-memory `EventEmitter` (`server/pubsub.ts`).

---

## 8. Key Trade-Offs

| Decision | Trade-off Chosen | Why |
|---|---|---|
| **Built-in `node:sqlite` (WAL)** | Single-file DB vs managed Postgres | Zero native build steps, zero external DB outage risk on free tiers, fast reads/writes. Isolated behind `KrikbuzzDB` for clean Postgres migration. |
| **Native `ws` vs Socket.IO** | Fewer abstractions vs lean protocol | Matches exact `/ws?matchId=<id>&since=<seq>` contract, minimal wire overhead, pre-serialized JSON fan-out. |
| **In-memory sliding window limiter** | Fast O(1) per-node vs Redis Lua | Ideal for single-instance demo; swap to Redis `ZADD`/`ZCARD` when scaling past 1 node. |
| **Rules + LLM chat moderation** | Fast local filter first, LLM second | Catches obvious/obfuscated abuse in `< 1 ms` even offline; LLM catches nuanced harassment when configured. |
| **Monorepo single-host deploy** | Express serves REST + WS + static SPA | Eliminates CORS/WS-origin mismatches and keeps deployment simple and reliable. |

---

## 9. What Breaks First at 100,000 Concurrent Fans? (Walkthrough Q3)

1. **Single-node WebSocket fan-out & memory (First bottleneck)**
   - 100k concurrent TLS sockets exceed a single Node process's comfortable heap/FD/event-loop budget (~10–25k active sockets/node); synchronous iteration stalls tail latency past 1 s.
   - **Fix:** Shard across 8–12 stateless WS gateway nodes (or Go/uWebSockets/edge fan-out like Cloudflare Durable Objects), connect via Redis Streams or NATS JetStream, and micro-batch writes.
2. **SQLite write lock & local file contention (Second bottleneck)**
   - Multiple app nodes writing predictions/chat/balls concurrently hit `SQLITE_BUSY` and cannot share disk across availability zones.
   - **Fix:** Migrate `KrikbuzzDB` to **PostgreSQL** (read replicas + PgBouncer pooling) and serve hot replay windows (`since=<seq>`) from **Redis Sorted Sets / Streams** (`XRANGE`).
3. **Reconnect thundering herd (Third bottleneck)**
   - If a mobile tower drops 10k fans at once, all reconnect simultaneously sending `?since=<seq>`.
   - **Fix:** Add random **jitter** to client exponential backoff, serve replays from Redis memory, and coalesce scoreboard broadcasts every 250 ms.
4. **LLM API rate limits & cost (Fourth bottleneck)**
   - 1 call / 2.5 s for commentary is cheap; 100k fans calling `/ask` or `/chat` simultaneously exhausts RPM/TPM limits.
   - **Fix:** Cache `/ask` responses keyed by `(normalizedQuestion, currentSeq)`, rate limit `/ask` per user/IP, and keep local rule-based moderation ahead of LLM escalation.
5. **In-memory chat rate limiter (Fifth bottleneck)**
   - Per-node memory stops enforcing globally once load balanced.
   - **Fix:** Move sliding-window limiter to a Redis Lua script or edge WAF.
