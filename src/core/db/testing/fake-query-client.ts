import {
  dbFail,
  dbOk,
  type DbResult,
  type Filter,
  type QueryClient,
  type SelectOptions,
  type TableQuery,
  type UpsertOptions,
} from "../query-client";

/**
 * Test double for the database port. It implements the same semantics the SQL
 * schema enforces where repositories rely on them: natural-key upserts, filter
 * comparisons, and the two RPCs used by delivery code.
 *
 * It is not a Postgres emulator — actual constraint enforcement is covered by
 * `migrations.test.ts`, which runs the real SQL.
 */

type Row = Record<string, unknown>;

function compare(left: unknown, right: unknown): number {
  if (typeof left === "number" && typeof right === "number") return left - right;
  return String(left).localeCompare(String(right));
}

function matches(row: Row, filters: readonly Filter[]): boolean {
  return filters.every((filter) => {
    const value = row[filter.column];
    switch (filter.op) {
      case "eq":
        return value === filter.value;
      case "neq":
        return value !== filter.value;
      case "gt":
        return compare(value, filter.value) > 0;
      case "gte":
        return compare(value, filter.value) >= 0;
      case "lt":
        return compare(value, filter.value) < 0;
      case "lte":
        return compare(value, filter.value) <= 0;
      case "in":
        return (
          Array.isArray(filter.value) &&
          (filter.value as readonly unknown[]).includes(value)
        );
      case "is":
        return value === filter.value;
    }
  });
}

export type FakeDatabase = {
  client: QueryClient;
  tables: Map<string, Row[]>;
  rows: (table: string) => Row[];
};

