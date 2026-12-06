/**
 * OpenAI-compatible provider — any API speaking `GET /v1/models` and
 * `POST /v1/chat/completions` with a Bearer key.
 *
 * Key from `OPENAI_API_KEY` only; base URL from `OPENAI_BASE_URL`
 * (default `https://api.openai.com`). No key is ever hardcoded or logged.
 * With no key set the provider reports itself unavailable and names the
 * env var to set — it is a hard gate, not a retryable error.
 */
import { readCache, writeCache } from './cache.js';
import { fetchJson, safeJsonObject } from './http.js';
import {
  ProviderError,
  ProviderUnavailableError,
  messageOf,
  type Availability,
  type ChatRequest,
  type ChatResult,
  type ListModelsOptions,
  type ModelInfo,
  type Provider,
  type ToolCallRequest,
} from './types.js';

export const OPENAI_API_KEY_ENV = 'OPENAI_API_KEY';
export const OPENAI_BASE_URL_ENV = 'OPENAI_BASE_URL';
export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com';

const LIST_TIMEOUT_MS = 15_000;

export class OpenAiCompatibleProvider implements Provider {
  readonly name = 'openai-compatible';

  constructor(
    private readonly baseURL: string = process.env[OPENAI_BASE_URL_ENV] ??
      DEFAULT_OPENAI_BASE_URL,
    private readonly apiKey: string | undefined = process.env[OPENAI_API_KEY_ENV],
  ) {}

  async available(): Promise<Availability> {
    if (!this.apiKey) {
      return {
        available: false,
        reason:
          `${OPENAI_API_KEY_ENV} is not set — set the ${OPENAI_API_KEY_ENV} environment ` +
          `variable (and optionally ${OPENAI_BASE_URL_ENV}) to use this provider.`,
      };
    }
    return { available: true };
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
    };
  }

  async listModels(options: ListModelsOptions = {}): Promise<ModelInfo[]> {
    if (!this.apiKey) {
      throw new ProviderUnavailableError(
        `${OPENAI_API_KEY_ENV} is not set — set the ${OPENAI_API_KEY_ENV} environment variable to list models.`,
      );
    }
    if (!options.noCache) {
      const cached = await readCache(this.name);
      if (cached) return cached;
    }
    const models = await this.fetchModels();
    await writeCache(this.name, models);
    return models;
  }

  private async fetchModels(): Promise<ModelInfo[]> {
    let res;
    try {
      res = await fetchJson(`${this.baseURL}/v1/models`, { headers: this.headers() }, LIST_TIMEOUT_MS);
    } catch (err) {
      throw new ProviderError(
        `Could not reach ${this.baseURL}: ${messageOf(err)}`,
        true,
      );
    }
    if (res.status === 401) {
      throw new ProviderError(
        `The ${this.baseURL} API rejected the key (HTTP 401) — check ${OPENAI_API_KEY_ENV}.`,
        false,
      );
    }
    if (!res.ok) {
      throw new ProviderError(
        `Model list failed (HTTP ${res.status}) from ${this.baseURL}`,
        res.status >= 500,
      );
    }
    const data = res.data as { data?: unknown } | null;
    if (!data || !Array.isArray(data.data)) {
      throw new ProviderError(`Unexpected model-list response from ${this.baseURL}`, true);
    }
    return data.data.map((m) => {
      const model = m as { id?: unknown; owned_by?: unknown };
      const id = String(model.id ?? '');
      return {
        name: id,
        id,
        owner: String(model.owned_by ?? 'unknown'),
        source: 'openai-compatible',
      } satisfies ModelInfo;
    });
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    if (!this.apiKey) {
      throw new ProviderUnavailableError(
        `${OPENAI_API_KEY_ENV} is not set — set the ${OPENAI_API_KEY_ENV} environment variable to chat.`,
      );
    }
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
        `${this.baseURL}/v1/chat/completions`,
        {
          method: 'POST',
          headers: this.headers(),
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
              function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
            }));
          }
          return msg;
        }),
            ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
            ...(tools?.length ? { tools } : {}),
          }),
          signal: req.signal,
        },
        120_000,
      );
    } catch (err) {
      throw new ProviderError(
        `Chat request to ${this.baseURL} failed: ${messageOf(err)}`,
        true,
      );
    }
    if (res.status === 401) {
      throw new ProviderError(
        `The ${this.baseURL} API rejected the key (HTTP 401) — check ${OPENAI_API_KEY_ENV}.`,
        false,
      );
    }
    if (!res.ok) {
      throw new ProviderError(
        `Chat failed (HTTP ${res.status}) from ${this.baseURL}`,
        res.status >= 500,
      );
    }
    const data = res.data as { choices?: unknown } | null;
    const choice = Array.isArray(data?.choices) ? (data.choices[0] as { message?: unknown }) : undefined;
    const message = choice?.message as
      | { content?: unknown; tool_calls?: unknown }
      | undefined;
    if (!message) {
      throw new ProviderError(`Unexpected chat response from ${this.baseURL}`, true);
    }
    let content = '';
    if (typeof message.content === 'string') {
      content = message.content;
    } else if (Array.isArray(message.content)) {
      content = message.content
        .map((part) => {
          const p = part as { type?: unknown; text?: unknown };
          return p.type === 'text' ? String(p.text ?? '') : '';
        })
        .join('');
    }
    let toolCalls: ToolCallRequest[] | undefined;
    if (Array.isArray(message.tool_calls)) {
      toolCalls = message.tool_calls
        .map((tc, i) => {
          const call = tc as {
            id?: unknown;
            function?: { name?: unknown; arguments?: unknown };
          };
          const args = call.function?.arguments;
          return {
            id: String(call.id ?? `openai-call-${i}`),
            name: String(call.function?.name ?? ''),
            arguments:
              typeof args === 'string' ? safeJsonObject(args) : ((args ?? {}) as Record<string, unknown>),
          } satisfies ToolCallRequest;
        })
        .filter((tc) => tc.name.length > 0);
      if (toolCalls.length === 0) toolCalls = undefined;
    }
    return { content, model: req.model, ...(toolCalls ? { toolCalls } : {}) };
  }
}
