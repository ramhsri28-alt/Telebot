/**
 * Structured logging: one JSON object per line, as required by AGENTS.md §2.
 *
 * Redaction is built in rather than remembered at each call site:
 *   - secret-looking keys are replaced wholesale;
 *   - chat ids are masked (never logged in full);
 *   - long free text is truncated, so a scraped page cannot be dumped into logs.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SECRET_KEY = /(secret|token|password|passwd|apikey|api_key|authorization|cookie|service_role)/i;
const CHAT_KEY = /^chat(_id)?$/i;
const MAX_STRING = 300;

export type LogFields = Record<string, unknown>;

export type Logger = {
  debug(fields: LogFields, message?: string): void;
  info(fields: LogFields, message?: string): void;
  warn(fields: LogFields, message?: string): void;
  error(fields: LogFields, message?: string): void;
  child(fields: LogFields): Logger;
};

export type LoggerOptions = {
  level?: LogLevel;
  sink?: (line: string) => void;
  base?: LogFields;
  now?: () => Date;
};

function maskChatId(value: unknown): string {
  const digits = String(value).replace(/[^0-9]/g, "");
  if (digits.length <= 2) return "**";
  return `***${digits.slice(-2)}`;
}

function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Error) return { name: value.name, message: sanitize(value.message) };
  if (Array.isArray(value)) {
    return depth > 3 ? "[array]" : value.slice(0, 20).map((entry) => sanitize(entry, depth + 1));
  }
  if (typeof value === "object") {
    if (depth > 3) return "[object]";
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(key)) {
        output[key] = "[redacted]";
      } else if (CHAT_KEY.test(key)) {
        output[key] = maskChatId(entry);
      } else {
        output[key] = sanitize(entry, depth + 1);
      }
    }
    return output;
  }
  return String(value);
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const threshold = LEVEL_ORDER[options.level ?? "info"];
  const sink = options.sink ?? ((line: string) => console.log(line));
  const clock = options.now ?? (() => new Date());
  const base = options.base ?? {};

  const emit = (level: LogLevel, fields: LogFields, message?: string): void => {
    if (LEVEL_ORDER[level] < threshold) return;

    const record: Record<string, unknown> = {
      level,
      time: clock().toISOString(),
      ...(sanitize(base) as Record<string, unknown>),
      ...(sanitize(fields) as Record<string, unknown>),
    };
    if (message) record.msg = message;

    try {
      sink(JSON.stringify(record));
    } catch {
      sink(JSON.stringify({ level: "error", msg: "log_serialisation_failed" }));
    }
  };

  const build = (extra: LogFields): Logger => ({
    debug: (fields, message) => emit("debug", { ...extra, ...fields }, message),
    info: (fields, message) => emit("info", { ...extra, ...fields }, message),
    warn: (fields, message) => emit("warn", { ...extra, ...fields }, message),
    error: (fields, message) => emit("error", { ...extra, ...fields }, message),
    child: (fields) => build({ ...extra, ...fields }),
  });

  return build(base);
}

/** Logger that discards output — used by tests and by pure helpers. */
export const silentLogger: Logger = createLogger({ level: "error", sink: () => undefined });
