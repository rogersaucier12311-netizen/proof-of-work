# AI_ACCESS.md — starting work here as an AI assistant

Step-by-step for an AI assistant (ChatGPT, Muse, or any other) that is
starting work on this repo. This repo is **public**, so any assistant with
web browsing can read it right now — no login, no connection, no clone
needed to read.

## 1. Read the repo

Public URL: <https://github.com/rogersaucier12311-netizen/proof-of-work>

Clone (read-only is enough to start):

```sh
git clone https://github.com/rogersaucier12311-netizen/proof-of-work.git
cd proof-of-work
```

HEAD is `0d2a5315` (Dec 2, 2026).

Read first, in this order:

1. `README.md` — what the repo is, live runs, and the section
   "Working on this repo with an AI assistant".
2. `AGENTS.md` — repo layout, build/test commands, and what not to do.
3. The file(s) your task actually touches.

## 2. Verify the code runs

```sh
python3 gig_hunter_find.py --quick
# finder smoke run: 1 page per skill, top 10, ~30 seconds

python3 -m unittest test_bid_tracker.py test_proposal_draft.py
# 53 tests

cd ts-cli-demo && npm test        # 52/52
cd ts-cli-demo && scripts/smoke.sh   # 9 passed
```

Report real output from these commands; do not assert results you did
not run. If a command fails, report the failure and stop — do not work
around it by editing code you were not asked to touch.

## 3. Key files

| File / directory | What it is |
| --- | --- |
| `gig_hunter_find.py` | Freelance job finder (stdlib-only Python, public API, no login) |
| `bid_tracker.py`, `bids.json` | Bid ledger — tracks only, never sends |
| `proposal_draft.py` | Proposal drafts for human review — never sends |
| `test_bid_tracker.py`, `test_proposal_draft.py` | 53 tests |
| `audits/phone_audit.sh` | Read-only Moto G 2026 inventory (Termux) |
| `audits/lenovo_audit.ps1` | Read-only Lenovo IdeaCentre AIO inventory (PowerShell) |
| `ts-cli-demo/` | TypeScript portfolio demo — **not a product** |
| `ts-cli-demo-research/` | Research behind the demo |

## 4. Continuity pointers — where the rest of the work lives

This repo is the public proof of work. The AGIOS build itself is
elsewhere:

- **AGIOS V1 build:** sibling repo
  [apex-core](https://github.com/rogersaucier12311-netizen/apex-core),
  currently **public temporarily** for AI access (Roger-directed
  Dec 8, 2026; revert to private pending — see section 5).
- **Continuity state:** Supabase project **AGIOS-CONTINUITY-CORE**,
  project ref `fvdwdwpdlmicqdrxmijd`, `agios` schema (6 tables, 188
  rows as of Dec 7, 2026). The project ref is public information; no
  keys, tokens, or secrets belong in any file.
- **Intended multi-agent access path:** the AMACG (AGIOS Multi-Agent
  Continuity Gateway), in progress in apex-core under `amacg/`. It is
  the intended way for Meta Muse and other approved AI assets to read
  and contribute to the continuity state. Until it is live, work from
  this public repo plus whatever Roger shares directly, and do not make
  production Supabase changes.

## 5. Two routes for ChatGPT to reach apex-core after it goes private again

**Current status (Dec 8, 2026):** apex-core is PUBLIC temporarily so
AIs can read it, and must revert to private once the AI-access work is
working. The two routes below apply after that revert.

ChatGPT with web browsing can read this public repo right now, but it
cannot see apex-core while that repo is private. There are two routes —
**both are Roger's decision, not the assistant's**:

1. **Roger connects GitHub inside ChatGPT.** Roger links his GitHub
   account in ChatGPT's settings/connections, which lets ChatGPT read
   the private apex-core repo (and, if granted, write/push — only with
   Roger's explicit approval each time). This keeps apex-core private.
2. **Roger makes apex-core public.** Then any assistant with web
   browsing can read it the same way it reads this repo. This changes
   the repo's visibility permanently, so it is Roger's call.

While the temporary-public window lasts, an assistant can read
apex-core directly. After the revert, an assistant that needs
apex-core should say so plainly and work only from this public repo —
do not guess at the private repo's contents, and do not ask Roger to
paste secrets or keys.

## 6. Rules that always apply

- No pushes, merges, or publication without Roger's explicit approval.
- No production Supabase changes without specific owner approval.
- No secrets, keys, tokens, passwords, or credentials in any file.
- Never present `ts-cli-demo` as production experience — it is a
  portfolio demo.
- Never place a bid, send a message, or contact a client. Finding is
  automated; deciding and bidding are done by a person.
