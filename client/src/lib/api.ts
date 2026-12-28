import type {
  RegisteredProject,
  Bench,
  BenchDeliverySitting,
  DeliveryFixUnitBlocker,
  DeliveryOutboxControl,
  CreateBenchRequest,
  BrowseDirectoryResponse,
  RepoScanResult,
  ConfigValidationResult,
  SaveConfigResponse,
  RouboConfig,
  CheckConfigResult,
  ResolvedTool,
  AgentPresetsResponse,
  ToolResult,
  TerminalSession,
  TerminalCreateResponse,
  NormalizedIssue,
  PaginatedIssues,
  CreateBenchWithIssueResponse,
  JigMeta,
  JigDetail,
  InjectJigResponse,
  JigCreateRequest,
  JigUpdateRequest,
  JigDeleteConflictResponse,
  JigPreviewRequest,
  JigPreviewResponse,
  UserPreferences,
  SettingsResponse,
  MigrationStatusResponse,
  SystemStatusResponse,
  BenchNotification,
  ProjectPermissions,
  PermissionsResyncResult,
  AgentPermissionsCapabilities,
  ProjectSettings,
  ProjectSettingsResponse,
  ProjectDefaultJigResponse,
  ProjectIssueTypesV2Response,
  ProjectIssueTypeMappingsResponse,
  ProjectIntegrationState,
  GlobalPluginIntegrationState,
  AgentConfigResponse,
  AgentPluginsResponse,
  ProjectAgentConfigResponse,
  ProjectAgentsResponse,
  IntegrationConfigUpdate,
  IntegrationFields,
  IntegrationFieldsUpdate,
  IntegrationTestResult,
  FilterFacet,
  FilterFacetOption,
  SortField,
  InstalledPluginSummary,
  DirtyReason,
  PluginRecord,
  PluginPermissions,
  ConsentRecord,
  ConnectionStatus,
  ComponentLogLine,
  LogLine,
  InstallPreview,
  InstallSource,
  MarketplaceCatalogResponse,
  MarketplaceKind,
  MarketplaceListing,
  MarketplaceSourceSummary,
  MissingPluginResolution,
  SourceCandidatesResponse,
  StatusCategoriesResponse,
  SourceOptionsResult,
  SourceSelection,
  FileFixIssueRequest,
  FixIssueRecord,
  SpecBenchBindMode,
  SpecBenchDecisionMode,
  DeliveryAgentParams,
} from "@roubo/shared";
import type {
  Note,
  TestCasesPlan,
  BenchResults,
  Case,
  CaseLifecycle,
  CaseResult,
  CaseStatus,
} from "@roubo/shared/testbench-contracts";
import type { ReconcileClassification } from "@roubo/shared/testbench-domain";
import {
  isDeliveryReadError,
  type DeliveryCrossCheckResponse,
  type DeliveryEventsResponse,
  type DeliveryReadError,
  type DeliverySnapshotResponse,
  type DeliveryTimeResponse,
  type DeliveryUnitDiffResponse,
  type SpecBenchSpecSummary,
} from "@roubo/shared/delivery-bench";
import type { DeliveryDigest } from "@roubo/shared/delivery-digest";
import type { DeliveryV3Event } from "@roubo/shared/delivery-v3/contract";
import type { CaseImageSide } from "@roubo/shared/delivery-v3/selectors/decisions";
import type { V3Digest } from "@roubo/shared/delivery-v3/digest";
import type { LedgerAcceptRequest } from "@roubo/shared/delivery-v3/selectors/ledger";
import type {
  PlanConfirmRequest,
  V3ControlRequest,
} from "@roubo/shared/delivery-v3/selectors/plan";
import type { DeliveryView } from "@roubo/shared/delivery-v3/view";
import {
  SCREEN_FIXTURE_BENCH,
  SCREEN_FIXTURE_PROJECT_ID,
  type ScreenFixtureResponse,
} from "@roubo/shared/delivery-v3/screen-fixture";
import { resolvedTheme } from "./theme";

const BASE = "/api";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;
  constructor(message: string, status: number, code?: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function getApiErrorParams(err: ApiError): Record<string, string> {
  if (!err.details || typeof err.details !== "object") return {};
  const details = err.details as Record<string, unknown>;
  const nested = details.params;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(nested as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  }
  return {};
}

export function isDirtyBenchError(err: unknown): err is ApiError & {
  code: "bench-dirty";
  details: { reasons: DirtyReason[] };
} {
  return (
    err instanceof ApiError &&
    err.code === "bench-dirty" &&
    typeof err.details === "object" &&
    err.details !== null &&
    Array.isArray((err.details as { reasons?: unknown }).reasons)
  );
}

/**
 * A start failed because the component's bound plugin is not installed, AND the
 * server resolved somewhere it can be installed from (CPHMTP-FR-008, #978).
 *
 * Narrow deliberately: the guard requires an ACTIONABLE resolution (`single-source`
 * or `ambiguous`), so an id no source serves does not match and its plain
 * dead-end error flows through the ordinary error path with no install affordance
 * offered (CPHMTP-TC-082). Mirrors the `isDirtyBenchError` precedent: a typed body
 * read off `ApiError.details`, which `request` populates with the whole error body.
 */
export function isMissingPluginError(err: unknown): err is ApiError & {
  code: "COMPONENT_NOT_BOUND";
  details: { resolution: MissingPluginResolution };
} {
  if (!(err instanceof ApiError) || err.code !== "COMPONENT_NOT_BOUND") return false;
  if (typeof err.details !== "object" || err.details === null) return false;
  const resolution = (err.details as { resolution?: unknown }).resolution;
  if (typeof resolution !== "object" || resolution === null) return false;
  const state = (resolution as { state?: unknown }).state;
  return state === "single-source" || state === "ambiguous";
}

/**
 * A start failed because the component's bound plugin is installed but has no
 * ConsentRecord: its permissions were never acknowledged (#991, AC3). The
 * server carries `consent.pluginId` on the `COMPONENT_NOT_BOUND` body so the bench
 * page can open an actionable consent prompt instead of stopping silently. Mirrors
 * `isMissingPluginError`: a typed body read off `ApiError.details`, which `request`
 * populates with the whole error body.
 */
export function isConsentError(err: unknown): err is ApiError & {
  code: "COMPONENT_NOT_BOUND";
  details: { consent: { pluginId: string } };
} {
  if (!(err instanceof ApiError) || err.code !== "COMPONENT_NOT_BOUND") return false;
  if (typeof err.details !== "object" || err.details === null) return false;
  const consent = (err.details as { consent?: unknown }).consent;
  if (typeof consent !== "object" || consent === null) return false;
  const pluginId = (consent as { pluginId?: unknown }).pluginId;
  return typeof pluginId === "string" && pluginId.length > 0;
}

/**
 * An unregister was refused because the project still has persisted bench
 * records. The count comes from state.json, which can legitimately exceed what
 * the Benches view renders if a record was ever orphaned there (#1191), so the
 * body carries the count and ids the refusal is objecting to and the caller can
 * offer a forced unregister that names them. Mirrors `isDirtyBenchError`: a
 * typed body read off `ApiError.details`, which `request` populates with the
 * whole error body.
 */
export function isHasBenchesError(err: unknown): err is ApiError & {
  code: "HAS_BENCHES";
  details: { benchCount: number; benchIds: number[] };
} {
  if (!(err instanceof ApiError) || err.code !== "HAS_BENCHES") return false;
  if (typeof err.details !== "object" || err.details === null) return false;
  const { benchCount, benchIds } = err.details as {
    benchCount?: unknown;
    benchIds?: unknown;
  };
  return typeof benchCount === "number" && Array.isArray(benchIds);
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(body.error ?? `Request failed: ${res.status}`, res.status, body.code, body);
  }
  return res.json();
}

async function requestVoid(path: string, options?: RequestInit): Promise<void> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(body.error ?? `Request failed: ${res.status}`, res.status, body.code, body);
  }
}

// Projects
export function fetchProjects(): Promise<RegisteredProject[]> {
  return request("/projects");
}

export function registerProject(repoPath: string): Promise<RegisteredProject> {
  return request("/projects", {
    method: "POST",
    body: JSON.stringify({ repoPath }),
  });
}

export function unregisterProject(
  projectId: string,
  opts: { force?: boolean } = {},
): Promise<void> {
  const query = opts.force ? "?force=true" : "";
  return requestVoid(`/projects/${projectId}${query}`, { method: "DELETE" });
}

export function reloadProjectConfig(projectId: string): Promise<RegisteredProject> {
  return request(`/projects/${projectId}/reload-config`, { method: "POST" });
}

// Benches
export function fetchAllBenches(): Promise<Bench[]> {
  return request("/benches");
}

export function fetchBenches(projectId: string): Promise<Bench[]> {
  return request(`/projects/${projectId}/benches`);
}

export function fetchBench(projectId: string, benchId: number): Promise<Bench> {
  return request(`/projects/${projectId}/benches/${benchId}`);
}

