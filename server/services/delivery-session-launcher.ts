// Binds a Spec Bench to its delivery session (SB-FR-002, SB-FR-003, SB-US-001,
// SB-US-002).
//
//   launch  Once the bench workspace exists, mint a delivery token, build the
//           launch descriptor and pass it to the agent launch executor, which
//           starts the main delivery session in the bench workspace.
//   attach  Adopt the delivery whose record is already in the spec folder of
//           the bench workspace, and launch nothing. The token of the session
//           that already runs the delivery is minted on request, by POST
//           /delivery/attach, which hands that session's operator the
//           descriptor with the plain token.
//   resume  Launch again with the record's resume argument, on a fresh token.
//   launch  again, by POST /delivery/launch: a launch-mode bench with no record
//           yet launches with no resume argument, so a create-time launch that
//           failed can be tried again.
//
// One main session per bench: the bench keeps the id of the session it last
// launched as `deliverySessionId`, until an attach handout gives the delivery
// to a host outside Roubo, and no launch again, resume or attach handout
// goes ahead while that session is live, while a launch is in flight, or while
// the bench is clearing or in error (deliveryLaunchBlock). A new mint revokes
// the token before it, so going ahead then would cut off the live session.
//
// The executor is a port. The default one starts an AI coding agent session
// through the terminal service with the descriptor in its environment; a test,
// or a later launch path, swaps it with setDeliveryLaunchExecutor. Every launch
// of a bench runs the agent plugin chosen at set-up, when one was (#1616), and
// otherwise the default agent plugin, resolved at that launch. The model and
// the effort chosen at set-up reach the agent as per-launch settings, above the
// settings of the project and of Roubo; with no choice, those settings hold.
//
// The kernel (DCB-WU-008). The launch prompt names the skill of the kernel
// that runs the delivery: /product-dev:deliver-spec for the current kernel, or
// /product-dev:deliver-next for the new core. While the bench has no record,
// the kernel chosen at set-up decides, and a bench with no stored kernel runs
// the current one. Once a record exists, its major version decides, and the
// stored kernel is not read: a record of contract 3 is the new core's, and a
// record of the old contract is the current kernel's.
//
// The relaunch (DCB-WU-011). A relaunch of a stopped host is a resume: one
// host session for each bench, so deliveryLaunchBlock refuses it while the
// session of the bench is live in Roubo, and the bench offers the terminal of
// that session instead (DCB-TC-103). Before each launch the launcher checks
// the model and the effort that the bench keeps against the values that the
// agent plugin declares now. A value that the plugin no longer declares
// refuses the launch with DeliveryAgentParamUndeclaredError, which names the
// value and the values of the plugin: no session starts with a model that the
// operator did not choose, and the bench opens the choice of the model
// (DCB-TC-107).
import type {
  Bench,
  DeliveryAgentParams,
  DeliveryKernel,
  SpecBenchDecisionMode,
} from "@roubo/shared";
import {
  DEFAULT_DELIVERY_KERNEL,
  DEFAULT_SPEC_BENCH_DECISION_MODE,
  deliveryKernelSkill,
} from "@roubo/shared";
import {
  buildDeliveryLaunchDescriptor,
  type DeliveryLaunchDescriptor,
} from "@roubo/shared/delivery-bench";
import * as benchManager from "./bench-manager.js";
import * as projectRegistry from "./project-registry.js";
import * as stateService from "./state.js";
import * as terminalService from "./terminal.js";
import { createNotification } from "./notification.js";
import { resolveLaunchAgentId } from "./agent-launch-pipeline.js";
import {
  describeAgentNotAvailable,
  isAgentNotAvailable,
  resolveAgent,
} from "./agent-plugin-registry.js";
import { toLaunchPermissions } from "./agent-permissions.js";
import { mintDeliveryToken } from "./delivery-token-registry.js";
import { forgetDeliveryEventLog } from "./delivery-event-log.js";
import {
  deliveryAgentIdOf,
  findUndeclaredAgentParam,
  freshenDeliveryAgentChoices,
  undeclaredAgentParamText,
  type UndeclaredAgentParam,
} from "./delivery-agent-params.js";
import {
  readBenchDeliveryRecordContract,
  type BenchDeliveryRecordContract,
} from "../lib/delivery-record-loader.js";

