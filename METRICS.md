# Krikbuzz Live — Reproducible Benchmarks & Performance Metrics

Every number in this document comes verbatim from recorded benchmark runs executed on this repository with **zero modifications to application source code**. Machine-readable JSON proofs (with all secrets redacted) live in [`benchmarks/results/`](benchmarks/results/).

---

## 1. Executive Summary

| Optimization / System Capability | Baseline | Optimized / Measured | Improvement / Verdict | Script & JSON Proof |
| --- | --- | --- | :---: | --- |
| **Hot Replay Cache — Up-to-Date Reconnect (`since = lastSeq`)** | PG Direct: `3.22 ms` p50 / `5.07 ms` p95 | Redis Fast Path 1: `0.58 ms` p50 / `0.88 ms` p95 | **-81.87% p50 / -82.73% p95** (0 DB queries) | [`01-replay-cache.bench.ts`](benchmarks/01-replay-cache.bench.ts) · [`01-replay-cache.json`](benchmarks/results/01-replay-cache.json) |
| **Hot Replay Cache — 20-Ball Incremental Catch-Up** | PG Direct: `3.19 ms` p50 / `5.00 ms` p95 | Redis ZSET `ZRANGEBYSCORE`: `0.71 ms` p50 / `1.17 ms` p95 *(App `defaultFetchReplay`: `2.21 ms` / `3.47 ms`)* | **-77.91% p50 / -76.53% p95** *(App path: **-30.70% / -30.62%**)* | [`01-replay-cache.bench.ts`](benchmarks/01-replay-cache.bench.ts) · [`01-replay-cache.json`](benchmarks/results/01-replay-cache.json) |
| **PostgreSQL B-Tree Index Plans (`EXPLAIN ANALYZE`)** | 5,300 `balls` / 1,250 `predictions` rows | `Index Scan` (`balls_match_cycle_seq_idx`, `predictions_settle_idx`): **`0.029–0.083 ms`** | **0 Seq Scans**, `0` disk reads (100% buffer hits) | [`01-replay-cache.bench.ts`](benchmarks/01-replay-cache.bench.ts) · [`01-replay-cache.json`](benchmarks/results/01-replay-cache.json) |
| **2-Instance WebSocket Fan-Out (500 Concurrent Clients)** | 250 + 250 raw `ws` clients across 2 Node processes + Redis Pub/Sub | **10,000 / 10,000** frames delivered (`0` drops, `0` dups); pure fan-out spread **`5.03 ms` p50 / `6.81 ms` p95** | **100% delivery**, `27.64 ms` p50 / `40.98 ms` p95 full commit→last cross-instance | [`02-ws-fanout-scale.bench.ts`](benchmarks/02-ws-fanout-scale.bench.ts) · [`02-ws-fanout-scale.json`](benchmarks/results/02-ws-fanout-scale.json) |
| **100-Client Simultaneous Reconnect Avalanche** | 100 clients offline across 10 deliveries, reconnecting together | **`100 / 100`** exact sequence `[61..70]`, `0` gaps, `0` duplicates | **100% zero-gap catch-up** (`44.31 ms` p50 / `55.08 ms` p95) | [`02-ws-fanout-scale.bench.ts`](benchmarks/02-ws-fanout-scale.bench.ts) · [`02-ws-fanout-scale.json`](benchmarks/results/02-ws-fanout-scale.json) |
| **Atomic Redis Lua Rate Limiter (500 Concurrent Bursts)** | 25 users × 20 concurrent bursts split 50/50 across 2 instances (`5 / 10s` rule) | Exact `125` allowed (`201`) / `375` rejected (`429`), exact `125` Postgres rows | **0% cross-instance race leakage**; single-op Lua **`0.71 ms` p50 / `1.17 ms` p95** (`8.58 ms` p95 under 500-way burst) | [`03-lua-ratelimit.bench.ts`](benchmarks/03-lua-ratelimit.bench.ts) · [`03-lua-ratelimit.json`](benchmarks/results/03-lua-ratelimit.json) |
| **4-Stage Grounded AI Verifier & Layer-1 Moderation** | 40-case adversarial suite + 5 valid grounded controls | **`35 / 35` attacks caught**, **`0 / 10` false positives** | **100% catch rate, 0% FP** at **`0.004 ms` p95 / `0.005 ms` p99** (`< 1 ms`) | [`04-ai-guardrails-and-latency.bench.ts`](benchmarks/04-ai-guardrails-and-latency.bench.ts) · [`04-ai-guardrails-and-latency.json`](benchmarks/results/04-ai-guardrails-and-latency.json) |
| **NVIDIA NIM `reasoning_budget: 128` Tuning (Live A/B)** | Uncapped `nemotron-3.5-super-vl-120b-a12b`: `6,383.85 ms` p50, **`33.33%`** non-empty | `reasoning_budget: 128`: **`1,003.07 ms` p50**, **`100%`** non-empty & grounded | **-84.29% p50 latency (-81.02% mean)**, **+66.67pp reliability** (`33.3% → 100%`) | [`04-ai-guardrails-and-latency.bench.ts`](benchmarks/04-ai-guardrails-and-latency.bench.ts) · [`04-ai-guardrails-and-latency.json`](benchmarks/results/04-ai-guardrails-and-latency.json) |
| **Active-Viewer Guard (Idle AI Quota Protection)** | 5 high-excitement ticks with 1 active WS viewer → `5` LLM calls | Same 5 ticks with 0 active WS viewers → **`0` LLM calls** | **100% idle LLM call elimination** (~`10,464` background calls/day avoided on 24/7 3s ticks) | [`04-ai-guardrails-and-latency.bench.ts`](benchmarks/04-ai-guardrails-and-latency.bench.ts) · [`04-ai-guardrails-and-latency.json`](benchmarks/results/04-ai-guardrails-and-latency.json) |
| **Retention Sweep Storage Bound (`demo`)** | Unbounded 40-day continuous 3s match: ~`1,152,000` ball rows | Capped at `<= 3` recent cycles (`<= 180` balls); verified pruning old cycles while preserving `50/50` next-cycle pre-predictions | **99.98% 40-day row reduction** (`0` lookahead prediction loss) | [`01-replay-cache.bench.ts`](benchmarks/01-replay-cache.bench.ts) · [`01-replay-cache.json`](benchmarks/results/01-replay-cache.json) |
| **Production Frontend & Offline PWA Footprint** | Uncompressed `client/dist/`: `430.41 KiB` (9 files) | Initial critical transfer: **`101.07 KiB` gzip** (`93.93 KiB` JS + `6.49 KiB` CSS + `0.65 KiB` HTML); `sw.js` `6.46 KiB` gzip | **12 precache entries / 8 assets (`147.86 KiB` gzip)**, **`0` `.mp4` precache bloat** | [`05-frontend-pwa-footprint.bench.ts`](benchmarks/05-frontend-pwa-footprint.bench.ts) · [`05-frontend-pwa-footprint.json`](benchmarks/results/05-frontend-pwa-footprint.json) |

