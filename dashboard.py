#!/usr/bin/env python3
"""
dashboard.py — Termux-ready Mobile Control Plane (zero dependencies).

Run in Termux or any Linux/macOS/Windows shell:
    python3 dashboard.py --port 8765

Provides a mobile-first, one-click web UI for the full freelance loop:
  1. Source Contracts (fixture / Freelancer / RemoteOK)
  2. Draft Phase-1 Proposal & Log Lead
  3. Synthesize Prompt & Execute Local Capability Pipeline
  4. 2-Stage Review Gate (Contract Compliance + Functional Verification)
  5. Approve & Mark Won / Paid in bids.json
"""
import argparse
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse

import bid_tracker as bt
import pipeline as pl
from engine.pipeline_exec import execute_pipeline
from engine.prompt_synth import synthesize_prompt
from engine.review import run_dual_review

DEFAULT_FIXTURE = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "fixtures",
    "2026-12-01-2140-find.json",
)

HTML_PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Apex Freelance Control Plane</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 16px; background: #0f172a; color: #e2e8f0; }
  h1 { font-size: 1.25rem; margin: 0 0 12px; }
  .card { background: #1e293b; border-radius: 10px; padding: 14px; margin-bottom: 12px; }
  button { background: #3b82f6; color: #fff; border: 0; border-radius: 8px; padding: 10px 14px; font-size: 0.95rem; cursor: pointer; margin: 4px 4px 4px 0; }
  button.green { background: #10b981; }
  pre { background: #0b1220; padding: 10px; border-radius: 8px; overflow-x: auto; font-size: 0.8rem; white-space: pre-wrap; }
</style>
</head>
<body>
  <h1>Apex Freelance Control Plane</h1>
  <div class="card">
    <button onclick="callApi('/api/status')">1. Refresh Status</button>
    <button onclick="callApi('/api/pipeline/run', 'POST')">2. Draft &amp; Log Top Leads</button>
    <button class="green" onclick="callApi('/api/engine/execute', 'POST')">3. Synthesize + Build + 2-Stage Review</button>
  </div>
  <div class="card">
    <strong>Output</strong>
    <pre id="out">Tap a button above to run a step.</pre>
  </div>
<script>
async function callApi(url, method='GET') {
  const out = document.getElementById('out');
  out.textContent = 'Running ' + url + '...';
  try {
    const res = await fetch(url, { method });
    const data = await res.json();
    out.textContent = JSON.stringify(data, null, 2);
  } catch (e) {
    out.textContent = 'Error: ' + e;
  }
}
</script>
</body>
</html>
"""


def make_handler(ledger_path: str, run_file: str, work_root: str, drafts_dir: str):
    class Handler(BaseHTTPRequestHandler):
        def _send_json(self, code: int, payload: object) -> None:
            body = json.dumps(payload, indent=2).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            path = urlparse(self.path).path
            if path == "/":
                body = HTML_PAGE.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if path == "/api/status":
                self._send_json(200, pl.pipeline_status(ledger_path))
                return
            self._send_json(404, {"error": "not found"})

        def do_POST(self) -> None:
            path = urlparse(self.path).path
            if path == "/api/pipeline/run":
                res = pl.run_pipeline(run_file, ledger_path, drafts_dir, top=5)
                self._send_json(200, res)
                return
            if path == "/api/engine/execute":
                with open(run_file, encoding="utf-8") as f:
                    data = json.load(f)
                projects = data.get("projects") or []
                if not projects:
                    self._send_json(400, {"error": "no projects in run file"})
                    return
                spec = synthesize_prompt(projects[0])
                artifact = execute_pipeline(spec, work_root=work_root)
                review = run_dual_review(spec, artifact)
                self._send_json(
                    200,
                    {
                        "prompt_spec": spec.to_dict(),
                        "artifact": artifact.to_dict(),
                        "review": review.to_dict(),
                    },
                )
                return
            self._send_json(404, {"error": "not found"})

        def log_message(self, format: str, *args: object) -> None:
            return

    return Handler


def main() -> int:
    ap = argparse.ArgumentParser(description="Termux Mobile Control Plane")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--ledger", default=bt.DEFAULT_LEDGER)
    ap.add_argument("--run-file", default=DEFAULT_FIXTURE)
    ap.add_argument("--work-root", default="work")
    ap.add_argument("--drafts-dir", default="drafts")
    args = ap.parse_args()

    server = HTTPServer(
        (args.host, args.port),
        make_handler(args.ledger, args.run_file, args.work_root, args.drafts_dir),
    )
    print(f"Control plane listening on http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
