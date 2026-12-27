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

### 5. Production Start & Horizontal 2-Instance Scaling (G1)
```bash
npm run build
npm start   # Runs node server/dist/index.js bound to 0.0.0.0:$PORT (HTTP + raw WS)
```

To test horizontal G1 multi-instance Redis Pub/Sub fan-out locally:
- **Instance 1 (Leader)**: `PORT=4000 RUN_DEMO_SIMULATOR=true INSTANCE_ID=inst-1 npm start`
- **Instance 2 (Replica)**: `PORT=4001 RUN_DEMO_SIMULATOR=false INSTANCE_ID=inst-2 npm start`

Clients connected to Instance 2 receive every live ball, commentary update, chat message, and leaderboard update broadcast from Instance 1 via Redis Pub/Sub (`krikbuzz:match:<id>`) with zero duplicate demo ticks.

### 6. Run Verification Suite & Builds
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
| **1. Smart / Intelligent Model** | `LLM_SMART_BASE_URL`, `LLM_SMART_API_KEY`, `LLM_SMART_MODEL` (+ `LLM_SMART_FALLBACK_*`) | **Ask the Match** (Stage 3 JSON Q&A) & **G2 Auto Innings Summary + 3 Highlights** | Primary: `openai/gpt-oss-120b` (Groq) → Fallback: `qwen/qwen3.8-27b` (Groq) |
| **2. Fast / Small Model** | `LLM_FAST_BASE_URL`, `LLM_FAST_API_KEY`, `LLM_FAST_MODEL` (+ `LLM_FAST_FALLBACK_*`), `COMMENTARY_COOLDOWN_MS` | Async 1-line **Ball Commentary** (4s/6s/wickets + active-viewer guard + cooldown; wickets & Admin `/simulate` bypass cooldown) & Tier 2/3 safety fallback | Provider-agnostic (e.g., NVIDIA NIM `nemotron-3.5` or Groq `openai/gpt-oss-20b` → `openai/gpt-oss-safeguard-20b`) |
| **3. Chat & Question Moderation (Fail-Closed Layer 2 + Tier 3)** | `MODERATION_PROVIDER`, `OPENAI_MODERATION_API_KEY`, `OPENAI_MODERATION_MODEL` | Layer 2 check after ~0ms Layer 1 (`obscenity` + English explicit/sexual + Romanized Hinglish + Devanagari Hindi) | `MODERATION_PROVIDER=openai` (`omni-moderation-latest` + Tier 3 `llm-fast` gray-zone sports escalation) |
| **4. Web Push Wicket Alerts (Bonus 1)** | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | True Web Push OS notifications on every wicket (auto-prunes 410/404 stale subscriptions) | Generate locally via `npx web-push generate-vapid-keys` (never commit private key) |

> **Provider Tuning & Quota Protection**: `server/src/config/ai.ts` enforces `max_completion_tokens >= 512` (`>= 1024` for `qwen/qwen3.8-27b` JSON/Schema mode and NVIDIA NIM `integrate.api.nvidia.com` with `stream: false` and `reasoning_budget: 128`), `reasoning_effort: "low"` on Groq, preserves `openai/gpt-oss-safeguard-20b` (3 RPM free-tier cap) strictly for safety/moderation fallback, and throttles live ball commentary to high-excitement deliveries (wickets, sixes, fours with configurable `COMMENTARY_COOLDOWN_MS`, while wickets and Admin `/simulate` always bypass the cooldown).
>
> **Offline / Zero-Key Safety**: When LLM API keys are left blank during offline testing, ball commentary, innings summaries + 3 highlights, and Ask the Match fall back cleanly to deterministic grounded templates/aggregators—while still running through the exact same **Stage 4 Deterministic Verifier**.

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
| **M3** | Over-by-Over Predictions & Live Leaderboard | ✅ Complete | Strict next-up 3×3 scoring (`10 / 3 / 0`), lock on ANY first delivery (incl. Wide/No-Ball), **Over 5 → `Inn 2 · Over 1` / `Next Match · Over 1` lookahead pre-prediction**, unique DB constraint, partial-over settlement, live `predictions_scored` & `leaderboard_update` WS sync, persistent Leaderboard points across rollovers |
| **M4** | Rate-Limited & Fail-Closed Moderated Fan Chat | ✅ Complete | Redis Lua sliding window (`5 msgs / 10s → 429`), upgraded Layer 1 (`obscenity` + English explicit/sexual + Romanized Hinglish + Devanagari Hindi) + Layer 2 (`openai` `omni-moderation-latest` + Tier 3 `llm-fast` gray-zone escalation) fail-closed moderation (`422` never saved/broadcast) |
| **M5** | Grounded AI Commentary & "Ask the Match" | ✅ Complete | Non-blocking async commentary with Active-Viewer guard + configurable cooldown (wickets & Admin bypass); 4-stage Ask the Match pipeline with explicit `battingTeam`/`bowlingTeam` Stage 2 & Stage 4 enforcement, standard Cricbuzz `Ov X.Y · #<seq>` clickable chips |
| **M6** | Auth, RBAC & Admin Match Simulation | ✅ Complete | Self-contained JWT + bcryptjs in Neon `users`, strict RBAC (`401`/`403`/`201`) on `/simulate`, single-writer pipeline + per-match distributed lock, Admin-only slide-over drawer |
| **M7** | Responsive Broadcast UI, Incognito-Safe & Documentation | ✅ Complete | Zero-login instant view, brushed-silver single-viewport desktop (`1440×900`) + sticky mobile tabs (`390×844`), 3.0s Cover Drive looping `BatterClip` (with optional `/media/batter-loop.mp4` drop-in), ARIA/keyboard support, `README.md` + `ARCHITECTURE.md` |
| **G1** | Horizontal Multi-Instance Scaling via Redis Pub/Sub | ✅ Complete | `RUN_DEMO_SIMULATOR` toggle + Redis leader lease, cross-instance `krikbuzz:match:<id>` Pub/Sub fan-out verified by automated 2-instance test |
| **G2** | Auto Innings Summary + 3 Grounded Highlights | ✅ Complete | Strict JSON Schema LLM summary + **exact 3 grounded highlights** with clickable `Ov X.Y · #<seq>` chips, Stage 4 verified + deterministic 3-highlight fallback |
| **Bonus 1** | Push Notifications for Wickets (True Web Push + VAPID) | ✅ Complete | `web-push` VAPID endpoints, single-writer wicket trigger (0 G1 duplicates), 410/404 auto-prune, header Wicket Alerts toggle + Incognito/iOS hints & in-tab chime fallback |
| **Bonus 2** | Offline PWA Scorecard (Installable + Offline Reload) | ✅ Complete | `vite-plugin-pwa` `injectManifest` unified SW (`sw.ts`), precached shell + Workbox `NetworkFirst` API cache + `localStorage` scorecard snapshot, offline banner & auto-resync |
| **Bonus 3** | Voice "Ask the Match" (Speech-to-Text + Readback) | ✅ Complete | Web Speech API microphone input (`en-IN` / browser default, interim live transcript, auto-submit through Stage 1–4 pipeline) + optional Speech Synthesis "Read aloud" toggle |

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
| `GET /api/push/vapid-public-key` | Public | Returns `{ publicKey, enabled }` for Web Push subscription |
| `POST /api/push/subscribe` | Public / JWT | Upserts browser Web Push subscription into `push_subscriptions` (`201`) |
| `DELETE /api/push/unsubscribe` | Public | Removes push subscription by endpoint (`200`) |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Raw WebSocket stream with `replaying → live` catch-up protocol |

