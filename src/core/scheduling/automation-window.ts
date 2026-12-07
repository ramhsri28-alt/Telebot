import { parseTimeOfDay } from "./delivery-plan";

/**
 * Collection-vs-delivery ordering rules, in Nepal time. Pure: no clock, no I/O.
 *
 * The product guarantee is "collection completes before delivery": a module's
 * collection time must be strictly earlier than the first delivery slot of the
 * day, otherwise the delivery sweep runs against a day that has no run row yet
 * and the briefing can only go out on the next sweep. Vercel Cron on the Hobby
 * plan fires each expression once a day, so that is a lost day, not a delay.
 *
 * The rules are advisory (a warning surfaced to the owner), never a silent
 * rewrite: an owner who deliberately wants a later collection keeps it, and the
 * delivery sweeper's look-back window recovers the eventual run.
 */

export type CollectionModule = "earning" | "career" | "news";

export type CollectionPreference = { enabled: boolean; time: string };

export type CollectionPreferences = Record<CollectionModule, CollectionPreference>;

export const COLLECTION_MODULES: readonly CollectionModule[] = ["earning", "career", "news"];

export const COLLECTION_WARNING_PREFIX = "collection_not_before_delivery:";

function firstDeliveryMinutes(deliveryTimes: readonly string[]): number | null {
  let earliest: number | null = null;
  for (const time of deliveryTimes) {
    const minutes = parseTimeOfDay(time);
    if (minutes === null) continue;
    if (earliest === null || minutes < earliest) earliest = minutes;
  }
  return earliest;
}

/**
 * Warnings, one per enabled module whose collection time is at or after the
 * earliest delivery time. Deterministic order (earning, career, news) so the
 * settings page and the API response are stable.
 */
export function collectionOrderWarnings(input: {
  collections: CollectionPreferences;
  deliveryTimes: readonly string[];
  notificationsEnabled?: boolean;
}): string[] {
  if (input.notificationsEnabled === false) return [];

  const earliestDelivery = firstDeliveryMinutes(input.deliveryTimes);
  if (earliestDelivery === null) return [];

  const warnings: string[] = [];
  for (const moduleId of COLLECTION_MODULES) {
    const preference = input.collections[moduleId];
    if (!preference.enabled) continue;
    const minutes = parseTimeOfDay(preference.time);
    if (minutes === null) continue;
    if (minutes >= earliestDelivery) {
      warnings.push(`${COLLECTION_WARNING_PREFIX}${moduleId}`);
    }
  }
  return warnings;
}
