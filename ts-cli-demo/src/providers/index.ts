/**
 * Provider registry — the one place the CLI looks providers up.
 * Order is the display order for `models` with no --provider flag.
 */
import { OllamaProvider } from './ollama.js';
import { OpenAiCompatibleProvider } from './openai-compatible.js';
import { StubProvider } from './stub.js';
import type { Provider } from './types.js';

export const PROVIDER_NAMES = ['stub', 'ollama', 'openai-compatible'] as const;

export type ProviderName = (typeof PROVIDER_NAMES)[number];

/** Fresh provider instances (env vars are read at construction time). */
export function createProviders(): Provider[] {
  return [new StubProvider(), new OllamaProvider(), new OpenAiCompatibleProvider()];
}

export function getProvider(name: string): Provider | undefined {
  return createProviders().find((p) => p.name === name);
}

export * from './types.js';
export { OllamaProvider } from './ollama.js';
export { OpenAiCompatibleProvider } from './openai-compatible.js';
export { StubProvider } from './stub.js';
