# Architecture — Krikbuzz Live

## System Overview

```mermaid
flowchart LR
    subgraph Clients["Mobile & Desktop Web Clients (PWA)"]
        UI["React 19 SPA + Service Worker"]
        Voice["Web Speech API (Voice Q&A)"]
        Notif["Push / Wicket Alerts"]
    end

    LB["Nginx / Edge LB\n(HTTP + WS Upgrade)"]

    subgraph Nodes["Stateless App Nodes (G1 Horizontal Scale)"]
        A1["Node 22 + Express + ws\n(Instance 1 + Simulator)"]
        A2["Node 22 + Express + ws\n(Instance 2)"]
    end

    Redis[("Redis Pub/Sub\nchannel: krikbuzz:events")]
    DB[("SQLite (WAL Mode)\nusers · matches · balls ·\npredictions · chat · summaries")]
    LLM["LLM Provider\n(Gemini / Groq / OpenRouter)\n+ Grounding Verifier"]

    UI <-->|"REST /api/* & WSS /ws"| LB
    Voice --> UI
    LB <--> A1
    LB <--> A2
    A1 <--> Redis
    A2 <--> Redis
    A1 <--> DB
    A2 <--> DB
    A1 -.->|"Async non-blocking"| LLM
    A2 -.->|"Ask / Moderation"| LLM
```

---

## Data Model

All state is persisted in SQLite (`WAL` mode with foreign keys enabled):

| Table | Primary Key | Key Columns & Constraints |
|---|---|---|
| `users` | `id` | `email UNIQUE`, `name`, `password_hash` (`scrypt` salt:hash), `role CHECK ('fan','admin')` |
| `matches` | `id` | `title`, `format`, `total_overs`, `team_a/b`, `toss`, `status`, `cycle`, `next_seq` |
| `balls` | `(match_id, seq)` | `cycle`, `innings`, `over_num`, `ball_in_over`, `is_legal`, `runs_batter`, `runs_extras`, `extra_type`, `is_wicket`, `score_runs/wickets`, `overs_display`, `run_rate`, `commentary`, `commentary_source` |
| `predictions` | `id` | `UNIQUE (match_id, cycle, user_id, innings, over_num)`, `bucket CHECK ('0-5','6-10','11+')`, `actual_runs`, `actual_bucket`, `points`, `status` |
| `chat_messages` | `id` | `match_id`, `user_id`, `user_name`, `user_role`, `text`, `created_at` |
| `innings_summaries` | `(match_id, cycle, innings)` | `total_runs`, `wickets`, `headline`, `highlights_json` (3 strings), `source` |
| `push_subscriptions` | `endpoint` | `user_id`, `match_id`, `keys_json`, `created_at` |

### Why `next_seq` Never Resets on Match Loop
The always-live `demo` match loops forever by incrementing `cycle` while keeping `seq` **strictly monotonically increasing**. This means:
- Any reconnecting client sending `?since=<old_seq>` always sees ascending `seq` values with zero collisions.
- Scoreboard computation rebuilds accurately from balls belonging to the current `cycle`.
- Old cycles are pruned beyond the last 4 cycles to keep disk storage bounded.

---

## Zero-Drop Reconnect & Replay Protocol (Walkthrough Q1)

