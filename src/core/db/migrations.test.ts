import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Executes the real migration SQL against an in-process Postgres (PGlite/WASM).
 * No Supabase project, credentials or network are required — and no hosted
 * database is touched. This is what proves the constraints, not a mock.
 */

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

const PASS_VERDICTS = JSON.stringify([
  { gate: "age", verdict: "pass", reason: "no minimum age stated" },
  { gate: "country", verdict: "pass", reason: "worldwide remote" },
  { gate: "payment", verdict: "pass", reason: "eSewa payout supported" },
]);

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
}

async function applyMigrations(target: PGlite): Promise<string[]> {
  const files = migrationFiles();
  for (const file of files) {
    await target.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
  }
  return files;
}

let db: PGlite;

async function insertItem(hash: string, title: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.items (url, canonical_url, url_hash, identity_key, title, title_norm)
     values ($1, $1, $2, $2, $3, lower($3))
     returning id`,
    [`https://example.com/${hash.slice(0, 8)}`, hash, title],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error("item insert returned no id");
  return id;
}

beforeAll(async () => {
  db = new PGlite();
  await applyMigrations(db);
  // Second pass: every migration must be safe to re-run.
  await applyMigrations(db);
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe("migrations", () => {
  it("contains ordered migration files and applies them twice without error", () => {
    const files = migrationFiles();
    expect(files.length).toBeGreaterThanOrEqual(7);
    expect(files).toEqual([...files].sort());
  });

  it("enables RLS on every public table and leaves no permissive policy", async () => {
    const { rows } = await db.query<{ name: string; rls: boolean }>(
      `select c.relname as name, c.relrowsecurity as rls
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
        order by c.relname`,
    );

    expect(rows.length).toBe(21);
    expect(rows.filter((row) => !row.rls)).toEqual([]);

    const policies = await db.query<{ count: number }>(
      `select count(*)::int as count from pg_policies where schemaname = 'public'`,
    );
    expect(policies.rows[0]?.count).toBe(0);
  });

  it("grants service_role privileges while keeping anon out", async () => {
    const tables = await db.query<{ count: number }>(
      `select count(*)::int as count
         from information_schema.role_table_grants
        where grantee = 'service_role' and table_schema = 'public' and privilege_type = 'SELECT'`,
    );
    expect(tables.rows[0]?.count).toBeGreaterThanOrEqual(21);

    const rpc = await db.query<{ allowed: boolean }>(
      `select has_function_privilege('service_role',
         'public.claim_delivery(bigint,text,date,integer,text,integer)', 'execute') as allowed`,
    );
    expect(rpc.rows[0]?.allowed).toBe(true);

    const anon = await db.query<{ allowed: boolean }>(
      `select has_table_privilege('anon', 'public.items', 'select') as allowed`,
    );
    expect(anon.rows[0]?.allowed).toBe(false);

    const anonRpc = await db.query<{ allowed: boolean }>(
      `select has_function_privilege('anon',
         'public.claim_delivery(bigint,text,date,integer,text,integer)', 'execute') as allowed`,
    );
    expect(anonRpc.rows[0]?.allowed).toBe(false);
  });

  it("protects news_details with RLS and role grants", async () => {
    const rls = await db.query<{ rls: boolean }>(
      `select c.relrowsecurity as rls
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = 'news_details'`,
    );
    expect(rls.rows[0]?.rls).toBe(true);

    const anon = await db.query<{ allowed: boolean }>(
      `select has_table_privilege('anon', 'public.news_details', 'select') as allowed`,
    );
    expect(anon.rows[0]?.allowed).toBe(false);

    const authenticated = await db.query<{ allowed: boolean }>(
      `select has_table_privilege('authenticated', 'public.news_details', 'select') as allowed`,
    );
    expect(authenticated.rows[0]?.allowed).toBe(false);

    const service = await db.query<{ allowed: boolean }>(
      `select has_table_privilege('service_role', 'public.news_details', 'select') as allowed`,
    );
    expect(service.rows[0]?.allowed).toBe(true);
  });

  it("stores one news detail row per item and enforces category and URL rules", async () => {
    const itemId = await insertItem("1".repeat(64), "Nepal budget passes parliament");

    await db.query(
      `insert into public.news_details
         (item_id, category, headline_en, headline_ne, summary_en, summary_ne,
          publisher, source_url, published_at)
       values ($1, 'nepal', 'Nepal budget passes parliament', 'नेपालको बजेट संसदबाट पारित',
               'The budget was passed.', 'बजेट पारित भयो।', 'Kantipur',
               'https://example.com/news/1', now())`,
      [itemId],
    );

    const stored = await db.query<{ count: number; category: string; headline_ne: string }>(
      `select count(*)::int as count, min(category) as category, min(headline_ne) as headline_ne
         from public.news_details where item_id = $1`,
      [itemId],
    );
    expect(stored.rows[0]?.count).toBe(1);
    expect(stored.rows[0]?.category).toBe("nepal");
    expect(stored.rows[0]?.headline_ne).toContain("बजेट");

    // 1:1 — a second detail row for the same item is impossible.
    await expect(
      db.query(
        `insert into public.news_details (item_id, category, headline_en, source_url)
         values ($1, 'world', 'Another headline', 'https://example.com/news/1b')`,
        [itemId],
      ),
    ).rejects.toThrow();

    const other = await insertItem("2".repeat(64), "Another item");

    // Category allow-list.
    await expect(
      db.query(
        `insert into public.news_details (item_id, category, headline_en, source_url)
         values ($1, 'sports', 'Headline', 'https://example.com/news/2')`,
        [other],
      ),
    ).rejects.toThrow();

    // A non-http source and a detail with no headline are rejected.
    await expect(
      db.query(
        `insert into public.news_details (item_id, category, headline_en, source_url)
         values ($1, 'world', 'Headline', 'ftp://example.com/x')`,
        [other],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(
        `insert into public.news_details (item_id, category, source_url)
         values ($1, 'world', 'https://example.com/news/3')`,
        [other],
      ),
    ).rejects.toThrow();

    // Cascade: deleting the item removes its detail row.
    await db.query(`delete from public.items where id = $1`, [itemId]);
    const afterDelete = await db.query<{ count: number }>(
      `select count(*)::int as count from public.news_details where item_id = $1`,
      [itemId],
    );
    expect(afterDelete.rows[0]?.count).toBe(0);
  });

  it("adds optional, provenance-labelled AI columns to news_details", async () => {
    const itemId = await insertItem("3".repeat(64), "Nepal budget passes parliament again");

    await db.query(
      `insert into public.news_details (item_id, category, headline_en, source_url)
       values ($1, 'nepal', 'Nepal budget passes parliament again', 'https://example.com/news/ai-1')`,
      [itemId],
    );

    // Without AI the columns stay null and `ai_enriched` is false by default.
    const initial = await db.query<{
      ai_enriched: boolean;
      headline_ne_ai: string | null;
      category_ai: string | null;
    }>(
      `select ai_enriched, headline_ne_ai, category_ai
         from public.news_details where item_id = $1`,
      [itemId],
    );
    expect(initial.rows[0]?.ai_enriched).toBe(false);
    expect(initial.rows[0]?.headline_ne_ai).toBeNull();
    expect(initial.rows[0]?.category_ai).toBeNull();

    // AI output lives beside the source text, never instead of it.
    await db.query(
      `update public.news_details
          set headline_ne_ai = 'नेपालको बजेट संसदबाट पारित',
              category_ai = 'nepal',
              ai_enriched = true,
              ai_provider = 'openai-compatible',
              ai_model = 'some-model',
              ai_prompt_version = 'news-enrich.v1'
        where item_id = $1`,
      [itemId],
    );

    const stored = await db.query<{ headline_en: string; headline_ne: string | null }>(
      `select headline_en, headline_ne from public.news_details where item_id = $1`,
      [itemId],
    );
    expect(stored.rows[0]?.headline_en).toBe("Nepal budget passes parliament again");
    expect(stored.rows[0]?.headline_ne).toBeNull();

    // Provenance is mandatory once a row claims AI enrichment.
    await expect(
      db.query(
        `update public.news_details set ai_provider = null, ai_model = null where item_id = $1`,
        [itemId],
      ),
    ).rejects.toThrow();

    // The AI category obeys the same allow-list as the deterministic one.
    await expect(
      db.query(`update public.news_details set category_ai = 'sports' where item_id = $1`, [itemId]),
    ).rejects.toThrow();
  });

  it("keeps item identity global while allowing two module memberships", async () => {
    const itemId = await insertItem(HASH_A, "Paid internship with stipend");

    for (const moduleId of ["earning", "career"]) {
      await db.query(
        `insert into public.item_modules (item_id, module, eligibility_status, eligibility_verdicts)
         values ($1, $2, 'directly_eligible', $3::jsonb)`,
        [itemId, moduleId, PASS_VERDICTS],
      );
    }

    const { rows } = await db.query<{ count: number }>(
      `select count(*)::int as count from public.item_modules where item_id = $1`,
      [itemId],
    );
    expect(rows[0]?.count).toBe(2);

    // Same natural key again: rejected, so one URL is one item.
    await expect(insertItem(HASH_A, "Duplicate of the same URL")).rejects.toThrow();
  });

  it("rejects a second membership row for the same item and module", async () => {
    const itemId = await insertItem(HASH_B, "Freelance bug fix");
    await db.query(
      `insert into public.item_modules (item_id, module, eligibility_status, eligibility_verdicts)
       values ($1, 'earning', 'directly_eligible', $2::jsonb)`,
      [itemId, PASS_VERDICTS],
    );

    await expect(
      db.query(
        `insert into public.item_modules (item_id, module, eligibility_status, eligibility_verdicts)
         values ($1, 'earning', 'directly_eligible', $2::jsonb)`,
        [itemId, PASS_VERDICTS],
      ),
    ).rejects.toThrow();
  });

  it("requires a degradation notice before a partial run can exist", async () => {
    await expect(
      db.query(
        `insert into public.runs (module, run_key, status, finished_at)
         values ('news', '2026-12-04', 'partial', now())`,
      ),
    ).rejects.toThrow();

    await db.query(
      `insert into public.runs (module, run_key, status, finished_at, degradation_notice)
       values ('news', '2026-12-04', 'partial', now(), '2 of 7 sources failed')`,
    );

    // One run row per module per Nepal day, however often the route fires.
    await expect(
      db.query(
        `insert into public.runs (module, run_key, status, finished_at)
         values ('news', '2026-12-04', 'ok', now())`,
      ),
    ).rejects.toThrow();

    // A finished status needs a finish timestamp.
    await expect(
      db.query(
        `insert into public.runs (module, run_key, status) values ('news', '2026-12-05', 'ok')`,
      ),
    ).rejects.toThrow();
  });

  it("refuses `sent` without Telegram confirmation", async () => {
    const inserted = await db.query<{ id: string }>(
      `insert into public.deliveries (chat_id, module, run_key, status, attempt)
       values (7, 'news', '2026-12-05', 'pending', 1)
       returning id`,
    );
    const id = inserted.rows[0]?.id;
    expect(id).toBeTruthy();

    await expect(
      db.query(`update public.deliveries set status = 'sent', sent_at = now() where id = $1`, [id]),
    ).rejects.toThrow();

    await db.query(
      `update public.deliveries
          set status = 'sent', sent_at = now(), message_ids = array[11]::bigint[]
        where id = $1`,
      [id],
    );

    const confirmed = await db.query<{ status: string; message_ids: number[] }>(
      `select status, message_ids from public.deliveries where id = $1`,
      [id],
    );
    expect(confirmed.rows[0]?.status).toBe("sent");
    expect(confirmed.rows[0]?.message_ids).toEqual([11]);
  });

  it("allows exactly one delivery claim per chat, module and day", async () => {
    await expect(
      db.query(
        `insert into public.deliveries (chat_id, module, run_key, status)
         values (7, 'news', '2026-12-05', 'pending')`,
      ),
    ).rejects.toThrow();
  });

  it("grants one lease at a time and escalates a dead lease to unknown", async () => {
    const first = await db.query<{ status: string; attempt: number }>(
      `select status, attempt from public.claim_delivery(9, 'earning', '2026-12-06', 120000, 'worker-a', 0)`,
    );
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0]?.status).toBe("sending");
    expect(first.rows[0]?.attempt).toBe(1);

    const second = await db.query(
      `select id from public.claim_delivery(9, 'earning', '2026-12-06', 120000, 'worker-b', 0)`,
    );
    expect(second.rows).toHaveLength(0);

    // Simulate a crash: the lease outlives its window with no Telegram answer.
    await db.query(
      `update public.deliveries
          set lease_expires_at = now() - interval '1 second'
        where chat_id = 9 and module = 'earning' and run_key = '2026-12-06'`,
    );

    const expired = await db.query<{ expired: number }>(
      `select public.expire_stale_delivery_leases(now()) as expired`,
    );
    expect(expired.rows[0]?.expired).toBe(1);

    const afterCrash = await db.query<{ status: string; error: string | null }>(
      `select status, error from public.deliveries
        where chat_id = 9 and module = 'earning' and run_key = '2026-12-06'`,
    );
    expect(afterCrash.rows[0]?.status).toBe("unknown");
    expect(afterCrash.rows[0]?.error).toBeTruthy();

    // An ambiguous outcome is never re-claimed automatically.
    const third = await db.query(
      `select id from public.claim_delivery(9, 'earning', '2026-12-06', 120000, 'worker-c', 0)`,
    );
    expect(third.rows).toHaveLength(0);
  });

  it("claims once per slot, so one Nepal day can be delivered twice", async () => {
    const first = await db.query<{ slot: number; status: string }>(
      `select slot, status from public.claim_delivery(11, 'earning', '2026-12-07', 120000, 'worker-a', 0)`,
    );
    expect(first.rows[0]?.slot).toBe(0);
    expect(first.rows[0]?.status).toBe("sending");

    // The same slot is never claimed twice…
    const again = await db.query(
      `select id from public.claim_delivery(11, 'earning', '2026-12-07', 120000, 'worker-b', 0)`,
    );
    expect(again.rows).toHaveLength(0);

    // …but the second slot of the same day is a separate message.
    const second = await db.query<{ slot: number; status: string }>(
      `select slot, status from public.claim_delivery(11, 'earning', '2026-12-07', 120000, 'worker-b', 1)`,
    );
    expect(second.rows[0]?.slot).toBe(1);
    expect(second.rows[0]?.status).toBe("sending");

    await expect(
      db.query(
        `insert into public.deliveries (chat_id, module, run_key, slot, status)
         values (11, 'earning', '2026-12-07', 1, 'pending')`,
      ),
    ).rejects.toThrow();
  });

  it("constrains owner settings to a valid Nepal-time schedule", async () => {
    await db.query(
      `update public.owner_settings
          set age = 18, delivery_times = array['05:00'], deliveries_per_day = 1
        where id = 'owner'`,
    );

    const stored = await db.query<{ age: number; delivery_times: string[]; timezone: string }>(
      `select age, delivery_times, timezone from public.owner_settings where id = 'owner'`,
    );
    expect(stored.rows[0]?.age).toBe(18);
    expect(stored.rows[0]?.delivery_times).toEqual(["05:00"]);
    expect(stored.rows[0]?.timezone).toBe("Asia/Kathmandu");

    // A second row is impossible: this setting is a singleton.
    await expect(
      db.query(`insert into public.owner_settings (id, age) values ('other', 30)`),
    ).rejects.toThrow();

    // Age outside 13–120, more times than deliveries, and a malformed hour all fail.
    await expect(db.query(`update public.owner_settings set age = 12`)).rejects.toThrow();
    await expect(
      db.query(
        `update public.owner_settings set delivery_times = array['06:00','18:00'], deliveries_per_day = 1`,
      ),
    ).rejects.toThrow();
    await expect(
      db.query(`update public.owner_settings set delivery_times = array['25:00']`),
    ).rejects.toThrow();
  });

  it("never turns an unknown gate into ineligible, and requires a manual-review state", async () => {
    const unknownVerdicts = JSON.stringify([
      { gate: "age", verdict: "unknown", reason: "no age stated" },
      { gate: "country", verdict: "pass", reason: "Nepal listed" },
      { gate: "payment", verdict: "unknown", reason: "payout not described" },
    ]);

    const itemId = await insertItem("c".repeat(64), "Remote microtask");

    // The unknown case is stored as needs_confirmation, not as a rejection.
    await db.query(
      `insert into public.item_modules (item_id, module, eligibility_status, eligibility_verdicts)
       values ($1, 'earning', 'needs_confirmation', $2::jsonb)`,
      [itemId, unknownVerdicts],
    );
    await expect(
      db.query(
        `insert into public.item_modules (item_id, module, eligibility_status, eligibility_verdicts)
         values ($1, 'earning', 'ineligible', $2::jsonb)`,
        [itemId, unknownVerdicts],
      ),
    ).rejects.toThrow();

    const noAge = await insertItem("d".repeat(64), "Unlabelled gig");
    await expect(
      db.query(
        `insert into public.item_modules (item_id, module, eligibility_status, eligibility_verdicts)
         values ($1, 'earning', 'directly_eligible', $2::jsonb)`,
        [
          noAge,
          JSON.stringify([
            { gate: "age", verdict: "pass", reason: "ok" },
            { gate: "country", verdict: "pass", reason: "ok" },
          ]),
        ],
      ),
    ).rejects.toThrow();

    // An active opportunity membership needs a verdict; a candidate may exist
    // before evaluation (Stage 3 decision), and content modules must not carry one.
    const unset = await insertItem("e".repeat(64), "Unscored gig");
    await expect(
      db.query(`insert into public.item_modules (item_id, module) values ($1, 'earning')`, [unset]),
    ).rejects.toThrow();
    const candidateItem = await insertItem("f".repeat(64), "Unevaluated candidate");
    await expect(
      db.query(
        `insert into public.item_modules (item_id, module, status) values ($1, 'earning', 'candidate')`,
        [candidateItem],
      ),
    ).resolves.toBeDefined();
    await expect(
      db.query(
        `insert into public.item_modules (item_id, module, eligibility_status)
         values ($1, 'news', 'needs_confirmation')`,
        [unset],
      ),
    ).rejects.toThrow();

    // The manual-review state is a first-class status.
    await db.query(
      `insert into public.item_modules
         (item_id, module, eligibility_status, eligibility_verdicts, manual_review_status, manual_review_note)
       values ($1, 'earning', 'manual_review', $2::jsonb, 'pending', 'owner to check payout terms')`,
      [unset, unknownVerdicts],
    );
  });

  it("counts every AI attempt, including failures, in the budget window", async () => {
    await db.query(
      `insert into public.ai_usage (module, task, provider, model, ok, error_code)
       values ('news', 'summarize', 'openai-compatible', 'm', false, 'timeout'),
              ('news', 'summarize', 'openai-compatible', 'm', true, null),
              ('news', 'summarize', 'openai-compatible', 'm', false, 'attempt')`,
    );

    const { rows } = await db.query<{ count: number }>(
      `select count(*)::int as count from public.ai_usage
        where created_at >= now() - interval '1 hour'
          and created_at <  now() + interval '1 hour'`,
    );
    expect(rows[0]?.count).toBe(3);
  });

  it("reserves AI budget atomically and refuses past the cap", async () => {
    const windowStart = "2026-11-01T00:00:00.000Z";
    const windowEnd = "2026-11-02T00:00:00.000Z";

    const reserve = (maxAttempts = 3) =>
      db.query<{ id: string; error_code: string; ok: boolean; prompt_chars: number }>(
        `select id, error_code, ok, prompt_chars
           from public.reserve_ai_attempt($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          windowStart,
          windowEnd,
          maxAttempts,
          "news",
          "budget_reservation_test",
          "openai-compatible",
          "some-model",
          42,
          "initial",
        ],
      );

    // A burst of reservations can never exceed the cap: the counter row is
    // incremented with `on conflict do update ... where used < limit`, so the
    // eight attempts serialise on that row instead of all seeing `used = 0`.
    const burst = await Promise.all(Array.from({ length: 8 }, () => reserve()));
    expect(burst.filter((result) => result.rows.length === 1)).toHaveLength(3);

    // The ledger row is written with `now()`, not the synthetic window start, so
    // count it by the task this test owns.
    const stored = await db.query<{ count: number }>(
      `select count(*)::int as count from public.ai_usage
        where task = 'budget_reservation_test'`,
    );
    expect(stored.rows[0]?.count).toBe(3);

    const counter = await db.query<{ used: number }>(
      `select used from public.ai_budget where window_start = $1`,
      [windowStart],
    );
    expect(counter.rows[0]?.used).toBe(3);

    // A reserved row is already a consumed attempt: `ok = false`, `attempt`.
    expect(burst.find((result) => result.rows[0])?.rows[0]).toMatchObject({
      error_code: "attempt",
      ok: false,
      prompt_chars: 42,
    });

    // Zero means "capped off", never "unlimited".
    const zero = await reserve(0);
    expect(zero.rows).toHaveLength(0);

    // A separate window has its own allowance.
    const nextDay = await db.query<{ id: string }>(
      `select id from public.reserve_ai_attempt($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        windowEnd,
        "2026-11-03T00:00:00.000Z",
        3,
        "news",
        "budget_reservation_test",
        "p",
        "m",
        1,
        "repair",
      ],
    );
    expect(nextDay.rows).toHaveLength(1);

    const grant = await db.query<{ allowed: boolean }>(
      `select has_function_privilege('service_role',
         'public.reserve_ai_attempt(timestamptz,timestamptz,integer,text,text,text,text,integer,text)',
         'execute') as allowed`,
    );
    expect(grant.rows[0]?.allowed).toBe(true);
  });

  it("stores a bounded rejection reason on a module membership", async () => {
    const itemId = await insertItem("9".repeat(64), "Listing with a decision reason");
    await db.query(
      `insert into public.item_modules (item_id, module, status, rejection_reason)
       values ($1, 'news', 'rejected', 'scam_request')`,
      [itemId],
    );
    const stored = await db.query<{ rejection_reason: string | null }>(
      `select rejection_reason from public.item_modules where item_id = $1 and module = 'news'`,
      [itemId],
    );
    expect(stored.rows[0]?.rejection_reason).toBe("scam_request");

    await expect(
      db.query(
        `update public.item_modules set rejection_reason = '' where item_id = $1 and module = 'news'`,
        [itemId],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(
        `update public.item_modules set rejection_reason = repeat('x', 121) where item_id = $1 and module = 'news'`,
        [itemId],
      ),
    ).rejects.toThrow();
  });

  it("keeps item aliases global and history events idempotent", async () => {
    const id = await insertItem("8".repeat(64), "Alias history item");
    await db.query(
      `insert into public.item_aliases (item_id, alias_url, alias_url_hash)
       values ($1, 'https://example.com/repost', $2)`,
      [id, "7".repeat(64)],
    );
    await expect(
      db.query(
        `insert into public.item_aliases (item_id, alias_url, alias_url_hash)
         values ($1, 'https://example.com/repost-2', $2)`,
        [id, "7".repeat(64)],
      ),
    ).rejects.toThrow();

    const event = `insert into public.item_events (item_id, module, event_type, run_key, event_key, details)
      values ($1, 'earning', 'seen', '2026-12-18', 'event-a', '{"status":"active"}'::jsonb)`;
    await db.query(event, [id]);
    await expect(db.query(event, [id])).rejects.toThrow();

    const aliasGrants = await db.query<{ allowed: boolean }>(
      `select has_table_privilege('service_role', 'public.item_aliases', 'select') as allowed`,
    );
    expect(aliasGrants.rows[0]?.allowed).toBe(true);
    const anon = await db.query<{ allowed: boolean }>(
      `select has_table_privilege('anon', 'public.item_events', 'select') as allowed`,
    );
    expect(anon.rows[0]?.allowed).toBe(false);
  });

  it("stores source management fields, checks and changes with server-only grants", async () => {
    const id = await db.query<{ id: string }>(
      `insert into public.sources (module, name, url, platform, notes, category_hint, settings, is_owner_added)
       values ('news', 'Owner feed', 'https://owner.example/feed.xml', 'Owner', 'added by owner', 'nepal', '{"lang":"en"}'::jsonb, true)
       returning id`,
    );
    const sourceId = id.rows[0]?.id;
    expect(sourceId).toBeTruthy();

    await db.query(
      `insert into public.source_checks (source_id, ok, http_status, item_count, duration_ms)
       values ($1, true, 200, 4, 120)`,
      [sourceId],
    );
    await db.query(
      `insert into public.source_changes (source_id, module, action, changes)
       values ($1, 'news', 'add', '{"url":"https://owner.example/feed.xml"}'::jsonb)`,
      [sourceId],
    );

    const stored = await db.query<{ platform: string; last_item_count: number; is_owner_added: boolean; archived_at: string | null }>(
      `select platform, last_item_count, is_owner_added, archived_at from public.sources where id = $1`,
      [sourceId],
    );
    expect(stored.rows[0]).toMatchObject({ platform: "Owner", last_item_count: 0, is_owner_added: true, archived_at: null });

    await expect(
      db.query(`update public.sources set category_hint = 'sports' where id = $1`, [sourceId]),
    ).rejects.toThrow();
    await expect(
      db.query(`update public.sources set settings = '[]'::jsonb where id = $1`, [sourceId]),
    ).rejects.toThrow();

    for (const table of ["source_checks", "source_changes"]) {
      const anon = await db.query<{ allowed: boolean }>(
        `select has_table_privilege('anon', 'public.${table}', 'select') as allowed`,
      );
      expect(anon.rows[0]?.allowed).toBe(false);
      const service = await db.query<{ allowed: boolean }>(
        `select has_table_privilege('service_role', 'public.${table}', 'select') as allowed`,
      );
      expect(service.rows[0]?.allowed).toBe(true);
    }
  });

  it("stores one current feedback row per chat, item and module with server-only grants", async () => {
    const itemId = await insertItem("6".repeat(64), "Feedback item");
    await db.query(
      `insert into public.item_feedback (chat_id, item_id, module, verdict)
       values (42, $1, 'earning', 'useful')`,
      [itemId],
    );
    await db.query(
      `update public.item_feedback set verdict = 'not_interested' where chat_id = 42 and item_id = $1 and module = 'earning'`,
      [itemId],
    );
    const stored = await db.query<{ count: number; verdict: string }>(
      `select count(*)::int as count, min(verdict) as verdict from public.item_feedback where item_id = $1`,
      [itemId],
    );
    expect(stored.rows[0]).toEqual({ count: 1, verdict: "not_interested" });

    await expect(
      db.query(
        `insert into public.item_feedback (chat_id, item_id, module, verdict)
         values (42, $1, 'earning', 'useful')`,
        [itemId],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(
        `insert into public.item_feedback (chat_id, item_id, module, verdict)
         values (42, $1, 'earning', 'bad_verdict')`,
        [itemId],
      ),
    ).rejects.toThrow();

    const anon = await db.query<{ allowed: boolean }>(
      `select has_table_privilege('anon', 'public.item_feedback', 'select') as allowed`,
    );
    expect(anon.rows[0]?.allowed).toBe(false);
    const service = await db.query<{ allowed: boolean }>(
      `select has_table_privilege('service_role', 'public.item_feedback', 'select') as allowed`,
    );
    expect(service.rows[0]?.allowed).toBe(true);
  });

  it("prunes resolved operations only, keeping unresolved deliveries", async () => {
    await db.query(
      `insert into public.deliveries
         (chat_id, module, run_key, status, sent_at, message_ids, attempt, created_at)
       values (11, 'news', '2026-01-01', 'sent', now(), array[1]::bigint[], 1, now() - interval '120 days')`,
    );
    await db.query(
      `insert into public.deliveries
         (chat_id, module, run_key, status, attempt, error, created_at)
       values (12, 'news', '2026-01-01', 'unknown', 1, 'ambiguous send', now() - interval '120 days')`,
    );

    const pruned = await db.query<{ deliveries_deleted: number }>(
      `select deliveries_deleted from public.prune_operations(90, now())`,
    );
    expect(pruned.rows[0]?.deliveries_deleted).toBe(1);

    const remaining = await db.query<{ count: number }>(
      `select count(*)::int as count from public.deliveries where chat_id = 12`,
    );
    expect(remaining.rows[0]?.count).toBe(1);

    await expect(db.query(`select public.prune_operations(3, now())`)).rejects.toThrow();
  });
});

describe("Loksewa removal and career schema", () => {
  it("removes retired rows before narrowing the news brief allow-list", () => {
    const sql = readFileSync(
      join(MIGRATIONS_DIR, "20261207100000_remove_loksewa_add_career.sql"),
      "utf8",
    );
    const deleteIndex = sql.indexOf("delete from public.news_briefs where module = 'loksewa'");
    const constraintIndex = sql.indexOf("add constraint news_briefs_module_allowed");

    expect(deleteIndex).toBeGreaterThan(-1);
    expect(constraintIndex).toBeGreaterThan(-1);
    // Adding the narrowed constraint first would fail on any surviving row and
    // leave no valid path to delete it.
    expect(deleteIndex).toBeLessThan(constraintIndex);
  });

  it("leaves no Loksewa entry in any remaining check constraint", async () => {
    const { rows } = await db.query<{ table_name: string; conname: string; definition: string }>(
      `select conrelid::regclass::text as table_name,
              conname,
              pg_get_constraintdef(oid) as definition
         from pg_constraint
        where contype = 'c'
          and connamespace = 'public'::regnamespace
          and pg_get_constraintdef(oid) ilike '%loksewa%'
        order by conname`,
    );
    expect(rows).toEqual([]);
  });

  it("allows only the three active modules in the news brief allow-list", async () => {
    const { rows } = await db.query<{ definition: string }>(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'public.news_briefs'::regclass
          and conname = 'news_briefs_module_allowed'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.definition).toContain("'earning'");
    expect(rows[0]?.definition).toContain("'career'");
    expect(rows[0]?.definition).toContain("'news'");
  });

  it("drops every Loksewa table and the news relevance columns", async () => {
    const tables = await db.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'public'
          and table_name in ('loksewa_topics', 'loksewa_questions', 'loksewa_attempts', 'loksewa_reviews')`,
    );
    expect(tables.rows).toEqual([]);

    const columns = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public'
          and table_name in ('news_details', 'owner_settings')
          and column_name like 'loksewa%'`,
    );
    expect(columns.rows).toEqual([]);
  });

  it("stores career eligibility and schedule fields", async () => {
    const columns = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public'
          and table_name = 'career_opportunities'
          and column_name in ('min_age', 'country_scope', 'payment_methods', 'eligibility_verdicts')`,
    );
    expect(columns.rows.map((row) => row.column_name).sort()).toEqual([
      "country_scope",
      "eligibility_verdicts",
      "min_age",
      "payment_methods",
    ]);

    const schedule = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'owner_settings'
          and column_name in ('career_collection_enabled', 'career_collection_time')`,
    );
    expect(schedule.rows).toHaveLength(2);
  });
});

describe("schedule consistency and security hardening", () => {
  const scheduleMigration = () =>
    readFileSync(join(MIGRATIONS_DIR, "20261207110000_schedule_consistency.sql"), "utf8");

  it("defaults collection before the 06:00 delivery", async () => {
    const { rows } = await db.query<{ column_name: string; column_default: string | null }>(
      `select column_name, column_default
         from information_schema.columns
        where table_schema = 'public' and table_name = 'owner_settings'
          and column_name in ('earning_collection_time', 'career_collection_time', 'news_collection_time')
        order by column_name`,
    );
    const defaults = Object.fromEntries(rows.map((row) => [row.column_name, row.column_default]));
    expect(defaults.earning_collection_time).toContain("05:00");
    expect(defaults.career_collection_time).toContain("05:05");
    expect(defaults.news_collection_time).toContain("05:15");
  });

  it("reconciles untouched collection defaults but preserves an owner-saved time", async () => {
    // Simulate the pre-20261207110000 hosted row: the old schema defaults.
    await db.query(
      `update public.owner_settings
          set earning_collection_time = '07:00', news_collection_time = '07:15'
        where id = 'owner'`,
    );
    await db.exec(scheduleMigration());

    const reconciled = await db.query<{ earning: string; news: string }>(
      `select earning_collection_time as earning, news_collection_time as news
         from public.owner_settings where id = 'owner'`,
    );
    expect(reconciled.rows[0]).toEqual({ earning: "05:00", news: "05:15" });

    // An explicit owner choice is never overwritten, and re-running is a no-op.
    await db.query(
      `update public.owner_settings set earning_collection_time = '07:30' where id = 'owner'`,
    );
    await db.exec(scheduleMigration());
    await db.exec(scheduleMigration());

    const preserved = await db.query<{ earning: string }>(
      `select earning_collection_time as earning from public.owner_settings where id = 'owner'`,
    );
    expect(preserved.rows[0]?.earning).toBe("07:30");
  });

  it("revokes rls_auto_enable from PUBLIC, anon and authenticated only", async () => {
    // Supabase provisions this function; PGlite does not, so model its grants.
    await db.exec(`
      create or replace function public.rls_auto_enable() returns void
        language plpgsql as $$ begin return; end $$;
      grant execute on function public.rls_auto_enable() to public;
      grant execute on function public.rls_auto_enable() to anon;
      grant execute on function public.rls_auto_enable() to authenticated;
    `);

    const before = await db.query<{ anon_can: boolean; authenticated_can: boolean }>(
      `select has_function_privilege('anon', 'public.rls_auto_enable()', 'execute') as anon_can,
              has_function_privilege('authenticated', 'public.rls_auto_enable()', 'execute') as authenticated_can`,
    );
    expect(before.rows[0]).toEqual({ anon_can: true, authenticated_can: true });

    const migration = readFileSync(
      join(MIGRATIONS_DIR, "20261207120000_harden_rls_auto_enable.sql"),
      "utf8",
    );
    await db.exec(migration);
    await db.exec(migration);

    const after = await db.query<{
      anon_can: boolean;
      authenticated_can: boolean;
      public_can: boolean;
      owner_can: boolean;
    }>(
      `select has_function_privilege('anon', 'public.rls_auto_enable()', 'execute') as anon_can,
              has_function_privilege('authenticated', 'public.rls_auto_enable()', 'execute') as authenticated_can,
              exists (
                select 1 from pg_proc p,
                     aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where p.oid = 'public.rls_auto_enable()'::regprocedure
                   and a.grantee = 0 and a.privilege_type = 'EXECUTE'
              ) as public_can,
              has_function_privilege(current_user, 'public.rls_auto_enable()', 'execute') as owner_can`,
    );
    expect(after.rows[0]).toEqual({
      anon_can: false,
      authenticated_can: false,
      public_can: false,
      owner_can: true,
    });
  });

  it("stores news topic fields with allow-lists on details and clusters", async () => {
    const itemId = await insertItem("a1".repeat(32), "Nepal budget story");

    await db.query(
      `insert into public.news_details
         (item_id, category, headline_en, source_url, topic, topic_group)
       values ($1, 'nepal', 'Nepal budget story', 'https://example.com/news/topic-1', 'business', 'nepali')`,
      [itemId],
    );

    const stored = await db.query<{ topic: string; topic_group: string }>(
      `select topic, topic_group from public.news_details where item_id = $1`,
      [itemId],
    );
    expect(stored.rows[0]).toEqual({ topic: "business", topic_group: "nepali" });

    await expect(
      db.query(
        `update public.news_details set topic = 'science' where item_id = $1`,
        [itemId],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(
        `update public.news_details set topic_group = 'world' where item_id = $1`,
        [itemId],
      ),
    ).rejects.toThrow();

    const cluster = await db.query<{ id: string; last_seen_at: string | null }>(
      `insert into public.news_clusters (story_key, item_count, topic, topic_group, last_seen_at)
       values ('topic-test-story', 1, 'war', 'international', now())
       returning id, last_seen_at`,
    );
    expect(cluster.rows[0]?.last_seen_at).toBeTruthy();

    await expect(
      db.query(`update public.news_clusters set topic = 'science' where story_key = 'topic-test-story'`),
    ).rejects.toThrow();
    await expect(
      db.query(`update public.news_clusters set topic_group = 'local' where story_key = 'topic-test-story'`),
    ).rejects.toThrow();
  });
});
