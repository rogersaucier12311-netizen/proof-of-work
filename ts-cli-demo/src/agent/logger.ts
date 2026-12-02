/**
 * Structured JSON logging — the observability convention from PATTERNS.md §4.
 *
 * One JSON object per line, top-level keys ONLY `timestamp, component,
 * level, event, fields`. `timestamp` is UTC ISO-8601 with milliseconds.
 * `level` is exactly `debug | info | warning | error` (`error` = a human
 * should look; `warning` = the system handled it, e.g. a retry).
 * Logs go to stderr so stdout stays machine-readable.
 */
export interface LogSink {
  write(s: string): void;
}export type LogLevel = 'debug' | 'info' | 'warning' | 'error';

export interface LogEvent {
  timestamp: string;
  component: string;
  level: LogLevel;
  event: string;
  fields: Record<string, unknown>;
}

export const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warning', 'error'];

export function makeLogEvent(
  component: string,
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
): LogEvent {
  return {
    timestamp: new Date().toISOString(),
    component,
    level,
    event,
    fields,
  };
}

/** True when `value` is a well-formed log event (exact top-level keys). */
export function isValidLogEvent(value: unknown): value is LogEvent {
  if (!value || typeof value !== 'object') return false;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  const expected = ['component', 'event', 'fields', 'level', 'timestamp'];
  if (keys.length !== expected.length || !keys.every((k, i) => k === expected[i])) {
    return false;
  }
  const event = value as LogEvent;
  return (
    typeof event.timestamp === 'string' &&
    typeof event.component === 'string' &&
    (LOG_LEVELS as string[]).includes(event.level) &&
    typeof event.event === 'string' &&
    typeof event.fields === 'object' &&
    event.fields !== null
  );
}

export class JsonLogger {
  constructor(
    private readonly component: string,
    private readonly stream: LogSink = process.stderr,
  ) {}

  emit(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
    const record = makeLogEvent(this.component, level, event, fields);
    this.stream.write(`${JSON.stringify(record)}\n`);
  }

  debug(event: string, fields: Record<string, unknown> = {}): void {
    this.emit('debug', event, fields);
  }

  info(event: string, fields: Record<string, unknown> = {}): void {
    this.emit('info', event, fields);
  }

  warning(event: string, fields: Record<string, unknown> = {}): void {
    this.emit('warning', event, fields);
  }

  error(event: string, fields: Record<string, unknown> = {}): void {
    this.emit('error', event, fields);
  }
}
