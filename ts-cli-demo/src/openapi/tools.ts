/**
 * OpenAPI-backed tool registry.
 *
 * TWO interfaces, one source of tools (per operation in the spec):
 *
 * 1. MCP-style (this file's primary shape, per the build brief):
 *      listTools(): ToolDefinition[]   — { name, description, inputSchema, execute }
 *      callTool(name, args): Promise<unknown>
 *    This mirrors the MCP client shape from RESEARCH.md §(c)
 *    (tools: [{name, description, inputSchema}], callTool({name, arguments}))
 *    so an MCP-backed registry and this one are interchangeable from the
 *    agent loop's point of view.
 *
 * 2. Agent-loop shape (src/agent/tools.ts, landed after this file):
 *      Tool { name, description, idempotent, parameters?, execute(args, ctx?) }
 *      ToolRegistry { register(tool), get(name), list() }
 *    Use toAgentTools() / registerInto() to bridge: each operation becomes
 *    an agent Tool with `parameters` = its inputSchema and `idempotent`
 *    taken from the operation (declared in the loader from the HTTP
 *    method, PATTERNS §1 — never guessed). The agent registry is a
 *    mutable registry you register INTO; this class is a read-only
 *    source of tools, so it does not itself implement register/get/list.
 *
 * Auth: credentials come from environment variables only
 * (OPENAPI_BEARER_TOKEN, OPENAPI_API_KEY) — see executor.ts. Never
 * hardcoded, never logged.
 */
import { loadOpenApiSpec, buildToolDefinition } from './loader.js';
import type {
  LoadedOpenApiSpec,
  OpenApiOperation,
  OpenApiToolDefinition,
  SecurityScheme,
} from './loader.js';
import { executeOperation, OpenApiCallError } from './executor.js';
import type { Tool as AgentTool, ToolRegistry as AgentToolRegistry } from '../agent/tools.js';

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: OpenApiToolDefinition['inputSchema'];
  execute: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface ToolRegistry {
  listTools(): ToolDefinition[];
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
}

export interface OpenAPIToolRegistryOptions {
  /** Overrides the spec's servers[0].url. */
  baseUrl?: string;
  /** Request timeout in ms. Default 30_000. */
  timeoutMs?: number;
  /** Explicit bearer token; defaults to OPENAPI_BEARER_TOKEN. */
  bearerToken?: string;
  /** Explicit API key; defaults to OPENAPI_API_KEY. */
  apiKey?: string;
}

export class OpenAPIToolRegistry implements ToolRegistry {
  readonly specPath: string;
  readonly baseUrl: string | undefined;

  private readonly operations = new Map<string, OpenApiOperation>();
  private readonly definitions: ToolDefinition[] = [];
  private readonly securitySchemes: Record<string, SecurityScheme>;
  private readonly globalSecurity: Array<Record<string, string[]>> | undefined;
  private readonly timeoutMs: number | undefined;
  private readonly bearerToken: string | undefined;
  private readonly apiKey: string | undefined;

  constructor(spec: LoadedOpenApiSpec, specPath: string, options: OpenAPIToolRegistryOptions = {}) {
    this.specPath = specPath;
    this.baseUrl = options.baseUrl ?? spec.servers[0]?.url;
    this.securitySchemes = spec.securitySchemes;
    this.globalSecurity = spec.globalSecurity;
    this.timeoutMs = options.timeoutMs;
    this.bearerToken = options.bearerToken;
    this.apiKey = options.apiKey;

    for (const op of spec.operations) {
      this.operations.set(op.operationId, op);
      const definition = buildToolDefinition(op);
      this.definitions.push({
        ...definition,
        execute: (args) => this.callTool(definition.name, args),
      });
    }
  }

  /** Load a spec file and build a registry from it. */
  static async fromSpec(
    specPath: string,
    options: OpenAPIToolRegistryOptions = {},
  ): Promise<OpenAPIToolRegistry> {
    const spec = await loadOpenApiSpec(specPath);
    return new OpenAPIToolRegistry(spec, specPath, options);
  }

  listTools(): ToolDefinition[] {
    return [...this.definitions];
  }

  /**
   * The same tools in the agent loop's Tool shape (src/agent/tools.ts):
   * `parameters` is the tool inputSchema, `idempotent` is the operation's
   * declared idempotency, `execute` calls the live operation.
   */
  toAgentTools(): AgentTool[] {
    return this.definitions.map((definition) => {
      const op = this.operations.get(definition.name);
      return {
        name: definition.name,
        description: definition.description,
        idempotent: op?.idempotent ?? false,
        parameters: definition.inputSchema as unknown as Record<string, unknown>,
        execute: (args: Record<string, unknown>) => this.callTool(definition.name, args),
      };
    });
  }

  /** Register every tool from this spec into an agent-loop registry. */
  registerInto(registry: AgentToolRegistry): void {
    for (const tool of this.toAgentTools()) registry.register(tool);
  }

  /** The operation behind a tool, for callers that need method/path. */
  getOperation(name: string): OpenApiOperation | undefined {
    return this.operations.get(name);
  }

  private requireBaseUrl(): string {
    if (!this.baseUrl) {
      throw new OpenApiCallError(
        'No base URL available: pass a --base-url or add a servers entry to the spec.',
        'usage',
      );
    }
    return this.baseUrl;
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const op = this.operations.get(name);
    if (!op) {
      const known = [...this.operations.keys()].join(', ') || '(none)';
      throw new OpenApiCallError(
        `Unknown operation '${name}'. Known operations: ${known}.`,
        'usage',
      );
    }
    const result = await executeOperation(op, this.securitySchemes, this.globalSecurity, {
      baseUrl: this.requireBaseUrl(),
      args,
      timeoutMs: this.timeoutMs,
      bearerToken: this.bearerToken,
      apiKey: this.apiKey,
    });
    return result.data;
  }
}
