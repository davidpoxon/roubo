import {
  LIFECYCLE_KINDS,
  canSteer,
  lastControlOf,
  selectLifecycleActions,
} from "@roubo/shared/delivery-v3/selectors/lifecycle";
import type { DeliveryV3ControlKind } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { AGENT_PARAM_UNDECLARED } from "../../hooks/useHostRelaunch";
import { useV3Control, useV3ControlEntries } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { FIELD_ERROR_CLASS } from "../ui/styles";
import ControlState from "./ControlState";

// The bar of the controls of a delivery of contract 3 (DCB-WU-012), in the
// header of the v3 Delivery tab: the steering, the switch of the mode, the
// pause, the resume and the wind-down. The bar offers only the controls that
// the phase of the record permits (see selectors/lifecycle.ts), so a paused
// delivery offers the resume and no pause (DCB-TC-088), and a wound-down one
// offers the resume (DCB-TC-090). A complete delivery offers no control
// (DCB-TC-092). The final approval is the action of the strip, not of the bar.
//
// The last control of the bar shows its state under the buttons: sent, then
// applied or refused with the reason of the kernel. The header shows what the
// kernel applied, as the phase and the mode of the record.
//
// A button waits while the last control of its kind is sent, so one press
// writes one control. The resume of a wound-down delivery does not wait: its
// host can stop before it reads the control, and the record then stays
// wound_down with no stopped host to relaunch, so the resume is the only way
// on. The route refuses it while a session of the bench is live.
//
// A resume of a wound-down delivery starts its host session too (DCB-TC-105).
// When the start is refused because the bench keeps a model or an effort that
// the agent plugin no longer declares, the bar hands the error to
// `onModelRefused`, which opens the model dialog of the tab: the dialog saves
// the new choice and sends the resume again.
// The buttons are secondary, so the view keeps one primary (DESIGN.md
// Attention item).

export default function LifecycleBar({
  view,
  projectId,
  benchId,
  onSteer,
  onModelRefused,
}: {
  view: Pick<DeliveryV3View, "record" | "controls" | "history">;
  projectId: string;
  benchId: number;
  // Opens the `steer` screen; the bar offers no steering without it.
  onSteer?: (() => void) | undefined;
  // Opens the model dialog with the error of the agent plugin, after a resume
  // that the start of the host refused with AGENT_PARAM_UNDECLARED.
  onModelRefused?: ((pluginError: string) => void) | undefined;
}) {
  const { send, sending, error, setError, sent } = useV3Control(projectId, benchId);
  const entries = useV3ControlEntries(view, sent);
  const { record } = view;
  const actions = selectLifecycleActions(record);
  const steer = onSteer !== undefined && canSteer(record);
  const last =
    entries.filter((entry) => (LIFECYCLE_KINDS as readonly string[]).includes(entry.kind)).at(-1) ??
    null;

  const waits = (kind: DeliveryV3ControlKind) =>
    !(kind === "resume" && record.phase === "wound_down") &&
    lastControlOf(entries, kind)?.status === "sent";

  if (record.phase === "complete") {
    return (
      <p
        data-testid="lifecycle-bar"
        data-phase={record.phase}
        className="w-full text-12 text-text-secondary"
      >
        The delivery is complete. It takes no more controls.
      </p>
    );
  }
  if (actions.length === 0 && !steer && last === null) return null;

  return (
    <div
      data-testid="lifecycle-bar"
      data-phase={record.phase}
      role="group"
      aria-label="Controls of the delivery"
      className="flex w-full min-w-0 flex-col gap-1"
    >
      <div className="flex flex-wrap items-center gap-2">
        {steer && (
          <Button onPress={onSteer} data-testid="lifecycle-steer">
            Steer
          </Button>
        )}
        {actions.map((action) => (
          <Button
            key={action.kind}
            data-testid={`lifecycle-${action.kind.replace(".", "-")}`}
            isDisabled={sending || waits(action.kind)}
            onPress={() =>
              void send(action.request, (code, message) => {
                if (code !== AGENT_PARAM_UNDECLARED || onModelRefused === undefined) return;
                // The dialog shows the error, so the bar does not.
                setError(null);
                onModelRefused(message);
              })
            }
          >
            {action.label}
          </Button>
        ))}
      </div>
      {last !== null && <ControlState entry={last} testId="lifecycle-control" />}
      {error !== null && (
        <p role="alert" data-testid="lifecycle-error" className={FIELD_ERROR_CLASS}>
          {error}
        </p>
      )}
    </div>
  );
}
