# Patterns survey: Python apex-core → TypeScript demo CLI

Source: `~/workspace/github-apex-core/` — `resilience/`, `observability/`, `xovei-router/`, `calibration/`,
`router-cascade/`, `handoff-core/`, `extractor/`, `dual-db/`. Citations are `path:function` / `path:line` in that tree.
**Heads-up:** the Python code is stdlib-only, local-first, with **no network calls, no LLM provider client, and no MCP
code** — §2–§3 map the closest analogues (scorer, cascade, health), they do not transcribe an existing picker/client.
Where Python is silent, §6 says so plainly.

## 1. Agent-loop hardening

**Retries.** Full-jitter exponential backoff: `delay = uniform(0, min(cap, base * 2**attempt))`, `attempt` 0-based.
Defaults: `base = 1.0 s`, `cap = 30.0 s`, `max_attempts = 3`. `resilience/resilience.py:backoff_delay`,
`DEFAULT_BACKOFF_*`, `DEFAULT_MAX_ATTEMPTS`. Retry budget is a **token bucket**, not just a count: capacity 10 tokens,
refill 1/min, success refunds 1 (capped) — the module docstring's rationale: "5 layers x 3 blind retries = 243x load" is
the failure mode this stops. `resilience/resilience.py:TokenBucket`. Retry gate order, first failing check decides
(`_may_retry`): (1) `attempts >= max_attempts`; (2) **non-idempotent → never retry**; (3) bucket empty → stop
(`gave_up`); (4) past overall deadline → stop. Backoff is clamped to the remaining deadline: `delay = min(delay, max(0,
deadline - now))`. `resilience/resilience.py:run_candidate`.

**Timeouts.** Defaults: per-attempt 30 s, overall deadline 120 s (120 = 3×30 + backoff headroom); each attempt gets
`min(per_attempt_timeout, time_left)`. `resilience/resilience.py:DEFAULT_PER_ATTEMPT_TIMEOUT_S`,
`DEFAULT_OVERALL_DEADLINE_S`. Cascade variant (tighter): total deadline 30 s, per-attempt 10 s, max depth 3.
`router-cascade/router_cascade/cascade.py:DEFAULT_*`. Deadline is checked before every attempt; hitting it ends the run
as `deadline_exceeded` / terminal outcome `budget_exhausted`. **Honest limit (Python): a thread cannot be killed.** A
timeout abandons the attempt and reports `timeout`; the thread may keep running. For a true kill, run the work in a
subprocess (`subprocess.run(timeout=...)`) and wrap that call. `resilience/resilience.py` module docstring. **TS is
better here:** `AbortController` / `AbortSignal.timeout()` genuinely cancels a fetch — use it instead of abandoning a
promise. A timeout counts as a failure for the breaker and costs a retry token, exactly like an exception.

**Idempotency — declared, never guessed.** Every operation must DECLARE `idempotent: bool`; no default — the constructor
raises if it is `None`. `resilience/resilience.py:Operation.__init__`. Non-idempotent (send, charge, append without a
key) is attempted exactly once and NEVER retried, whatever failed. `resilience/resilience.py:_may_retry`. Idempotent =
safe to run twice with same inputs and same effect (read, pure compute, upsert by stable id, creation with an
idempotency key). The ledger enforces this too: `append_event` with a duplicate `idempotency_key` returns the original
event with `replayed: true` instead of writing twice. `handoff-core/agios/events.py:append_event`. Cascade rule:
handlers must be idempotent or caller-guarded — a retried call after a timeout may execute twice.
`router-cascade/router_cascade/cascade.py` module docstring.

