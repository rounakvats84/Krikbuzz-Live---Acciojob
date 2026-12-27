# Krikbuzz Live — System Architecture & Scaling Blueprint

This document describes the end-to-end architecture, relational data model, deterministic prediction rules, race-free WebSocket replay protocol, 4-stage AI guardrail pipeline, and the explicit **100,000-fan scaling trade-offs** for **Krikbuzz Live**.

---

## 1. High-Level System Architecture

```mermaid
flowchart LR
    subgraph Clients["Browser Clients (Installable PWA + Incognito-Safe React)"]
        UI["Scoreboard + G2 3-Highlights, BallFeed, Predictions, Chat, Voice AskMatch"]
        SW["Unified Service Worker (injectManifest: Offline Shell + NetworkFirst + Web Push)"]
        WSM["Raw WS Manager (http->ws / https->wss, since=lastSeq + backoff)"]
    end

    subgraph Backend["Stateless Backend Tier (Express + Raw ws)"]
        I1["Instance 1 (RUN_DEMO_SIMULATOR=true)"]
        I2["Instance 2..N (RUN_DEMO_SIMULATOR=false)"]
        Lock["Per-Match Distributed Lock + Single-Writer Pipeline"]
        Push["Single-Writer Wicket Web Push (VAPID + 410 Auto-Prune)"]
        AI["4-Stage AI Guardrail Pipeline + Active-Viewer Guard"]
    end

    subgraph RedisLayer["Redis (Local Docker -> Upstash TLS)"]
        PubSub["Pub/Sub (krikbuzz:match:id)"]
        RL["Sliding-Window Rate Limit (Lua ZSET)"]
        Lease["Simulator Leader Lease + Match Locks"]
        Cache["Hot ZSET Replay Cache (krikbuzz:balls + meta)"]
    end

    subgraph DataLayer["Neon Postgres (Drizzle ORM + Retry Wrapper)"]
        PG["users, matches, balls, predictions, chat_messages, innings_summaries, push_subscriptions"]
    end

    subgraph ExternalAI["Provider-Agnostic OpenAI-Compatible APIs"]
        Smart["Smart LLM: Groq gpt-oss-120b -> Groq qwen3.8-27b"]
        Fast["Fast LLM: NVIDIA NIM / Groq fast model + failover"]
        Mod["3-Tier Moderation (Layer 1 regex -> Layer 2 omni-moderation -> Tier 3 llm-fast)"]
    end

    UI <--> SW
    UI -->|HTTP + Bearer JWT| I1
    UI -->|HTTP + Bearer JWT| I2
    WSM <-->|WS /ws?matchId&since| I1
    WSM <-->|WS /ws?matchId&since| I2

    I1 -->|Redis-First Replay| Cache
    I2 -->|Redis-First Replay| Cache
    I1 --> Lock
    I2 --> Lock
    Lock --> Lease
    Lock -->|Atomic SQL Tx| PG
    Lock -->|ZADD + Meta| Cache
    Lock --> PubSub
    Lock -->|on isWicket| Push
    Push -->|Web Push VAPID| SW

    PubSub -->|pmessage fan-out| I1
    PubSub -->|pmessage fan-out| I2

    I1 --> RL
    I2 --> RL
    I1 --> AI
    I2 --> AI
    AI -->|Stage 2 Fresh Fact Sheet| PG
    AI --> Smart
    AI --> Fast
    AI --> Mod
```

---

## 2. Database Schema & Integrity Constraints (Neon Postgres)

All 7 tables are managed via Drizzle ORM migrations (`server/src/db/schema.ts`):

