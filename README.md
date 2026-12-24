# Krikbuzz Live — Real-Time AI Cricket Platform

**Krikbuzz Live** is a local-first, production-portable real-time cricket platform featuring an always-running 5-over live demo match, race-free WebSocket catch-up replay (`replaying → live`), over-by-over fan predictions with a strict next-up 3×3 scoring engine, Redis sliding-window rate-limited & fail-closed moderated fan chat, grounded AI commentary + **"Ask the Match"** Q&A with verifiable ball citations, auto innings summaries (G2), and horizontal multi-instance Redis Pub/Sub fan-out (G1).

---

## Quickstart (Local Development)

### Prerequisites
- **Node.js** 20+ (tested on Node v24) & **npm**
- **Docker** (running locally for Redis via `docker-compose.yml`)
- **Neon Postgres** connection string (dev branch recommended for local dev)

### 1. Clone & Configure Environment
Copy the environment template and fill in your `DATABASE_URL` and optional AI provider keys:

```bash
cp .env.example .env
cp client/.env.example client/.env
```

> **Zero-Rewrite Production Portability**: Every external dependency (Neon Postgres, Redis `redis://` or Upstash `rediss://`, OpenAI-compatible Smart/Fast/Moderation AI providers, CORS origins, `RUN_DEMO_SIMULATOR` leader toggle, and `VITE_API_URL`) is isolated behind `server/src/config/env.ts` and dedicated adapters. Switching from local Docker Redis + localhost to Upstash Redis + Railway/Vercel requires changing only `.env` values—zero code changes.

### 2. Start Local Redis via Docker
```bash
docker compose up -d redis
```
*(Optional: if port `6379` is already occupied locally, set `REDIS_HOST_PORT=6380` and `REDIS_URL=redis://localhost:6380` in `.env`.)*

### 3. Install Dependencies, Migrate & Seed Neon Postgres
```bash
npm install
npm run db:migrate
npm run db:seed
```

### 4. Run Backend & Frontend
In terminal 1 (Backend on `http://localhost:4000`, WebSocket on `ws://localhost:4000/ws`):
```bash
npm run dev:server
```

In terminal 2 (Frontend on `http://localhost:5173`):
```bash
npm run dev:client
```

Open **http://localhost:5173** (including in an **Incognito** window). The live `demo` match loads immediately with zero login required and ticks smoothly every 3 seconds.

### 5. Run Verification Suite & Builds
```bash
npm test         # Full unit, API integration, WS replay/race, 50-client load & G1 scaling suite
npm run typecheck
npm run build
```

---

## AI Configuration Guide (`.env.example`)

Krikbuzz Live never hardcodes a single LLM vendor. All AI calls go through a provider-agnostic OpenAI-compatible HTTP client (`server/src/config/ai.ts`) with optional primary-to-fallback failover on `429` / `5xx`:

| Tier | Env Variables | Used For | Active Primary / Fallback Defaults |
| --- | --- | --- | --- |
| **1. Smart / Intelligent Model** | `LLM_SMART_BASE_URL`, `LLM_SMART_API_KEY`, `LLM_SMART_MODEL` (+ `LLM_SMART_FALLBACK_*`) | **Ask the Match** (Stage 3 JSON Q&A) & **G2 Auto Innings Summary** | Primary: `openai/gpt-oss-120b` (Groq) → Fallback: `gemini-3.8-flash` (Gemini) |
| **2. Fast / Small Model** | `LLM_FAST_BASE_URL`, `LLM_FAST_API_KEY`, `LLM_FAST_MODEL` (+ `LLM_FAST_FALLBACK_*`) | Async 1-line **Ball Commentary** (Active-Viewer guarded + key-ball 10-RPM throttled) & Layer 2 `llm-fast` moderation | Primary: `openai/gpt-oss-20b` (Groq) → Fallback: `gemini-3.5-flash-lite` (Gemini) |
| **3. Chat & Question Moderation (Fail-Closed Layer 2)** | `MODERATION_PROVIDER`, `OPENAI_MODERATION_API_KEY`, `OPENAI_MODERATION_MODEL` | Layer 2 check after ~0ms Layer 1 (`obscenity` + English explicit/sexual + Romanized Hinglish + Devanagari Hindi) | `MODERATION_PROVIDER=llm-fast` (or `openai` `omni-moderation-latest` / `local-only`) |

