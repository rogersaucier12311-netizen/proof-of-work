#!/usr/bin/env node
/**
 * ts-cli-demo — demo CLI: multi-provider model listing, a hardened agent
 * loop, and an MCP client.
 *
 *   ts-cli-demo models [--provider <name>] [--no-cache] [--json]
 *   ts-cli-demo run --prompt <text> [--provider <name>] [--model <name>]
 *                   [--max-tokens <n>] [--timeout-ms <n>]
 *   ts-cli-demo mcp list --server <command...>
 *   ts-cli-demo mcp call --server <command...> --tool <name> --args <json>
 *   ts-cli-demo openapi list|call ...   (see the extension point below)
 *
 * Errors print a clean `Error: <message>` on stderr with a non-zero exit;
 * a raw stack is never printed in normal use.
 */
import { Command } from 'commander';
import { createProviders, getProvider, PROVIDER_NAMES } from './providers/index.js';
import type { ModelInfo } from './providers/types.js';
import { runAgent } from './agent/loop.js';
import { createDefaultRegistry } from './agent/tools.js';
import { JsonLogger } from './agent/logger.js';
import { McpClient } from './mcp/client.js';
import { registerOpenApiCommands } from './commands/openapi.js';

const program = new Command();
program.name('ts-cli-demo').description('Demo CLI: providers, agent loop, MCP client').version('0.1.0');

/** Print a clean error and mark the process as failed (no raw stack). */
function fail(message: string): void {
  console.error(`Error: ${message}`);
  process.exitCode = 1;
}

interface ModelsOptions {
  provider?: string;
  cache?: boolean;
  json?: boolean;
}

