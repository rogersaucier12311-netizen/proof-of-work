#!/usr/bin/env bash
# ts-cli-demo smoke test — Linux / macOS
#
# Runs the full local verification: install deps, build, unit tests, then
# live CLI checks against the deterministic stub provider and the bundled
# example OpenAPI service. Localhost only; no external network is used by
# the CLI checks (the stub provider makes no network calls and the example
# server runs on localhost:18080).
#
# Usage:
#   ./scripts/smoke.sh          (run from anywhere; it cds to the repo root)
#
# Exit code: 0 only if at least one check PASSED and none FAILED. A check
# that cannot run because its component is missing prints SKIP with the
# reason instead of failing silently.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

PASS=0
FAIL=0
SKIP=0

pass() { PASS=$((PASS + 1)); echo "PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL: $1" >&2; }
skip() { SKIP=$((SKIP + 1)); echo "SKIP: $1"; }

# run_step <label> <command...>
# Runs the command; records PASS on exit 0, FAIL otherwise.
run_step() {
  local label="$1"
  shift
  echo "--- $label"
  if "$@"; then
    pass "$label"
  else
    fail "$label"
  fi
}

SERVER_PID=""
SERVER_LOG="/tmp/ts-cli-demo-smoke-server.log"

cleanup_server() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
    echo "--- example OpenAPI server stopped (pid $SERVER_PID)"
  fi
}
trap cleanup_server EXIT

echo "=== ts-cli-demo smoke test (repo: $REPO_ROOT) ==="

# 1. Clean dependency install (needs the lockfile; npm ci refuses without one).
if [ -f package.json ] && [ -f package-lock.json ]; then
  run_step "npm ci" npm ci
elif [ -f package.json ]; then
  skip "npm ci — no package-lock.json in repo root (npm ci requires a lockfile)"
else
  skip "npm ci — no package.json in repo root"
fi

# 2. Build.
if [ -f package.json ]; then
  run_step "npm run build" npm run build
else
  skip "npm run build — no package.json in repo root"
fi

# 3. Unit tests (the test script builds first, then runs node --test).
if [ -f package.json ]; then
  run_step "npm test" npm test
else
  skip "npm test — no package.json in repo root"
fi

# 4. Live CLI checks against the built output.
# The entry point is whatever package.json declares in `bin`
# (currently ./dist/src/cli.js); ./dist/cli.js is the older contracted
# layout and is accepted as a fallback.
CLI_BIN=""
if [ -f dist/src/cli.js ]; then
  CLI_BIN="dist/src/cli.js"
elif [ -f dist/cli.js ]; then
  CLI_BIN="dist/cli.js"
fi
if [ -n "$CLI_BIN" ]; then
  run_step "node $CLI_BIN --version" node "$CLI_BIN" --version
  run_step "node $CLI_BIN --help" node "$CLI_BIN" --help
  run_step "node $CLI_BIN models --provider stub" node "$CLI_BIN" models --provider stub
  run_step "node $CLI_BIN run --prompt 'smoke test' --provider stub" node "$CLI_BIN" run --prompt "smoke test" --provider stub
else
  skip "CLI checks (--version/--help/models/run) — no built CLI found at dist/src/cli.js or dist/cli.js (build did not produce it)"
fi

# 5. Example OpenAPI service: start it, list its operations, stop it.
SPEC="examples/openapi-server/openapi.yaml"
SERVER="examples/openapi-server/server.mjs"
if [ -f "$SPEC" ] && [ -f "$SERVER" ] && [ -n "$CLI_BIN" ]; then
  echo "--- start example OpenAPI server (localhost:18080, log: $SERVER_LOG)"
  node "$SERVER" >"$SERVER_LOG" 2>&1 &
  SERVER_PID=$!
  sleep 2
  if kill -0 "$SERVER_PID" 2>/dev/null; then
    pass "example OpenAPI server started (pid $SERVER_PID)"
  else
    fail "example OpenAPI server exited immediately (see $SERVER_LOG)"
    SERVER_PID=""
  fi
  if [ -n "$SERVER_PID" ]; then
    run_step "node $CLI_BIN openapi list --spec $SPEC" node "$CLI_BIN" openapi list --spec "$SPEC"
  fi
elif [ ! -f "$SPEC" ]; then
  skip "openapi list — no bundled spec at $SPEC"
elif [ ! -f "$SERVER" ]; then
  skip "openapi list — example server not present at $SERVER"
else
  skip "openapi list — no built CLI found at dist/src/cli.js or dist/cli.js (build did not produce it)"
fi

# --- Summary ------------------------------------------------------------------
echo "=== smoke summary: $PASS passed, $FAIL failed, $SKIP skipped ==="
if [ "$FAIL" -gt 0 ]; then
  echo "SMOKE FAILED" >&2
  exit 1
fi
if [ "$PASS" -eq 0 ]; then
  echo "SMOKE INCONCLUSIVE: nothing could be verified (every check skipped)" >&2
  exit 1
fi
echo "SMOKE OK"
exit 0