| Table | Primary Key | Key Columns | Integrity Constraints & Indexes |
| --- | --- | --- | --- |
| `users` | `id` (UUID) | `email`, `password_hash`, `name`, `role` (`fan` \| `admin`), `created_at` | Unique index on lowercase `email` (`users_email_unique_idx`) |
| `matches` | `id` (text) | `title`, `team_a`, `team_b`, `overs_per_innings`, `cycle`, `innings`, `current_over`, `legal_balls_in_over`, `over_started`, `runs`, `wickets`, `target`, `status`, `last_seq`, `innings_1_summary`, `innings_2_summary` | `last_seq` is a strictly monotonic odometer across all cycles (**never reset**) |
| `balls` | `id` (UUID) | `match_id`, `cycle`, `seq`, `innings`, `over`, `ball_in_over`, `legal_ball_number`, `is_legal`, `runs_off_bat`, `extras_runs`, `total_runs`, `extras_type`, `is_wicket`, `wicket_type`, `batter`, `bowler`, `score_after` (JSONB), `commentary` | Unique index `(match_id, seq)`; composite index `(match_id, cycle, seq)` |
| `predictions` | `id` (UUID) | `match_id`, `cycle`, `user_id`, `innings`, `over`, `bucket`, `points_awarded`, `status`, `created_at`, `scored_at` | Unique constraint `(match_id, cycle, innings, over, user_id)` prevents double submissions under concurrency; settlement index `(match_id, cycle, innings, over, status)` |
| `chat_messages` | `id` (UUID) | `match_id`, `cycle`, `user_id`, `user_name`, `text`, `created_at` | Only moderation-approved rows are inserted; indexed on `(match_id, created_at)` and `(match_id, cycle)` |
| `innings_summaries` | `id` (UUID) | `match_id`, `cycle`, `innings`, `as_of_seq`, `summary`, `highlights` (JSONB array of 3 grounded highlights), `stats_snapshot` (JSONB) | Unique index `(match_id, cycle, innings)` |
| `push_subscriptions` | `id` (UUID) | `endpoint`, `p256dh`, `auth`, `match_id`, `user_id` (nullable), `created_at` | Unique index on `endpoint`; indexed on `match_id`; auto-pruned on Web Push `410`/`404` |

### Automatic Retention Sweep
When `demo` transitions from `cycle = C` to `cycle = C + 1`, an asynchronous retention job prunes rows from `balls`, `chat_messages`, and `predictions` where `cycle < C - 2`, bounding database growth for multi-week continuous operation while preserving the active cycle and recent history. `matches.last_seq` is **never** reset.

---

## 3. Prediction Engine: 3×3 Scoring Matrix & Partial-Over Rule

Prediction scoring is isolated in the pure function `scorePrediction(predictedBucket, actualRuns)` (`server/src/services/predictionScoring.ts`).

### Run Buckets
- **`0-5`**: `0` to `5` total runs in the over (batter runs + all extras)
- **`6-10`**: `6` to `10` total runs in the over
- **`11+`**: `11` or more total runs in the over

### Strict Next-Up 3×3 Scoring Matrix

| Actual Over Bucket \ Predicted Bucket | Predicted `0-5` | Predicted `6-10` | Predicted `11+` |
| --- | :---: | :---: | :---: |
| **Actual `0-5`** | **10 pts** (Exact) | **3 pts** (Next-Up) | **0 pts** |
| **Actual `6-10`** | **0 pts** | **10 pts** (Exact) | **3 pts** (Next-Up) |
| **Actual `11+`** | **0 pts** | **0 pts** | **10 pts** (Exact) |

### Hard Locking & Settlement Rules
1. **Lock on ANY Delivery (Legal or Extra)**: `matches.over_started` flips to `true` the moment the very first delivery of `current_over` is persisted—even if that delivery is a **Wide** or **No-Ball** (`legal_balls_in_over` still `0`). Prediction validation executes inside `withMatchLock(matchId)` checking `(cycle, innings, current_over, over_started)`, rejecting started/past overs with `409 Conflict`.
2. **Zero Double Submissions**: Enforced at the database level via the unique index on `(match_id, cycle, innings, over, user_id)` returning `409 Conflict`.
3. **Partial-Over Settlement Rule**: Prediction settlement is triggered immediately inside the delivery Postgres transaction whenever **either**:
   - **(a)** the 6th legal ball completes the over, **OR**
   - **(b)** the innings ends mid-over (10th wicket falls or chasing team reaches `target`).
   
   In case (b), the partial final over is settled immediately using the exact `SUM(total_runs)` recorded across all deliveries in that over so no fan prediction is ever left stranded in `pending` status.