**Circuit breaker + bulkhead (per candidate).** Breaker: closed → open after **5 consecutive failures** → half-open
probe after **60 s** → closed on probe success, open again on probe failure. Only one probe in flight in half-open.
`resilience/resilience.py:CircuitBreaker` (`DEFAULT_BREAKER_FAILURE_THRESHOLD = 5`, `DEFAULT_BREAKER_PROBE_INTERVAL_S =
60.0`). Breaker state is per candidate, persistable in SQLite (`resilience/store.py:SqliteBreakerStore`); an `open`
breaker loaded after a restart stays open with the probe interval restarted from boot — a restart never silently closes
a breaker. Health table mirrors the same numbers: `FAILURE_OPEN_THRESHOLD = 5`, `OPEN_COOLDOWN_S = 60`, `STALE_AFTER_S =
3600`. `router-cascade/router_cascade/health.py`. Bulkhead: bounded concurrency per candidate/pool, default **4**;
`acquire(timeout)` returns False when full → fail fast (`bulkhead_rejected`, terminal `budget_exhausted`), never queue
unboundedly. `resilience/resilience.py:Bulkhead`, `DEFAULT_BULKHEAD_SIZE = 4`. Health is consulted **before** scoring:
unhealthy candidates are filtered out and never scored; after every attempt the outcome is recorded (`record_success` /
`record_failure`) so the next run's health is live. `router-cascade/router_cascade/cascade.py`.

**Terminal outcomes — the G1 taxonomy.** Exact labels, used everywhere (runner, cascade, digest, checker): `success`,
`hard_error`, `budget_exhausted`, `gave_up`, `looped`, `wrong`. `observability/digest.py:TERMINAL_OUTCOMES`.
`run_candidate` mapping: `success`→`success`; `failed`/`timeout`→`hard_error`;
`deadline_exceeded`/`bulkhead_rejected`→`budget_exhausted`; `breaker_open`→`gave_up`. `wrong` is **never assigned by the
runner** — only the checker or a human may call a result wrong. `resilience/resilience.py` module docstring. Recoverable
vs fatal: a *call failure* (exception/timeout) fails over to candidate #2 **once**; a second call failure in the same
run ends it immediately as `failed_explicit` — never silent, never infinite. A *verifier rejection* escalates to the
next candidate while `max_depth` (default 3) remains.
`router-cascade/router_cascade/cascade.py:MAX_CALL_FAILURES_PER_RUN = 2`. No eligible candidates → `failed_explicit`
with reason `no_eligible_candidates` (plus the exclusion reasons).

**Safe cancellation.** The Python code has **no cancellation primitive** (no signal handling in the surveyed modules).
Cancellation is approximated by the deadline: the run stops waiting, the abandoned thread lingers. TS rule to implement
instead: one `AbortSignal` per run, passed into every attempt; on abort, stop scheduling retries, release the bulkhead
slot, return a `cancelled` status — do **not** map it to `hard_error` (not a candidate failure; must not trip the
breaker or cost a retry token).

**Smoke-test shape.** A `demo` command that runs toy in-process handlers end-to-end through the real cascade (not a mock
of it). `router-cascade/router_cascade/cli.py` module docstring. Extractor CLI prints a one-line human summary plus a
machine-readable `--report` JSON file. `extractor/extractor.py:main`. The digest exits 0 even on an empty store — an
empty system is a reportable state, not an error. `observability/digest.py` module docstring.

## 2. Provider / model picker behaviour

No LLM provider client exists in the Python tree. The picker analogue is the XOVEI scorer + cascade ranking.

**Scoring formula (XOVEI Router Score v1.0).** `xovei-router/xovei_scoring.py` — status: IMPLEMENTED, UNCALIBRATED.
Weights are advisory, not fitted; never cite a score as calibrated. `score = 0.35*capability_match + 0.25*performance +
0.15*health + 0.15*availability + 0.10*track_record - 0.20*risk` (balanced; positive weights sum to 1.00). Profiles
(`PROFILES`): conservative (0.30/0.20/0.20/0.20/0.10, risk −0.30); balanced (0.35/0.25/0.15/0.15/0.10, risk −0.20);
aggressive (0.45/0.30/0.10/0.05/0.10, risk −0.10). Every factor graded [0, 1]. Unknown `availability` / `track_record`
default to neutral **0.5**, recorded in `defaults_applied` on the decision — never silent. `xovei_scoring.py:_factors`,
`NEUTRAL = 0.5`. Round the total to 6 decimals **before** banding (binary floats make exact-threshold totals land a hair
below). `xovei_scoring.py:score`. The record always carries `authorization: None` and `score_semantics: "uncalibrated
advisory ranking; not authorization"` — a score is a ranking, never permission. The older handoff-core scorer
(`handoff-core/agios/xovei.py:route`) is a 4-factor variant (capability .40, performance .30, risk −.20, health .10) —
superseded by v1.0; do not copy both.

