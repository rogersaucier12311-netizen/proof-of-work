/**
 * OpenAPI spec loading for ts-cli-demo.
 *
 * Uses only the verified @readme/openapi-parser 10.0.0 API (see
 * ../ts-cli-demo-research/RESEARCH.md §(b)):
 *   validate()     -> ValidationResult { valid, errors, warnings }
 *   dereference()  -> fully dereferenced plain-object document
 *   compileErrors()-> human-readable string for a ValidationResult
 *
 * Verified behaviour of 10.0.0 (probed 2026-12-02, do not assume otherwise):
 * - validate() RETURNS a ValidationResult for schema violations; it does NOT
 *   throw for them. It THROWS a ParserError only for unparseable input
 *   (bad YAML/JSON syntax, unreadable file).
 * - dereference() does NOT validate: it happily dereferences a document
 *   that is not a valid spec. So validation must happen first, explicitly.
 *
 * Malformed specs surface as OpenApiSpecError with a human-readable message.
 * A raw stack trace is never printed in normal use.
 */
import { validate, dereference, compileErrors } from '@readme/openapi-parser';

/** Minimal JSON Schema shape used for tool input schemas. */
export interface JsonSchema {
  type?: string | string[];
  format?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  default?: unknown;
  [key: string]: unknown;
}

export interface OpenApiParameter {
  name: string;
  in: 'query' | 'header' | 'path' | 'cookie';
  required?: boolean;
  description?: string;
  schema?: JsonSchema;
}

export interface OpenApiRequestBody {
  required?: boolean;
  description?: string;
  content?: Record<string, { schema?: JsonSchema; [key: string]: unknown }>;
}

export interface OpenApiOperation {
  operationId: string;
  /** Lowercase HTTP method, e.g. 'get'. */
  method: string;
  path: string;
  summary?: string;
  description?: string;
  parameters: OpenApiParameter[];
  requestBody?: OpenApiRequestBody;
  responses: Record<string, unknown>;
  security?: Array<Record<string, string[]>>;
  /**
   * Declared idempotency (PATTERNS §1: declared, never guessed).
   * GET/HEAD/PUT/DELETE/OPTIONS/TRACE are idempotent by HTTP semantics;
   * POST/PATCH are not.
   */
  idempotent: boolean;
}

export interface SecurityScheme {
  type?: string;
  scheme?: string;
  name?: string;
  in?: string;
  bearerFormat?: string;
  description?: string;
  [key: string]: unknown;
}

/** One tool per operation, in the MCP listTools shape (RESEARCH.md §(c)). */
export interface OpenApiToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, JsonSchema>;
    required: string[];
  };
}

export interface LoadedOpenApiSpec {
  /** The fully dereferenced document (plain object, no $refs). */
  document: Record<string, unknown>;
  operations: OpenApiOperation[];
  securitySchemes: Record<string, SecurityScheme>;
  globalSecurity?: Array<Record<string, string[]>>;
  servers: Array<{ url: string; description?: string }>;
}

/** Thrown for any spec problem. `.message` is always human-readable. */
export class OpenApiSpecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenApiSpecError';
  }
}

const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'patch',
  'options',
  'head',
  'trace',
] as const;

const IDEMPOTENT_METHODS = new Set(['get', 'head', 'put', 'delete', 'options', 'trace']);

/**
 * Turn any thrown value into a one-message human-readable string.
 * Strips stack-frame lines defensively, so a raw stack never leaks out.
 */
export function humanizeSpecError(err: unknown): string {
  if (err instanceof Error) {
    return err.message
      .split('\n')
      .filter((line) => !/^\s+at\s/.test(line))
      .join('\n')
      .trim();
  }
  return String(err);
}