4. **Idempotency & Post-Commit Broadcast**: Settlement executes inside a Postgres transaction updating only rows where `status = 'pending'` (`WHERE id = $1 AND status = 'pending'`), ensuring re-running settlement never double-awards points. Both `predictions_scored` and `leaderboard_update` WebSocket frames are published **strictly after** the Postgres transaction commits so subscribers never read stale pre-commit totals, and the match leaderboard aggregates scored predictions across retained cycles so points earned on Innings 2 Over 5 never vanish on cycle rollover.
5. **Over 5 → Over 1 Lookahead Pre-Prediction Window**: A shared deterministic helper (`getNextPredictableTarget` in `server/src/engine/predictionWindow.ts` & `client/src/utils/predictionWindow.ts`) automatically opens `Inn 2 · Over 1` (`cycle, innings: 2, over: 1`) as soon as Innings 1 Over 5 locks (or during `innings_break`), and opens `Next Match · Over 1` (`cycle + 1, innings: 1, over: 1`) as soon as Innings 2 Over 5 locks (or when `completed`), giving fans the full ~18–21 second over window to lock Over 1 calmly. Retention sweeps prune only `cycle < newCycle - 2`, preserving pre-submitted `cycle + 1` predictions seamlessly across rollover.

---

## 4. Race-Free WebSocket Replay State Machine (`replaying → live`)

To guarantee **zero missed balls**, **zero duplicates**, and **strictly ascending `seq` order** across disconnects and live ticks:

```mermaid
stateDiagram-v2
    [*] --> Replaying: WS Connect (/ws?matchId&since)
    Replaying --> Replaying: Live Redis Pub/Sub frame arrives -> push to client.buffer
    Replaying --> Live: Async DB replay completes -> synchronously flush replay + drain buffer (seq > lastSentSeq) -> clear buffer
    Live --> Live: Live Redis Pub/Sub frame -> send immediately if seq > lastSentSeq
    Live --> [*]: Socket closed / heartbeat timeout
```

- **Redis-First Hot Replay Cache & Transient DNS Resilience**:
  - Every committed ball is immediately written into a Redis Sorted Set (`krikbuzz:balls:<matchId>`, scored by `seq`, trimmed to the latest 300 active-cycle deliveries) alongside `krikbuzz:meta:<matchId>` (current serialized match state + `cacheComplete` flag). Async commentary updates also refresh the ZSET entry in place.
  - `WsHub.defaultFetchReplay(matchId, since)` checks Redis FIRST for both fresh joins (`since=0`) and reconnects (`since>0`), eliminating Neon read storms and surviving transient DNS/network hiccups.
  - On a cold cache miss, Postgres reads run inside `withDbRetry` (up to 2 retries at `200ms` / `500ms` on `ENOTFOUND`, `EAI_AGAIN`, `ECONNRESET`, `ETIMEDOUT`) and warm Redis immediately. If replay still fails, the server logs a single structured warning, emits `{ type: "error", code: "REPLAY_UNAVAILABLE", retryable: true }`, and closes the socket with WebSocket code `1013` (*Try Again Later*) so the client's exponential backoff retries cleanly.
- **Zero-Await Critical Section**: After awaiting the replay fetch, sending the replay frames, draining `client.buffer` (filtering `ball.seq > lastSentSeq`), clearing the buffer, and flipping `client.state = 'live'` all occur within a single synchronous JavaScript turn—making interleaving impossible.
- **Cycle Rollover Handling**:
  - Long disconnect (`since` belongs to an older completed cycle): server emits `{ type: "cycle_reset", cycle, message: "New match in progress" }` followed by all balls of the active cycle.
  - Mid-reconnect rollover: frontend detects `ball.cycle !== activeCycle`, resets local scorecard/feed cleanly, displays a non-blocking banner, and renders the new match live.
  - Defensive client guard: client ignores any `ball` where `ball.seq <= lastSeqRef.current` and shows `"Back online · X balls synced"` upon reconnect catch-up.

---

## 5. Grounded 4-Stage AI Guardrail Pipeline