> **Provider Tuning & Quota Protection**: `server/src/config/ai.ts` automatically sends `max_completion_tokens >= 512` and `reasoning_effort: "low"` for Groq `openai/gpt-oss-*` reasoning models (preventing empty-content truncation), strips unsupported penalty/reasoning parameters when failing over to Gemini (`generativelanguage.googleapis.com`), and smart-throttles live ball commentary to high-excitement deliveries (4s, 6s, wickets, extras, over-ending balls with a 6s cooldown) to preserve Groq's 10 RPM free-tier quota for **Ask the Match** and **Layer 2 Moderation**.
>
> **Offline / Zero-Key Safety**: When LLM API keys are left blank during offline testing, ball commentary, innings summaries, and Ask the Match fall back cleanly to deterministic grounded templates/aggregators—while still running through the exact same **Stage 4 Deterministic Verifier**.

---

## Seeded Test Logins (Incognito-Safe JWT Bearer Auth)

Startup seeding (`server/src/db/seed.ts`) idempotently ensures two deterministic accounts and two matches (`demo` and `ind-aus-t20`) exist in Neon:

| Role | Email | Password | Capabilities |
| --- | --- | --- | --- |
| **Fan** | `fan@krikbuzz.test` | `FanPass123!` | Over predictions, leaderboard participation, rate-limited moderated fan chat, Ask the Match |
| **Admin** | `admin@krikbuzz.test` | `AdminPass123!` | All Fan capabilities + **Admin Match Simulator** (`POST /api/matches/:id/simulate`) |

> Authentication uses `Authorization: Bearer <jwt>` headers only (stored in memory + safe `localStorage` fallback; zero third-party cookies).

---

## Feature Status Table

| ID | Feature | Status | Notes |
| --- | --- | --- | --- |
| **M1** | Always-Running Live Demo Match (`demo`) | ✅ Complete | 5-over authentic cricket rules, 3 rotating curated scripts, strict 3s rhythm across live/break/completed, monotonic `last_seq` + retention sweep |
| **M2** | Raw WebSocket Streaming & Race-Free Catch-Up Replay | ✅ Complete | Raw `ws` on `/ws?matchId=...&since=...`, Redis-first ZSET hot replay cache (`krikbuzz:balls:<id>` + `krikbuzz:meta:<id>`), `replaying → live` buffer state machine, 25s ping/pong, clean `1013`/`REPLAY_UNAVAILABLE` backoff |
| **M3** | Over-by-Over Predictions & Live Leaderboard | ✅ Complete | Strict next-up 3×3 scoring (`10 / 3 / 0`), lock on ANY first delivery (incl. Wide/No-Ball), unique DB constraint, partial-over & idempotent settlement |
| **M4** | Rate-Limited & Fail-Closed Moderated Fan Chat | ✅ Complete | Redis Lua sliding window (`5 msgs / 10s → 429`), upgraded Layer 1 (`obscenity` + English explicit/sexual + Romanized Hinglish + Devanagari Hindi) + Layer 2 `llm-fast` fail-closed moderation (`422` never saved/broadcast) |
| **M5** | Grounded AI Commentary & "Ask the Match" | ✅ Complete | Non-blocking async commentary with Active-Viewer + key-ball 10-RPM throttle; 4-stage Ask the Match pipeline (Groq `gpt-oss-120b` → Gemini `3.8-flash`) with Stage 4 numeric + citation verifier & clickable chips |
| **M6** | Auth, RBAC & Admin Match Simulation | ✅ Complete | Self-contained JWT + bcryptjs in Neon `users`, strict RBAC (`401`/`403`/`201`) on `/simulate`, single-writer pipeline + per-match distributed lock |
| **M7** | Mobile-First, Incognito-Safe UI & Documentation | ✅ Complete | Zero-login instant view, reserved header placeholder for Iteration 2 video clip, loading/empty/reconnect states, ARIA/keyboard support, `README.md` + `ARCHITECTURE.md` |
| **G1** | Horizontal Multi-Instance Scaling via Redis Pub/Sub | ✅ Complete | `RUN_DEMO_SIMULATOR` toggle + Redis leader lease, cross-instance `krikbuzz:match:<id>` Pub/Sub fan-out verified by automated 2-instance test |
| **G2** | Auto Innings Summaries | ✅ Complete | Async verified summaries persisted to `innings_summaries` & `matches`, broadcast via `innings_summary` WS frame on Innings 1 & 2 end |

