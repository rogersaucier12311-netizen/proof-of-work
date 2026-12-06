/**
 * Hardened agent loop — the TypeScript port of the apex-core resilience
 * patterns in PATTERNS.md §1, adapted where TS is strictly better:
 *
 * - Retries use full-jitter exponential backoff:
 *   `delay = uniform(0, min(cap, base * 2**attempt))`, attempt 0-based.
 *   Defaults: base 1s, cap 30s, max 3 attempts. The delay is clamped to
 *   the remaining overall deadline. `sleep` and `random` are injectable
 *   so tests control time instead of sleeping.
 * - Timeouts: per-attempt (default 30s) and overall deadline (default
 *   120s). Each attempt gets `min(perAttempt, timeLeft)`. Unlike Python
 *   (which can only abandon a hung thread), TS cancels for real via
 *   AbortController — the signal is passed into the provider call.
 * - Idempotency is declared per tool, never guessed. A non-idempotent
 *   tool runs at most once per run (same name + arguments); a repeat
 *   request returns the first outcome without re-executing.
 * - Terminal outcomes (PATTERNS.md §1 G1 taxonomy): `success`,
 *   `hard_error`, `budget_exhausted`, `gave_up`, `looped` — plus
 *   `cancelled` for SIGINT/abort, which is NOT mapped to `hard_error`
 *   (a cancellation is not a candidate failure). `wrong` is NEVER
 *   assigned by the runner — only a checker or a human may do that.
 * - Outcome mapping: a non-retryable provider error -> `hard_error`;
 *   retryable failures with the retry budget spent -> `gave_up`;
 *   the overall deadline hit -> `budget_exhausted`; the turn cap hit
 *   while the model keeps calling tools -> `looped`.
 * - Tool errors are recoverable: the failure is handed back to the
 *   model as a tool result and the run continues; it never crashes
 *   the run. A failed non-idempotent tool is still attempted once.
 * - Caps: `maxTokens` is passed to the provider; the final output is
 *   truncated at `maxOutputChars` (default 4000) with `truncated: true`.
 * - Every attempt, retry, tool call and outcome is a structured JSON
 *   log event on stderr (see ./logger.ts).
 */
import { ProviderError, messageOf, type ChatMessage, type Provider } from '../providers/types.js';
import { JsonLogger } from './logger.js';
import type { ToolRegistry } from './tools.js';

export type TerminalOutcome =
  | 'success'
  | 'hard_error'
  | 'budget_exhausted'
  | 'gave_up'
  | 'looped'
  | 'cancelled';

export interface AgentConfig {
  provider: Provider;
  model: string;
  tools?: ToolRegistry;
  /** Token cap passed through to the provider call. */
  maxTokens?: number;
  /** Output character cap for the final answer (default 4000). */
  maxOutputChars?: number;
  /** Per-attempt timeout in ms (default 30000). */
  perAttemptTimeoutMs?: number;
  /** Overall run deadline in ms (default 120000). */
  overallDeadlineMs?: number;
  /** Max provider-call totalAttempts per turn (default 3). */
  maxAttempts?: number;
  /** Backoff base in ms (default 1000). */
  backoffBaseMs?: number;
  /** Backoff cap in ms (default 30000). */
  backoffCapMs?: number;
  /** Max tool-calling turns before the run is `looped` (default 10). */
  maxTurns?: number;
  /** External cancellation (SIGINT in the CLI). */
  signal?: AbortSignal;
  /** Injectable sleep (tests use an instant one). Abortable via signal. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Injectable uniform(0, 1) source for backoff jitter (tests seed it). */
  random?: () => number;
  logger?: JsonLogger;
}

