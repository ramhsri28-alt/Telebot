import { NextResponse } from "next/server";

import { deploymentPolicy, refuseUnlessPrivileged } from "@/core/config/deployment";
import { getConfigResult } from "@/core/config/env";
import { getQueryClient } from "@/core/db";
import { guardDashboardRequest } from "@/core/dashboard";
import { parseOwnerChatId } from "@/core/telegram/verify";
import {
  loadSettingsView,
  saveOwnerSettings,
  settingsDefaultsFromConfig,
} from "@/core/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function guardResponse(guard: ReturnType<typeof guardDashboardRequest>) {
  if (guard.ok) return null;
  return NextResponse.json(
    { ok: false, error: guard.error },
    { status: guard.status, headers: NO_STORE },
  );
}

/** Current settings. Private: `no-store`, session required. */
export async function GET(request: Request) {
  const guard = guardDashboardRequest(request);
  const denied = guardResponse(guard);
  if (denied) return denied;

  const config = getConfigResult();
  if (!config.ok) {
    return NextResponse.json(
      { ok: false, error: "configuration_invalid", issues: config.issues },
      { status: 503, headers: NO_STORE },
    );
  }

  const db = getQueryClient();
  if (!db.ok) {
    return NextResponse.json(
      { ok: false, error: "database_not_configured" },
      { status: 503, headers: NO_STORE },
    );
  }

  const ownerChatId = parseOwnerChatId(config.config.TELEGRAM_OWNER_CHAT_ID);
  const view = await loadSettingsView(db.data, {
    defaults: settingsDefaultsFromConfig(config.config),
    ownerChatId,
  });
  if (!view.ok) {
    return NextResponse.json(
      { ok: false, error: "settings_read_failed", code: view.error.code },
      { status: 500, headers: NO_STORE },
    );
  }

  return NextResponse.json(
    { ok: true, readOnly: !deploymentPolicy().privileged, ...view.data },
    { headers: NO_STORE },
  );
}

/**
 * Saves settings, then re-evaluates stored earning memberships against the new
 * profile so an age/country change reaches the next delivery.
 *
 * Validation is server-side and authoritative: the browser form is a convenience,
 * never the validator.
 *
 * Production only: a preview deployment shows the current settings but cannot save
 * them. The refusal comes before the database, so a preview save writes nothing and
 * is never reported as a success.
 */
export async function PATCH(request: Request) {
  const guard = guardDashboardRequest(request);
  const denied = guardResponse(guard);
  if (denied) return denied;

  const refusal = refuseUnlessPrivileged();
  if (refusal) {
    return NextResponse.json(refusal, { status: 403, headers: NO_STORE });
  }

  const config = getConfigResult();
  if (!config.ok) {
    return NextResponse.json(
      { ok: false, error: "configuration_invalid", issues: config.issues },
      { status: 503, headers: NO_STORE },
    );
  }

  const db = getQueryClient();
  if (!db.ok) {
    return NextResponse.json(
      { ok: false, error: "database_not_configured" },
      { status: 503, headers: NO_STORE },
    );
  }

  const body = (await request.json().catch(() => null)) as unknown;
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { ok: false, error: "invalid_body" },
      { status: 400, headers: NO_STORE },
    );
  }

  const { settings, modules } = body as { settings?: unknown; modules?: unknown };
  const ownerChatId = parseOwnerChatId(config.config.TELEGRAM_OWNER_CHAT_ID);

  const saved = await saveOwnerSettings(db.data, { settings, modules, ownerChatId });
  if (!saved.ok) {
    const status = saved.error.code === "invalid_settings" || saved.error.code === "invalid_module_preferences" ? 400 : 500;
    return NextResponse.json(
      { ok: false, error: saved.error.code, message: saved.error.message },
      { status, headers: NO_STORE },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      settings: saved.data.settings,
      modules: saved.data.modules,
      eligibility: saved.data.eligibility,
      warnings: saved.data.warnings,
      ownerChatConfigured: ownerChatId !== null,
      timezone: saved.data.settings.timezone,
    },
    { headers: NO_STORE },
  );
}
