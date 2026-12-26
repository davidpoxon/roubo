import { useState, type ReactNode } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { AlertTriangle } from "lucide-react";
import type { DeliveryAgentParamField, DeliveryAgentParams } from "@roubo/shared";
import { DELIVERY_AGENT_PARAM_FIELDS } from "@roubo/shared";
import { stampAriaModal } from "../../lib/aria-modal";
import { useAgentPlugins } from "../../hooks/useAgentPlugins";
import {
  inheritedAgentSetting,
  resolveDefaultDeliveryAgent,
  useDeliveryAgentSettings,
  type InheritedAgentSetting,
} from "../../hooks/useDeliveryAgentSettings";
import type { RelaunchDialogKind } from "../../hooks/useHostRelaunch";
import { enumOptionsFor, pendingProbe } from "../settings/agents/agent-params";
import Select from "../Select";
import Spinner from "../Spinner";
import Button from "../ui/Button";
import { DIALOG_FRAME_CLASS, DIALOG_OVERLAY_CLASS } from "../ui/Dialog";
import { WAITING_PRIMARY_CLASS } from "../ui/styles";

// The dialogs of the relaunch of a stopped host (DCB-WU-011), over the v3
// Delivery tab. Each is the screen of its fixture: `relaunch` and
// `relaunch-model` (see ScreenFixtureBench).
//
//   live   "A session of this delivery is still open": the session of the
//          bench is live in Roubo, so the dialog offers its terminal first and
//          starts nothing. The bench runs one host session (DCB-TC-103).
//   model  "Start the host again": the model and the effort of the main
//          session, from the values that the delivery agent declares, with the
//          choice that the bench keeps, or the setting of the project or of
//          Roubo. It offers no kernel: the kernel of the record stays. The
//          start writes the choice first, so the bench keeps it for the next
//          relaunch (DCB-TC-106). With a kept value that the agent plugin no
//          longer declares, the dialog shows the error of the plugin
//          (DCB-TC-107). While the start waits, its button is `aria-disabled`
//          and starts nothing, because a disabled button can lose the focus,
//          and Escape then does not close the dialog.

// The value of the Model and Effort menus for "no choice": the session starts
// with the setting of the project or of Roubo.
const INHERIT_VALUE = "__inherit__";

const PARAM_LABELS: Record<DeliveryAgentParamField, string> = {
  model: "Model",
  effort: "Effort",
};

function inheritLabel(inherited: InheritedAgentSetting | undefined): string {
  if (inherited === undefined) return "Agent default";
  return `From ${inherited.source === "project" ? "the project" : "Roubo"}: ${inherited.value}`;
}

