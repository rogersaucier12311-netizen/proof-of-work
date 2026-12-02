/**
 * Tests for the OpenAPI integration (src/openapi/*, src/commands/openapi.ts).
 *
 * node:test + node:assert/strict. Run from the repo root after building:
 *   npm run build && npm test        (node --test dist/tests/)
 *
 * Server tests hit the REAL example server (examples/openapi-server/),
 * started on localhost from this file — no external network anywhere.
 * The spec used is the example openapi.yaml (valid OpenAPI 3.0.3 with a
 * bearer securityScheme, $refs, and path/query/body params).
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { loadOpenApiSpec, OpenApiSpecError } from '../src/openapi/loader.js';
import { executeOperation, OpenApiCallError } from '../src/openapi/executor.js';
import { OpenAPIToolRegistry } from '../src/openapi/tools.js';
import { registerOpenApiCommands } from '../src/commands/openapi.js';

const SERVER_PATH = fileURLToPath(
  new URL('../../examples/openapi-server/server.mjs', import.meta.url),
);
const SPEC_PATH = fileURLToPath(
  new URL('../../examples/openapi-server/openapi.yaml', import.meta.url),
);
const TEST_PORT = 18081;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

/** A port nothing is listening on (bind then close, so it is really free). */
async function getClosedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function assertNoStack(message: string): void {
  assert.doesNotMatch(message, /\n\s+at\s+\S+ \(/, 'error must not contain a stack trace');
}

// ---------------------------------------------------------------------------
// Spec loading / tool enumeration (no server needed)
// ---------------------------------------------------------------------------

test('loads a valid spec and enumerates three tools', async () => {
  const spec = await loadOpenApiSpec(SPEC_PATH);
  assert.equal(spec.operations.length, 3);
  const names = spec.operations.map((op) => op.operationId).sort();
  assert.deepEqual(names, ['createPet', 'getPetById', 'listPets']);

  // $refs were dereferenced: the POST body schema is inlined.
  const create = spec.operations.find((op) => op.operationId === 'createPet');
  assert.ok(create);
  assert.equal(create.idempotent, false);
  assert.deepEqual(create.security, [{ BearerAuth: [] }]);
  const bodySchema = create.requestBody?.content?.['application/json']?.schema;
  assert.ok(bodySchema?.properties?.name, 'body schema should be inlined after dereference');

  // Security schemes are exposed from components.securitySchemes.
  assert.equal(spec.securitySchemes.BearerAuth?.type, 'http');
  assert.equal(spec.securitySchemes.BearerAuth?.scheme, 'bearer');

  const registry = await OpenAPIToolRegistry.fromSpec(SPEC_PATH);
  const tools = registry.listTools();
  assert.equal(tools.length, 3);
  for (const tool of tools) {
    assert.equal(typeof tool.name, 'string');
    assert.equal(typeof tool.description, 'string');
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(typeof tool.execute, 'function');
  }
  const createTool = tools.find((t) => t.name === 'createPet');
  assert.ok(createTool);
  assert.deepEqual(createTool.inputSchema.required, ['name']);
  const getTool = tools.find((t) => t.name === 'getPetById');
  assert.ok(getTool);
  assert.deepEqual(getTool.inputSchema.required, ['id']);
  assert.equal(getTool.inputSchema.properties.id?.type, 'integer');
});

test('rejects a malformed spec (bad YAML) with a clean error, no stack', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'openapi-bad-yaml-'));
  const file = join(dir, 'bad.yaml');
  await writeFile(file, 'openapi: [unclosed\npaths: {');
  await assert.rejects(loadOpenApiSpec(file), (err: unknown) => {
    assert.ok(err instanceof OpenApiSpecError);
    assert.match(err.message, /Error parsing/);
    assertNoStack(err.message);
    return true;
  });
});

test('rejects a document that is not an OpenAPI spec with a clean error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'openapi-not-spec-'));
  const file = join(dir, 'not-spec.yaml');
  await writeFile(file, 'foo: bar\n');
  await assert.rejects(loadOpenApiSpec(file), (err: unknown) => {
    assert.ok(err instanceof OpenApiSpecError);
    assert.match(err.message, /not a valid API definition/i);
    assertNoStack(err.message);
    return true;
  });
});

