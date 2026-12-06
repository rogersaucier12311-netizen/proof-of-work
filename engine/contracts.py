"""MOSA-style data contracts for the freelance contract pipeline.

Every module communicates through these small, immutable-by-convention
dataclasses so any component can be swapped or reused independently.
"""
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional


@dataclass
class PromptSpec:
    job_id: str
    title: str
    platform: str
    requirements: List[str]
    capabilities: List[str]
    prompt_text: str
    acceptance_criteria: List[str]

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class WorkArtifact:
    job_id: str
    output_dir: str
    files: List[str] = field(default_factory=list)
    summary: str = ""
    capabilities_used: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class ReviewGateResult:
    gate_name: str
    passed: bool
    checks: List[Dict[str, Any]] = field(default_factory=list)
    notes: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class DualReviewReport:
    job_id: str
    review_1_contract: ReviewGateResult
    review_2_functional: ReviewGateResult

    @property
    def ready_to_submit(self) -> bool:
        return self.review_1_contract.passed and self.review_2_functional.passed

    def to_dict(self) -> Dict[str, Any]:
        return {
            "job_id": self.job_id,
            "ready_to_submit": self.ready_to_submit,
            "review_1_contract": self.review_1_contract.to_dict(),
            "review_2_functional": self.review_2_functional.to_dict(),
        }
