import { useContext, useId, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type { DeliveryV3Mode, DeliveryV3Plan } from "@roubo/shared/delivery-v3/contract";
import { controlAvailability, controlStatus } from "@roubo/shared/delivery-v3/selectors/controls";
import {
  incompleteOverrides,
  onlyRoleChanges,
  parseSoftBudget,
  planChanges,
  planChoices,
  planOverrides,
  selectPlan,
  selectPlanRefusal,
  unitChanged,
  unitOverride,
  waitingPlanConfirm,
  waitingPlanEdits,
  type PlanChanges,
  type PlanRoleModel,
  type PlanUnitModel,
  type UnitEdit,
  type UnitParams,
} from "@roubo/shared/delivery-v3/selectors/plan";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { deliveryViewQueryKey } from "../../hooks/useDeliveryView";
import * as api from "../../lib/api";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import { FIELD_ERROR_CLASS, FIELD_LABEL_CLASS, INPUT_CLASS } from "../ui/styles";
import PermissionMode from "./PermissionMode";
import PlanSettings from "./PlanSettings";

// The plan confirmation of a delivery of contract 3 (DCB-WU-009): the tab of a
// record in the phase `awaiting_confirmation`. It shows the plan in full (its
// estimates, the parallel limit, the roles, and each stack with its units and
// their models and efforts) in the `plan` region, and the settings of the
// record, the permission mode, the soft budget, the mode and the
// confirmation in the `confirm` region beside it.
//
// The operator changes the model and the effort of a unit here, and the
// confirmation sends each such change as an override. A change of a role goes
// to the kernel at once as a `plan.edit`, and the confirmation waits until the
// kernel writes the plan of the edit.
//
// The plan that the operator saw. The tab keeps the plan it showed first.
// When the record holds another plan, it marks each part that changed, shows
// the `refusal` region over the plan, and offers no confirmation until the
// operator accepts the new plan as seen: the bench never sends a hash that
// the operator has not seen (DCB-TC-041). A new plan whose only changes come
// from the operator's own role edits needs no second look; any other change
// is marked. A confirmation that the kernel refused shows its reason in the
// `refusal` region too (DCB-TC-042).

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const SELECT_CLASS = `min-w-0 rounded-control border border-border-control bg-bg-field px-2 py-1 text-12 text-text-primary ${focusRing}`;
const CHANGED_BADGE =
  "shrink-0 rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";

const MODES: readonly DeliveryV3Mode[] = ["attended", "auto"];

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
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  testId: string;
  unset?: boolean;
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
      className={SELECT_CLASS}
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
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
}) {
  const { record, controls } = view;
  const queryClient = useContext(QueryClientContext);
  const budgetId = useId();
  const modeId = useId();
  const confirmNoteId = useId();

  const [seen, setSeen] = useState<DeliveryV3Plan>(record.plan);
  const [edits, setEdits] = useState<Record<string, UnitEdit>>({});
  const [roleDrafts, setRoleDrafts] = useState<Record<string, UnitParams>>({});
  // The plan.edit controls this tab sent: the control_seq and the role.
  const [ownEdits, setOwnEdits] = useState<Array<{ seq: number; role: string }>>([]);
  const [editing, setEditing] = useState(false);
  const [budget, setBudget] = useState("");
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [mode, setMode] = useState<DeliveryV3Mode>(record.mode);
  const [sending, setSending] = useState(false);
  const [sentSeq, setSentSeq] = useState<number | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);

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

  const blocked: string | null = !phase.available
    ? phase.reason
    : planChanged
      ? "The plan changed after you saw it. Read the marked parts, then accept the new plan."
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
    const parsed = parseSoftBudget(budget);
    if (!parsed.ok) {
      setBudgetError(parsed.error);
      return;
    }
    setBudgetError(null);
    if (seen.hash === null || blocked !== null) return;
    setSending(true);
    setSendError(null);
    try {
      const sent = await api.confirmDeliveryV3Plan(projectId, benchId, {
        plan_hash: seen.hash,
        overrides: planOverrides(record.plan, edits),
        soft_budget_usd: parsed.value,
        mode,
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
  };

  const showRefusal = refusal !== null || changes !== null;

  return (
    <div
      data-testid="plan-confirmation"
      className="flex min-h-0 flex-1 flex-col items-stretch gap-4 lg:flex-row lg:items-start"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 self-stretch">
        {showRefusal && (
          <section
            data-region="refusal"
            role="alert"
            aria-label="The plan changed"
            className="flex flex-col gap-2 rounded-control border border-danger-border bg-danger-surface p-3 text-13"
          >
            {refusal !== null && (
              <p data-testid="plan-refusal-reason" className="text-danger-text">
                <span className="font-medium">The kernel refused the confirmation: </span>
                {refusal.reason}
              </p>
            )}
            {changes !== null && (
              <>
                <p data-testid="plan-changed-note" className="text-text-body">
                  The plan changed after you saw it. Each changed part is marked
                  {changes.removed.length > 0 && (
                    <>
                      , and these units left it:{" "}
                      <span data-testid="plan-removed-units" className="font-mono">
                        {changes.removed.join(", ")}
                      </span>
                    </>
                  )}
                  .
                </p>
                <div>
                  <Button onPress={acceptNewPlan} data-testid="plan-accept-new">
                    I have seen the new plan
                  </Button>
                </div>
              </>
            )}
          </section>
        )}
        <section
          data-region="plan"
          aria-labelledby="plan-title"
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto rounded-control border border-border bg-bg-surface p-4"
        >
          <header className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 id="plan-title" className="text-14 font-semibold text-text-primary">
              Plan
            </h3>
            {plan.hash !== null && (
              <span
                data-testid="plan-hash"
                className="break-all font-mono text-12 text-text-secondary"
              >
                {plan.hash}
              </span>
            )}
            <span className="text-12 text-text-secondary">
              {plan.unitCount} {plan.unitCount === 1 ? "unit" : "units"}
            </span>
          </header>

          <dl
            data-testid="plan-estimates"
            className="grid grid-cols-2 gap-3 text-12 sm:grid-cols-4"
          >
            <Estimate
              label="Cost estimate"
              value={plan.costText}
              testId="plan-estimate-cost"
              changed={changes?.estimates === true}
            />
            <Estimate
              label="Agent time"
              value={plan.agentTimeText}
              testId="plan-estimate-agent-time"
              changed={changes?.estimates === true}
            />
            <Estimate
              label="Run time"
              value={plan.runTimeText}
              testId="plan-estimate-run-time"
              changed={changes?.estimates === true}
            />
            <Estimate
              label="Parallel limit"
              value={String(plan.parallelLimit)}
              testId="plan-parallel-limit"
              changed={changes?.parallelLimit === true}
            />
          </dl>

          <section aria-labelledby="plan-roles-title" className="flex flex-col gap-2">
            <h4 id="plan-roles-title" className={EYEBROW}>
              Roles
            </h4>
            <ul className="flex flex-col gap-1.5">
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
                    className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-control border border-border px-3 py-2"
                  >
                    <span className="min-w-0 flex-1 basis-32 break-all font-mono text-12 text-text-primary">
                      {role.role}
                    </span>
                    <span className="shrink-0 text-11 text-text-secondary">
                      {role.units} {role.units === 1 ? "unit" : "units"}
                    </span>
                    <span className="flex min-w-0 shrink-0 flex-wrap items-center gap-2">
                      {roleChange !== undefined && <ChangedBadge />}
                      <ChoiceSelect
                        label={`Model of the role ${role.role}`}
                        testId="plan-role-model"
                        value={params.model}
                        options={choices.models}
                        onChange={(model) => setRole(role, { model })}
                      />
                      <ChoiceSelect
                        label={`Effort of the role ${role.role}`}
                        testId="plan-role-effort"
                        value={params.effort}
                        options={choices.efforts}
                        onChange={(effort) => setRole(role, { effort })}
                      />
                      <Button
                        data-testid="plan-role-change"
                        // The name starts with the text of the button (WCAG 2.1 SC 2.5.3).
                        aria-label={`Change role: ${role.role}`}
                        isDisabled={!drafted || editsWaiting || !phase.available}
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

          {plan.stacks.map((stack) => (
            <section
              key={stack.id ?? "no-stack"}
              aria-label={stack.label}
              data-testid="plan-stack"
              data-stack={stack.id ?? ""}
              className="flex flex-col gap-2"
            >
              <h4 className={EYEBROW}>{stack.label}</h4>
              <ul className="flex flex-col gap-1.5">
                {stack.units.map((unit) => {
                  const params = paramsOf(unit);
                  const added = changes?.units[unit.id] === "added";
                  const changed = unitChanged(changes, unit.id);
                  const edited = unitEdited(unit);
                  return (
                    <li
                      key={unit.id}
                      data-testid="plan-unit"
                      data-unit={unit.id}
                      data-changed={changed}
                      data-edited={edited}
                      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-control border border-border px-3 py-2"
                    >
                      <span className="shrink-0 font-mono text-12 text-text-primary">
                        {unit.id}
                      </span>
                      <span
                        data-testid="plan-unit-title"
                        className="min-w-0 flex-1 basis-48 break-words text-12 text-text-body"
                      >
                        {unit.title}
                      </span>
                      <span className="flex min-w-0 shrink-0 flex-wrap items-center gap-2">
                        {added && <ChangedBadge text="new" />}
                        {!added && changed && <ChangedBadge />}
                        {edited && (
                          <span
                            data-testid="plan-unit-edited"
                            className="shrink-0 font-mono text-11 font-medium text-accent-text"
                          >
                            your change
                          </span>
                        )}
                        {unit.role !== null && (
                          <span className="shrink-0 font-mono text-11 text-text-secondary">
                            {unit.role}
                          </span>
                        )}
                        <ChoiceSelect
                          label={`Model of ${unit.id}`}
                          testId="plan-unit-model"
                          value={params.model}
                          options={choices.models}
                          unset={unit.model === null}
                          onChange={(model) => setUnit(unit, { model })}
                        />
                        <ChoiceSelect
                          label={`Effort of ${unit.id}`}
                          testId="plan-unit-effort"
                          value={params.effort}
                          options={choices.efforts}
                          unset={unit.effort === null}
                          onChange={(effort) => setUnit(unit, { effort })}
                        />
                        <span className="shrink-0 text-11 text-text-secondary">
                          {unit.estimateText}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </section>
      </div>

      <aside
        data-region="confirm"
        aria-labelledby="plan-confirm-title"
        className="flex w-full shrink-0 flex-col gap-4 rounded-control border border-border bg-bg-surface p-4 lg:w-80"
      >
        <h3 id="plan-confirm-title" className="text-14 font-semibold text-text-primary">
          Confirm the plan
        </h3>
        <PermissionMode host={record.host} />
        <PlanSettings settings={record.settings} />
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          <div className="flex flex-col">
            <label htmlFor={budgetId} className={FIELD_LABEL_CLASS}>
              Soft budget (USD)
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
                  {option}
                </option>
              ))}
            </select>
          </div>
          <Button
            type="submit"
            variant="primary"
            data-testid="plan-confirm"
            isDisabled={blocked !== null}
            aria-describedby={blocked !== null ? confirmNoteId : undefined}
          >
            Confirm the plan
          </Button>
          {blocked !== null && (
            <p
              id={confirmNoteId}
              role="status"
              data-testid="plan-confirm-note"
              className="text-12 text-text-secondary"
            >
              {blocked}
            </p>
          )}
          {sendError !== null && (
            <p role="alert" data-testid="plan-send-error" className={FIELD_ERROR_CLASS}>
              {sendError}
            </p>
          )}
        </form>
      </aside>
    </div>
  );
}

function Estimate({
  label,
  value,
  testId,
  changed,
}: {
  label: string;
  value: string;
  testId: string;
  changed: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-changed={changed}>
      <dt className="text-text-secondary">{label}</dt>
      <dd className="flex min-w-0 items-center gap-2">
        <span data-testid={testId} className="font-medium text-text-primary">
          {value}
        </span>
        {changed && <ChangedBadge />}
      </dd>
    </div>
  );
}
