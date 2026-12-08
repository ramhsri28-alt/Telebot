import { createClient } from "@supabase/supabase-js";
import {
  dbFail,
  dbOk,
  type DbResult,
  type Filter,
  type QueryClient,
  type TableQuery,
} from "./query-client";
import { isEmptyInFilter, type UpsertOptions } from "./query-types";

/**
 * The only adapter that knows Supabase exists. PostgREST builders are thenable
 * and chainable, which is awkward to type by hand; the cast is confined here and
 * every row that leaves a repository is validated by the Zod row schemas.
 */

type PostgrestError = {
  message: string;
  code?: string | null;
  details?: string | null;
  hint?: string | null;
};

type PostgrestResponse = {
  data: unknown;
  error: PostgrestError | null;
  count?: number | null;
};

type Builder = PromiseLike<PostgrestResponse> & {
  select(columns?: string, options?: { count?: "exact"; head?: boolean }): Builder;
  insert(rows: unknown): Builder;
  upsert(rows: unknown, options?: { onConflict?: string; ignoreDuplicates?: boolean }): Builder;
  update(patch: unknown): Builder;
  eq(column: string, value: unknown): Builder;
  neq(column: string, value: unknown): Builder;
  gt(column: string, value: unknown): Builder;
  gte(column: string, value: unknown): Builder;
  lt(column: string, value: unknown): Builder;
  lte(column: string, value: unknown): Builder;
  in(column: string, values: readonly unknown[]): Builder;
  is(column: string, value: unknown): Builder;
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): Builder;
  limit(count: number): Builder;
};

const EMPTY_FILTER = Symbol("empty-filter");

function applyFilters(builder: Builder, filters: readonly Filter[]): Builder | typeof EMPTY_FILTER {
  let current = builder;
  for (const filter of filters) {
    if (isEmptyInFilter(filter)) return EMPTY_FILTER;
    const values = filter.value;
    switch (filter.op) {
      case "eq":
        current = current.eq(filter.column, values);
        break;
      case "neq":
        current = current.neq(filter.column, values);
        break;
      case "gt":
        current = current.gt(filter.column, values);
        break;
      case "gte":
        current = current.gte(filter.column, values);
        break;
      case "lt":
        current = current.lt(filter.column, values);
        break;
      case "lte":
        current = current.lte(filter.column, values);
        break;
      case "in":
        current = current.in(filter.column, Array.isArray(values) ? values : [values]);
        break;
      case "is":
        current = current.is(filter.column, values);
        break;
    }
  }
  return current;
}

function toResult<T>(response: PostgrestResponse): DbResult<T> {
  if (response.error) {
    return dbFail({
      message: response.error.message,
      code: response.error.code ?? null,
      details: response.error.details ?? null,
      hint: response.error.hint ?? null,
    });
  }
  return dbOk(response.data as T);
}

export function createSupabaseQueryClient(options: {
  url: string;
  serviceRoleKey: string;
}): QueryClient {
  const client = createClient(options.url, options.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { "x-application-name": "personal-opportunity-finder" } },
  });

  function tableQuery<T>(name: string): TableQuery<T> {
    const builder = () => client.from(name) as unknown as Builder;

    return {
      async select(selectOptions = {}) {
        // A PostgrestQueryBuilder (`client.from(table)`) only exposes filters once a
        // statement has been chosen, so `select` must come before `eq`/`is`/`in`.
        // Applying filters to the bare builder throws "eq is not a function" at runtime.
        const filtered = applyFilters(
          builder().select(selectOptions.columns ?? "*"),
          selectOptions.filters ?? [],
        );
        if (filtered === EMPTY_FILTER) return dbOk<T[]>([]);

        let query = filtered;
        for (const order of selectOptions.order ?? []) {
          query = query.order(order.column, {
            ascending: order.ascending ?? true,
            nullsFirst: order.nullsFirst,
          });
        }
        if (typeof selectOptions.limit === "number") query = query.limit(selectOptions.limit);

        return toResult<T[]>(await query);
      },

      async count(countOptions = {}) {
        const filtered = applyFilters(
          builder().select("*", { count: "exact", head: true }),
          countOptions.filters ?? [],
        );
        if (filtered === EMPTY_FILTER) return dbOk(0);

        const response = await filtered;
        if (response.error) return toResult<number>(response);
        return dbOk(response.count ?? 0);
      },

      async insert(rows, insertOptions = {}) {
        const query = builder()
          .insert(rows as unknown)
          .select(insertOptions.select ?? "*");
        return toResult<T[]>(await query);
      },

      async upsert(rows: readonly Record<string, unknown>[], upsertOptions: UpsertOptions) {
        const query = builder()
          .upsert(rows as unknown, {
            onConflict: upsertOptions.onConflict,
            ignoreDuplicates: upsertOptions.ignoreDuplicates ?? false,
          })
          .select(upsertOptions.select ?? "*");
        return toResult<T[]>(await query);
      },

      async update(patch, filters) {
        const filtered = applyFilters(builder().update(patch as unknown), filters);
        if (filtered === EMPTY_FILTER) return dbOk<T[]>([]);

        const query = filtered.select("*");
        return toResult<T[]>(await query);
      },
    };
  }

  return {
    table: tableQuery,
    async call<T>(fn: string, args: Record<string, unknown>): Promise<DbResult<T>> {
      const response = (await (
        client.rpc(fn, args) as unknown as PromiseLike<PostgrestResponse>
      )) as PostgrestResponse;
      return toResult<T>(response);
    },
  };
}
