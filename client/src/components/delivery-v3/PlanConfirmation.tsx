import { useContext, useId, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type {
  DeliveryV3Mode,
  DeliveryV3PermissionMode,
  DeliveryV3Plan,
} from "@roubo/shared/delivery-v3/contract";
import { controlAvailability, controlStatus } from "@roubo/shared/delivery-v3/selectors/controls";
import {
  PLAN_MODE_TEXT,
  PLAN_SOURCE_YOU,
  incompleteOverrides,
  onlyRoleChanges,
  parseSoftBudget,
  permissionModeChoices,
  planChangeText,
  planChanges,
  planChoices,
  planJoinLines,
  planOverrides,
  planOverridesText,
  planChangeNote,
  selectPlan,
  selectPlanRefusal,
  unitMarked,
  unitOverride,
  waitingPlanConfirm,
  waitingPlanEdits,
  type PlanChanges,
  type PlanRoleModel,
  type PlanUnitModel,
  type UnitEdit,
  type UnitParams,
} from "@roubo/shared/delivery-v3/selectors/plan";
import { capIsUnused } from "@roubo/shared/delivery-v3/selectors/unattended";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { deliveryViewQueryKey } from "../../hooks/useDeliveryView";
import { usePressHold } from "../../hooks/usePressHold";
import * as api from "../../lib/api";
import Button from "../ui/Button";
import Callout from "../ui/Callout";
import { focusRing } from "../ui/focus-ring";
import { FIELD_ERROR_CLASS, FIELD_LABEL_CLASS, INPUT_CLASS } from "../ui/styles";
import PermissionMode from "./PermissionMode";
import PlanEstimates from "./PlanEstimates";
import PlanSettings from "./PlanSettings";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The plan confirmation of a delivery of contract 3 (DCB-WU-009): the tab of a
// record in the phase `awaiting_confirmation`. The `plan` region has two
// panels: the roles, side by side, each with what it does, and the plan as a
// table with a group of rows for each stack and a group for the gates. A row
// has the kind and the size of the unit, and whether its model and effort come
// from the staffing table or from the operator. The `confirm` region beside it
// has four panels: the settings of the record, the permission mode, the
// estimates (see PlanEstimates), and the confirmation with the changes of the
// operator, the soft budget and the mode. The panel of the permission mode has a
// choice for a record that takes the mode with the plan (#2198), and the
// confirmation then sends the mode that the panel shows.
//
// The operator changes the model and the effort of a unit here, and the
// confirmation sends each such change as an override. A change of a role goes
// to the kernel at once as a `plan.edit`, and the confirmation waits until the
// kernel writes the plan of the edit.
//
// The plan that the operator saw. The tab keeps the plan it showed first.
// When the record holds another plan, it marks each changed or new unit, each
// changed role and the limit, shows the `refusal` region over the plan, and
// offers no confirmation until the operator accepts the new plan as seen: the
// bench never sends a hash that the operator has not seen (DCB-TC-041). A new
// plan whose only changes come from the operator's own role edits needs no
// second look. A marked unit says what it was before. The notice names a unit
// whose only change is the units that it waits for, and the estimates carry
// no mark. A confirmation that the kernel refused
// shows its reason in the `refusal` region too (DCB-TC-042). `shownPlan` is
// the plan that a screen fixture showed before the plan of its record.
//
// "Use the new plan" and "Confirm the plan" are one button element, so the
// focus stays on it when the operator takes the new plan. The confirmation is
// held for a moment after that press (see usePressHold): a double click takes
// the new plan and does not confirm it. One click needs the hold too: the
// button is the submit button before the browser ends the click, so the same
// click submits the form. While the confirmation waits, for this
// or for another reason, it is held and sends nothing, because a disabled
// button loses the focus (see Button).

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const SELECT_CLASS = `min-w-0 rounded-control border bg-bg-field px-2 py-1 text-12 text-text-primary ${focusRing}`;
const KV = "grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-13";
const CELL = "px-3 py-2 align-top";
// A column head, as the prototype has it: small, in the secondary tone, as
// written.
const HEAD_CELL = "px-3 py-2 text-11 font-medium text-text-secondary";
const GROUP_CELL = "bg-bg-hover px-3 py-1.5 text-left text-12 font-normal";
const CHANGED_BADGE =
  "shrink-0 rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";

const MODES: readonly DeliveryV3Mode[] = ["attended", "auto"];

/** What the confirmation does, under its button. */
const CONFIRM_NOTE =
  "Your confirmation starts the delivery. Roubo runs no merge command: you merge each layer on the forge. The kernel refuses the confirmation when the plan changes first.";

function ChangedBadge({ text = "changed" }: { text?: string }) {
  return (
    <span data-testid="plan-changed-mark" className={CHANGED_BADGE}>
      {text}
    </span>
  );
}

// A select of the plan, with the options of the plan and the value it holds.
function ChoiceSelect({
  label,
  value,
  options,
  onChange,
  testId,
  unset = false,
  own = false,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  testId: string;
  unset?: boolean;
  // The operator set the value: the field has the accent border.
  own?: boolean;
}) {
  // An empty value is "Not set": a field that the plan does not name. It
  // stays an option while `unset` is true, so the operator can set it back.
  const all = [
    ...(value === "" || unset ? [""] : []),
    ...(options.includes(value) || value === "" ? [] : [value]),
    ...options,
  ];
  return (
    <select
      aria-label={label}
      data-testid={testId}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className={`${SELECT_CLASS} ${own ? "border-accent" : "border-border-control"}`}
    >
      {all.map((option) => (
        <option key={option} value={option}>
          {option === "" ? "Not set" : option}
        </option>
      ))}
    </select>
  );
}

export default function PlanConfirmation({
  view,
  projectId,
  benchId,
  shownPlan,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  shownPlan?: DeliveryV3Plan | undefined;
}) {
  const { record, controls } = view;
  const queryClient = useContext(QueryClientContext);
  const budgetId = useId();
  const modeId = useId();
  const confirmNoteId = useId();

  const [seen, setSeen] = useState<DeliveryV3Plan>(shownPlan ?? record.plan);
  const [edits, setEdits] = useState<Record<string, UnitEdit>>({});
  const [roleDrafts, setRoleDrafts] = useState<Record<string, UnitParams>>({});
  // The plan.edit controls this tab sent: the control_seq and the role.
  const [ownEdits, setOwnEdits] = useState<Array<{ seq: number; role: string }>>([]);
  const [editing, setEditing] = useState(false);
  const [budget, setBudget] = useState("");
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [mode, setMode] = useState<DeliveryV3Mode>(record.mode);
  // The permission mode that the operator chose, or null for the one of the record.
  const [ownPermission, setOwnPermission] = useState<DeliveryV3PermissionMode | null>(null);
  const [sending, setSending] = useState(false);
  const [sentSeq, setSentSeq] = useState<number | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const { held, hold } = usePressHold();

  const refresh = () =>
    void queryClient?.invalidateQueries({ queryKey: deliveryViewQueryKey(projectId, benchId) });

  // A new plan that only the operator's own role edits made is the plan the
  // operator asked for: it is seen at once. A new plan with any other change
  // gets its marks (DCB-TC-041).
  const ownSent = ownEdits.some(({ seq }) => controlStatus(record, seq).status === "sent");
  const ownHandled = ownEdits.length > 0 && !ownSent;
  const ownApplied =
    ownHandled &&
    record.plan.hash !== seen.hash &&
    onlyRoleChanges(
      planChanges(seen, record.plan),
      record.plan,
      ownEdits.map(({ role }) => role),
    );
  // The state follows the record as the render reads it, so it changes here
  // and not in an effect.
  if (ownHandled) {
    if (ownApplied) setSeen(record.plan);
    setOwnEdits([]);
    setRoleDrafts({});
  }

  const planChanged = record.plan.hash !== seen.hash && !ownApplied;
  const changes: PlanChanges | null = planChanged ? planChanges(seen, record.plan) : null;
  const plan = selectPlan(record);
  const joinLines = planJoinLines(record, mode);
  const choices = planChoices(record.plan);
  const refusal = selectPlanRefusal(record, controls);
  // An own plan.edit waits from its answer on, also before the next read of
  // the view lists it in `controls` (DCB-TC-040).
  const editsWaiting = waitingPlanEdits(record, controls).length > 0 || editing || ownSent;
  const confirmWaiting =
    waitingPlanConfirm(record, controls) !== undefined ||
    (sentSeq !== null && controlStatus(record, sentSeq).status === "sent");
  const phase = controlAvailability(record.phase, "plan.confirm");
  const incomplete = incompleteOverrides(record.plan, edits);
  const permissionChoices = permissionModeChoices(record);
  // A choice that the record no longer offers, such as `bypassPermissions` after
  // a change of the ledger, does not count.
  const chosenPermission = permissionChoices?.find((known) => known === ownPermission) ?? null;
  const permission = permissionChoices?.find(
    (known) => known === (chosenPermission ?? record.host.permission_mode),
  );

  const blocked: string | null = !phase.available
    ? phase.reason
    : planChanged
      ? "The confirmation is available after you take the new plan. Your budget, your mode and your model changes stay."
      : editsWaiting
        ? "The kernel applies your change of a role. The confirmation opens again with the new plan."
        : confirmWaiting
          ? "The confirmation is sent. The delivery starts once the kernel applies it."
          : sending
            ? "Sending the confirmation..."
            : incomplete.length > 0
              ? `Set the model and the effort of ${incomplete.join(", ")}: the plan names no value for one of them, and a change of a unit sets both.`
              : null;

  // The model and the effort of `unit` are the ones of `plannedParams`, so a
  // unit that takes the value of its role shows that value. A field that the
  // plan does not name shows empty until the operator sets it.
  const paramsOf = (unit: PlanUnitModel): UnitParams => ({
    model: edits[unit.id]?.model ?? unit.model ?? "",
    effort: edits[unit.id]?.effort ?? unit.effort ?? "",
  });
  // An edit keeps only the fields that the operator set. A field set back to
  // "Not set" leaves the edit, and an edit with no field is no edit.
  const setUnit = (unit: PlanUnitModel, patch: Partial<UnitParams>) =>
    setEdits((current) => {
      const merged: UnitEdit = { ...current[unit.id], ...patch };
      const edit: UnitEdit = {
        ...(merged.model !== undefined && merged.model !== "" && { model: merged.model }),
        ...(merged.effort !== undefined && merged.effort !== "" && { effort: merged.effort }),
      };
      const rest = Object.fromEntries(Object.entries(current).filter(([id]) => id !== unit.id));
      return edit.model === undefined && edit.effort === undefined
        ? rest
        : { ...rest, [unit.id]: edit };
    });
  const unitEdited = (unit: PlanUnitModel) =>
    unitOverride(record.plan, unit, edits[unit.id]) !== null;

  const roleParams = (role: PlanRoleModel): UnitParams =>
    roleDrafts[role.role] ?? { model: role.model, effort: role.effort };
  const setRole = (role: PlanRoleModel, patch: Partial<UnitParams>) =>
    setRoleDrafts((current) => ({ ...current, [role.role]: { ...roleParams(role), ...patch } }));

  async function changeRole(role: PlanRoleModel) {
    const params = roleParams(role);
    setEditing(true);
    setSendError(null);
    try {
      const sent = await api.sendDeliveryV3Control(projectId, benchId, {
        kind: "plan.edit",
        target: null,
        data: { role: role.role, model: params.model, effort: params.effort },
      });
      setOwnEdits((current) => [...current, { seq: sent.control_seq, role: role.role }]);
      refresh();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err));
    } finally {
      setEditing(false);
    }
  }

  async function confirm() {
    if (held || blocked !== null) return;
    const parsed = parseSoftBudget(budget);
    if (!parsed.ok) {
      setBudgetError(parsed.error);
      return;
    }
    setBudgetError(null);
    if (seen.hash === null) return;
    setSending(true);
    setSendError(null);
    try {
      const sent = await api.confirmDeliveryV3Plan(projectId, benchId, {
        plan_hash: seen.hash,
        overrides: planOverrides(record.plan, edits),
        soft_budget_usd: parsed.value,
        mode,
        ...(permission !== undefined && { permission_mode: permission }),
      });
      setSentSeq(sent.control_seq);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
      refresh();
    }
  }

  const acceptNewPlan = () => {
    setSeen(record.plan);
    setSendError(null);
    hold();
  };

  const showRefusal = refusal !== null || changes !== null;
  const changeText = planChanged ? planChangeText(seen, record.plan) : null;
  const paramsEdited = (unit: PlanUnitModel, field: keyof UnitParams) => {
    const value = edits[unit.id]?.[field];
    return value !== undefined && value !== unit[field];
  };

  const unitRow = (unit: PlanUnitModel) => {
    const params = paramsOf(unit);
    const added = changes?.units[unit.id] === "added";
    // A unit whose only change is what it waits for has no mark: the notice
    // above the plan names it.
    const changed = unitMarked(changes, unit.id);
    const edited = unitEdited(unit);
    const source = edited ? PLAN_SOURCE_YOU : unit.sourceText;
    const changeLine = changeText?.units[unit.id];
    return (
      <tr
        key={unit.id}
        data-testid="plan-unit"
        data-unit={unit.id}
        data-changed={changed}
        data-edited={edited}
        className="border-t border-border"
      >
        <th
          scope="row"
          className={`${CELL} whitespace-nowrap border-l-2 text-left font-mono text-12 font-normal text-text-secondary ${
            changed ? "border-l-accent" : "border-l-transparent"
          }`}
        >
          {unit.id}
        </th>
        <td className={`${CELL} min-w-0`}>
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <span data-testid="plan-unit-title" className="min-w-0 break-words text-text-primary">
              {unit.title}
            </span>
            {added && <ChangedBadge text="new" />}
            {!added && changed && <ChangedBadge />}
            {edited && (
              <span data-testid="plan-unit-edited" className="sr-only">
                your change
              </span>
            )}
          </span>
          {changeLine !== undefined && changeLine !== "" && (
            <span data-testid="plan-unit-change" className="block text-12 text-text-secondary">
              {changeLine}
            </span>
          )}
        </td>
        <td
          data-testid="plan-unit-kind"
          className={`${CELL} whitespace-nowrap font-mono text-12 text-text-secondary`}
        >
          {unit.kindText}
        </td>
        <td className={CELL}>
          <ChoiceSelect
            label={`Model of ${unit.id}`}
            testId="plan-unit-model"
            value={params.model}
            options={choices.models}
            unset={unit.model === null}
            own={paramsEdited(unit, "model")}
            onChange={(model) => setUnit(unit, { model })}
          />
        </td>
        <td className={CELL}>
          <ChoiceSelect
            label={`Effort of ${unit.id}`}
            testId="plan-unit-effort"
            value={params.effort}
            options={choices.efforts}
            unset={unit.effort === null}
            own={paramsEdited(unit, "effort")}
            onChange={(effort) => setUnit(unit, { effort })}
          />
        </td>
        <td
          data-testid="plan-unit-source"
          className={`${CELL} whitespace-nowrap text-12 ${
            source === PLAN_SOURCE_YOU ? "font-medium text-text-primary" : "text-text-secondary"
          }`}
        >
          {source}
        </td>
        <td
          data-testid="plan-unit-cost"
          className={`${CELL} whitespace-nowrap text-right tabular-nums text-text-body`}
        >
          {unit.costText}
        </td>
        <td
          data-testid="plan-unit-time"
          className={`${CELL} whitespace-nowrap text-right tabular-nums text-text-body`}
        >
          {unit.timeText}
        </td>
      </tr>
    );
  };

  return (
    <div data-testid="plan-confirmation" className="flex min-w-0 flex-col gap-3">
      {showRefusal && (
        <section data-region="refusal" aria-label="The plan changed">
          <Callout
            role="alert"
            title={
              refusal !== null
                ? "The kernel refused your confirmation"
                : "The plan changed after you saw it"
            }
          >
            {refusal !== null && <p data-testid="plan-refusal-reason">{refusal.reason}</p>}
            <p data-testid="plan-changed-note">
              {planChangeNote(record.plan, changeText, refusal !== null)}
            </p>
          </Callout>
        </section>
      )}
      <div className="flex min-w-0 flex-col items-stretch gap-3 lg:flex-row lg:items-start">
        <div data-region="plan" className="flex min-w-0 flex-1 flex-col gap-3">
          <section aria-labelledby="plan-roles-title" className={RAIL_PANEL}>
            <header className={RAIL_PANEL_HEADER}>
              <h3 id="plan-roles-title" className={EYEBROW}>
                Roles
              </h3>
              <span className="text-12 text-text-secondary">
                a role change makes a new plan, and the bench shows it before you confirm
              </span>
            </header>
            <ul className="grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-3 p-3">
              {plan.roles.map((role) => {
                const params = roleParams(role);
                const drafted = params.model !== role.model || params.effort !== role.effort;
                const roleChange = changes?.roles[role.role];
                return (
                  <li
                    key={role.role}
                    data-testid="plan-role"
                    data-role={role.role}
                    data-changed={roleChange !== undefined}
                    className="flex min-w-0 flex-col gap-1.5"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                        <span className="break-all font-mono text-12 text-text-primary">
                          {role.role}
                        </span>
                        {roleChange !== undefined && <ChangedBadge />}
                      </span>
                      <span data-testid="plan-role-text" className="text-11 text-text-secondary">
                        {role.text}
                      </span>
                    </span>
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <ChoiceSelect
                        label={`Model of the role ${role.role}`}
                        testId="plan-role-model"
                        value={params.model}
                        options={choices.models}
                        own={params.model !== role.model}
                        onChange={(model) => setRole(role, { model })}
                      />
                      <ChoiceSelect
                        label={`Effort of the role ${role.role}`}
                        testId="plan-role-effort"
                        value={params.effort}
                        options={choices.efforts}
                        own={params.effort !== role.effort}
                        onChange={(effort) => setRole(role, { effort })}
                      />
                      <Button
                        size="sm"
                        data-testid="plan-role-change"
                        // The name starts with the text of the button (WCAG 2.1 SC 2.5.3).
                        aria-label={`Change role: ${role.role}`}
                        isDisabled={!phase.available}
                        isHeld={!drafted || editsWaiting}
                        onPress={() => void changeRole(role)}
                      >
                        Change role
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>

          <section aria-labelledby="plan-title" className={RAIL_PANEL}>
            <header className={RAIL_PANEL_HEADER}>
              <h3 id="plan-title" className={EYEBROW}>
                Plan
              </h3>
              <span data-testid="plan-summary" className="text-12 text-text-secondary">
                {plan.summaryText}
              </span>
              {changes?.parallelLimit === true && <ChangedBadge />}
              {plan.hash !== null && (
                <span className="ml-auto min-w-0 break-all font-mono text-11 text-text-secondary">
                  plan <span data-testid="plan-hash">{plan.hash}</span>
                </span>
              )}
            </header>
            {plan.noteText !== null && (
              <p data-testid="plan-note" className="p-3 text-12 text-text-secondary">
                {plan.noteText}
              </p>
            )}
            {joinLines.length > 0 && (
              <ul data-testid="plan-joins" className="px-3 pb-3 text-12 text-text-secondary">
                {joinLines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            <div className="min-w-0 overflow-x-auto">
              <table data-testid="plan-units" className="w-full min-w-[47.5rem] text-left text-13">
                <thead>
                  <tr>
                    <th scope="col" className={HEAD_CELL}>
                      Unit
                    </th>
                    <th scope="col" className={HEAD_CELL}>
                      Title
                    </th>
                    <th scope="col" className={HEAD_CELL}>
                      Kind · size
                    </th>
                    <th scope="col" className={HEAD_CELL}>
                      Model
                    </th>
                    <th scope="col" className={HEAD_CELL}>
                      Effort
                    </th>
                    <th scope="col" className={HEAD_CELL}>
                      From
                    </th>
                    <th scope="col" className={`${HEAD_CELL} text-right`}>
                      Cost
                    </th>
                    <th scope="col" className={`${HEAD_CELL} text-right`}>
                      Time
                    </th>
                  </tr>
                </thead>
                {plan.stacks.map((stack) => (
                  <tbody
                    key={stack.id ?? "no-stack"}
                    aria-label={stack.label}
                    data-testid="plan-stack"
                    data-stack={stack.id ?? ""}
                  >
                    <tr className="border-t border-border">
                      <th colSpan={8} scope="rowgroup" className={GROUP_CELL}>
                        {stack.id === null ? (
                          <span className="text-text-primary">No stack</span>
                        ) : (
                          <>
                            <span className="font-mono text-text-primary">{stack.id}</span>
                            {stack.repo !== null && (
                              <span className="ml-2 font-mono text-text-secondary">
                                {stack.repo}
                              </span>
                            )}
                          </>
                        )}
                      </th>
                    </tr>
                    {stack.units.map(unitRow)}
                  </tbody>
                ))}
                {plan.gates.length > 0 && (
                  <tbody aria-label="Gates" data-testid="plan-gates">
                    <tr className="border-t border-border">
                      <th colSpan={8} scope="rowgroup" className={GROUP_CELL}>
                        <span className="text-text-primary">Gates</span>
                      </th>
                    </tr>
                    {plan.gates.map(unitRow)}
                  </tbody>
                )}
              </table>
            </div>
          </section>
        </div>

        <aside
          data-region="confirm"
          aria-label="Confirm the plan"
          className="flex w-full shrink-0 flex-col gap-3 lg:w-80"
        >
          <PlanSettings settings={record.settings} unusedCap={capIsUnused(record, mode)} />
          <PermissionMode
            host={record.host}
            choices={permissionChoices}
            chosen={chosenPermission}
            onChoose={setOwnPermission}
          />
          <PlanEstimates estimates={plan.estimates} />
          <section aria-labelledby="plan-confirm-title" className={RAIL_PANEL}>
            <header className={RAIL_PANEL_HEADER}>
              <h3 id="plan-confirm-title" className={EYEBROW}>
                Confirm
              </h3>
              {plan.hash !== null && (
                <span className="ml-auto min-w-0 break-all font-mono text-11 text-text-secondary">
                  plan {plan.hash}
                </span>
              )}
            </header>
            <form
              className={RAIL_PANEL_BODY}
              onSubmit={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              <dl className={KV}>
                <div className="contents">
                  <dt className="text-text-secondary">At a time</dt>
                  <dd className="flex min-w-0 flex-wrap items-center gap-2">
                    <span data-testid="plan-parallel-limit" className="tabular-nums text-text-body">
                      {plan.parallelText}
                    </span>
                    {changes?.parallelLimit === true && <ChangedBadge />}
                  </dd>
                </div>
                <div className="contents">
                  <dt className="text-text-secondary">Your changes</dt>
                  <dd
                    data-testid="plan-overrides"
                    aria-live="polite"
                    className="min-w-0 break-words text-text-body"
                  >
                    {planOverridesText(record.plan, edits)}
                  </dd>
                </div>
              </dl>
              <div className="flex flex-col">
                <label htmlFor={budgetId} className={FIELD_LABEL_CLASS}>
                  Soft budget in USD
                </label>
                <input
                  id={budgetId}
                  data-testid="plan-soft-budget"
                  inputMode="decimal"
                  placeholder="No soft budget"
                  value={budget}
                  aria-invalid={budgetError !== null}
                  aria-describedby={budgetError !== null ? `${budgetId}-error` : undefined}
                  onChange={(event) => {
                    setBudget(event.target.value);
                    setBudgetError(null);
                  }}
                  className={INPUT_CLASS}
                />
                {budgetError !== null && (
                  <p
                    id={`${budgetId}-error`}
                    role="alert"
                    data-testid="plan-soft-budget-error"
                    className={FIELD_ERROR_CLASS}
                  >
                    {budgetError}
                  </p>
                )}
              </div>
              <div className="flex flex-col">
                <label htmlFor={modeId} className={FIELD_LABEL_CLASS}>
                  Mode
                </label>
                <select
                  id={modeId}
                  data-testid="plan-mode"
                  value={mode}
                  onChange={(event) => setMode(event.target.value as DeliveryV3Mode)}
                  className={INPUT_CLASS}
                >
                  {MODES.map((option) => (
                    <option key={option} value={option}>
                      {PLAN_MODE_TEXT[option]}
                    </option>
                  ))}
                </select>
              </div>
              {planChanged ? (
                <Button
                  variant="primary"
                  onPress={acceptNewPlan}
                  data-testid="plan-accept-new"
                  aria-describedby={confirmNoteId}
                >
                  Use the new plan
                </Button>
              ) : (
                <Button
                  type="submit"
                  variant="primary"
                  data-testid="plan-confirm"
                  isHeld={held || blocked !== null}
                  aria-describedby={confirmNoteId}
                >
                  Confirm the plan
                </Button>
              )}
              <p
                id={confirmNoteId}
                role={blocked !== null ? "status" : undefined}
                data-testid="plan-confirm-note"
                className="text-12 text-text-secondary"
              >
                {blocked ?? CONFIRM_NOTE}
              </p>
              {sendError !== null && (
                <p role="alert" data-testid="plan-send-error" className={FIELD_ERROR_CLASS}>
                  {sendError}
                </p>
              )}
            </form>
          </section>
        </aside>
      </div>
    </div>
  );
}
