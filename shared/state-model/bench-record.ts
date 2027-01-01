import { z } from "zod";
import {
  BenchesConfigSchema,
  ComponentConfigSchema,
  PortConfigSchema,
  type ComponentConfig,
} from "../config-schema.js";
import { DeliveryV3ControlSchema } from "../delivery-v3/contract.js";
import { BenchNotificationSchema } from "./bench-notification.js";

// One bench record of state.json, and the parts of it that the live `Bench`
// also carries.

/**
 * The bench variants a create request may name. Absent means a normal bench.
 * `testbench` binds a focused spec's test plan for review; `specbench` binds a
 * spec folder for a delivery (SB-FR-001). Any other value is rejected at the
 * create route with a 400 naming the `variant` field.
 */
export const BENCH_VARIANTS = ["testbench", "specbench"] as const;
export const BenchVariantSchema = z.enum(BENCH_VARIANTS);
export type BenchVariant = z.infer<typeof BenchVariantSchema>;

/**
 * How a Spec Bench binds to its delivery: `launch` starts a new delivery for
 * the focused spec, `attach` joins one that is already running.
 */
export const SPEC_BENCH_BIND_MODES = ["launch", "attach"] as const;
export const SpecBenchBindModeSchema = z.enum(SPEC_BENCH_BIND_MODES);
export type SpecBenchBindMode = z.infer<typeof SpecBenchBindModeSchema>;

/**
 * Who decides in a Spec Bench's delivery (SB-FR-031): `attended`, the operator
 * decides, or `auto`, the session's agent decides. The set-up dialog offers
 * both, with `attended` as the default. The same values as the delivery
 * record's `mode.value`.
 */
export const SPEC_BENCH_DECISION_MODES = ["attended", "auto"] as const;
export const SpecBenchDecisionModeSchema = z.enum(SPEC_BENCH_DECISION_MODES);
export type SpecBenchDecisionMode = z.infer<typeof SpecBenchDecisionModeSchema>;

/**
 * The model and the effort that the operator chose at set-up for the main
 * delivery session. Each key is one of the values that the delivery agent
 * declares in its `configSchema`. A key that is absent leaves the field to the
 * settings of the project or of Roubo, so a set-up with no choice stores no key.
 */
export const DeliveryAgentParamsSchema = z.object({
  model: z.string().optional(),
  effort: z.string().optional(),
});
export type DeliveryAgentParams = z.infer<typeof DeliveryAgentParamsSchema>;

const StoredDeliveryControlSchema = z.object({
  delivery_id: z.string(),
  control: DeliveryV3ControlSchema,
});

/**
 * The v3 control store of a Spec Bench (DCB-WU-009): the controls of contract
 * 3 that the bench wrote for the kernel, each with the delivery it is for.
 *
 *   seqs      the last control_seq written for each delivery_id. The number
 *             starts at 1 for each delivery and goes up by one, so it stays
 *             after the control itself leaves the store.
 *   controls  the controls that the kernel has not handled yet, in the order
 *             of their control_seq for each delivery. A control leaves only
 *             when the `controls.handled_seq` of the record has reached it.
 *   handled   the last controls of each delivery that left `controls`, at
 *             most DELIVERY_V3_HISTORY_MAX of each (DCB-WU-012). The kernel
 *             never reads them again: they are the history of the view, so the
 *             state of a control stays after a reload. A store written before
 *             DCB-WU-012 has none.
 *
 * A new version of the contract or a new kind of control changes the shape of
 * state.json, and needs a step: an older build leaves out a bench whose store
 * it cannot parse (see step 3).
 */
export const DeliveryV3ControlStoreSchema = z.object({
  seqs: z.record(z.string(), z.number()),
  controls: z.array(StoredDeliveryControlSchema),
  handled: z.array(StoredDeliveryControlSchema).optional(),
});
export type DeliveryV3ControlStore = z.infer<typeof DeliveryV3ControlStoreSchema>;