export function createBench(
  projectId: string,
  opts: {
    branch?: string;
    // Every integration assigns by externalId; the server resolves the issue via
    // the active plugin's getIssue.
    externalId?: string;
    branchConflictResolution?: "resume" | "new";
    // TestBench variant (#467): when "testbench", the create path binds the bench
    // to focusedSpecPath rather than to an issue/branch. A Spec Bench
    // ("specbench", SB-FR-001) binds to its spec folder and names how it binds
    // to its delivery in `deliveryMode`, and in launch mode who decides in the
    // delivery in `decisionMode` (SB-FR-031), the agent plugin the delivery
    // session launches with in `agentPluginId` (#1616; absent: the default),
    // and the model and the effort of the session in `agentParams` (DCB-WU-008;
    // a key that is absent leaves the setting of the project or of Roubo in
    // effect).
    variant?: "testbench" | "specbench";
    focusedSpecPath?: string;
    deliveryMode?: SpecBenchBindMode;
    decisionMode?: SpecBenchDecisionMode;
    agentPluginId?: string;
    agentParams?: DeliveryAgentParams;
  } = {},
): Promise<Bench | CreateBenchWithIssueResponse> {
  const body: CreateBenchRequest = {};
  if (opts.branch) body.branch = opts.branch;
  if (opts.externalId) {
    body.externalId = opts.externalId;
    // Assigning the issue starts an agent, which gets the theme at spawn (#1383).
    body.appTheme = resolvedTheme();
  }
  if (opts.branchConflictResolution) body.branchConflictResolution = opts.branchConflictResolution;
  if (opts.variant) body.variant = opts.variant;
  if (opts.focusedSpecPath) body.focusedSpecPath = opts.focusedSpecPath;
  if (opts.deliveryMode) {
    body.delivery = {
      mode: opts.deliveryMode,
      ...(opts.deliveryMode === "launch" &&
        opts.decisionMode && { decisionMode: opts.decisionMode }),
      ...(opts.deliveryMode === "launch" &&
        opts.agentPluginId && { agentPluginId: opts.agentPluginId }),
      ...(opts.deliveryMode === "launch" &&
        opts.agentParams &&
        Object.keys(opts.agentParams).length > 0 && { agentParams: opts.agentParams }),
    };
  }
  return request(`/projects/${projectId}/benches`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function teardownBench(
  projectId: string,
  benchId: number,
  removeWorkspace = true,
  force = false,
): Promise<Bench> {
  const params = new URLSearchParams({
    removeWorkspace: String(removeWorkspace),
  });
  if (force) params.set("force", "true");
  return request<Bench>(`/projects/${projectId}/benches/${benchId}?${params.toString()}`, {
    method: "DELETE",
  });
}

export function dismissBenchNotifications(
  projectId: string,
  benchId: number,
): Promise<BenchNotification[]> {
  return request<BenchNotification[]>(`/projects/${projectId}/benches/${benchId}/notifications`, {
    method: "DELETE",
  });
}

export function dismissNotification(
  projectId: string,
  benchId: number,
  notificationId: string,
): Promise<BenchNotification[]> {
  return request<BenchNotification[]>(
    `/projects/${projectId}/benches/${benchId}/notifications/${notificationId}`,
    { method: "DELETE" },
  );
}

export function cleanupAndRetryBench(projectId: string, benchId: number): Promise<Bench> {
  return request(`/projects/${projectId}/benches/${benchId}/cleanup-and-retry`, { method: "POST" });
}

/**
 * 'Restart with new config': stops the bench's components, applies the current
 * roubo.yaml to the bench, and starts them again.
 */
export function restartBenchWithConfig(projectId: string, benchId: number): Promise<Bench> {
  return request(`/projects/${projectId}/benches/${benchId}/restart-with-config`, {
    method: "POST",
  });
}

export function startBench(projectId: string, benchId: number): Promise<Bench> {
  return request(`/projects/${projectId}/benches/${benchId}/start`, {
    method: "POST",
  });
}

export function stopBench(projectId: string, benchId: number): Promise<Bench> {
  return request(`/projects/${projectId}/benches/${benchId}/stop`, {
    method: "POST",
  });
}

export function startComponent(
  projectId: string,
  benchId: number,
  component: string,
): Promise<Bench> {
  return request(`/projects/${projectId}/benches/${benchId}/components/${component}/start`, {
    method: "POST",
  });
}

export function stopComponent(
  projectId: string,
  benchId: number,
  component: string,
): Promise<Bench> {
  return request(`/projects/${projectId}/benches/${benchId}/components/${component}/stop`, {
    method: "POST",
  });
}

export function fetchComponentLogs(
  projectId: string,
  benchId: number,
  component: string,
  tail = 200,
): Promise<{ logs: ComponentLogLine[] }> {
  return request(
    `/projects/${projectId}/benches/${benchId}/components/${component}/logs?tail=${tail}`,
  );
}

// Filesystem
export function browseDirectory(
  dirPath?: string,
  showHidden = false,
): Promise<BrowseDirectoryResponse> {
  const params = new URLSearchParams();
  if (dirPath) params.set("path", dirPath);
  if (showHidden) params.set("showHidden", "true");
  return request(`/filesystem/browse?${params.toString()}`);
}

// Config check
export function checkConfig(repoPath: string): Promise<CheckConfigResult> {
  return request("/projects/check-config", {
    method: "POST",
    body: JSON.stringify({ repoPath }),
  });
}

// Config Creator
export function scanRepo(repoPath: string): Promise<RepoScanResult> {
  return request("/projects/scan", {
    method: "POST",
    body: JSON.stringify({ repoPath }),
  });
}

export function validateConfig(
  config: RouboConfig,
  currentProjectId?: string,
): Promise<ConfigValidationResult> {
  return request("/projects/validate-config", {
    method: "POST",
    body: JSON.stringify({ config, currentProjectId }),
  });
}

export function saveConfig(repoPath: string, config: RouboConfig): Promise<SaveConfigResponse> {
  return request("/projects/save-config", {
    method: "POST",
    body: JSON.stringify({ repoPath, config }),
  });
}

export function fetchRawConfig(projectId: string): Promise<{ yaml: string }> {
  return request(`/projects/${projectId}/config/raw`);
}

export function saveRawConfig(projectId: string, yaml: string): Promise<{ path: string }> {
  return request(`/projects/${projectId}/config/raw`, {
    method: "PUT",
    body: JSON.stringify({ yaml }),
  });
}

// Tools
export function fetchTools(projectId: string, benchId: number): Promise<ResolvedTool[]> {
  return request(`/projects/${projectId}/benches/${benchId}/tools`);
}

export function executeTool(
  projectId: string,
  benchId: number,
  index: number,
  userName?: string,
): Promise<ToolResult> {
  return request(`/projects/${projectId}/benches/${benchId}/tools/${index}/execute`, {
    method: "POST",
    body: JSON.stringify({ userName }),
  });
}

// Agent tool presets (#1057)
export function fetchAgentPresets(projectId: string): Promise<AgentPresetsResponse> {
  return request(`/projects/${projectId}/agent-presets`);
}

// The same list without a project layer: built-ins plus app-level presets,
// resolved by the same server service, for the app-level Settings listing
// (#1084).
export function fetchAppAgentPresets(): Promise<AgentPresetsResponse> {
  return request("/agents/presets");
}

// Container assignment
export function assignContainer(
  projectId: string,
  benchId: number,
  containerId: string,
  component: string,
): Promise<Bench> {
  return request(`/projects/${projectId}/benches/${benchId}/assign-container`, {
    method: "POST",
    body: JSON.stringify({ containerId, component }),
  });
}

export function unassignContainer(
  projectId: string,
  benchId: number,
  component: string,
): Promise<Bench> {
  return request(`/projects/${projectId}/benches/${benchId}/assign-container/${component}`, {
    method: "DELETE",
  });
}

// Containers
export function fetchContainers() {
  return request<
    Array<{
      id: string;
      name: string;
      image: string;
      port?: number;
      status: string;
    }>
  >("/containers");
}

// Terminals
export function createTerminal(
  projectId: string,
  benchId: number,
  command?: string,
  jigId?: string,
  // The agent launch path (#1057): naming an agent plugin, and optionally
  // a preset's parameter overrides, routes session creation through the agent
  // launch pipeline instead of the built-in command path. `perLaunchOverrides`
  // is the transient fourth layer above the preset, produced by the per-launch
  // override dialog and persisted nowhere (#1072).
  agent?: {
    agentPluginId?: string;
    presetOverrides?: Record<string, unknown>;
    perLaunchOverrides?: Record<string, unknown>;
  },
): Promise<TerminalCreateResponse> {
  return request(`/projects/${projectId}/benches/${benchId}/terminals`, {
    method: "POST",
    body: JSON.stringify({
      command,
      ...(jigId ? { jigId } : {}),
      ...(agent?.agentPluginId ? { agentPluginId: agent.agentPluginId } : {}),
      ...(agent?.presetOverrides ? { presetOverrides: agent.presetOverrides } : {}),
      ...(agent?.perLaunchOverrides ? { perLaunchOverrides: agent.perLaunchOverrides } : {}),
      // The theme at spawn, so the host can hint it to the program (#1383).
      appTheme: resolvedTheme(),
    }),
  });
}

export function fetchTerminals(projectId: string, benchId: number): Promise<TerminalSession[]> {
  return request(`/projects/${projectId}/benches/${benchId}/terminals`);
}

export function destroyTerminal(
  projectId: string,
  benchId: number,
  sessionId: string,
): Promise<void> {
  return requestVoid(`/projects/${projectId}/benches/${benchId}/terminals/${sessionId}`, {
    method: "DELETE",
  });
}

// The view of a Spec Bench's delivery (DCB-FR-002): which reader the record
// file needs, and for a record of contract 3 the view the v3 tab draws.
export function fetchDeliveryView(projectId: string, benchId: number): Promise<DeliveryView> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/view`);
}

// The fixture of one screen of the Delivery tab (DCB-WU-028). Only a server
// started with ROUBO_E2E=1 registers the fixture bench; any other answers 404.
export function fetchScreenFixture(screen: string): Promise<ScreenFixtureResponse> {
  return request(
    `/projects/${SCREEN_FIXTURE_PROJECT_ID}/benches/${SCREEN_FIXTURE_BENCH}/delivery/screens/${encodeURIComponent(screen)}`,
  );
}

// The timeline of one unit of a v3 delivery (DCB-WU-002): the events the bench
// accepted about the unit, oldest first.
export function fetchDeliveryV3Timeline(
  projectId: string,
  benchId: number,
  unit: string,
): Promise<{ events: DeliveryV3Event[] }> {
  return request(
    `/projects/${projectId}/benches/${benchId}/delivery/v3/timeline?unit=${encodeURIComponent(unit)}`,
  );
}

// The digest of a v3 delivery (DCB-WU-003): what changed since the operator
// last viewed it, read from the v3 event log of the bench.
export function fetchDeliveryV3Digest(projectId: string, benchId: number): Promise<V3Digest> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/v3/digest`);
}

// The address of one image of a visual case (DCP-WU-020). The page gives it to
// an <img>, so no function of this module reads the image. A browser shows the
// image that it has for an address again, with no request. A later delivery of
// the bench can have a decision with the same id, so the address also names
// the delivery and the path of the image. The server does not read them.
export function decisionImageUrl(
  projectId: string,
  benchId: number,
  decisionId: string,
  side: CaseImageSide,
  image: { deliveryId: string; path: string },
): string {
  const revision = encodeURIComponent(`${image.deliveryId}/${image.path}`);
  return `${BASE}/projects/${projectId}/benches/${benchId}/delivery/v3/decisions/${encodeURIComponent(decisionId)}/images/${side}?image=${revision}`;
}

// Marks the v3 delivery viewed up to `seq` (absent: the current seq), so the
// next digest lists only what comes after it: 204.
export function markDeliveryV3DigestSeen(
  projectId: string,
  benchId: number,
  seq?: number,
): Promise<void> {
  return requestVoid(`/projects/${projectId}/benches/${benchId}/delivery/v3/digest/seen`, {
    method: "POST",
    body: JSON.stringify(seq === undefined ? {} : { seq }),
  });
}

