/**
 * Execute one OpenAPI operation against a real base URL.
 *
 * - fetch + AbortController timeout (default 30 s, per PATTERNS §1/§3:
 *   per-attempt 30 s; in TS the abort is a real cancellation, unlike the
 *   Python runner which can only abandon a hung thread).
 * - Auth comes from the spec's securitySchemes; credentials come from
 *   environment variables ONLY, never hardcoded, never logged:
 *     OPENAPI_BEARER_TOKEN — value for `type: http, scheme: bearer`
 *     OPENAPI_API_KEY      — value for `type: apiKey` (header / query / cookie)
 *   Explicit `bearerToken` / `apiKey` options override the env vars (used
 *   by tests and by programmatic callers; the CLI never takes a key as a
 *   flag, so keys never land in shell history).
 * - Non-idempotent operations (POST/PATCH) are attempted exactly once:
 *   no retries here (PATTERNS §1). A timeout/connection failure is
 *   reported, not silently retried.
 * - All failures are OpenApiCallError with a clean message and a `code`;
 *   HTTP error statuses, timeouts and connection-refused are distinct.
 */
import type {
  OpenApiOperation,
  SecurityScheme,
} from './loader.js';

export const DEFAULT_TIMEOUT_MS = 30_000;

export type OpenApiCallErrorCode =
  | 'timeout'
  | 'connection'
  | 'http'
  | 'auth'
  | 'network'
  | 'usage';

export class OpenApiCallError extends Error {
  readonly code: OpenApiCallErrorCode;
  readonly status?: number;

  constructor(message: string, code: OpenApiCallErrorCode, status?: number) {
    super(message);
    this.name = 'OpenApiCallError';
    this.code = code;
    this.status = status;
  }
}

export interface ExecuteOperationOptions {
  baseUrl: string;
  args?: Record<string, unknown>;
  /** Request timeout in ms. Default 30_000. */
  timeoutMs?: number;
  /** Explicit bearer token; defaults to OPENAPI_BEARER_TOKEN. */
  bearerToken?: string;
  /** Explicit API key; defaults to OPENAPI_API_KEY. */
  apiKey?: string;
}

export interface ExecuteOperationResult {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** Parsed JSON when the response is JSON, otherwise raw text. */
  data: unknown;
}

function bearerToken(options: ExecuteOperationOptions): string | undefined {
  return options.bearerToken ?? process.env.OPENAPI_BEARER_TOKEN;
}

function apiKey(options: ExecuteOperationOptions): string | undefined {
  return options.apiKey ?? process.env.OPENAPI_API_KEY;
}

/**
 * Apply the operation's (or the spec's global) security requirements.
 * Throws OpenApiCallError('auth') when a required credential is missing —
 * a missing credential is a hard gate, not a retryable error (PATTERNS §3).
 */
function applyAuth(
  op: OpenApiOperation,
  securitySchemes: Record<string, SecurityScheme>,
  globalSecurity: Array<Record<string, string[]>> | undefined,
  options: ExecuteOperationOptions,
  headers: Record<string, string>,
  query: URLSearchParams,
): void {
  const requirements = op.security ?? globalSecurity ?? [];
  for (const requirement of requirements) {
    for (const schemeName of Object.keys(requirement)) {
      const scheme = securitySchemes[schemeName];
      if (!scheme) {
        throw new OpenApiCallError(
          `Operation '${op.operationId}' requires unknown security scheme '${schemeName}'.`,
          'usage',
        );
      }
      if (scheme.type === 'http' && (scheme.scheme ?? '').toLowerCase() === 'bearer') {
        const token = bearerToken(options);
        if (!token) {
          throw new OpenApiCallError(
            `Operation '${op.operationId}' requires bearer authentication but no token was provided. ` +
              `Set the OPENAPI_BEARER_TOKEN environment variable.`,
            'auth',
          );
        }
        headers.Authorization = `Bearer ${token}`;
      } else if (scheme.type === 'apiKey') {
        const key = apiKey(options);
        if (!key) {
          throw new OpenApiCallError(
            `Operation '${op.operationId}' requires API key '${schemeName}' but no key was provided. ` +
              `Set the OPENAPI_API_KEY environment variable.`,
            'auth',
          );
        }
        if (scheme.in === 'query' && scheme.name) {
          query.set(scheme.name, key);
        } else if (scheme.in === 'cookie' && scheme.name) {
          headers.Cookie = `${scheme.name}=${key}`;
        } else {
          // Default: header. scheme.name is the header name.
          headers[scheme.name ?? 'X-API-Key'] = key;
        }
      }
      // Other scheme types (oauth2, openIdConnect, http basic) are not
      // implemented for this demo; the spec's scheme is left unapplied
      // rather than silently faked. A scheme we do not understand is a
      // usage error, not a silent pass.
      else if (scheme.type !== undefined) {
        throw new OpenApiCallError(
          `Security scheme '${schemeName}' (type '${scheme.type}') is not supported by this demo.`,
          'usage',
        );
      }
    }
  }
}