const DEFAULT_ROUBO_PORT = "3335";

export interface DeliveryLaunchRequest {
  projectId: string;
  benchId: number;
  // The bench workspace: the session starts here.
  workspacePath: string;
  // The `.specifications/<slug>` folder name of the delivered spec.
  specSlug: string;
  descriptor: DeliveryLaunchDescriptor;
  // The agent plugin chosen at set-up. Absent means the default agent plugin.
  agentPluginId?: string;
  // The kernel that runs the delivery. Absent means the current kernel.
  kernel?: DeliveryKernel;
  // The model and the effort chosen for the session. Absent, or a key that is
  // absent, leaves the settings of the project or of Roubo in effect.
  agentParams?: DeliveryAgentParams;
}

export interface DeliveryLaunchResult {
  sessionId?: string;
}

export interface DeliveryLaunchExecutor {
  launch(request: DeliveryLaunchRequest): Promise<DeliveryLaunchResult>;
}

export class DeliveryLaunchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeliveryLaunchError";
  }
}

// The env keys the default executor hands the session the descriptor in. The
// event URL, the controls URL and the token use the names the delivery kernel
// reads its bench endpoint from (#1601); under any other name it posts nothing.
// The resume and decision mode keys keep their names: only the session reads
// them. The prompt carries the resume id in its text and names the decision
// mode key.
export const DELIVERY_ENV_KEYS = {
  eventUrl: "DELIVERY_BENCH_EVENT_URL",
  controlsUrl: "DELIVERY_BENCH_CONTROLS_URL",
  token: "DELIVERY_BENCH_TOKEN",
  resume: "ROUBO_DELIVERY_RESUME",
  decisionMode: "ROUBO_DELIVERY_DECISION_MODE",
} as const;

export function deliveryLaunchEnv(descriptor: DeliveryLaunchDescriptor): Record<string, string> {
  return {
    [DELIVERY_ENV_KEYS.eventUrl]: descriptor.eventUrl,
    [DELIVERY_ENV_KEYS.controlsUrl]: descriptor.controlsUrl,
    [DELIVERY_ENV_KEYS.token]: descriptor.token,
    ...(descriptor.resume !== undefined && { [DELIVERY_ENV_KEYS.resume]: descriptor.resume }),
    ...(descriptor.decisionMode !== undefined && {
      [DELIVERY_ENV_KEYS.decisionMode]: descriptor.decisionMode,
    }),
  };
}

// The opening instruction of the session. It starts with the skill of the
// kernel, and names the env keys, never the token itself: the prompt may be
// shown in a terminal or a process list.
export function deliveryLaunchPrompt(request: DeliveryLaunchRequest): string {
  const skill = deliveryKernelSkill(request.kernel ?? DEFAULT_DELIVERY_KERNEL);
  const lines = [
    request.descriptor.resume === undefined
      ? `Use the skill ${skill} to deliver the spec ${request.specSlug}.`
      : `Use the skill ${skill} to resume the delivery ${request.descriptor.resume} of the spec ${request.specSlug}.`,
    `Post each delivery event to $${DELIVERY_ENV_KEYS.eventUrl} with $${DELIVERY_ENV_KEYS.token} as the bearer token, and read the operator's controls from $${DELIVERY_ENV_KEYS.controlsUrl}.`,
  ];
  if (request.descriptor.decisionMode !== undefined) {
    lines.push(`Start the delivery in the decision mode $${DELIVERY_ENV_KEYS.decisionMode}.`);
  }
  return lines.join(" ");
}

// The agent plugin a launch runs. The one chosen at set-up is used as chosen:
// when it is no longer available the launch fails and says why, rather than
// running a different agent than the operator asked for. With no choice, the
// default agent plugin is resolved as for any launch.
function deliveryAgentPluginId(request: DeliveryLaunchRequest): string | undefined {
  if (request.agentPluginId !== undefined) {
    const resolved = resolveAgent(request.agentPluginId);
    if (isAgentNotAvailable(resolved)) {
      throw new DeliveryLaunchError(
        `The agent plugin chosen for the delivery cannot run it. ${describeAgentNotAvailable(resolved)}`,
      );
    }
    return request.agentPluginId;
  }
  const settings = stateService.loadSettings();
  return resolveLaunchAgentId({
    ...(settings.jigs?.defaultAgentPluginId !== undefined && {
      defaultAgentPluginId: settings.jigs.defaultAgentPluginId,
    }),
  });
}