```mermaid
sequenceDiagram
    participant C as Reconnecting Fan Client
    participant WS as MatchWebSocketHub (/ws)
    participant DB as SQLite (balls)
    participant Bus as EventBus / Redis

    C->>WS: Connect /ws?matchId=demo&since=14
    Note over WS: Mark client.replaying = true<br/>Buffer any live broadcast frames
    WS->>DB: SELECT * FROM balls WHERE match_id='demo' AND seq > 14 ORDER BY seq ASC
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

---

## AI Anti-Hallucination Guardrails (Walkthrough Q2)

1. **Data-first context**: Before calling any LLM, `buildMatchFacts()` computes exact batting, bowling, extras, fall of wickets, run rates, target, and over summaries directly from stored ball rows.
2. **Pre-LLM scope gate**: `detectOutOfScope()` immediately refuses questions the stored ball data cannot answer (weather, pitch reports, career/historical stats, player salaries/ages, future win predictions, officials/crowd).
3. **Strict system prompt**: Instructs the LLM to answer using ONLY the supplied JSON facts and prefix unanswerable questions with `CANNOT_ANSWER:`.
4. **Post-LLM numeric grounding verifier (`verifyNumbersGrounded`)**: Extracts every numeric token (`\b\d+(?:\.\d+)?\b`) from the generated commentary, Q&A answer, or innings summary and checks it exists inside the grounded facts JSON (or the user's question). If **any** ungrounded number appears, the output is rejected and replaced by the deterministic SQL/stats-computed answer.
5. **Non-blocking commentary**: Commentary generation runs asynchronously **after** the ball is persisted and broadcast over WebSocket. When the LLM finishes, the DB row is updated and a `{ type: "commentary", seq, commentary }` patch event is broadcast.
6. **Deterministic fallback**: Even without an API key or during provider outages/rate limits, commentary, Q&A, moderation, and innings summaries stay accurate and responsive.

---

## Key Trade-Offs

| Decision | Trade-off Chosen | Why |
|---|---|---|
| **Built-in `node:sqlite` (WAL)** | Single-file DB vs managed Postgres | Zero native build steps, zero external DB outage risk on free tiers, very fast reads/writes. Swappable to Postgres behind `KrikbuzzDB` methods for multi-host production. |
| **Native `ws` vs Socket.IO** | Fewer built-in abstractions vs lean protocol | Matches exact `/ws?matchId=<id>&since=<seq>` contract, minimal wire overhead, pre-serialized JSON string fan-out once per event. |
| **In-memory sliding window rate limiter** | Fast O(1) per-node check vs Redis Lua script | Ideal for single-instance demo; swap to Redis `ZADD`/`ZCARD` when scaling past 1 write node. |
| **Rules + LLM chat moderation** | Deterministic filter first, LLM second | Catches obvious/obfuscated profanity in < 1 ms even without API keys; LLM catches nuanced harassment when configured. |
| **Monorepo single-host deploy** | Express serves REST + WS + static Vite SPA | Eliminates CORS/WS-origin mismatches, simplifies uptime monitoring, and keeps the live demo reliable. |

---

## What Breaks First at 100,000 Concurrent Fans? (Walkthrough Q3)

1. **Single-node WebSocket fan-out & memory (First bottleneck)**
   - 100k concurrent TCP/TLS sockets exceed a single Node process's comfortable heap/FD/event-loop budget (~10–25k active sockets/node) and iterating over 100k sockets synchronously on every ball stalls the event loop (tail latency spikes past 1 s).
   - **Fix**: Shard across 8–12 stateless WS gateway nodes (or Go/uWebSockets/managed fan-out like Cloudflare Durable Objects/Ably), keep Redis Streams or NATS JetStream pub/sub for event distribution, and batch writes in micro-chunks (`setImmediate`).
2. **SQLite write lock & shared file contention (Second bottleneck)**
   - Multiple app nodes writing predictions/chat/balls concurrently to a single SQLite file hit `SQLITE_BUSY` write serialization and cannot share disk safely across availability zones.
   - **Fix**: Move primary storage to **PostgreSQL** (with read replicas + PgBouncer connection pooling) and cache immutable ball replay windows (`since=<seq>`) in **Redis Sorted Sets / Streams** (`XRANGE`) so reconnect storms don't hammer the database.
3. **Reconnect thundering herd (Third bottleneck)**
   - If a mobile tower drops 10k fans at once, all reconnect simultaneously sending `?since=<seq>`.
   - **Fix**: Client exponential backoff + random jitter, serve replay slices from Redis Streams in memory, and coalesce scoreboard snapshots every 250 ms at the edge.
4. **LLM API rate limits & cost (Fourth bottleneck)**
   - Calling an LLM per ball is fine (1 call / 2.5 s), *not* per fan — but 100k fans hitting `/ask` or `/chat` simultaneously would instantly hit provider RPM/TPM limits.
   - **Fix**: Semantic/normalized Q&A cache (TTL = current `seq`), rate limit `/ask` per user, run fast local moderation classifier before escalating ambiguous messages to an LLM, and push commentary once per match via pub/sub.
5. **In-memory chat rate limiter**
   - Stops enforcing accurately across multiple nodes once load balanced.
   - **Fix**: Move sliding-window limiter to Redis Lua script or edge WAF.
