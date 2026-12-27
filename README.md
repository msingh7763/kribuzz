# Krikbuzz Live — Real-Time Cricket Match Centre with AI

**Live Demo:** https://kribuzz-puru.onrender.com

A mobile-first, real-time cricket match centre built for live fan engagement: sub-second WebSocket fan-out, zero-drop sequence replay on reconnect, over-by-over predictions with automatic scoring & live leaderboard, rate-limited & AI-moderated fan chat, grounded AI commentary, grounded **"Ask the Match"** Q&A (with voice input), AI innings summaries, Redis pub/sub multi-instance scaling, and offline-capable PWA support with wicket push alerts.

---

## Features & Status

| ID        | Feature                   | Status | Details                                                                                                                                                                                                                                                            |
| --------- | ------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **M1**    | Auth & Roles              | Done   | `scrypt` salted hashing, HS256 JWT Bearer auth, server-enforced `fan` and `admin` roles. Public signup always creates `fan`.                                                                                                                                       |
| **M2**    | Live Feed & Data Model    | Done   | Persistent SQLite (`WAL` mode via Node 22 built-in `node:sqlite`), strictly increasing integer `seq` per match, legal-balls-only overs (`0.1`–`0.6`, `1.0`), exact run rate, batters, bowlers, extras, fall of wickets.                                            |
| **M3**    | Realtime WS + Replay      | Done   | Native WebSocket at `/ws?matchId=<id>&since=<seq>`. Pre-serialized single-pass room broadcast (< 5 ms for 50+ clients). Reconnecting clients receive every missed ball strictly in ascending `seq` order **before** any buffered live ball, deduplicated by `seq`. |
| **M4**    | Predictions & Leaderboard | Done   | `0-5`, `6-10`, `11+` run buckets. Locked once the over begins (`409`), unique per fan per over (`409`), auto-scored on over completion (`10` exact, `3` adjacent, `0` otherwise), live WS leaderboard updates.                                                     |
| **M5**    | Fan Chat + Moderation     | Done   | Realtime WS chat per match, sliding-window rate limit (`5 messages / 10 seconds` → HTTP `429`), multi-layer moderation (obfuscation-aware rules + optional LLM check → HTTP `422`).                                                                                |
| **M6a**   | Async AI Commentary       | Done   | One-line commentary generated **after** the ball is stored & fanned out (never blocks live feed), strictly from ball JSON, verified against numeric hallucination.                                                                                                 |
| **M6b**   | Grounded "Ask the Match"  | Done   | Computes exact match facts from stored balls, refuses out-of-scope questions (weather, pitch, career stats, future predictions), runs post-generation numeric grounding verification on LLM responses.                                                             |
| **M7**    | Product Quality           | Done   | Mobile-first broadcast UI, tabular numerals, loading/empty/error states, ARIA live regions, keyboard focus rings, bottom nav on mobile, 2-column dashboard on desktop.                                                                                             |
| **G1**    | Redis Pub/Sub Scaling     | Done   | `MatchEventBus` switches seamlessly to Redis pub/sub when `REDIS_URL` is configured. Ready-to-run `docker-compose.yml` with **2 Node instances + Redis + Nginx WS load balancer**.                                                                                 |
| **G2**    | AI Innings Summary        | Done   | Automatically generated with **exactly 3 grounded highlights** at the end of every innings, persisted and pushed via WS.                                                                                                                                           |
| **Bonus** | PWA Offline Scorecard     | Done   | `manifest.webmanifest`, Service Worker (`sw.js`) shell + `/api/matches` cache, `localStorage` snapshot fallback, offline status banner.                                                                                                                            |
| **Bonus** | Wicket Push Alerts        | Done   | Notification permission toggle, Service Worker notifications on every live wicket, `POST /api/push/subscribe` endpoint.                                                                                                                                            |
| **Bonus** | Voice "Ask the Match"     | Done   | Web Speech API microphone input + optional Text-to-Speech read-aloud toggle.                                                                                                                                                                                       |

---

## Quick Start (Local)

**Prerequisites:** Node.js `>= 22.5.0` (built-in `node:sqlite`), npm.

```bash
# 1. Install dependencies
npm install

# 2. Configure environment (optional — works out of the box with grounded fallback AI)
cp .env.example .env

# 3. Run in development (API + WS on :4000, Vite UI on :5173)
npm run dev:all

# OR build and run the unified production server on :4000
npm run build
npm start
```

Open `http://localhost:4000` (production) or `http://localhost:5173` (dev).

The always-live `demo` match (`IND vs AUS · T5 Thriller`) starts automatically on boot and delivers a ball every **2.5 seconds** (under the 3 s requirement), looping forever with strictly increasing `seq`.