export async function executeOperation(
  op: OpenApiOperation,
  securitySchemes: Record<string, SecurityScheme>,
  globalSecurity: Array<Record<string, string[]>> | undefined,
  options: ExecuteOperationOptions,
): Promise<ExecuteOperationResult> {
  const args = options.args ?? {};
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const base = options.baseUrl.replace(/\/+$/, '');

  // --- Path params -------------------------------------------------------
  let path = op.path;
  const pathParamNames = new Set(
    op.parameters.filter((p) => p.in === 'path').map((p) => p.name),
  );
  for (const name of pathParamNames) {
    const value = args[name];
    if (value === undefined || value === null) {
      throw new OpenApiCallError(
        `Missing required path parameter '${name}' for operation '${op.operationId}'.`,
        'usage',
      );
    }
    path = path.replace(`{${name}}`, encodeURIComponent(String(value)));
  }
  if (/\{[^}]+\}/.test(path)) {
    throw new OpenApiCallError(
      `Operation '${op.operationId}' has unfilled path parameters in '${path}'.`,
      'usage',
    );
  }

  // --- Query / header params ---------------------------------------------
  const query = new URLSearchParams();
  const headers: Record<string, string> = {};
  const consumed = new Set<string>(pathParamNames);
  for (const param of op.parameters) {
    const value = args[param.name];
    if (value === undefined || value === null) continue;
    consumed.add(param.name);
    if (param.in === 'query') {
      if (Array.isArray(value)) {
        for (const item of value) query.append(param.name, String(item));
      } else if (typeof value === 'object') {
        query.set(param.name, JSON.stringify(value));
      } else {
        query.set(param.name, String(value));
      }
    } else if (param.in === 'header') {
      headers[param.name] = String(value);
    }
    // 'cookie' params are not sent by this demo (no cookie jar).
  }

  // --- Auth (before body, so a missing credential fails fast) ------------
  applyAuth(op, securitySchemes, globalSecurity, options, headers, query);

  // --- JSON body -----------------------------------------------------------
  let body: string | undefined;
  const bodySchema = op.requestBody?.content?.['application/json']?.schema;
  if (op.requestBody) {
    const bodyProps = bodySchema?.properties ? Object.keys(bodySchema.properties) : null;
    const bodyArgs: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(args)) {
      if (consumed.has(key)) continue;
      if (bodyProps === null || bodyProps.includes(key)) bodyArgs[key] = value;
    }
    if (bodySchema && !bodySchema.properties && args.body !== undefined) {
      // Non-object body (e.g. an array): the whole `body` argument is it.
      body = JSON.stringify(args.body);
    } else if (Object.keys(bodyArgs).length > 0) {
      body = JSON.stringify(bodyArgs);
    } else if (op.requestBody.required) {
      throw new OpenApiCallError(
        `Operation '${op.operationId}' requires a request body but no body fields were provided.`,
        'usage',
      );
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
  }

  const url = `${base}${path}${query.toString() ? `?${query}` : ''}`;
  const safeUrl = url.replace(/\?.*$/, "?<redacted>");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, {
      method: op.method.toUpperCase(),
      headers,
      body,
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new OpenApiCallError(
        `Request to ${op.method.toUpperCase()} ${safeUrl} timed out after ${timeoutMs} ms.`,
        'timeout',
      );
    }
    const cause = (err as { cause?: { code?: string } })?.cause;
    const code = cause?.code;
    if (code === 'ECONNREFUSED') {
      throw new OpenApiCallError(
        `Could not connect to ${base} (connection refused). Is the server running?`,
        'connection',
      );
    }
    if (code === 'ENOTFOUND') {
      throw new OpenApiCallError(
        `Could not resolve the host for ${base} (DNS lookup failed).`,
        'network',
      );
    }
    throw new OpenApiCallError(
      `Network error calling ${op.method.toUpperCase()} ${safeUrl}: ${
        err instanceof Error ? err.message : String(err)
      }`,
      'network',
    );
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  const contentType = response.headers.get('content-type') ?? '';
  let data: unknown = text;
  if (contentType.includes('application/json') && text.trim().length > 0) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text; // Malformed JSON body: return it as text, don't crash.
    }
  }

  if (!response.ok) {
    const snippet = text.length > 300 ? `${text.slice(0, 300)}…` : text;
    throw new OpenApiCallError(
      `HTTP ${response.status} ${response.statusText} for ${op.method.toUpperCase()} ${safeUrl}` +
        (snippet ? `: ${snippet}` : ''),
      'http',
      response.status,
    );
  }

  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });

  return {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
    data,
  };
}