program
  .command('models')
  .description('List available models (structured: name, id, owner, source)')
  .option('-p, --provider <name>', 'only list models from this provider')
  .option('--no-cache', 'bypass the model-list cache')
  .option('--json', 'print models as JSON')
  .action(async (options: ModelsOptions) => {
    const noCache = options.cache === false;
    const providers = options.provider
      ? [getProvider(options.provider)]
      : createProviders();
    if (options.provider && !providers[0]) {
      fail(
        `unknown provider '${options.provider}' (available: ${PROVIDER_NAMES.join(', ')})`,
      );
      return;
    }
    const rows: Array<ModelInfo & { provider: string }> = [];
    const unavailable: Array<{ provider: string; reason: string }> = [];
    for (const provider of providers) {
      if (!provider) continue;
      const avail = await provider.available();
      if (!avail.available) {
        unavailable.push({ provider: provider.name, reason: avail.reason ?? 'unavailable' });
        continue;
      }
      try {
        const models = await provider.listModels({ noCache });
        for (const model of models) rows.push({ ...model, provider: provider.name });
      } catch (err) {
        unavailable.push({
          provider: provider.name,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (options.json) {
      console.log(JSON.stringify({ models: rows, unavailable }, null, 2));
    } else {
      for (const row of rows) {
        console.log(
          `- ${row.name}  (id: ${row.id}, owner: ${row.owner}, source: ${row.source}, provider: ${row.provider})`,
        );
      }
      for (const item of unavailable) {
        console.log(`- ${item.provider}: unavailable — ${item.reason}`);
      }
      if (rows.length === 0 && unavailable.length === 0) {
        console.log('No models available.');
      }
    }
    if (options.provider && unavailable.length > 0) {
      // An explicitly requested provider that cannot serve is an error.
      fail(unavailable[0].reason);
    }
  });

interface RunOptions {
  prompt: string;
  provider: string;
  model?: string;
  maxTokens?: number;
  timeoutMs?: number;
}

program
  .command('run')
  .description('Run a prompt through the hardened agent loop')
  .requiredOption('--prompt <text>', 'prompt text')
  .option('-p, --provider <name>', 'provider to use', 'stub')
  .option('-m, --model <name>', 'model to use (default: first model of the provider)')
  .option('--max-tokens <n>', 'max tokens for the provider call', (v: string) => Number(v))
  .option('--timeout-ms <n>', 'per-attempt timeout in ms', (v: string) => Number(v))
  .action(async (options: RunOptions) => {
    const provider = getProvider(options.provider);
    if (!provider) {
      fail(`unknown provider '${options.provider}' (available: ${PROVIDER_NAMES.join(', ')})`);
      return;
    }
    const avail = await provider.available();
    if (!avail.available) {
      fail(`provider '${provider.name}' is unavailable: ${avail.reason ?? 'unknown reason'}`);
      return;
    }
    let model = options.model;
    if (!model) {
      let models: ModelInfo[];
      try {
        models = await provider.listModels();
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
        return;
      }
      if (models.length === 0) {
        fail(`provider '${provider.name}' has no models`);
        return;
      }
      model = models[0].name;
    }
    if (options.maxTokens !== undefined && (!Number.isFinite(options.maxTokens) || options.maxTokens <= 0)) {
      fail(`--max-tokens must be a positive number, got '${options.maxTokens}'`);
      return;
    }
    if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
      fail(`--timeout-ms must be a positive number, got '${options.timeoutMs}'`);
      return;
    }
    // Safe cancellation: one AbortSignal per run, aborted on SIGINT.
    const controller = new AbortController();
    process.once('SIGINT', () => controller.abort());
    const logger = new JsonLogger('cli');
    const result = await runAgent(options.prompt, {
      provider,
      model,
      tools: createDefaultRegistry(),
      maxTokens: options.maxTokens,
      perAttemptTimeoutMs: options.timeoutMs,
      signal: controller.signal,
      logger,
    });
    if (result.outcome === 'success') {
      console.log(result.output);
      if (result.truncated) console.error('(output truncated at the output character cap)');
    } else if (result.outcome === 'cancelled') {
      console.error('Cancelled.');
      process.exit(130);
    } else {
      fail(
        `run ended with outcome '${result.outcome}'${result.error ? `: ${result.error}` : ''}`,
      );
    }
  });

const mcp = program.command('mcp').description('MCP client commands');

interface McpListOptions {
  server: string[];
}

mcp
  .command('list')
  .description('List tools from an MCP server (stdio)')
  .requiredOption('--server <command...>', 'server command and args, e.g. --server node examples/mcp-demo-server.mjs')
  .action(async (options: McpListOptions) => {
    const client = new McpClient();
    try {
      await client.connect(options.server[0], options.server.slice(1));
      const tools = await client.listTools();
      if (tools.length === 0) {
        console.log('No tools offered by this server.');
      }
      for (const tool of tools) {
        console.log(`- ${tool.name} — ${tool.description ?? ''}`);
      }
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    } finally {
      await client.close();
    }
  });

interface McpCallOptions {
  server: string[];
  tool: string;
  args: string;
}

mcp
  .command('call')
  .description('Call a tool on an MCP server (stdio)')
  .requiredOption('--server <command...>', 'server command and args')
  .requiredOption('--tool <name>', 'tool name')
  .option('--args <json>', 'tool arguments as a JSON object', '{}')
  .action(async (options: McpCallOptions) => {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(options.args) as Record<string, unknown>;
    } catch (err) {
      fail(`--args is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      fail('--args must be a JSON object, e.g. \'{"text": "hi"}\'.');
      return;
    }
    const client = new McpClient();
    try {
      await client.connect(options.server[0], options.server.slice(1));
      const result = await client.callTool(options.tool, args);
      console.log(JSON.stringify(result, null, 2));
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    } finally {
      await client.close();
    }
  });

// ---------------------------------------------------------------------------
// EXTENSION POINT — OpenAPI command.
// The OpenAPI command group lives in src/commands/openapi.ts (owned by the
// OpenAPI worker); it is wired here, and only here, via
// registerOpenApiCommands(program). Do NOT implement OpenAPI parsing,
// execution, or tools in this file — add new command groups the same way:
// a module under src/commands/ exporting a register function, plus one
// call below.
// ---------------------------------------------------------------------------
registerOpenApiCommands(program);

try {
  await program.parseAsync(process.argv);
} catch (err) {
  // Commander reports its own usage errors itself; anything reaching here
  // (e.g. an unexpected action failure) gets the clean one-line treatment.
  fail(err instanceof Error ? err.message : String(err));
}
