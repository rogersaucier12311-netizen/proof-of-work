"""Tests for gig_hunter_find.py (offline, no live Freelancer calls)."""
import io
import json
import time
import unittest
from unittest.mock import patch
import urllib.error

import gig_hunter_find as ghf


class _FakeResp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


class ToUsdTests(unittest.TestCase):
    def test_known_currencies(self):
        self.assertEqual(ghf.to_usd(100, "USD"), 100.0)
        self.assertAlmostEqual(ghf.to_usd(1000, "INR"), 11.4)
        self.assertIsNone(ghf.to_usd(10000, "JPY"))

    def test_none_amount_is_zero(self):
        self.assertEqual(ghf.to_usd(None, "USD"), 0.0)


class ScoreTests(unittest.TestCase):
    def test_minimal_and_unknown_currency_project(self):
        now = int(time.time())
        p = {
            "id": 1,
            "title": "Python AI agent",
            "currency": {"code": "JPY"},
            "budget": {"maximum": 50000},
            "jobs": [{"id": 10}],
            "time_submitted": now - 600,
        }
        s, matched, bids, age_h, bmax_usd = ghf.score(p, {10}, now)
        self.assertIsNone(bmax_usd)
        self.assertEqual(matched, 1)
        self.assertEqual(bids, 0)
        self.assertGreater(s, 0)
        self.assertLess(age_h, 1.0)


class GetAndSearchTests(unittest.TestCase):
    def test_get_retries_on_429_then_succeeds(self):
        calls = 0

        def fake_urlopen(req, timeout=60):
            nonlocal calls
            calls += 1
            if calls == 1:
                raise urllib.error.HTTPError(
                    req.full_url, 429, "Too Many Requests", {}, None)
            return _FakeResp(json.dumps({"ok": True}).encode())

        with patch("urllib.request.urlopen", side_effect=fake_urlopen), \
             patch("time.sleep"):
            out = ghf.get("https://example.test/api", retries=3, backoff=0.01)
        self.assertEqual(out, {"ok": True})
        self.assertEqual(calls, 2)

    def test_resolve_skill_ids_keeps_exact_matches_only(self):
        payload = {
            "result": [
                {"id": 1, "name": "Python"},
                {"id": 2, "name": "Pythonic"},
                {"name": "MissingId"},
            ]
        }
        with patch("gig_hunter_find.get", return_value=payload), \
             patch("time.sleep"):
            ids = ghf.resolve_skill_ids(["Python"])
        self.assertEqual(ids, {"Python": 1})


    def test_fetch_remoteok_normalizes_and_filters(self):
        payload = [
            {"legal": "RemoteOK"},
            {
                "id": 999,
                "position": "Python Automation Engineer",
                "tags": ["python", "api"],
                "salary_min": 60000,
                "salary_max": 90000,
                "epoch": 1700000000,
                "url": "https://remoteok.com/remote-jobs/999",
            },
            {
                "id": 1000,
                "position": "Chef",
                "tags": ["cooking"],
            },
        ]
        with patch("gig_hunter_find.get", return_value=payload):
            jobs = ghf.fetch_remoteok(["Python"])
        self.assertEqual(len(jobs), 1)
        self.assertEqual(jobs[0]["id"], "rok-999")
        self.assertEqual(jobs[0]["platform"], "RemoteOK")
        self.assertEqual(jobs[0]["budget"]["maximum"], 90000)


if __name__ == "__main__":
    unittest.main()