// A control of a v3 delivery for the kernel (DCB-WU-009): 201 {control_seq},
// 400 for a wrong shape or kind, 409 PHASE_REFUSES in a phase that does not
// permit the kind, 409 CONTRACT_REFUSES for a kind that the contract of the
// record does not have.
export function sendDeliveryV3Control(
  projectId: string,
  benchId: number,
  control: V3ControlRequest,
): Promise<{ control_seq: number }> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/v3/controls`, {
    method: "POST",
    body: JSON.stringify(control),
  });
}

// The confirmation of the plan of a v3 delivery (DCB-WU-009): 201
// {control_seq}, or 409 PLAN_CHANGED when the record holds another plan. During
// a run it confirms the plan that a change of the spec proposes (DCB-WU-039),
// 409 PLAN_HASH_UNREAD says that the record gives no hash of that plan, and 409
// MODE_PENDING that the kernel has a change of the mode to apply first.
export function confirmDeliveryV3Plan(
  projectId: string,
  benchId: number,
  confirmation: PlanConfirmRequest,
): Promise<{ control_seq: number }> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/v3/plan-confirm`, {
    method: "POST",
    body: JSON.stringify(confirmation),
  });
}

// The accept of the changed ledger of a v3 delivery (DCB-WU-030): 201
// {control_seq}, or 409 NO_PENDING, LEDGER_CHANGED or LEDGER_INVALID when the
// record holds no change, another change, or a change with an error.
export function acceptDeliveryV3Ledger(
  projectId: string,
  benchId: number,
  accept: LedgerAcceptRequest,
): Promise<{ control_seq: number }> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/v3/ledger-accept`, {
    method: "POST",
    body: JSON.stringify(accept),
  });
}

// Spec Bench delivery (SB-FR-009). The read answers the folded snapshot, or a
// 409 whose body is a DeliveryReadError naming the section or field of a record
// that does not conform; `request` puts that body on `ApiError.details`.
export function fetchDelivery(
  projectId: string,
  benchId: number,
): Promise<DeliverySnapshotResponse> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery`);
}

// The units and gates of the spec a Spec Bench delivers, from the bench
// workspace. It needs no delivery record, so it reads while the session starts.
export function fetchDeliverySpecSummary(
  projectId: string,
  benchId: number,
): Promise<SpecBenchSpecSummary> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/spec-summary`);
}

// The accepted events above `after` (absent: every one above the record), of
// one unit when `unit` names it, in seq order, with the bench's accepted seq.
// The same 409 DeliveryReadError as the snapshot read.
export function fetchDeliveryEvents(
  projectId: string,
  benchId: number,
  query: { after?: number; unit?: string } = {},
): Promise<DeliveryEventsResponse> {
  const params = new URLSearchParams();
  if (query.after !== undefined) params.set("after", String(query.after));
  if (query.unit !== undefined) params.set("unit", query.unit);
  const search = params.toString();
  return request(
    `/projects/${projectId}/benches/${benchId}/delivery/events${search ? `?${search}` : ""}`,
  );
}

// Where the delivery's elapsed time went (#1671): the delivery's window and
// each started unit's, split into agent working, waiting on the operator, at a
// gate and no live session. The same 409 DeliveryReadError as the snapshot read.
export function fetchDeliveryTime(
  projectId: string,
  benchId: number,
): Promise<DeliveryTimeResponse> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/time`);
}

// The since-you-left digest (SB-FR-012): the units, decisions, gates and drift
// entries that changed above the bench's last viewed seq. The same 409
// DeliveryReadError as the snapshot read.
export function fetchDeliveryDigest(projectId: string, benchId: number): Promise<DeliveryDigest> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/digest`);
}

// Marks the delivery viewed up to `seq` (absent: the current seq), so the next
// digest lists only what comes after it: 204.
export function markDeliveryDigestSeen(
  projectId: string,
  benchId: number,
  seq?: number,
): Promise<void> {
  return requestVoid(`/projects/${projectId}/benches/${benchId}/delivery/digest/seen`, {
    method: "POST",
    body: JSON.stringify(seq === undefined ? {} : { seq }),
  });
}

// The bench's last delivery cross-check (SB-FR-030): its disagreements, when it
// ran, and the source it could not read. The same 409 DeliveryReadError as the
// snapshot read.
export function fetchDeliveryCrossCheck(
  projectId: string,
  benchId: number,
): Promise<DeliveryCrossCheckResponse> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/crosscheck`);
}

// The pull-request diff of a unit's layer (SB-FR-013): `git diff` from the head
// of the layer below (or the stack base) to the unit's head, in the checkout of
// the bench workspace that holds the head: the workspace or a mapped submodule
// (#1659). A 409 DELIVERY_DIFF_UNAVAILABLE names why git could not answer.
export function fetchDeliveryUnitDiff(
  projectId: string,
  benchId: number,
  unitId: string,
): Promise<DeliveryUnitDiffResponse> {
  return request(
    `/projects/${projectId}/benches/${benchId}/delivery/units/${encodeURIComponent(unitId)}/diff`,
  );
}

export function resumeDelivery(
  projectId: string,
  benchId: number,
): Promise<{ resume: string; sessionId?: string }> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/resume`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

// Keeps the model and the effort of the bench's main delivery session for each
// later launch, resume and relaunch (DCB-WU-008, DCB-WU-011). A key that is
// absent leaves the setting of the project or of Roubo in effect, so `{}`
// clears the choice. 400 INVALID_AGENT_PARAMS names a value that the delivery
// agent does not declare.
export function setDeliveryAgentParams(
  projectId: string,
  benchId: number,
  agentParams: DeliveryAgentParams,
): Promise<{ agentParams: DeliveryAgentParams }> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/agent-params`, {
    method: "PUT",
    body: JSON.stringify(agentParams),
  });
}

// A launch-mode bench with no record yet launches its session again, with no
// resume argument (the create-time launch failed, or the session ended before
// it wrote the record).
export function launchDelivery(
  projectId: string,
  benchId: number,
): Promise<{ sessionId?: string }> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/launch`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

// Answer an open decision with one of its options (SB-FR-014): 202 with the
// decision-answer control the bench's outbox now holds, pending until the
// session reads it back.
export function answerDeliveryDecision(
  projectId: string,
  benchId: number,
  decisionId: string,
  option: string,
): Promise<DeliveryOutboxControl> {
  return request(
    `/projects/${projectId}/benches/${benchId}/delivery/decisions/${encodeURIComponent(decisionId)}/answer`,
    { method: "POST", body: JSON.stringify({ option }) },
  );
}

// Overturn the applied default of a defaulted decision with another of its
// options (SB-FR-015), or an agent decision's choice at its review
// (SB-FR-035): 202 with the overturn control, pending until the session reads
// it back.
export function overturnDeliveryDecision(
  projectId: string,
  benchId: number,
  decisionId: string,
  option: string,
): Promise<DeliveryOutboxControl> {
  return request(
    `/projects/${projectId}/benches/${benchId}/delivery/decisions/${encodeURIComponent(decisionId)}/overturn`,
    { method: "POST", body: JSON.stringify({ option }) },
  );
}

// Accept an agent decision as it stands (SB-FR-035): 202 with the review_accept
// control, pending until the session reads it back.
export function acceptDeliveryDecision(
  projectId: string,
  benchId: number,
  decisionId: string,
): Promise<DeliveryOutboxControl> {
  return request(
    `/projects/${projectId}/benches/${benchId}/delivery/decisions/${encodeURIComponent(decisionId)}/accept`,
    { method: "POST", body: JSON.stringify({}) },
  );
}

// Send a message on an agent decision's thread (SB-FR-036): 202 with the
// volatile thread_message control, held for the session's next read; 409
// THREAD_UNAVAILABLE outside a review or with no live session.
export function sendDeliveryThreadMessage(
  projectId: string,
  benchId: number,
  decisionId: string,
  text: string,
): Promise<DeliveryOutboxControl> {
  return request(
    `/projects/${projectId}/benches/${benchId}/delivery/decisions/${encodeURIComponent(decisionId)}/thread`,
    { method: "POST", body: JSON.stringify({ text }) },
  );
}

// Send a steering note for the next unit boundary (SB-FR-016): 202 with the
// steering-note control, queued until the session reads it back.
export function sendDeliverySteeringNote(
  projectId: string,
  benchId: number,
  text: string,
  appliesAt: string,
): Promise<DeliveryOutboxControl> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/steering`, {
    method: "POST",
    body: JSON.stringify({ text, applies_at: appliesAt }),
  });
}

// Change a role's model tier and, when given, its effort (SB-FR-021): 202 with
// the role-change control, pending until the session reads it back with a
// roles.applied.
export function changeDeliveryRole(
  projectId: string,
  benchId: number,
  role: string,
  tier: string,
  effort?: string,
): Promise<DeliveryOutboxControl> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/roles`, {
    method: "PUT",
    body: JSON.stringify({ role, tier, ...(effort !== undefined && { effort }) }),
  });
}

// Switch the delivery's decision mode (SB-FR-032): 202 with the mode_switch
// control, pending until the session reads it back with a mode.changed, or 409
// MODE_UNCHANGED when the mode is in effect already with none pending.
export function switchDeliveryMode(
  projectId: string,
  benchId: number,
  mode: SpecBenchDecisionMode,
): Promise<DeliveryOutboxControl> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/mode`, {
    method: "PUT",
    body: JSON.stringify({ mode }),
  });
}

// Pause the delivery, or wind it down (SB-FR-022): 202 with the pause or
// wind-down control, or 409 WRONG_LIFECYCLE_STATE naming the state.
export function pauseDelivery(projectId: string, benchId: number): Promise<DeliveryOutboxControl> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/pause`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function windDownDelivery(
  projectId: string,
  benchId: number,
): Promise<DeliveryOutboxControl> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/wind-down`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

