/**
 * MCP client tests — list/call against the bundled demo server, reconnect
 * after close, and resilient tool discovery against a flaky server.
 *
 * Localhost only; the demo server is a hand-rolled stdio JSON-RPC server
 * with no dependencies (examples/mcp-demo-server.mjs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpClient } from '../mcp/client.js';

// The demo server lives at <repo>/examples/mcp-demo-server.mjs. Tests run
// compiled, so resolve it relative to this file: with the scaffold's
// rootDir "." layout the compiled test is at dist/src/tests/ (three levels
// below the repo root); the older contracted layout (rootDir "src") would
// put it at dist/tests/ (two levels). Try both, first hit wins.
const HERE = dirname(fileURLToPath(import.meta.url));
const DEMO_SERVER = [
  join(HERE, '..', '..', '..', 'examples', 'mcp-demo-server.mjs'),
  join(HERE, '..', '..', 'examples', 'mcp-demo-server.mjs'),
].find((p) => existsSync(p)) ?? join(HERE, '..', '..', '..', 'examples', 'mcp-demo-server.mjs');

function testClient(): McpClient {
  return new McpClient({
    stderr: 'ignore',
    backoffBaseMs: 1,
    backoffCapMs: 5,
    random: () => 0,
    sleep: async () => undefined,
  });
}

test('listTools and callTool against the demo server', async () => {
  const client = testClient();
  try {
    await client.connect('node', [DEMO_SERVER]);
    const tools = await client.listTools();
    assert.deepEqual(
      tools.map((t) => t.name).sort(),
      ['add', 'echo'],
    );
    const echo = (await client.callTool('echo', { text: 'hello' })) as {
      content: Array<{ text?: string }>;
    };
    assert.equal(echo.content[0].text, 'hello');
    const sum = (await client.callTool('add', { a: 2, b: 3 })) as {
      content: Array<{ text?: string }>;
    };
    assert.equal(sum.content[0].text, '5');
  } finally {
    await client.close();
  }
});

test('listPrompts and listResources return empty lists from the demo server', async () => {
  const client = testClient();
  try {
    await client.connect('node', [DEMO_SERVER]);
    assert.deepEqual(await client.listPrompts(), []);
    assert.deepEqual(await client.listResources(), []);
  } finally {
    await client.close();
  }
});

test('calling an unknown tool reports a clean error', async () => {
  const client = testClient();
  try {
    await client.connect('node', [DEMO_SERVER]);
    await assert.rejects(
      () => client.callTool('nope', {}),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /nope/);
        return true;
      },
    );
  } finally {
    await client.close();
  }
});

test('a tool that reports isError surfaces as a thrown error', async () => {
  const client = testClient();
  try {
    await client.connect('node', [DEMO_SERVER]);
    await assert.rejects(
      () => client.callTool('add', { a: 'x', b: 1 }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /add/);
        return true;
      },
    );
  } finally {
    await client.close();
  }
});

test('listTools reconnects automatically after close', async () => {
  const client = testClient();
  await client.connect('node', [DEMO_SERVER]);
  const first = await client.listTools();
  assert.equal(first.length, 2);
  await client.close();
  // The transport is gone; the next call must reconnect on its own.
  const second = await client.listTools();
  assert.equal(second.length, 2);
  await client.close();
});

test('listTools retries once when the first attempt fails (flaky server)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ts-cli-demo-flaky-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const serverPath = join(dir, 'flaky-server.mjs');
  await writeFile(
    serverPath,
    `import readline from 'node:readline';
let listCalls = 0;
const TOOLS = [{ name: 'echo', description: 'Echo.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }];
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (!msg || typeof msg.method !== 'string') return;
  const isRequest = msg.id !== undefined && msg.id !== null;
  if (msg.method === 'initialize' && isRequest) {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'flaky', version: '0.1.0' } } });
  } else if (msg.method === 'tools/list' && isRequest) {
    listCalls += 1;
    if (listCalls === 1) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'flaky first listTools' } });
    else send({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } });
  } else if (msg.method === 'ping' && isRequest) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
`,
    'utf8',
  );
  const client = testClient();
  try {
    await client.connect('node', [serverPath]);
    const tools = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['echo'],
    );
  } finally {
    await client.close();
  }
});

test('close is safe to call twice and on a never-connected client', async () => {
  const client = testClient();
  await client.close();
  await client.connect('node', [DEMO_SERVER]);
  await client.close();
  await client.close();
});
