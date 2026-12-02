/**
 * MCP client — a thin, resilient wrapper around the official
 * `@modelcontextprotocol/sdk` 1.32.2 `Client` + `StdioClientTransport`
 * (verified API, see ../ts-cli-demo-research/RESEARCH.md §(c)).
 *
 * - `connect(command, args)`: spawns the server and runs `initialize`.
 * - `listTools` / `callTool` / `listPrompts` / `listResources` / `close`.
 * - Reconnect with backoff on transport failure: when the transport
 *   reports itself closed (or a call fails while it is down), the client
 *   reconnects once with full-jitter backoff and retries the call.
 *   A server-side error with a live transport is NOT retried by the
 *   reconnect path (re-running a tool call could double-execute it).
 * - Resilient tool discovery: `listTools` retries once on any failure
 *   (server hiccup or transport) and only then reports the error.
 * - `close()` is safe to call twice and never throws.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { JsonLogger } from '../agent/logger.js';
import { messageOf } from '../providers/types.js';

export interface McpClientOptions {
  logger?: JsonLogger;
  /** How the server child's stderr is handled (default 'inherit'). */
  stderr?: 'inherit' | 'pipe' | 'ignore';
  /** Reconnect backoff base in ms (default 500). */
  backoffBaseMs?: number;
  /** Reconnect backoff cap in ms (default 5000). */
  backoffCapMs?: number;
  /** Injectable sleep (tests use an instant one). */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable uniform(0, 1) source for backoff jitter (tests seed it). */
  random?: () => number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class McpClient {
  private client: Client | null = null;
  private command: string[] = [];
  private transportAlive = false;
  private readonly logger: JsonLogger;
  private readonly options: McpClientOptions;

  constructor(options: McpClientOptions = {}) {
    this.options = options;
    this.logger = options.logger ?? new JsonLogger('mcp');
  }

  /** Spawn the server and run MCP `initialize`. */
  async connect(command: string, args: string[] = []): Promise<void> {
    this.command = [command, ...args];
    await this.connectFresh();
  }

  private async connectFresh(): Promise<void> {
    await this.close();
    if (this.command.length === 0) {
      throw new Error('McpClient.connect() must be called before use');
    }
    const transport = new StdioClientTransport({
      command: this.command[0],
      args: this.command.slice(1),
      stderr: this.options.stderr ?? 'inherit',
    });
    transport.onclose = () => {
      this.transportAlive = false;
    };
    transport.onerror = (error) => {
      this.logger.warning('mcp.transport.error', { error: messageOf(error) });
    };
    const client = new Client(
      { name: 'ts-cli-demo', version: '0.1.0' },
      // Client capabilities: roots/sampling/elicitation are server-facing
      // features this demo does not offer, so the set is empty. (The
      // tools/prompts/resources keys belong to SERVER capabilities, not
      // the client's — RESEARCH.md §(c)'s example had them on the wrong
      // side; the 1.32.2 type confirms it.)
      { capabilities: {} },
    );
    await client.connect(transport);
    this.client = client;
    this.transportAlive = true;
    this.logger.info('mcp.connected', { command: this.command.join(' ') });
  }

  private async reconnectWithBackoff(): Promise<void> {
    const base = this.options.backoffBaseMs ?? 500;
    const cap = this.options.backoffCapMs ?? 5_000;
    const delay = (this.options.random ?? Math.random)() * Math.min(cap, base);
    this.logger.info('mcp.reconnecting', { backoff_ms: Math.round(delay) });
    await (this.options.sleep ?? defaultSleep)(delay);
    await this.connectFresh();
  }

  /**
   * Run `fn` against the live client. If the transport is down (or dies
   * mid-call), reconnect once with backoff and retry; otherwise the
   * error is reported as-is.
   */
  private async withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    if (!this.client || !this.transportAlive) {
      await this.connectFresh();
    }
    try {
      return await fn(this.client as Client);
    } catch (err) {
      if (!this.transportAlive) {
        this.logger.warning('mcp.transport.lost', { error: messageOf(err) });
        await this.reconnectWithBackoff();
        return await fn(this.client as Client);
      }
      throw err;
    }
  }

  /** List the server's tools. Retried once on any failure, then reported. */
  async listTools(): Promise<Tool[]> {
    try {
      const { tools } = await this.withClient((c) => c.listTools());
      return tools;
    } catch (err) {
      this.logger.warning('mcp.listTools.retry', { error: messageOf(err) });
      const { tools } = await this.withClient((c) => c.listTools());
      return tools;
    }
  }

  /** Call one tool. Throws when the server reports `isError`. */
  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const result = await this.withClient((c) =>
      c.callTool({ name, arguments: args }),
    );
    if (result.isError) {
      const text = (result.content as Array<{ text?: unknown }>)
        .map((part) => String(part.text ?? ''))
        .join(' ')
        .trim();
      throw new Error(`tool '${name}' failed${text ? `: ${text}` : ''}`);
    }
    return result;
  }

  async listPrompts(): Promise<unknown> {
    const { prompts } = await this.withClient((c) => c.listPrompts());
    return prompts;
  }

  async listResources(): Promise<unknown> {
    const { resources } = await this.withClient((c) => c.listResources());
    return resources;
  }

  /** Close the client and its transport. Safe to call twice; never throws. */
  async close(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.transportAlive = false;
    if (client) {
      try {
        await client.close();
      } catch {
        // Already-closed transports are fine — close is best-effort.
      }
    }
  }
}