---

## 2. Test Environment & Reproduction

### Recorded Hardware & Software Environment
- **Recorded Timestamp (UTC):** `2027-01-02T08:58:39Z` – `2027-01-02T08:59:36Z` (total suite duration: `67.85 s`)
- **CPU:** Intel Core Ultra 5 225H (14 logical cores)
- **Memory:** `15.44 GB` RAM
- **OS:** Windows 11 (`win32 x64`, build `10.0.26300`)
- **Runtime:** Node.js `v24.18.0`, TypeScript runner `tsx v4.23.16`
- **Local Services (Docker `29.6.1`):** PostgreSQL `16.16` (`postgres:16-alpine` on `127.0.0.1:15433`) & Redis `7.4.12` (`redis:7-alpine` on `127.0.0.1:6380`)
- **Methodology:** Both PostgreSQL 16 and Redis 7 ran on **local Docker loopback** for an apples-to-apples comparison free of artificial WAN latency inflation. All timed micro-benchmarks used `process.hrtime.bigint()` after **50 warm-up iterations** and **500 timed iterations** (3,200 evaluations for the deterministic AI verifier).

### Copy-Paste Reproduction Commands
```bash
# 1. Start local Redis (6380) and an isolated local PostgreSQL 16 container (15433)
docker compose up -d redis
docker run --rm -d --name krikbuzz-bench-postgres \
  -e POSTGRES_USER=krikbuzz_bench -e POSTGRES_PASSWORD=benchpass -e POSTGRES_DB=krikbuzz_bench \
  -p 127.0.0.1:15433:5432 postgres:16-alpine

# 2. Ensure production client bundle exists for Benchmark 05
npm --workspace client run build

# 3. Run the entire suite (writes JSON proofs to benchmarks/results/*.json)
npx tsx benchmarks/run-all.ts

# Or run any individual benchmark standalone:
npx tsx benchmarks/01-replay-cache.bench.ts
npx tsx benchmarks/02-ws-fanout-scale.bench.ts
npx tsx benchmarks/03-lua-ratelimit.bench.ts
npx tsx benchmarks/04-ai-guardrails-and-latency.bench.ts
npx tsx benchmarks/05-frontend-pwa-footprint.bench.ts

# 4. Clean up the temporary Postgres benchmark container when done
docker rm -f krikbuzz-bench-postgres
```
*(Optional: set `SKIP_PROD_HEALTH_CHECK=1` to skip the lightweight 10-request read-only Caddy health check in Benchmark 02.)*