// Approve the delivery (SB-FR-022, SB-FR-029, SB-FR-034): 202 with the
// approval control, or 409 WRONG_LIFECYCLE_STATE once it is complete,
// CROSSCHECK_BLOCKED while the last cross-check holds a blocking class,
// REVIEW_OPEN while a review is open, or GATING_UNMET while a gating case is
// unmet.
// Opens the sitting of a gate (SB-FR-023): 201 with the sitting, or 202 when it
// is open already; a 409 names why it cannot open.
export function openDeliverySitting(
  projectId: string,
  benchId: number,
  gateId: string,
): Promise<BenchDeliverySitting> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/sittings`, {
    method: "POST",
    body: JSON.stringify({ gateId }),
  });
}

// Closes the bench's sitting, in any state.
export function closeDeliverySitting(projectId: string, benchId: number): Promise<void> {
  return requestVoid(`/projects/${projectId}/benches/${benchId}/delivery/sittings/current`, {
    method: "DELETE",
  });
}

export function approveDelivery(
  projectId: string,
  benchId: number,
  reason?: string,
): Promise<DeliveryOutboxControl> {
  return request(`/projects/${projectId}/benches/${benchId}/delivery/approve`, {
    method: "POST",
    body: JSON.stringify(reason === undefined ? {} : { reason }),
  });
}

/**
 * The blocking classes a 409 CROSSCHECK_BLOCKED names (SB-FR-029), when the
 * error is one; undefined for any other error.
 */
export function crossCheckBlockedClassesOf(err: unknown): string[] | undefined {
  if (!(err instanceof ApiError) || err.code !== "CROSSCHECK_BLOCKED") return undefined;
  const classes = (err.details as { classes?: unknown } | undefined)?.classes;
  return Array.isArray(classes) ? classes.filter((c): c is string => typeof c === "string") : [];
}

/** The named read error of a delivery record, when an error carries one. */
export function deliveryReadErrorOf(err: unknown): DeliveryReadError | undefined {
  if (!(err instanceof ApiError)) return undefined;
  return isDeliveryReadError(err.details) ? err.details : undefined;
}

// TestBench
//
// The plan endpoint returns the server-computed staleness view: the source plan,
// this bench's recorded results (or null), and the `stale` flag derived from a
// canonical-hash comparison server-side, so a whitespace/format-only source edit
// never flips `stale` (FR-016, NFR-003). The client renders these as-is; no
// staleness or classification logic lives in the UI.
// The discriminated reason the results sidecar recovered (fail-open), mirrored
// from the server's `ResultsRecoveryReason` (server/lib/testbench-store.ts, #896).
// `null`/absent and "missing" are the silent clean-slate cases (a fresh bench with
// no sidecar); the other reasons surface a dismissible recovery prompt (#897).
export type ResultsRecoveryReason =
  "missing" | "corrupt-json" | "future-version" | "version-migration-required" | "schema-invalid";

export interface TestbenchPlanResponse {
  plan: TestCasesPlan;
  results: BenchResults | null;
  stale: boolean;
  // The recorded case ids whose result is current for this plan (#1407): every
  // recorded id when `stale` is false, else only those whose case body has not
  // changed since they were judged (#1696: a case restored from retirement
  // with a result judged against an older body is not current, whatever the
  // file's hash). Filtered with the plan by `gateIds`. Optional so an older
  // server still parses.
  currentCaseIds?: string[];
  // The live case ids that keep the results stale until they are marked again,
  // and whether a confirmed reconcile has something to do. Both are present only
  // when `stale` is true, and absent from an older server. `staleCaseIds` is
  // filtered with the plan by `gateIds`.
  staleCaseIds?: string[];
  reconcilable?: boolean;
  planHash: string;
  // sha256 over the raw test-cases.json bytes the server read (#1167). Echoed
  // back as the `If-Match` precondition on a lifecycle write, which is how an
  // edit made outside the app between load and write is reported as a conflict
  // instead of being silently overwritten. Optional, matching how `lifecycle`
  // and `recoveryReason` tolerate an older server.
  caseFileFingerprint?: string;
  recovered: boolean;
  // WHY the sidecar recovered, when it did (#896/#897). Mirrors the server's
  // optional `recoveryReason`; null on a clean read and absent from an older
  // server. The UI treats absent / null / "missing" as silent.
  recoveryReason?: ResultsRecoveryReason | null;
  // The repo-relative migration-guide path, present only for a prior-major
  // recovery (recoveryReason "version-migration-required", NFR-005). Mirrors the
  // server's optional `migrationGuide`; null for every other reason and on a clean
  // read, absent from an older server.
  migrationGuide?: string | null;
  // Present only when the plan was fetched with a ?gateIds= subset filter (#726,
  // VG-FR-008): the gate ids the plan was narrowed to. Absent on a full-plan fetch.
  filteredToGateIds?: string[];
  // The focused spec's read-only lifecycle state, read from THIS bench's own
  // workspace (#1162, SATCA-FR-018), so the panel can say the spec it is showing
  // has been archived. Optional: an older server omits it entirely, the same way
  // `recoveryReason` is handled, and the panel treats absent as live.
  lifecycle?: SpecLifecycleState;
}

// The evaluated state of one verify gate (#726, VG-FR-012). Mirrors the server's
// `GateStateResponse` projection from the pure evaluator: the gate's id plus its
// computed status, the unresolved gating case ids, and the covering slice unit
// ids those cases trace to (the gate's `covers`). For a passed gate both id
// arrays are empty; per VG-NFR-007 the server never reports a stale/unverified gate
// as passed. `no_gating_cases` is the structural state for a gate whose narrowed
// gating set is empty (e.g. all L3/L4, none e2e_flow): kept in sync with the
// server's `GateStatus` union in `server/lib/gate-evaluator.ts` (#912).
export type GateStatus = "passed" | "failed" | "pending" | "stale" | "no_gating_cases";

// Why a `no_gating_cases` gate's set is empty (#1164, SATCA-FR-011): the level/type
// policy narrowed every declared case away, the case lifecycle blocks retired them
// away, or both. Kept in sync with the server's `GateEmptyReason` union in
// `server/lib/gate-evaluator.ts`.
export type GateEmptyReason = "policy" | "lifecycle" | "mixed";

export interface GateState {
  gateId: string;
  status: GateStatus;
  unresolvedCaseIds: string[];
  // The full narrowed gating set (L1/L2 + e2e_flow) the gate evaluates over; its
  // length is the "N gating cases" count shown on the overview card (#914).
  // Non-empty even for a passed gate, so the count always traces to the same set
  // the server gates on.
  gatingCaseIds: string[];
  coveringUnitIds: string[];
  // Set only when `status` is `no_gating_cases`, naming what emptied the set
  // (#1164). Null on every other status, and null when the gate declared no cases
  // at all. Optional so a response from a server that predates #1164 still parses.
  emptyReason?: GateEmptyReason | null;
  // The declared gating case ids the case lifecycle removed from the effective
  // set (#1176, SATCA-FR-008/FR-011): the cases whose retirement is why the gate
  // reads the way it does. Present on every status, including `passed`, since a
  // gate can pass precisely because a case was retired. Optional so a response
  // from a server that predates #1176 still parses; absent is read as none.
  lifecycleExcludedCaseIds?: string[];
  // The gate's milestone (phase) label, rendered as the card title with the gate
  // id as a mono sub-label (#914). Null/absent when the unit carries none
  // (e.g. a synthetic merged/split gate); the card then titles by the gate id.
  milestone?: string | null;
  // Upstream verify-gate ids this gate's phase depends on that are NOT yet signed
  // off (#914, VG-FR-001). Empty when nothing upstream blocks it; an id clears
  // from the list once its upstream gate is signed off.
  blockedBy: string[];
  // Whether the gate's batch is signed off, derived from the gate's tracker-issue
  // state on the server (#833). True only when a `passed` gate's tracker
  // issue is closed; a non-passed gate (or one with no active integration / no
  // tracker ref) is `false` by definition.
  signedOff: boolean;
  // The open issues that block the gate's tracker issue, a fix issue most of all
  // (#2076, VG-FR-010). While there is one, the server refuses the sign-off. In a
  // list of gates it is empty on a gate that is not `passed`, because the server
  // reads the tracker only for a passed gate and for the gate that a request names.
  openBlockers: string[];
}

// The list endpoint returns one GateState per verify unit; the single endpoint
// returns one GateState (or 404 for an unknown gate id). Both reuse the same
// projection shape, so GateStateResponse is an alias kept for symmetry with the
// server's named type and the issue's requested vocabulary (#726).
export type GateStateResponse = GateState;

// The reconcile endpoint classifies cases (added/unchanged/changed/removed) and
// reports whether the reconciled, orphan-not-delete results were persisted
// (`applied` is false for a preview). Orphan purge requires confirm + purgeOrphans.
export interface ReconcileResponse {
  classification: ReconcileClassification;
  applied: boolean;
}

// Fetch the bench's plan + results. With `gateIds` the server narrows the plan's
// cases to the union of those gates' declared gating sets (the ?gateIds= subset
// filter, #726 VG-FR-008) and stamps `filteredToGateIds` on the response; without
// it the full-plan shape is returned unchanged. An empty `gateIds` array still
// sends the param (narrowing to no cases), so callers that want the full plan
// must omit the argument entirely.
export function fetchTestbenchPlan(
  projectId: string,
  benchId: number,
  gateIds?: string[],
): Promise<TestbenchPlanResponse> {
  const query = gateIds !== undefined ? `?gateIds=${encodeURIComponent(gateIds.join(","))}` : "";
  return request(`/projects/${projectId}/benches/${benchId}/testbench/plan${query}`);
}

// One candidate replacement case (#1169): enough to render a picker row, plus the
// lifecycle block the shared resolver walks. Deliberately not a whole `Case`: the
// picker never reads steps or observations, and a candidate list is not a plan.
export interface ReplacementCandidateCase {
  id: string;
  title: string;
  area: string;
  level: number;
  lifecycle?: CaseLifecycle;
}

// One loaded plan in the closure, in the shape the resolver's `ResolverPlan`
// takes, so the picker can feed the map straight in without re-mapping.
export interface ReplacementCandidatePlan {
  specSlug: string;
  cases: ReplacementCandidateCase[];
}

// One selectable specification in the picker's first stage.
export interface ReplacementCandidateSpec {
  slug: string;
  caseCount: number;
  archived: boolean;
}

// GET /testbench/replacement-candidates (#1169, SATCA-FR-028/FR-029). Everything
// the picker needs to list candidates AND to resolve a chosen pointer with the
// same shared resolver the gate uses: the requested spec's cases, every spec its
// pointers transitively reach, and the archived-spec records for all of them.
// `specLifecycles` carries ONLY archived specs, because absence is the live state.
export interface ReplacementCandidatesResponse {
  // The bench's focused spec: the spec the case being superseded lives in, and
  // the slug a bare (unqualified) pointer is relative to.
  originSlug: string;
  // The spec whose cases `plans[slug]` lists (the `?slug=` echo).
  slug: string;
  specs: ReplacementCandidateSpec[];
  plans: Record<string, ReplacementCandidatePlan>;
  specLifecycles: Record<string, { archived: true; reason?: string; supersededBy?: string }>;
}

export function fetchReplacementCandidates(
  projectId: string,
  benchId: number,
  slug?: string,
): Promise<ReplacementCandidatesResponse> {
  const query = slug !== undefined ? `?slug=${encodeURIComponent(slug)}` : "";
  return request(
    `/projects/${projectId}/benches/${benchId}/testbench/replacement-candidates${query}`,
  );
}

// A spec folder whose work-units.json EXISTS but failed contract validation, so
// it was skipped by the aggregate gates load (#874). Carries the slug plus its
// human-readable validation errors so the overview can warn the operator by name
// instead of showing a bare "no verify gates yet". Named distinctly from the
// specs-picker `InvalidSpec` (which also carries a `path`), since a gate diagnostic
// has no file path to surface.
export interface InvalidGateSpec {
  slug: string;
  errors: string[];
}

// The GET /gates payload (#874): the effective gate list plus any specs whose
// work-units.json was present-but-invalid (skipped, not aborting the load). Both
// arrays empty is a genuinely-empty project (the normal empty state); a non-empty
// `invalidSpecs` is a misconfiguration the operator must see.
export interface GatesResponse {
  gates: GateState[];
  invalidSpecs: InvalidGateSpec[];
}

// Gate state (#726, VG-FR-012; #874). `fetchGates` returns the gate list plus any
// present-but-invalid skipped specs (`invalidSpecs`); `fetchGate` returns one gate
// (or rejects with a 404 ApiError for an unknown gate id).
//
// An optional `slug` scopes the list to a single focused spec's gates (issue
// #952), matching how the Cases tab scopes to the bench's focused spec; omitted,
// the endpoint returns every spec's gates project-wide (backward compatible).
export function fetchGates(projectId: string, slug?: string): Promise<GatesResponse> {
  const query = slug === undefined ? "" : `?slug=${encodeURIComponent(slug)}`;
  return request(`/projects/${projectId}/gates${query}`);
}

export function fetchGate(projectId: string, gateId: string): Promise<GateState> {
  return request(`/projects/${projectId}/gates/${encodeURIComponent(gateId)}`);
}

// One part of a split: a short label plus the source gate's covers WU- ids
// assigned to that part (#728, VG-FR-002). The part's gating set is computed
// server-side from the WU- -> test_case_ids map.
export interface GateSplitPart {
  label: string;
  coversWorkUnitIds: string[];
}

// Operator merge (#728, VG-FR-002, AC1). Records a merge of two or more gates and
// returns the recomputed effective gate list (the combined gate replaces its
// sources). A 409 ApiError means an involved gate is signed off (passed); a 400
// means an unknown gate id or a cross-spec merge.
export function mergeGates(projectId: string, gateIds: string[]): Promise<GateState[]> {
  return request(`/projects/${projectId}/gates/merge`, {
    method: "POST",
    body: JSON.stringify({ gateIds }),
  });
}

// Operator split (#728, VG-FR-002, AC2). Records a split of one gate into parts and
// returns the recomputed effective gate list. A 409 ApiError means the gate is
// signed off (passed); a 400 means an unknown gate id or a non-partitioning
// assignment (loss or overlap of the source's covers).
export function splitGate(
  projectId: string,
  gateId: string,
  parts: GateSplitPart[],
): Promise<GateState[]> {
  return request(`/projects/${projectId}/gates/split`, {
    method: "POST",
    body: JSON.stringify({ gateId, parts }),
  });
}

// Reset all operator regroupings (#728). The effective gates revert to the
// externally-authored work-units.json gates.
export function resetGateOverrides(projectId: string): Promise<void> {
  return requestVoid(`/projects/${projectId}/gates/overrides`, { method: "DELETE" });
}

// Sign off a passed batch (#833, VG-FR-007/VG-FR-008). Closes the gate's tracker issue
// via the active integration plugin and returns the updated GateState with
// `signedOff: true`. A 409 means the gate is not passed (fail-closed) or has no
// tracker issue / no active integration; a 422 means the active plugin lacks the
// capability. The caller surfaces the error message.
export function signOffGate(projectId: string, gateId: string): Promise<GateState> {
  return request(`/projects/${projectId}/gates/${encodeURIComponent(gateId)}/sign-off`, {
    method: "POST",
  });
}

// Reopen a signed-off batch (#833, VG-US-005). Reopens the gate's tracker issue and
// returns the updated GateState with `signedOff: false`. A 409 means the gate has
// no tracker issue / no active integration.
export function reopenGate(projectId: string, gateId: string): Promise<GateState> {
  return request(`/projects/${projectId}/gates/${encodeURIComponent(gateId)}/sign-off`, {
    method: "DELETE",
  });
}

// File a fix issue for a failed gating case and wire it to block the gate (#735,
// VG-FR-009/VG-FR-010, VG-US-006). Returns the FixIssueRecord for BOTH a 201 complete and
// a 207 link_pending outcome: `request` resolves any 2xx (Response.ok spans
// 200-299) and the server sends the same record body for both, so callers branch
// on `record.linkStatus`, NEVER on a thrown error. Only a real failure rejects
// with an ApiError: 422 (empty notes or the plugin lacks the capability), 409 (no
// tracker ref / no active integration), 400 (path-escaping evidence). The optional
// `existingFixRef` on the body drives the link-only retry (VG-NFR-003): the filer
// then runs only the outstanding block-link step against the already-created ref,
// never a duplicate create.
export function fileFixIssue(
  projectId: string,
  gateId: string,
  body: FileFixIssueRequest,
): Promise<FixIssueRecord> {
  return request(`/projects/${projectId}/gates/${encodeURIComponent(gateId)}/fix-issues`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

// PUT /testbench/focus: re-point an active TestBench to a different focused spec
// (#472, FR-024). The re-point is explicit: the server preserves the prior spec's
// results untouched and re-evaluates staleness on the next plan load. Returns the
// updated Bench (with the new focusedSpecPath).
export function setTestbenchFocus(
  projectId: string,
  benchId: number,
  focusedSpecPath: string,
): Promise<Bench> {
  return request(`/projects/${projectId}/benches/${benchId}/testbench/focus`, {
    method: "PUT",
    body: JSON.stringify({ focusedSpecPath }),
  });
}

export function reconcileTestbench(
  projectId: string,
  benchId: number,
  opts: { confirm?: boolean; purgeOrphans?: boolean } = {},
): Promise<ReconcileResponse> {
  const body: { confirm?: boolean; purgeOrphans?: boolean } = {};
  if (opts.confirm !== undefined) body.confirm = opts.confirm;
  if (opts.purgeOrphans !== undefined) body.purgeOrphans = opts.purgeOrphans;
  return request(`/projects/${projectId}/benches/${benchId}/testbench/reconcile`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

// Issues: paginated through the active integration plugin (IP-WU-016).
export function fetchIssuesPage(
  projectId: string,
  opts: {
    cursor?: string | null;
    pageSize?: number;
    labels?: string;
    search?: string;
    sortBy?: string;
    sortDir?: "asc" | "desc";
    // One-shot force-refresh (#654): bypass the server's warm snapshot and pull
    // current data. Set by the cut-list refresh control, not normal loads.
    refresh?: boolean;
  },
): Promise<PaginatedIssues> {
  const params = new URLSearchParams();
  if (opts.cursor) params.set("cursor", opts.cursor);
  if (opts.pageSize) params.set("pageSize", String(opts.pageSize));
  if (opts.labels) params.set("labels", opts.labels);
  if (opts.search) params.set("search", opts.search);
  if (opts.sortBy) {
    params.set("sortBy", opts.sortBy);
    if (opts.sortDir) params.set("sortDir", opts.sortDir);
  }
  if (opts.refresh) params.set("refresh", "true");
  const qs = params.toString();
  return request(`/projects/${projectId}/issues${qs ? `?${qs}` : ""}`);
}

/**
 * Fetch the active integration plugin's declared cut-list sort fields
 * (CLI-FR-009). An empty array means the plugin omits `getSortFields`, so the
 * host renders no sort picker (CLI-FR-011).
 */
export function fetchSortFields(projectId: string): Promise<SortField[]> {
  return request(`/projects/${projectId}/issues/sort-fields`);
}

export function fetchIssue(projectId: string, externalId: string): Promise<NormalizedIssue> {
  return request(`/projects/${projectId}/issues/${encodeURIComponent(externalId)}`);
}

export function applyTransition(
  projectId: string,
  externalId: string,
  transitionName: string,
): Promise<NormalizedIssue> {
  return request(`/projects/${projectId}/issues/${encodeURIComponent(externalId)}/transitions`, {
    method: "POST",
    body: JSON.stringify({ transitionName }),
  });
}

// Plugin RPC assignment (IP-WU-019). These call into the active integration
// plugin's assignIssue / unassignIssue methods to update the remote tracker.
export function assignIssueToUser(
  projectId: string,
  externalId: string,
  assigneeExternalId: string,
): Promise<void> {
  return requestVoid(`/projects/${projectId}/issues/${encodeURIComponent(externalId)}/assign`, {
    method: "POST",
    body: JSON.stringify({ assigneeExternalId }),
  });
}

export function unassignIssueFromUser(
  projectId: string,
  externalId: string,
  assigneeExternalId: string,
): Promise<void> {
  return requestVoid(`/projects/${projectId}/issues/${encodeURIComponent(externalId)}/assign`, {
    method: "DELETE",
    body: JSON.stringify({ assigneeExternalId }),
  });
}

// Jigs
export function fetchGlobalJigs(): Promise<JigMeta[]> {
  return request("/jigs");
}

export function fetchJigs(projectId: string): Promise<JigMeta[]> {
  return request(`/projects/${projectId}/jigs`);
}

export function fetchJig(projectId: string, jigId: string): Promise<JigDetail> {
  return request(`/projects/${projectId}/jigs/${jigId}`);
}

export function injectJig(
  projectId: string,
  benchId: number,
  jigId: string,
  sessionId?: string,
): Promise<InjectJigResponse> {
  return request(`/projects/${projectId}/benches/${benchId}/inject-jig`, {
    method: "POST",
    body: JSON.stringify({ jigId, ...(sessionId ? { sessionId } : {}) }),
  });
}

export function fetchGlobalJig(jigId: string): Promise<JigDetail> {
  return request(`/jigs/${jigId}`);
}

export function createGlobalJig(body: JigCreateRequest): Promise<JigDetail> {
  return request("/jigs", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function updateGlobalJig(jigId: string, body: JigUpdateRequest): Promise<JigDetail> {
  return request(`/jigs/${jigId}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function deleteGlobalJig(jigId: string): Promise<void> {
  return requestVoid(`/jigs/${jigId}`, { method: "DELETE" });
}