---

## AI Usage Log

| Area | Tool / Model Used | How It Was Used | Human / Automated Verification |
| --- | --- | --- | --- |
| Architecture & Code Implementation | Antigravity AI Assistant | Scaffolded monorepo, Drizzle schema, cricket engine, raw `ws` replay state machine, Redis Lua rate limiter, 4-stage AI verifier, React + Tailwind client, and Vitest test suite | Verified with `tsc --noEmit`, production `vite build` & `tsc` builds, Neon Postgres migrations, local Docker Redis, and full automated Vitest suite (unit, API integration, WS replay race, 50-client load, and 2-instance G1 scaling tests) |
| Runtime Ball Commentary, Ask the Match & G2 3-Highlights | Provider-agnostic OpenAI-compatible adapter (`openai/gpt-oss-120b` → `qwen/qwen3.8-27b`, `openai/gpt-oss-20b` → `openai/gpt-oss-safeguard-20b`) | Live 4-model Groq probe, strict JSON Schema mode, automatic failover, and deterministic Stage 4 citation & numeric reconciliation verification (including 3-highlight innings summaries) | Automated unit & integration tests + live Groq probes validate citation existence, 3-highlight grounding, numeric drift rejection, single-retry recovery, and fail-closed `insufficient_evidence` refusal |
| Runtime Chat Moderation | Layer 1 local filter (`obscenity` + English/Hindi/Hinglish/Devanagari dictionaries) + Layer 2 (`openai` `omni-moderation-latest` or `llm-fast`) | Fail-closed abuse blocking before DB insert or WS broadcast | Automated tests confirm English, obfuscated, and Hindi/Hinglish profanity returns `422` and never touches Neon DB or WebSocket listeners |
| Phase 2A Bonuses (Web Push, Offline PWA, Voice Ask) | `web-push` (VAPID), `vite-plugin-pwa` (`injectManifest` + Workbox), Web Speech API + Speech Synthesis | Single-writer wicket push notifications with 410 pruning, unified Service Worker (`sw.ts`) offline scorecard caching, and voice Q&A routed through Stage 1–4 verification | Verified via Vitest integration tests (push CRUD + wicket dispatch + 410 prune), production `vite build` / `vite preview`, and live Chrome E2E including full offline page reload |
| Phase 2B Broadcast UI & Pre-Deploy Hardening | Google Stitch design tokens + Antigravity AI Assistant | Skin-only brushed-silver desktop (`1440×900`) & mobile (`390×844`) layout, 3.0s Cover Drive SVG/CSS `BatterClip`, Over 5 → Over 1 lookahead pre-prediction, Stage 4 Innings 2 `battingTeam` guard, `0.0.0.0` + `trust proxy` + WS `1001` graceful shutdown, credential-safe error logging | Verified via full Vitest suite, `tsc --noEmit`, production `vite build` (`sw.js` excluding `*.mp4`), and live Chrome E2E across desktop `1440×900`, mobile `390×844`, offline PWA reload, and Innings 2 `"Score now?"` checks |
