#!/usr/bin/env bash
# ts-cli-demo installer — macOS / Linux
#
# Installs the ts-cli-demo CLI globally from this repository directory.
#
# Usage:
#   ./installers/install.sh
#   # or, from anywhere:
#   bash /path/to/ts-cli-demo/installers/install.sh
#
# Requirements: Node.js >= 20 and npm on PATH.
# Idempotent: safe to re-run. `npm install -g .` upgrades/reinstalls the
# package in place and re-links the `ts-cli-demo` bin, so a second run
# simply refreshes the same install.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

echo "==> ts-cli-demo installer (repo: $REPO_ROOT)"

# --- Node.js >= 20 check ---------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: 'node' was not found on PATH." >&2
  echo "ts-cli-demo requires Node.js >= 20. Install it from https://nodejs.org/ and re-run this script." >&2
  exit 1
fi

NODE_VERSION="$(node --version)"            # e.g. v24.22.1
NODE_MAJOR="${NODE_VERSION#v}"
NODE_MAJOR="${NODE_MAJOR%%.*}"

if ! [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]]; then
  echo "ERROR: could not parse the Node.js version from '$NODE_VERSION'." >&2
  exit 1
fi

if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "ERROR: ts-cli-demo requires Node.js >= 20, but found $NODE_VERSION." >&2
  echo "Upgrade Node.js (https://nodejs.org/) and re-run this script." >&2
  exit 1
fi

echo "==> Node.js $NODE_VERSION OK (>= 20)"

if ! command -v npm >/dev/null 2>&1; then
  echo "ERROR: 'npm' was not found on PATH (it normally ships with Node.js)." >&2
  exit 1
fi

# --- Global install from the repo directory ---------------------------------
# NOTE: deliberately `npm install -g .` run from the repo directory. Do NOT
# use an `npm install -g github:<owner>/<repo>#<path>` form — that form is
# unverified for this repo layout.
if [ ! -d node_modules ]; then
  echo "==> Installing dependencies (npm ci --ignore-scripts) ..."
  npm ci --ignore-scripts
fi
echo "==> Building ts-cli-demo (npm run build) ..."
npm run build

echo "==> Installing ts-cli-demo globally (npm install -g .) ..."
npm install -g .

# --- Verify ------------------------------------------------------------------
echo "==> Verifying installation ..."
ts-cli-demo --version
ts-cli-demo --help

echo "==> ts-cli-demo installed successfully."
