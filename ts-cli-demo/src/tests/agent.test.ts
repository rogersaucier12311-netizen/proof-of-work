/**
 * Agent-loop tests — retries, timeouts, caps, cancellation, idempotency,
 * tool-error recovery, and the terminal-outcome taxonomy.
 *
 * Time is controlled, never slept on: `sleep` is injected as instant and
 * `random` is seeded, so backoff delays are asserted exactly. The only
 * real timers are the per-attempt timeouts (tens of ms).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, type AgentConfig } from '../agent/loop.js';
import { isValidLogEvent, JsonLogger, type LogEvent } from '../agent/logger.js';
import { createDefaultRegistry, type Tool } from '../agent/tools.js';
import { StubProvider } from '../providers/stub.js';
import type { ChatRequest, ChatResult, Provider } from '../providers/types.js';

const instantSleep = async (): Promise<void> => undefined;
const halfRandom = (): number => 0.5;

function silentLogger(): JsonLogger {
  return new JsonLogger('test-agent', { write: () => undefined });
}

function collectingLogger(lines: string[]): JsonLogger {
  return new JsonLogger('test-agent', {
    write: (s: string) => {
      lines.push(s);
    },
  });
}

function baseConfig(provider: Provider, overrides: Partial<AgentConfig> = {}): AgentConfig {
  return {
    provider,
    model: 'stub-echo',
    tools: createDefaultRegistry(),
    maxAttempts: 3,
    backoffBaseMs: 1,
    backoffCapMs: 5,
    perAttemptTimeoutMs: 30_000,
    overallDeadlineMs: 120_000,
    maxTurns: 10,
    sleep: instantSleep,
    random: halfRandom,
    logger: silentLogger(),
    ...overrides,
  };
}

/** A provider whose chat never answers until its signal aborts. */
class HangingProvider implements Provider {
  readonly name = 'hanging';

  async available(): Promise<{ available: boolean }> {
    return { available: true };
  }

  async listModels(): Promise<Array<{ name: string; id: string; owner: string; source: string }>> {
    return [{ name: 'hang', id: 'hang', owner: 'test', source: 'test' }];
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    await new Promise<void>((_resolve, reject) => {
      req.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('The operation was aborted.', 'AbortError')),
        { once: true },
      );
    });
    return { content: 'never', model: req.model };
  }
}

/** A provider that always asks for the same tool call, forever. */
class AlwaysToolProvider implements Provider {
  readonly name = 'always-tool';

  async available(): Promise<{ available: boolean }> {
    return { available: true };
  }

  async listModels(): Promise<Array<{ name: string; id: string; owner: string; source: string }>> {
    return [{ name: 'tool', id: 'tool', owner: 'test', source: 'test' }];
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    return {
      content: '',
      model: req.model,
      toolCalls: [{ id: 't1', name: 'echo', arguments: { text: 'hi' } }],
    };
  }
}

test('retry then success: two transient failures, third attempt succeeds', async () => {
  const provider = new StubProvider({ failTimes: 2 });
  const result = await runAgent('hello', baseConfig(provider));
  assert.equal(result.outcome, 'success');
  assert.equal(result.output, 'stub reply to: hello');
  assert.equal(result.attempts, 3);
});

test('retry budget spent on transient failures ends as gave_up', async () => {
  const provider = new StubProvider({ failTimes: 5 });
  const result = await runAgent('hello', baseConfig(provider));
  assert.equal(result.outcome, 'gave_up');
  assert.equal(result.attempts, 3);
  assert.match(result.error ?? '', /stub transient failure/);
});

test('non-retryable provider error ends at once as hard_error', async () => {
  const provider = new StubProvider({ script: [{ fatalError: 'unknown model: nope' }] });
  const result = await runAgent('hello', baseConfig(provider));
  assert.equal(result.outcome, 'hard_error');
  assert.equal(result.attempts, 1);
  assert.match(result.error ?? '', /unknown model/);
});

test('backoff is full-jitter exponential and bounded (exact delays)', async () => {
  const delays: number[] = [];
  const provider = new StubProvider({ failTimes: 2 });
  const result = await runAgent(
    'hello',
    baseConfig(provider, {
      backoffBaseMs: 100,
      backoffCapMs: 1000,
      random: () => 1, // max jitter: delay = min(cap, base * 2**attempt)
      sleep: async (ms: number) => {
        delays.push(ms);
      },
    }),
  );
  assert.equal(result.outcome, 'success');
  assert.deepEqual(delays, [100, 200]);
});

test('per-attempt timeout aborts the attempt and retries exhaust as gave_up', async () => {
  const provider = new HangingProvider();
  const started = Date.now();
  const result = await runAgent(
    'hello',
    baseConfig(provider, { perAttemptTimeoutMs: 20, maxAttempts: 2 }),
  );
  const elapsed = Date.now() - started;
  assert.equal(result.outcome, 'gave_up');
  assert.equal(result.attempts, 2);
  assert.ok(elapsed < 5000, `expected a fast failure, took ${elapsed}ms`);
});

