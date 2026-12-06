#!/usr/bin/env python3
"""
pipeline.py — End-to-end freelance contract workflow orchestrator.

Connects the three standalone tools into a single daily loop:
  1. Reads a finder run JSON (from `gig_hunter_find.py` or `fixtures/`).
  2. Skips jobs already tracked in `bids.json`.
  3. Drafts Phase-1 proposals into `drafts/<job_id>.txt` (never sends).
  4. Records each new job as a `lead` in `bids.json`.

Also provides `pipeline.py status` for a quick pipeline & follow-up summary.
"""
import argparse
import json
import os
import sys

import bid_tracker as bt
import proposal_draft as pd


def run_pipeline(from_run, ledger_path, drafts_dir, top=5, sender=None):
    """Draft proposals for top untracked jobs and add them as leads.

    Returns a summary dict: {added: [...], skipped: [...], drafts: [...]}.
    """
    with open(from_run, encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict) or not isinstance(data.get("projects"), list):
        raise ValueError(f"{from_run} is not a finder run file")

    ledger = bt.load_ledger(ledger_path)
    os.makedirs(drafts_dir, exist_ok=True)

    added = []
    skipped = []
    drafts = []

    for project in data["projects"]:
        if len(added) >= top:
            break
        if not isinstance(project, dict) or "id" not in project:
            continue
        job_id = str(project["id"])
        platform = project.get("platform") or "Freelancer"
        if bt.find_bid(ledger, job_id, platform) is not None:
            skipped.append(job_id)
            continue

        text = pd.draft_proposal(project, sender=sender)
        draft_path = os.path.join(drafts_dir, f"{job_id}.txt")
        with open(draft_path, "w", encoding="utf-8") as df:
            df.write(text)

        bt.add_bid(
            ledger,
            job_id=job_id,
            title=project.get("title") or "(untitled)",
            platform=platform,
            url=project.get("url") or "",
            budget_max_usd=project.get("budget_max_usd"),
        )
        added.append(job_id)
        drafts.append(draft_path)

    if added:
        bt.save_ledger(ledger_path, ledger)

    return {"added": added, "skipped": skipped, "drafts": drafts}


def pipeline_status(ledger_path, due_days=7):
    """Return a summary dict of the current bid ledger."""
    ledger = bt.load_ledger(ledger_path)
    bids = ledger.get("bids", [])
    by_status = {}
    net_total = 0.0
    for b in bids:
        st = b.get("status") or "unknown"
        by_status[st] = by_status.get(st, 0) + 1
        if b.get("net") is not None:
            net_total += float(b["net"])
    due = bt.follow_ups_due(ledger, days=due_days)
    return {
        "total": len(bids),
        "by_status": by_status,
        "net_earned_usd": round(net_total, 2),
        "follow_ups_due": len(due),
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description="Freelance contract pipeline.")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_run = sub.add_parser("run", help="Draft proposals & add leads from a run")
    p_run.add_argument("--from-run", required=True)
    p_run.add_argument("--ledger", default=bt.DEFAULT_LEDGER)
    p_run.add_argument("--drafts-dir", default="drafts")
    p_run.add_argument("--top", type=int, default=5)
    p_run.add_argument("--sender", default=None)

    p_stat = sub.add_parser("status", help="Show pipeline & follow-up summary")
    p_stat.add_argument("--ledger", default=bt.DEFAULT_LEDGER)
    p_stat.add_argument("--days", type=int, default=7)

    args = ap.parse_args(argv)
    try:
        if args.cmd == "run":
            res = run_pipeline(
                args.from_run, args.ledger, args.drafts_dir,
                top=args.top, sender=args.sender,
            )
            print(f"added {len(res['added'])} leads, "
                  f"skipped {len(res['skipped'])} existing; "
                  f"drafts in {args.drafts_dir}/")
        else:
            st = pipeline_status(args.ledger, due_days=args.days)
            print(f"total={st['total']}  by_status={st['by_status']}  "
                  f"net_usd=${st['net_earned_usd']:g}  "
                  f"follow_ups_due={st['follow_ups_due']}")
    except (ValueError, OSError, json.JSONDecodeError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
