import { useState } from "react";
import { ModalOverlay, Modal, Dialog, Heading, Button } from "react-aria-components";
import { AlertTriangle, Workflow } from "lucide-react";
import type {
  DeliveryAgentParamField,
  DeliveryAgentParams,
  DeliveryKernel,
  SpecBenchBindMode,
  SpecBenchDecisionMode,
} from "@roubo/shared";
import {
  DEFAULT_DELIVERY_KERNEL,
  DEFAULT_SPEC_BENCH_DECISION_MODE,
  DELIVERY_AGENT_PARAM_FIELDS,
  deliveryKernelSkill,
  isDeliveryKernel,
} from "@roubo/shared";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import { stampAriaModal } from "../../lib/aria-modal";
import { useTestbenchSpecs } from "../../hooks/useTestbenchSpecs";
import { useSpecBenchSpecSummary } from "../../hooks/useSpecBenchSpecSummary";
import { useAgentPlugins } from "../../hooks/useAgentPlugins";
import {
  inheritedAgentSetting,
  resolveDefaultDeliveryAgent,
  useDeliveryAgentSettings,
} from "../../hooks/useDeliveryAgentSettings";
import { enumOptionsFor } from "../settings/agents/agent-params";
import type { DiscoveredSpec } from "../../lib/api";
import Select from "../Select";
import Spinner from "../Spinner";
import { Tab, TabList, TabPanel, Tabs } from "../ui/Tabs";
import ModeSwitch from "./ModeSwitch";

// The two ways a Spec Bench binds to its delivery (SB-FR-001, SB-FR-002), one
// tab each.
const MODES: Array<{ id: SpecBenchBindMode; label: string }> = [
  { id: "launch", label: "Launch a delivery" },
  { id: "attach", label: "Attach to a record" },
];

// The dialog opens on the Launch tab.
const DEFAULT_MODE: SpecBenchBindMode = "launch";

// The Delivery agent menu's value for "launch with the default agent plugin":
// the request then names no agent, and the launch resolves the default.
const DEFAULT_AGENT_VALUE = "__default_agent__";

// The kernels of a delivery (DCB-WU-008), with the current kernel first: it is
// the default. Each names the skill that the launch prompt names.
const KERNELS: Array<{ id: DeliveryKernel; label: string }> = [
  { id: "current", label: "Current kernel" },
  { id: "next", label: "New delivery core" },
];

// The Model and Effort menus' value for "no choice": the request then names no
// value, and the session starts with the setting of the project or of Roubo.
const INHERIT_VALUE = "__inherit__";

const PARAM_LABELS: Record<DeliveryAgentParamField, string> = {
  model: "Model",
  effort: "Effort",
};

// The choice the launch hands the session: the kernel, and the model and the
// effort the operator chose. A field with no choice has no key.
export interface SpecBenchLaunchChoice {
  kernel: DeliveryKernel;
  agentParams: DeliveryAgentParams;
}

// The spec folder a Spec Bench binds to: the folder of the discovered spec's
// test-cases.json.
function specFolderOf(spec: DiscoveredSpec): string {
  return spec.path.replace(/[\\/]test-cases\.json$/, "");
}

// Where the spec's delivery record sits in its folder, with the separator the
// discovered path uses.
function recordPathOf(spec: DiscoveredSpec): string {
  const separator = /\\test-cases\.json$/.test(spec.path) ? "\\" : "/";
  return `${specFolderOf(spec)}${separator}${DELIVERY_RECORD_FILE}`;
}