**Bands and hard gates.** `score >= 0.65` → `ROUTE_PROPOSAL`; `0.45 <= score < 0.65` → `REVIEW` (hold for a
human/approval); `< 0.45` → `ABSTAIN`. `xovei_scoring.py:THRESHOLD_ROUTE = 0.65`, `THRESHOLD_REVIEW = 0.45`. Hard gates,
in this order (`_check_gates`): any factor outside [0, 1] → `ABSTAIN`; `risk > 0.8` → **`QUARANTINE`** (release only by
an approval record outside the scorer, never by the scorer itself); `available == false` → `ABSTAIN`; `policy_allowed ==
false` → `ABSTAIN`; `dependencies_ready == false` → `ABSTAIN` (fail-closed — this flag has **no default**;
`from_handoff_candidate(..., dependencies_ready=...)` is a required keyword argument); negative `margin` → `ABSTAIN`
(Guard-Stop). A gated candidate's record has `score: None` and a readable reason in `reasons[0]`. `route()` returns the
best *scored* candidate plus `ranking: [{candidate, score, decision}]`. Empty or fully gated list → `ABSTAIN` (`no
candidates supplied` / the gate reasons).

**Health / availability in the ranking.** Filter first, score second: `filter_healthy` splits candidates into
eligible/excluded **before** scoring; excluded entries carry their reason and are logged on `cascade.started`.
`router-cascade/router_cascade/health.py:filter_healthy`, `router-cascade/router_cascade/cascade.py:run_cascade`.
Unknown candidate (no health row) is **eligible** — "no evidence of failure" is not failure; cold start must be
possible. `health.py:is_healthy`. Stale (last success > 1 h) with a clean record (`failures == 0`) stays eligible,
flagged `stale: true`; stale **with** failures is excluded. A candidate that never succeeded but is below the failure
threshold stays eligible. Cascade order is **cheapest first, ties break by score highest** — not highest-score first.
`cost` is relative (1.0 = baseline: time/battery/compute, not dollars).
`router-cascade/router_cascade/cascade.py:_rank_candidates`. `health` is a graded [0, 1] value (default 1.0);
`availability` is graded (up and reachable *with capacity now*); `track_record` is recent success rate (0.5 = unknown).
`xovei_scoring.py:RouteCandidate`.

**Guard-stop / quarantine + the 10 calibration gates.** `risk > 0.8` → `QUARANTINE`, score `None`; the scorer cannot
release it. `xovei_scoring.py:RISK_QUARANTINE = 0.8`. Checker judging for quarantine: + `quarantined_bad` → correct; +
`quarantined_good` → wrong; + failure → correct; + success → wrong (over-cautious).
`calibration/checker.py:judge_candidate`. The 10 gated update rules for auto-apply — **all** must hold, otherwise emit a
REVIEW proposal and apply nothing (`calibration/calibrator.py:calibrate`, constants at file top): (a) ≥ 30 newly checked
verdicts (`MIN_NEW_CHECKED = 30`); (b) error reduction ≥ 10% relative AND ≥ 0.02 absolute, and holdout (most recent
third, by time) not worse; (c) no single factor weight moves > 0.05 in one update; (d) total weight movement ≤ 0.20,
total threshold movement ≤ 0.05, cumulative drift from v1.0 baseline ≤ 0.50; (e) change written to the ledger with
before/after weights, evidence, and a revert marker; (f) tightening-only — route threshold never decreases, |risk
weight| never decreases, no gate/keyword ever removed or weakened (the calibrator never touches gates or keywords); (g)
no significant drift — PSI < 0.25 and DDM error stream not in `drift` (a drift alarm FREEZES the loop and goes to
REVIEW, it never triggers recalibration); (h) frozen sentinel/golden set passes (no safety-critical regression); (i)
dead-man's switch — last successful loop run within 7 days, else stale; (j) loop not killed or frozen. Rollback criteria
recorded on every apply: recommend rollback if error on the next 30 checked outcomes exceeds `error_after + 0.05` or PSI
≥ 0.25. (`calibration/calibrator.py:_apply`, `rollback_criteria`).

