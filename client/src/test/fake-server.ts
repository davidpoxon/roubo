// The server of a client test (#2012). It stands behind the real `lib/api.ts`, so
// the address, the method and the body of each request are the ones that a user
// sends, and a failure passes through the code that reads it.
//
//   server.answer("GET /projects/:projectId/benches", [makeBench()]);
//   expect(server.requests("GET /projects/:projectId/benches")).toEqual([
//     { path: "/projects/p1/benches" },
//   ]);
//
// A request to a route with no answer fails the test, with its address
// (`network-guard.ts`). Each test starts with no answer and no request, so give
// the answers in the test or in a `beforeEach`, not in a `beforeAll`.
import { beforeEach } from "vitest";
import type * as api from "../lib/api";

/**
 * The routes that the client calls, each with the function that calls it. The
 * answer of a route has the type that this function returns, so a change of the
 * type stops the compile of each test with the old answer.
 */
interface Routes {
  "GET /agents": typeof api.fetchAgentPlugins;
  "GET /agents/:pluginId/config": typeof api.fetchAgentConfig;
  "PUT /agents/:pluginId/config": typeof api.saveAgentConfig;
  "GET /agents/presets": typeof api.fetchAppAgentPresets;
  "GET /benches": typeof api.fetchAllBenches;
  "GET /containers": typeof api.fetchContainers;
  "GET /filesystem/browse": typeof api.browseDirectory;
  "GET /jigs": typeof api.fetchGlobalJigs;
  "POST /jigs": typeof api.createGlobalJig;
  "GET /jigs/:jigId": typeof api.fetchGlobalJig;
  "PUT /jigs/:jigId": typeof api.updateGlobalJig;
  "DELETE /jigs/:jigId": typeof api.deleteGlobalJig;
  "POST /jigs/preview": typeof api.previewJig;
  "GET /marketplace/plugins": typeof api.fetchMarketplaceCatalog;
  "POST /marketplace/plugins/:id/install": typeof api.installFromMarketplace;
  "POST /marketplace/plugins/:id/update": typeof api.updateFromMarketplace;
  "GET /marketplace/sources": typeof api.fetchMarketplaceSources;
  "POST /marketplace/sources": typeof api.registerMarketplaceSource;
  "DELETE /marketplace/sources/:id": typeof api.removeMarketplaceSource;
  "POST /migration/banner/dismiss": typeof api.dismissMigrationBanner;
  "GET /migration/status": typeof api.fetchMigrationStatus;
  "GET /plugins": typeof api.fetchPlugins;
  "DELETE /plugins/:pluginId": typeof api.uninstallPlugin;
  "GET /plugins/:pluginId/connection-status": typeof api.fetchConnectionStatus;
  "GET /plugins/:pluginId/consent": typeof api.fetchPluginConsent;
  "POST /plugins/:pluginId/consent": typeof api.grantPluginConsent;
  "POST /plugins/:pluginId/disable": typeof api.disablePlugin;
  "POST /plugins/:pluginId/enable": typeof api.enablePlugin;
  "GET /plugins/:pluginId/integration": typeof api.fetchGlobalPluginIntegration;
  "PUT /plugins/:pluginId/integration/config": typeof api.saveGlobalPluginIntegration;
  "POST /plugins/:pluginId/integration/test": typeof api.testGlobalPluginIntegration;
  "GET /plugins/:pluginId/logs": typeof api.fetchPluginLogs;
  "POST /plugins/:pluginId/reinstall-shared": typeof api.reinstallPluginShared;
  "POST /plugins/:pluginId/restart": typeof api.restartPlugin;
  "POST /plugins/github-com/oauth/device": typeof api.startGithubDeviceFlow;
  "POST /plugins/github-com/oauth/device/poll": typeof api.pollGithubDeviceFlow;
  "POST /plugins/github-com/oauth/disconnect": typeof api.disconnectGithubPluginOauth;
  "POST /plugins/install": typeof api.previewInstallPlugin;
  "POST /plugins/install/:stagingToken/cancel": typeof api.cancelInstallPlugin;
  "POST /plugins/install/:stagingToken/confirm": typeof api.confirmInstallPlugin;
  "GET /projects": typeof api.fetchProjects;
  "POST /projects": typeof api.registerProject;
  "DELETE /projects/:projectId": typeof api.unregisterProject;
  "GET /projects/:projectId/agent-presets": typeof api.fetchAgentPresets;
  "GET /projects/:projectId/agents": typeof api.fetchProjectAgents;
  "PUT /projects/:projectId/agents/:pluginId/config": typeof api.saveProjectAgentOverride;
  "GET /projects/:projectId/benches": typeof api.fetchBenches;
  "POST /projects/:projectId/benches": typeof api.createBench;
  "GET /projects/:projectId/benches/:benchId": typeof api.fetchBench;
  "DELETE /projects/:projectId/benches/:benchId": typeof api.teardownBench;
  "POST /projects/:projectId/benches/:benchId/assign-container": typeof api.assignContainer;
  "DELETE /projects/:projectId/benches/:benchId/assign-container/:component": typeof api.unassignContainer;
  "POST /projects/:projectId/benches/:benchId/assign-issue": typeof api.assignIssue;
  "DELETE /projects/:projectId/benches/:benchId/assign-issue": typeof api.unassignIssue;
  "GET /projects/:projectId/benches/:benchId/audit-log": typeof api.fetchAuditLog;
  "POST /projects/:projectId/benches/:benchId/cleanup-and-retry": typeof api.cleanupAndRetryBench;
  "GET /projects/:projectId/benches/:benchId/components/:component/logs": typeof api.fetchComponentLogs;
  "POST /projects/:projectId/benches/:benchId/components/:component/start": typeof api.startComponent;
  "POST /projects/:projectId/benches/:benchId/components/:component/stop": typeof api.stopComponent;
  "GET /projects/:projectId/benches/:benchId/delivery": typeof api.fetchDelivery;
  "PUT /projects/:projectId/benches/:benchId/delivery/agent-params": typeof api.setDeliveryAgentParams;
  "POST /projects/:projectId/benches/:benchId/delivery/approve": typeof api.approveDelivery;
  "GET /projects/:projectId/benches/:benchId/delivery/crosscheck": typeof api.fetchDeliveryCrossCheck;
  "POST /projects/:projectId/benches/:benchId/delivery/decisions/:decisionId/accept": typeof api.acceptDeliveryDecision;
  "POST /projects/:projectId/benches/:benchId/delivery/decisions/:decisionId/answer": typeof api.answerDeliveryDecision;
  "POST /projects/:projectId/benches/:benchId/delivery/decisions/:decisionId/overturn": typeof api.overturnDeliveryDecision;
  "POST /projects/:projectId/benches/:benchId/delivery/decisions/:decisionId/thread": typeof api.sendDeliveryThreadMessage;
  "GET /projects/:projectId/benches/:benchId/delivery/digest": typeof api.fetchDeliveryDigest;
  "POST /projects/:projectId/benches/:benchId/delivery/digest/seen": typeof api.markDeliveryDigestSeen;
  "GET /projects/:projectId/benches/:benchId/delivery/events": typeof api.fetchDeliveryEvents;
  "POST /projects/:projectId/benches/:benchId/delivery/launch": typeof api.launchDelivery;
  "PUT /projects/:projectId/benches/:benchId/delivery/mode": typeof api.switchDeliveryMode;
  "POST /projects/:projectId/benches/:benchId/delivery/pause": typeof api.pauseDelivery;
  "POST /projects/:projectId/benches/:benchId/delivery/resume": typeof api.resumeDelivery;
  "PUT /projects/:projectId/benches/:benchId/delivery/roles": typeof api.changeDeliveryRole;
  "POST /projects/:projectId/benches/:benchId/delivery/sittings": typeof api.openDeliverySitting;
  "DELETE /projects/:projectId/benches/:benchId/delivery/sittings/current": typeof api.closeDeliverySitting;
  "GET /projects/:projectId/benches/:benchId/delivery/spec-summary": typeof api.fetchDeliverySpecSummary;
  "POST /projects/:projectId/benches/:benchId/delivery/steering": typeof api.sendDeliverySteeringNote;
  "GET /projects/:projectId/benches/:benchId/delivery/time": typeof api.fetchDeliveryTime;
  "GET /projects/:projectId/benches/:benchId/delivery/units/:unitId/diff": typeof api.fetchDeliveryUnitDiff;
  "POST /projects/:projectId/benches/:benchId/delivery/v3/controls": typeof api.sendDeliveryV3Control;
  "GET /projects/:projectId/benches/:benchId/delivery/v3/digest": typeof api.fetchDeliveryV3Digest;
  "POST /projects/:projectId/benches/:benchId/delivery/v3/digest/seen": typeof api.markDeliveryV3DigestSeen;
  "POST /projects/:projectId/benches/:benchId/delivery/v3/ledger-accept": typeof api.acceptDeliveryV3Ledger;
  "POST /projects/:projectId/benches/:benchId/delivery/v3/plan-confirm": typeof api.confirmDeliveryV3Plan;
  "GET /projects/:projectId/benches/:benchId/delivery/v3/timeline": typeof api.fetchDeliveryV3Timeline;
  "GET /projects/:projectId/benches/:benchId/delivery/view": typeof api.fetchDeliveryView;
  "POST /projects/:projectId/benches/:benchId/delivery/wind-down": typeof api.windDownDelivery;
  "POST /projects/:projectId/benches/:benchId/inject-jig": typeof api.injectJig;
  "DELETE /projects/:projectId/benches/:benchId/notifications": typeof api.dismissBenchNotifications;
  "DELETE /projects/:projectId/benches/:benchId/notifications/:notificationId": typeof api.dismissNotification;
  "POST /projects/:projectId/benches/:benchId/restart-with-config": typeof api.restartBenchWithConfig;
  "POST /projects/:projectId/benches/:benchId/start": typeof api.startBench;
  "POST /projects/:projectId/benches/:benchId/stop": typeof api.stopBench;
  "GET /projects/:projectId/benches/:benchId/terminals": typeof api.fetchTerminals;
  "POST /projects/:projectId/benches/:benchId/terminals": typeof api.createTerminal;
  "DELETE /projects/:projectId/benches/:benchId/terminals/:sessionId": typeof api.destroyTerminal;
  "PUT /projects/:projectId/benches/:benchId/testbench/cases/:caseId/lifecycle": typeof api.setCaseLifecycle;
  "POST /projects/:projectId/benches/:benchId/testbench/cases/:caseId/notes": typeof api.appendNote;
  "PUT /projects/:projectId/benches/:benchId/testbench/cases/:caseId/observations/:observationId": typeof api.markObservation;
  "POST /projects/:projectId/benches/:benchId/testbench/cases/:caseId/stage": typeof api.stageTestbenchCase;
  "PUT /projects/:projectId/benches/:benchId/testbench/cases/:caseId/status": typeof api.setStatusOverride;
  "PUT /projects/:projectId/benches/:benchId/testbench/focus": typeof api.setTestbenchFocus;
  "GET /projects/:projectId/benches/:benchId/testbench/plan": typeof api.fetchTestbenchPlan;
  "POST /projects/:projectId/benches/:benchId/testbench/reconcile": typeof api.reconcileTestbench;
  "GET /projects/:projectId/benches/:benchId/testbench/replacement-candidates": typeof api.fetchReplacementCandidates;
  "GET /projects/:projectId/benches/:benchId/tools": typeof api.fetchTools;
  "POST /projects/:projectId/benches/:benchId/tools/:index/execute": typeof api.executeTool;
  "PUT /projects/:projectId/benches/overrides": typeof api.updateProjectBenchOverrides;
  "GET /projects/:projectId/config": typeof api.fetchProjectConfig;
  "GET /projects/:projectId/config/raw": typeof api.fetchRawConfig;
  "PUT /projects/:projectId/config/raw": typeof api.saveRawConfig;
  "GET /projects/:projectId/gates": typeof api.fetchGates;
  "GET /projects/:projectId/gates/:gateId": typeof api.fetchGate;
  "POST /projects/:projectId/gates/:gateId/fix-issues": typeof api.fileFixIssue;
  "POST /projects/:projectId/gates/:gateId/sign-off": typeof api.signOffGate;
  "DELETE /projects/:projectId/gates/:gateId/sign-off": typeof api.reopenGate;
  "POST /projects/:projectId/gates/merge": typeof api.mergeGates;
  "DELETE /projects/:projectId/gates/overrides": typeof api.resetGateOverrides;
  "POST /projects/:projectId/gates/split": typeof api.splitGate;
  "GET /projects/:projectId/integration": typeof api.fetchProjectIntegration;
  "PUT /projects/:projectId/integration/config": typeof api.saveIntegrationConfig;
  "GET /projects/:projectId/integration/derived-sources": typeof api.fetchDerivedGithubSources;
  "GET /projects/:projectId/integration/facet-options": typeof api.fetchFacetOptions;
  "GET /projects/:projectId/integration/fields": typeof api.fetchIntegrationFields;
  "PUT /projects/:projectId/integration/fields": typeof api.saveIntegrationFields;
  "GET /projects/:projectId/integration/filter-facets": typeof api.fetchFilterFacets;
  "PUT /projects/:projectId/integration/override": typeof api.switchProjectIntegration;
  "POST /projects/:projectId/integration/promote": typeof api.promoteProjectIntegration;
  "GET /projects/:projectId/integration/source-options": typeof api.fetchSourceOptions;
  "GET /projects/:projectId/integration/sources": typeof api.fetchSourceCandidates;
  "PUT /projects/:projectId/integration/sources": typeof api.saveIntegrationSources;
  "GET /projects/:projectId/integration/status-categories": typeof api.fetchStatusCategories;
  "POST /projects/:projectId/integration/test": typeof api.testIntegrationConnection;
  "GET /projects/:projectId/issue-types": typeof api.fetchIssueTypes;
  "GET /projects/:projectId/issues": typeof api.fetchIssuesPage;
  "GET /projects/:projectId/issues/:externalId": typeof api.fetchIssue;
  "POST /projects/:projectId/issues/:externalId/assign": typeof api.assignIssueToUser;
  "DELETE /projects/:projectId/issues/:externalId/assign": typeof api.unassignIssueFromUser;
  "GET /projects/:projectId/issues/:externalId/comments": typeof api.fetchIssueComments;
  "POST /projects/:projectId/issues/:externalId/transitions": typeof api.applyTransition;
  "GET /projects/:projectId/issues/sort-fields": typeof api.fetchSortFields;
  "GET /projects/:projectId/jigs": typeof api.fetchJigs;
  "POST /projects/:projectId/jigs": typeof api.createProjectJig;
  "GET /projects/:projectId/jigs/:jigId": typeof api.fetchJig;
  "PUT /projects/:projectId/jigs/:jigId": typeof api.updateProjectJig;
  "DELETE /projects/:projectId/jigs/:jigId": typeof api.deleteProjectJig;
  "GET /projects/:projectId/jigs/default": typeof api.fetchProjectDefaultJig;
  "PUT /projects/:projectId/jigs/default": typeof api.updateProjectDefaultJig;
  "GET /projects/:projectId/jigs/issue-type-mappings": typeof api.fetchProjectIssueTypeMappings;
  "PUT /projects/:projectId/jigs/issue-type-mappings": typeof api.updateProjectIssueTypeMappings;
  "GET /projects/:projectId/labels": typeof api.fetchLabels;
  "GET /projects/:projectId/permissions": typeof api.fetchProjectPermissions;
  "PUT /projects/:projectId/permissions": typeof api.updateProjectPermissions;
  "GET /projects/:projectId/permissions/capabilities": typeof api.fetchAgentPermissionsCapabilities;
  "POST /projects/:projectId/permissions/resync": typeof api.resyncProjectPermissions;
  "POST /projects/:projectId/reload-config": typeof api.reloadProjectConfig;
  "GET /projects/:projectId/settings": typeof api.fetchProjectSettings;
  "PUT /projects/:projectId/settings": typeof api.updateProjectSettings;
  "GET /projects/:projectId/specbench/specs/:slug/summary": typeof api.fetchSpecBenchSpecSummary;
  "GET /projects/:projectId/testbench/specs": typeof api.fetchSpecs;
  "PUT /projects/:projectId/testbench/specs/:slug/lifecycle": typeof api.setSpecLifecycle;
  "POST /projects/:projectId/testbench/specs/validate": typeof api.validateSpecPath;
  "POST /projects/check-config": typeof api.checkConfig;
  "GET /projects/demo/benches/fixture/delivery/screens/:screen": typeof api.fetchScreenFixture;
  "POST /projects/save-config": typeof api.saveConfig;
  "POST /projects/scan": typeof api.scanRepo;
  "POST /projects/validate-config": typeof api.validateConfig;
  "GET /settings": typeof api.fetchSettings;
  "PUT /settings": typeof api.updateSettings;
  "GET /settings/env-keys": typeof api.fetchEnvKeys;
  "GET /system/status": typeof api.fetchSystemStatus;
}