function plural(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

// The Set up Spec Bench dialog (SB-FR-001, SB-US-001), as two tabs (#1625).
// Launch a delivery: the Specification menu, the chosen spec's folder and the
// units and gates of its summary, a line naming the delivery record committed
// for the spec when the summary finds one (Attach to a record joins it), the
// agent plugin the delivery session launches with (#1616: the default agent
// plugin unless another available one is chosen), who decides in the delivery
// (SB-FR-031: attended by default), and a line saying the bench's workspace
// and ports are assigned at create. Launch also offers the kernel of the
// delivery (DCB-WU-008: the current kernel by default) and, for the delivery
// agent, the model and the effort that the agent declares in its configSchema,
// each with the setting of the project or of Roubo as the default; an agent
// that declares no such choice shows no such field. Attach to a record:
// the same menu, the record's place in the spec folder (the bench joins the
// copy of it committed where its worktree will start, not the checkout's
// file), and what the summary found there: the progress and lifecycle state
// of that committed record, or that there is none. It launches nothing, so it
// has no agent menu. Confirm calls onConfirm with the spec folder, the tab's
// mode, the decision mode, on Launch the chosen agent plugin id (null for the
// default), and on Launch the kernel with the chosen model and effort (null on
// Attach), and the host owns the create call. Dismissal never calls onConfirm.
export default function SpecBenchSetupModal({
  isOpen,
  onClose,
  projectId,
  onConfirm,
  isCreating = false,
  error = null,
  initialSpecSlug,
}: {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  onConfirm: (
    focusedSpecPath: string,
    mode: SpecBenchBindMode,
    decisionMode: SpecBenchDecisionMode,
    agentPluginId: string | null,
    launch: SpecBenchLaunchChoice | null,
  ) => void;
  isCreating?: boolean;
  error?: string | null;
  // The slug of the specification that the dialog opens on. Without it, the
  // dialog opens with no specification chosen.
  initialSpecSlug?: string | undefined;
}) {
  const specsQuery = useTestbenchSpecs(projectId, isOpen);
  const specs = (specsQuery.data?.specs ?? []).filter((spec) => !spec.lifecycle.archived);
  const [chosenPath, setSelectedPath] = useState<string | null>(null);
  // Until the operator chooses, the dialog opens on `initialSpecSlug`.
  const selectedPath =
    chosenPath ?? specs.find((spec) => spec.slug === initialSpecSlug)?.path ?? null;
  const [mode, setMode] = useState<SpecBenchBindMode>(DEFAULT_MODE);
  const [decisionMode, setDecisionMode] = useState<SpecBenchDecisionMode>(
    DEFAULT_SPEC_BENCH_DECISION_MODE,
  );
  const selected = specs.find((spec) => spec.path === selectedPath) ?? null;
  const summary = useSpecBenchSpecSummary(projectId, isOpen && selected ? selected.slug : null);
  // The agent plugins that can run a delivery: the installed ones the registry
  // can launch, the same rule as the jig agent binding. A choice that stops
  // being available falls back to the default.
  const agentsQuery = useAgentPlugins();
  const agents = (agentsQuery.data?.agents ?? []).filter((agent) => agent.unavailable === null);
  const [agentChoice, setAgentChoice] = useState<string | null>(null);
  const chosenAgentId = agents.some((agent) => agent.id === agentChoice) ? agentChoice : null;
  const [kernel, setKernel] = useState<DeliveryKernel>(DEFAULT_DELIVERY_KERNEL);
  const [paramChoices, setParamChoices] = useState<DeliveryAgentParams>({});
  // The agent that runs the delivery: the chosen one, or the default as the
  // launch resolves it. Its configSchema decides which model and effort the
  // dialog offers.
  const agentSettings = useDeliveryAgentSettings(projectId, isOpen);
  const deliveryAgent =
    chosenAgentId !== null
      ? agents.find((agent) => agent.id === chosenAgentId)
      : resolveDefaultDeliveryAgent(agents, agentSettings.defaultAgentPluginId);
  const paramFields = DELIVERY_AGENT_PARAM_FIELDS.flatMap((field) => {
    const options = enumOptionsFor(deliveryAgent, field);
    if (deliveryAgent === undefined || options === undefined) return [];
    // A choice the agent does not declare is never kept: a choice made for
    // another agent falls back to the setting of the project or of Roubo.
    const choice = paramChoices[field];
    const chosen = options.some((option) => option.value === choice) ? choice : undefined;
    return [
      {
        field,
        options,
        chosen,
        inherited: inheritedAgentSetting(deliveryAgent, field, agentSettings.projectAgents),
      },
    ];
  });
  const agentParams: DeliveryAgentParams = Object.fromEntries(
    paramFields.flatMap(({ field, chosen }) => (chosen === undefined ? [] : [[field, chosen]])),
  );

  const handleClose = () => {
    setSelectedPath(null);
    setMode(DEFAULT_MODE);
    setDecisionMode(DEFAULT_SPEC_BENCH_DECISION_MODE);
    setAgentChoice(null);
    setKernel(DEFAULT_DELIVERY_KERNEL);
    setParamChoices({});
    onClose();
  };

  // The Specification menu, on both tabs: each spec with its case count, then
  // the chosen spec's folder (on Launch; Attach names the record path in it)
  // and the units and gates its summary read names.
  const specField = (showFolder: boolean) => (
    <div className="space-y-1.5">
      <p aria-hidden="true" className="text-13 font-medium text-text-primary">
        Specification
      </p>
      {specsQuery.isLoading && (
        <div className="flex items-center gap-2 text-13 text-text-secondary py-2">
          <Spinner />
          Discovering specs...
        </div>
      )}
      {specsQuery.isError && (
        <p className="flex items-start gap-1.5 text-12 text-danger-text">
          <AlertTriangle size={12} className="shrink-0 mt-0.5" aria-hidden />
          <span>{specsQuery.error.message}</span>
        </p>
      )}
      {specsQuery.isSuccess && specs.length === 0 && (
        <p className="text-13 text-text-secondary">
          No specs found in this project&apos;s <code className="font-mono">.specifications</code>{" "}
          folder.
        </p>
      )}
      {specs.length > 0 && (
        <Select
          ariaLabel="Specification"
          placeholder="Choose a specification"
          value={selectedPath ?? ""}
          onChange={(next) => setSelectedPath(next === "" ? null : next)}
          items={specs.map((spec) => {
            const cases = `· ${plural(spec.caseCount, "case")}`;
            return {
              value: spec.path,
              label: `${spec.slug} ${cases}`,
              // A long slug truncates, and the case count stays in view.
              renderLabel: (
                <span className="flex min-w-0 gap-1">
                  <span className="min-w-0 truncate">{spec.slug}</span>{" "}
                  <span className="shrink-0">{cases}</span>
                </span>
              ),
            };
          })}
        />
      )}
      {selected && (
        <p className="space-y-0.5 text-12 text-text-secondary">
          {showFolder && (
            <span className="block break-all font-mono">{specFolderOf(selected)}</span>
          )}
          <span data-testid="specbench-setup-summary" className="block">
            {summary.isLoading && "Reading the plan..."}
            {summary.isError && <span className="text-danger-text">{summary.error.message}</span>}
            {summary.data &&
              `${plural(summary.data.units, "unit")} · ${plural(summary.data.gates, "gate")}`}
          </span>
        </p>
      )}
    </div>
  );

  const canConfirm = selected !== null && summary.isSuccess && !isCreating;

  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
      isDismissable
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim backdrop-blur-sm"
    >
      <Modal className="animate-rise-in w-full max-w-lg mx-4">
        <Dialog
          ref={stampAriaModal}
          data-region="dialog"
          className="bg-bg-surface border border-border rounded-card shadow-elevation-1 outline-none"
        >
          <div className="px-5 py-4 border-b border-border">
            <Heading
              slot="title"
              className="flex items-center gap-2 text-16 font-semibold text-text-primary"
            >
              <Workflow size={16} className="text-accent-text" />
              Set up Spec Bench
            </Heading>
            <p className="mt-1 text-12 text-text-secondary">
              Choose a specification and how the bench binds to its delivery.
            </p>
          </div>

          <div className="px-5 py-4 space-y-4 max-h-[60vh] overflow-y-auto">
            <Tabs
              selectedKey={mode}
              onSelectionChange={(key) => {
                if (key === "launch" || key === "attach") setMode(key);
              }}
            >
              <TabList aria-label="Mode">
                {MODES.map((m) => (
                  <Tab key={m.id} id={m.id}>
                    {m.label}
                  </Tab>
                ))}
              </TabList>
              <TabPanel id="launch" className="space-y-4 pt-4">
                {specField(true)}
                {/* Launch is the default tab, so a delivery already committed
                    for the spec is named here too, beside the way to join it. */}
                {summary.data?.delivery && (
                  <p
                    data-testid="specbench-setup-launch-existing"
                    className="text-12 text-text-secondary"
                  >
                    A delivery record is already committed for this spec:{" "}
                    <span className="break-all font-mono text-text-primary">
                      delivery {summary.data.delivery.deliveryId}
                    </span>
                    {" · "}
                    {summary.data.delivery.lifecycleState}. Attach to a record joins it.
                  </p>
                )}
                <div className="space-y-1.5">
                  <p aria-hidden="true" className="text-13 font-medium text-text-primary">
                    Delivery kernel
                  </p>
                  <Select
                    ariaLabel="Delivery kernel"
                    value={kernel}
                    onChange={(next) => {
                      if (isDeliveryKernel(next)) setKernel(next);
                    }}
                    items={KERNELS.map((k) => ({
                      value: k.id,
                      label: `${k.label} · ${deliveryKernelSkill(k.id)}`,
                    }))}
                  />
                  <p className="text-12 text-text-secondary">
                    The current kernel is the default. A record in the workspace decides for itself,
                    so a relaunch never changes the kernel.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <p aria-hidden="true" className="text-13 font-medium text-text-primary">
                    Delivery agent
                  </p>
                  <Select
                    ariaLabel="Delivery agent"
                    value={chosenAgentId ?? DEFAULT_AGENT_VALUE}
                    onChange={(next) => {
                      setAgentChoice(next === DEFAULT_AGENT_VALUE ? null : next);
                      // Another agent declares other values: no choice carries over.
                      setParamChoices({});
                    }}
                    items={[
                      { value: DEFAULT_AGENT_VALUE, label: "Default agent plugin" },
                      ...agents.map((agent) => ({ value: agent.id, label: agent.name })),
                    ]}
                  />
                  <p className="text-12 text-text-secondary">
                    The agent plugin maps the bench&apos;s event endpoint and token into its launch.
                  </p>
                </div>
                {paramFields.length > 0 && (
                  <>
                    <div
                      data-testid="specbench-setup-agent-params"
                      className="grid grid-cols-2 gap-3"
                    >
                      {paramFields.map(({ field, options, chosen, inherited }) => (
                        <div key={field} className="min-w-0 space-y-1.5">
                          <p aria-hidden="true" className="text-13 font-medium text-text-primary">
                            {PARAM_LABELS[field]}
                          </p>
                          <Select
                            ariaLabel={PARAM_LABELS[field]}
                            value={chosen ?? INHERIT_VALUE}
                            onChange={(next) =>
                              setParamChoices((current) => {
                                const updated: DeliveryAgentParams = {};
                                for (const key of DELIVERY_AGENT_PARAM_FIELDS) {
                                  const value =
                                    key !== field
                                      ? current[key]
                                      : next === INHERIT_VALUE
                                        ? undefined
                                        : next;
                                  if (value !== undefined) updated[key] = value;
                                }
                                return updated;
                              })
                            }
                            items={[
                              {
                                value: INHERIT_VALUE,
                                label:
                                  inherited === undefined
                                    ? "Agent default"
                                    : `${inherited.source === "project" ? "Project" : "Roubo"} setting · ${inherited.value}`,
                              },
                              ...options.map((option) => ({
                                value: String(option.value),
                                label: option.label,
                              })),
                            ]}
                          />
                        </div>
                      ))}
                    </div>
                    <p
                      data-testid="specbench-setup-agent-params-note"
                      className="text-12 text-text-secondary"
                    >
                      For the main session only. This bench keeps the choice for each relaunch.
                      {kernel !== DEFAULT_DELIVERY_KERNEL &&
                        " The models of the units come from the plan, and you set them at the plan confirmation."}
                    </p>
                  </>
                )}
                <ModeSwitch value={decisionMode} onChange={setDecisionMode} />
                <p
                  data-testid="specbench-setup-workspace"
                  className="flex flex-wrap gap-x-2 text-12 text-text-secondary"
                >
                  <span className="text-text-body">Workspace and ports</span>{" "}
                  <span>assigned when the bench is created, like any bench</span>
                </p>
              </TabPanel>
              <TabPanel id="attach" className="space-y-4 pt-4">
                {specField(false)}
                {selected && (
                  <div className="space-y-1.5 text-12">
                    <p className="space-y-0.5">
                      <span className="block text-text-body">Record in the spec folder</span>
                      <span
                        data-testid="specbench-setup-record"
                        className="block break-all font-mono text-text-primary"
                      >
                        {recordPathOf(selected)}
                      </span>
                    </p>
                    {summary.data && (
                      <p
                        data-testid="specbench-setup-summary-delivery"
                        className="flex flex-wrap gap-x-2"
                      >
                        <span className="text-text-body">Found</span>{" "}
                        {summary.data.delivery ? (
                          <span className="min-w-0 break-all font-mono text-text-primary">
                            delivery {summary.data.delivery.deliveryId}
                            {" · "}
                            <span data-testid="specbench-setup-summary-progress">
                              {summary.data.delivery.unitsDone} of{" "}
                              {plural(summary.data.delivery.units, "unit")} done
                            </span>
                            {" · "}
                            <span data-testid="specbench-setup-summary-lifecycle">
                              {summary.data.delivery.lifecycleState}
                            </span>
                          </span>
                        ) : (
                          <span className="text-text-secondary">
                            no committed delivery record for the bench to join
                          </span>
                        )}
                      </p>
                    )}
                  </div>
                )}
                {/* An attached delivery already runs in its own decision mode,
                    so only a launch offers the choice. An attach launches
                    nothing, and the dialog says so (SB-FR-003). */}
                <p
                  data-testid="specbench-setup-attach-note"
                  className="text-12 text-text-secondary"
                >
                  No session will be launched. The bench reads the delivery from its record, and
                  Resume launches a session when you want one.
                </p>
              </TabPanel>
            </Tabs>

            <div aria-live="polite">
              {error && (
                <p className="flex items-start gap-1.5 text-12 text-danger-text">
                  <AlertTriangle size={12} className="shrink-0 mt-0.5" aria-hidden />
                  <span>{error}</span>
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border">
            <Button
              onPress={handleClose}
              className="px-3 py-1.5 text-13 text-text-secondary hover:text-text-primary transition-colors rounded-control outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-surface"
            >
              Cancel
            </Button>
            <Button
              onPress={() => {
                if (selected) {
                  onConfirm(
                    specFolderOf(selected),
                    mode,
                    decisionMode,
                    mode === "launch" ? chosenAgentId : null,
                    mode === "launch" ? { kernel, agentParams } : null,
                  );
                }
              }}
              isDisabled={!canConfirm}
              className="flex items-center gap-1.5 px-4 py-1.5 text-13 font-medium text-on-accent bg-accent not-disabled:hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed rounded-control transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-surface not-disabled:active:bg-accent-active"
            >
              {isCreating && <Spinner />}
              {isCreating ? "Confirming..." : "Confirm"}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