**What a "structured list" of models should show.** Mirror the `route()` ranking record and the `cascade.started` ledger
payload — one row per candidate: `{candidate, score, decision, cost, health, availability, track_record, risk,
factors{...}, contributions{...}, defaults_applied[...], reasons[...]}` plus an `excluded` list of `{candidate,
reason}`. A candidate with no health row shows `health: "unknown (never observed)"`, never a fabricated number.
`xovei_scoring.py:route`, `router-cascade/router_cascade/cascade.py:run_cascade`, `health.py:is_healthy`.

**Bucketing (routing text to a bucket, not a model).** Keyword affinity: distinct bucket keywords present as whole words
/ 3, capped at 1.0. **Token matching, not substring** ("databases" must NOT match "database").
`xovei_scoring.py:bucket_affinity`, `AFFINITY_HITS_FOR_FULL = 3`. 18 buckets in fixed order (tie-break order); the
fallback `UNCLASSIFIED_BUT_INDEXED` has no keywords and is never a scored target. `xovei_scoring.py:BUCKETS`. Bucket
arithmetic (balanced): `total = 0.35*affinity + 0.325` — 3+ hits → 0.675 ROUTE_PROPOSAL, 2 hits → 0.558 REVIEW, 1 hit →
0.442 ABSTAIN, 0 hits → 0.325 ABSTAIN. `xovei_scoring.py:route_atom`. BM25 variant: 10 exemplar phrases per bucket,
SQLite FTS5 (`porter unicode61`), `combined = 0.7*bm25_norm + 0.3*keyword_hit` where `bm25_norm = 1/(1 + (bm25_bucket -
bm25_best))`; no-match buckets get 0. The blend applies only when BM25 fired — otherwise the pure keyword path is used,
so a BM25 miss cannot make a strong keyword match unroutable. BM25-only evidence tops out at REVIEW (0.57), never
ROUTE_PROPOSAL. Path is logged on every routing as `bucketing_path`: `bm25` | `keyword` | `fallback`.
`router-cascade/router_cascade/bucketing.py` (`BM25_WEIGHT = 0.7`, `KEYWORD_WEIGHT = 0.3`, `combined_scores`).

## 3. Integration patterns (external tools / services)

**No live external-service client exists in the surveyed tree** (no HTTP, no subprocess tool calls in production code;
the only `subprocess` uses are in tests and one docstring suggestion). `rre/external.py` is a static catalogue of cited
prior art, not a client. The patterns below are the codebase's *invocation discipline* for anything outbound — the TS
demo should implement its provider/MCP/OpenAPI calls as `Operation`/`handler` functions inside these wrappers.