export function createFakeQueryClient(
  seed: Record<string, Row[]> = {},
  options: { now?: () => Date } = {},
): FakeDatabase {
  const clock = options.now ?? (() => new Date());
  const tables = new Map<string, Row[]>();
  for (const [name, seeded] of Object.entries(seed)) {
    tables.set(name, seeded.map((row) => ({ ...row })));
  }

  const rows = (name: string): Row[] => {
    const existing = tables.get(name);
    if (existing) return existing;
    const created: Row[] = [];
    tables.set(name, created);
    return created;
  };

  let sequence = 0;
  const nextId = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
  const stamp = () => clock().toISOString();

  function ordered(list: Row[], order: SelectOptions["order"]): Row[] {
    if (!order || order.length === 0) return list;
    return [...list].sort((a, b) => {
      for (const spec of order) {
        const result = compare(a[spec.column], b[spec.column]);
        if (result !== 0) return spec.ascending === false ? -result : result;
      }
      return 0;
    });
  }

  /** Emulates the column defaults of the real tables (the fake must not invent fewer). */
  function defaultsFor(name: string): Row {
    const createdAt = stamp();
    switch (name) {
      case "items":
        return {
          source_id: null,
          external_id: null,
          summary: null,
          body_excerpt: null,
          language: "en",
          category: null,
          tags: [],
          published_at: null,
          fetched_at: createdAt,
          deadline: null,
          ai_enriched: false,
          ai_provider: null,
          ai_model: null,
          cluster_id: null,
        };
      case "item_modules":
        return {
          score: 0,
          score_breakdown: null,
          priority_class: null,
          eligibility_status: null,
          eligibility_verdicts: [],
          manual_review_status: "none",
          manual_review_note: null,
          status: "active",
          first_seen_run: null,
          last_scored_at: null,
        };
      case "runs":
        return {
          status: "running",
          finished_at: null,
          sources_ok: 0,
          sources_failed: 0,
          items_new: 0,
          items_updated: 0,
          items_skipped: 0,
          catchup_days: 0,
          ai_calls: 0,
          ai_fallbacks: 0,
          degradation_notice: null,
          error: null,
          stats: {},
        };
      case "deliveries":
        return {
          slot: 0,
          status: "pending",
          item_ids: [],
          message_ids: [],
          attempt: 0,
          lease_owner: null,
          lease_expires_at: null,
          claimed_at: null,
          sent_at: null,
          failed_at: null,
          unknown_at: null,
          resolved_at: null,
          error: null,
          degradation_notice: null,
        };
      case "ai_usage":
        return {
          module: null,
          provider: null,
          model: null,
          prompt_chars: null,
          output_chars: null,
          tokens_in: null,
          tokens_out: null,
          latency_ms: null,
          ok: false,
          error_code: null,
          attempt_kind: "initial",
        };
      case "subscriptions":
        return { is_enabled: true, delivery_mode: "push" };
      case "owner_settings":
        return {
          id: "owner",
          age: 17,
          country: "NP",
          payout_methods: [],
          notifications_enabled: true,
          deliveries_per_day: 1,
          delivery_times: ["06:00"],
          timezone: "Asia/Kathmandu",
          earning_collection_enabled: true,
          earning_collection_time: "05:00",
          career_collection_enabled: true,
          career_collection_time: "05:05",
          news_collection_enabled: true,
          news_collection_time: "05:15",
        };
      case "dashboard_login_attempts":
        return { succeeded: false };
      case "news_details":
        return {
          headline_en: null,
          headline_ne: null,
          summary_en: null,
          summary_ne: null,
          publisher: null,
          published_at: null,
          headline_en_ai: null,
          headline_ne_ai: null,
          summary_en_ai: null,
          summary_ne_ai: null,
          category_ai: null,
          ai_enriched: false,
          ai_provider: null,
          ai_model: null,
          ai_prompt_version: null,
          topic: null,
          topic_group: null,
        };
      case "news_clusters":
        return {
          first_seen_at: createdAt,
          item_count: 0,
          lead_item_id: null,
          topic: null,
          topic_group: null,
          last_seen_at: null,
        };
      case "news_briefs":
        return { payload: {}, item_ids: [] };
      case "sources":
        return {
          kind: "rss",
          parser_key: null,
          language: "en",
          trust: 50,
          is_enabled: true,
          fetch_order: 100,
          last_fetched_at: null,
          last_status: null,
          last_error: null,
          failure_count: 0,
          etag: null,
          last_modified: null,
          platform: "",
          notes: "",
          category_hint: null,
          settings: {},
          archived_at: null,
          last_success_at: null,
          last_item_count: 0,
          is_owner_added: false,
        };
      case "source_checks":
        return { http_status: null, error: null, item_count: 0, duration_ms: 0 };
      case "source_changes":
        return { source_id: null, actor: "owner", changes: {} };
      case "item_feedback":
        return { note: null };
      default:
        return {};
    }
  }

  function table<T>(name: string): TableQuery<T> {
    return {
      async select(selectOptions = {}) {
        let list = rows(name).filter((row) => matches(row, selectOptions.filters ?? []));
        list = ordered(list, selectOptions.order);
        if (typeof selectOptions.limit === "number") list = list.slice(0, selectOptions.limit);
        return dbOk(list.map((row) => ({ ...row }) as T));
      },

      async count(countOptions = {}) {
        return dbOk(rows(name).filter((row) => matches(row, countOptions.filters ?? [])).length);
      },

      async insert(incoming) {
        const created = incoming.map((row) => ({
          ...defaultsFor(name),
          id: nextId(),
          created_at: stamp(),
          updated_at: stamp(),
          ...row,
        }));
        rows(name).push(...created);
        return dbOk(created.map((row) => ({ ...row }) as T));
      },

      async upsert(incoming: readonly Row[], upsertOptions: UpsertOptions) {
        const conflict = upsertOptions.onConflict.split(",").map((column) => column.trim());
        const written: Row[] = [];

        for (const row of incoming) {
          const existing = rows(name).find((candidate) =>
            conflict.every((column) => candidate[column] === row[column]),
          );

          if (!existing) {
            const created = {
              ...defaultsFor(name),
              id: nextId(),
              created_at: stamp(),
              updated_at: stamp(),
              ...row,
            };
            rows(name).push(created);
            written.push(created);
          } else if (!upsertOptions.ignoreDuplicates) {
            Object.assign(existing, row, { updated_at: stamp() });
            written.push(existing);
          }
        }

        return dbOk(written.map((row) => ({ ...row }) as T));
      },

      async update(patch, filters) {
        const updated = rows(name).filter((row) => matches(row, filters));
        for (const row of updated) Object.assign(row, patch, { updated_at: stamp() });
        return dbOk(updated.map((row) => ({ ...row }) as T));
      },
    };
  }

  function claimDelivery(args: Record<string, unknown>): DbResult<Row[]> {
    const list = rows("deliveries");
    const chatId = args.p_chat_id;
    const moduleId = args.p_module;
    const runKey = args.p_run_key;
    const slot = Number(args.p_slot ?? 0);

    let row = list.find(
      (candidate) =>
        candidate.chat_id === chatId &&
        candidate.module === moduleId &&
        candidate.run_key === runKey &&
        Number(candidate.slot ?? 0) === slot,
    );

    if (!row) {
      row = {
        ...defaultsFor("deliveries"),
        id: nextId(),
        chat_id: chatId,
        module: moduleId,
        run_key: runKey,
        slot,
        created_at: stamp(),
        updated_at: stamp(),
      };
      list.push(row);
    }

    const claimable =
      (row.status === "pending" || row.status === "failed") && row.lease_expires_at == null;
    if (!claimable) return dbOk([]);

    const leaseMs = Number(args.p_lease_ms);
    Object.assign(row, {
      status: "sending",
      attempt: Number(row.attempt ?? 0) + 1,
      lease_owner: args.p_lease_owner,
      lease_expires_at: new Date(clock().getTime() + leaseMs).toISOString(),
      claimed_at: stamp(),
      error: null,
      updated_at: stamp(),
    });

    return dbOk([{ ...row }]);
  }

  function expireLeases(args: Record<string, unknown>): DbResult<number> {
    const at = new Date(String(args.p_now ?? stamp()));
    let expired = 0;

    for (const row of rows("deliveries")) {
      if (row.status !== "sending" || !row.lease_expires_at) continue;
      if (new Date(String(row.lease_expires_at)).getTime() >= at.getTime()) continue;

      Object.assign(row, {
        status: "unknown",
        unknown_at: at.toISOString(),
        lease_owner: null,
        lease_expires_at: null,
        error: row.error ?? "lease expired before Telegram confirmation",
        updated_at: at.toISOString(),
      });
      expired += 1;
    }

    return dbOk(expired);
  }

  /**
   * Emulates `reserve_ai_attempt()`: count the window, then insert, only while
   * under the cap. The real function does both in one transaction under an
   * advisory lock; here calls are sequential, so the ordering is enough.
   */
  function reserveAiAttempt(args: Record<string, unknown>): DbResult<Row[]> {
    const max = Number(args.p_max_attempts ?? 0);
    if (!Number.isFinite(max) || max < 0) {
      return dbFail({ message: "invalid_argument:p_max_attempts", code: "invalid_argument" });
    }
    if (max === 0) return dbOk([]);

    const from = new Date(String(args.p_window_start)).getTime();
    const to = new Date(String(args.p_window_end)).getTime();
    const used = rows("ai_usage").filter((row) => {
      const at = new Date(String(row.created_at)).getTime();
      return at >= from && at < to;
    }).length;
    if (used >= max) return dbOk([]);

    const created: Row = {
      ...defaultsFor("ai_usage"),
      id: nextId(),
      task: args.p_task,
      module: args.p_module ?? null,
      provider: args.p_provider ?? null,
      model: args.p_model ?? null,
      prompt_chars: args.p_prompt_chars ?? null,
      attempt_kind: args.p_attempt_kind ?? "initial",
      ok: false,
      error_code: "attempt",
      created_at: stamp(),
      updated_at: stamp(),
    };
    rows("ai_usage").push(created);
    return dbOk([{ ...created }]);
  }

  const client: QueryClient = {
    table,
    async call<T>(fn: string, args: Record<string, unknown>): Promise<DbResult<T>> {
      if (fn === "reserve_ai_attempt") {
        return reserveAiAttempt(args) as unknown as DbResult<T>;
      }
      if (fn === "claim_delivery") return claimDelivery(args) as unknown as DbResult<T>;
      if (fn === "expire_stale_delivery_leases") return expireLeases(args) as unknown as DbResult<T>;
      return dbFail({ message: `unknown_rpc:${fn}` }) as unknown as DbResult<T>;
    },
  };

  return { client, tables, rows };
}
