"use client";

import { useState, type FormEvent } from "react";

import { NEPAL_USABLE_PAYOUTS } from "@/core/eligibility";
import { MODULE_IDS, MODULE_LABELS } from "@/shared/types/modules";
import type { ModulePreferenceMap, OwnerSettings } from "@/shared/types/settings";

const SECOND_TIME_FALLBACK = "18:00";

const PAYOUT_LABELS: Record<string, string> = {
  bank_np: "Nepali bank account",
  esewa: "eSewa",
  khalti: "Khalti",
  ime_pay: "IME Pay",
  connect_ips: "Connect IPS",
  bank_transfer_np: "Bank transfer (Nepal)",
  gift_card: "Gift card",
  wise_np: "Wise",
  payoneer_np: "Payoneer",
};

type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; message: string; warnings: string[] }
  | { kind: "error"; message: string };

export function SettingsForm({
  initialSettings,
  initialModules,
  ownerChatConfigured,
}: {
  initialSettings: OwnerSettings;
  initialModules: ModulePreferenceMap;
  ownerChatConfigured: boolean;
}) {
  const [age, setAge] = useState(String(initialSettings.age));
  const [country, setCountry] = useState(initialSettings.country);
  const [payoutMethods, setPayoutMethods] = useState<string[]>(initialSettings.payoutMethods);
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    initialSettings.notificationsEnabled,
  );
  const [deliveriesPerDay, setDeliveriesPerDay] = useState<1 | 2>(
    initialSettings.deliveriesPerDay,
  );
  const [times, setTimes] = useState<string[]>(
    initialSettings.deliveryTimes.length > 0 ? initialSettings.deliveryTimes : ["06:00"],
  );
  const [modules, setModules] = useState<ModulePreferenceMap>(initialModules);
  const [earningCollectionEnabled, setEarningCollectionEnabled] = useState(
    initialSettings.earningCollectionEnabled,
  );
  const [earningCollectionTime, setEarningCollectionTime] = useState(
    initialSettings.earningCollectionTime,
  );
  const [careerCollectionEnabled, setCareerCollectionEnabled] = useState(
    initialSettings.careerCollectionEnabled,
  );
  const [careerCollectionTime, setCareerCollectionTime] = useState(
    initialSettings.careerCollectionTime,
  );
  const [newsCollectionEnabled, setNewsCollectionEnabled] = useState(
    initialSettings.newsCollectionEnabled,
  );
  const [newsCollectionTime, setNewsCollectionTime] = useState(initialSettings.newsCollectionTime);
  const [state, setState] = useState<SaveState>({ kind: "idle" });

  function changeDeliveriesPerDay(next: 1 | 2) {
    setDeliveriesPerDay(next);
    setTimes((current) => {
      if (next === 1) return [current[0] ?? "06:00"];
      return [current[0] ?? "06:00", current[1] ?? SECOND_TIME_FALLBACK];
    });
  }

  function changeTime(index: number, value: string) {
    setTimes((current) => current.map((time, position) => (position === index ? value : time)));
  }

  function togglePayout(method: string) {
    setPayoutMethods((current) =>
      current.includes(method) ? current.filter((entry) => entry !== method) : [...current, method],
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState({ kind: "saving" });

    const parsedAge = Number(age);
    const payload = {
      settings: {
        age: parsedAge,
        country: country.trim().toUpperCase(),
        payoutMethods,
        notificationsEnabled,
        deliveriesPerDay,
        deliveryTimes: times.slice(0, deliveriesPerDay),
        earningCollectionEnabled,
        earningCollectionTime,
        careerCollectionEnabled,
        careerCollectionTime,
        newsCollectionEnabled,
        newsCollectionTime,
      },
      modules,
    };

    const response = await fetch("/api/dashboard/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => null);

    if (!response) {
      setState({ kind: "error", message: "Could not reach the server. Check your connection." });
      return;
    }

    const body = (await response.json().catch(() => null)) as
      | {
          ok?: boolean;
          message?: string;
          warnings?: string[];
          settings?: OwnerSettings;
          modules?: Partial<ModulePreferenceMap>;
          eligibility?: { checked: number; changed: number };
        }
      | null;

    if (!response.ok || !body?.ok) {
      setState({
        kind: "error",
        message: body?.message ?? `Save failed (${response.status}). Nothing was changed.`,
      });
      return;
    }

    if (body.settings) {
      setAge(String(body.settings.age));
      setCountry(body.settings.country);
      setPayoutMethods(body.settings.payoutMethods);
      setNotificationsEnabled(body.settings.notificationsEnabled);
      setDeliveriesPerDay(body.settings.deliveriesPerDay);
      setTimes(body.settings.deliveryTimes);
      setEarningCollectionEnabled(body.settings.earningCollectionEnabled);
      setEarningCollectionTime(body.settings.earningCollectionTime);
      setCareerCollectionEnabled(body.settings.careerCollectionEnabled);
      setCareerCollectionTime(body.settings.careerCollectionTime);
      setNewsCollectionEnabled(body.settings.newsCollectionEnabled);
      setNewsCollectionTime(body.settings.newsCollectionTime);
    }
    const moduleUpdates = body.modules;
    if (moduleUpdates) {
      setModules((current) => ({ ...current, ...moduleUpdates }));
    }

    const changed = body.eligibility?.changed ?? 0;
    setState({
      kind: "saved",
      message:
        changed > 0
          ? `Saved. ${changed} stored opportunit${changed === 1 ? "y" : "ies"} re-checked against your new profile.`
          : "Saved.",
      warnings: body.warnings ?? [],
    });
  }

  return (
    <form className="card form" onSubmit={save}>
      <fieldset>
        <legend>Personal information</legend>
        <p className="muted">
          These two values are the age and country eligibility gates. Nothing is guessed: an
          opportunity that does not state its limit stays “needs confirmation”.
        </p>

        <label htmlFor="age">
          Age
          <input
            id="age"
            name="age"
            type="number"
            min={13}
            max={120}
            step={1}
            inputMode="numeric"
            value={age}
            onChange={(event) => setAge(event.target.value)}
            required
          />
        </label>

        <label htmlFor="country">
          Country (ISO 3166-1 alpha-2)
          <input
            id="country"
            name="country"
            type="text"
            maxLength={2}
            pattern="[A-Za-z]{2}"
            value={country}
            onChange={(event) => setCountry(event.target.value.toUpperCase())}
            required
          />
        </label>

        <div className="field">
          <span className="label">Payout routes you can use</span>
          <p className="muted">
            Leave everything unticked to accept every Nepal-usable route. Ticking narrows the
            payment gate; it never widens it.
          </p>
          <div className="checks">
            {NEPAL_USABLE_PAYOUTS.map((method) => (
              <label key={method} className="check">
                <input
                  type="checkbox"
                  checked={payoutMethods.includes(method)}
                  onChange={() => togglePayout(method)}
                />
                {PAYOUT_LABELS[method] ?? method}
              </label>
            ))}
          </div>
        </div>
      </fieldset>

      <fieldset>
        <legend>Telegram delivery (Asia/Kathmandu)</legend>

        <label className="check">
          <input
            type="checkbox"
            checked={notificationsEnabled}
            onChange={(event) => setNotificationsEnabled(event.target.checked)}
          />
          Send daily notifications
        </label>

        <div className="field">
          <span className="label">Deliveries per day</span>
          <div className="checks">
            <label className="check">
              <input
                type="radio"
                name="deliveriesPerDay"
                checked={deliveriesPerDay === 1}
                onChange={() => changeDeliveriesPerDay(1)}
              />
              Once
            </label>
            <label className="check">
              <input
                type="radio"
                name="deliveriesPerDay"
                checked={deliveriesPerDay === 2}
                onChange={() => changeDeliveriesPerDay(2)}
              />
              Twice
            </label>
          </div>
        </div>

        <div className="times">
          {times.slice(0, deliveriesPerDay).map((time, index) => (
            <label key={index} htmlFor={`time-${index}`}>
              {index === 0 ? "First delivery" : "Second delivery"}
              <input
                id={`time-${index}`}
                type="time"
                value={time}
                step={60}
                required
                onChange={(event) => changeTime(index, event.target.value)}
              />
            </label>
          ))}
        </div>

        <p className="muted">
          Times are wall-clock Nepal time. A delivery still goes out if the scheduler runs late;
          the second delivery on the same day only repeats a slot that has not been sent yet.
        </p>
      </fieldset>

      <fieldset>
        <legend>Automation schedule (Asia/Kathmandu)</legend>
        <p className="muted">
          Collection times are applied to the real scheduler when you save. Use 24-hour
          Nepal time. Disabling a module stops future collections for it.
        </p>

        <div className="field">
          <span className="label">Earnings collection</span>
          <label className="check">
            <input
              type="checkbox"
              checked={earningCollectionEnabled}
              onChange={(event) => setEarningCollectionEnabled(event.target.checked)}
            />
            Enabled
          </label>
          <label htmlFor="earning-collection-time">
            Time
            <input
              id="earning-collection-time"
              type="time"
              value={earningCollectionTime}
              step={60}
              required
              onChange={(event) => setEarningCollectionTime(event.target.value)}
            />
          </label>
        </div>

        <div className="field">
          <span className="label">Career collection</span>
          <label className="check">
            <input
              type="checkbox"
              checked={careerCollectionEnabled}
              onChange={(event) => setCareerCollectionEnabled(event.target.checked)}
            />
            Enabled
          </label>
          <label htmlFor="career-collection-time">
            Time
            <input
              id="career-collection-time"
              type="time"
              value={careerCollectionTime}
              step={60}
              required
              onChange={(event) => setCareerCollectionTime(event.target.value)}
            />
          </label>
        </div>

        <div className="field">
          <span className="label">Daily News collection</span>
          <label className="check">
            <input
              type="checkbox"
              checked={newsCollectionEnabled}
              onChange={(event) => setNewsCollectionEnabled(event.target.checked)}
            />
            Enabled
          </label>
          <label htmlFor="news-collection-time">
            Time
            <input
              id="news-collection-time"
              type="time"
              value={newsCollectionTime}
              step={60}
              required
              onChange={(event) => setNewsCollectionTime(event.target.value)}
            />
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>Opportunity preferences</legend>
        <p className="muted">
          What you want to receive. Earnings, Career and Daily News are active modules; each switch
          controls the subscription for that module.
        </p>
        <div className="checks">
          {MODULE_IDS.map((moduleId) => (
            <label key={moduleId} className="check">
              <input
                type="checkbox"
                checked={modules[moduleId]}
                disabled={!ownerChatConfigured}
                onChange={(event) =>
                  setModules((current) => ({ ...current, [moduleId]: event.target.checked }))
                }
              />
              {MODULE_LABELS[moduleId].en}
            </label>
          ))}
        </div>
        {!ownerChatConfigured && (
          <p className="muted">
            Module preferences need <code>TELEGRAM_OWNER_CHAT_ID</code>. Without it there is no chat
            to attach them to, so they are not saved.
          </p>
        )}
      </fieldset>

      <div className="actions">
        <button type="submit" disabled={state.kind === "saving"}>
          {state.kind === "saving" ? "Saving…" : "Save settings"}
        </button>
      </div>

      {state.kind === "saved" && (
        <div className="notice ok" role="status">
          <strong>{state.message}</strong>
          {state.warnings.length > 0 && (
            <ul className="list compact">
              {state.warnings.map((warning) => (
                <li key={warning}>{warning.replaceAll("_", " ")}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {state.kind === "error" && (
        <div className="notice error" role="alert">
          {state.message}
        </div>
      )}
    </form>
  );
}