- **Invoke through `run_candidate`, never directly.** Every outbound call goes through `run_candidate(operation, ...)`
with per-attempt timeout, overall deadline, retry budget, breaker, bulkhead, and an `emit` callback.
`resilience/resilience.py:run_candidate`
- **Timeouts:** per-attempt 30 s / overall 120 s defaults (§1); cascade uses 10 s / 30 s. Pass `AbortSignal` in TS so
the timeout is a real cancellation.
- **Error surfacing:** the runner returns a result dict, never raises for a routing outcome: `{status, terminal_outcome,
attempts, result, error, candidate}` with `status` in `success | failed | timeout | breaker_open | bulkhead_rejected |
deadline_exceeded`. `resilience/resilience.py:run_candidate` (return-shape docstring). Only programming errors (e.g. a
bad verifier) raise. `router-cascade/router_cascade/cascade.py:run_cascade` docstring
- **Auth handling:** the Python tree has no auth flow to copy (no API keys are read in the surveyed modules; an
`API_KEY` file found in Drive is flagged for rotation, not consumed). TS rule derived from the surrounding discipline:
credentials are never logged, never stored in ledger/log payloads, and a missing credential is a hard gate (`available
== false` → ABSTAIN), not a retryable error. Approval records are the auth analogue: `issue_approval` binds an exact
plan hash (`action_type`, `resource_scope`, `parameters`) with TTL 1–86400 s (default 900 s); `require_approval`
verifies actor, status, expiry, and the exact plan digest, and can consume the approval (one-shot).
`handoff-core/agios/approvals.py:issue_approval`, `require_approval`, `plan_digest`
- **What is logged:** one structured event per attempt, timeout, retry, and breaker transition, with fields `{candidate,
operation, attempt, timeout_s, error, backoff_s, breaker_state, consecutive_failures, pool, pool_size, tokens}`.
`resilience/resilience.py:run_candidate` (`log(...)` calls)
- **MCP-style tool discovery mapping** (analogical — no MCP code exists): *tool* = `CascadeCandidate{ name,
route_candidate, handler(task), cost }`; *tool list* = the ranked list from `route()` (score, decision, cost, exclusions
with reasons); *tool call* = one cascade stage, ledgered as `cascade.stage_accepted / stage_rejected /
stage_call_failed` with `{stage, candidate, score, cost, outcome, reason, elapsed_ms}` and idempotency key
`cascade-stage:<decision_id>:<stage>`; *tool result validation* = verifiers (§4.3); *server health* = the health table
(§2). `router-cascade/router_cascade/cascade.py`, `router-cascade/router_cascade/verifiers.py`
- **OpenAPI mapping:** each operation is one `Operation` with declared idempotency; a non-idempotent operation (POST
without an idempotency key) is attempted exactly once (§1). The request/response schema is enforced by
`schema_verifier(required_keys, types)` (§4.3). The Python analogue of "never build a query by string concatenation" is
in bucketing: user text is tokenised, each term double-quoted and OR-joined before it reaches FTS `MATCH`.
`router-cascade/router_cascade/bucketing.py` module docstring
- **Failure taxonomy:** distinguish *call failure* (exception/timeout → one failover, then explicit failure) from
*verification rejection* (output produced but bad → escalate to next candidate while depth remains). Never conflate them
in logs or in the terminal reason. §1.

## 4. Observability conventions

**Log event shape (exact).** One JSON object per line, top-level keys **only** `timestamp, component, level, event,
fields` — nothing else. `observability/jsonlog.py:REQUIRED_FIELDS`, `make_event`, `validate_event`. `timestamp`: UTC
ISO-8601 with milliseconds (`_now_iso` in `jsonlog.py` and `resilience.py`). `level`: exactly `debug | info | warning |
error`. `error` = a human should look; `warning` = the system handled it (a retry, a refused call) and the digest counts
it. `observability/jsonlog.py:LEVELS` + module docstring. `fields`: always a dict. `emit()` **refuses** a malformed
event (raises `ValueError`) rather than writing it. `observability/jsonlog.py:JsonLogger.emit`. Rotation: default
`logs/agios.jsonl`, 1 MB per file, 5 files kept (`.1.jsonl` … `.5.jsonl`); a failed rotation must never lose the event
being logged. `observability/jsonlog.py:DEFAULT_MAX_BYTES`, `DEFAULT_BACKUP_COUNT`, `_rotate_locked`. File is the
primary record; the same rows may be mirrored into SQLite (`resilience.store.log_event`, table `resilience_events(ts,
candidate, operation, level, event, fields_json)`) — a separate file from the ledger so a resilience write can never
block a ledger write. `observability/jsonlog.py` module docstring, `resilience/store.py` module docstring + `SCHEMA`.
Malformed lines are counted, never fatal: `parse_log` yields `(line_no, record_or_None, raw_line)`; the digest counts
`None` as malformed. `observability/jsonlog.py:parse_log`.