function synthesizeOperationId(method: string, path: string): string {
  return `${method}_${path}`
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Enumerate operations by iterating the dereferenced document's paths.
 * There is no built-in "list operations" helper in openapi-parser; this
 * is the standard OpenAPI shape walk (RESEARCH.md §(b)).
 */
export function enumerateOperations(document: Record<string, unknown>): OpenApiOperation[] {
  const operations: OpenApiOperation[] = [];
  const seenIds = new Set<string>();
  const paths = (document.paths ?? {}) as Record<string, Record<string, unknown>>;
  for (const [path, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    // Path-level parameters apply to every operation under the path.
    const pathParams = Array.isArray(pathItem.parameters)
      ? (pathItem.parameters as OpenApiParameter[])
      : [];
    for (const method of HTTP_METHODS) {
      const raw = pathItem[method];
      if (!raw || typeof raw !== 'object') continue;
      const op = raw as Record<string, unknown>;
      const opParams = Array.isArray(op.parameters)
        ? (op.parameters as OpenApiParameter[])
        : [];
      const opId =
        typeof op.operationId === 'string' && op.operationId.length > 0
          ? op.operationId
          : `${method}_${path.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '')}`;
      if (seenIds.has(opId)) {
        throw new OpenApiSpecError(`Duplicate operationId ${JSON.stringify(opId)} in spec`);
      }
      seenIds.add(opId);
      operations.push({
        operationId: opId,
        method,
        path,
        summary: typeof op.summary === 'string' ? op.summary : undefined,
        description: typeof op.description === 'string' ? op.description : undefined,
        parameters: [...pathParams, ...opParams],
        requestBody: op.requestBody as OpenApiRequestBody | undefined,
        responses: (op.responses ?? {}) as Record<string, unknown>,
        security: op.security as Array<Record<string, string[]>> | undefined,
        idempotent: IDEMPOTENT_METHODS.has(method),
      });
    }
  }
  return operations;
}

export function getSecuritySchemes(
  document: Record<string, unknown>,
): Record<string, SecurityScheme> {
  const components = (document.components ?? {}) as Record<string, unknown>;
  const schemes = (components.securitySchemes ?? {}) as Record<string, SecurityScheme>;
  return schemes;
}

/**
 * Build one tool definition per operation. inputSchema is derived from
 * parameters + requestBody: query/path/header params and JSON body
 * properties, each with its required flag. Body properties are merged at
 * the top level so a tool call is a single flat args object; parameter
 * names win on collision (the executor splits args back apart using the
 * operation's parameter list and body schema).
 */
export function buildToolDefinition(op: OpenApiOperation): OpenApiToolDefinition {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];

  for (const param of op.parameters) {
    if (!param.name) continue;
    properties[param.name] = {
      ...(param.schema ?? { type: 'string' }),
      description: param.description ?? `${param.in} parameter`,
    };
    if (param.required) required.push(param.name);
  }

  const bodySchema = op.requestBody?.content?.['application/json']?.schema;
  if (bodySchema) {
    if (bodySchema.properties) {
      for (const [name, schema] of Object.entries(bodySchema.properties)) {
        if (!(name in properties)) properties[name] = schema;
      }
      for (const name of bodySchema.required ?? []) {
        if (!required.includes(name)) required.push(name);
      }
    } else {
      // Non-object body (e.g. an array): a single `body` argument.
      properties.body = bodySchema;
      if (op.requestBody?.required) required.push('body');
    }
  }

  const description =
    op.summary ??
    (op.description ? op.description.split('\n')[0].slice(0, 200) : undefined) ??
    `${op.method.toUpperCase()} ${op.path}`;

  return {
    name: op.operationId,
    description,
    inputSchema: { type: 'object', properties, required },
  };
}

/**
 * Load a spec from a local file path (JSON or YAML), validate it, then
 * dereference it. Throws OpenApiSpecError with a human-readable message
 * on any problem — never a raw stack.
 */
export async function loadOpenApiSpec(specPath: string): Promise<LoadedOpenApiSpec> {
  let result;
  try {
    result = await validate(specPath);
  } catch (err) {
    // ParserError (bad YAML/JSON, unreadable file): message already
    // includes a human-readable code frame.
    throw new OpenApiSpecError(
      `Failed to load OpenAPI spec '${specPath}':\n${humanizeSpecError(err)}`,
    );
  }
  if (!result.valid) {
    throw new OpenApiSpecError(
      `Invalid OpenAPI spec '${specPath}':\n${compileErrors(result)}`,
    );
  }

  let document: Record<string, unknown>;
  try {
    document = (await dereference(specPath)) as unknown as Record<string, unknown>;
  } catch (err) {
    throw new OpenApiSpecError(
      `Failed to resolve $refs in OpenAPI spec '${specPath}':\n${humanizeSpecError(err)}`,
    );
  }

  const servers = Array.isArray(document.servers)
    ? (document.servers as Array<{ url: string; description?: string }>)
    : [];

  return {
    document,
    operations: enumerateOperations(document),
    securitySchemes: getSecuritySchemes(document),
    globalSecurity: document.security as Array<Record<string, string[]>> | undefined,
    servers,
  };
}