1. **Stage 1 (Pre-Gate — Upgraded Multi-Lingual Moderation + Injection/Scope Guards)**:
   - Runs **Layer 1 (~0 ms)** combining `obscenity` (English profanity/sexual/slur dataset with leetspeak/homoglyph transformers) + `moderationDictionaries.ts` (English explicit sexual/anatomical extensions, spaced obfuscations, Romanized Hinglish spelling variants, and Devanagari Hindi profanity) with a cricket zero-false-positive guard (preserving *"balls left in the over"*, *"Assam won"*, *"Kill that chase!"*, *"Kya chakka mara hai!"*).
   - Runs **Layer 2 (Fail-Closed AI)** via `MODERATION_PROVIDER=llm-fast` (Groq `openai/gpt-oss-20b` → Gemini `gemini-3.5-flash-lite`) or `openai` (`omni-moderation-latest`) for every message passing Layer 1 to catch disguised/euphemistic sexual or abusive content across languages (`422` if flagged or unavailable; never saved or broadcast).
   - Blocks prompt-injection overrides and obvious future-prediction/external-trivia questions early with `status: "insufficient_evidence"`.
2. **Stage 2 (Fresh Code-Computed Fact Sheet)**: Queries Neon directly (with transient DB retry) for the active cycle and computes all arithmetic (batting scorecard, bowling figures, over summaries, explicit `extrasBalls` and `wicketBalls`, `asOfSeq`, and `allowedNumbers`) in TypeScript—never relying on an LLM to sum raw balls.
3. **Stage 3 (Schema-Constrained Generation & Provider Tuning)**: Invokes `LLM_SMART_*` (`openai/gpt-oss-120b` on Groq with `max_completion_tokens >= 512` and `reasoning_effort: "low"`) with strict JSON schema output (`{ status, answer, cited_seqs, used_stats }`), failing over automatically to Gemini (`gemini-3.8-flash`, with unsupported penalty/reasoning fields stripped) on `429`/`5xx`.
4. **Stage 4 (Post-Generation Deterministic Verifier)**:
   - **Citation Existence Check**: Rejects any `seq` not present in the active cycle.
   - **Citation Presence Check**: Rejects factual `answered` responses with empty citations.
   - **Numeric Reconciliation Check**: Extracts all standalone numbers in `answer` and rejects any value absent from the Stage 2 Fact Sheet (catching numeric drift immediately).
   - **Active-Chase Team Attribution Check**: Explicitly tracks `battingTeam`, `bowlingTeam`, `innings1Team`, and `innings2Team` on the Stage 2 Fact Sheet and rejects Innings 2 current-score drafts that mistakenly attribute the chasing score to `bowlingTeam` instead of `battingTeam`.
   - **Fail-Closed Recovery**: Executes at most **1 strict retry** with the exact verifier error message. If verification fails again, never leaks the draft—returns `status: "insufficient_evidence"` cleanly.
- **Anti-Quota-Burn Active-Viewer Guard & Configurable Cooldown**: Async ball commentary checks active WebSocket connections or recent HTTP activity (`< 120s`, synced via Redis across instances) and throttles `LLM_FAST_*` to high-excitement deliveries (wickets, sixes, fours with configurable `COMMENTARY_COOLDOWN_MS`, while wickets and Admin `/simulate` deliveries always bypass the cooldown).

### Production Container Hardening
- Server explicitly binds `0.0.0.0` + `process.env.PORT` with HTTP and raw `ws` sharing a single port, sets `app.set('trust proxy', 1)` for HTTPS reverse proxies, validates comma-separated `CORS_ORIGIN` entries cleanly, sanitizes Postgres/Redis URL credentials in all error listeners, and on `SIGTERM`/`SIGINT` stops the demo timer, closes every open WebSocket with code `1001` (*Going Away*) for instant client reconnect, and drains Redis + Neon pools cleanly.

---

## 6. Phase 2A Enhancements: G2 3-Highlights, Web Push, Offline PWA & Voice Ask

### G2 AI Innings Summary + 3 Grounded Highlights
- When Innings 1 or Innings 2 ends, `generateInningsSummaryAsync` calls `LLM_SMART_*` (`openai/gpt-oss-120b` → `qwen/qwen3.8-27b`) using Groq JSON Schema Mode (`strict: true`, `max_completion_tokens >= 1024`, omitting `reasoning_format: "raw"`).
- `verifyInningsSummaryDraft` enforces exact length `3`, validates every highlight `seq` against that innings' deliveries, reconciles every standalone number against `factSheet.allowedNumbers`, checks Innings 1 target-setting vs Innings 2 wicket-margin semantics, and attaches canonical `Ov X.Y · #<seq>` labels (`formatBallCitationLabel`).
- On LLM failure or empty viewer room, `buildDeterministicInningsHighlights` synthesizes 3 exact grounded highlights (Top Scorer, Key Wicket / Best Spell, Biggest Over / Match-Winning Finish) so every innings always displays 3 clickable highlight chips.

