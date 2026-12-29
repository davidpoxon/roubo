import type { DeliveryV3Settings } from "@roubo/shared/delivery-v3/contract";
import {
  PLAN_SETTINGS_NOTE,
  PLAN_SETTINGS_SOURCE_TEXT,
  selectPlanSettings,
} from "@roubo/shared/delivery-v3/selectors/plan";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The panel of the settings of the record on the plan confirmation, read-only
// (DCB-TC-132): the open cap, the round limit, the branch prefix, the tracker
// and the use of an API key as the line "API key: not allowed" (the words of
// DCB-TC-132), with where they come from. The plan has no input
// for a setting: the steer screen changes the open cap and the round limit
// once the delivery runs, and the note says so.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

export default function PlanSettings({
  settings,
  unusedCap = false,
}: {
  settings: DeliveryV3Settings;
  // True for auto mode, which has no open cap (see selectors/unattended.ts).
  unusedCap?: boolean;
}) {
  const model = selectPlanSettings(settings, unusedCap);
  const rows: Array<{ key: string; label: string; value: string; mono?: boolean }> = [
    { key: "open-cap", label: "Open cap", value: model.openCapText },
    { key: "round-limit", label: "Round limit", value: model.roundLimitText },
    { key: "branch-prefix", label: "Branch prefix", value: model.branchPrefix, mono: true },
    { key: "tracker", label: "Tracker", value: model.trackerText },
  ];
  return (
    <section
      aria-labelledby="plan-settings-title"
      data-testid="plan-settings"
      className={RAIL_PANEL}
    >
      <header className={RAIL_PANEL_HEADER}>
        <h3 id="plan-settings-title" className={EYEBROW}>
          Settings
        </h3>
        <span data-testid="plan-settings-source" className="text-12 text-text-secondary">
          {PLAN_SETTINGS_SOURCE_TEXT}
        </span>
      </header>
      <div className={RAIL_PANEL_BODY}>
        <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-13">
          {rows.map((row) => (
            <div key={row.key} className="contents">
              <dt className="text-text-secondary">{row.label}</dt>
              <dd
                data-testid={`plan-setting-${row.key}`}
                className={`min-w-0 break-all text-text-body ${row.mono === true ? "font-mono text-12" : ""}`}
              >
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
        <p data-testid="plan-setting-api-key" className="text-13 text-text-body">
          {model.apiKeyText}
        </p>
        <p data-testid="plan-settings-note" className="text-12 text-text-secondary">
          {PLAN_SETTINGS_NOTE}
        </p>
      </div>
    </section>
  );
}
