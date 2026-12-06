/**
 * Shared provider types for ts-cli-demo.
 *
 * A Provider is the single seam every model source plugs into: local Ollama,
 * any OpenAI-compatible HTTP API, and the deterministic in-process stub used
 * by tests and the smoke test. Providers never log secrets and never throw
 * raw connection errors at the user — see ProviderError / the friendly
 * messages in each provider module.
 */

export interface ModelInfo {
  /** Display name, e.g. `llama3.2` or `gpt-4o`. */
  name: string;
  /** Stable identifier for the model (often the same as `name`). */
  id: string;
  /** Who owns/published the model, e.g. `system` (OpenAI) or `ollama`. */
  owner: string;
  /** Which provider listed it: `ollama` | `openai-compatible` | `stub`. */
  source: string;
}

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  role: ChatRole;
  content: string;
  /** Tool name, for `tool`-role messages. */
  name?: string;
  /** Tool-call id this message answers, for `tool`-role messages. */
  toolCallId?: string;
  /** Tool calls requested by an `assistant`-role message. */
  toolCalls?: ToolCallRequest[];
}

/** A single tool call requested by the model. */
export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** A tool definition offered to the model (JSON Schema parameters). */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  /** Provider-level token cap for the reply (best effort; stub records it). */
  maxTokens?: number;
  /** Tools the model may call. */
  tools?: ToolDefinition[];
  /** AbortSignal for per-attempt timeout / SIGINT cancellation. */
  signal?: AbortSignal;
}

export interface ChatResult {
  content: string;
  model: string;
  /** Present when the model asked to call one or more tools. */
  toolCalls?: ToolCallRequest[];
}

export interface Availability {
  available: boolean;
  /** Human-readable reason when `available` is false. Never contains a key. */
  reason?: string;
}

export interface ListModelsOptions {
  /** Skip the on-disk cache and fetch fresh (the `--no-cache` flag). */
  noCache?: boolean;
}

export interface Provider {
  readonly name: string;
  /** Cheap availability probe. Must not throw; returns a reason instead. */
  available(): Promise<Availability>;
  listModels(options?: ListModelsOptions): Promise<ModelInfo[]>;
  chat(request: ChatRequest): Promise<ChatResult>;
}

/**
 * Error raised by a provider. `retryable` decides the agent loop's fate:
 * retryable failures may be retried (up to maxAttempts) and end as
 * `gave_up`; non-retryable failures (bad key, unknown model) end at once
 * as `hard_error`. Never carries a secret in the message.
 */
export class ProviderError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable = true) {
    super(message);
    this.name = 'ProviderError';
    this.retryable = retryable;
  }
}

/** The provider cannot be used at all (e.g. a required env var is unset). */
export class ProviderUnavailableError extends ProviderError {
  constructor(message: string) {
    super(message, false);
    this.name = 'ProviderUnavailableError';
  }
}

/** One-line message for any thrown value; never includes a secret. */
export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
