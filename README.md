# Krikbuzz Live — Real-Time AI Cricket Platform

- **Live App:** https://krikbuzz-live-acciojob.vercel.app
- **Live API Health:** https://krikbuzz-live-prod.duckdns.org/api/health
- **Seeded Test Logins (Ready to Use):**
  - **Fan:** `fan@krikbuzz.test` / `FanPass123!`
  - **Admin:** `admin@krikbuzz.test` / `AdminPass123!`

> **Incognito-Safe, Zero-Login Ready:** Open the live link in any Incognito window — the always-running `demo` match streams immediately over `wss://` with zero login required (auth uses `Authorization: Bearer` headers only, never third-party cookies).

---

## Feature Status Table

| ID | Feature | Status | Live Implementation Summary |
| :---: | --- | :---: | --- |
| **M1** | Auth, RBAC & Always-Running Demo Match | ✅ Complete | Custom JWT (`Bearer`) + `bcryptjs` in PostgreSQL, strict Admin RBAC (`401`/`403`/`201`) on `/simulate`, 3 rotating 5-over scripts with authentic 11-player batting order, monotonic `last_seq`, and automatic retention sweep |
| **M2** | Admin Match Simulation & Broadcast UI | ✅ Complete | Single-writer delivery pipeline (`withMatchLock`) + Admin-only slide-over drawer targeting `ind-aus-t20` or `demo` with instant `wss://` broadcast |
| **M3** | Raw WebSocket Streaming & Catch-Up Replay | ✅ Complete | Raw `ws` on `/ws?matchId=<id>&since=<seq>`, race-free `replaying → live` buffer, Redis ZSET hot replay with Postgres fallback, `1001`/`1013` close codes, and automatic backoff reconnect |
| **M4** | Over-by-Over Predictions & Live Leaderboard | ✅ Complete | Strict next-up 3×3 matrix (`10` / `3` / `0`), lock on ANY first delivery (legal or Wide/No-Ball), unique DB lock, Over 5 lookahead (`Inn 2 · Over 1` & `Next Match · Over 1`), partial-over settlement, and rollover-safe live Leaderboard |
| **M5** | Rate-Limited & Fail-Closed Moderated Fan Chat | ✅ Complete | Atomic Redis Lua sliding window (`5 msgs / 10s → 429`) + 3-tier fail-closed moderation (English/Hinglish/Devanagari regex → OpenAI Moderation → sports gray-zone escalation → `422`, never saved or broadcast) |
| **M6** | Grounded AI Commentary & "Ask the Match" | ✅ Complete | 4-stage grounded Q&A pipeline with live DB fact sheet (`battingTeam`/`bowlingTeam`), Stage 4 numeric + `Ov X.Y · #<seq>` citation verifier, honest refusals, and click-to-highlight ball jump + non-blocking async commentary |
| **M7** | Responsive Broadcast UI & Documentation | ✅ Complete | Single-viewport brushed-silver desktop (`1440×900`, `100vh`) + mobile (`390×844` sticky scoreboard + `Feed \| Predict \| Chat \| Ask AI` tabs), looping 3.0s Cover Drive animation, ARIA/keyboard hygiene, `README.md` + `ARCHITECTURE.md` |
| **G1** | Horizontal 2-Instance WebSocket Scaling | ✅ Complete | Live in production behind Caddy round-robin (`ec2-1` leader `demoActive: true` + `ec2-2` replica `demoActive: false`) syncing all events across instances via Redis Pub/Sub |
| **G2** | Auto AI Innings Summary (3 Highlights) | ✅ Complete | Automatically generated on Innings 1 & Innings 2 completion via strict JSON Schema LLM + Stage 4 verification, rendering 3 grounded highlights with clickable `Ov X.Y · #<seq>` chips |
| **Bonus 1** | Web Push Wicket Notifications (VAPID) | ✅ Complete | Single-writer wicket push alerts (`web-push` + VAPID enabled across both instances), `410`/`404` auto-prune, header Wicket Alerts toggle (zero auto-prompt on load) |
| **Bonus 2** | Installable Offline PWA Scorecard | ✅ Complete | `vite-plugin-pwa` (`injectManifest` custom `/sw.js`), precached shell + `localStorage` scorecard snapshot, true full-page offline reload without Chrome dinosaur error, and auto `wss://` resync online |
| **Bonus 3** | Voice "Ask the Match" + Read Aloud | ✅ Complete | Browser Web Speech API microphone input routing transcripts through the full Stage 1–4 grounded verifier + optional `speechSynthesis` "Read aloud" toggle |

---

## Tech Stack & Live Production Setup

- **Frontend (Vercel):** React 19, TypeScript, Vite, Tailwind CSS, `vite-plugin-pwa` (`client/vercel.json` serves `/sw.js` with `no-cache` and SPA fallback rewrites).
- **Backend (Azure VM — Ubuntu + Docker Compose):**
  - **Caddy 2 (`Caddyfile`):** Automatic Let's Encrypt HTTPS/`wss://` termination, HSTS/security headers, and active health-checked round-robin load balancing across both backend replicas.
  - **2 Node.js + Express + raw `ws` Containers (`server/Dockerfile`):** `backend-1` (`INSTANCE_ID=ec2-1`, `RUN_DEMO_SIMULATOR=true`) and `backend-2` (`INSTANCE_ID=ec2-2`, `RUN_DEMO_SIMULATOR=false`), with Postgres advisory-locked startup migrations + idempotent seeding.
  - **Redis 7 + PostgreSQL 16 (Drizzle ORM):** Co-located on an internal-only Docker network (zero public DB/Redis ports exposed) for Redis Pub/Sub fan-out, hot replay caching, Lua rate limits, distributed locks, and ACID match persistence.
