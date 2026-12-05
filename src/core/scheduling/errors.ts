import type { AppError } from "@/shared/types/result";

/**
 * Error construction and classification for the shared kernel.
 *
 * `cause` is kept for local debugging but never serialised: logs carry only the
 * code, stage and a safe message. A remote page's text must not end up in an
 * error message that reaches Telegram or the dashboard.
 */

export type ErrorStage =
  | "config"
  | "fetch"
  | "parse"
  | "dedupe"
  | "selection"
  | "enrich"
  | "persist"
  | "deliver"
  | "ai";

export type ErrorInput = {
  code: string;
  message: string;
  stage?: ErrorStage;
  retryable?: boolean;
  cause?: unknown;
};

export function moduleError(input: ErrorInput): AppError {
  const error: AppError = { code: input.code, message: input.message };
  if (input.stage) error.stage = input.stage;
  if (input.retryable !== undefined) error.retryable = input.retryable;
  if (input.cause !== undefined) error.cause = input.cause;
  return error;
}

/**
 * Normalises an unknown throwable. Timeouts and aborts are retryable; programmer
 * errors are not, and their messages are deliberately replaced rather than
 * forwarded, so an internal stack detail cannot leak into user-facing output.
 */
export function fromUnknown(
  cause: unknown,
  fallback: { code: string; message: string; stage?: ErrorStage },
): AppError {
  if (isAppError(cause)) return cause;

  if (cause instanceof Error) {
    const name = cause.name.toLowerCase();
    if (name === "aborterror" || name === "timeouterror") {
      return moduleError({
        code: "aborted",
        message: "operation aborted (deadline or timeout)",
        stage: fallback.stage,
        retryable: true,
        cause,
      });
    }
    if (cause instanceof TypeError) {
      return moduleError({
        code: "network_error",
        message: "network request failed",
        stage: fallback.stage,
        retryable: true,
        cause,
      });
    }
  }

  return moduleError({
    code: fallback.code,
    message: fallback.message,
    stage: fallback.stage,
    retryable: false,
    cause,
  });
}

export function isAppError(value: unknown): value is AppError {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<AppError>;
  return typeof candidate.code === "string" && typeof candidate.message === "string";
}

export function isRetryable(error: AppError): boolean {
  return error.retryable === true;
}

/** Stable, safe one-line description for logs. Never includes `cause`. */
export function describeError(error: AppError): string {
  const stage = error.stage ? `${error.stage}:` : "";
  return `${stage}${error.code} — ${error.message}`;
}
