# Krikbuzz Live — System Architecture

## 1. System Architecture Diagram

```mermaid
flowchart LR
    Client["Client / PWA (Vercel HTTPS)"]
    Caddy["Caddy Reverse Proxy (Auto TLS · HTTPS & WSS Round-Robin)"]
    B1["Backend Instance 1 (Leader · 3s Demo Engine)"]
    B2["Backend Instance 2 (Replica)"]
    Redis["Redis (Pub/Sub Fan-Out, Replay ZSET, Lua Rate-Limit, Locks)"]
    PG["PostgreSQL (Drizzle ORM · Primary Source of Truth)"]
    Ext["External Services (Groq Smart LLM, NVIDIA NIM Fast LLM, OpenAI Moderation, Web Push VAPID)"]

    Client <-->|"HTTPS API & WSS /ws"| Caddy
    Caddy <-->|"HTTP / WS Round-Robin"| B1
    Caddy <-->|"HTTP / WS Round-Robin"| B2

    B1 <-->|"Pub/Sub · Cache · Lua RL · Locks"| Redis
    B2 <-->|"Pub/Sub · Cache · Lua RL · Locks"| Redis

    B1 <-->|"ACID Writes & Reads"| PG
    B2 <-->|"Reads & Advisory-Locked Writes"| PG

    B1 -->|"AI, Moderation & Wicket Push"| Ext
    B2 -->|"AI & Moderation"| Ext
```

---

## 2. Data Model (PostgreSQL + Drizzle ORM)

| Table | Purpose | Key Integrity Constraints & Indexes |
| --- | --- | --- |
| `users` | Fan & Admin accounts (`bcryptjs` hashes, JWT Bearer auth) | Unique lowercase index on `email`; `role` enum (`fan` \| `admin`) |
| `matches` | Live match scoreboard state (`demo`, `ind-aus-t20`) | Strictly monotonic `last_seq` odometer (never reset across cycles); `over_started` lock flag |
| `balls` | Append-only ball-by-ball ledger with `score_after` JSONB & async commentary | Unique `(match_id, seq)`; composite index `(match_id, cycle, seq)` |
| `predictions` | Over-by-over fan run-bucket picks (`0-5`, `6-10`, `11+`) & scored points | Unique `(user_id, match_id, cycle, innings, over)` preventing concurrent double picks |
| `chat_messages` | Moderation-approved live fan chat history | Only inserted after Layer 1 + Layer 2/3 pass; indexed on `(match_id, created_at)` |
| `innings_summaries` | Grounded G2 innings recaps + exact 3 clickable highlights (`highlights` JSONB) | Unique `(match_id, cycle, innings)`; stores `as_of_seq` & `stats_snapshot` JSONB |
| `push_subscriptions` | Browser Web Push endpoints (`p256dh`, `auth`) for wicket alerts | Unique index on `endpoint`; auto-pruned on Web Push `410`/`404` |

---

## 3. Core Design Decisions

- **Realtime & Replay (M3 + G1):** A single-leader demo writer (`RUN_DEMO_SIMULATOR=true` + Redis leader lease & per-match lock) commits deliveries atomically to Postgres and broadcasts frames over Redis Pub/Sub (`krikbuzz:match:<id>`) to all backend replicas. Each raw `ws` socket runs a race-free `replaying → live` state machine buffering live frames during catch-up, backed by a Redis ZSET hot replay cache (`krikbuzz:balls:<id>`) with Postgres retry fallback and clean WebSocket `1001` (shutdown) / `1013` (retry later) close codes.
- **Over Predictions (M4):** Pure `scorePrediction` enforces the strict next-up 3×3 matrix (`10` exact, `3` next-up bucket only, `0` otherwise). Overs lock immediately on any first delivery (including Wides/No-Balls), while a shared lookahead helper automatically opens `Inn 2 · Over 1` and `Next Match · Over 1` as soon as Over 5 starts; partial final overs settle immediately inside the delivery transaction, post-commit WS frames (`predictions_scored`, `leaderboard_update`) sync clients live, and the leaderboard aggregates retained cycles so points never vanish on rollover.
- **Moderation & Rate Limit (M5):** Chat executes an atomic Redis Lua sliding window (`5 msgs / 10s → 429`) before hitting DB or AI, followed by a 3-tier fail-closed moderation pipeline (0ms `obscenity` + English/Hinglish/Devanagari regex → OpenAI `omni-moderation-latest` → selective sports gray-zone escalation → `422` rejected without persisting or broadcasting). Auth routes additionally enforce a `20 req / 15 min` per-IP sliding-window limit.
- **Grounded AI (M6 + G2):** "Ask the Match" runs a 4-stage pipeline: (1) moderation & injection/scope gate, (2) live DB fact sheet with explicit `battingTeam`/`bowlingTeam` and code-computed scorecard arithmetic, (3) strict JSON Smart LLM generation, and (4) a deterministic Stage 4 verifier validating every number, `Ov X.Y · #<seq>` citation, Innings 2 `battingTeam` attribution, and false-duck prevention (1 retry, then fail-closed `insufficient_evidence`). Innings completions trigger async G2 summaries with 3 verified clickable highlights; live ball commentary is active-viewer guarded and throttled with wicket/Admin bypass.
- **Bonuses (Web Push, Offline PWA, Voice Ask):** Wicket push notifications fire asynchronously from the single-writer delivery pipeline (eliminating G1 duplicates) with automatic `410`/`404` subscription pruning. A single `injectManifest` Service Worker (`/sw.js`) precaches the app shell (excluding `.mp4`) alongside `localStorage` scorecard snapshots for zero-dinosaur full offline reloads and automatic `wss://` catch-up online. Voice Ask feeds native Web Speech API transcripts directly into the Stage 1–4 verifier with optional `speechSynthesis` readback.

---

## 4. Trade-Offs & Scaling to 100k Concurrent Fans

| Dimension | Current Single-VM Production Trade-Off | Path to 100,000 Concurrent Fans |
| --- | --- | --- |
| **WebSocket Fan-Out** | 2 stateless Node/`ws` containers (`ec2-1`, `ec2-2`) behind Caddy round-robin on 1 Ubuntu VM — proves G1 Redis Pub/Sub live at near-zero cost | Horizontally autoscale 15–25 stateless WS edge pods behind L4/L7 LB (5k–8k sockets/pod), serialize outbound JSON once per room, and move fan-out to Redis Cluster Sharded Pub/Sub or NATS JetStream / Kafka |
| **Database & Replay Reads** | Co-located Docker PostgreSQL 16 + Redis 7 eliminate serverless CU-hour / command-cap limits; Redis ZSET absorbs replay bursts | Add PgBouncer connection pooling + PostgreSQL read replicas for Ask the Match/leaderboards, CDN-cache match metadata snapshots, and add jittered client WS backoff to flatten thundering herds |
| **Wicket-Time Chat Bursts** | Direct Postgres `INSERT` per approved chat message + Redis Lua rate limit fits hundreds of concurrent fans cleanly | Switch to Redis Streams (`XADD`) write-behind batch persistence (bulk-insert 200–500 rows per tx every 250ms), shard stadium chat rooms, and apply dynamic slow-mode |
| **AI & Moderation Cost** | Multi-tier moderation + active-viewer guard + cooldowns protect free/low-tier LLM RPM quotas | Cache common Ask the Match FAQs per `asOfSeq`, keep Tier-1/Tier-2 classifiers at the edge, and escalate only narrow gray-zone traffic (~2–5%) to fast LLMs |
