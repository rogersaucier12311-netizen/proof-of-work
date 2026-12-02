# ts-cli-demo uninstaller — Windows (PowerShell)
#
# Removes the globally installed ts-cli-demo package and its cache dir.
#
# Usage:
#   .\installers\uninstall.ps1
#
# Execution policy: same note as install.ps1 — this script does not bypass
# the policy. If PowerShell refuses to run it, allow local scripts first:
#   Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
# or run it for one session only with:
#   powershell -ExecutionPolicy Bypass -File .\installers\uninstall.ps1
#
# Idempotent: safe to re-run. Uninstalling a package that is already gone
# is a no-op, and the cache dir is removed only if it exists.

$ErrorActionPreference = 'Stop'

$CacheDir = Join-Path $env:LOCALAPPDATA 'ts-cli-demo'

Write-Host "==> Uninstalling ts-cli-demo ..."

$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if (-not $npmCmd) {
    Write-Error "'npm' was not found on PATH, so the global package cannot be removed with npm. Install Node.js/npm and re-run this script, or remove the package by hand."
    exit 1
}

# `npm uninstall -g` exits 0 even if the package was never installed.
npm uninstall -g ts-cli-demo
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (Test-Path $CacheDir) {
    Remove-Item -Recurse -Force $CacheDir
    Write-Host "==> Removed cache dir $CacheDir"
} else {
    Write-Host "==> No cache dir at $CacheDir (nothing to remove)"
}

# --- Verify removal -----------------------------------------------------------
if (Get-Command ts-cli-demo -ErrorAction SilentlyContinue) {
    Write-Error "'ts-cli-demo' is still on PATH after uninstall."
    exit 1
}

Write-Host "==> ts-cli-demo uninstalled."
