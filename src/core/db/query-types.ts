/**
 * Query primitives shared by the port, the Supabase adapter and the test double.
 * Kept separate so `query-client.ts` stays the single import for repositories.
 */

export type FilterOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "is";

export type FilterValue = string | number | boolean | null | readonly (string | number)[];

export type Filter = {
  column: string;
  op: FilterOp;
  value: FilterValue;
};

export type OrderSpec = {
  column: string;
  ascending?: boolean;
  nullsFirst?: boolean;
};

export type UpsertOptions = {
  /** Comma-separated natural-key columns, e.g. `"item_id,module"`. */
  onConflict: string;
  ignoreDuplicates?: boolean;
  select?: string;
};

/** True when a filter can never match, so adapters can skip the round trip. */
export function isEmptyInFilter(filter: Filter): boolean {
  return filter.op === "in" && Array.isArray(filter.value) && filter.value.length === 0;
}
