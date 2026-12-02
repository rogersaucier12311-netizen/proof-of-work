# TS CLI Demo — Research (verified 2026-12-02)

Scope: small TypeScript demo CLI (portfolio proof, NOT a client tool) in
`~/workspace/github-proof-of-work/ts-cli-demo/`. Runtime target: Node.js >= 20.
Environment checked this day: **Node v24.22.1, npm 10.9.4** on this Linux VM.
Pins deliberately favour the newest version that still runs on Node >= 20.

## Pinned dependency set (recommended)

| Package | Pinned | npm latest that day | Node engines |
|---|---|---|---|
| `commander` | **14.0.3** | 15.1.0 (needs Node >= 22.12) | >= 20 |
| `typescript` (dev) | **5.9.3** | 7.0.2 — see note | >= 14.17 |
| `@readme/openapi-parser` | **10.0.0** | 11.0.0 (needs Node >= 22.19) | >= 20 |
| `@modelcontextprotocol/sdk` | **1.32.2** | 1.32.2 | >= 18 |
| (no other runtime deps) | — | — | — |

Use exact pins (`"commander": "14.0.3"`, no `^`), `npm ci`, Node >= 20.

## (a) CLI framework — commander (picked) vs yargs

**Pick: `commander`.** Zero runtime dependencies, TypeScript types bundled
(no `@types/*` needed), fluent `Command` API, built-in `--help`/`--version`.
Yargs is the capable alternative but is heavier and needs separate types.

- `commander` **14.0.3** (2026-01-31; Node >= 20). Latest is 15.1.0 but it
  requires Node >= 22.12.0 and is ESM-only — incompatible with the Node >= 20
  target, so do NOT pin 15.x for this demo.
- `yargs` **18.2.0** (Node `^20.19.0 || ^22.12.0 || >=23`); types are separate:
  `@types/yargs` (dev). API: `yargs(hideBin(process.argv)).command('serve [port]', …).option('verbose', {alias:'v', type:'boolean'}).parse()`.
Verified commander API (official README / GitHub `tj/commander.js`):

```ts
import { Command } from 'commander';
const program = new Command();
program.name('ts-cli-demo').description('Demo CLI').version('0.1.0');
program.command('models')
  .description('List available models')
  .option('-p, --provider <name>', 'provider', 'ollama')
  .option('--timeout <ms>', 'request timeout in ms', '30000')
  .action(async (options) => { /* handler; args come before options */ });
program.parse(process.argv);        // use parseAsync(process.argv) if actions are async
const opts = program.opts();        // top-level options
```

