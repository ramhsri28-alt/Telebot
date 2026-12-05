/**
 * Explicit result type for every kernel boundary.
 *
 * Nothing in the shared kernel throws across a boundary: a failure carries a
 * machine-readable `code`, a safe `message` (never a secret, never raw remote
 * content) and whether it is worth retrying. This is what lets one failing source
 * be recorded and skipped without failing the run.
 */

export type AppError = {
  code: string;
  message: string;
  stage?: string;
  retryable?: boolean;
  /** HTTP status, when the failure came from a response rather than the network. */
  status?: number;
  /** How long to wait before retrying, when the server said so. */
  retryAfterMs?: number;
  /** Original error, for local debugging only. Never serialised into a log line. */
  cause?: unknown;
};

export type Result<T> = { ok: true; data: T } | { ok: false; error: AppError };

export function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}

export function err<T = never>(error: AppError): Result<T> {
  return { ok: false, error };
}

export function fail(
  code: string,
  message: string,
  extra: Omit<AppError, "code" | "message"> = {},
): AppError {
  return { code, message, ...extra };
}

export function unwrapOr<T>(result: Result<T>, fallback: T): T {
  return result.ok ? result.data : fallback;
}

export function mapResult<T, U>(result: Result<T>, map: (data: T) => U): Result<U> {
  return result.ok ? ok(map(result.data)) : result;
}
