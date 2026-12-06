"""Deterministic Prompt Synthesizer (no LLM API key required).

Analyzes a contract/job dict, extracts requirements (reusing
`proposal_draft.extract_requirements`), maps them to local pipeline
capabilities, and produces a structured `PromptSpec`.
"""
from typing import Any, Dict, List

import proposal_draft as pd
from engine.contracts import PromptSpec

CAPABILITY_KEYWORDS = {
    "python_cli": ["python", "cli", "script", "csv", "json", "scrape", "parse"],
    "api_service": ["api", "fastapi", "rest", "endpoint", "webhook", "openapi"],
    "automation_workflow": ["automation", "workflow", "n8n", "make", "zapier", "cron"],
    "security_audit": ["audit", "security", "scan", "inventory", "hardening"],
    "data_pipeline": ["etl", "sqlite", "database", "neo4j", "data", "sync"],
}


def detect_capabilities(title: str, description: str, skills: List[str]) -> List[str]:
    """Map job text + skills to registered local capabilities."""
    hay = " ".join([title or "", description or "", *skills]).lower()
    matched = [
        cap for cap, kws in CAPABILITY_KEYWORDS.items()
        if any(kw in hay for kw in kws)
    ]
    return matched or ["python_cli"]


def synthesize_prompt(job: Dict[str, Any], description: str = "") -> PromptSpec:
    """Build a structured PromptSpec from a job dict + optional description."""
    job_id = str(job.get("id") or job.get("job_id") or "unknown")
    title = str(job.get("title") or "Untitled Contract")
    platform = str(job.get("platform") or "Freelancer")
    skills = [
        s.get("name") if isinstance(s, dict) else str(s)
        for s in (job.get("skills") or [])
        if s
    ]
    reqs = job.get("requirements")
    if not isinstance(reqs, list) or not reqs:
        reqs = pd.extract_requirements(description) if description else []
    if not reqs:
        reqs = [f"Deliver working solution for: {title}"]

    caps = detect_capabilities(title, description, skills)
    criteria = [f"Satisfies requirement: {r}" for r in reqs]
    criteria.append("All generated Python modules compile and pass unit tests.")

    prompt_lines = [
        f"# Execution Prompt — {title} ({platform} #{job_id})",
        "",
        "## Capabilities Selected",
        *[f"- {c}" for c in caps],
        "",
        "## Contract Requirements",
        *[f"- {r}" for r in reqs],
        "",
        "## Acceptance Criteria",
        *[f"- [ ] {c}" for c in criteria],
    ]

    return PromptSpec(
        job_id=job_id,
        title=title,
        platform=platform,
        requirements=reqs,
        capabilities=caps,
        prompt_text="\n".join(prompt_lines),
        acceptance_criteria=criteria,
    )
