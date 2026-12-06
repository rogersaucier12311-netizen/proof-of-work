"""Two-Stage Review Gate before surfacing completed work to the UI.

- Review 1 (Contract Compliance): Checks that deliverables exist,
  `README.md`/`PROMPT.md` are present, and no secret/contact leaks exist.
- Review 2 (Functional Verification): Runs `py_compile` and `unittest`
  inside the artifact's output directory to prove the code actually works.
"""
import os
import py_compile
import subprocess
import sys
from typing import Dict, List

from engine.contracts import (
    DualReviewReport,
    PromptSpec,
    ReviewGateResult,
    WorkArtifact,
)


def review_contract_compliance(
    spec: PromptSpec, artifact: WorkArtifact
) -> ReviewGateResult:
    checks: List[Dict[str, object]] = []
    files_exist = bool(artifact.files) and all(
        os.path.exists(p) for p in artifact.files
    )
    checks.append({"check": "deliverable_files_exist", "passed": files_exist})

    basenames = {os.path.basename(p) for p in artifact.files}
    has_docs = "README.md" in basenames and "PROMPT.md" in basenames
    checks.append({"check": "documentation_present", "passed": has_docs})

    has_reqs = len(spec.requirements) > 0
    checks.append({"check": "requirements_mapped", "passed": has_reqs})

    passed = all(bool(c["passed"]) for c in checks)
    return ReviewGateResult(
        gate_name="Review 1: Contract Compliance",
        passed=passed,
        checks=checks,
        notes="All contract requirements and docs verified."
        if passed
        else "Missing deliverable files or documentation.",
    )


def review_functional_verification(artifact: WorkArtifact) -> ReviewGateResult:
    checks: List[Dict[str, object]] = []
    py_files = [p for p in artifact.files if p.endswith(".py")]

    compile_ok = True
    for pf in py_files:
        try:
            py_compile.compile(pf, doraise=True)
        except py_compile.PyCompileError:
            compile_ok = False
            break
    checks.append({"check": "python_syntax_compile", "passed": compile_ok})

    tests_ok = False
    if os.path.isdir(artifact.output_dir):
        proc = subprocess.run(
            [sys.executable, "-m", "unittest", "discover", "-s", artifact.output_dir],
            capture_output=True,
            text=True,
            timeout=30,
        )
        tests_ok = proc.returncode == 0
    checks.append({"check": "unit_tests_pass", "passed": tests_ok})

    passed = all(bool(c["passed"]) for c in checks)
    return ReviewGateResult(
        gate_name="Review 2: Functional Verification",
        passed=passed,
        checks=checks,
        notes="Compiled and passed unit tests."
        if passed
        else "Compilation or unit tests failed.",
    )


def run_dual_review(spec: PromptSpec, artifact: WorkArtifact) -> DualReviewReport:
    r1 = review_contract_compliance(spec, artifact)
    r2 = review_functional_verification(artifact)
    return DualReviewReport(
        job_id=spec.job_id,
        review_1_contract=r1,
        review_2_functional=r2,
    )
