/**
 * Tools for the agent loop.
 *
 * A Tool DECLARES `idempotent: boolean` — never guessed (PATTERNS.md §1).
 * Non-idempotent tools (send, charge, append without a key) are attempted
 * exactly once per run, whatever failed, and a repeated call with the same
 * arguments returns the first outcome instead of running again.
 *
 * The ToolRegistry interface is the seam other workers implement to add
 * tools (e.g. the OpenAPI tools in src/openapi/tools.ts).
 */
export interface ToolContext {
  signal?: AbortSignal;
}

export interface Tool {
  readonly name: string;
  readonly description: string;
  /** True when running twice with the same inputs has the same effect. */
  readonly idempotent: boolean;
  /** JSON Schema for the tool's arguments (sent to the model). */
  readonly parameters?: Record<string, unknown>;
  execute(args: Record<string, unknown>, ctx?: ToolContext): Promise<unknown>;
}

export interface ToolRegistry {
  register(tool: Tool): void;
  get(name: string): Tool | undefined;
  list(): Tool[];
}

export class InMemoryToolRegistry implements ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  register(tool: Tool): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }
}

/** Built-in demo tools. All three are pure/idempotent. */
export function builtinTools(): Tool[] {
  return [
    {
      name: 'echo',
      description: 'Echo back the provided text.',
      idempotent: true,
      parameters: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
      async execute(args) {
        return String(args.text ?? '');
      },
    },
    {
      name: 'add',
      description: 'Add two numbers and return the sum.',
      idempotent: true,
      parameters: {
        type: 'object',
        properties: { a: { type: 'number' }, b: { type: 'number' } },
        required: ['a', 'b'],
      },
      async execute(args) {
        const a = Number(args.a);
        const b = Number(args.b);
        if (Number.isNaN(a) || Number.isNaN(b)) {
          throw new Error('add expects numeric a and b');
        }
        return a + b;
      },
    },
    {
      name: 'utc-time',
      description: 'Return the current UTC time as an ISO-8601 string.',
      idempotent: true,
      parameters: { type: 'object', properties: {} },
      async execute() {
        return new Date().toISOString();
      },
    },
  ];
}

/** A registry pre-loaded with the built-in demo tools. */
export function createDefaultRegistry(): ToolRegistry {
  const registry = new InMemoryToolRegistry();
  for (const tool of builtinTools()) registry.register(tool);
  return registry;
}