Also verified: `.argument('<name>', 'desc')`, `.requiredOption()`,
`.option('-s, --separator <char>', 'desc', ',')` (default value as 3rd arg),
`new Option('--x', '…').choices([...])` / `.env('VAR')` (v12+).
Docs: https://github.com/tj/commander.js — README + releases page
(https://github.com/tj/commander.js/releases — 14.0.3, 2026-01-31).

## (b) OpenAPI spec parsing — `@readme/openapi-parser`

**Pick: `@readme/openapi-parser` 10.0.0** (Node >= 20). Latest 11.0.0 needs
Node >= 22.19.0, so 10.0.0 is the correct pin for the Node >= 20 target.
Hard fork of `@apidevtools/swagger-parser`; parses JSON/YAML; validates
Swagger 2.0, OpenAPI 3.0/3.1 (11.x adds 3.2 — not needed here); resolves
`$ref` incl. external files/URLs; supports circular refs.

Verified named-export API (README via npm.io / socket.dev mirror of the
package README; API reference at https://apitools.dev/swagger-parser/docs/):

```ts
import { validate, dereference, bundle, parse, compileErrors } from '@readme/openapi-parser';
const api = await validate(specPathOrObject);      // validates; throws / returns ValidationResult with errors[]
const api = await dereference(specPathOrObject);   // all $refs replaced by resolved values; plain object
const api = await bundle(specPathOrObject);        // single doc, internal $refs only
const api = await parse(specPathOrObject);         // parse only; does NOT resolve $refs
compileErrors(result);                             // ValidationResult -> human-readable string
```

Enumerating operations — there is **no built-in "list operations" helper**;
iterate the dereferenced document (standard OpenAPI shape):

```ts
for (const [path, item] of Object.entries(api.paths ?? {}))
  for (const method of ['get','put','post','delete','patch','options','head','trace'])
    if (item[method]) {
      const op = item[method]; // op.operationId, op.parameters[], op.requestBody, op.responses, op.security
    }
```

Malformed spec: `validate()` / `dereference()` throw (or return errors in the
`ValidationResult`); catch, print `compileErrors(err)` / message, exit
non-zero — never crash with a raw stack in normal use. Auth for exposed
endpoints comes from the spec itself: `api.components.securitySchemes`
(e.g. `type: http, scheme: bearer` / `type: apiKey`) + per-operation `security`.
Doc URLs: https://npm.io/package/@readme/openapi-parser,
https://github.com/readmeio/openapi-parser (repo linked from the package page).
Alternative noted, not picked: `@scalar/openapi-parser` 0.29.22
(`validate()` returns `{valid, errors}`, `dereference()` returns
`{schema, errors}`) — newer API, smaller ecosystem for this use.

## (c) MCP TypeScript client SDK — `@modelcontextprotocol/sdk`

**Pick: `@modelcontextprotocol/sdk` 1.32.2** (`latest` dist-tag, Node >= 18).
Official docs: https://ts.sdk.modelcontextprotocol.io/client.html (v1 docs,
read 2026-12-02).

Verified API:

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'; // legacy, deprecated

const client = new Client({ name: 'ts-cli-demo', version: '0.1.0' },
  { capabilities: { tools: {}, resources: {} } });
const transport = new StdioClientTransport({
  command: 'node', args: ['server.js'], env: { NODE_ENV: 'production' },
  cwd: '/path/to/server', // stderr defaults to 'inherit'
});
await client.connect(transport);            // connect() starts the transport
const { tools } = await client.listTools(); // tools: [{name, description, inputSchema}]
const result = await client.callTool({ name: 'read-item', arguments: { itemId: '42' } });
if (result.isError) throw new Error('tool call failed');
const { prompts } = await client.listPrompts();
const { resources } = await client.listResources();
await client.close();
```

Streamable HTTP: `new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers: { Authorization: 'Bearer ' + token } } })`.
Fallback pattern (official docs): try Streamable HTTP, fall back to
`SSEClientTransport` on a 4xx. OAuth helpers exist (`ClientCredentialsProvider`,
`PrivateKeyJwtProvider` in the `auth` module) — not needed for the demo.
**UNVERIFIED / do not adopt yet:** a v2 split exists — `@modelcontextprotocol/client`
2.4.0 (Node >= 20) with `import { Client, StreamableHTTPClientTransport } from
"@modelcontextprotocol/client"` (no `.js` subpaths). I confirmed only its
existence/version via the registry and secondary write-ups, not the official
v2 docs in depth; the v1 `sdk` line above is the verified, task-named package.

## (d) Ollama REST API — `http://localhost:11434` (no auth by default)

Official docs: https://docs.ollama.com/api (index), https://docs.ollama.com/api/tags,
https://docs.ollama.com/api/chat, https://docs.ollama.com/api/generate.
**Local check 2026-12-02: Ollama is NOT running on this VM**
(`curl http://localhost:11434/api/tags` failed — connection refused). The demo
must treat that as a normal, friendly error (see below), not a crash.

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/tags` | List locally pulled models (also a health check) |
| GET | `/api/version` | Server version |
| POST | `/api/generate` | Single-turn completion |
| POST | `/api/chat` | Multi-turn chat |
| GET | `/v1/models` | OpenAI-compatible model list |
| POST | `/v1/chat/completions` | OpenAI-compatible chat |

```bash
curl http://localhost:11434/api/tags
curl -X POST http://localhost:11434/api/generate -H 'Content-Type: application/json' \
  -d '{"model":"llama3.2","prompt":"Why is the sky blue?","stream":false}'
curl -X POST http://localhost:11434/api/chat -H 'Content-Type: application/json' \
  -d '{"model":"llama3.2","messages":[{"role":"user","content":"Hi"}],"stream":false}'
```

Request shapes: generate `{model, prompt, stream?, system?, options?, keep_alive?}`;
chat `{model, messages: [{role: 'system'|'user'|'assistant', content}], stream?, tools?, options?}`.
**`stream` defaults to `true`** (newline-delimited JSON chunks); pass
`"stream": false` for one blocking JSON response. Response (non-streaming):
generate `{model, created_at, response, done, done_reason, total_duration,
load_duration, prompt_eval_count, eval_count, …}`; chat `{model, created_at,
message: {role, content}, done, done_reason, …}` (timings in nanoseconds).
`/api/tags` response: `{models: [{name, model, modified_at, size, digest,
details: {format, family, parameter_size, quantization_level}}]}` — the model
name for requests is `models[].name` (e.g. `llama3.2`, `gemma4`).
**Detecting "Ollama not running":** `fetch('http://localhost:11434/api/tags')`
rejects with `ECONNREFUSED` (or times out) → print
`Ollama is not running on http://localhost:11434 — start it with 'ollama serve'
(or 'ollama run <model>')` and exit non-zero / fall back to another provider.
No API key is used for localhost; remote Ollama Cloud uses
`OLLAMA_API_KEY` as `Authorization: Bearer …` against `https://ollama.com`.

## (e) Cross-platform installers