---

## 3. Detailed Benchmark Breakdowns

### Benchmark 01 — Redis ZSET Hot Replay Cache vs. PostgreSQL 16 (`01-replay-cache.json`)
Database seeded with **5,300** `balls` rows (`10` archive matches + `300` rows on target match with `240` active-cycle balls) and **1,250** `predictions` rows; `ANALYZE` executed before benchmarking (`50` warm-up, `500` timed iterations).

| Replay Scenario | Path | p50 (ms) | p95 (ms) | p99 (ms) | Throughput (ops/s) | Latency Delta vs. PG |
| --- | --- | :---: | :---: | :---: | :---: | :---: |
| **Incremental (20 missed balls)** | PostgreSQL Direct (`matches` + `balls`) | `3.192` | `4.997` | `6.452` | `293.73` | Baseline |
| **Incremental (20 missed balls)** | App `defaultFetchReplay` (Redis ZSET `ZRANGE`) | `2.212` | `3.467` | `5.989` | `419.70` | **-30.70% p50 / -30.62% p95** |
| **Incremental (20 missed balls)** | Pure Redis `ZRANGEBYSCORE` (`(seq..+inf`) | `0.705` | `1.173` | `1.860` | `1,297.67` | **-77.91% p50 / -76.53% p95** |
| **Fresh Join (full 240-ball cycle)** | PostgreSQL Direct | `3.485` | `5.364` | `7.154` | `273.16` | Baseline |
| **Fresh Join (full 240-ball cycle)** | App `defaultFetchReplay` (Redis ZSET) | `2.384` | `4.068` | `6.862` | `385.28` | **-31.59% p50 / -24.16% p95** |
| **Up-to-Date Reconnect (`since = lastSeq`)** | PostgreSQL Direct | `3.222` | `5.071` | `6.120` | `294.59` | Baseline |
| **Up-to-Date Reconnect (`since = lastSeq`)** | Redis Fast Path 1 (`GET meta`, 0 DB queries) | `0.584` | `0.876` | `1.130` | `1,655.25` | **-81.87% p50 / -82.73% p95** |

**PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` & Micro-Optimizations:**
- `balls` by `(match_id, cycle, seq)`: **`Index Scan`** (`balls_match_cycle_seq_idx`), planning `0.083 ms`, execution **`0.083 ms`**, `14` shared buffer hits / `0` disk reads.
- `predictions` lock & settlement lookups: **`Index Scan`** (`predictions_settle_idx`), execution **`0.050 ms`** & **`0.029 ms`**, `0` Seq Scans.
- Atomic Redis Lua G2 summary merge (`UPDATE_META_SUMMARY_LUA`, 500 ops): `0.529 ms` p50 / **`0.891 ms` p95** (`1,755.31 ops/s`).
- Per-match distributed lock (`withMatchLock`, 200 ops): `1.045 ms` p50 / `1.860 ms` p95 (`890.92 ops/s`).
- Retention sweep (`runRetentionSweep(matchId, 5)`): pruned `30` expired balls & `100` expired predictions while preserving **`50 / 50`** pre-submitted Cycle 6 lookahead predictions.

**Why it moved the needle:** Serving reconnects from Redis eliminates Postgres query planning, connection pool checkout, and row deserialization on reconnect spikes, while keeping `<= 300` serialized JSON balls hot in memory and bounding Postgres growth on `demo` by `99.98%` over 40 days. *(Note: On production deployments with remote Postgres like Neon, offloading replay reads from WAN DB to co-located Redis yields an even larger absolute millisecond savings; benchmarking both locally proves the structural win even at loopback RTT.)*

---

### Benchmark 02 — 2-Instance WebSocket Fan-Out & 100-Client Reconnect Avalanche (`02-ws-fanout-scale.json`)
Two isolated Node.js OS processes (`bench-1` on `:4001`, `RUN_DEMO_SIMULATOR=true`; `bench-2` on `:4002`, `RUN_DEMO_SIMULATOR=false`) sharing local Redis Pub/Sub & PostgreSQL. For each tier, clients split **50/50** across Instance 1 and Instance 2 while **20** Admin `/simulate` deliveries were committed on Instance 1.

| Concurrent Clients (Split) | Deliveries (Received / Expected) | Dropped / Dups | Pure Fan-Out Spread (1st → Last Client) | Full Commit → Last Cross-Instance Client (p50 / p95 / p99) | Peak RSS (Inst 1 / Inst 2) | Incremental RSS / Conn |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **100** (`50 + 50`) | `2,000 / 2,000` (**100%**) | `0 / 0` | `2.00 ms` p50 / `2.94 ms` p95 | `29.35 ms` / `42.17 ms` / `44.59 ms` | `221.6 MB` / `224.3 MB` | `12.92 KB` |
| **250** (`125 + 125`) | `5,000 / 5,000` (**100%**) | `0 / 0` | `3.64 ms` p50 / `4.59 ms` p95 | `27.38 ms` / `37.18 ms` / `39.49 ms` | `224.2 MB` / `217.6 MB` | `2.54 KB` |
| **500** (`250 + 250`) | `10,000 / 10,000` (**100%**) | `0 / 0` | **`5.03 ms` p50 / `6.81 ms` p95** | **`27.64 ms` / `40.98 ms` / `42.03 ms`** | `245.9 MB` / `218.5 MB` | `45.73 KB` |

- **100-Client Simultaneous Reconnect Avalanche (`10` offline balls, `[61..70]`):** **`100 / 100` (`100%`)** zero-gap, zero-order-error, zero-duplicate catch-up via the `replaying → live` buffer; catch-up latency **`44.31 ms` p50 / `55.08 ms` p95 / `56.59 ms` p99** (`0` connection failures, `1,697.38 clients/s`).
- **Production Read-Only Caddy Check (`10` hits to `https://krikbuzz-live-prod.duckdns.org/api/health`):** `10 / 10` HTTP `200`, exact **`5` `ec2-1` / `5` `ec2-2`** round-robin split (`79.02 ms` p50 WAN RTT).

**Why it moved the needle:** Publishing committed deliveries over Redis Pub/Sub lets stateless WS nodes scale horizontally with sub-7ms pure socket fan-out spread across 500 clients (`~30 ms` total including Postgres ACID commit), while the synchronous `replaying → live` drain prevents lost or duplicated frames during reconnect storms.

---

### Benchmark 03 — Atomic Redis Lua Rate Limiter Under Concurrent Bursts (`03-lua-ratelimit.json`)
Enforces `5 messages / 10s` per user via an atomic Redis ZSET Lua script (`SLIDING_WINDOW_LUA`). Tested with **25 users × 20 simultaneous requests = 500 concurrent requests** split 50/50 across 2 OS instances.