type Route = keyof Routes;
type AnswerOf<R extends Route> = Awaited<ReturnType<Routes[R]>>;

/** A request as it came in. `path` has the query, and not the `/api` before it. */
interface ServerRequest {
  path: string;
  body?: unknown;
  /** The version that the client read, for a write that must not replace a newer one. */
  ifMatch?: string;
}

/** What an answer that depends on the request reads. `params` has the `:name` parts. */
interface RequestDetails extends ServerRequest {
  params: Record<string, string>;
  query: URLSearchParams;
}

class Refusal {
  constructor(
    readonly status: number,
    readonly body: { error?: string; code?: string },
  ) {}
}

/** The server answers with an error: `refusal(409, { error: "In use", code: "plugin-in-use" })`. */
export function refusal(
  status: number,
  body: { error?: string; code?: string; [detail: string]: unknown },
): Refusal {
  return new Refusal(status, body);
}

type Answer<R extends Route> = AnswerOf<R> | Refusal;
type AnswerSource<R extends Route> =
  Answer<R> | ((request: RequestDetails) => Answer<R> | Promise<Answer<R>>);

interface Handler {
  route: Route;
  /** The parts of the path: a text, or `:name` for any text. */
  parts: string[];
  /** The next answer is the first one, and the last one stays. */
  answers: unknown[];
}