// Whether the session has a model or an effort of its own to launch with. With
// none, the launch passes no per-launch layer, so the settings of the project
// and of Roubo decide each field.
function perLaunchParams(params: DeliveryAgentParams | undefined): boolean {
  return params !== undefined && Object.values(params).some((value) => value !== undefined);
}

export const defaultDeliveryLaunchExecutor: DeliveryLaunchExecutor = {
  async launch(request) {
    const project = projectRegistry.getProject(request.projectId);
    const agentPluginId = deliveryAgentPluginId(request);
    if (agentPluginId === undefined) {
      throw new DeliveryLaunchError(
        "No AI coding agent is available to run the delivery. Install an agent plugin from Settings > AI Agents.",
      );
    }
    const { session } = await terminalService.createAgentSession({
      projectId: request.projectId,
      benchId: request.benchId,
      workspacePath: request.workspacePath,
      projectName: project?.config?.project?.displayName ?? request.projectId,
      agentPluginId,
      initialInput: deliveryLaunchPrompt(request),
      ...(perLaunchParams(request.agentParams) && {
        layers: { perLaunch: { ...request.agentParams } },
      }),
      env: deliveryLaunchEnv(request.descriptor),
      permissions: toLaunchPermissions(stateService.getProjectPermissions(request.projectId)),
    });
    return { sessionId: session.id };
  },
};

let executor: DeliveryLaunchExecutor = defaultDeliveryLaunchExecutor;

/** Swaps the agent launch executor. */
export function setDeliveryLaunchExecutor(next: DeliveryLaunchExecutor): void {
  executor = next;
}

/** Puts the default agent launch executor back. */
export function resetDeliveryLaunchExecutor(): void {
  executor = defaultDeliveryLaunchExecutor;
}

/** The origin a session on this machine reaches the server at. */
export function deliveryOrigin(): string {
  return `http://localhost:${process.env.ROUBO_PORT || DEFAULT_ROUBO_PORT}`;
}

function specSlugOf(bench: Bench): string {
  const folder = bench.focusedSpecPath ?? "";
  return folder.split(/[\\/]/).filter(Boolean).pop() ?? "";
}

function bindingKey(projectId: string, benchId: number): string {
  return `${projectId}:${benchId}`;
}

// The benches whose launch is in flight: the executor has not answered yet, so
// no session id is recorded, but a second launch must still wait.
const launching = new Set<string>();

/** Why a new delivery token cannot be minted for a bench now. */
export type DeliveryLaunchBlock = "clearing" | "error" | "session_live";

/**
 * The block on minting a new delivery token for the bench, or undefined when
 * there is none: the bench is clearing or in error, or the main session it
 * launched is still live or still starting.
 */
export function deliveryLaunchBlock(bench: Bench): DeliveryLaunchBlock | undefined {
  if (bench.status === "clearing" || bench.status === "error") return bench.status;
  if (launching.has(bindingKey(bench.projectId, bench.id))) return "session_live";
  const sessionId = bench.deliverySessionId;
  if (sessionId !== undefined && terminalService.getSession(sessionId)?.status === "live") {
    return "session_live";
  }
  return undefined;
}

/** Thrown by launchDeliverySession when deliveryLaunchBlock refuses the launch. */
export class DeliveryLaunchBlockedError extends Error {
  constructor(readonly block: DeliveryLaunchBlock) {
    super(
      block === "session_live"
        ? "The delivery session of this bench is still running"
        : `The bench is ${block === "clearing" ? "being cleared" : "in error"}`,
    );
    this.name = "DeliveryLaunchBlockedError";
  }
}

function descriptorFor(
  bench: Bench,
  token: string,
  options: { resume?: string; decisionMode?: SpecBenchDecisionMode } = {},
): DeliveryLaunchDescriptor {
  return buildDeliveryLaunchDescriptor({
    origin: deliveryOrigin(),
    projectId: bench.projectId,
    benchId: bench.id,
    token,
    ...(options.resume !== undefined && { resume: options.resume }),
    ...(options.decisionMode !== undefined && { decisionMode: options.decisionMode }),
  });
}

