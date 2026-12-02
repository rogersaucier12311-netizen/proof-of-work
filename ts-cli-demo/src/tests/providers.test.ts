/**
 * Provider tests — stub, Ollama, OpenAI-compatible, and the model-list cache.
 *
 * No network except localhost: the network providers are exercised against
 * tiny in-process HTTP servers. Ollama-not-running is exercised against
 * 127.0.0.1:1 (nothing listens there, so the connection is refused fast).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StubProvider } from '../providers/stub.js';
import { OllamaProvider } from '../providers/ollama.js';
import {
  OpenAiCompatibleProvider,
  OPENAI_API_KEY_ENV,
} from '../providers/openai-compatible.js';
import { CACHE_TTL_MS, cacheFile, readCache, writeCache } from '../providers/cache.js';
import { ProviderError } from '../providers/types.js';
import type { ModelInfo } from '../providers/types.js';

function setEnv(name: string, value: string | undefined): () => void {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  return () => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  };
}

async function tempCacheDir(t: { after: (fn: () => Promise<void> | void) => void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ts-cli-demo-cache-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function serve(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('could not bind test server');
      resolve({ server, port: address.port });
    });
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

test('stub listModels returns deterministic models with the required fields', async () => {
  const provider = new StubProvider();
  const models = await provider.listModels();
  assert.ok(models.length >= 1);
  for (const model of models) {
    assert.equal(typeof model.name, 'string');
    assert.equal(typeof model.id, 'string');
    assert.equal(typeof model.owner, 'string');
    assert.equal(model.source, 'stub');
  }
  assert.deepEqual(await provider.listModels(), models, 'stub list is stable');
});

test('stub chat echoes the last user message with no network', async () => {
  const provider = new StubProvider();
  const result = await provider.chat({
    model: 'stub-echo',
    messages: [{ role: 'user', content: 'hello there' }],
  });
  assert.equal(result.content, 'stub reply to: hello there');
  assert.equal(result.model, 'stub-echo');
  assert.equal(result.toolCalls, undefined);
});

test('stub scripted replies can request tool calls', async () => {
  const provider = new StubProvider({
    script: [
      {
        content: 'adding for you',
        toolCalls: [{ name: 'add', arguments: { a: 2, b: 3 } }],
      },
      { content: 'done' },
    ],
  });
  const first = await provider.chat({ model: 'stub-echo', messages: [{ role: 'user', content: 'add' }] });
  assert.equal(first.toolCalls?.length, 1);
  assert.equal(first.toolCalls?.[0].name, 'add');
  assert.deepEqual(first.toolCalls?.[0].arguments, { a: 2, b: 3 });
  const second = await provider.chat({ model: 'stub-echo', messages: [{ role: 'user', content: 'add' }] });
  assert.equal(second.content, 'done');
});

test('ollama listModels against a refused connection gives the friendly message', async (t) => {
  const restore = setEnv('TS_CLI_DEMO_CACHE_DIR', await tempCacheDir(t));
  try {
    // Port 59999: a valid port nothing listens on, so the connection is
    // refused. (Port 1 does not work for this: undici rejects it outright
    // as a "bad port" before any connection attempt.)
    const provider = new OllamaProvider('http://127.0.0.1:59999');
    await assert.rejects(
      () => provider.listModels({ noCache: true }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Ollama is not running/);
        assert.match(err.message, /ollama serve/);
        assert.doesNotMatch(err.message, /ECONNREFUSED/);
        return true;
      },
    );
    const avail = await provider.available();
    assert.equal(avail.available, false);
    assert.match(avail.reason ?? '', /Ollama is not running/);
  } finally {
    restore();
  }
});

test('ollama listModels parses /api/tags and honours the 1h cache', async (t) => {
  const restoreCache = setEnv('TS_CLI_DEMO_CACHE_DIR', await tempCacheDir(t));
  let hits = 0;
  const { server, port } = await serve((_req, res) => {
    hits += 1;
    json(res, 200, {
      models: [
        { name: 'llama3.2', model: 'llama3.2', size: 1 },
        { name: 'gemma4', model: 'gemma4', size: 2 },
      ],
    });
  });
  t.after(() => {
    server.close();
  });
  try {
    const provider = new OllamaProvider(`http://127.0.0.1:${port}`);
    const first = await provider.listModels();
    assert.deepEqual(
      first.map((m) => m.name),
      ['llama3.2', 'gemma4'],
    );
    assert.equal(first[0].owner, 'ollama');
    assert.equal(first[0].source, 'ollama');
    assert.equal(hits, 1);
    // Second call is a cache hit: no extra HTTP request.
    await provider.listModels();
    assert.equal(hits, 1);
    // --no-cache bypasses the cache.
    await provider.listModels({ noCache: true });
    assert.equal(hits, 2);
  } finally {
    restoreCache();
  }
});

test('ollama listModels falls back to /v1/models when /api/tags fails', async (t) => {
  const restoreCache = setEnv('TS_CLI_DEMO_CACHE_DIR', await tempCacheDir(t));
  const { server, port } = await serve((req, res) => {
    if (req.url === '/api/tags') {
      json(res, 404, { error: 'not here' });
      return;
    }
    json(res, 200, {
      object: 'list',
      data: [{ id: 'llama3.2', object: 'model', owned_by: 'library' }],
    });
  });
  t.after(() => {
    server.close();
  });
  try {
    const provider = new OllamaProvider(`http://127.0.0.1:${port}`);
    const models = await provider.listModels({ noCache: true });
    assert.deepEqual(models, [
      { name: 'llama3.2', id: 'llama3.2', owner: 'library', source: 'ollama' },
    ]);
  } finally {
    restoreCache();
  }
});

test('openai-compatible without a key is unavailable and names the env var', async () => {
  const restoreKey = setEnv(OPENAI_API_KEY_ENV, undefined);
  try {
    const provider = new OpenAiCompatibleProvider('https://api.openai.com', undefined);
    const avail = await provider.available();
    assert.equal(avail.available, false);
    assert.match(avail.reason ?? '', /OPENAI_API_KEY/);
    await assert.rejects(
      () => provider.listModels({ noCache: true }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.retryable, false);
        assert.match(err.message, /OPENAI_API_KEY/);
        return true;
      },
    );
  } finally {
    restoreKey();
  }
});

test('openai-compatible listModels sends the Bearer key and parses the list', async (t) => {
  const restoreCache = setEnv('TS_CLI_DEMO_CACHE_DIR', await tempCacheDir(t));
  let seenAuth: string | undefined;
  const { server, port } = await serve((req, res) => {
    seenAuth = req.headers.authorization;
    json(res, 200, {
      object: 'list',
      data: [
        { id: 'gpt-4o', object: 'model', owned_by: 'system' },
        { id: 'gpt-4o-mini', object: 'model', owned_by: 'system' },
      ],
    });
  });
  t.after(() => {
    server.close();
  });
  try {
    const provider = new OpenAiCompatibleProvider(`http://127.0.0.1:${port}`, 'test-key-123');
    const models = await provider.listModels({ noCache: true });
    assert.equal(seenAuth, 'Bearer test-key-123');
    assert.deepEqual(models, [
      { name: 'gpt-4o', id: 'gpt-4o', owner: 'system', source: 'openai-compatible' },
      { name: 'gpt-4o-mini', id: 'gpt-4o-mini', owner: 'system', source: 'openai-compatible' },
    ]);
  } finally {
    restoreCache();
  }
});

test('openai-compatible 401 is a non-retryable error naming the key', async (t) => {
  const restoreCache = setEnv('TS_CLI_DEMO_CACHE_DIR', await tempCacheDir(t));
  const { server, port } = await serve((_req, res) => {
    json(res, 401, { error: { message: 'bad key', type: 'invalid_request_error' } });
  });
  t.after(() => {
    server.close();
  });
  try {
    const provider = new OpenAiCompatibleProvider(`http://127.0.0.1:${port}`, 'bad-key');
    await assert.rejects(
      () => provider.listModels({ noCache: true }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.retryable, false);
        assert.match(err.message, /401/);
        assert.match(err.message, /OPENAI_API_KEY/);
        assert.doesNotMatch(err.message, /bad-key/);
        return true;
      },
    );
  } finally {
    restoreCache();
  }
});

test('cache write/read round-trip, stale entries, and missing files', async (t) => {
  const dir = await tempCacheDir(t);
  const restoreCache = setEnv('TS_CLI_DEMO_CACHE_DIR', dir);
  try {
    assert.equal(await readCache('stub'), null, 'missing file is a miss');
    const models: ModelInfo[] = [
      { name: 'a', id: 'a', owner: 'o', source: 'stub' },
    ];
    await writeCache('stub', models);
    assert.deepEqual(await readCache('stub'), models);
    // Stale: timestamp older than the TTL.
    await writeFile(
      cacheFile('stub'),
      JSON.stringify({ timestamp: Date.now() - CACHE_TTL_MS - 1000, models }),
      'utf8',
    );
    assert.equal(await readCache('stub'), null, 'stale entry is a miss');
    // Corrupt file is a miss, never an error.
    await writeFile(cacheFile('stub'), 'not json{', 'utf8');
    assert.equal(await readCache('stub'), null);
    // The raw file really is what we wrote (sanity on the format).
    await writeCache('stub', models);
    const raw = JSON.parse(await readFile(cacheFile('stub'), 'utf8')) as {
      timestamp: number;
      models: ModelInfo[];
    };
    assert.equal(typeof raw.timestamp, 'number');
    assert.deepEqual(raw.models, models);
  } finally {
    restoreCache();
  }
});
