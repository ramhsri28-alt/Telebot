import type { Language, SourceRow } from "@/core/db";
import type { ModuleId } from "@/shared/types/modules";

/**
 * Shared source fields for modules that use the Source Management system.
 * Modules keep their own extra fields (for example news category hints or
 * earning platform rules) through the `fromRow` callback of `resolveSources`.
 */
export type SharedSourceKind = "rss" | "json" | "html_list" | "manual";

export type SharedSource = {
  key: string;
  name: string;
  url: string;
  kind: SharedSourceKind;
  parserKey: string | null;
  language: Language;
  trust: number;
  fetchOrder: number;
  isEnabled: boolean;
  notes: string;
};

export type ResolveSourcesOptions<T extends SharedSource> = {
  module: ModuleId;
  declared: readonly T[];
  rows: readonly SourceRow[];
  /** Whether an owner-added row can be read by this module. */
  acceptRow: (row: SourceRow) => boolean;
  /** Convert an owner-added row to the module's source shape. */
  fromRow: (row: SourceRow) => T;
};

/**
 * Merge a module's declarative list with its rows from `sources`.
 * A row wins for enabled state, trust and fetch order. Owner-added rows are
 * kept when the module can read their kind. Only enabled sources are returned.
 */
export function resolveSources<T extends SharedSource>(input: ResolveSourcesOptions<T>): T[] {
  const rowsByUrl = new Map(input.rows.map((row) => [row.url, row]));
  const resolved: T[] = [];
  const seen = new Set<string>();

  for (const source of input.declared) {
    const row = rowsByUrl.get(source.url);
    seen.add(source.url);
    resolved.push({
      ...source,
      isEnabled: row ? row.is_enabled : source.isEnabled,
      trust: row && Number.isFinite(row.trust) ? row.trust : source.trust,
      fetchOrder: row && Number.isFinite(row.fetch_order) ? row.fetch_order : source.fetchOrder,
    });
  }

  for (const row of input.rows) {
    if (seen.has(row.url) || !input.acceptRow(row)) continue;
    seen.add(row.url);
    resolved.push(input.fromRow(row));
  }

  return resolved
    .filter((source) => source.isEnabled)
    .sort((a, b) => a.fetchOrder - b.fetchOrder || a.key.localeCompare(b.key));
}

export type SeedSource = {
  module: ModuleId;
  name: string;
  url: string;
  kind: SharedSourceKind;
  parserKey: string | null;
  language: Language;
  trust: number;
  fetchOrder: number;
};
