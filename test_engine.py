"""Tests for the modular engine/* package and dashboard.py control plane."""
import json
import os
import tempfile
import threading
import unittest
import urllib.request
from http.server import HTTPServer

import dashboard
from engine.pipeline_exec import execute_pipeline
from engine.prompt_synth import synthesize_prompt
from engine.research import build_research_brief, write_research_brief
from engine.review import run_dual_review


SAMPLE_JOB = {
    "id": "40845917",
    "title": "Python FastAPI Automation Pipeline",
    "platform": "Freelancer",
    "skills": ["Python", "FastAPI", "Automation"],
}


class EngineTests(unittest.TestCase):
    def test_synthesize_execute_and_dual_review(self):
        with tempfile.TemporaryDirectory() as d:
            spec = synthesize_prompt(
                SAMPLE_JOB,
                description="Build a Python FastAPI automation script and verify it.",
            )
            self.assertIn("python_cli", spec.capabilities)
            self.assertIn("api_service", spec.capabilities)

            artifact = execute_pipeline(spec, work_root=d)
            self.assertTrue(os.path.exists(os.path.join(artifact.output_dir, "deliverable.py")))
            self.assertTrue(os.path.exists(os.path.join(artifact.output_dir, "test_deliverable.py")))

            report = run_dual_review(spec, artifact)
            self.assertTrue(report.review_1_contract.passed)
            self.assertTrue(report.review_2_functional.passed)
            self.assertTrue(report.ready_to_submit)

    def test_research_brief_is_bounded_and_clean(self):
        with tempfile.TemporaryDirectory() as d:
            brief = build_research_brief("API Sync", ["Fetch JSON", "Save CSV"])
            self.assertTrue(brief["brief_id"].startswith("res_"))
            path = write_research_brief(d, "API Sync", ["Fetch JSON", "Save CSV"])
            self.assertTrue(os.path.exists(path))


class DashboardTests(unittest.TestCase):
    def test_status_and_execute_endpoints(self):
        with tempfile.TemporaryDirectory() as d:
            ledger = os.path.join(d, "bids.json")
            work_root = os.path.join(d, "work")
            drafts_dir = os.path.join(d, "drafts")
            server = HTTPServer(
                ("127.0.0.1", 0),
                dashboard.make_handler(
                    ledger, dashboard.DEFAULT_FIXTURE, work_root, drafts_dir
                ),
            )
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/status") as r:
                    st = json.load(r)
                    self.assertEqual(st["total"], 0)

                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/engine/execute", method="POST"
                )
                with urllib.request.urlopen(req) as r:
                    res = json.load(r)
                    self.assertTrue(res["review"]["ready_to_submit"])
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