// The decision mode a launch hands the session (SB-FR-031): the one chosen at
// set-up, for a fresh launch of a launch-mode bench. A resume passes none,
// because the record holds the mode, and so does an attached bench.
function launchDecisionMode(
  bench: Bench,
  resume: string | undefined,
): SpecBenchDecisionMode | undefined {
  if (resume !== undefined || bench.deliveryBindMode !== "launch") return undefined;
  return bench.deliveryDecisionMode ?? DEFAULT_SPEC_BENCH_DECISION_MODE;
}

/** The kernel whose record this is, or undefined for no record of a known kernel. */
function kernelOfRecord(contract: BenchDeliveryRecordContract): DeliveryKernel | undefined {
  if (contract.reader === "v3") return "next";
  // A record that names contract 3 and fails its check is still the new core's.
  if (contract.reader === "invalid" && contract.version !== undefined) return "next";
  if (contract.reader === "old") return "current";
  return undefined;
}

/**
 * The kernel of a launch of the bench's delivery: the kernel of its record when
 * the record names the old contract or contract 3, and otherwise the kernel
 * chosen at set-up, or the current kernel when none was stored.
 */
export function deliveryKernelOf(
  bench: Pick<Bench, "workspacePath" | "focusedSpecPath" | "deliveryKernel">,
): DeliveryKernel {
  return (
    kernelOfRecord(readBenchDeliveryRecordContract(bench)) ??
    bench.deliveryKernel ??
    DEFAULT_DELIVERY_KERNEL
  );
}

/**
 * Thrown by launchDeliverySession when the bench keeps a model or an effort
 * that its agent plugin no longer declares (DCB-TC-107). The launch mints
 * nothing and starts nothing.
 */
export class DeliveryAgentParamUndeclaredError extends Error {
  constructor(readonly undeclared: UndeclaredAgentParam) {
    super(undeclaredAgentParamText(undeclared));
    this.name = "DeliveryAgentParamUndeclaredError";
  }
}

/**
 * Mints a token and launches the main delivery session in the bench workspace,
 * then records the launched session's id on the bench. `resume` is the
 * record's resume argument when the session continues a delivery. `kernel` is
 * the kernel of a record that the caller already read, so a resume does not
 * read the record a second time; absent, deliveryKernelOf decides. Throws
 * DeliveryLaunchBlockedError, launching nothing and minting nothing, when
 * deliveryLaunchBlock refuses, and DeliveryAgentParamUndeclaredError the same
 * way when the agent plugin no longer declares the kept model or effort.
 */
export async function launchDeliverySession(
  bench: Bench,
  options: { resume?: string; kernel?: DeliveryKernel } = {},
): Promise<DeliveryLaunchResult> {
  const block = deliveryLaunchBlock(bench);
  if (block !== undefined) throw new DeliveryLaunchBlockedError(block);
  // The mark comes before the first await, so a second launch or an attach
  // handout is refused while this launch runs the probes below.
  const k = bindingKey(bench.projectId, bench.id);
  launching.add(k);
  try {
    // The agent is resolved only for a bench that keeps a model or an effort.
    // Its choice probes run first, so the check of the kept values reads the
    // choices of now.
    const agentId = perLaunchParams(bench.deliveryAgentParams)
      ? deliveryAgentIdOf(bench.deliveryAgentPluginId)
      : undefined;
    const undeclared =
      agentId !== undefined
        ? findUndeclaredAgentParam(
            bench.deliveryAgentParams,
            agentId,
            await freshenDeliveryAgentChoices(agentId),
          )
        : undefined;
    if (undeclared !== undefined) throw new DeliveryAgentParamUndeclaredError(undeclared);
    const token = mintDeliveryToken(bench);
    const result = await executor.launch({
      projectId: bench.projectId,
      benchId: bench.id,
      workspacePath: bench.workspacePath,
      specSlug: specSlugOf(bench),
      descriptor: descriptorFor(bench, token, {
        resume: options.resume,
        decisionMode: launchDecisionMode(bench, options.resume),
      }),
      ...(bench.deliveryAgentPluginId !== undefined && {
        agentPluginId: bench.deliveryAgentPluginId,
      }),
      kernel: options.kernel ?? deliveryKernelOf(bench),
      ...(bench.deliveryAgentParams !== undefined && {
        agentParams: { ...bench.deliveryAgentParams },
      }),
    });
    bench.deliverySessionId = result.sessionId;
    return result;
  } finally {
    launching.delete(k);
  }
}