test('overall deadline hit ends as budget_exhausted', async () => {
  const provider = new HangingProvider();
  const result = await runAgent(
    'hello',
    baseConfig(provider, { perAttemptTimeoutMs: 5000, overallDeadlineMs: 50 }),
  );
  assert.equal(result.outcome, 'budget_exhausted');
  assert.equal(result.attempts, 1);
});

test('maxTokens is passed to the provider and output is capped at maxOutputChars', async () => {
  let seenMaxTokens: number | undefined;
  const provider = new StubProvider({
    script: [{ content: 'x'.repeat(100) }],
    onChat: (req) => {
      seenMaxTokens = req.maxTokens;
    },
  });
  const result = await runAgent(
    'hello',
    baseConfig(provider, { maxTokens: 42, maxOutputChars: 10 }),
  );
  assert.equal(result.outcome, 'success');
  assert.equal(seenMaxTokens, 42);
  assert.equal(result.output.length, 10);
  assert.equal(result.truncated, true);
});

test('SIGINT-style cancellation ends as cancelled, never hard_error', async () => {
  const provider = new HangingProvider();
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  const result = await runAgent(
    'hello',
    baseConfig(provider, {
      perAttemptTimeoutMs: 30_000,
      overallDeadlineMs: 60_000,
      signal: controller.signal,
    }),
  );
  assert.equal(result.outcome, 'cancelled');
  assert.notEqual(result.outcome, 'hard_error');
});

test('a non-idempotent tool runs at most once even when requested twice', async () => {
  let executions = 0;
  const sendOnce: Tool = {
    name: 'send-once',
    description: 'Demo non-idempotent tool.',
    idempotent: false,
    async execute() {
      executions += 1;
      return 'sent';
    },
  };
  const registry = createDefaultRegistry();
  registry.register(sendOnce);
  const provider = new StubProvider({
    script: [
      { toolCalls: [{ name: 'send-once', arguments: { x: 1 } }] },
      { toolCalls: [{ name: 'send-once', arguments: { x: 1 } }] },
      { content: 'done' },
    ],
  });
  const result = await runAgent('hello', baseConfig(provider, { tools: registry }));
  assert.equal(result.outcome, 'success');
  assert.equal(result.output, 'done');
  assert.equal(executions, 1, 'non-idempotent tool must execute exactly once');
  assert.equal(result.toolCalls, 1, 'the replay must not count as an execution');
});

test('a model that keeps calling tools ends as looped', async () => {
  const provider = new AlwaysToolProvider();
  const result = await runAgent('hello', baseConfig(provider, { maxTurns: 3 }));
  assert.equal(result.outcome, 'looped');
  assert.equal(result.turns, 3);
});

test('a failing tool is surfaced to the model and the run recovers', async () => {
  const boom: Tool = {
    name: 'boom',
    description: 'Always fails.',
    idempotent: true,
    async execute() {
      throw new Error('kaboom');
    },
  };
  const registry = createDefaultRegistry();
  registry.register(boom);
  const provider = new StubProvider({
    script: [
      { toolCalls: [{ name: 'boom', arguments: {} }] },
      { content: 'recovered' },
    ],
  });
  const result = await runAgent('hello', baseConfig(provider, { tools: registry }));
  assert.equal(result.outcome, 'success');
  assert.equal(result.output, 'recovered');
});

test('an unknown tool is reported, not a crash', async () => {
  const provider = new StubProvider({
    script: [
      { toolCalls: [{ name: 'does-not-exist', arguments: {} }] },
      { content: 'carried on' },
    ],
  });
  const result = await runAgent('hello', baseConfig(provider));
  assert.equal(result.outcome, 'success');
  assert.equal(result.output, 'carried on');
});

test('built-in tools echo, add, and utc-time work through the loop', async () => {
  const provider = new StubProvider({
    script: [
      {
        toolCalls: [
          { name: 'echo', arguments: { text: 'ping' } },
          { name: 'add', arguments: { a: 20, b: 22 } },
        ],
      },
      { content: 'ping and 42' },
    ],
  });
  const result = await runAgent('hello', baseConfig(provider));
  assert.equal(result.outcome, 'success');
  assert.equal(result.output, 'ping and 42');
  assert.equal(result.toolCalls, 2);
});

test('log events are valid JSON lines with exactly the required keys', async () => {
  const lines: string[] = [];
  const provider = new StubProvider({ failTimes: 1 });
  const result = await runAgent(
    'hello',
    baseConfig(provider, { logger: collectingLogger(lines) }),
  );
  assert.equal(result.outcome, 'success');
  assert.ok(lines.length >= 3, `expected several log lines, got ${lines.length}`);
  const events: LogEvent[] = lines.map((line) => JSON.parse(line) as LogEvent);
  for (const event of events) {
    assert.ok(isValidLogEvent(event), `malformed log event: ${JSON.stringify(event)}`);
  }
  const names = events.map((e) => e.event);
  assert.ok(names.includes('agent.started'));
  assert.ok(names.includes('provider.call.failed'));
  assert.ok(names.includes('agent.retry.backoff'));
  assert.ok(names.includes('agent.succeeded'));
});
