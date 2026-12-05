import type { Filter, FilterOp, FilterValue, OrderSpec, UpsertOptions } from "./query-types";

/**
 * The database port. Repositories depend on this, never on Supabase directly,
 * so every repository can be exercised without a live database (a fake client in
 * tests, the Supabase adapter in production).
 *
 * Queries are always built from column/op/value triples — callers never assemble
 * SQL text, and the Supabase adapter turns each filter into a parameterised
 * PostgREST predicate.
 */

export type { Filter, FilterOp, FilterValue, OrderSpec, UpsertOptions };

export type DbError = {
  message: string;
  code?: string | null;
  details?: string | null;
  hint?: string | null;
};

export type DbResult<T> = { ok: true; data: T } | { ok: false; error: DbError };

export function dbOk<T>(data: T): DbResult<T> {
  return { ok: true, data };
}

export function dbFail<T = never>(error: DbError): DbResult<T> {
  return { ok: false, error };
}

/** Reject an empty identifier rather than letting it reach a query builder. */
export function dbFailInvalid(what: string): DbResult<never> {
  return dbFail({ message: `invalid_argument:${what}`, code: "invalid_argument" });
}

export type SelectOptions = {
  columns?: string;
  filters?: readonly Filter[];
  order?: readonly OrderSpec[];
  limit?: number;
};

export type CountOptions = {
  filters?: readonly Filter[];
};

export type InsertOptions = {
  select?: string;
};

export interface TableQuery<T> {
  select(options?: SelectOptions): Promise<DbResult<T[]>>;
  count(options?: CountOptions): Promise<DbResult<number>>;
  insert(rows: readonly Record<string, unknown>[], options?: InsertOptions): Promise<DbResult<T[]>>;
  upsert(
    rows: readonly Record<string, unknown>[],
    options: UpsertOptions,
  ): Promise<DbResult<T[]>>;
  update(
    patch: Record<string, unknown>,
    filters: readonly Filter[],
  ): Promise<DbResult<T[]>>;
}

export interface QueryClient {
  table<T>(name: string): TableQuery<T>;
  /** Calls a server-side PostgreSQL function. Result shape is validated by the caller. */
  call<T>(fn: string, args: Record<string, unknown>): Promise<DbResult<T>>;
}
