/**
 * `openapi` command group for ts-cli-demo.
 *
 *   ts-cli-demo openapi list --spec <file> [--json]
 *   ts-cli-demo openapi call --spec <file> --operation <operationId>
 *                            [--params <json>] [--base-url <url>]
 *                            [--timeout-ms <n>]
 *
 * This module exports registerOpenApiCommands(program); it does NOT touch
 * src/cli.ts — see OPENAPI_CLI_WIRING.md for the two lines to add there.
 *
 * Auth env vars (never flags, so keys never land in shell history):
 *   OPENAPI_BEARER_TOKEN — bearer token for `type: http, scheme: bearer`
 *   OPENAPI_API_KEY      — key for `type: apiKey` schemes
 *
 * Errors are printed as `Error: <human-readable message>` on stderr with
 * exit code 1. No raw stack is printed in normal use.
 */
import { Command } from 'commander';
import { loadOpenApiSpec, buildToolDefinition, humanizeSpecError } from '../openapi/loader.js';
import { OpenAPIToolRegistry } from '../openapi/tools.js';

function fail(err: unknown): void {
  console.error(`Error: ${humanizeSpecError(err)}`);
  process.exitCode = 1;
}

export function registerOpenApiCommands(program: Command): void {
  const openapi = program
    .command('openapi')
    .description('Work with APIs described by an OpenAPI spec');

  openapi
    .command('list')
    .description('List the tools (operations) discovered in an OpenAPI spec')
    .requiredOption('--spec <file>', 'Path to an OpenAPI spec file (JSON or YAML)')
    .option('--json', 'Print the tool list as JSON')
    .action(async (options: { spec: string; json?: boolean }) => {
      try {
        const spec = await loadOpenApiSpec(options.spec);
        const tools = spec.operations.map((op) => {
          const definition = buildToolDefinition(op);
          return {
            name: definition.name,
            method: op.method.toUpperCase(),
            path: op.path,
            description: definition.description,
            inputSchema: definition.inputSchema,
          };
        });
        if (options.json) {
          console.log(JSON.stringify(tools, null, 2));
        } else {
          for (const tool of tools) {
            const required = tool.inputSchema.required;
            const req = required.length > 0 ? ` (required: ${required.join(', ')})` : '';
            console.log(`${tool.name} (${tool.method} ${tool.path}) — ${tool.description}${req}`);
          }
          console.log(`${tools.length} tool${tools.length === 1 ? '' : 's'} from ${options.spec}`);
        }
      } catch (err) {
        fail(err);
      }
    });

  openapi
    .command('call')
    .description('Call one operation from an OpenAPI spec')
    .requiredOption('--spec <file>', 'Path to an OpenAPI spec file (JSON or YAML)')
    .requiredOption('--operation <operationId>', 'operationId to call')
    .option('--params <json>', 'JSON object of parameters (query/path/header/body)', '{}')
    .option('--base-url <url>', 'Override the base URL from the spec servers entry')
    .option('--timeout-ms <n>', 'Request timeout in milliseconds', '30000')
    .action(
      async (options: {
        spec: string;
        operation: string;
        params: string;
        baseUrl?: string;
        timeoutMs: string;
      }) => {
        try {
          let params: Record<string, unknown>;
          try {
            params = JSON.parse(options.params) as Record<string, unknown>;
          } catch (err) {
            throw new Error(
              `--params is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          if (!params || typeof params !== 'object' || Array.isArray(params)) {
            throw new Error('--params must be a JSON object, e.g. \'{"id": 1}\'.');
          }
          const timeoutMs = Number(options.timeoutMs);
          if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
            throw new Error(`--timeout-ms must be a positive number, got '${options.timeoutMs}'.`);
          }
          const registry = await OpenAPIToolRegistry.fromSpec(options.spec, {
            baseUrl: options.baseUrl,
            timeoutMs,
          });
          const result = await registry.callTool(options.operation, params);
          console.log(
            typeof result === 'string' ? result : JSON.stringify(result, null, 2),
          );
        } catch (err) {
          fail(err);
        }
      },
    );
}
