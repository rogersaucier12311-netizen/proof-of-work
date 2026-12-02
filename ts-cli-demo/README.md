# ts-cli-demo

A small TypeScript demo CLI — a portfolio proof that shows TypeScript CLI
skills in one runnable package: a provider picker (Ollama, OpenAI-compatible,
deterministic stub), an agent loop with retries/timeouts/budgets, MCP tool
calls, and OpenAPI operations as tools, plus cross-platform installers.

**This is a demo, not a product.** It is explicitly **NOT the client's tool**
and **NOT production software**: there is no hosted service, no real user
data, no SLA, and the agent loop is a teaching example of the hardening
patterns (retry budget, timeouts, idempotency, circuit breaker) rather than
a hardened production agent. The stub provider exists so the whole CLI can
be exercised end-to-end with no server and no API key.

## What it demonstrates

- **TypeScript CLI** — `commander`-based commands with `--help` / `--version`.
- **Provider picker** — `ollama`, `openai-compatible`, and a deterministic
  `stub` provider; missing credentials and a missing Ollama server are
  friendly, explained errors, never crashes or leaked internals.
- **Agent-loop hardening** — bounded retries with backoff, per-attempt and
  overall timeouts, a retry budget, and a terminal-outcome taxonomy
  (`success`, `hard_error`, `budget_exhausted`, `gave_up`, `looped`,
  `wrong`), following the patterns surveyed from the Python apex-core tree.
- **MCP** — list and call tools on an MCP server over stdio.
- **OpenAPI** — parse a spec and list/call its operations as tools, with
  auth taken from the spec's own security schemes.
- **Installers** — `npm install -g` plus thin per-OS install/uninstall
  scripts, and a smoke test that exercises the whole thing locally.

## Prerequisites

