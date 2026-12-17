import type { DeliveryV3Settings } from "@roubo/shared/delivery-v3/contract";
import { selectPlanSettings } from "@roubo/shared/delivery-v3/selectors/plan";

// The settings of the record on the plan confirmation, read-only
// (DCB-TC-132): the open cap, the round limit, the branch prefix, the tracker
// and the use of an API key. The plan has no input for a setting: a setting
// changes through its own control once the delivery runs.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

export default function PlanSettings({ settings }: { settings: DeliveryV3Settings }) {
  const model = selectPlanSettings(settings);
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
      className="flex flex-col gap-1.5"
    >
      <h4 id="plan-settings-title" className={EYEBROW}>
        Settings
      </h4>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-12">
        {rows.map((row) => (
          <div key={row.key} className="contents">
            <dt className="text-text-secondary">{row.label}</dt>
            <dd
              data-testid={`plan-setting-${row.key}`}
              className={`min-w-0 break-all text-text-primary ${row.mono === true ? "font-mono" : ""}`}
            >
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
      <p data-testid="plan-setting-api-key" className="text-12 text-text-body">
        {model.apiKeyText}
      </p>
    </section>
  );
}
