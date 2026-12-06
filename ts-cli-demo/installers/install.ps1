# ts-cli-demo installer — Windows (PowerShell)
#
# Installs the ts-cli-demo CLI globally from this repository directory.
#
# Usage:
#   .\installers\install.ps1
#
# Execution policy — read this before running:
#   PowerShell may refuse to run this script until you allow local scripts.
#   That is PowerShell protecting you, and this script does NOT bypass the
#   policy for you. Pick ONE of these and run it yourself first:
#
#     Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
#
#   ... or run the installer for one session only, with the policy flag on
#   YOUR command line (not hidden inside this script):
#
#     powershell -ExecutionPolicy Bypass -File .\installers\install.ps1
#
# Requirements: Node.js >= 20 and npm on PATH.
# Idempotent: safe to re-run. `npm install -g .` upgrades/reinstalls the
# package in place and re-links the `ts-cli-demo` bin, so a second run
# simply refreshes the same install.

$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

Write-Host "==> ts-cli-demo installer (repo: $RepoRoot)"

# --- Node.js >= 20 check ---------------------------------------------------
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Error "Node.js was not found on PATH. ts-cli-demo requires Node.js >= 20. Install it from https://nodejs.org/ and re-run this script."
    exit 1
}

$nodeVersion = (node --version).Trim()   # e.g. v24.22.1
$majorText = ($nodeVersion.TrimStart('v')).Split('.')[0]
$major = 0
if (-not [int]::TryParse($majorText, [ref]$major)) {
    Write-Error "Could not parse the Node.js version from '$nodeVersion'."
    exit 1
}
if ($major -lt 20) {
    Write-Error "ts-cli-demo requires Node.js >= 20, but found $nodeVersion. Upgrade Node.js (https://nodejs.org/) and re-run this script."
    exit 1
}
Write-Host "==> Node.js $nodeVersion OK (>= 20)"

$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if (-not $npmCmd) {
    Write-Error "'npm' was not found on PATH (it normally ships with Node.js)."
    exit 1
}

# --- Global install from the repo directory ---------------------------------
# NOTE: deliberately `npm install -g .` run from the repo directory. Do NOT
# use an `npm install -g github:<owner>/<repo>#<path>` form — that form is
# unverified for this repo layout.
if (-not (Test-Path "node_modules")) {
    Write-Host "==> Installing dependencies (npm ci --ignore-scripts) ..."
    npm ci --ignore-scripts
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Write-Host "==> Building ts-cli-demo (npm run build) ..."
npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> Installing ts-cli-demo globally (npm install -g .) ..."
npm install -g .
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# --- Verify ------------------------------------------------------------------
Write-Host "==> Verifying installation ..."
ts-cli-demo --version
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
ts-cli-demo --help
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> ts-cli-demo installed successfully."