### Bonus 1: Single-Writer Web Push Wicket Notifications (VAPID)
- Powered by `web-push` with VAPID keys stored strictly in `.env` (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) and subscriptions persisted in Neon `push_subscriptions`.
- Triggered asynchronously inside `ballProcessor.ts` immediately after a committed delivery has `ball.isWicket === true` — because delivery processing is serialized by `withMatchLock` + single-writer demo lease, G1 multi-instance deployments never send duplicate push alerts.
- Stale endpoints returning HTTP `410 Gone` or `404` are automatically deleted from Neon. The frontend bell button never auto-prompts on load, provides iOS Safari Add-to-Home-Screen and Incognito guidance, and falls back to an in-tab visual toast + Web Audio chime when OS push is blocked.

### Bonus 2: Offline PWA Scorecard (`vite-plugin-pwa` `injectManifest`)
- A single unified Service Worker (`client/src/sw.ts`) combines Workbox app-shell precaching (`precacheAndRoute(self.__WB_MANIFEST)` + `NavigationRoute` fallback to `/index.html`), `NetworkFirst` runtime caching (`3s` timeout) for `GET /api/matches*`, and `push` / `notificationclick` listeners for Bonus 1.
- Live updates persist a compact per-match snapshot (`match`, current-cycle `balls`, `leaderboard`, `lastSeq`, `lastBallCode`, `lastSyncedAt`) to `localStorage`. On full offline reload, the app renders the cached scorecard immediately with a persistent Offline Mode banner, disables live-only actions cleanly, and auto-resyncs via `/ws?matchId=...&since=lastSeq` upon reconnect.

### Bonus 3: Voice "Ask the Match" (Web Speech API + Speech Synthesis)
- `AskMatch.tsx` integrates native `SpeechRecognition` / `webkitSpeechRecognition` (`interimResults: true`, live pulsing listening indicator) and auto-submits the finalized transcript through the exact same 4-stage grounded `/api/matches/:id/ask` pipeline.
- Optional `window.speechSynthesis` **"Read aloud"** toggle (with Stop control) speaks verified answers cleanly while displaying clickable `Ov X.Y · #<seq>` citation chips.

---

## 7. Trade-Offs & 100,000-Fan Scaling Ladder

Running Krikbuzz Live cleanly for 50–1,000 concurrent fans locally differs significantly from surviving an India-vs-Pakistan last-over chase with **100,000 concurrent fans**. Below are the bottlenecks, our Iteration 1 foundation, and the exact architectural evolution:

### Bottleneck 1: Single-Node WebSocket Fan-Out & File Descriptor Limits
- **Problem**: A single Node.js process hits event-loop serialization overhead, memory pressure (~10–25 KB per socket ≈ 1–2.5 GB RAM), and OS ephemeral port/socket ceilings well before 100,000 concurrent WebSockets. Broadcasting a single JSON frame to 100k sockets synchronously stalls the event loop for hundreds of milliseconds.
- **What Iteration 1 Implements (G1)**: Stateless horizontal WebSocket instances behind a Load Balancer sharing **Redis Pub/Sub (`krikbuzz:match:<id>`)**, with `RUN_DEMO_SIMULATOR` + a Redis leader lease ensuring exactly one writer produces demo ticks.
- **100k Evolution**: Run 10–20 horizontally scaled WS edge nodes (5k–10k sockets each) behind an L4/L7 sticky/stateless LB, serialize each outbound broadcast JSON string **once per room** (`const payload = JSON.stringify(frame)`) instead of per socket, and upgrade from Redis Pub/Sub to **Redis Sharded Pub/Sub (`SPUBLISH`/`SSUBSCRIBE`)** or **NATS JetStream** if cross-node pub/sub fan-out saturates a single Redis shard.

