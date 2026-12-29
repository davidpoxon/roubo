import { useId } from "react";
import type {
  DeliveryV3PermissionMode,
  DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";
import {
  PERMISSION_MODE_TEXT,
  selectPermissionMode,
} from "@roubo/shared/delivery-v3/selectors/plan";
import Callout from "../ui/Callout";
import { FIELD_LABEL_CLASS, INPUT_CLASS } from "../ui/styles";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The panel of the permission mode of the agents of a delivery, on the plan
// confirmation (DCB-TC-132, DCB-TC-133): the mode of `host.permission_mode`
// as a badge, with its source in the head when `host.permission_mode_source`
// names one, such as "from the option of init". The modes `manual` and
// `dontAsk` deny each call that needs an approval, so the panel warns about
// them: the warning says so, names the mode and says what to do.
//
// With `choices`, a select takes the place of the badge (#2198): it starts with
// the mode of the record, and the confirmation of the plan sends the choice.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
// The badge of the mode, as the line of the main session has it: a quiet fill,
// and the danger fill for a mode that denies calls.
const BADGE = "rounded-sm px-1.5 py-px text-11";

export default function PermissionMode({
  host,
  choices = null,
  chosen = null,
  onChoose,
}: {
  host: DeliveryV3Record["host"];
  // The modes that the operator can confirm, or null for a read-only panel.
  choices?: readonly DeliveryV3PermissionMode[] | null;
  // The mode that the operator chose, or null for the one of the record.
  chosen?: DeliveryV3PermissionMode | null;
  onChoose?: (mode: DeliveryV3PermissionMode) => void;
}) {
  const model = selectPermissionMode(host, chosen, choices !== null);
  const selectId = useId();
  return (
    <section
      aria-labelledby="plan-permission-mode-title"
      data-testid="plan-permission-mode"
      className={RAIL_PANEL}
    >
      <header className={RAIL_PANEL_HEADER}>
        <h3 id="plan-permission-mode-title" className={EYEBROW}>
          Permission mode
        </h3>
        {model.sourceText !== null && (
          <span
            data-testid="plan-permission-mode-source"
            className="ml-auto text-12 text-text-secondary"
          >
            {model.sourceText}
          </span>
        )}
      </header>
      <div className={RAIL_PANEL_BODY}>
        {choices !== null && model.mode !== null ? (
          <div className="flex flex-col">
            <label htmlFor={selectId} className={FIELD_LABEL_CLASS}>
              Each agent
            </label>
            <select
              id={selectId}
              value={model.mode}
              onChange={(event) => onChoose?.(event.target.value as DeliveryV3PermissionMode)}
              className={INPUT_CLASS}
            >
              {choices.map((mode) => (
                <option key={mode} value={mode}>
                  {PERMISSION_MODE_TEXT[mode]}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <dl className="grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-x-3 text-13">
            <dt className="text-text-secondary">Each agent</dt>
            <dd className="min-w-0">
              {model.mode === null ? (
                <span data-testid="plan-permission-mode-value" className="text-text-secondary">
                  not named by the record
                </span>
              ) : (
                <span
                  data-testid="plan-permission-mode-value"
                  className={`break-all ${BADGE} ${
                    model.warning === null
                      ? "bg-bg-hover text-text-body"
                      : "bg-danger-surface text-danger-text"
                  }`}
                >
                  {model.mode}
                </span>
              )}
            </dd>
          </dl>
        )}
        {model.warning !== null && (
          <Callout role="alert" title={model.warning} data-testid="plan-permission-mode-warning">
            <p className="text-12">{model.warningNote}</p>
          </Callout>
        )}
      </div>
    </section>
  );
}
