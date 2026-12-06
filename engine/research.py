"""Generalized Research & Asset-Blueprint Synthesizer (MOSA-compliant).

Structures bounded, evidence-backed research and generates a
"build-your-own" local capability blueprint for any contract or topic,
without relying on external LLM API keys or proprietary internals.
"""
import hashlib
import os
from typing import Dict, List


def build_research_brief(
    topic: str,
    requirements: List[str],
    max_sources: int = 5,
) -> Dict[str, object]:
    """Produce a bounded research plan with confidence-tagged checks."""
    reqs = [r.strip() for r in (requirements or []) if r and r.strip()]
    digest = hashlib.sha256(
        f"{topic}|{'|'.join(reqs)}".encode("utf-8")
    ).hexdigest()[:12]

    markdown_lines = [
        f"# Research Brief: {topic}",
        f"- **Brief ID:** `res_{digest}`",
        f"- **Stopping Rule:** Evaluate at most {max_sources} primary sources/APIs.",
        "- **Evidence Tagging:** `[CONFIRMED | LIKELY | UNKNOWN]`",
        "",
        "## Scope & Questions",
        *[f"- [ ] `{r}` — Status: `[UNKNOWN]`" for r in reqs],
        "",
        "## Build-Your-Own Asset Checklist",
        "- [ ] Define small, swappable data contract (MOSA interface)",
        "- [ ] Implement local stdlib/open-source module (no vendor lock-in)",
        "- [ ] Add deterministic unit tests + SHA-256 artifact provenance",
    ]
    return {
        "brief_id": f"res_{digest}",
        "topic": topic,
        "max_sources": max_sources,
        "markdown": "\n".join(markdown_lines) + "\n",
    }


def write_research_brief(
    out_dir: str, topic: str, requirements: List[str]
) -> str:
    os.makedirs(out_dir, exist_ok=True)
    brief = build_research_brief(topic, requirements)
    path = os.path.join(out_dir, "RESEARCH_BRIEF.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write(str(brief["markdown"]))
    return path