---

## Exact HTTP & WebSocket Endpoints

| Method & Path | Auth | Summary |
| --- | --- | --- |
| `GET /api/health` | Public | Returns `{ status, db, redis, demoActive, instanceId }` |
| `POST /api/auth/signup` | Public | Creates `fan` account (`201`, duplicate `409`) |
| `POST /api/auth/login` | Public | Verifies credentials (`200`, invalid `401`) |
| `GET /api/matches` | Public | Lists all matches with live state |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Ordered balls (`cycleReset: true` if `since` is from an older cycle) |
| `POST /api/matches/:id/predictions` | Bearer JWT | Lock prediction `{ over, bucket }` (`201`, locked/duplicate `409`) |
| `GET /api/matches/:id/predictions` | Bearer JWT | Authenticated user's predictions for current match cycle |
| `GET /api/matches/:id/leaderboard` | Public | Points + exact/near hit rankings (cycle + all-time) |
| `GET /api/matches/:id/chat` | Public | Recent 50 approved chat messages (chronological) |
| `POST /api/matches/:id/chat` | Bearer JWT | Rate limit (`429`) → Fail-closed moderation (`422`) → Neon + WS (`201`) |
| `POST /api/matches/:id/ask` | Public / JWT | 4-stage grounded Q&A (`200`, abusive question `422`) |
| `POST /api/matches/:id/simulate` | Admin JWT | Admin delivery push (`401` / `403` / `201`) via single-writer lock |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Raw WebSocket stream with `replaying → live` catch-up protocol |

---

## AI Usage Log

| Area | Tool / Model Used | How It Was Used | Human / Automated Verification |
| --- | --- | --- | --- |
| Architecture & Code Implementation | Antigravity AI Assistant | Scaffolded monorepo, Drizzle schema, cricket engine, raw `ws` replay state machine, Redis Lua rate limiter, 4-stage AI verifier, React + Tailwind client, and Vitest test suite | Verified with `tsc --noEmit`, production `vite build` & `tsc` builds, Neon Postgres migrations, local Docker Redis, and full automated Vitest suite (unit, API integration, WS replay race, 50-client load, and 2-instance G1 scaling tests) |
| Runtime Ball Commentary & Ask the Match | Provider-agnostic OpenAI-compatible adapter (`LLM_FAST_*`, `LLM_SMART_*`) | Optional live LLM generation with automatic primary/fallback failover and deterministic Stage 4 citation & numeric reconciliation verification | Automated unit & integration tests validate citation existence, numeric drift rejection, single-retry recovery, and fail-closed `insufficient_evidence` refusal |
| Runtime Chat Moderation | Layer 1 local filter + Layer 2 (`openai` `omni-moderation-latest` or `llm-fast`) | Fail-closed abuse blocking before DB insert or WS broadcast | Automated tests confirm profanity/obfuscation returns `422` and never touches Neon DB or WebSocket listeners |