export interface AgentResult {
  outcome: TerminalOutcome;
  /** Final answer (truncated at maxOutputChars when `truncated`). */
  output: string;
  /** Provider call totalAttempts used across all turns. */
  attempts: number;
  /** Tool-calling turns used. */
  turns: number;
  /** Tool executions actually performed (replays excluded). */
  toolCalls: number;
  /** Human-readable reason for a non-success outcome. */
  error?: string;
  /** True when `output` was cut at maxOutputChars. */
  truncated?: boolean;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * A signal for one attempt: fires at `timeoutMs` or when `parent` aborts.
 * Returns the signal plus a `cancel` that clears the timer (call it in a
 * finally — a leaked timer keeps the process alive for no reason).
 */
function attemptSignal(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController();
  if (parent?.aborted) {
    controller.abort(parent.reason);
    return { signal: controller.signal, cancel: () => undefined };
  }
  const timer = setTimeout(
    () => controller.abort(new DOMException('Attempt timed out', 'TimeoutError')),
    timeoutMs,
  );
  const onParentAbort = (): void => {
    clearTimeout(timer);
    controller.abort(parent?.reason);
  };
  parent?.addEventListener('abort', onParentAbort, { once: true });
  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}

/** Retryable unless the provider says otherwise. Timeouts are retryable. */
function isRetryable(error: unknown): boolean {
  if (error instanceof ProviderError) return error.retryable;
  if (error instanceof DOMException) {
    return error.name === 'TimeoutError' || error.name === 'AbortError';
  }
  if (error && typeof error === 'object' && 'name' in error) {
    const name = String((error as { name: unknown }).name ?? '');
    if (name === 'TimeoutError' || name === 'AbortError') return true;
  }
  // Unknown provider failures are treated as transient (network-style).
  return true;
}

interface NonIdempotentOutcome {
  ok: boolean;
  value?: unknown;
  error?: string;
}

export async function runAgent(prompt: string, config: AgentConfig): Promise<AgentResult> {
  const logger = config.logger ?? new JsonLogger('agent');
  const perAttemptMs = config.perAttemptTimeoutMs ?? 30_000;
  const deadlineMs = config.overallDeadlineMs ?? 120_000;
  const maxAttempts = config.maxAttempts ?? 3;
  const backoffBaseMs = config.backoffBaseMs ?? 1_000;
  const backoffCapMs = config.backoffCapMs ?? 30_000;
  const maxOutputChars = config.maxOutputChars ?? 4000;
  const maxTurns = config.maxTurns ?? 10;
  const sleep = config.sleep ?? defaultSleep;
  const random = config.random ?? Math.random;
  const tools = config.tools;

  const startedAt = Date.now();
  const deadlineAt = startedAt + deadlineMs;
  const timeLeft = (): number => deadlineAt - Date.now();
  const isCancelled = (): boolean => config.signal?.aborted ?? false;

  const messages: ChatMessage[] = [{ role: 'user', content: prompt }];
  // Non-idempotent tool outcomes, keyed by name + canonical arguments.
  const nonIdempotentDone = new Map<string, NonIdempotentOutcome>();

  let totalAttempts = 0;
  let turns = 0;
  let toolExecutions = 0;
  let lastError: string | undefined;

  const cancelled = (): AgentResult => ({
    outcome: 'cancelled',
    output: '',
    attempts: totalAttempts,
    turns,
    toolCalls: toolExecutions,
    error: 'cancelled',
  });

  logger.info('agent.started', {
    provider: config.provider.name,
    model: config.model,
    max_attempts: maxAttempts,
    per_attempt_timeout_ms: perAttemptMs,
    overall_deadline_ms: deadlineMs,
    max_turns: maxTurns,
  });

  while (true) {
    if (isCancelled()) {
      logger.info('agent.cancelled', { attempts: totalAttempts, turns });
      return cancelled();
    }
    if (timeLeft() <= 0) {
      logger.warning('agent.budget_exhausted', { attempts: totalAttempts, turns });
      return {
        outcome: 'budget_exhausted',
        output: '',
        attempts: totalAttempts,
        turns,
        toolCalls: toolExecutions,
        error: 'overall deadline exceeded',
      };
    }
    if (turns >= maxTurns) {
      logger.warning('agent.looped', { attempts: totalAttempts, turns, max_turns: maxTurns });
      return {
        outcome: 'looped',
        output: '',
        attempts: totalAttempts,
        turns,
        toolCalls: toolExecutions,
        error: `model kept calling tools for ${maxTurns} turns`,
      };
    }

    // --- Provider call, with retries -------------------------------------
    let result: Awaited<ReturnType<Provider['chat']>> | undefined;
    let turnAttempts = 0;
    while (turnAttempts < maxAttempts) {
      if (isCancelled()) {
        logger.info('agent.cancelled', { attempts: totalAttempts, turns });
        return cancelled();
      }
      const remaining = timeLeft();
      if (remaining <= 0) {
        logger.warning('agent.budget_exhausted', { attempts: totalAttempts, turns });
        return {
          outcome: 'budget_exhausted',
          output: '',
          attempts: totalAttempts,
          turns,
          toolCalls: toolExecutions,
          error: 'overall deadline exceeded',
        };
      }
      const timeoutMs = Math.min(perAttemptMs, remaining);
      turnAttempts += 1;
      totalAttempts += 1;
      const { signal, cancel } = attemptSignal(config.signal, timeoutMs);
      try {
        logger.info('provider.call.started', {
          attempt: totalAttempts,
          model: config.model,
          timeout_ms: timeoutMs,
        });
        result = await config.provider.chat({
          model: config.model,
          messages,
          maxTokens: config.maxTokens,
          tools: tools?.list().map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
          signal,
        });
        cancel();
        logger.info('provider.call.succeeded', { attempt: totalAttempts });
        break;
      } catch (err) {
        cancel();
        if (isCancelled()) {
          logger.info('agent.cancelled', { attempts: totalAttempts, turns });
          return cancelled();
        }
        lastError = messageOf(err);
        const retryable = isRetryable(err);
        logger.warning('provider.call.failed', {
          attempt: totalAttempts,
          error: lastError,
          retryable,
        });
        if (timeLeft() <= 0) {
          logger.warning('agent.budget_exhausted', { attempts: totalAttempts, turns });
          return {
            outcome: 'budget_exhausted',
            output: '',
            attempts: totalAttempts,
            turns,
            toolCalls: toolExecutions,
            error: 'overall deadline exceeded',
          };
        }
        if (!retryable) {
          logger.error('agent.hard_error', { attempts: totalAttempts, turns, error: lastError });
          return {
            outcome: 'hard_error',
            output: '',
            attempts: totalAttempts,
            turns,
            toolCalls: toolExecutions,
            error: lastError,
          };
        }
        if (turnAttempts >= maxAttempts) {
          logger.warning('agent.gave_up', { attempts: totalAttempts, turns, error: lastError });
          return {
            outcome: 'gave_up',
            output: '',
            attempts: totalAttempts,
            turns,
            toolCalls: toolExecutions,
            error: lastError,
          };
        }
        // Full-jitter exponential backoff, clamped to the deadline.
        const delay = random() * Math.min(backoffCapMs, backoffBaseMs * 2 ** (totalAttempts - 1));
        const clamped = Math.min(delay, Math.max(0, timeLeft()));
        logger.info('agent.retry.backoff', {
          attempt: totalAttempts,
          backoff_ms: Math.round(clamped),
        });
        if (clamped <= 0) {
          logger.warning('agent.budget_exhausted', { attempts: totalAttempts, turns });
          return {
            outcome: 'budget_exhausted',
            output: '',
            attempts: totalAttempts,
            turns,
            toolCalls: toolExecutions,
            error: 'overall deadline exceeded',
          };
        }
        try {
          await sleep(clamped, config.signal);
        } catch {
          logger.info('agent.cancelled', { attempts: totalAttempts, turns });
          return cancelled();
        }
      }
    }
    if (!result) {
      // Unreachable in practice (the retry loop returns on exhaustion),
      // kept as a guard so a provider failure can never spin forever.
      return {
        outcome: 'gave_up',
        output: '',
        attempts: totalAttempts,
        turns,
        toolCalls: toolExecutions,
        error: lastError ?? 'provider call failed',
      };
    }

    // --- Tool calls, or a final answer ------------------------------------
    turns += 1;
    const toolCalls = result.toolCalls ?? [];
    if (toolCalls.length === 0) {
      let output = result.content ?? '';
      let truncated = false;
      if (output.length > maxOutputChars) {
        output = output.slice(0, maxOutputChars);
        truncated = true;
      }
      logger.info('agent.succeeded', {
        attempts: totalAttempts,
        turns,
        tool_calls: toolExecutions,
        truncated,
      });
      return {
        outcome: 'success',
        output,
        attempts: totalAttempts,
        turns,
        toolCalls: toolExecutions,
        ...(truncated ? { truncated: true } : {}),
      };
    }

    const toolResults: Array<Record<string, unknown>> = [];
    for (const call of toolCalls) {
      const tool = tools?.get(call.name);
      if (!tool) {
        logger.warning('tool.unknown', { tool: call.name });
        toolResults.push({ name: call.name, error: `unknown tool: ${call.name}` });
        continue;
      }
      const key = `${call.name}:${JSON.stringify(call.arguments)}`;
      if (!tool.idempotent && nonIdempotentDone.has(key)) {
        // Attempted once already: replay the first outcome, never re-run.
        const first = nonIdempotentDone.get(key) as NonIdempotentOutcome;
        logger.info('tool.replayed', { tool: call.name });
        toolResults.push({
          name: call.name,
          ...(first.ok ? { result: first.value } : { error: first.error }),
          replayed: true,
        });
        continue;
      }
      try {
        const toolBudgetMs = Math.max(1, Math.min(perAttemptMs, deadlineMs - (Date.now() - startedAt)));
        const timeoutSig = AbortSignal.timeout(toolBudgetMs);
        const toolSignal = config.signal
          ? AbortSignal.any([config.signal, timeoutSig])
          : timeoutSig;
        const value = await tool.execute(call.arguments, { signal: toolSignal });
        toolExecutions += 1;
        if (!tool.idempotent) {
          nonIdempotentDone.set(key, { ok: true, value });
        }
        logger.info('tool.succeeded', { tool: call.name });
        toolResults.push({ name: call.name, result: value });
      } catch (err) {
        // Recoverable: surface the failure to the model, never crash.
        toolExecutions += 1;
        const toolError = messageOf(err);
        if (!tool.idempotent) {
          // Attempted once — a later repeat gets this failure, not a retry.
          nonIdempotentDone.set(key, { ok: false, error: toolError });
        }
        logger.warning('tool.failed', { tool: call.name, error: toolError });
        toolResults.push({ name: call.name, error: toolError });
      }
    }

    messages.push({
      role: 'assistant',
      content: result.content ?? '',
      name: 'agent',
    });
    messages.push({
      role: 'tool',
      content: JSON.stringify(toolResults),
    });
  }
}
