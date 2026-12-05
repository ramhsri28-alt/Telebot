# `core/settings` — owner settings

Single responsibility: turn the owner's saved settings into the values the rest of the app uses.

- `loadOwnerSettings(db, defaults)` — reads the single `owner_settings` row. The environment values
  (`OWNER_AGE`, `OWNER_COUNTRY`) are only the fallback for a database that has never been saved.
- `settingsInputSchema` — the authoritative validation for anything the dashboard submits: age 13–120,
  ISO alpha-2 country, 1–2 ascending `HH:MM` Nepal times that match `deliveriesPerDay`, boolean switches.
- `ownerProfileOf(settings)` — the `OwnerProfile` the three eligibility gates consume.
- `saveOwnerSettings(db, {settings, modules, ownerChatId})` — validates, upserts, writes module
  preferences to `subscriptions`, and re-checks stored earning memberships.
- `recomputeEarningEligibility(db, owner)` — re-applies the gates to stored opportunities using the
  facts already persisted with each one (`min_age`, `country_scope`, `payment_methods`). This is why an
  age change from 17 to 18 changes what the next delivery shows, not just the next collection.
- `loadSettingsView(db, …)` — settings plus per-module preferences for the page.

Must **not**: talk to Telegram, send anything, or schedule itself. Timing lives in
`core/scheduling/delivery-plan.ts`; delivery lives in `core/telegram`.

Known limit: `payoutRequiresAdult` is not stored per item, so a payout-age restriction is re-derived on
the next collection. Everything the owner can edit (age, country, payout routes) is recomputed on save.
