import { createHash } from "node:crypto";

/**
 * SHA-256 as lowercase hex. Used for the global item identity
 * (`items.url_hash`, `items.identity_key`), so the algorithm must never change
 * without a migration of existing rows.
 */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