### Bottleneck 2: Reconnect DB Read Storms (Thundering Herd)
- **Problem**: If an edge node restarts or a mobile network blips during a final over, 25,000 fans reconnect simultaneously with `/ws?matchId=demo&since=52`. Sending 25,000 concurrent `SELECT * FROM balls WHERE seq > 52` queries directly to Neon Postgres will exhaust connection pools and spike p99 latency.
- **What Iteration 1 Implements**: Redis hot ball ring-buffer cache (`krikbuzz:hotballs:<matchId>`) populated on every delivery, plus exponential backoff on client reconnect.
- **100k Evolution**:
  1. Serve `since > 0` catch-up replays directly from **Redis hot ring buffers** (in-memory O(k) slice in <1 ms) with Postgres queried only on cache miss or cold cycle boot.
  2. Add **randomized jitter** to client reconnect backoff (`base * 2^attempt * random(0.5, 1.5)`) to flatten thundering herds.
  3. Route read-heavy analytical workloads (**Ask the Match** Stage 2 aggregations, leaderboards, historical ball lookups) to **Neon Read Replicas** while reserving the primary writer exclusively for ball commits and prediction transactions.

### Bottleneck 3: Wicket-Time Chat Write Bursts & Browser DOM Saturation
- **Problem**: When a star batter gets out or hits a match-winning six, fan chat spikes from 20 msgs/sec to 5,000+ msgs/sec. Synchronous `INSERT INTO chat_messages` per message locks Postgres WAL/indexes, while pushing 5,000 DOM nodes/sec freezes mobile browsers.
- **What Iteration 1 Implements**: Redis atomic Lua sliding-window rate limiter (`5 msgs / 10s`), fail-closed moderation before persistence, and bounded client chat buffer (`slice(-99)`).
- **100k Evolution**:
  1. **Write-Behind Batch Persistence via Redis Streams**: Immediately upon passing rate limit + moderation, publish the approved chat frame to Redis Pub/Sub for sub-50ms live fan-out AND append (`XADD`) to a durable **Redis Stream (`stream:chat:approved`)**. Background consumer-group workers bulk-`INSERT` 200–500 messages per Postgres transaction every 250–500 ms (cutting DB write IOPS by >100×).
  2. **Materialized Scoreboard Snapshots & Event-Log Recovery (Order-Book Pattern)**: Keep the canonical live match state in a hot materialized snapshot (Redis Hash + periodic Postgres checkpoint), with the append-only `balls` log acting as the deterministic replay ledger for crash recovery.
  3. **Sharded Chat Rooms & Dynamic Slow-Mode**: Automatically partition fans into logical stadium chat pods (e.g., 500–1,000 fans per shard) and dynamically tighten slow-mode + batch client renders (`requestAnimationFrame` + virtualized list) so mobile DOM frame rates stay at 60 FPS even during a wicket storm.

### Bottleneck 4: Multi-Tier Moderation Cost & Latency
- **Problem**: Sending every single chat message directly to a large LLM costs dollars per minute and adds 600–1,500 ms of tail latency at high volume.
- **What Iteration 1 Implements**: 2-layer fail-closed pipeline: **0 ms Layer 1** deterministic normalized/obfuscation filter → **Layer 2** free/dedicated classifier (`omni-moderation-latest` or `llm-fast`).
- **100k Evolution**: Add a **3-tier confidence cascade**:
  - **Tier 1 (0 ms, free)**: Deterministic regex/Aho-Corasick + leetspeak normalization catches ~70% of obvious abuse instantly.
  - **Tier 2 (<40 ms, low-cost/free)**: Dedicated lightweight moderation classifier (`omni-moderation-latest` or self-hosted quantized DeBERTa toxicity model) auto-approves high-confidence clean banter (`score < 0.15`) and auto-rejects clear violations (`score > 0.85`).
  - **Tier 3 (selective LLM escalation)**: Escalate only the narrow **gray-zone band (`0.15 ≤ score ≤ 0.85`, ~2–5% of traffic)**—such as sarcastic cricket banter vs veiled harassment—to `LLM_FAST_*`, keeping p95 latency under 60 ms and LLM moderation spend negligible.
