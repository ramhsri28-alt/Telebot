/**
 * The three active product modules. This file is the single source of truth for
 * module ids: routes, config and every module contract import it from here
 * instead of redeclaring string literals.
 *
 * Loksewa/Nayab Subba was removed from the product scope. Historical database
 * migrations are retained for auditability, but no active module, setting or
 * route exposes it.
 */

export const MODULE_IDS = ["earning", "career", "news"] as const;

export type ModuleId = (typeof MODULE_IDS)[number];

export const MODULE_LABELS: Record<ModuleId, { en: string; ne: string; purpose: string }> = {
  earning: {
    en: "Earning opportunities",
    ne: "आय का अवसरहरू",
    purpose:
      "Small paid work: coding jobs, bug fixes, websites, automation, scraping, testing, competitions.",
  },
  career: {
    en: "Career opportunities",
    ne: "करियर अवसरहरू",
    purpose:
      "Internships, scholarships, fellowships, training, conferences, volunteering and public-service vacancies.",
  },
  news: {
    en: "Daily news",
    ne: "दैनिक समाचार",
    purpose: "Curated Nepal, world and technology news with links to the original source.",
  },
};

export function isModuleId(value: unknown): value is ModuleId {
  return typeof value === "string" && (MODULE_IDS as readonly string[]).includes(value);
}