**Digest format (daily, one screen, no dashboard).** `observability/digest.py:render`, `collect`. Sources, in order:
calibration store (default `state/continuity.db`, opened **read-only** `mode=ro` — the digest must never create,
migrate, or modify a store it only reports on), JSON log (`logs/agios.jsonl`, plus rotated siblings `.1`–`.5`),
resilience DB (`state/resilience.db` when it exists). Sections: Decisions by category; Outcomes by category (G1 labels);
Drift alerts (PSI ≥ 0.25, last 7 days); Heartbeats overdue; Calibrator actions (before/after error + open REVIEW
proposals); Ledger head hash; JSON log (counts by level, top 10 events, malformed-line warning); Resilience events.
Window: last 24 h by default; `--date YYYY-MM-DD` reports that UTC day. Exit code 0 even on an empty store. **"No data"
rule (never invent numbers):** a missing store/table/ file renders literally as `no data (no <table> table in <db>)` or
`no data (log file not found)`; an empty window renders `(none in window)` / `(no events in window)`; an empty ledger
renders `no data (ledger is empty — 0 events)`. `observability/digest.py:NO_DATA`, `render`. Heartbeat rule: overdue =
`now - last_success > (expected_interval_s + grace_s)`; a job that never succeeded is overdue with reason `never
succeeded`. The digest only REPORTS heartbeats; it never writes them. `observability/digest.py:section_heartbeats`.
Ledger head hash is the trust anchor: the latest event's hash; if it matches the last verified head, nothing was
rewritten. `observability/digest.py:section_ledger_head`.

**Verifiers (output checks, cascade stage gate).** A verifier is `(result) -> (accepted: bool, reason: str)`.
`router-cascade/router_cascade/verifiers.py`. `schema_verifier(required_keys, types=None)` — result must be a dict with
the keys present (and of the stated types). `confidence_verifier(min_confidence=0.7, key="confidence")` — numeric
confidence must clear the bar (bool is not numeric). `nonempty_verifier()` — rejects `None` and any empty sized value.
`forbidden_pattern_verifier(patterns)` — rejects when any regex matches the stringified result. `all_of(*v)` /
`any_of(*v)`; `verify_all(list, result)` runs in order, first rejection wins. **A verifier that raises is a rejection,
never a silent pass.** `verifiers.py:verify_all`. Checker verdicts: `correct | wrong | pass | fail | unknown`. `unknown`
is NEVER counted as wrong — silence is not a reward of zero (bandit feedback rule). Outcomes arriving > 90 days after
the decision are stale (`STALE_OUTCOME_MS`). Router-provenance outcomes are judged but excluded from weight calibration
— the loop must not learn from its own shadow. `calibration/checker.py` module docstring, `judge_candidate`.

