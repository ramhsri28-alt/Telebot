import {
  COLLECTION_STATE_LABELS,
  DELIVERY_STATE_LABELS,
  SOURCE_STATE_LABELS,
  describeCollection,
  describeDelivery,
  formatNepalTime,
  type CollectionState,
  type DeliveryState,
  type OperationalStatus,
  type SourceState,
} from "@/core/operations";
import { MODULE_IDS, MODULE_LABELS } from "@/shared/types/modules";
import { PAYOUT_METHOD_LABELS, type OwnerSettings } from "@/shared/types/settings";

/**
 * Operational dashboard sections (server-rendered, behind the session guard).
 *
 * Every value is a persisted row or an explicit "never"/"not checked yet". The
 * panels never say a module works because its code exists, and never say a message
 * was sent without a `deliveries` row whose status is `sent`.
 */

function stateClass(state: CollectionState | DeliveryState | SourceState): string {
  switch (state) {
    case "ok":
    case "sent":
    case "working":
      return "state on";
    case "partial":
    case "running":
    case "pending":
    case "sending":
    case "failing":
      return "state warn";
    case "failed":
    case "unusable":
      return "state off";
    default:
      return "state idle";
  }
}

export function OperationalSections({
  status,
  settings,
}: {
  status: OperationalStatus;
  settings: OwnerSettings;
}) {
  const sourcesByModule = MODULE_IDS.map((module) => ({
    module,
    sources: status.sources.filter((source) => source.module === module),
  }));

  return (
    <>
      <section className="card" aria-labelledby="collection-status">
        <h2 id="collection-status">Collection</h2>
        <p className="muted">
          From the <code>runs</code> table, newest run per module. “Never run” means there is no row,
          not that collection is broken.
        </p>
        <ul className="list compact" data-testid="collection-status">
          {status.collection.map((entry) => (
            <li key={entry.module}>
              <div className="row">
                <strong>{MODULE_LABELS[entry.module].en}</strong>
                <span className={stateClass(entry.state)} data-testid={`collection-${entry.module}`}>
                  {COLLECTION_STATE_LABELS[entry.state]}
                </span>
              </div>
              <p className="muted">{describeCollection(entry)}</p>
              <p className="muted">
                Last successful collection: {formatNepalTime(entry.lastSuccessAt) ?? "never"}
                {entry.runKey ? ` · run ${entry.runKey}` : ""}
                {entry.sourcesOk + entry.sourcesFailed > 0
                  ? ` · sources ${entry.sourcesOk} ok / ${entry.sourcesFailed} failed`
                  : ""}
              </p>
            </li>
          ))}
        </ul>
        {status.degraded.collection && (
          <div className="notice warn">
            The run history could not be read, so every collection state is unknown.
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="delivery-status">
        <h2 id="delivery-status">Delivery</h2>
        <p className="muted">
          Telegram bot token: {status.telegramConfigured ? "configured" : "not configured"} — a token
          alone proves nothing. Only a <code>sent</code> delivery row with confirmed message ids
          counts as delivered.
        </p>
        <ul className="list compact" data-testid="delivery-status">
          {status.delivery.map((entry) => (
            <li key={entry.module}>
              <div className="row">
                <strong>{MODULE_LABELS[entry.module].en}</strong>
                <span className={stateClass(entry.state)} data-testid={`delivery-${entry.module}`}>
                  {DELIVERY_STATE_LABELS[entry.state]}
                </span>
              </div>
              <p className="muted">{describeDelivery(entry)}</p>
              <p className="muted">
                Last confirmed delivery: {formatNepalTime(entry.lastSentAt) ?? "never"}
                {entry.attempts > 0 ? ` · attempts on latest row: ${entry.attempts}` : ""}
              </p>
              {entry.state === "failed" && entry.lastFailedAt && (
                <p className="muted">Last failure: {formatNepalTime(entry.lastFailedAt)}</p>
              )}
            </li>
          ))}
        </ul>
        {status.degraded.delivery && (
          <div className="notice warn">
            The delivery history could not be read, so every delivery state is unknown.
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="source-health">
        <h2 id="source-health">Source health</h2>
        <p className="muted">
          Recorded per fetch. “Not checked yet” means the source is configured but has never been
          fetched — it is never assumed healthy.
        </p>
        {status.sources.length === 0 ? (
          <p className="muted">
            No source has been recorded yet. Sources are seeded into the database by the first
            collection run.
          </p>
        ) : (
          sourcesByModule.map(({ module, sources }) =>
            sources.length === 0 ? null : (
              <div key={module} className="field">
                <span className="label">{MODULE_LABELS[module].en}</span>
                <ul className="list compact" data-testid={`sources-${module}`}>
                  {sources.map((source) => (
                    <li key={`${source.module}|${source.url}`}>
                      <div className="row">
                        <span>{source.name}</span>
                        <span className={stateClass(source.state)}>
                          {SOURCE_STATE_LABELS[source.state]}
                        </span>
                      </div>
                      <p className="muted">
                        Last checked: {formatNepalTime(source.lastCheckedAt) ?? "never"}
                        {source.lastStatus !== null ? ` · HTTP ${source.lastStatus}` : ""}
                        {source.enabled ? "" : " · disabled in configuration"}
                      </p>
                      {source.lastError && <p className="muted">Last error: {source.lastError}</p>}
                    </li>
                  ))}
                </ul>
              </div>
            ),
          )
        )}
        {status.degraded.sources && (
          <div className="notice warn">
            The source table could not be read, so source health is unknown.
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="saved-profile">
        <h2 id="saved-profile">Saved profile</h2>
        <p className="muted">
          The values stored in <code>owner_settings</code> right now. They drive the age, country and
          payment gates for Earnings and Career.
        </p>
        <ul className="list compact" data-testid="saved-profile">
          <li className="row">
            <span>Age (age gate)</span>
            <strong>{settings.age}</strong>
          </li>
          <li className="row">
            <span>Country (country gate)</span>
            <strong>{settings.country}</strong>
          </li>
          <li className="row">
            <span>Payout routes (payment gate)</span>
            <strong>
              {settings.payoutMethods.length === 0
                ? "all Nepal-usable routes"
                : settings.payoutMethods
                    .map((method) => PAYOUT_METHOD_LABELS[method] ?? method)
                    .join(", ")}
            </strong>
          </li>
          <li className="row">
            <span>Collection times</span>
            <strong>
              Earnings {settings.earningCollectionEnabled ? settings.earningCollectionTime : "off"} ·
              Career {settings.careerCollectionEnabled ? settings.careerCollectionTime : "off"} ·
              News {settings.newsCollectionEnabled ? settings.newsCollectionTime : "off"}
            </strong>
          </li>
          <li className="row">
            <span>Delivery</span>
            <strong>
              {settings.notificationsEnabled
                ? `${settings.deliveryTimes.join(" and ")} NPT`
                : "notifications off"}
            </strong>
          </li>
        </ul>
      </section>
    </>
  );
}
