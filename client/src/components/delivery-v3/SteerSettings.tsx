import { useId, useState } from "react";
import {
  V3_SETTABLE_SETTINGS,
  type DeliveryV3SettableSetting,
} from "@roubo/shared/delivery-v3/contract";
import { controlAvailability } from "@roubo/shared/delivery-v3/selectors/controls";
import { lastControlOf } from "@roubo/shared/delivery-v3/selectors/lifecycle";
import {
  SETTING_LABELS,
  settingsChange,
  type SettingsDraft,
} from "@roubo/shared/delivery-v3/selectors/settings";
import { capIsUnused } from "@roubo/shared/delivery-v3/selectors/unattended";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useV3Control, useV3ControlEntries } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { FIELD_ERROR_CLASS, FIELD_LABEL_CLASS, INPUT_CLASS } from "../ui/styles";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";
import ControlState from "./ControlState";

// The panel "Settings" of the `steer` screen (DCB-WU-031, DCB-TC-134,
// DCB-TC-135): the open cap and the round limit of the record, each in a
// field, and no field for another setting. A change goes to the kernel as one
// `settings.set` with only the settings that differ from the record (see
// @roubo/shared/delivery-v3/selectors/settings).
//
// Each field shows the value of the record until the operator types in it.
// What the operator typed stays until the record holds another value for that
// setting, such as once the kernel applied the change. Then the bench drops
// it, and the field shows the value of the record, also when the record later
// goes back to the value that the operator typed against.
//
// A field with an invalid value names its error, such as "Open cap: 0 or
// more", and the send is held. The send is held too while no setting
// differs from the record, and while the last `settings.set` of the bench is
// sent and the kernel has not read it, so one press writes one control. A held
// button keeps the focus (see Button). The
// state of that last control shows under the send: sent, then applied or
// refused.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

const HINTS: Readonly<Record<DeliveryV3SettableSetting, string>> = {
  open_cap: "Open cap: 0 or more. At 0 the cap is off.",
  round_limit: "Round limit: 1 or more. Roubo sends no change with 0.",
};

const TEST_IDS: Readonly<Record<DeliveryV3SettableSetting, string>> = {
  open_cap: "steer-setting-open-cap",
  round_limit: "steer-setting-round-limit",
};

// What the operator typed in a field, with the value of the record that it
// was typed against.
type Typed = Partial<Record<DeliveryV3SettableSetting, { text: string; base: number }>>;

export default function SteerSettings({
  view,
  projectId,
  benchId,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
}) {
  const { send, sending, error, sent } = useV3Control(projectId, benchId);
  const entries = useV3ControlEntries(view, sent);
  const last = lastControlOf(entries, "settings.set");
  const availability = controlAvailability(view.record.phase, "settings.set");
  const settings = view.record.settings;
  const [typed, setTyped] = useState<Typed>({});
  // The record moved away from the value that a typed text was typed against:
  // drop that text (an update during render, as React advises for state that
  // follows a prop).
  if (V3_SETTABLE_SETTINGS.some((key) => isStale(typed, key, settings[key]))) {
    setTyped((current) => withoutStale(current, settings));
  }
  const ids = { open_cap: useId(), round_limit: useId() };
  const errorIds = { open_cap: useId(), round_limit: useId() };
  const hintIds = { open_cap: useId(), round_limit: useId() };
  const sendErrorId = useId();

  const draft: SettingsDraft = {
    open_cap: textOf(typed, "open_cap", settings.open_cap),
    round_limit: textOf(typed, "round_limit", settings.round_limit),
  };
  const change = settingsChange(draft, settings);
  const waiting = last?.status === "sent";
  const disabled = !availability.available;
  const canSend = !disabled && !sending && !waiting && change.request !== null;

  async function submit() {
    if (!canSend || change.request === null) return;
    await send(change.request);
  }

  return (
    <section
      aria-labelledby="v3-steer-settings-title"
      className={RAIL_PANEL}
      data-testid="steer-settings"
    >
      <header className={RAIL_PANEL_HEADER}>
        <h3 id="v3-steer-settings-title" className={EYEBROW}>
          Settings
        </h3>
        <span className="text-12 text-text-secondary">
          the kernel applies a change at its next pass
        </span>
      </header>
      <form
        className={RAIL_PANEL_BODY}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {V3_SETTABLE_SETTINGS.map((key) => {
            const fieldError = change.errors[key];
            return (
              <div key={key} className="flex min-w-0 flex-col">
                <label htmlFor={ids[key]} className={FIELD_LABEL_CLASS}>
                  {SETTING_LABELS[key]}
                </label>
                <input
                  id={ids[key]}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  data-testid={TEST_IDS[key]}
                  data-setting={key}
                  value={draft[key]}
                  disabled={disabled}
                  aria-invalid={fieldError !== undefined}
                  aria-describedby={fieldError !== undefined ? errorIds[key] : hintIds[key]}
                  onChange={(event) => {
                    const text = event.target.value;
                    setTyped((current) => ({ ...current, [key]: { text, base: settings[key] } }));
                  }}
                  className={`${INPUT_CLASS} font-mono`}
                />
                {fieldError === undefined ? (
                  <p id={hintIds[key]} className="mt-1.5 text-12 text-text-secondary">
                    {HINTS[key]}
                  </p>
                ) : (
                  // One line under a field: the error takes the place of the
                  // hint. A hint that opens with the words of the error is
                  // that line, so the operator reads the rule one time.
                  <p
                    id={errorIds[key]}
                    role="alert"
                    data-testid="steer-setting-error"
                    data-setting={key}
                    className={FIELD_ERROR_CLASS}
                  >
                    {HINTS[key].startsWith(fieldError) ? HINTS[key] : fieldError}
                  </p>
                )}
              </div>
            );
          })}
        </div>
        <div>
          <Button
            type="submit"
            size="sm"
            data-testid="steer-settings-send"
            isDisabled={disabled}
            isHeld={!canSend}
            aria-describedby={error !== null ? sendErrorId : undefined}
          >
            Change the settings
          </Button>
        </div>
        <p data-testid="steer-settings-now" className="text-12 text-text-secondary">
          Now: open cap {settings.open_cap}
          {capIsUnused(view.record) && " (not used in auto mode)"}, round limit{" "}
          {settings.round_limit}. The other settings stay as init set them.
        </p>
        {disabled && <p className="text-12 text-text-secondary">{availability.reason}</p>}
        {last !== null && <ControlState entry={last} testId="steer-settings-state" />}
        {error !== null && (
          <p
            id={sendErrorId}
            role="alert"
            data-testid="steer-settings-error"
            className={FIELD_ERROR_CLASS}
          >
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

// Whether the operator typed in the field against a value that the record no
// longer holds.
function isStale(typed: Typed, key: DeliveryV3SettableSetting, value: number): boolean {
  const entry = typed[key];
  return entry !== undefined && entry.base !== value;
}

function withoutStale(typed: Typed, settings: Record<DeliveryV3SettableSetting, number>): Typed {
  const kept: Typed = {};
  for (const key of V3_SETTABLE_SETTINGS) {
    const entry = typed[key];
    if (entry !== undefined && !isStale(typed, key, settings[key])) kept[key] = entry;
  }
  return kept;
}

// The text of a field: what the operator typed against the value that the
// record holds now, else that value.
function textOf(typed: Typed, key: DeliveryV3SettableSetting, value: number): string {
  const entry = typed[key];
  return entry !== undefined && !isStale(typed, key, value) ? entry.text : String(value);
}