test('rejects a schema-invalid spec (missing info.version) with a clean error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'openapi-bad-schema-'));
  const file = join(dir, 'bad-schema.yaml');
  await writeFile(file, "openapi: 3.0.3\ninfo: { title: T }\npaths: {}\n");
  await assert.rejects(loadOpenApiSpec(file), (err: unknown) => {
    assert.ok(err instanceof OpenApiSpecError);
    assert.match(err.message, /version/);
    assertNoStack(err.message);
    return true;
  });
});

test('unknown operation is a clean error, not a crash', async () => {
  const registry = await OpenAPIToolRegistry.fromSpec(SPEC_PATH, { baseUrl: BASE_URL });
  await assert.rejects(registry.callTool('noSuchOperation', {}), (err: unknown) => {
    assert.ok(err instanceof OpenApiCallError);
    assert.equal(err.code, 'usage');
    assert.match(err.message, /Unknown operation 'noSuchOperation'/);
    assert.match(err.message, /listPets/);
    assertNoStack(err.message);
    return true;
  });
});

test('connection refused is a clean error', async () => {
  const port = await getClosedPort();
  const spec = await loadOpenApiSpec(SPEC_PATH);
  const listOp = spec.operations.find((op) => op.operationId === 'listPets');
  assert.ok(listOp);
  await assert.rejects(
    executeOperation(listOp, spec.securitySchemes, spec.globalSecurity, {
      baseUrl: `http://127.0.0.1:${port}`,
      args: {},
      timeoutMs: 5000,
    }),
    (err: unknown) => {
      assert.ok(err instanceof OpenApiCallError);
      assert.equal(err.code, 'connection');
      assert.match(err.message, /connection refused/i);
      assertNoStack(err.message);
      return true;
    },
  );
});

test('timeout is a clean error (server that never responds)', async () => {
  const hanging: Server = createServer(() => {
    // Intentionally never respond.
  });
  await new Promise<void>((resolve) => hanging.listen(0, '127.0.0.1', resolve));
  const port = (hanging.address() as { port: number }).port;
  try {
    const spec = await loadOpenApiSpec(SPEC_PATH);
    const listOp = spec.operations.find((op) => op.operationId === 'listPets');
    assert.ok(listOp);
    await assert.rejects(
      executeOperation(listOp, spec.securitySchemes, spec.globalSecurity, {
        baseUrl: `http://127.0.0.1:${port}`,
        args: {},
        timeoutMs: 200,
      }),
      (err: unknown) => {
        assert.ok(err instanceof OpenApiCallError);
        assert.equal(err.code, 'timeout');
        assert.match(err.message, /timed out after 200 ms/);
        assertNoStack(err.message);
        return true;
      },
    );
  } finally {
    await new Promise<void>((resolve) => hanging.close(() => resolve()));
  }
});

test('bridges to the agent-loop Tool shape with declared idempotency', async () => {
  const { createDefaultRegistry } = await import('../src/agent/tools.js');
  const registry = await OpenAPIToolRegistry.fromSpec(SPEC_PATH);
  const agentTools = registry.toAgentTools();
  assert.equal(agentTools.length, 3);
  const byName = new Map(agentTools.map((t) => [t.name, t]));
  assert.equal(byName.get('listPets')?.idempotent, true);
  assert.equal(byName.get('getPetById')?.idempotent, true);
  assert.equal(byName.get('createPet')?.idempotent, false);
  // parameters is the tool inputSchema, so the loop can show it to a model.
  assert.deepEqual(
    (byName.get('createPet')?.parameters as { required?: string[] })?.required,
    ['name'],
  );
  const agentRegistry = createDefaultRegistry();
  registry.registerInto(agentRegistry);
  assert.ok(agentRegistry.get('listPets'));
  assert.ok(agentRegistry.get('createPet'));
  assert.equal(agentRegistry.list().length, 3 + 3); // 3 built-ins + 3 OpenAPI
});

test('commander `openapi list` prints the discovered tools', async () => {  const lines: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.join(' '));
  };
  try {
    const program = new Command();
    program.exitOverride();
    registerOpenApiCommands(program);
    await program.parseAsync(['node', 'test', 'openapi', 'list', '--spec', SPEC_PATH]);
  } finally {
    console.log = origLog;
  }
  const output = lines.join('\n');
  assert.match(output, /listPets \(GET \/pets\)/);
  assert.match(output, /getPetById \(GET \/pets\/\{id\}\)/);
  assert.match(output, /createPet \(POST \/pets\)/);
  assert.match(output, /3 tools from /);
});