/**
 * Attach mode's token handout: mints a token for the session that already runs
 * the delivery and returns its descriptor, which carries the plain token, so
 * the operator can hand it to that session. Launches nothing. Throws
 * DeliveryLaunchBlockedError when deliveryLaunchBlock refuses, since the new
 * mint would revoke the token of the session the bench launched.
 */
export function handOutDeliveryToken(bench: Bench): DeliveryLaunchDescriptor {
  const block = deliveryLaunchBlock(bench);
  if (block !== undefined) throw new DeliveryLaunchBlockedError(block);
  const descriptor = descriptorFor(bench, mintDeliveryToken(bench));
  // The new token revokes the token of the session the bench last launched,
  // which is not live, so that session hosts the delivery no more. The bench
  // forgets it: the host that takes this token runs outside Roubo, and the
  // Delivery tab shows it so (DCB-TC-104).
  delete bench.deliverySessionId;
  return descriptor;
}

const bindings = new Map<string, Promise<void>>();

// Clears the seq the operator last viewed, and the delivery it was of, and
// saves the bench when it held one.
function forgetDeliveryLastView(bench: Bench): void {
  const live = benchManager.getBench(bench.projectId, bench.id) ?? bench;
  const targets = live === bench ? [bench] : [live, bench];
  let held = false;
  for (const target of targets) {
    if (
      target.deliveryLastViewedSeq !== undefined ||
      target.deliveryLastViewedDeliveryId !== undefined
    ) {
      held = true;
      target.deliveryLastViewedSeq = undefined;
      target.deliveryLastViewedDeliveryId = undefined;
    }
  }
  // updateBench replaces an existing record only.
  if (held) stateService.updateBench(stateService.toPersistedBench(live));
}

function notifyLaunchFailed(bench: Bench, reason: string): void {
  createNotification(bench, "agent-launch-failed", undefined, {
    message: `The delivery session did not start: ${reason}`,
  });
}

/**
 * Binds a newly created Spec Bench to its delivery, once its workspace is
 * provisioned: launch mode launches, attach mode launches nothing and mints
 * nothing (its token is minted when POST /delivery/attach hands it out). A
 * launch that fails leaves a notification on the bench; it never fails the
 * create, which has already answered. Cleanup & Retry calls it again for the
 * re-provisioned workspace: the record of the old workspace went with it, so a
 * launch-mode bench launches with no resume argument, as on create. POST
 * /delivery/launch tries a failed launch again.
 */
export function bindDeliveryOnCreate(bench: Bench): Promise<void> {
  const k = bindingKey(bench.projectId, bench.id);
  // A new workspace holds no record yet, so nothing the bench accepted before
  // carries over: its delivery starts its sequence again, and the operator's
  // last view of the old delivery (SB-FR-012) is no view of the new one.
  forgetDeliveryEventLog(bench.projectId, bench.id);
  forgetDeliveryLastView(bench);
  const binding = (async () => {
    await benchManager.whenWorkspaceProvisioned(bench.projectId, bench.id);
    const live = benchManager.getBench(bench.projectId, bench.id);
    if (!live || live.variant !== "specbench") return;
    if (live.status === "error" || live.status === "clearing") return;
    if (live.deliveryBindMode === "attach") return;
    try {
      await launchDeliverySession(live);
    } catch (err) {
      // The status was checked above and nothing else launches before this
      // binding settles, so a block here means a session already runs or is
      // starting: that is no failure to report.
      if (err instanceof DeliveryLaunchBlockedError) return;
      const reason = err instanceof Error && err.message ? err.message : String(err);
      console.warn(`[delivery] the delivery session of bench ${live.id} did not start:`, err);
      notifyLaunchFailed(live, reason);
    }
  })().finally(() => {
    if (bindings.get(k) === binding) bindings.delete(k);
  });
  bindings.set(k, binding);
  return binding;
}

/** Resolves once a bench's create-time binding has run. */
export function whenDeliveryBound(projectId: string, benchId: number): Promise<void> {
  return bindings.get(bindingKey(projectId, benchId)) ?? Promise.resolve();
}
