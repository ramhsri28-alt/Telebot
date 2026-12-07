import { describe, expect, it } from "vitest";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";

import {
  defaultSettings,
  loadOwnerSettings,
  loadSettingsView,
  modulePreferencesSchema,
  ownerProfileOf,
  saveOwnerSettings,
  settingsDefaultsFromConfig,
  settingsInputSchema,
} from "./index";

/**
 * Settings are the integration point for the whole request:
 *   age      → the eligibility age gate (and stored memberships are re-checked)
 *   country  → the country gate
 *   payout   → the payment gate
 *   times    → the delivery scheduler
 * so these tests exercise real persistence against the database port double, not
 * a form-shaped stub.
 */

const NOW = new Date("2026-12-05T00:20:00Z"); // 06:05 NPT
const DEFAULTS = settingsDefaultsFromConfig({ OWNER_AGE: 17, OWNER_COUNTRY: "NP" });
const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const MODULE_ROW_ID = "22222222-2222-4222-8222-222222222222";

const VALID = {
  age: 17,
  country: "NP",
  payoutMethods: [],
  notificationsEnabled: true,
  deliveriesPerDay: 1 as const,
  deliveryTimes: ["06:00"],
};

function setup(seed: Record<string, Record<string, unknown>[]> = {}) {
  return createFakeQueryClient(seed, { now: () => NOW });
}

function earningSeed(ageMinimum: number) {
  return {
    items: [
      {
        id: ITEM_ID,
        source_id: null,
        external_id: null,
        url: "https://example.com/gig",
        canonical_url: "https://example.com/gig",
        url_hash: "a".repeat(64),
        identity_key: "a".repeat(64),
        title: "Build a landing page",
        title_norm: "build a landing page",
        summary: null,
        body_excerpt: null,
        language: "en",
        category: null,
        tags: [],
        published_at: null,
        fetched_at: NOW.toISOString(),
        deadline: null,
        ai_enriched: false,
        ai_provider: null,
        ai_model: null,
        cluster_id: null,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
      },
    ],
    item_modules: [
      {
        id: MODULE_ROW_ID,
        item_id: ITEM_ID,
        module: "earning",
        score: 70,
        score_breakdown: null,
        priority_class: "website_build",
        eligibility_status: "ineligible",
        eligibility_verdicts: [
          { gate: "age", verdict: "fail", reason: "Requires 18+" },
          { gate: "country", verdict: "pass", reason: "Scope is worldwide" },
          { gate: "payment", verdict: "pass", reason: "bank_transfer" },
        ],
        manual_review_status: "none",
        manual_review_note: null,
        status: "active",
        first_seen_run: "2026-12-05",
        last_scored_at: NOW.toISOString(),
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
      },
    ],
    earning_opportunities: [
      {
        item_id: ITEM_ID,
        pay_min: 5000,
        pay_max: 9000,
        currency: "NPR",
        pay_period: "project",
        is_remote: true,
        location: null,
        eligibility: null,
        deadline: null,
        min_age: ageMinimum,
        country_scope: "Worldwide",
        payment_methods: ["bank_transfer"],
        priority_class: "website_build",
        eligibility_verdicts: [{ gate: "age", verdict: "fail", reason: "Requires 18+" }],
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
      },
    ],
  };
}

describe("settings defaults", () => {
  it("uses the environment defaults before anything is saved", async () => {
    const db = setup();
    const loaded = await loadOwnerSettings(db.client, DEFAULTS);

    expect(loaded).toEqual({
      ok: true,
      data: {
        age: 17,
        country: "NP",
        payoutMethods: [],
        notificationsEnabled: true,
        deliveriesPerDay: 1,
        deliveryTimes: ["06:00"],
        timezone: "Asia/Kathmandu",
        earningCollectionEnabled: true,
        earningCollectionTime: "05:00",
        careerCollectionEnabled: true,
        careerCollectionTime: "05:05",
        newsCollectionEnabled: true,
        newsCollectionTime: "05:15",
      },
    });
    expect(defaultSettings(DEFAULTS).timezone).toBe("Asia/Kathmandu");
  });

  it("returns a stored row in preference to the environment", async () => {
    const db = setup();
    await saveOwnerSettings(db.client, {
      settings: { ...VALID, age: 18, deliveryTimes: ["05:00"] },
      ownerChatId: null,
    });

    // A different environment default must not win over the saved row.
    const loaded = await loadOwnerSettings(db.client, { age: 17, country: "NP" });
    expect(loaded.ok && loaded.data.age).toBe(18);
    expect(loaded.ok && loaded.data.deliveryTimes).toEqual(["05:00"]);
    expect(db.rows("owner_settings")).toHaveLength(1);
  });
});

