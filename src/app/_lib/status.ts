import { getConfigResult } from "@/core/config/env";
import { getQueryClient } from "@/core/db";
import {
  loadOperationalStatus,
  type DeclaredSource,
  type OperationalStatus,
} from "@/core/operations";
import { careerSourceSeeds } from "@/modules/career-opportunities";
import { newsSourceSeeds } from "@/modules/daily-news";
import { earningSourceSeeds } from "@/modules/earning-opportunities";

/**
 * App-layer glue for operational status.
 *
 * The declarative source lists live inside each module, and `core` may not import
 * `modules`, so the app is the only layer allowed to combine them. Everything
 * returned here is read from the database; nothing is assumed about a module
 * because its code exists.
 */

export function declaredSources(): DeclaredSource[] {
  const seeds = [...earningSourceSeeds(), ...careerSourceSeeds(), ...newsSourceSeeds()];
  return seeds.map((seed) => ({
    module: seed.module,
    name: seed.name,
    url: seed.url,
  }));
}

/**
 * Status for a public surface. Returns `null` when the database is not
 * configured, which callers render as `unknown` rather than as success.
 */
export async function loadSiteStatus(now: Date): Promise<OperationalStatus | null> {
  const db = getQueryClient();
  if (!db.ok) return null;

  const config = getConfigResult();
  // Capability, not proof: a token existing says nothing about a delivered message.
  const telegramConfigured = config.ok ? Boolean(config.config.TELEGRAM_BOT_TOKEN) : false;

  const status = await loadOperationalStatus(db.data, {
    now,
    declaredSources: declaredSources(),
    telegramConfigured,
  });
  if (!status.ok) return null;
  return status.data;
}