export function createProjectJig(projectId: string, body: JigCreateRequest): Promise<JigDetail> {
  return request(`/projects/${projectId}/jigs`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function updateProjectJig(
  projectId: string,
  jigId: string,
  body: JigUpdateRequest,
): Promise<JigDetail> {
  return request(`/projects/${projectId}/jigs/${jigId}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function deleteProjectJig(projectId: string, jigId: string): Promise<void> {
  return requestVoid(`/projects/${projectId}/jigs/${jigId}`, {
    method: "DELETE",
  });
}

export function isJigReferencedError(err: unknown): err is ApiError & {
  code: "JIG_REFERENCED";
  details: JigDeleteConflictResponse;
} {
  return (
    err instanceof ApiError &&
    err.code === "JIG_REFERENCED" &&
    typeof err.details === "object" &&
    err.details !== null &&
    Array.isArray((err.details as JigDeleteConflictResponse).references)
  );
}

export function previewJig(params: JigPreviewRequest): Promise<JigPreviewResponse> {
  return request("/jigs/preview", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export function fetchProjectDefaultJig(projectId: string): Promise<ProjectDefaultJigResponse> {
  return request(`/projects/${projectId}/jigs/default`);
}

export function updateProjectDefaultJig(
  projectId: string,
  jigId: string | null,
): Promise<{ jigId: string | null }> {
  return request(`/projects/${projectId}/jigs/default`, {
    method: "PUT",
    body: JSON.stringify({ jigId }),
  });
}

export function fetchIssueTypes(projectId: string): Promise<ProjectIssueTypesV2Response> {
  return request(`/projects/${projectId}/issue-types`);
}

export function fetchProjectIssueTypeMappings(
  projectId: string,
): Promise<ProjectIssueTypeMappingsResponse> {
  return request(`/projects/${projectId}/jigs/issue-type-mappings`);
}

export function updateProjectIssueTypeMappings(
  projectId: string,
  mappings: Record<string, string>,
): Promise<ProjectIssueTypeMappingsResponse> {
  return request(`/projects/${projectId}/jigs/issue-type-mappings`, {
    method: "PUT",
    body: JSON.stringify({ mappings }),
  });
}

// Settings
export function fetchSettings(): Promise<SettingsResponse> {
  return request("/settings");
}

export function updateSettings(settings: UserPreferences): Promise<UserPreferences> {
  return request("/settings", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

// System status
export function fetchSystemStatus(): Promise<SystemStatusResponse> {
  return request("/system/status");
}

// The one-time banner of the github.com migration (IP-FR-027).
export function fetchMigrationStatus(): Promise<MigrationStatusResponse> {
  return request("/migration/status");
}

export function dismissMigrationBanner(at: string): Promise<void> {
  return requestVoid("/migration/banner/dismiss", {
    method: "POST",
    body: JSON.stringify({ at }),
  });
}

export function fetchEnvKeys(): Promise<{ keys: string[] }> {
  return request("/settings/env-keys");
}

// Permissions
export function fetchProjectPermissions(projectId: string): Promise<ProjectPermissions> {
  return request(`/projects/${projectId}/permissions`);
}

export function updateProjectPermissions(
  projectId: string,
  permissions: ProjectPermissions,
): Promise<ProjectPermissions> {
  return request(`/projects/${projectId}/permissions`, {
    method: "PUT",
    body: JSON.stringify(permissions),
  });
}

/** Re-exported so the editor and its tests share one shape with the server. */
export type ResyncResult = PermissionsResyncResult;

export function resyncProjectPermissions(projectId: string): Promise<PermissionsResyncResult> {
  return request(`/projects/${projectId}/permissions/resync`, {
    method: "POST",
  });
}

/**
 * What the project's agent actually honours, so the editor can hide the axes it
 * ignores: an agent that declares no rules capability gets no rules editor and
 * no re-sync control (AP-FR-016).
 */
export function fetchAgentPermissionsCapabilities(
  projectId: string,
): Promise<AgentPermissionsCapabilities> {
  return request(`/projects/${projectId}/permissions/capabilities`);
}

// Project settings
export function fetchProjectSettings(projectId: string): Promise<ProjectSettingsResponse> {
  return request(`/projects/${projectId}/settings`);
}

export function updateProjectSettings(
  projectId: string,
  settings: ProjectSettings,
): Promise<ProjectSettings> {
  return request(`/projects/${projectId}/settings`, {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

// Bench behaviour overrides
export interface BenchOverrides {
  enforceIssueDependencies: boolean | null;
}

export function updateProjectBenchOverrides(
  projectId: string,
  patch: Partial<BenchOverrides>,
): Promise<BenchOverrides> {
  return request(`/projects/${projectId}/benches/overrides`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

// Integration plugins
export function fetchProjectIntegration(projectId: string): Promise<ProjectIntegrationState> {
  return request(`/projects/${projectId}/integration`);
}

export function switchProjectIntegration(
  projectId: string,
  plugin: string,
): Promise<ProjectIntegrationState> {
  return request(`/projects/${projectId}/integration/override`, {
    method: "PUT",
    body: JSON.stringify({ plugin }),
  });
}

export function promoteProjectIntegration(projectId: string): Promise<ProjectIntegrationState> {
  return request(`/projects/${projectId}/integration/promote`, {
    method: "POST",
  });
}

export function testIntegrationConnection(
  projectId: string,
  config: Record<string, unknown>,
): Promise<IntegrationTestResult> {
  return request(`/projects/${projectId}/integration/test`, {
    method: "POST",
    body: JSON.stringify({ config }),
  });
}

export function saveIntegrationConfig(
  projectId: string,
  update: IntegrationConfigUpdate,
): Promise<ProjectIntegrationState> {
  return request(`/projects/${projectId}/integration/config`, {
    method: "PUT",
    body: JSON.stringify(update),
  });
}

export function fetchIntegrationFields(projectId: string): Promise<IntegrationFields> {
  return request(`/projects/${projectId}/integration/fields`);
}

export function saveIntegrationFields(
  projectId: string,
  update: IntegrationFieldsUpdate,
): Promise<IntegrationFields> {
  return request(`/projects/${projectId}/integration/fields`, {
    method: "PUT",
    body: JSON.stringify(update),
  });
}

export interface DerivedGithubSourcesPreview {
  repos: string[];
  projects: Array<{ externalId: string; label: string }>;
  alertsRequested: Array<"code-scanning" | "secret-scanning" | "dependabot">;
}

/**
 * The sources that Roubo derives for a project. `repo` is the Repository field
 * of the Configure dialog as the user has it, which may not be saved yet
 * (#1878). With no `repo`, the sources are those of the saved repository.
 */
export function fetchDerivedGithubSources(
  projectId: string,
  repo?: string,
): Promise<DerivedGithubSourcesPreview> {
  const query = repo === undefined ? "" : `?repo=${encodeURIComponent(repo)}`;
  return request(`/projects/${projectId}/integration/derived-sources${query}`);
}

// Declarative source picker (IP-FR-019). The host proxies the active plugin's
// `listSourceCandidates`; the response shape (`multi-list` /
// `categorized-multi-list`) drives which picker the client renders.
export function fetchSourceCandidates(projectId: string): Promise<SourceCandidatesResponse> {
  return request(`/projects/${projectId}/integration/sources`);
}

export function fetchStatusCategories(projectId: string): Promise<StatusCategoriesResponse> {
  return request(`/projects/${projectId}/integration/status-categories`);
}

export function saveIntegrationSources(
  projectId: string,
  sources: SourceSelection,
): Promise<ProjectIntegrationState> {
  return request(`/projects/${projectId}/integration/sources`, {
    method: "PUT",
    body: JSON.stringify({ sources }),
  });
}

export function fetchFilterFacets(projectId: string): Promise<FilterFacet[]> {
  return request(`/projects/${projectId}/integration/filter-facets`);
}

export function fetchFacetOptions(
  projectId: string,
  facetId: string,
  search?: string,
): Promise<FilterFacetOption[]> {
  const params = new URLSearchParams({ facetId });
  if (search && search.length > 0) params.set("search", search);
  return request(`/projects/${projectId}/integration/facet-options?${params.toString()}`);
}

// Scoped, paginated source search (JSS-WU-002). `scope` carries the parent
// selection (e.g. the Jira project keys a board/filter/epic search is confined
// to); `cursor` is the opaque token from the previous page's `nextCursor`.
export function fetchSourceOptions(
  projectId: string,
  opts: {
    category: "project" | "board" | "filter" | "epic";
    scope?: { project?: string[] };
    search?: string;
    cursor?: string | null;
  },
): Promise<SourceOptionsResult> {
  const params = new URLSearchParams({ category: opts.category });
  if (opts.scope !== undefined) params.set("scope", JSON.stringify(opts.scope));
  if (opts.search && opts.search.length > 0) params.set("search", opts.search);
  if (opts.cursor) params.set("cursor", opts.cursor);
  return request(`/projects/${projectId}/integration/source-options?${params.toString()}`);
}

// Global plugin integration (Plugins settings page)
export function fetchGlobalPluginIntegration(
  pluginId: string,
): Promise<GlobalPluginIntegrationState> {
  return request(`/plugins/${pluginId}/integration`);
}

export function testGlobalPluginIntegration(
  pluginId: string,
  config: Record<string, unknown>,
): Promise<IntegrationTestResult> {
  return request(`/plugins/${pluginId}/integration/test`, {
    method: "POST",
    body: JSON.stringify({ config }),
  });
}

export function saveGlobalPluginIntegration(
  pluginId: string,
  update: Omit<IntegrationConfigUpdate, "sources">,
): Promise<GlobalPluginIntegrationState> {
  return request(`/plugins/${pluginId}/integration/config`, {
    method: "PUT",
    body: JSON.stringify(update),
  });
}

// App-level agent configuration (Settings > AI Agents, #510)
export function fetchAgentPlugins(): Promise<AgentPluginsResponse> {
  return request("/agents");
}

export function fetchAgentConfig(pluginId: string): Promise<AgentConfigResponse> {
  return request(`/agents/${pluginId}/config`);
}

export function saveAgentConfig(
  pluginId: string,
  config: Record<string, unknown>,
): Promise<AgentConfigResponse> {
  return request(`/agents/${pluginId}/config`, {
    method: "PUT",
    body: JSON.stringify({ config }),
  });
}

// Project-level agent overrides (Project settings > Agent overrides, #1044)
export function fetchProjectAgents(projectId: string): Promise<ProjectAgentsResponse> {
  return request(`/projects/${projectId}/agents`);
}

/**
 * Saves the fields this project overrides for one agent plugin. `config` is the
 * override SUBSET, not a whole config: a key present overrides that field, an
 * absent key inherits the app default, and `{}` clears every override.
 */
export function saveProjectAgentOverride(
  projectId: string,
  pluginId: string,
  config: Record<string, unknown>,
): Promise<ProjectAgentConfigResponse> {
  return request(`/projects/${projectId}/agents/${pluginId}/config`, {
    method: "PUT",
    body: JSON.stringify({ config }),
  });
}

export async function fetchInstalledPlugins(): Promise<InstalledPluginSummary[]> {
  // GET /api/plugins returns { hostApiVersion, plugins: PluginRecord[] }, with
  // the plugins of every kind. The Switch integration dialog only needs the
  // serializable summary shape, so we adapt here rather than threading
  // PluginRecord through the UI. The dialog filters by `kind`.
  const body = await request<{ hostApiVersion: string; plugins: PluginRecord[] }>("/plugins");
  return body.plugins.flatMap((r) => {
    if (!r.manifest) return [];
    return [
      {
        id: r.id,
        name: r.manifest.name,
        kind: r.manifest.kind,
        status: r.status,
        ...(r.lastError ? { lastError: r.lastError.message } : {}),
        ...(r.isolationNotices?.length ? { isolationNotices: r.isolationNotices } : {}),
      },
    ];
  });
}

// github-com plugin sign-in uses GitHub's OAuth device flow. Starting a flow
// returns the code the user enters at `verificationUri`; the device code stays
// on the server, which the renderer polls by `flowId` every `interval` seconds.
export interface GithubDeviceFlow {
  flowId: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type GithubDeviceFlowPoll =
  | { status: "pending"; interval: number }
  | { status: "expired" }
  | { status: "denied" }
  | { status: "complete"; username: string };

export function startGithubDeviceFlow(): Promise<GithubDeviceFlow> {
  return request("/plugins/github-com/oauth/device", { method: "POST" });
}

export function pollGithubDeviceFlow(flowId: string): Promise<GithubDeviceFlowPoll> {
  return request("/plugins/github-com/oauth/device/poll", {
    method: "POST",
    body: JSON.stringify({ flowId }),
  });
}

// Clears the persisted github-com OAuth token. The server-side handler is
// idempotent, so calling it for an already-disconnected plugin still resolves.
export function disconnectGithubPluginOauth(): Promise<{ ok: true }> {
  return request("/plugins/github-com/oauth/disconnect", { method: "POST" });
}

// Plugins
export interface PluginsListResponse {
  hostApiVersion: string;
  plugins: PluginRecord[];
}

export function fetchPlugins(): Promise<PluginsListResponse> {
  return request("/plugins");
}

export function enablePlugin(pluginId: string): Promise<void> {
  return requestVoid(`/plugins/${encodeURIComponent(pluginId)}/enable`, { method: "POST" });
}

export function disablePlugin(pluginId: string): Promise<void> {
  return requestVoid(`/plugins/${encodeURIComponent(pluginId)}/disable`, { method: "POST" });
}

export function restartPlugin(pluginId: string): Promise<void> {
  return requestVoid(`/plugins/${encodeURIComponent(pluginId)}/restart`, { method: "POST" });
}

export function uninstallPlugin(pluginId: string): Promise<void> {
  return requestVoid(`/plugins/${encodeURIComponent(pluginId)}`, { method: "DELETE" });
}

// #758: copy a bundled plugin into the shared ~/.roubo/plugins/<id>/
// location, supersede the bundled entry, and start the user copy. Returns the
// new (source: "user") record.
export function reinstallPluginShared(pluginId: string): Promise<PluginRecord> {
  return request(`/plugins/${encodeURIComponent(pluginId)}/reinstall-shared`, {
    method: "POST",
  });
}

export function fetchConnectionStatus(pluginId: string): Promise<ConnectionStatus> {
  return request(`/plugins/${encodeURIComponent(pluginId)}/connection-status`);
}

// Permission consent (#656, CP-FR-011 / CP-FR-012)
export interface PluginConsentStatus {
  declared: PluginPermissions;
  firstParty: boolean;
  consentedAt?: string;
}

export function fetchPluginConsent(pluginId: string): Promise<PluginConsentStatus> {
  return request(`/plugins/${encodeURIComponent(pluginId)}/consent`);
}

export function grantPluginConsent(
  pluginId: string,
  acknowledgedCategories: string[],
): Promise<ConsentRecord> {
  return request(`/plugins/${encodeURIComponent(pluginId)}/consent`, {
    method: "POST",
    body: JSON.stringify({ acknowledgedCategories }),
  });
}

export function fetchPluginLogs(
  pluginId: string,
  file: "current" | "previous" = "current",
  lines?: number,
): Promise<{ lines: LogLine[] }> {
  const params = new URLSearchParams({ file });
  if (lines !== undefined) params.set("lines", String(lines));
  return request(`/plugins/${encodeURIComponent(pluginId)}/logs?${params.toString()}`);
}

// Plugin install (IP-WU-011): two-stage flow.
//   1) previewInstallPlugin clones/copies into staging and returns the manifest preview.
//   2) confirmInstallPlugin moves staging → ~/.roubo/plugins/<id>/ and enables it.
//      cancelInstallPlugin removes the staging directory cleanly.
export function previewInstallPlugin(body: {
  source: "git" | "local";
  value: string;
}): Promise<InstallPreview> {
  return request("/plugins/install", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function confirmInstallPlugin(stagingToken: string): Promise<{ plugin: PluginRecord }> {
  return request(`/plugins/install/${encodeURIComponent(stagingToken)}/confirm`, {
    method: "POST",
  });
}

export function cancelInstallPlugin(stagingToken: string): Promise<void> {
  return requestVoid(`/plugins/install/${encodeURIComponent(stagingToken)}/cancel`, {
    method: "POST",
  });
}

export type { InstallPreview, InstallSource };

// Marketplace catalog (CP-FR-020 / CP-US-010, #688). The catalog is
// first-party curated; install/update reuse the existing two-stage plugin
// install flow (they return a staging token, then confirmInstallPlugin /
// cancelInstallPlugin drive the commit step through the consent UI).
/**
 * The merged multi-source catalog: first-party plus every registered source
 * (#962). `sourceId` scopes the listings to a single source (the Browse
 * screen's source filter chips); the response's `sources` array always describes
 * every source regardless, so the chip row stays complete while filtered.
 */
export function fetchMarketplaceCatalog(params?: {
  q?: string;
  kind?: MarketplaceKind;
  sourceId?: string;
}): Promise<MarketplaceCatalogResponse> {
  const search = new URLSearchParams();
  if (params?.q) search.set("q", params.q);
  if (params?.kind) search.set("kind", params.kind);
  if (params?.sourceId) search.set("sourceId", params.sourceId);
  const qs = search.toString();
  return request(`/marketplace/plugins${qs ? `?${qs}` : ""}`);
}

/**
 * Stage an install. `sourceId` names which marketplace source to install from
 * (CPHMTP-FR-005, #582); omit it for the ordinary single-source case.
 *
 * When an id is served by several sources and none is named, the server refuses
 * with 409 `ambiguous-source` rather than picking one. `request` preserves the full
 * error body on `ApiError.details`, so the refusal's `sourceIds` reach the caller
 * and it can offer one explicit install-from choice per source.
 */
export function installFromMarketplace(id: string, sourceId?: string): Promise<InstallPreview> {
  return request(`/marketplace/plugins/${encodeURIComponent(id)}/install`, {
    method: "POST",
    body: JSON.stringify(sourceId !== undefined ? { sourceId } : {}),
  });
}

/** Stage an update. `sourceId` carries the same pick-a-source meaning as install. */
export function updateFromMarketplace(id: string, sourceId?: string): Promise<InstallPreview> {
  return request(`/marketplace/plugins/${encodeURIComponent(id)}/update`, {
    method: "POST",
    body: JSON.stringify(sourceId !== undefined ? { sourceId } : {}),
  });
}

// Third-party marketplace source registry (CPHMTP-FR-001, #976). The
// server synthesises the built-in first-party row into the list, so the client
// renders whatever GET returns rather than merging the built-in in itself; the
// row is recognised by its reserved FIRST_PARTY_SOURCE_ID.
/** Every registered source: the built-in first-party row first, then third-party rows. */
export function fetchMarketplaceSources(): Promise<{ sources: MarketplaceSourceSummary[] }> {
  return request("/marketplace/sources");
}

/**
 * Register a third-party marketplace source (CPHMTP-FR-002 / CPHMTP-NFR-003,
 * #975). The consent dialog is the only caller: this POST is what turns an
 * acknowledged candidate URL into a persisted source row, and that row IS the
 * consent record (url + unsigned + registeredAt).
 *
 * The endpoint is a PURE WRITE: the server validates the URL shape and persists
 * the row plus the optional keyring credential, and makes NO network call to the
 * candidate URL. Nothing reaches the URL until a later catalog fetch, so consent
 * always precedes the first request (CPHMTP-NFR-003).
 *
 * `allowHttp` is the per-source "allow http (intranet)" opt-in (Spike 551,
 * #956). https is always allowed; a plain-http URL is registrable only when
 * this is explicitly true, and the server answers 400 `invalid-url` otherwise, so
 * http is never permitted silently.
 *
 * Failure shapes reach the caller as `ApiError`: 400 `invalid-url` (malformed
 * URL, a non-http(s) scheme, plain http without the opt-in, or the reserved
 * first-party URL) and 409 for an already-registered URL (no second row is
 * created; a supplied credential replaces the stored one).
 */
export function registerMarketplaceSource(body: {
  url: string;
  credential?: string;
  allowHttp?: boolean;
}): Promise<MarketplaceSourceSummary> {
  return request("/marketplace/sources", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Remove a registered source. The built-in first-party source is refused with 403. */
export function removeMarketplaceSource(id: string): Promise<void> {
  return requestVoid(`/marketplace/sources/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export type {
  MarketplaceCatalogResponse,
  MarketplaceListing,
  MarketplaceKind,
  MarketplaceSourceSummary,
};

// TestBench spec discovery + manual-path validation (#467). These mirror the
// server-side shapes in server/lib/testbench-spec-discovery.ts; the client cannot
// import from the server package, so the response types are restated here.

// Per-status case tally for one spec (#936), mirrored from the server's
// `SpecStatusCounts` (server/lib/testbench-spec-discovery.ts). Non-negative
// integers keyed by the five CaseStatus values; the tally covers the spec's LIVE
// cases only (#1217) and sums to the spec's caseCount, which counts the same live
// cases. The client cannot import from the server package, so the shape is
// restated here.
export interface SpecStatusCounts {
  not_started: number;
  in_progress: number;
  passed: number;
  failed: number;
  blocked: number;
}

// The read-only, per-spec verification state discovery computes (#936), mirrored
// from the server's `SpecVerification`. It carries classification inputs, not
// presentation strings: the picker keys its partition on `classification` and
// derives each row's pass-state summary from these fields client-side.
//   - classification: "all-passed" iff a readable, schema-valid, hash-matching
//     results sidecar is present AND every LIVE current-plan case is effectively
//     passed; everything else (including aggregationError) is "needs-attention". A
//     spec with no live cases left is needs-attention, never vacuously all-passed.
//   - statusCounts: effective-status tally over the current plan's live cases
//     (sums to caseCount).
//   - resultsPresent: a sidecar exists on disk (the loader did not report "missing").
//   - resultsValid: the sidecar parsed and passed schema validation.
//   - planHashMatch: the sidecar's recorded planHash matches the current plan hash.
//   - recoveryReason: why the loader fell open (null on a clean read).
//   - aggregationError: true when the per-spec aggregation degraded fail-open.
export interface SpecVerification {
  classification: "needs-attention" | "all-passed";
  statusCounts: SpecStatusCounts;
  resultsPresent: boolean;
  resultsValid: boolean;
  planHashMatch: boolean;
  recoveryReason: string | null;
  aggregationError: boolean;
}

// The read-only, per-spec lifecycle state discovery computes (#1157/#1162),
// mirrored from the server's `SpecLifecycleState`. Flattened from the spec's
// manifest lifecycle record, so the client never distinguishes "no record" from
// "unreadable record" by probing for an absent object:
//   - archived: true only when a VALID archived record was read. An absent
//     manifest, an absent subtree, an unparseable manifest, and a malformed
//     record all read false, so a spec is never hidden by accident.
//   - reason: the recorded justification, null when unrecorded.
//   - supersededBy: the slug of the spec that replaced this one, null when it
//     was merely archived. "Superseded" is DERIVED (archived with a
//     supersededBy), not a separately persisted state.
//   - recordError: why a PRESENT lifecycle record could not be read; null on a
//     clean read and on a spec with no record at all.
export interface SpecLifecycleState {
  archived: boolean;
  reason: string | null;
  supersededBy: string | null;
  recordError: string | null;
}

// One discovered, contract-valid spec: the slug naming its
// `.specifications/<slug>/` folder, the absolute path to its test-cases.json, the
// number of LIVE cases in it (retired and superseded cases are excluded, #1217),
// its read-only per-spec verification state (#936), and its read-only lifecycle
// state (#1157).
export interface DiscoveredSpec {
  slug: string;
  path: string;
  caseCount: number;
  verification: SpecVerification;
  lifecycle: SpecLifecycleState;
}

// A spec folder whose test-cases.json exists but failed to parse/validate, with
// its human-readable errors. Surfaced so the picker can explain a schema mismatch
// instead of falsely reporting "No specs found".
export interface InvalidSpec {
  slug: string;
  path: string;
  errors: string[];
}

// Result of validating a manual path: on success the resolved slug + live case
// count (#1217), on failure a flat list of human-readable error messages.
export type ManualPathValidation =
  { ok: true; slug: string; caseCount: number } | { ok: false; errors: string[] };

// GET /testbench/specs: enumerate specs under the project repo. Returns the
// usable `specs` plus any present-but-invalid spec files (`invalid`) with their
// validation errors, so the UI can tell a schema mismatch apart from an empty repo.
export function fetchSpecs(
  projectId: string,
): Promise<{ specs: DiscoveredSpec[]; invalid: InvalidSpec[] }> {
  return request(`/projects/${projectId}/testbench/specs`);
}

// GET /specbench/specs/:slug/summary: the units and gates of a spec's
// work-units.json, which the Set up Spec Bench dialog shows (SB-FR-001).
export function fetchSpecBenchSpecSummary(
  projectId: string,
  slug: string,
): Promise<SpecBenchSpecSummary> {
  return request(`/projects/${projectId}/specbench/specs/${encodeURIComponent(slug)}/summary`);
}

// POST /testbench/specs/validate: validate a single user-supplied path (the FR-003
// manual escape hatch). The server returns 200 for { ok: true } and 400 for
// { ok: false }; both carry the ManualPathValidation body, so we read the parsed
// JSON in either case rather than letting `request` throw on the 400.
export async function validateSpecPath(
  projectId: string,
  path: string,
): Promise<ManualPathValidation> {
  const res = await fetch(`${BASE}/projects/${projectId}/testbench/specs/validate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
  const body = await res
    .json()
    .catch(() => ({ ok: false, errors: [res.statusText] }) as ManualPathValidation);
  return body as ManualPathValidation;
}

// The lifecycle record Roubo writes into a spec's manifest (#1166), mirroring the
// server's published SpecLifecycleRecordSchema. Absence, not `archived: false`,
// is the live state, so there is no `archived` variant other than `true`.
export interface SpecLifecycleRecordInput {
  archived: true;
  reason?: string;
  supersededBy?: string;
}

// PUT /testbench/specs/:slug/lifecycle: archive or supersede a spec, or reverse
// either by passing `null` (SATCA-FR-020/FR-021). The write is a merge into the
// spec's `.specifications/<slug>/manifest.json` that preserves every key Roubo
// did not author, creating a minimal manifest when the folder has none, and it
// leaves the change uncommitted in the worktree. Returns the spec's freshly read
// lifecycle state.
export function setSpecLifecycle(
  projectId: string,
  slug: string,
  lifecycle: SpecLifecycleRecordInput | null,
): Promise<SpecLifecycleState> {
  return request(`/projects/${projectId}/testbench/specs/${encodeURIComponent(slug)}/lifecycle`, {
    method: "PUT",
    body: JSON.stringify({ lifecycle }),
  });
}

// TestBench notes (#464). Append-only: POST returns the stamped Note (author +
// timestamp + status-at-write captured server-side). A blank or whitespace-only
// body is rejected server-side with 400 (surfaced here as an ApiError).
export function appendNote(
  projectId: string,
  benchId: number,
  caseId: string,
  text: string,
): Promise<Note> {
  return request(
    `/projects/${projectId}/benches/${benchId}/testbench/cases/${encodeURIComponent(caseId)}/notes`,
    {
      method: "POST",
      body: JSON.stringify({ text }),
    },
  );
}

// One step of a state recipe replay, as the stage route reports it. An open-url
// step carries the URL the client opens; the server opens no browser.
export interface StageStepReport {
  index: number;
  kind: string;
  status: "passed" | "failed" | "skipped";
  detail?: string;
  url?: string;
}

// The report of the stage route (SB-FR-025): the recipe it replayed, the
// observation to make, and what became of each step.
export interface StageCaseReport {
  caseId: string;
  unitId: string;
  commit: string;
  observation: { description: string; url?: string; path?: string; selector?: string };
  steps: StageStepReport[];
}

// True when the stage route found no state recipe for the case, so it opened
// cold (404 RECIPE_NOT_FOUND), as against a bench that does not exist.
export function isRecipeNotFound(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 404 && err.code === "RECIPE_NOT_FOUND";
}

// The step report a 422 of the stage route carries, when a step failed.
export function stageFailureReport(err: unknown): StageCaseReport | undefined {
  if (!(err instanceof ApiError) || err.status !== 422) return undefined;
  const details = err.details as Partial<StageCaseReport> | undefined;
  return Array.isArray(details?.steps) ? (details as StageCaseReport) : undefined;
}

// POST /testbench/cases/:caseId/stage (SB-FR-025, SB-US-009): replays the
// case's state recipe in the gate sitting's pinned checkout. 200 with the step
// report; 404 RECIPE_NOT_FOUND when the case has no recipe (it opens cold); 409
// when the recipe names another commit than the pin, naming the pin commit; 422
// with the report when a step fails. Each refusal is an ApiError.
export function stageTestbenchCase(
  projectId: string,
  benchId: number,
  caseId: string,
): Promise<StageCaseReport> {
  return request(
    `/projects/${projectId}/benches/${benchId}/testbench/cases/${encodeURIComponent(caseId)}/stage`,
    { method: "POST" },
  );
}

// TestBench observation mark (#471, FR-007/FR-008). PUT records a pass/fail mark
// for one observation and returns the updated CaseResult: the server stamps the
// author + timestamp and recomputes derivedStatus (server is source of truth).
// Passing null clears (un-sets) the mark entirely (#510).
export function markObservation(
  projectId: string,
  benchId: number,
  caseId: string,
  observationId: string,
  result: "pass" | "fail" | null,
): Promise<CaseResult> {
  return request(
    `/projects/${projectId}/benches/${benchId}/testbench/cases/${encodeURIComponent(
      caseId,
    )}/observations/${encodeURIComponent(observationId)}`,
    {
      method: "PUT",
      body: JSON.stringify({ result }),
    },
  );
}

// The 200 body of a case lifecycle write (#1167): the updated case, the new raw
// fingerprint (so a follow-up action needs no re-read), and the schemaVersion the
// file now records.
export interface SetCaseLifecycleResponse {
  case: Case;
  caseFileFingerprint: string;
  schemaVersion: string;
}

// True when a write was refused because the case file changed on disk between
// the load and the write (SATCA-TC-056). The panel turns this into a reload
// prompt rather than a generic error. Mirrors the `isDirtyBenchError` precedent:
// a typed read off `ApiError`, which `request` populates from the error body.
export function isCaseFileConflict(err: unknown): err is ApiError {
  return err instanceof ApiError && (err.status === 409 || err.code === "case-file-conflict");
}

// The message the panel shows for a conflict. Kept here so the case detail pane
// and the archived list say the same thing.
export const CASE_FILE_CONFLICT_MESSAGE =
  "The case file changed on disk since this spec was loaded. Reload the spec, then try again.";

// TestBench case lifecycle (#1167, SATCA-FR-019/FR-021). PUT records a retirement
// or a supersession on one case, or clears the record entirely (`lifecycle:
// null`) to restore it. `fingerprint` is the `caseFileFingerprint` the plan read
// returned; the server refuses the write with 409 when it no longer matches the
// file on disk, so a stale view can never overwrite an external edit.
export function setCaseLifecycle(
  projectId: string,
  benchId: number,
  caseId: string,
  lifecycle: CaseLifecycle | null,
  fingerprint: string,
): Promise<SetCaseLifecycleResponse> {
  return request(
    `/projects/${projectId}/benches/${benchId}/testbench/cases/${encodeURIComponent(
      caseId,
    )}/lifecycle`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json", "If-Match": fingerprint },
      body: JSON.stringify({ lifecycle }),
    },
  );
}

// TestBench status override (#471, FR-010). PUT sets an explicit override (one of
// the five CaseStatus values) or clears it (override: null). Returns the updated
// CaseResult with statusOverride set or absent. The override is recorded
// distinctly from derivedStatus and takes precedence over later marks.
// The evidence of a mark (SB-FR-027): a note, a screenshot as a base64 PNG,
// JPEG or WebP data URL, or both.
export interface CaseMarkEvidence {
  note?: string;
  screenshot?: string;
}

// The answer of the case status route: the CaseResult, and what the bench
// variant adds beside it. A Spec Bench answers a Not met mark with the fix unit
// it filed below the gate, or why it filed none.
export type CaseStatusMarkResponse = CaseResult & {
  fixUnit?: DeliveryFixUnitBlocker & { linkStatus?: string; alreadyFiled?: true };
  fixUnitError?: { error: string; code?: string };
  evidence?: { screenshot: string };
};

export function setStatusOverride(
  projectId: string,
  benchId: number,
  caseId: string,
  override: CaseStatus | null,
  evidence?: CaseMarkEvidence,
): Promise<CaseStatusMarkResponse> {
  return request(
    `/projects/${projectId}/benches/${benchId}/testbench/cases/${encodeURIComponent(caseId)}/status`,
    {
      method: "PUT",
      body: JSON.stringify(evidence === undefined ? { override } : { override, evidence }),
    },
  );
}