- **Node.js >= 20** and **npm** (both ship together from
  <https://nodejs.org/>). Check yours with `node --version`.
- Nothing else is required to try the demo: the `stub` provider and the
  bundled example OpenAPI server need no account, key, or extra download.
- Optional, only if you want the real providers:
  - **Ollama** running locally (`ollama serve`, then `ollama run <model>`)
    for the `ollama` provider.
  - An **OpenAI-compatible API key** for the `openai-compatible` provider.

## Install

From a checkout of this repo (all commands run from the repo root):

### macOS / Linux

```bash
./installers/install.sh
```

This checks for Node.js >= 20, then runs `npm install -g .` from the repo
directory and verifies the install with `ts-cli-demo --version` and
`ts-cli-demo --help`. Safe to re-run — it refreshes the same install.

### Windows (PowerShell)

```powershell
.\installers\install.ps1
```

Same steps as the Linux installer. **Execution policy:** PowerShell may
refuse to run the script until you allow local scripts. That is PowerShell
protecting you — the script does not bypass the policy for you. Run one of
these yourself first:

```powershell
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
```

or run the installer for one session only with the flag on your own
command line:

```powershell
powershell -ExecutionPolicy Bypass -File .\installers\install.ps1
```

### Manual (any OS)

```bash
npm install -g .
ts-cli-demo --version
ts-cli-demo --help
```

> Do not use an `npm install -g github:<owner>/<repo>#<path>` form for this
> repo — that form is unverified for this layout. Install from a checkout
> as above.

## Uninstall

```bash
# macOS / Linux
./installers/uninstall.sh

# Windows (PowerShell)
.\installers\uninstall.ps1

# Manual (any OS)
npm uninstall -g ts-cli-demo
```

The uninstallers also remove the cache directory if it exists
(`~/.cache/ts-cli-demo` on macOS/Linux,
`%LOCALAPPDATA%\ts-cli-demo` on Windows) and verify the `ts-cli-demo`
command is gone.

## Configuration

All secrets come from environment variables — **never hardcode a key, and
never commit a `.env` file.** Copy the example file if the repo has one:

```bash
cp .env.example .env   # then edit .env; it is git-ignored
```

| Variable | Used by | Notes |
|---|---|---|
| `OPENAI_API_KEY` | `openai-compatible` provider | Required for that provider; without it the CLI tells you which variable to set. |
| `OPENAI_BASE_URL` | `openai-compatible` provider | Base URL of the OpenAI-compatible API (default: the OpenAI API). |
| `OLLAMA_HOST` | `ollama` provider | Default `http://localhost:11434`. |
| `OPENAPI_BEARER_TOKEN` | `openapi call` | Bearer token for operations whose spec declares `http`/`bearer` auth. |
| `OPENAPI_API_KEY` | `openapi call` | API key for operations whose spec declares `apiKey` auth. |

No key is ever logged. A provider whose credential is missing is reported
as unavailable, with the variable name, rather than retried or faked.

## Command reference

```bash
# Help and version
ts-cli-demo --help
ts-cli-demo --version

# List models from a provider (default provider: ollama)
ts-cli-demo models
ts-cli-demo models --provider stub
ts-cli-demo models --provider ollama
ts-cli-demo models --provider openai-compatible --json

# Run one prompt through a provider (stub needs nothing; it echoes)
ts-cli-demo run --prompt "Why is the sky blue?" --provider stub
ts-cli-demo run --prompt "Why is the sky blue?" --provider ollama --model llama3.2
ts-cli-demo run --prompt "Summarise this file." --provider openai-compatible --model gpt-4o

# MCP: list tools on a server, or call one
#   --server takes the server command, e.g. `node path/to/server.js`
ts-cli-demo mcp list --server node path/to/server.js
ts-cli-demo mcp call --server node path/to/server.js
# (See `ts-cli-demo mcp --help` / `ts-cli-demo mcp call --help` for the
#  call arguments: tool name and JSON arguments.)

# OpenAPI: list operations in a spec as tools, or call one
ts-cli-demo openapi list --spec examples/openapi-server/openapi.yaml
ts-cli-demo openapi call --spec examples/openapi-server/openapi.yaml
# (See `ts-cli-demo openapi call --help` for the operation and
#  parameter arguments. Auth comes from the spec; see Configuration.)
```

### Example OpenAPI service

The repo bundles a tiny pets API so the OpenAPI commands work with no
setup: a zero-dependency server plus its spec, both in
`examples/openapi-server/` (`server.mjs` + `openapi.yaml`). It serves
`listPets`, `createPet`, and `getPetById` on **localhost:18080** by
default (override the port with `OPENAPI_EXAMPLE_PORT`).

```bash
node examples/openapi-server/server.mjs   # in one terminal
ts-cli-demo openapi list --spec examples/openapi-server/openapi.yaml
```

`scripts/smoke.sh` starts and stops this server for you (see below).

## Tests

```bash
npm run build    # compile TypeScript to dist/
npm test         # build, then run the node:test suite in dist/tests/
```

The suite (`tests/smoke.test.ts`, plus the OpenAPI tests in
`tests/openapi.test.ts`) spawns the real built CLI as a child process:
`--help`/`--version`, stub `models`/`run`, `openapi list` against the
bundled pets spec, and the friendly "Ollama is not running" path when
Ollama is absent. Localhost only, no external network.

### Smoke test

```bash
./scripts/smoke.sh
```

Runs `npm ci`, `npm run build`, `npm test`, then live CLI checks
(`--version`, `--help`, stub `models`/`run`), starts the example OpenAPI
server, runs `openapi list` against the bundled spec, and stops the
server. Every step prints `PASS` / `FAIL` (or `SKIP` with a reason when
its component is missing); the script exits non-zero on any failure, and
exits non-zero if nothing could be verified at all.

## Project layout

```
installers/                  install.sh / install.ps1 / uninstall.sh / uninstall.ps1
scripts/smoke.sh             full local verification (deps, build, tests, live CLI)
src/cli.ts                   CLI entry point (commander)
src/providers/               ollama / openai-compatible / stub providers
src/agent/                   agent loop (retries, timeouts, budgets, outcomes)
src/mcp/                     MCP client (list/call tools)
src/openapi/                 spec loading, tools, executor
tests/smoke.test.ts          end-to-end smoke tests (node:test)
examples/openapi-server/     pets example: server.mjs + openapi.yaml
```

## What was verified / what was NOT verified

Verified on this Linux VM (Node v24.22.1, npm 10.9.4) on 2026-12-02,
against the real core build (not a stub):

- `install.sh` end-to-end: global install, then `ts-cli-demo --version`
  prints `0.1.0`, `--help` works, and `ts-cli-demo models --provider
  stub` lists `stub-echo` and `stub-math`; re-running `install.sh` is
  safe (idempotent); `uninstall.sh` removes the global package and the
  command is gone afterwards.
- `scripts/smoke.sh`: **9 passed, 0 failed, 0 skipped** — `npm ci`,
  `npm run build`, `npm test`, `--version`, `--help`, stub `models`,
  stub `run`, example-server start, `openapi list` (pets tools).
- `npm test`: **52/52 pass** (smoke tests 6/6, provider/agent/MCP/OpenAPI
  suites included), confirmed on two consecutive runs. One caveat: the
  very first full run, taken while other workers were still landing
  files, showed 7 failures (6 MCP client tests, 1 Ollama-provider
  test) and then passed 52/52 twice with no code changes — if failures
  reappear, re-run before assuming a regression; the MCP tests in
  particular look timing-sensitive.
- Smoke tests (`tests/smoke.test.ts`): **6/6 pass** — `--version`,
  `--help`, stub `models`, stub `run`, `openapi list` (pets tools), and
  the friendly Ollama "not running" message (no raw `ECONNREFUSED`
  leaks to the user).
- `npm run build` (`tsc`) passes cleanly.

NOT verified / known gaps (stated plainly):

- **Windows (`install.ps1` / `uninstall.ps1`) and macOS installers were
  NOT run end-to-end.** No Windows or macOS host was available on this VM;
  those scripts are written against the same steps as the Linux ones but
  need a real run on each OS before being claimed to work.
- **No live provider calls were made without keys.** No OpenAI-compatible
  call was made (no API key exists for this demo); the stub provider is
  what the live checks exercised.
- **Ollama was not running during testing** (connection refused on
  `http://localhost:11434`). Only the friendly "not running" path was
  exercised — no real Ollama model was listed or chatted with.
