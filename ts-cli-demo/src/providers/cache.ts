/**
 * On-disk model-list cache.
 *
 * Location: `~/.cache/ts-cli-demo/<provider>.json` (overridable for tests
 * with `TS_CLI_DEMO_CACHE_DIR`). One JSON file per provider:
 * `{ "timestamp": <ms epoch>, "models": [ModelInfo, ...] }`.
 * Entries older than CACHE_TTL_MS (1 hour) are treated as a miss.
 * A corrupt or unreadable cache file is a miss, never an error.
 */
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ModelInfo } from './types.js';

/** Model-list cache lifetime: 1 hour. */
export const CACHE_TTL_MS = 60 * 60 * 1000;

export function cacheDir(): string {
  return process.env.TS_CLI_DEMO_CACHE_DIR ?? join(homedir(), '.cache', 'ts-cli-demo');
}

export function cacheFile(providerName: string): string {
  return join(cacheDir(), `${providerName}.json`);
}

interface CacheEntry {
  timestamp: number;
  models: ModelInfo[];
}

/** Read a fresh cache entry, or null on a miss / stale entry / bad file. */
export async function readCache(
  providerName: string,
  ttlMs: number = CACHE_TTL_MS,
): Promise<ModelInfo[] | null> {
  try {
    const raw = await fs.readFile(cacheFile(providerName), 'utf8');
    const entry = JSON.parse(raw) as Partial<CacheEntry>;
    if (typeof entry.timestamp !== 'number' || !Array.isArray(entry.models)) return null;
    if (Date.now() - entry.timestamp > ttlMs) return null;
    return entry.models as ModelInfo[];
  } catch {
    return null;
  }
}

/** Write a cache entry (creates the cache directory as needed). */
export async function writeCache(providerName: string, models: ModelInfo[]): Promise<void> {
  await fs.mkdir(cacheDir(), { recursive: true });
  const entry: CacheEntry = { timestamp: Date.now(), models };
  await fs.writeFile(cacheFile(providerName), JSON.stringify(entry), 'utf8');
}