// The app takes a snapshot from a roubo.yaml that it has parsed, so each
// component in it has the shape of ComponentConfigSchema. The type is the wider
// `ComponentConfig`, which the code that reads a component still uses.
const SnapshotComponentSchema: z.ZodType<ComponentConfig> = ComponentConfigSchema;

/**
 * The component definitions a bench was set up with (HR-FR-003): the
 * `components`, `ports` and `benches.setup`/`benches.shell` sections of
 * roubo.yaml, frozen when the bench is set up. A running bench keeps reading
 * these until 'Restart with new config' takes a new snapshot, so a roubo.yaml
 * save never changes the definitions under a bench that is already running.
 * `configHash` is the hash of the three sections at that moment (the same hash
 * the live config is compared with to derive `Bench.stale`), and `takenAt` is
 * when the snapshot was taken (ISO-8601).
 *
 * The three sections use the schemas of roubo.yaml. So a change of those
 * schemas that refuses an older component, port or setup also changes the shape
 * of state.json, and needs a step.
 */
export const ComponentSnapshotSchema = z.object({
  components: z.record(z.string(), SnapshotComponentSchema),
  ports: z.record(z.string(), PortConfigSchema),
  benches: BenchesConfigSchema.pick({ setup: true, shell: true }),
  configHash: z.string(),
  takenAt: z.string(),
});
export type ComponentSnapshot = z.infer<typeof ComponentSnapshotSchema>;

export const AssignedContainerSchema = z.object({
  containerId: z.string(),
  containerName: z.string(),
  port: z.number(),
});
export type AssignedContainer = z.infer<typeof AssignedContainerSchema>;

export const AssignedIssueSchema = z.object({
  // Legacy GitHub issue number. Present for github-com issues and security
  // alerts (where it holds the alert number); step 2 of the state derives
  // externalId from this for pre-plugin benches. Absent for integrations whose
  // issues have no numeric form (e.g. Jira keys like PROJ-3782), which
  // identify by externalId/integrationId instead. Consumers that need a GitHub
  // issue number must guard on its presence.
  number: z.number().optional(),
  integrationId: z.string(),
  externalId: z.string(),
  title: z.string(),
  // Plugin-provided externalIds of the issues blocking this one (e.g.
  // `owner/repo#123` for GitHub, `PROJ-45` for Jira). Populated on bench-detail
  // fetch when enforceIssueDependencies is on. Empty/absent means unblocked.
  blockedBy: z.array(z.string()).optional(),
  /**
   * Frozen snapshot of the issue's type at assignment time (e.g. "bug",
   * "security-dependabot"). Drives blueprint-by-issue-type counting in the
   * source-picker Configure dialog and survives the user toggling the alert
   * category off afterwards. Never re-validated against current listIssueTypes.
   * Optional: benches assigned before this field was added persist without it.
   */
  issueType: z.string().nullable().optional(),
  /**
   * Plugin-scoped opaque payload (NFR-004). Allowed on the active bench's
   * assignedIssue so a plugin can re-hydrate context across Roubo restarts.
   * Removed from state.json when the bench is cleared (removeBench filters
   * the bench record out entirely). Plugins MUST NOT include PII here
   * unless functionally required.
   */
  raw: z.unknown().optional(),
  /**
   * The issue's externalUrl at assignment time, saved so a manual relaunch can
   * re-hydrate {{issueUrl}} without a network call (mirrors title/externalId
   * above). Optional: benches assigned before this field existed persist
   * without it, and re-injection then falls back to an empty issueUrl.
   */
  externalUrl: z.string().optional(),
});
export type AssignedIssue = z.infer<typeof AssignedIssueSchema>;

export const JigDefaultSourceSchema = z.enum(["issue-type-mapping", "project", "app", "global"]);
export type JigDefaultSource = z.infer<typeof JigDefaultSourceSchema>;