describe("validation", () => {
  it("rejects an age outside 13–120", () => {
    expect(settingsInputSchema.safeParse({ ...VALID, age: 12 }).success).toBe(false);
    expect(settingsInputSchema.safeParse({ ...VALID, age: 121 }).success).toBe(false);
    expect(settingsInputSchema.safeParse({ ...VALID, age: 17.5 }).success).toBe(false);
    expect(settingsInputSchema.safeParse({ ...VALID, age: 18 }).success).toBe(true);
  });

  it("rejects a country that is not a two-letter uppercase code", () => {
    expect(settingsInputSchema.safeParse({ ...VALID, country: "np" }).success).toBe(false);
    expect(settingsInputSchema.safeParse({ ...VALID, country: "NPL" }).success).toBe(false);
    expect(settingsInputSchema.safeParse({ ...VALID, country: "" }).success).toBe(false);
  });

  it("rejects impossible or inconsistent delivery times", () => {
    expect(settingsInputSchema.safeParse({ ...VALID, deliveryTimes: ["24:00"] }).success).toBe(false);
    expect(settingsInputSchema.safeParse({ ...VALID, deliveryTimes: ["6:00"] }).success).toBe(false);
    expect(
      settingsInputSchema.safeParse({
        ...VALID,
        deliveriesPerDay: 1,
        deliveryTimes: ["05:00", "18:00"],
      }).success,
    ).toBe(false);
    expect(
      settingsInputSchema.safeParse({
        ...VALID,
        deliveriesPerDay: 2,
        deliveryTimes: ["18:00", "05:00"],
      }).success,
    ).toBe(false);
    expect(
      settingsInputSchema.safeParse({
        ...VALID,
        deliveriesPerDay: 2,
        deliveryTimes: ["05:00", "05:00"],
      }).success,
    ).toBe(false);
    expect(
      settingsInputSchema.safeParse({
        ...VALID,
        deliveriesPerDay: 2,
        deliveryTimes: ["05:00", "18:00"],
      }).success,
    ).toBe(true);
  });

  it("refuses malformed module preferences", () => {
    expect(modulePreferencesSchema.safeParse({ earning: "yes" }).success).toBe(false);
    expect(modulePreferencesSchema.safeParse({ earning: true }).success).toBe(true);
  });

  it("refuses to save invalid settings and leaves the row untouched", async () => {
    const db = setup();
    const refused = await saveOwnerSettings(db.client, {
      settings: { ...VALID, age: 9 },
      ownerChatId: null,
    });

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.code).toBe("invalid_settings");
    expect(db.rows("owner_settings")).toHaveLength(0);
  });
});

describe("save and reload", () => {
  it("persists a change from 06:00 to 05:00 and reloads it", async () => {
    const db = setup();

    const saved = await saveOwnerSettings(db.client, {
      settings: { ...VALID, deliveryTimes: ["05:00"] },
      ownerChatId: null,
    });
    expect(saved.ok).toBe(true);

    const stored = db.rows("owner_settings")[0];
    expect(stored?.delivery_times).toEqual(["05:00"]);
    expect(stored?.deliveries_per_day).toBe(1);
    expect(stored?.timezone).toBe("Asia/Kathmandu");

    const reloaded = await loadOwnerSettings(db.client, DEFAULTS);
    expect(reloaded.ok && reloaded.data.deliveryTimes).toEqual(["05:00"]);
  });

  it("persists twice-daily delivery at two times", async () => {
    const db = setup();

    const saved = await saveOwnerSettings(db.client, {
      settings: { ...VALID, deliveriesPerDay: 2, deliveryTimes: ["05:00", "18:00"] },
      ownerChatId: null,
    });
    expect(saved.ok && saved.data.settings.deliveriesPerDay).toBe(2);
    expect(saved.ok && saved.data.settings.deliveryTimes).toEqual(["05:00", "18:00"]);

    const reloaded = await loadOwnerSettings(db.client, DEFAULTS);
    expect(reloaded.ok && reloaded.data.deliveriesPerDay).toBe(2);
    expect(reloaded.ok && reloaded.data.deliveryTimes).toEqual(["05:00", "18:00"]);
  });

  it("persists the notifications switch", async () => {
    const db = setup();
    await saveOwnerSettings(db.client, {
      settings: { ...VALID, notificationsEnabled: false },
      ownerChatId: null,
    });

    const reloaded = await loadOwnerSettings(db.client, DEFAULTS);
    expect(reloaded.ok && reloaded.data.notificationsEnabled).toBe(false);
  });
});

