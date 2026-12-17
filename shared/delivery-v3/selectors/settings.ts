// The settings of a running delivery of contract 3 that the operator changes
// in Steer (DCB-WU-031, DCB-TC-134, DCB-TC-135): the open cap and the round
// limit, and no other setting.
//
// A change goes to the kernel as one `settings.set` with a target of null and
// only the settings that differ from the record, so a change of the open cap
// to 6 sends `{open_cap: 6}` and no other key. The bench checks each value
// before it sends it: the open cap is a whole number of 0 or more (0 is no
// cap), and the round limit a whole number of 1 or more. The words of each
// error are the same in Steer and in the 400 of POST .../delivery/v3/controls.

import {
  V3_SETTABLE_SETTINGS,
  V3_SETTING_MIN,
  type DeliveryV3SettableSetting,
  type DeliveryV3Settings,
} from "../contract";
import type { V3ControlRequest } from "./plan";

/** The name of each setting that Steer changes, as the operator reads it. */
export const SETTING_LABELS: Readonly<Record<DeliveryV3SettableSetting, string>> = {
  open_cap: "Open cap",
  round_limit: "Round limit",
};

export const NO_SETTING_ERROR = "A settings.set names at least one setting";

/** Whether `key` names a setting that a `settings.set` changes. */
export function isSettableSetting(key: string): key is DeliveryV3SettableSetting {
  return (V3_SETTABLE_SETTINGS as readonly string[]).includes(key);
}

/**
 * The error of a value of the setting, or null for a valid one:
 * `Open cap: 0 or more`, `Round limit: 1 or more`, `Open cap: a whole number`.
 */
export function settingValueError(key: DeliveryV3SettableSetting, value: unknown): string | null {
  const label = SETTING_LABELS[key];
  // A safe integer, as `z.number().int()` of the control type takes it.
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return `${label}: a whole number`;
  const min = V3_SETTING_MIN[key];
  return value < min ? `${label}: ${min} or more` : null;
}

/** The errors of the data of a `settings.set`, none for valid data. */
export function settingsSetErrors(data: Record<string, unknown>): string[] {
  const keys = Object.keys(data);
  if (keys.length === 0) return [NO_SETTING_ERROR];
  return keys.flatMap((key) => {
    if (!isSettableSetting(key)) {
      return [
        `A settings.set has no setting ${key}: it sets ${V3_SETTABLE_SETTINGS.join(" and ")}`,
      ];
    }
    const error = settingValueError(key, data[key]);
    return error === null ? [] : [error];
  });
}

/**
 * The number of the text of a field, or NaN for a text that is no number. An
 * empty text is no number.
 */
export function settingInputValue(text: string): number {
  const trimmed = text.trim();
  return /^-?\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/** The text of each field of Steer, as the operator typed it. */
export type SettingsDraft = Record<DeliveryV3SettableSetting, string>;

/** The fields of Steer as the record holds them. */
export function settingsDraftOf(settings: DeliveryV3Settings): SettingsDraft {
  return {
    open_cap: String(settings.open_cap),
    round_limit: String(settings.round_limit),
  };
}

export interface SettingsChange {
  // The error of each field with an invalid value.
  errors: Partial<Record<DeliveryV3SettableSetting, string>>;
  // The settings that differ from the record, each with its new value.
  changed: Partial<Record<DeliveryV3SettableSetting, number>>;
  // The `settings.set` to send, or null when a field has an error or no
  // setting differs from the record.
  request: V3ControlRequest | null;
}

/** The change of the fields `draft` against the settings of the record. */
export function settingsChange(draft: SettingsDraft, settings: DeliveryV3Settings): SettingsChange {
  const errors: SettingsChange["errors"] = {};
  const changed: SettingsChange["changed"] = {};
  for (const key of V3_SETTABLE_SETTINGS) {
    const value = settingInputValue(draft[key]);
    const error = settingValueError(key, value);
    if (error !== null) errors[key] = error;
    else if (value !== settings[key]) changed[key] = value;
  }
  const valid = Object.keys(errors).length === 0;
  const request: V3ControlRequest | null =
    valid && Object.keys(changed).length > 0
      ? { kind: "settings.set", target: null, data: { ...changed } }
      : null;
  return { errors, changed, request };
}

/** The settings of a `settings.set` in words: `open cap 6, round limit 4`. */
export function settingsSetText(data: Record<string, unknown>): string {
  return Object.entries(data)
    .map(([key, value]) => {
      const label = isSettableSetting(key) ? SETTING_LABELS[key].toLowerCase() : key;
      return `${label} ${String(value)}`;
    })
    .join(", ");
}
