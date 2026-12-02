#!/usr/bin/env node
/**
 * mcp-demo-server — a minimal MCP server over stdio. NO dependencies.
 *
 * Speaks newline-delimited JSON-RPC 2.0 (the framing the MCP SDK's
 * StdioClientTransport uses) and implements:
 *   initialize, ping, tools/list, tools/call (echo, add),
 *   prompts/list, resources/list (both empty).
 * Notifications (e.g. notifications/initialized) get no reply, per
 * JSON-RPC. Unknown methods get a -32601 error; unknown tools a -32602.
 *
 * Used by the unit tests and the smoke test. Run it directly:
 *   node examples/mcp-demo-server.mjs
 */
import readline from 'node:readline';

const TOOLS = [
  {
    name: 'echo',
    description: 'Echo back the provided text.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
  {
    name: 'add',
    description: 'Add two numbers.',
    inputSchema: {
      type: 'object',
      properties: { a: { type: 'number' }, b: { type: 'number' } },
      required: ['a', 'b'],
    },
  },
];

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function handle(msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return;
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  const result = (value) => {
    if (isRequest) send({ jsonrpc: '2.0', id, result: value });
  };
  const error = (code, message) => {
    if (isRequest) send({ jsonrpc: '2.0', id, error: { code, message } });
  };

  switch (method) {
    case 'initialize': {
      const requested = params?.protocolVersion;
      result({
        protocolVersion: typeof requested === 'string' ? requested : '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'mcp-demo-server', version: '0.1.0' },
      });
      break;
    }
    case 'notifications/initialized':
    case 'notifications/cancelled':
      // Notifications: no reply.
      break;
    case 'ping':
      result({});
      break;
    case 'tools/list':
      result({ tools: TOOLS });
      break;
    case 'tools/call': {
      const name = params?.name;
      const args = params?.arguments ?? {};
      if (name === 'echo') {
        result({ content: [{ type: 'text', text: String(args.text ?? '') }] });
      } else if (name === 'add') {
        const a = Number(args.a);
        const b = Number(args.b);
        if (Number.isNaN(a) || Number.isNaN(b)) {
          result({
            content: [{ type: 'text', text: 'add expects numeric a and b' }],
            isError: true,
          });
        } else {
          result({ content: [{ type: 'text', text: String(a + b) }] });
        }
      } else {
        error(-32602, `unknown tool: ${name}`);
      }
      break;
    }
    case 'prompts/list':
      result({ prompts: [] });
      break;
    case 'resources/list':
      result({ resources: [] });
      break;
    default:
      if (isRequest) error(-32601, `method not found: ${method}`);
      break;
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    handle(JSON.parse(trimmed));
  } catch {
    // Malformed line: ignore it; the transport stays alive.
  }
});