### Multi-Instance Redis Scaling Demo (G1)

```bash
docker compose up --build
```

Spins up `redis`, `app-1` (simulator + WS), `app-2` (WS subscriber), and `nginx` load balancer on `http://localhost:8080`.

---

## Seeded Test Logins

| Role      | Email                 | Password        | Capabilities                                                                   |
| --------- | --------------------- | --------------- | ------------------------------------------------------------------------------ |
| **Fan**   | `fan@krikbuzz.live`   | `FanPass123!`   | Predict overs, chat, ask AI, view scorecard. Blocked (`403`) on `/simulate`.   |
| **Admin** | `admin@krikbuzz.live` | `AdminPass123!` | Everything above + Admin Ball Simulator UI & `POST /api/matches/:id/simulate`. |

_(You can also sign up any new account — public signup always assigns the `fan` role.)_

---

## Required API & WebSocket Contract

| Method | Endpoint                             | Auth   | Notes                                                                            |
| ------ | ------------------------------------ | ------ | -------------------------------------------------------------------------------- |
| `GET`  | `/api/health`                        | Public | Returns `{ "status": "ok", instanceId, pubsub, aiProvider, wsConnections }`      |
| `POST` | `/api/auth/signup`                   | Public | `{ email, password, name }` → `201 { token, user }` (always `fan`)               |
| `POST` | `/api/auth/login`                    | Public | `{ email, password }` → `200 { token, user }`                                    |
| `GET`  | `/api/auth/me`                       | Bearer | Returns `{ user }`                                                               |
| `GET`  | `/api/matches`                       | Public | Lists matches with live summary scores                                           |
| `GET`  | `/api/matches/:id`                   | Public | Full match detail, scoreboard, recent balls                                      |
| `GET`  | `/api/matches/:id/balls?since=<seq>` | Public | `{ balls: [...] }` strictly after `seq`, ascending                               |
| `WS`   | `/ws?matchId=<id>&since=<seq>`       | Public | Sends `snapshot`, replays every missed `{ type: "ball", seq }`, then live events |
| `POST` | `/api/matches/:id/predictions`       | Bearer | `{ innings, over, bucket }` (`0-5` \| `6-10` \| `11+`)                           |
| `GET`  | `/api/matches/:id/predictions`       | Bearer | Logged-in user's predictions + `nextPredictableOver`                             |
| `GET`  | `/api/matches/:id/leaderboard`       | Public | Ranked fan leaderboard                                                           |
| `GET`  | `/api/matches/:id/chat`              | Public | Recent fan chat messages                                                         |
| `POST` | `/api/matches/:id/chat`              | Bearer | `{ text }` — rate limit `5/10s` (`429`), moderation block (`422`)                |
| `POST` | `/api/matches/:id/ask`               | Public | `{ question }` → `{ answer, grounded, refused, mode, factsUsed }`                |
| `POST` | `/api/matches/:id/simulate`          | Admin  | Inject ball(s), pause, resume, or reset cycle (`401`/`403` otherwise)            |

---

## Testing & Verification

```bash
# Unit tests: cricket math, overs, bucket scoring, JWT auth, moderation, numeric grounding guard
npm run test:unit

# End-to-end contract tests: auth/RBAC, sequenced balls, WS replay ordering,
# prediction lock/duplicate/scoring, chat 429 rate limit & 422 moderation, grounded ask/refusal
npm run test:contract

# Run both
npm test

# 50+ concurrent WebSocket client fan-out latency & reconnect replay verifier
TARGET_URL=http://localhost:4000 node tests/loadtest.mjs
```

---

## Environment Variables

See [`.env.example`](.env.example). Any **one** of `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, or `LLM_API_KEY` enables live LLM generation. Without a key (or if the provider errors/times out), Krikbuzz Live falls back seamlessly to its grounded deterministic AI engine so live feeds, Q&A, and tests stay reliable and hallucination-free.

---

## Deployment (Single Host, Free-Tier Friendly)

1. Push this repo to a **public** GitHub repository (verify `.env` and `data/` are ignored).
2. Connect the repo to **Render** (uses included `render.yaml`) or **Railway** / **Fly.io** (uses included `Dockerfile`).
3. Set `JWT_SECRET` (auto-generated on Render) and optionally `GEMINI_API_KEY` or `GROQ_API_KEY`.
4. Verify `GET /api/health` and live `wss://<your-host>/ws?matchId=demo&since=0` in an incognito browser window.

---

## AI Usage Log

This project was built with AI coding assistance (Gemini via Antigravity) for scaffolding, TypeScript implementation, test authoring, and documentation review. All architecture decisions, API contracts, replay ordering logic, grounding guardrails, and security checks were verified through automated unit, contract, and 50-client WebSocket load tests.
