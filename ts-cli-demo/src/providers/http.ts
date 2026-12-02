/**
 * Small fetch helpers shared by the network providers.
 *
 * - fetchJson: one blocking JSON request with a timeout that also honours
 *   a parent AbortSignal (the agent loop's per-attempt timeout / SIGINT).
 * - isConnectionRefused / isTimeoutError: classify the two failure modes
 *   the CLI turns into a friendly message instead of a raw stack.
 */

/** True when `error` wraps a refused TCP connection (undici surfaces it as
 *  `TypeError: fetch failed` with `cause.code === 'ECONNREFUSED'`). */
export function isConnectionRefused(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    if ((cause as { code?: unknown }).code === 'ECONNREFUSED') return true;
  }
  return String((error as Error).message ?? '').includes('ECONNREFUSED');
}

/** True for an AbortSignal timeout (`TimeoutError`) or an explicit abort. */
export function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

/**
 * An AbortSignal that fires after `timeoutMs` or when `parent` aborts,
 * whichever comes first. The timer is unref'd so it never holds the
 * process open on its own.
 */
export function timeoutSignal(timeoutMs: number, parent?: AbortSignal): AbortSignal {
  const controller = new AbortController();
  if (parent?.aborted) {
    controller.abort(parent.reason);
    return controller.signal;
  }
  const timer = setTimeout(
    () => controller.abort(new DOMException('Request timed out', 'TimeoutError')),
    timeoutMs,
  );
  timer.unref();
  parent?.addEventListener(
    'abort',
    () => {
      clearTimeout(timer);
      controller.abort(parent.reason);
    },
    { once: true },
  );
  return controller.signal;
}

export interface FetchJsonResult {
  status: number;
  ok: boolean;
  /** Parsed JSON body, or null when the body is empty / not JSON. */
  data: unknown;
}

/**
 * One blocking JSON request. `init.signal`, when given, is honoured as a
 * parent signal alongside the `timeoutMs` timeout. HTTP error statuses do
 * NOT throw — the caller decides what they mean.
 */
export async function fetchJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<FetchJsonResult> {
  const signal = timeoutSignal(timeoutMs, init.signal ?? undefined);
  const res = await fetch(url, { ...init, signal });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { status: res.status, ok: res.ok, data };
}

/** JSON.parse that returns `{}` instead of throwing on bad input. */
export function safeJsonObject(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return {};
}
