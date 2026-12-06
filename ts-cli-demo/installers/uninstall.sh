#!/usr/bin/env bash
# ts-cli-demo uninstaller — macOS / Linux
#
# Removes the globally installed ts-cli-demo package and its cache dir.
#
# Usage:
#   ./installers/uninstall.sh
#
# Idempotent: safe to re-run. Uninstalling a package that is already gone
# is a no-op, and the cache dir is removed only if it exists.
set -euo pipefail

CACHE_DIR="$HOME/.cache/ts-cli-demo"

echo "==> Uninstalling ts-cli-demo ..."

if ! command -v npm >/dev/null 2>&1; then
  echo "ERROR: 'npm' was not found on PATH, so the global package cannot be removed with npm." >&2
  echo "Install Node.js/npm and re-run this script, or remove the package by hand." >&2
  exit 1
fi

# `npm uninstall -g` exits 0 even if the package was never installed.
npm uninstall -g ts-cli-demo

if [ -d "$CACHE_DIR" ]; then
  rm -rf "$CACHE_DIR"
  echo "==> Removed cache dir $CACHE_DIR"
else
  echo "==> No cache dir at $CACHE_DIR (nothing to remove)"
fi

# --- Verify removal -----------------------------------------------------------
if command -v ts-cli-demo >/dev/null 2>&1; then
  echo "ERROR: 'ts-cli-demo' is still on PATH after uninstall ($(command -v ts-cli-demo))." >&2
  exit 1
fi

echo "==> ts-cli-demo uninstalled."
