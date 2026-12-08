# AGENTS.md — proof-of-work

Instructions for any AI assistant (or contributor) working in this repo.

## What this repo is

Public proof of work for freelance contracts: working code that runs, with
real output. It is **not** the AGIOS build itself. The AGIOS V1 build lives
in the sibling **private** repo
[apex-core](https://github.com/rogersaucier12311-netizen/apex-core).
This repo is public at
<https://github.com/rogersaucier12311-netizen/proof-of-work>, HEAD
`0d2a5315` (Dec 2, 2026).

## Repo layout

- `README.md` — overview, live runs, and the "Working on this repo with
  an AI assistant" section.
- `gig_hunter_find.py` — freelance job finder, stdlib-only Python, no
  login, no API key. Reads Freelancer's public projects API only.
- `bid_tracker.py` + `bids.json` — JSON ledger of jobs found, bids
  placed, follow-ups, and outcomes. Tracks only; a person decides and
  sends.
- `proposal_draft.py` — fills the Phase-1 proposal template from a job
  listing for human review. Never sends or places anything.
- `test_bid_tracker.py`, `test_proposal_draft.py` — 53 tests total.
- `audits/` — read-only inventory scripts: `phone_audit.sh` (Moto G
  2026, Termux) and `lenovo_audit.ps1` (Lenovo IdeaCentre AIO,
  PowerShell). Neither moves, deletes, renames, or syncs anything, and
  neither prints the contents of secret files — names only.
- `ts-cli-demo/` — TypeScript local-first AI CLI **portfolio demo**.
  Provider/model picker, agent loop, MCP client, OpenAPI integration,
  installers, tests, smoke script.
- `ts-cli-demo-research/` — research behind the demo (`RESEARCH.md`,
  `PATTERNS.md`).
- `docs/AI_ACCESS.md` — step-by-step guide for an AI assistant starting
  work here.

## How to build / test

```sh
python3 gig_hunter_find.py --quick
# finder smoke run: 1 page per skill, top 10, ~30 seconds

python3 -m unittest test_bid_tracker.py test_proposal_draft.py
# 53 tests

cd ts-cli-demo && npm test
# 52/52 tests pass

cd ts-cli-demo && scripts/smoke.sh
# 9 passed, 0 failed
```

No build step for the Python tools (stdlib only, Python 3). The demo
needs Node (verified with Node v24.22.1 on this VM).

## What not to do

- **No pushes without owner approval.** Never push, merge, or publish
  anything to this repo (or any repo) unless Roger explicitly approves.
- **No production Supabase changes.** Continuity state lives in Supabase
  (see below); do not change its schema, RLS, auth, secrets, or
  deployment without specific owner approval.
- **No secrets in code or docs.** No keys, tokens, passwords, or
  credentials anywhere in this repo — not in code, tests, docs, or
  comments. Keys come from environment variables only.
- **Never present `ts-cli-demo` as production experience.** It is a
  portfolio demo that proves patterns in miniature. It is not a product,
  not the client's tool, and not production TypeScript CLI experience at
  scale. The Windows/macOS installers, a live Ollama happy path, and a
  live OpenAI-compatible call are not yet verified end to end.
- **Never place a bid, send a message, or contact a client.** Finding is
  automated; deciding and bidding are done by a person. That line is
  deliberate.
- **Do not change repo visibility.** This repo stays public; apex-core
  is public temporarily for AI access (Roger-directed Dec 8, 2026) and
  reverts to private once the AI-access work is working — do not skip
  the revert.

## Where continuity state lives

The continuity mechanism for the AGIOS build is stored in Supabase
project **AGIOS-CONTINUITY-CORE**, project ref
`fvdwdwpdlmicqdrxmijd`, `agios` schema (6 tables, 188 rows as of
Dec 7, 2026). The AMACG (AGIOS Multi-Agent Continuity Gateway), in
progress in apex-core under `amacg/`, is the intended multi-agent access
path to it — Meta Muse and other approved AI assets read and contribute
through the gateway, not by direct production changes.

## Working style

- Verify by running, not by asserting: run the test commands above and
  report real output.
- Keep public claims tied to verified runs (see "Live runs" in the
  README).
- If a task needs the apex-core repo (after its revert to private) or
  the Supabase project, say so and stop — those need Roger's decision
  or approval; do not work around the boundary.
