/**
 * Ollama provider — local models over HTTP, no auth by default.
 *
 * Host from `OLLAMA_HOST` (default `http://localhost:11434`).
 * Model listing: GET `/api/tags` first, falling back to the
 * OpenAI-compatible GET `/v1/models` when `/api/tags` is unavailable or
 * returns an unexpected shape.
 *
 * "Ollama is not running" is a normal, friendly outcome, never a crash:
 * a refused connection or a timeout produces a ProviderError telling the
 * user to start it with `ollama serve`. The raw ECONNREFUSED text never
 * reaches the user.
 */
import { readCache, writeCache } from './cache.js';
import { fetchJson, isConnectionRefused, isTimeoutError, safeJsonObject } from './http.js';
import {
  ProviderError,
  messageOf,
  type Availability,
  type ChatRequest,
  type ChatResult,
  type ListModelsOptions,
  type ModelInfo,
  type Provider,
  type ToolCallRequest,
} from './types.js';

export function ollamaHost(): string {
  return process.env.OLLAMA_HOST ?? 'http://localhost:11434';
}

export const ollamaNotRunningMessage = (host: string): string =>
  `Ollama is not running on ${host} — start it with 'ollama serve' (or 'ollama run <model>').`;

const LIST_TIMEOUT_MS = 10_000;
const AVAILABLE_TIMEOUT_MS = 5_000;

export class OllamaProvider implements Provider {
  readonly name = 'ollama';

  constructor(private readonly host: string = ollamaHost()) {}

  async available(): Promise<Availability> {
    try {
      const res = await fetchJson(`${this.host}/api/tags`, {}, AVAILABLE_TIMEOUT_MS);
      if (res.ok) return { available: true };
      return {
        available: false,
        reason: `Ollama at ${this.host} returned HTTP ${res.status}`,
      };
    } catch (err) {
      if (isConnectionRefused(err) || isTimeoutError(err)) {
        return { available: false, reason: ollamaNotRunningMessage(this.host) };
      }
      return {
        available: false,
        reason: `Could not reach Ollama at ${this.host}: ${messageOf(err)}`,
      };
    }
  }

  async listModels(options: ListModelsOptions = {}): Promise<ModelInfo[]> {
    if (!options.noCache) {
      const cached = await readCache(this.name);
      if (cached) return cached;
    }
    const models = await this.fetchModels();
    await writeCache(this.name, models);
    return models;
  }

  private async fetchModels(): Promise<ModelInfo[]> {
    // Primary: /api/tags — also doubles as the health check.
    try {
      const res = await fetchJson(`${this.host}/api/tags`, {}, LIST_TIMEOUT_MS);
      if (res.ok && res.data && typeof res.data === 'object') {
        const raw = (res.data as { models?: unknown }).models;
        if (Array.isArray(raw)) {
          return raw.map((m) => {
            const model = m as { name?: unknown; model?: unknown };
            const name = String(model.name ?? model.model ?? '');
            return {
              name,
              id: String(model.model ?? name),
              owner: 'ollama',
              source: 'ollama',
            } satisfies ModelInfo;
          });
        }
      }
      // Non-OK or unexpected shape: fall through to /v1/models.
    } catch (err) {
      if (isConnectionRefused(err) || isTimeoutError(err)) {
        throw new ProviderError(ollamaNotRunningMessage(this.host), true);
      }
      // Any other fetch failure: fall through to the /v1/models fallback.
    }

    // Fallback: OpenAI-compatible model list (works with no key locally).
    try {
      const res = await fetchJson(`${this.host}/v1/models`, {}, LIST_TIMEOUT_MS);
      if (res.ok && res.data && typeof res.data === 'object') {
        const raw = (res.data as { data?: unknown }).data;
        if (Array.isArray(raw)) {
          return raw.map((m) => {
            const model = m as { id?: unknown; owned_by?: unknown };
            const id = String(model.id ?? '');
            return {
              name: id,
              id,
              owner: String(model.owned_by ?? 'unknown'),
              source: 'ollama',
            } satisfies ModelInfo;
          });
        }
      }
      throw new ProviderError(
        `Ollama at ${this.host} returned HTTP ${res.status} for /v1/models`,
        true,
      );
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (isConnectionRefused(err) || isTimeoutError(err)) {
        throw new ProviderError(ollamaNotRunningMessage(this.host), true);
      }
      throw new ProviderError(
        `Could not reach Ollama at ${this.host}: ${messageOf(err)}`,
        true,
      );
    }
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const tools = req.tools?.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters ?? { type: 'object', properties: {} },
      },
    }));
    let res;
    try {
      res = await fetchJson(
        `${this.host}/api/chat`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: req.model,
            messages: req.messages.map((m) => {
          const msg: Record<string, unknown> = { role: m.role, content: m.content };
          if (m.name) msg.name = m.name;
          if (m.toolCallId) msg.tool_call_id = m.toolCallId;
          if (m.toolCalls?.length) {
            msg.tool_calls = m.toolCalls.map((tc) => ({
              id: tc.id,
              type: "function",
              function: { name: tc.name, arguments: tc.arguments },
            }));
          }
          return msg;
        }),
            stream: false,
            ...(req.maxTokens ? { options: { num_predict: req.maxTokens } } : {}),
            ...(tools?.length ? { tools } : {}),
          }),
          signal: req.signal,
        },
        120_000,
      );
    } catch (err) {
      if (isConnectionRefused(err) || isTimeoutError(err)) {
        throw new ProviderError(ollamaNotRunningMessage(this.host), true);
      }
      throw new ProviderError(
        `Ollama chat failed: ${messageOf(err)}`,
        true,
      );
    }
    if (!res.ok) {
      const detail =
        res.data && typeof res.data === 'object'
          ? String((res.data as { error?: unknown }).error ?? '')
          : '';
      throw new ProviderError(
        `Ollama chat failed (HTTP ${res.status})${detail ? `: ${detail}` : ''}`,
        res.status >= 500,
      );
    }
    const data = res.data as { message?: unknown } | null;
    const message = data?.message as
      | { content?: unknown; tool_calls?: unknown }
      | undefined;
    if (!message || typeof message.content !== 'string') {
      throw new ProviderError('Unexpected response from Ollama chat', true);
    }
    let toolCalls: ToolCallRequest[] | undefined;
    if (Array.isArray(message.tool_calls)) {
      toolCalls = message.tool_calls
        .map((tc, i) => {
          const call = tc as { function?: { name?: unknown; arguments?: unknown } };
          const args = call.function?.arguments;
          return {
            id: `ollama-call-${i}`,
            name: String(call.function?.name ?? ''),
            arguments:
              typeof args === 'string' ? safeJsonObject(args) : ((args ?? {}) as Record<string, unknown>),
          } satisfies ToolCallRequest;
        })
        .filter((tc) => tc.name.length > 0);
      if (toolCalls.length === 0) toolCalls = undefined;
    }
    return {
      content: message.content,
      model: req.model,
      ...(toolCalls ? { toolCalls } : {}),
    };
  }
}