- **AI Backbone (Provider-Agnostic OpenAI-Compatible Client in `server/src/config/ai.ts`):**
  - **Smart LLM (Ask the Match & G2 Summaries):** Groq `openai/gpt-oss-120b` → fallback `qwen/qwen3.8-27b`.
  - **Fast LLM (Live Ball Commentary & Tier-3 Gray-Zone Escalation):** NVIDIA NIM `nvidia/nemotron-3.5-super-vl-120b-a12b` → fallback `nvidia/nemotron-3.5-lightning-30b-a3b`.
  - **Moderation (Layer 2 Fail-Closed):** OpenAI `omni-moderation-latest` (after ~0ms Layer 1 English/Hinglish/Devanagari filter).

---

## Local Setup & Environment Variables

### Prerequisites
- Node.js 20+ (tested on Node 22/24), npm, and Docker Desktop (for local Redis)
- PostgreSQL 16 or a Neon Postgres database URL

### Quickstart
```bash
# 1. Start local Redis via Docker
docker compose up -d redis

# 2. Install workspace dependencies
npm install

# 3. Configure environment files (see templates below — never commit .env or .env.prod)
cp .env.example .env
cp client/.env.example client/.env

# 4. Run Drizzle migrations & idempotent seed (creates fan/admin accounts + demo & ind-aus-t20)
npm run db:migrate
npm run db:seed

# 5. Start backend (http://localhost:4000) and frontend (http://localhost:5173) in two terminals
npm run dev:server
npm run dev:client

# 6. Run automated verification suite (unit, API integration, WS replay/load & G1 2-instance tests)
npm test
```

- **Local Env Template:** [`.env.example`](.env.example) (and [`client/.env.example`](client/.env.example))
- **Production Docker Env Template:** [`.env.prod.example`](.env.prod.example) + secret generator `node scripts/generate-prod-secrets.mjs`
- **Local G1 2-Instance Scaling Test:** `docker compose --profile scale up --build` (runs `server-1` leader on `:4001` and `server-2` replica on `:4002` sharing Redis Pub/Sub)

---

## Core API & WebSocket Endpoints

| Method & Path | Auth | Behavior |
| --- | --- | --- |
| `GET /api/health` | Public | `{ status, db, redis, demoActive, instanceId }` |
| `POST /api/auth/signup` / `POST /api/auth/login` | Public (IP rate-limited) | Signup (`201`/`409`) & Login (`200`/`401`) returning Bearer JWT |
| `GET /api/matches` | Public | Lists matches (`demo`, `ind-aus-t20`) with live scoreboard state |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Ordered deliveries with `cycleReset` handling |
| `POST` / `GET /api/matches/:id/predictions` | Bearer JWT | Lock upcoming/lookahead over (`201`/`409`) & list user picks |
| `GET /api/matches/:id/leaderboard` | Public | Live rankings persisted across cycle rollovers |
| `GET` / `POST /api/matches/:id/chat` | Public / Bearer JWT | Recent 50 approved messages; post (`201`, `422` moderated, `429` rate-limited) |
| `POST /api/matches/:id/ask` | Public / Bearer JWT | 4-stage grounded Q&A (`200` with `citations`, `422` moderated) |
| `POST /api/matches/:id/simulate` | Admin JWT | Admin delivery push (`401`/`403`/`201`) |
| `GET /api/push/vapid-public-key` & `POST`/`DELETE /api/push/*` | Public / Bearer JWT | Web Push VAPID public key, subscribe (`201`), unsubscribe (`200`) |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Raw WebSocket live stream with race-free catch-up replay |

---

## AI Usage Log

| Stage | AI Tool(s) Used | How It Was Used | Real Bugs Caught & Fixed via Testing / Live E2E |
| --- | --- | --- | --- |
| Architecture & Core Engineering | Gemini / Antigravity | Designed Drizzle schema, cricket rules engine, raw `ws` replay state machine, Redis Lua rate limiter, 4-stage AI verifier, Docker/Caddy production stack, and 60-test Vitest suite | Fixed Neon idle/active `ECONNRESET` & transient `ENOTFOUND` crashes with Redis-first hot replay + `withDbRetry` + pool error handlers; added Postgres advisory lock in `bootstrap.ts` to eliminate 2-container migration races |
| Live AI Grounding & Commentary | Groq (`gpt-oss-120b`), NVIDIA NIM (`nemotron-3.5`), OpenAI Moderation | Runtime grounded Q&A, 3-highlight innings recaps, async ball commentary, and fail-closed Layer 2/3 moderation | Caught & fixed off-by-one Cricbuzz ball labels (`Over 3.4` → `Ov 2.4`), Innings 2 `"Score now?"` misattributing `bowlingTeam` instead of `battingTeam` (added Stage 2 role fields + Stage 4 team check), dismissed-batter modulo recycling, false-duck wicket summaries (`dismissedBatterTotalRuns`), NVIDIA NIM `reasoning_budget` & glued-sentence cleanup, and production `.env` reload on Azure containers |
| UI & Real-Time UX | Google Stitch + Antigravity | Created brushed-silver single-viewport (`1440×900`) desktop layout, `390×844` mobile tab shell, and looping 3.0s Cover Drive SVG `BatterClip` | Caught & fixed Over 5 → Over 1 prediction lockouts and rollover flicker by implementing shared `getNextPredictableTarget` lookahead (`Inn 2 · Over 1` / `Next Match · Over 1`) and post-commit `predictions_scored` + `leaderboard_update` broadcasts |