**Recommendation (simplest robust approach for a demo, Node >= 20 prerequisite):
npm global install + thin shell/PowerShell install scripts + matching uninstall.**

1. `package.json`: `"bin": { "ts-cli-demo": "./dist/cli.js" }` (built file starts
   with `#!/usr/bin/env node`), `"prepare": "npm run build"` so a git install
   builds first. Install: `npm install -g ts-cli-demo` (or from a tarball /
   GitHub: `npm install -g github:rogersaucier12311-netizen/proof-of-work#…`
   — path form UNVERIFIED, confirm at build time). npm links each `bin` entry
   onto PATH (`<prefix>/bin` on macOS/Linux, the npm prefix dir on Windows).
   Uninstall: `npm uninstall -g ts-cli-demo` — removes the package and its bin
   links. Verify: `npm list -g --depth=0`, `npm root -g`, `npm config get prefix`.
   Docs: https://docs.npmjs.com/cli/v11/using-npm/scripts/ (prepare lifecycle).
2. `install.sh` (macOS/Linux) / `install.ps1` (Windows): check `node --version`
   >= 20 (fail with a clear message otherwise), then run the `npm install -g`
   step above; `uninstall.sh` / `uninstall.ps1` run `npm uninstall -g`.
   These scripts are the only platform-specific code the demo needs.
3. **Not recommended for this demo:** `pkg` 5.8.1 and `nexe` 5.0.0-beta.4
   (single-binary bundlers — embed Node, no prerequisite, but add build
   complexity, large binaries, and per-OS build/test burden). `nexe` latest is
   a beta; `pkg`'s support for current Node versions was **UNVERIFIED** here.
   Native installers (`.msi`/`.pkg`/`.deb` via WiX/pkgbuild/dpkg) are likewise
   out of scope for a demo.

**Cannot be verified on this Linux VM (UNVERIFIED):** the Windows
(`install.ps1`, `.cmd` shim behaviour, PowerShell execution policy) and macOS
paths end-to-end — no Windows/macOS host was available; they need a real run
on each OS before being claimed to work. The Linux path (`install.sh` + npm
global) can and should be tested here.

## (f) Provider model-list APIs (OpenAI-compatible pattern)

Verified against the official OpenAI API reference
(https://developers.openai.com/api/reference/resources/models/methods/list):

```bash
curl https://api.openai.com/v1/models -H "Authorization: Bearer $OPENAI_API_KEY"
# -> { "object": "list", "data": [{ "id": "gpt-4o", "object": "model",
#      "created": 1715367049, "owned_by": "system" }] }
```

Pattern for any OpenAI-compatible provider: `GET {baseURL}/v1/models` with
`Authorization: Bearer <key>`, response `{object: "list", data: [{id, …}]}`.
Same shape works against Ollama locally with no key:
`GET http://localhost:11434/v1/models`. Other providers keep the same path
and swap only `baseURL` + env var (e.g. `OPENROUTER_API_KEY`,
`GROQ_API_KEY` — provider base URLs themselves **UNVERIFIED** here; confirm
each provider's documented base URL at build time, do not guess it).
**Security rule (non-negotiable): NO keys are ever hardcoded.** Keys come
only from environment variables (e.g. `process.env.OPENAI_API_KEY`) or a
user config file; if unset, the provider is listed as unavailable and the
CLI explains which env var to set. Never log a key; never commit `.env`.

## UNVERIFIED summary

- Windows/macOS installer runs end-to-end (no such hosts here).
- MCP v2 (`@modelcontextprotocol/client` 2.4.0) official docs in depth.
- `pkg` support for current Node versions; `nexe` beyond its beta status.
- Non-OpenAI provider base URLs (OpenRouter, Groq, etc.).
- TypeScript 7.0.2 (npm `latest`, Go-based rewrite) for this demo — pinned
  5.9.3 instead; TS 7 needs its own evaluation before adoption.
- Any live provider call (no API keys exist for this demo; Ollama not running).

## Sources (all read 2026-12-02)

- npm registry (`npm view`): commander 15.1.0/14.0.3, yargs 18.2.0,
  @readme/openapi-parser 11.0.0/10.0.0, @modelcontextprotocol/sdk 1.32.2,
  @modelcontextprotocol/client 2.4.0, typescript 7.0.2/5.9.3, pkg 5.8.1,
  nexe 5.0.0-beta.4.
- https://github.com/tj/commander.js (+ /releases) · https://npm.io/package/@readme/openapi-parser ·
  https://apitools.dev/swagger-parser/docs/ · https://ts.sdk.modelcontextprotocol.io/client.html ·
  https://docs.ollama.com/api (+ /tags, /chat, /generate) ·
  https://developers.openai.com/api/reference/resources/models/methods/list ·
  https://docs.npmjs.com/cli/v11/using-npm/scripts/
