import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Cron endpoint authorisation.
 *
 * Fail closed: no configured secret means no authorised caller. The comparison
 * is constant-time over SHA-256 digests, so neither the secret's length nor its
 * prefix leaks through timing. The secret value is never logged or returned.
 */

const BEARER_PREFIX = "Bearer ";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Extract a bearer token, or `null` when the header has another shape. */
export function parseBearerToken(header: string | null | undefined): string | null {
  if (typeof header !== "string") return null;
  if (!header.startsWith(BEARER_PREFIX)) return null;

  const token = header.slice(BEARER_PREFIX.length).trim();
  return token.length > 0 ? token : null;
}

/** True only when the header carries exactly the configured cron secret. */
export function verifyCronAuth(
  header: string | null | undefined,
  secret: string | undefined,
): boolean {
  if (!secret || secret.length === 0) return false;

  const token = parseBearerToken(header);
  if (!token) return false;

  return timingSafeEqual(digest(token), digest(secret));
}