// ---------------------------------------------------------------------------
// Live calls against the real example server (localhost only)
// ---------------------------------------------------------------------------

describe('against the real example server', () => {
  let child: ChildProcess;

  before(async () => {
    child = spawn('node', [SERVER_PATH], {
      env: { ...process.env, OPENAPI_EXAMPLE_PORT: String(TEST_PORT) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // Wait until the server answers (max 5 s).
    const deadline = Date.now() + 5000;
    for (;;) {
      try {
        const res = await fetch(`${BASE_URL}/pets`);
        if (res.ok) return;
      } catch {
        // Not up yet.
      }
      if (Date.now() > deadline) {
        throw new Error(`Example server did not start on port ${TEST_PORT} within 5 s.`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  });

  after(async () => {
    if (!child) return;
    child.kill('SIGTERM');
    try {
      await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 2000))]);
    } catch {
      child.kill('SIGKILL');
    }
  });

  test('GET list returns the seed pets', async () => {
    const registry = await OpenAPIToolRegistry.fromSpec(SPEC_PATH, { baseUrl: BASE_URL });
    const pets = (await registry.callTool('listPets', {})) as Array<{ name: string }>;
    assert.ok(Array.isArray(pets));
    assert.ok(pets.length >= 2);
    assert.ok(pets.some((p) => p.name === 'Fido'));
  });

  test('GET by id returns one pet', async () => {
    const registry = await OpenAPIToolRegistry.fromSpec(SPEC_PATH, { baseUrl: BASE_URL });
    const pet = (await registry.callTool('getPetById', { id: 1 })) as { name: string };
    assert.equal(pet.name, 'Fido');
  });

  test('POST create with a bearer token succeeds', async () => {
    const previous = process.env.OPENAPI_BEARER_TOKEN;
    process.env.OPENAPI_BEARER_TOKEN = 'test-token';
    try {
      const registry = await OpenAPIToolRegistry.fromSpec(SPEC_PATH, { baseUrl: BASE_URL });
      const pet = (await registry.callTool('createPet', {
        name: 'Rex',
        species: 'dog',
      })) as { id: number; name: string };
      assert.equal(typeof pet.id, 'number');
      assert.equal(pet.name, 'Rex');
    } finally {
      if (previous === undefined) delete process.env.OPENAPI_BEARER_TOKEN;
      else process.env.OPENAPI_BEARER_TOKEN = previous;
    }
  });

  test('GET by unknown id fails with a clean HTTP 404', async () => {
    const registry = await OpenAPIToolRegistry.fromSpec(SPEC_PATH, { baseUrl: BASE_URL });
    await assert.rejects(registry.callTool('getPetById', { id: 99999 }), (err: unknown) => {
      assert.ok(err instanceof OpenApiCallError);
      assert.equal(err.code, 'http');
      assert.equal(err.status, 404);
      assert.match(err.message, /HTTP 404/);
      assertNoStack(err.message);
      return true;
    });
  });

  test('POST create without a token fails with a clean 401', async () => {
    const previous = process.env.OPENAPI_BEARER_TOKEN;
    delete process.env.OPENAPI_BEARER_TOKEN;
    try {
      const registry = await OpenAPIToolRegistry.fromSpec(SPEC_PATH, { baseUrl: BASE_URL });
      await assert.rejects(registry.callTool('createPet', { name: 'Nope' }), (err: unknown) => {
        assert.ok(err instanceof OpenApiCallError);
        assert.equal(err.code, 'auth');
        assert.match(err.message, /OPENAPI_BEARER_TOKEN/);
        assertNoStack(err.message);
        return true;
      });
    } finally {
      if (previous !== undefined) process.env.OPENAPI_BEARER_TOKEN = previous;
    }
  });

  test('commander `openapi call` returns live JSON', async () => {
    const lines: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.join(' '));
    };
    try {
      const program = new Command();
      program.exitOverride();
      registerOpenApiCommands(program);
      await program.parseAsync([
        'node',
        'test',
        'openapi',
        'call',
        '--spec',
        SPEC_PATH,
        '--operation',
        'getPetById',
        '--params',
        '{"id": 2}',
        '--base-url',
        BASE_URL,
      ]);
    } finally {
      console.log = origLog;
    }
    const parsed = JSON.parse(lines.join('\n')) as { name: string };
    assert.equal(parsed.name, 'Whiskers');
  });
});