export const PersistedBenchSchema = z.object({
  id: z.number(),
  projectId: z.string(),
  branch: z.string(),
  workspacePath: z.string(),
  ports: z.record(z.string(), z.number()),
  createdAt: z.string(),
  assignedContainers: z.record(z.string(), AssignedContainerSchema).optional(),
  assignedIssue: AssignedIssueSchema.optional(),
  notifications: z.array(BenchNotificationSchema).optional(),
  /** Persisted mirror of Bench.baseBranch. */
  baseBranch: z.string().optional(),
  /** Persisted mirror of Bench.baseCommit. */
  baseCommit: z.string().optional(),
  /** Persisted mirror of Bench.injectedJigId. */
  injectedJigId: z.string().optional(),
  /** Persisted mirror of Bench.injectedJigSource. */
  injectedJigSource: JigDefaultSourceSchema.optional(),
  /**
   * Persisted mirror of Bench.variant. Absent means a normal bench;
   * `'testbench'` marks a TestBench variant and `'specbench'` a Spec Bench.
   */
  variant: BenchVariantSchema.optional(),
  /**
   * Persisted mirror of Bench.focusedSpecPath: the absolute path to the spec
   * the bench is focused on. Mutable and re-pointable across reboots for a
   * TestBench. Absent on a normal bench.
   */
  focusedSpecPath: z.string().optional(),
  /** Persisted mirror of Bench.deliveryBindMode. Spec Bench only. */
  deliveryBindMode: SpecBenchBindModeSchema.optional(),
  /** Persisted mirror of Bench.deliveryDecisionMode. Spec Bench only. */
  deliveryDecisionMode: SpecBenchDecisionModeSchema.optional(),
  /** Persisted mirror of Bench.deliveryAgentPluginId. Spec Bench only. */
  deliveryAgentPluginId: z.string().optional(),
  /** Persisted mirror of Bench.deliveryAgentParams. Spec Bench only. */
  deliveryAgentParams: DeliveryAgentParamsSchema.optional(),
  /** Persisted mirror of Bench.deliveryTokenHash. Spec Bench only. */
  deliveryTokenHash: z.string().optional(),
  /** Persisted mirror of Bench.deliveryV3Controls. Spec Bench only. */
  deliveryV3Controls: DeliveryV3ControlStoreSchema.optional(),
  /** Persisted mirror of Bench.deliveryLastViewedSeq. Spec Bench only. */
  deliveryLastViewedSeq: z.number().optional(),
  /** Persisted mirror of Bench.deliveryLastViewedDeliveryId. Spec Bench only. */
  deliveryLastViewedDeliveryId: z.string().optional(),
  /**
   * Persisted mirror of `bench.components[name].setupComplete`, keyed by
   * component name. Components themselves are runtime-only; only this flag
   * survives reboots so a future Start can skip re-running setup.
   * Absent on benches written before this field existed; the load of a
   * bench takes missing entries as `true` (those benches were created under the
   * old full-provisioning flow, so setup already ran).
   */
  componentSetupState: z.record(z.string(), z.boolean()).optional(),
  /**
   * Persisted mirror of `bench.components[name].url`, keyed by component name,
   * holding only the components that reported one (#1206). A runtime-discovered
   * URL is often minted once per bench by a guarded one-shot step, so without
   * this the value would be unrecoverable after a restart and the Tools entry
   * that opens it would break. Absent on benches written before this field
   * existed, and absent when no component has reported a URL.
   */
  componentUrls: z.record(z.string(), z.string()).optional(),
  /**
   * Persisted mirror of `Bench.benchSetupComplete`: whether `benches.setup`
   * has already run to completion for this bench, so a later bench-level Start
   * skips it (#997). Absent on benches written before this field existed;
   * the load of a bench takes those as `true`.
   */
  benchSetupComplete: z.boolean().optional(),
  /** Persisted mirror of Bench.componentSnapshot. Absent on a legacy record. */
  componentSnapshot: ComponentSnapshotSchema.optional(),
});
export type PersistedBench = z.infer<typeof PersistedBenchSchema>;
