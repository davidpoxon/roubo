// The app settings that `GET /settings` answers.
import { DEFAULT_JIG_SETTINGS, type SettingsResponse } from "@roubo/shared";

export function makeSettings(overrides: Partial<SettingsResponse> = {}): SettingsResponse {
  return { theme: "dark", contextWindow: 200_000, jigs: DEFAULT_JIG_SETTINGS, ...overrides };
}
