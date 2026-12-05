/**
 * The four independent modules. This file is the single source of truth for
 * module ids: routes, config and (later) each module's `contract.ts` import it
 * from here instead of redeclaring string literals.
 *
 * Stage 1 uses it only for validation and the status page. Behaviour arrives
 * in later stages.
 */

export const MODULE_IDS = ["earning", "career", "news", "loksewa"] as const;

export type ModuleId = (typeof MODULE_IDS)[number];

export const MODULE_LABELS: Record<ModuleId, { en: string; ne: string; purpose: string }> = {
  earning: {
    en: "Earning opportunities",
    ne: "आय का अवसरहरू",
    purpose: "Small paid work: coding jobs, bug fixes, websites, automation, scraping, testing, competitions.",
  },
  career: {
    en: "Career opportunities",
    ne: "करियर अवसरहरू",
    purpose: "Internships, scholarships, fellowships, conferences, volunteering, public-service vacancies.",
  },
  news: {
    en: "Daily news",
    ne: "दैनिक समाचार",
    purpose: "Curated Nepal, world and technology news with links to the original source.",
  },
  loksewa: {
    en: "Nayab Subba Lok Sewa",
    ne: "नायब सुब्बा लोक सेवा",
    purpose: "Bilingual exam practice tied to the official PSC syllabus, with labelled generated questions.",
  },
};

export function isModuleId(value: unknown): value is ModuleId {
  return typeof value === "string" && (MODULE_IDS as readonly string[]).includes(value);
}