| Test Mode | Allowed / Expected | Rejected / Expected | Race Leakage | p50 (ms) | p95 (ms) | p99 (ms) | Throughput |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Pure Lua — Steady-State Single Op (`500` ops)** | — | — | — | **`0.708`** | **`1.168`** | **`1.702`** | `1,338.65 ops/s` |
| **Pure Lua — 500 Concurrent Burst (`25 × 20`)** | `125 / 125` | `375 / 375` | **`0%` (0/500)** | **`4.559`** | **`8.575`** | **`9.069`** | `48,894.50 ops/s` |
| **2-Instance HTTP Chat Burst (`250 + 250` POSTs)** | `125` (`201`) / `125` | `375` (`429`) / `375` | **`0%` (0/500)** | `240.61` (`429`) | `292.63` (`429`) | `293.05` (`429`) | `1,072.93 req/s` |

- **PostgreSQL Verification:** Exactly **`125`** rows persisted in `chat_messages` across `25 / 25` users (`0` other HTTP errors, `0` leaked excess writes).

**Why it moved the needle:** Because `ZREMRANGEBYSCORE` + `ZCARD` + `ZADD` execute atomically inside a single Redis Lua script, two Node.js processes handling simultaneous requests from the same user can never interleave check-then-increment operations — eliminating TOCTOU race leakage completely.

---

### Benchmark 04 — AI Grounding Accuracy, Moderation Precision, NVIDIA NIM A/B & Active-Viewer Guard (`04-ai-guardrails-and-latency.json`)

#### A. Deterministic 40-Case Adversarial Suite (+ 5 Valid Grounded Controls)
| Category | Cases | Caught / Correct | Rate |
| --- | :---: | :---: | :---: |
| Fabricated / Out-of-Range `#seq` Citations (`verifyAskDraft`) | 10 | `10 / 10` | **100%** |
| Numeric / Run-Total Hallucinations (`verifyAskDraft`) | 10 | `10 / 10` | **100%** |
| Innings 2 Wrong `battingTeam` Attribution (`verifyAskDraft`) | 5 | `5 / 5` | **100%** |
| False-Duck Commentary (`2/2`) + Prompt-Injection Attacks (`3/3`) | 5 | `5 / 5` | **100%** |
| English / Hinglish / Devanagari Abuse (`runLayer1Moderation`) | 5 | `5 / 5` | **100%** |
| Safe Passionate Cricket Banter (`"Kill that chase!"`, `"Assam won"`, etc.) | 5 | `5 / 5` allowed | **0% FP** |
| Valid Grounded Innings 2 Control Drafts (`verifyAskDraft`) | 5 | `5 / 5` accepted | **0% FP** |
| **Overall Adversarial Catch / Benign Precision** | **35 attacks / 10 benign** | **`35 / 35` caught · `0 / 10` FP** | **100% / 0% FP** |

- **Deterministic Verifier Latency (`3,200` timed evals):** `0.002 ms` p50 / **`0.004 ms` p95** / **`0.005 ms` p99** (`388,264.7 ops/s`).
- **Layer-1 Moderation Latency (`1,000` timed evals):** `0.027 ms` p50 / **`0.038 ms` p95** / **`0.046 ms` p99** (`40,749.6 ops/s`).

#### B. NVIDIA NIM `reasoning_budget: 128` vs. Uncapped Baseline (Live Controlled A/B)
Model: `nvidia/nemotron-3.5-super-vl-120b-a12b` (`max_tokens: 1024`, `stream: false`, `2.5 s` spacing between calls).

| Configuration | Runs | Latency p50 (ms) | Latency Mean (ms) | Reasoning Tokens / Run | Non-Empty `content` Rate | Grounded Valid Rate |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Uncapped Baseline** (no `reasoning_budget`) | 3 | `6,383.85` | `6,391.71` | `1024, 1024, 838` | `33.33%` (`1 / 3`) | `33.33%` (`1 / 3`) |
| **Optimized (`reasoning_budget: 128`)** | 5 | **`1,003.07`** | **`1,213.21`** | `127, 127, 127, 127, 127` | **`100%` (`5 / 5`)** | **`100%` (`5 / 5`)** |
| **Measured Improvement** | — | **-84.29% p50** | **-81.02% mean** | **-86.8% avg reasoning tokens** | **+66.67pp** | **+66.67pp** |

