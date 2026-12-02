# OpenAPI CLI wiring

Status: **already wired.** The CLI-core worker landed `src/cli.ts` with the
OpenAPI command group registered. No further edit to `src/cli.ts` is needed.
This file records the exact lines (so the wiring can be re-checked after any
cli.ts rewrite) and the agent-registry bridge.

## Wiring in `src/cli.ts` (present)

Import (near the other imports at the top of `src/cli.ts`):

```ts
import { registerOpenApiCommands } from './commands/openapi.js';
```

Registration call (after the `mcp` command group, before
`program.parseAsync(process.argv)`):

```ts
registerOpenApiCommands(program);
```

That is the whole wiring: `src/commands/openapi.ts` exports
`registerOpenApiCommands(program)`, which adds the `openapi` command group
with `openapi list` and `openapi call` (see `src/commands/openapi.ts`).

## Commands

```bash
ts-cli-demo openapi list --spec <file> [--json]
ts-cli-demo openapi call --spec <file> --operation <operationId> \
  [--params <json>] [--base-url <url>] [--timeout-ms <n>]
```

Auth env vars (never flags, so keys never land in shell history):

- `OPENAPI_BEARER_TOKEN` — bearer token for `type: http, scheme: bearer`
- `OPENAPI_API_KEY` — key for `type: apiKey` schemes (header / query / cookie)

## Agent-loop bridge

The agent loop's registry (`src/agent/tools.ts`) is a *mutable* registry
with a different shape from the MCP-style one this integration exposes:

| Agent loop (`src/agent/tools.ts`) | OpenAPI (`src/openapi/tools.ts`) |
|---|---|
| `Tool { name, description, idempotent, parameters?, execute(args, ctx?) }` | `ToolDefinition { name, description, inputSchema, execute(args) }` |
| `ToolRegistry { register(tool), get(name), list() }` | `listTools()`, `callTool(name, args)` |

`OpenAPIToolRegistry` bridges the two — it does **not** itself implement
`register/get/list` (it is a read-only source of tools, not a mutable
registry):

```ts
import { OpenAPIToolRegistry } from './openapi/tools.js';
import { createDefaultRegistry } from './agent/tools.js';

const openapi = await OpenAPIToolRegistry.fromSpec('examples/openapi-server/openapi.yaml', {
  baseUrl: 'http://localhost:18080',
});
const registry = createDefaultRegistry();
openapi.registerInto(registry);          // or: registry.register(tool) per openapi.toAgentTools()
// registry.list() now includes listPets / getPetById / createPet
```

Each bridged tool carries `idempotent` from the operation (declared in
`src/openapi/loader.ts` from the HTTP method: GET/HEAD/PUT/DELETE/OPTIONS/
TRACE are idempotent, POST/PATCH are not) and `parameters` = the tool's
`inputSchema`.

## Provisional scaffold notes (for the CLI-core worker)

When the OpenAPI work started, `ts-cli-demo/` did not exist yet, so this
worker created the minimal scaffold needed to build and test:

- `package.json` / `tsconfig.json` — provisional; the CLI-core worker owns
  `package.json`. Pins are exact, per RESEARCH.md: `@readme/openapi-parser`
  `10.0.0`, `commander` `14.0.3`, `typescript` `5.9.3` (dev).
  `@types/node` `24.19.4` (dev) was added because both this worker's tests
  and the smoke test need Node types (`process`, `node:test`, …) to compile.
  `@modelcontextprotocol/sdk` `1.32.2` was added by the MCP worker.
- `bin` is `./dist/src/cli.js` (tsconfig `rootDir: "."`, `outDir: "dist"`),
  which the smoke test resolves from `package.json`. The older contracted
  layout `./dist/cli.js` is **not** what is built; if the core worker moves
  to `rootDir: "src"`, update `bin` and the smoke test's fallback together.
- `npm test` runs `node --test 'dist/tests/*.test.js'` (glob). The
  directory form `node --test dist/tests/` does **not** work on this VM's
  Node v24.22.1 — the runner tries to load the directory as a module
  (`Cannot find module '…/dist/tests'`). The glob form is the workaround.

## Verified API note (correction to RESEARCH.md §(b))

Probed against installed `@readme/openapi-parser` 10.0.0 on 2026-12-02:
`validate()` **returns** a `ValidationResult` (`{valid, errors, warnings}`)
for schema violations — it does not throw for them. It **throws** a
`ParserError` only for unparseable input (bad YAML/JSON, unreadable file).
`dereference()` does **not** validate, so `src/openapi/loader.ts`
validates first, then dereferences. `compileErrors(result)` produces the
human-readable error text used for invalid specs.