**Ledger (handoff-core event store).** Hash-linked append-only events: `hash = sha256(canonical_json({event fields,
previous_hash}))`, genesis `previous_hash = "GENESIS"`, `seq = max(seq)+1` (gap-free, under `BEGIN IMMEDIATE`).
`handoff-core/agios/events.py:append_event`, `verify_event_chain`; dual-db variant in `dual-db/dual_db.py:_append_event`
(payload stored as canonical JSON, `id = "evt_" + uuid4 hex`). Canonical JSON everywhere: sorted keys, tight separators
(`","`, `":"`), UTF-8, `ensure_ascii=False`. `handoff-core/agios/util.py:canonical_json`,
`dual-db/dual_db.py:canonical_json`. IDs: `<prefix>_<uuid4 hex>` (`evt_`, `apr_`, `prp_`, `cal_`, `dec_…` with 16 hex
chars for cascade decisions). `handoff-core/agios/util.py:new_id`. Timestamps: ms epoch integers (`now_ms()`), except
dual-db ledger events which use UTC ISO-8601 `Z` strings (`now_iso()`). Do not mix the two in one table. DB connection
discipline (copy exactly): `PRAGMA journal_mode=WAL; synchronous=NORMAL` (handoff-core ledger uses `FULL`);
`busy_timeout=30000`; `foreign_keys=ON`; single connection factory per module (`connect()`).
`dual-db/dual_db.py:connect`, `handoff-core/agios/db.py:connect`, `router-cascade/router_cascade/health.py:connect`.
Health report: counts per table + `PRAGMA foreign_key_check` + schema version + event-chain verification →
`HEALTHY`/`DEGRADED`. `handoff-core/agios/health.py:health_report`.

