/**
 * Stub provider — a built-in deterministic fake, no network at all.
 *
 * Used by tests and the smoke test so the CLI works end-to-end with no
 * Ollama server and no API key. `chat()` echoes the last user message by
 * default; a scripted sequence of replies (plain text, tool calls, or
 * injected failures) drives the agent-loop tests deterministically.
 */
import {
  ProviderError,
  type Availability,
  type ChatRequest,
  type ChatResult,
  type ModelInfo,
  type Provider,
  type ToolCallRequest,
} from './types.js';

export const DEFAULT_STUB_MODELS: ModelInfo[] = [
  { name: 'stub-echo', id: 'stub-echo', owner: 'ts-cli-demo', source: 'stub' },
  { name: 'stub-math', id: 'stub-math', owner: 'ts-cli-demo', source: 'stub' },
];

/** One scripted reply for `chat()`. Steps are consumed in order. */
export interface StubScriptStep {
  /** Plain-text reply content. */
  content?: string;
  /** Tool calls the model "requests" with this reply. */
  toolCalls?: Array<{ name: string; arguments?: Record<string, unknown> }>;
  /** Throw a retryable ProviderError with this message instead of replying. */
  error?: string;
  /** Throw a NON-retryable ProviderError with this message instead. */
  fatalError?: string;
}

export interface StubProviderOptions {
  models?: ModelInfo[];
  /** Scripted replies, consumed one per chat() call. */
  script?: StubScriptStep[];
  /** Throw a retryable 'stub transient failure' this many times first. */
  failTimes?: number;
  failMessage?: string;
  /** Test hook: observes every chat request (e.g. to assert maxTokens). */
  onChat?: (req: ChatRequest) => void;
}

export class StubProvider implements Provider {
  readonly name = 'stub';
  /** Every chat request received, in order (tests assert on these). */
  readonly chatRequests: ChatRequest[] = [];

  private readonly options: StubProviderOptions;
  private stepIndex = 0;
  private failuresLeft: number;

  constructor(options: StubProviderOptions = {}) {
    this.options = options;
    this.failuresLeft = options.failTimes ?? 0;
  }

  async available(): Promise<Availability> {
    return { available: true };
  }

  async listModels(): Promise<ModelInfo[]> {
    return this.options.models ?? DEFAULT_STUB_MODELS;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    this.chatRequests.push(req);
    this.options.onChat?.(req);
    if (req.signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      throw new ProviderError(this.options.failMessage ?? 'stub transient failure', true);
    }
    const step = this.options.script?.[this.stepIndex];
    if (step) this.stepIndex += 1;
    if (step?.error) throw new ProviderError(step.error, true);
    if (step?.fatalError) throw new ProviderError(step.fatalError, false);
    if (step) {
      const toolCalls: ToolCallRequest[] | undefined = step.toolCalls?.map((tc, i) => ({
        id: `stub-call-${this.stepIndex - 1}-${i}`,
        name: tc.name,
        arguments: tc.arguments ?? {},
      }));
      return {
        content: step.content ?? '',
        model: req.model,
        ...(toolCalls?.length ? { toolCalls } : {}),
      };
    }
    const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
    return {
      content: `stub reply to: ${lastUser?.content ?? ''}`,
      model: req.model,
    };
  }
}
