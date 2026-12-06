"""Tests for pipeline.py."""
import os
import tempfile
import unittest

import pipeline as pl


FIXTURE_RUN = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "fixtures",
    "2026-12-01-2140-find.json",
)


class PipelineTests(unittest.TestCase):
    def test_run_pipeline_drafts_and_records_leads_idempotently(self):
        with tempfile.TemporaryDirectory() as d:
            ledger = os.path.join(d, "bids.json")
            drafts = os.path.join(d, "drafts")

            first = pl.run_pipeline(FIXTURE_RUN, ledger, drafts, top=5, sender="Roger")
            self.assertEqual(first["added"], ["40845917"])
            self.assertEqual(first["skipped"], [])
            self.assertTrue(os.path.exists(os.path.join(drafts, "40845917.txt")))

            # Second run skips already-tracked job
            second = pl.run_pipeline(FIXTURE_RUN, ledger, drafts, top=5, sender="Roger")
            self.assertEqual(second["added"], [])
            self.assertEqual(second["skipped"], ["40845917"])

            status = pl.pipeline_status(ledger)
            self.assertEqual(status["total"], 1)
            self.assertEqual(status["by_status"], {"lead": 1})


if __name__ == "__main__":
    unittest.main()