describe("eligibility reacts to the age change", () => {
  it("re-checks a stored 18+ opportunity when the owner turns 18", async () => {
    const db = setup({ ...earningSeed(18) });

    const before = db.rows("item_modules")[0];
    expect(before?.eligibility_status).toBe("ineligible");

    const saved = await saveOwnerSettings(db.client, {
      settings: { ...VALID, age: 18 },
      ownerChatId: null,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.data.eligibility).toEqual({ checked: 1, changed: 1 });

    const after = db.rows("item_modules")[0];
    expect(after?.eligibility_status).toBe("directly_eligible");
    expect(after?.eligibility_verdicts).toEqual([
      expect.objectContaining({ gate: "age", verdict: "pass" }),
      expect.objectContaining({ gate: "country", verdict: "pass" }),
      expect.objectContaining({ gate: "payment", verdict: "pass" }),
    ]);
  });

  it("keeps an unmet age requirement ineligible", async () => {
    const db = setup({ ...earningSeed(21) });

    const saved = await saveOwnerSettings(db.client, {
      settings: { ...VALID, age: 18 },
      ownerChatId: null,
    });
    expect(saved.ok && saved.data.eligibility).toEqual({ checked: 1, changed: 0 });
    expect(db.rows("item_modules")[0]?.eligibility_status).toBe("ineligible");
  });

  it("narrows the payment gate when the owner unticks a payout route", async () => {
    const db = setup({ ...earningSeed(18) });
    // The item currently passes all three gates for an 18-year-old.
    const seeded = db.rows("item_modules")[0];
    if (seeded) seeded.eligibility_status = "directly_eligible";

    // Owner is 18 and accepts only eSewa; the stored item pays by bank transfer.
    const saved = await saveOwnerSettings(db.client, {
      settings: { ...VALID, age: 18, payoutMethods: ["esewa"] },
      ownerChatId: null,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const after = db.rows("item_modules")[0];
    expect(after?.eligibility_status).toBe("ineligible");
    expect(ownerProfileOf(saved.data.settings)).toMatchObject({ age: 18, payoutMethods: ["esewa"] });
  });
});

describe("module preferences", () => {
  it("does not pretend to save them without an owner chat id", async () => {
    const db = setup();
    const saved = await saveOwnerSettings(db.client, {
      settings: VALID,
      modules: { earning: true, news: false },
      ownerChatId: null,
    });

    expect(saved.ok && saved.data.warnings).toEqual([
      "module_preferences_not_saved_telegram_owner_chat_id_missing",
    ]);
    expect(db.rows("subscriptions")).toHaveLength(0);
  });

  it("writes one subscription per module when the chat is known", async () => {
    const db = setup();
    await saveOwnerSettings(db.client, {
      settings: VALID,
      modules: { earning: true, news: false },
      ownerChatId: 4242,
    });

    const rows = db.rows("subscriptions");
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.module === "news")).toMatchObject({
      chat_id: 4242,
      is_enabled: false,
      delivery_mode: "off",
    });

    const view = await loadSettingsView(db.client, { defaults: DEFAULTS, ownerChatId: 4242 });
    expect(view.ok && view.data.modules).toEqual({
      earning: true,
      career: true,
      news: false,
    });
    expect(view.ok && view.data.ownerChatConfigured).toBe(true);
  });
});