function RelaunchFrame({
  title,
  subtitle,
  onClose,
  children,
  actions,
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className={DIALOG_OVERLAY_CLASS}
    >
      <Modal className="animate-rise-in mx-4 w-full max-w-lg">
        <Dialog ref={stampAriaModal} data-region="dialog" className={DIALOG_FRAME_CLASS}>
          <div className="border-b border-border px-5 py-4">
            <Heading slot="title" className="text-16 font-semibold text-text-primary">
              {title}
            </Heading>
            <p className="mt-1 text-12 text-text-secondary">{subtitle}</p>
          </div>
          <div className="space-y-4 px-5 py-4 text-13 text-text-body">{children}</div>
          <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
            {actions}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** The dialog of a relaunch while the session of the bench is live in Roubo. */
export function RelaunchLiveDialog({
  silence,
  onClose,
  onOpenTerminal,
}: {
  // How long the host gives no sign of life, in words: `4 minutes`.
  silence: string;
  onClose: () => void;
  onOpenTerminal?: (() => void) | undefined;
}) {
  return (
    <RelaunchFrame
      title="A session of this delivery is still open"
      subtitle={`It shows no sign of life for ${silence}.`}
      onClose={onClose}
      actions={
        <>
          <Button onPress={onClose}>Close</Button>
          {onOpenTerminal !== undefined && (
            <Button
              variant="primary"
              onPress={() => {
                onClose();
                onOpenTerminal();
              }}
            >
              Open the terminal
            </Button>
          )}
        </>
      }
    >
      <p>
        Open its terminal first. It can wait for a permission or show an error. A second host
        session is not possible on this bench.
      </p>
      <p>
        To start again, end that session in the terminal. The delivery then continues from its
        record.
      </p>
    </RelaunchFrame>
  );
}

/** The dialog that changes the model and the effort before the host starts again. */
export function RelaunchModelDialog({
  projectId,
  agentPluginId,
  savedParams,
  pluginError,
  error,
  isStarting,
  onClose,
  onStart,
}: {
  projectId: string;
  // The agent plugin chosen at set-up; undefined for the default one.
  agentPluginId: string | undefined;
  // The model and the effort that the bench keeps.
  savedParams: DeliveryAgentParams | undefined;
  // The error of the agent plugin about a kept value, or null.
  pluginError: string | null;
  // Any other error of the start, or null.
  error: string | null;
  isStarting: boolean;
  onClose: () => void;
  onStart: (agentParams: DeliveryAgentParams) => void;
}) {
  const agentsQuery = useAgentPlugins();
  const allAgents = agentsQuery.data?.agents ?? [];
  const settings = useDeliveryAgentSettings(projectId, true);
  const agent =
    agentPluginId !== undefined
      ? allAgents.find((candidate) => candidate.id === agentPluginId)
      : resolveDefaultDeliveryAgent(
          allAgents.filter((candidate) => candidate.unavailable === null),
          settings.defaultAgentPluginId,
        );
  const [choices, setChoices] = useState<DeliveryAgentParams>(() => ({ ...savedParams }));
  const fields = DELIVERY_AGENT_PARAM_FIELDS.flatMap((field) => {
    const options = enumOptionsFor(agent, field);
    if (agent === undefined || options === undefined) return [];
    // A value that the agent does not declare is never offered as chosen: the
    // menu falls back to the setting of the project or of Roubo.
    const choice = choices[field];
    const chosen = options.some((option) => option.value === choice) ? choice : undefined;
    return [
      {
        field,
        options,
        chosen,
        inherited: inheritedAgentSetting(agent, field, settings.projectAgents),
      },
    ];
  });
  // The write replaces what the bench keeps. A kept value of a field that the
  // dialog cannot show, because the agent is not known here or the choice
  // probe of the field has no answer, stays as it is. A field that the agent
  // declares no choice for drops its kept value: the plugin no longer declares
  // it (DCB-TC-107).
  const unknownFields = DELIVERY_AGENT_PARAM_FIELDS.filter(
    (field) =>
      !fields.some((shown) => shown.field === field) &&
      (agent === undefined || pendingProbe(agent, field) !== undefined),
  );
  const agentParams: DeliveryAgentParams = Object.fromEntries([
    ...fields.flatMap(({ field, chosen }) => (chosen === undefined ? [] : [[field, chosen]])),
    ...unknownFields.flatMap((field) => {
      const kept = savedParams?.[field];
      return kept === undefined ? [] : [[field, kept]];
    }),
  ]);
  // A probe that still runs gives its choices soon: the start waits for them.
  const probeLoading = DELIVERY_AGENT_PARAM_FIELDS.some(
    (field) => pendingProbe(agent, field)?.state === "loading",
  );
  const waits = isStarting || agentsQuery.isPending || probeLoading;

  return (
    <RelaunchFrame
      title="Start the host again"
      subtitle="The delivery continues from its record."
      onClose={onClose}
      actions={
        <>
          <Button onPress={onClose}>Cancel</Button>
          <Button
            variant="primary"
            aria-disabled={waits || undefined}
            className={WAITING_PRIMARY_CLASS}
            onPress={() => {
              if (!waits) onStart(agentParams);
            }}
          >
            {isStarting && <Spinner />}
            {isStarting ? "Starting..." : "Start the host"}
          </Button>
        </>
      }
    >
      {pluginError !== null && (
        <p
          role="alert"
          data-testid="relaunch-plugin-error"
          className="flex items-start gap-1.5 text-12 text-danger-text"
        >
          <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
          <span>{pluginError}</span>
        </p>
      )}
      <p data-testid="relaunch-agent">
        Delivery agent:{" "}
        <span className="text-text-primary">
          {agent?.name ?? agentPluginId ?? "Default agent plugin"}
        </span>
      </p>
      {fields.length > 0 ? (
        <div data-testid="relaunch-agent-params" className="grid grid-cols-2 gap-3">
          {fields.map(({ field, options, chosen, inherited }) => (
            <div key={field} className="min-w-0 space-y-1.5">
              <p aria-hidden="true" className="text-13 font-medium text-text-primary">
                {PARAM_LABELS[field]}
              </p>
              <Select
                ariaLabel={PARAM_LABELS[field]}
                value={chosen ?? INHERIT_VALUE}
                onChange={(next) =>
                  setChoices((current) => {
                    const updated: DeliveryAgentParams = {};
                    for (const key of DELIVERY_AGENT_PARAM_FIELDS) {
                      const value =
                        key !== field ? current[key] : next === INHERIT_VALUE ? undefined : next;
                      if (value !== undefined) updated[key] = value;
                    }
                    return updated;
                  })
                }
                items={[
                  { value: INHERIT_VALUE, label: inheritLabel(inherited) },
                  ...options.map((option) => ({
                    value: String(option.value),
                    label: option.label,
                  })),
                ]}
              />
            </div>
          ))}
        </div>
      ) : (
        <p className="text-12 text-text-secondary">
          The delivery agent declares no model and no effort to choose.
        </p>
      )}
      <p className="text-12 text-text-secondary">
        For the main session only. This bench keeps the choice for the next relaunch. The delivery
        agent and the kernel stay the same.
      </p>
      {error !== null && (
        <p role="alert" className="text-12 text-danger-text">
          {error}
        </p>
      )}
    </RelaunchFrame>
  );
}

/** The dialog of a relaunch of `kind`. */
export default function RelaunchDialog({
  kind,
  silence,
  onOpenTerminal,
  ...model
}: {
  kind: RelaunchDialogKind;
  silence: string;
  onOpenTerminal?: (() => void) | undefined;
} & Parameters<typeof RelaunchModelDialog>[0]) {
  if (kind === "live") {
    return (
      <RelaunchLiveDialog
        silence={silence}
        onClose={model.onClose}
        onOpenTerminal={onOpenTerminal}
      />
    );
  }
  return <RelaunchModelDialog {...model} />;
}