let handlers: Handler[] = [];
let received: { route: Route; request: ServerRequest }[] = [];

const isParam = (part: string) => part.startsWith(":");

function find(method: string, pathname: string): Handler | undefined {
  const parts = pathname.split("/");
  const fits = handlers.filter(
    (handler) =>
      handler.route.startsWith(`${method} `) &&
      handler.parts.length === parts.length &&
      handler.parts.every((part, i) => isParam(part) || part === parts[i]),
  );
  // `/jigs/default` goes before `/jigs/:jigId`.
  const params = (handler: Handler) => handler.parts.filter(isParam).length;
  return fits.sort((a, b) => params(a) - params(b))[0];
}

async function serve(handler: Handler, request: ServerRequest, url: URL): Promise<Response> {
  const source = handler.answers.length > 1 ? handler.answers.shift() : handler.answers[0];
  const texts = url.pathname.replace(/^\/api/, "").split("/");
  const params = Object.fromEntries(
    handler.parts.flatMap((part, i) =>
      isParam(part) ? [[part.slice(1), decodeURIComponent(texts[i])]] : [],
    ),
  );
  const answer: unknown =
    typeof source === "function"
      ? await source({ ...request, params, query: url.searchParams })
      : source;
  if (answer instanceof Refusal) return Response.json(answer.body, { status: answer.status });
  return answer === undefined ? new Response(null, { status: 204 }) : Response.json(answer);
}