**Extractor / dual-db quality gates (for the demo's ingest path).** Producer-boundary gate
(`extractor/quality_gate.py:gate_atom`): required fields present; non-empty `source_path` + 64-hex `source_sha256`;
confidence a number in [0, 1]; `id` starts with `atom_`; `content_hash` 64 hex. Failure → **quarantine, never store,
never silently drop** (`extractor/quarantine.py`). Store contract check (`dual-db/dual_db.py:validate_atom`) recomputes
both: `id` must equal `atom_<sha256(canonical_text)[:16]>` and `content_hash` must equal `sha256(canonical_text)`; a
violation rejects the whole batch before any write (`dual-db/dual_db.py:ingest_file`). Checkpoint dedup: a JSON
checkpoint persists seen atom IDs + per-file source hashes; a second run over unchanged input emits 0 new atoms;
unchanged files are skipped by source hash. `extractor/extractor.py:load_checkpoint`, `save_checkpoint`,
`run_extraction`. Chunks: split at headings/blank lines, accumulate to 1800 chars, hard-split preferring a word boundary
within the last 100 chars; chunks < 20 chars are not atoms; > 4000 chars is quality-flagged (`overlong`), not dropped.
`extractor/extractor.py:MAX_CHUNK_CHARS`, `MIN_ATOM_CHARS`, `MAX_ATOM_CHARS`, `split_into_chunks`, `assess_quality`.
Read-back: one call returns the atom row + its sources + every ledger event mentioning it + outgoing/incoming links +
supersedes/superseded-by. Unknown id returns `atom: None`, no exception. `dual-db/dual_db.py:readback`.

## 5. Test conventions

- Framework: stdlib `unittest` only, no pytest. Run from the repo root: `python3 -m unittest <pkg>.tests.test_<name>
-v`. Header of every test file, e.g. `resilience/tests/test_resilience.py:1-13`.
- Naming: `test_<behavior>_<expectation>`, e.g. `test_non_idempotent_never_retried`,
`test_breaker_opens_mid_run_after_failures`, `test_exact_route_threshold`, `test_determinism_c707_regression`
(regression tests named for the defect id).
- Fixtures / determinism: inject a **fake clock** (`FakeClock(now=1000.0)` with `.advance(seconds)`) and a seeded RNG
(`random.Random(7)`) instead of sleeping or relying on wall time (`resilience/tests/test_resilience.py:FakeClock`,
`collect_events`); inject `clock` and `sleep` into the runner so tests control time
(`resilience/resilience.py:run_candidate` params); collect emitted events into a list via `events.append` and assert on
their fields (`test_events_have_required_fields`); use `tempfile` dirs / temp DBs per test, never a shared state file.
- What a good test pins: **exact boundaries** — `test_exact_route_threshold` (0.65 routes),
`test_exact_review_threshold` (0.45 reviews), `test_just_below_review_abstains`; backoff bounds over 200 draws per
attempt, capped at 30 s. **Invariants, not examples** — positive weights sum to 1.00 in every profile;
`backoff_delay(-1)` raises `ValueError`; `idempotent=None` raises. **State machines end-to-end** — breaker open →
half-open after probe interval → closed on probe success / reopened on probe failure; bucket refill over time; success
refunds a token. **Refusal paths** — breaker open refuses *without attempting* (attempts == 0); bulkhead full rejects;
non-idempotent never retried even on failure. **Round-trips and tamper-evidence** — breaker state survives a store
round-trip; ledger chain verifies and tamper fails (`test_chain_verifies_and_tamper_fails`); idempotent replay returns
the original event with `replayed: true`. **CLI behaviour via subprocess** — run the real CLI in a temp dir and assert
exit code + stdout (extractor re-run emits 0 new atoms — the RC-2 dedup proof). `extractor/tests/test_extractor.py`
(~line 472), `dual-db/tests/test_dual_db.py` (~line 295). **Golden/sentinel sets** — frozen expected outputs in
`calibration/golden/*.json` with a hash check; a hash mismatch freezes the loop. `calibration/sentinel.py`,
`calibration/calibrator.py:calibrate` rule (h).
- Test files mirror the module they test (`tests/test_<module>.py`) and import the package with an explicit
`sys.path.insert(0, …)` to the repo root — no installed package, no conftest magic.

## 6. What has NO clean TypeScript equivalent (say plainly)

1. **No LLM provider / model picker exists in the Python code.** No provider client, no model list, no API key handling,
no token counting. §2 maps a *router* scorer onto a picker; the TS demo must invent the provider layer (fetch, auth,
model catalogue) and only borrow the scoring/banding/health shapes. **Token/output caps have no Python precedent at
all** — no `max_tokens`, no output cap, no token budget anywhere in the surveyed modules (grep-verified). Closest
analogues are the retry token bucket (§1) and the 1800-char chunk cap / 4000-char overlong flag in the extractor — caps
on *input chunks*, not model output. The TS demo must set its own `maxTokens` / `maxOutputChars` policy and state it as
new. 2. **No MCP code exists.** §3's MCP mapping is analogical (candidate ≈ tool, stage ledger ≈ tool call, verifier ≈
result validation). No tool-discovery protocol, no JSON-RPC, no schema negotiation to port. 3. **No real
external-service invocation exists.** No HTTP client, no subprocess tool calls in production code, no webhook, no auth
flow. Timeouts, error surfacing, and logging (§3) are ported from the *in-process* runner, not a network client;
retry-after headers, HTTP status mapping, and credential refresh have no precedent here. 4. **Python's thread-timeout
limit inverts in TS.** Python can only *abandon* a hung attempt (the thread lingers); the docstrings warn about this
twice. In TS, `AbortController` genuinely cancels a fetch — strictly better, but it changes the semantics the Python
tests pin. Do not port the abandonment caveat as a feature. 5. **SQLite specifics do not port 1:1.** The Python code
leans on SQLite WAL + `busy_timeout=30000` + `ATTACH DATABASE` for a two-file atomic transaction
(`dual-db/dual_db.py:_attached`), FTS5 (`porter unicode61`) for BM25 and atom search, and `json_extract` in SQL for
read-back (`dual-db/dual_db.py:readback`). In TS (Node `better-sqlite3` / `node:sqlite`) WAL and FTS5 exist, but
`ATTACH` cross-file transactions and `json_extract` availability vary by build — verify per runtime; the single-file
ledger + separate resilience file split (§4) is the portable part, the ATTACH trick is not. 6. **Hash-linked ledger uses
Python `hashlib.sha256` + canonical JSON with `ensure_ascii=False`.** Node's `crypto` matches, but the exact canonical
form (sorted keys, tight separators, UTF-8, no ASCII escaping) must be reimplemented carefully — a different serialiser
silently breaks chain verification against Python- produced ledgers. 7. **No cancellation primitive.** Python has no
SIGINT/AbortSignal handling in the surveyed modules; §1's cancellation rule is new design for TS, not a port.
