import {
  LIFECYCLE_KINDS,
  lastControlOf,
  selectLifecycleActions,
  type LifecycleAction,
} from "@roubo/shared/delivery-v3/selectors/lifecycle";
import type { DeliveryV3ControlKind } from "@roubo/shared/delivery-v3/contract";
import { phaseLabel, type DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { AGENT_PARAM_UNDECLARED } from "../../hooks/useHostRelaunch";
import { useV3Control, useV3ControlEntries } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { FIELD_ERROR_CLASS } from "../ui/styles";
import ControlState from "./ControlState";

// The panel "Delivery control" of the `steer` screen of the v3 Delivery tab
// (DCB-WU-012): the switch of the mode, the pause, the resume and the
// wind-down. The panel offers only the controls that the phase of the record
// permits (see selectors/lifecycle.ts), so a paused delivery offers the resume
// and no pause (DCB-TC-088), and a wound-down one offers the resume
// (DCB-TC-090). The strip of the tab offers the resume of a paused or a
// wound-down delivery too. The final approval is the action of the strip, not
// of the panel.
//
// The mode shows as a badge beside its switch, with what the other mode
// changes. The last control of the panel shows its state under the buttons:
// sent, then applied or refused with the reason of the kernel. The header of
// the tab shows what the kernel applied, as the phase and the mode of the
// record.
//
// A button is held while the last control of its kind is sent, so one press
// writes one control and the button keeps the focus (see Button). The resume of a wound-down delivery does not wait: its
// host can stop before it reads the control, and the record then stays
// wound_down with no stopped host to relaunch, so the resume is the only way
// on. The route refuses it while a session of the bench is live.
//
// A resume of a wound-down delivery starts its host session too (DCB-TC-105).
// When the start is refused because the bench keeps a model or an effort that
// the agent plugin no longer declares, the panel hands the error to
// `onModelRefused`, which opens the model dialog of the tab: the dialog saves
// the new choice and sends the resume again.
// The buttons are secondary, so the view keeps one primary (DESIGN.md
// Attention item).

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

/** What the mode changes, under its switch. */
export const MODE_NOTE =
  "In auto mode the judge decides, and each decision waits for your review. You merge each layer on the forge in both modes.";

/** What the pause and the wind-down do, under their buttons. */
export const PAUSE_NOTE =
  "A pause starts no new work. A wind-down ends the work that runs and then the session.";

export default function LifecycleBar({
  view,
  projectId,
  benchId,
  onModelRefused,
}: {
  view: Pick<DeliveryV3View, "record" | "controls" | "history">;
  projectId: string;
  benchId: number;
  // Opens the model dialog with the error of the agent plugin, after a resume
  // that the start of the host refused with AGENT_PARAM_UNDECLARED.
  onModelRefused?: ((pluginError: string) => void) | undefined;
}) {
  const { send, sending, error, setError, sent } = useV3Control(projectId, benchId);
  const entries = useV3ControlEntries(view, sent);
  const { record } = view;
  const actions = selectLifecycleActions(record);
  const mode = actions.find((action) => action.kind === "mode.switch");
  const others = actions.filter((action) => action.kind !== "mode.switch");
  const last =
    entries.filter((entry) => (LIFECYCLE_KINDS as readonly string[]).includes(entry.kind)).at(-1) ??
    null;

  const waits = (kind: DeliveryV3ControlKind) =>
    !(kind === "resume" && record.phase === "wound_down") &&
    lastControlOf(entries, kind)?.status === "sent";

  const button = (action: LifecycleAction) => (
    <Button
      key={action.kind}
      size="sm"
      data-testid={`lifecycle-${action.kind.replace(".", "-")}`}
      isHeld={sending || waits(action.kind)}
      onPress={() =>
        void send(action.request, (code, message) => {
          if (code !== AGENT_PARAM_UNDECLARED || onModelRefused === undefined) return;
          // The dialog shows the error, so the panel does not.
          setError(null);
          onModelRefused(message);
        })
      }
    >
      {action.label}
    </Button>
  );

  return (
    <section
      data-testid="lifecycle-bar"
      data-phase={record.phase}
      aria-labelledby="v3-delivery-control-title"
      className="flex min-w-0 flex-col rounded-control border border-border bg-bg-surface"
    >
      <header className="border-b border-border px-3 py-2">
        <h3 id="v3-delivery-control-title" className={EYEBROW}>
          Delivery control
        </h3>
      </header>
      <div className="flex min-w-0 flex-col gap-3 p-3 text-13 text-text-body">
        <div className="flex min-w-0 flex-col gap-1">
          <span>Mode</span>
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="lifecycle-mode"
              className="rounded-sm bg-accent-muted px-1.5 py-px text-11 text-accent-text"
            >
              {record.mode}
            </span>
            {mode !== undefined && button(mode)}
          </div>
          <span className="text-12 text-text-secondary">{MODE_NOTE}</span>
        </div>
        {others.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">{others.map(button)}</div>
            <span className="text-12 text-text-secondary">{PAUSE_NOTE}</span>
          </div>
        ) : (
          mode === undefined && (
            <p data-testid="lifecycle-none" className="text-12 text-text-secondary">
              The phase {phaseLabel(record.phase)} takes no control of the delivery.
            </p>
          )
        )}
        {last !== null && <ControlState entry={last} testId="lifecycle-control" />}
        {error !== null && (
          <p role="alert" data-testid="lifecycle-error" className={FIELD_ERROR_CLASS}>
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