const withoutServer = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input), "http://client.test");
  const handler = url.pathname.startsWith("/api/")
    ? find(init?.method ?? "GET", url.pathname.slice("/api".length))
    : undefined;
  if (handler === undefined) return withoutServer(input, init);
  const request: ServerRequest = { path: `${url.pathname.slice("/api".length)}${url.search}` };
  if (typeof init?.body === "string") request.body = JSON.parse(init.body);
  const ifMatch = new Headers(init?.headers).get("If-Match");
  if (ifMatch !== null) request.ifMatch = ifMatch;
  received.push({ route: handler.route, request });
  return serve(handler, request, url);
}) as typeof fetch;

beforeEach(() => {
  handlers = [];
  received = [];
});

function setAnswers(route: Route, answers: unknown[]): void {
  const parts = route.slice(route.indexOf(" ") + 1).split("/");
  handlers = handlers.filter((handler) => handler.route !== route);
  handlers.push({ route, parts, answers });
}

export const server = {
  /**
   * Answer the requests to `route`. Each request takes the next answer, and the
   * last one stays. A route that answers with no body takes no answer. A second
   * call for one route replaces the first.
   */
  answer<R extends Route>(
    route: R,
    ...answers: undefined extends AnswerOf<R>
      ? AnswerSource<R>[]
      : [AnswerSource<R>, ...AnswerSource<R>[]]
  ): void {
    setAnswers(route, answers.length > 0 ? [...answers] : [undefined]);
  },

  /** Keep each request to `route` waiting, until `release` gives the answer. */
  hold<R extends Route>(route: R): { release: (answer: Answer<R>) => void } {
    let release: (answer: Answer<R>) => void = () => undefined;
    const held = new Promise<Answer<R>>((resolve) => (release = resolve));
    setAnswers(route, [() => held]);
    return { release };
  },

  /** The requests to `route` that came in, the oldest first. */
  requests(route: Route): ServerRequest[] {
    return received.filter((entry) => entry.route === route).map((entry) => entry.request);
  },
};
