# proof-of-work

Working code that runs. This repo is my public proof of work for freelance
contracts: the tools I actually built and ran, with their real output.

## gig_hunter_find.py — freelance job finder

A single-file Python script (standard library only, no dependencies, no
login, no API key) that searches Freelancer's public projects API for jobs
matching a set of skills, normalizes budgets to USD, scores each job, and
prints a ranked list.

What it does:

- Queries `freelancer.com/api/projects/0.1/projects/active/` for exact
  skill matches only (Python, AI Automation, Automation, Software
  Architecture, and related skills — 8 skills in the current run).
- Normalizes every budget to USD before ranking, so jobs priced in other
  currencies don't crowd out dollar jobs.
- Scores jobs on budget, bid count, and recency, and saves the full ranked
  list as JSON.

Run it:

```sh
python3 gig_hunter_find.py --quick   # 1 page per skill, top 10, ~30 seconds
python3 gig_hunter_find.py           # full run, all pages, saves a JSON file
```

Runs on anything with Python 3 — it was built and run on a laptop and on a
Moto G 2026 phone in Termux with no changes.

## Bid tracker + proposal drafts (slice 2)

- `bid_tracker.py` — JSON ledger (`bids.json`) of jobs found, bids placed,
  follow-ups, and outcomes. A person decides and sends; the software only
  tracks. Seeded with the AI Automation Manager job (Project 40845917) as
  a lead; bid not placed.
- `proposal_draft.py` — fills the Phase-1 proposal template from a job
  listing for human review. Never sends or places anything.
- Tests: `test_bid_tracker.py`, `test_proposal_draft.py` (53 tests total).

## Live runs (real output, not a demo)

- **2026-12-01, first run:** 288 projects ranked (budget max >= $20 USD).
  Top result: "AI Automation Manager, Property Ops" — $30 max, 36 bids,
  posted 0h earlier.
- **2026-12-01, same evening, on the phone (Termux):** 289 projects
  ranked, saved to `runs/2026-12-01-2205-find.json`. Same job on top at
  39 bids.

## What it does not do

It only reads the public projects API. It never logs in, never places a
bid, never sends a message. Finding is automated; deciding and bidding are
done by a person. That line is deliberate.

## Audits — phone and Lenovo inventory scripts

Two read-only audit scripts that inventory a machine before any build
work starts. Neither moves, deletes, renames, or syncs anything, and
neither prints the contents of secret files — those are listed by name
only.

- **`audits/phone_audit.sh`** — Moto G 2026, run in Termux. Inventories
  all of shared storage plus Termux home, SHA-256 manifests, duplicates,
  and the AGIOS target hunt. Outputs to `~/audit/`. Run plugged in on
  Wi-Fi; hashing ~100 GB takes hours. What it found on the real run
  (2026-11-29): 16,167 files in shared storage + 42,066 in Termux home,
  the 10.57 GB `apex_phone_build.db` and 3.05 GB `continuity.db`, and a
  Termux reset dated 2026-06-06.
- **`audits/lenovo_audit.ps1`** — Lenovo IdeaCentre AIO, run in
  PowerShell. Storage breakdown, WSL2/Ubuntu + 1 TB drive checks,
  Syncthing folder locations, AGIOS target hunt, full SHA-256 manifest,
  duplicates, sensitive-name list (names only), resume hunt, and a
  Codex/Ollama/Docker inventory. Outputs to `%USERPROFILE%\Audit`.
  `-QuickTest` runs the short version first (Documents manifest only).

## ts-cli-demo — TypeScript local-first AI CLI (portfolio demo)

A small TypeScript demo CLI built as portfolio proof for a local-first AI
CLI job: a provider/model picker (Ollama, OpenAI-compatible, deterministic
stub), an agent loop with retries/timeouts/caps/logging/safe cancellation,
an MCP client, an OpenAPI integration (spec → tools), and
Windows/macOS/Linux installers, with tests and a smoke script.

- `ts-cli-demo/` — the demo. Verified on this VM (Node v24.22.1):
  clean build, **52/52 tests pass**, smoke script **9 passed, 0 failed**.
  No secrets: all keys come from environment variables only.
- `ts-cli-demo-research/` — the research behind it (`RESEARCH.md` with
  pinned versions and doc links, `PATTERNS.md` with the patterns ported
  from the Python work).

This is a demo, not a product: it proves the patterns in miniature, it is
not the client's tool, and it must not be presented as production
TypeScript CLI experience at scale. Not yet verified: the Windows/macOS
installers end to end, a live Ollama happy path, and a live
OpenAI-compatible call (no key exists for the demo).

## More coming

Audit scripts and the executable pieces of the AGIOS build land here as
they are verified to run.