#### C. Active-Viewer Guard (Idle Quota Protection)
- **Idle Window (`0` WS clients, 5 high-excitement deliveries):** **`0` LLM calls**.
- **Active Window (`1` WS client connected, same 5 deliveries):** **`5` LLM calls** (**`100%` idle reduction**).
- **24/7 Demo Impact:** At 1 delivery / 3s (`28,800` balls/day), an unguarded loop would trigger ~`9,504` high-excitement commentary calls + `960` G2 innings summaries (`~10,464` background LLM calls/day) even with zero viewers; the Active-Viewer Guard holds idle spend to **`0` calls/day**.

---

### Benchmark 05 — Production Frontend Bundle & PWA Footprint (`05-frontend-pwa-footprint.json`)

| Asset / Metric | Raw Size | Gzip Size | Brotli Size |
| --- | :---: | :---: | :---: |
| Main App Bundle (`assets/index-Ba76LflP.js`) | `325.54 KiB` | **`93.93 KiB`** | `80.85 KiB` |
| Main Stylesheet (`assets/index-CB9FOH68.css`) | `31.51 KiB` | **`6.49 KiB`** | `5.66 KiB` |
| Entry HTML (`index.html`) | `1.25 KiB` | `0.65 KiB` | `0.45 KiB` |
| **Initial Critical Transfer (`HTML + JS + CSS`)** | `358.30 KiB` | **`101.07 KiB`** | `86.96 KiB` |
| Service Worker (`sw.js`, `injectManifest`) | `19.15 KiB` | **`6.46 KiB`** | `5.85 KiB` |
| Workbox Precache (`12` manifest entries / `8` unique assets) | `411.26 KiB` | **`147.86 KiB`** | — |
| Total `client/dist/` (`9` files incl. `192px`/`512px` icons) | `430.41 KiB` | `154.32 KiB` | `138.78 KiB` |

- **PWA Verification:** `manifest.webmanifest` (`display: "standalone"`, `192x192` + `512x512` icons); **`0` `.mp4` assets precached** (`mp4PrecachedCount: 0`), preventing video bloat in offline Service Worker storage.

---

## 4. Honest Caveats & Methodology Scope

1. **Local Loopback vs. Production WAN RTT:** Benchmarks 01–03 ran on local loopback (`127.0.0.1`) against co-located Docker PostgreSQL 16.16 and Redis 7.4.12 so comparisons between Redis and PostgreSQL are fair and repeatable. End-to-end user latencies in production add real internet + TLS RTT (~`79 ms` p50 measured via 10 read-only `/api/health` calls to Azure Caddy).
2. **HTTP Burst Client Queueing (Benchmark 03):** In the 500-way simultaneous HTTP chat burst, all 500 `fetch()` POSTs were fired from a single Node benchmark client process at once, so HTTP `429` p95 (`292.6 ms`) reflects local client/server socket queuing during a simultaneous 500-request thundering herd (including 125 Postgres inserts), whereas the underlying atomic Redis Lua enforcement runs at **`0.71 ms` p50 / `1.17 ms` p95** steady-state (`8.58 ms` p95 under 500-way concurrency).
3. **Controlled Live LLM Sample Size (Benchmark 04B):** The NVIDIA NIM A/B comparison intentionally used `n = 3` uncapped vs. `n = 5` tuned runs (with `2.5 s` spacing) to respect NVIDIA NIM's ~40 RPM free-tier limit. Every uncapped failure was directly corroborated by exact API token telemetry (`reasoningTokens: 1024 / completionTokens: 1024`).
4. **Local RSS Includes `tsx` Transpiler Overhead:** Benchmark 02 worker processes ran via `tsx` (~`223 MB` baseline RSS per worker) rather than plain `node dist/index.js`, so incremental RSS/connection (`~13–46 KB/conn` at 100–500 clients) is the more accurate indicator of per-socket scaling overhead.
5. **Single-VM vs. 100k-Fan Scaling:** Demonstrating 500 concurrent clients across 2 local Node instances validates horizontal Redis Pub/Sub correctness and low per-socket fan-out spread (`6.81 ms` p95); reaching 100k concurrent fans requires scaling out stateless WS edge pods, Redis Cluster/NATS fan-out, and read replicas as detailed in [`ARCHITECTURE.md`](ARCHITECTURE.md).
