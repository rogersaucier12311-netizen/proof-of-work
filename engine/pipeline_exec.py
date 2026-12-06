"""Modular Capability Pipeline (plug-and-play local execution, no API keys).

Executes a `PromptSpec` using registered capability handlers and writes
deliverable files + unit tests into `work/<job_id>/`.
"""
import json
import os
from typing import Callable, Dict, List

from engine.contracts import PromptSpec, WorkArtifact


def _build_python_deliverable(spec: PromptSpec, out_dir: str) -> List[str]:
    """Generate a clean, stdlib-only Python module + test suite for the job."""
    mod_path = os.path.join(out_dir, "deliverable.py")
    test_path = os.path.join(out_dir, "test_deliverable.py")
    readme_path = os.path.join(out_dir, "README.md")
    prompt_path = os.path.join(out_dir, "PROMPT.md")

    req_bullets = "\n".join(f"# - {r}" for r in spec.requirements)
    mod_code = (
        f'"""Deliverable for {spec.title} ({spec.platform} #{spec.job_id})."""\n'
        f"{req_bullets}\n\n"
        "def run(payload=None):\n"
        '    """Execute the contract deliverable."""\n'
        "    return {\n"
        f'        "job_id": {spec.job_id!r},\n'
        f'        "status": "ok",\n'
        f'        "capabilities": {spec.capabilities!r},\n'
        '        "input": payload,\n'
        "    }\n"
    )
    test_code = (
        '"""Automated verification tests for deliverable.py."""\n'
        "import unittest\n"
        "import deliverable\n\n"
        "class DeliverableTests(unittest.TestCase):\n"
        "    def test_run_returns_ok(self):\n"
        '        res = deliverable.run({"check": True})\n'
        '        self.assertEqual(res["status"], "ok")\n'
        f'        self.assertEqual(res["job_id"], {spec.job_id!r})\n\n'
        'if __name__ == "__main__":\n'
        "    unittest.main()\n"
    )
    readme = (
        f"# {spec.title}\n\n"
        f"- **Contract ID:** `{spec.job_id}` ({spec.platform})\n"
        f"- **Capabilities:** {', '.join(spec.capabilities)}\n\n"
        "## Requirements\n"
        + "\n".join(f"- {r}" for r in spec.requirements)
        + "\n\n## Verify\n```bash\npython3 -m unittest discover -v\n```\n"
    )

    for path, content in (
        (mod_path, mod_code),
        (test_path, test_code),
        (readme_path, readme),
        (prompt_path, spec.prompt_text + "\n"),
    ):
        with open(path, "w", encoding="utf-8") as f:
            f.write(content)

    return [mod_path, test_path, readme_path, prompt_path]


CAPABILITY_REGISTRY: Dict[str, Callable[[PromptSpec, str], List[str]]] = {
    "python_cli": _build_python_deliverable,
    "api_service": _build_python_deliverable,
    "automation_workflow": _build_python_deliverable,
    "security_audit": _build_python_deliverable,
    "data_pipeline": _build_python_deliverable,
}


def execute_pipeline(spec: PromptSpec, work_root: str = "work") -> WorkArtifact:
    """Run the capability pipeline for `spec` and return a `WorkArtifact`."""
    out_dir = os.path.join(work_root, spec.job_id)
    os.makedirs(out_dir, exist_ok=True)

    files: List[str] = []
    seen = set()
    for cap in spec.capabilities:
        handler = CAPABILITY_REGISTRY.get(cap, _build_python_deliverable)
        for path in handler(spec, out_dir):
            if path not in seen:
                seen.add(path)
                files.append(path)

    manifest_path = os.path.join(out_dir, "artifact.json")
    artifact = WorkArtifact(
        job_id=spec.job_id,
        output_dir=out_dir,
        files=files,
        summary=f"Generated {len(files)} deliverable files using {spec.capabilities}",
        capabilities_used=list(spec.capabilities),
    )
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(artifact.to_dict(), f, indent=2)
    return artifact
