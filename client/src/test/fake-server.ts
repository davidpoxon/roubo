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
import { STATUS_CODES } from "node:http";
import { beforeEach } from "vitest";
import type * as api from "../lib/api";

/**
 * The routes that the client calls, each with the function of `api.ts` that
 * calls it. The answer of a route has the type that this function returns, so a
 * change of the type stops the compile of each test with the old answer.
 */
const ROUTES = {
  "GET /agents": "fetchAgentPlugins",
  "GET /agents/:pluginId/config": "fetchAgentConfig",
  "PUT /agents/:pluginId/config": "saveAgentConfig",
  "GET /agents/presets": "fetchAppAgentPresets",
  "GET /benches": "fetchAllBenches",
  "GET /containers": "fetchContainers",
  "GET /filesystem/browse": "browseDirectory",
  "GET /jigs": "fetchGlobalJigs",
  "POST /jigs": "createGlobalJig",
  "GET /jigs/:jigId": "fetchGlobalJig",
  "PUT /jigs/:jigId": "updateGlobalJig",
  "DELETE /jigs/:jigId": "deleteGlobalJig",
  "POST /jigs/preview": "previewJig",
  "GET /marketplace/plugins": "fetchMarketplaceCatalog",
  "POST /marketplace/plugins/:id/install": "installFromMarketplace",
  "POST /marketplace/plugins/:id/update": "updateFromMarketplace",
  "GET /marketplace/sources": "fetchMarketplaceSources",
  "POST /marketplace/sources": "registerMarketplaceSource",
  "DELETE /marketplace/sources/:id": "removeMarketplaceSource",
  "POST /migration/banner/dismiss": "dismissMigrationBanner",
  "GET /migration/status": "fetchMigrationStatus",
  "GET /plugins": "fetchPlugins",
  "DELETE /plugins/:pluginId": "uninstallPlugin",
  "GET /plugins/:pluginId/connection-status": "fetchConnectionStatus",
  "GET /plugins/:pluginId/consent": "fetchPluginConsent",
  "POST /plugins/:pluginId/consent": "grantPluginConsent",
  "POST /plugins/:pluginId/disable": "disablePlugin",
  "POST /plugins/:pluginId/enable": "enablePlugin",
  "GET /plugins/:pluginId/integration": "fetchGlobalPluginIntegration",
  "PUT /plugins/:pluginId/integration/config": "saveGlobalPluginIntegration",
  "POST /plugins/:pluginId/integration/test": "testGlobalPluginIntegration",
  "GET /plugins/:pluginId/logs": "fetchPluginLogs",
  "POST /plugins/:pluginId/reinstall-shared": "reinstallPluginShared",
  "POST /plugins/:pluginId/restart": "restartPlugin",
  "POST /plugins/github-com/oauth/device": "startGithubDeviceFlow",
  "POST /plugins/github-com/oauth/device/poll": "pollGithubDeviceFlow",
  "POST /plugins/github-com/oauth/disconnect": "disconnectGithubPluginOauth",
  "POST /plugins/install": "previewInstallPlugin",
  "POST /plugins/install/:stagingToken/cancel": "cancelInstallPlugin",
  "POST /plugins/install/:stagingToken/confirm": "confirmInstallPlugin",
  "GET /projects": "fetchProjects",
  "POST /projects": "registerProject",
  "DELETE /projects/:projectId": "unregisterProject",
  "GET /projects/:projectId/agent-presets": "fetchAgentPresets",
  "GET /projects/:projectId/agents": "fetchProjectAgents",
  "PUT /projects/:projectId/agents/:pluginId/config": "saveProjectAgentOverride",
  "GET /projects/:projectId/benches": "fetchBenches",
  "POST /projects/:projectId/benches": "createBench",
  "GET /projects/:projectId/benches/:benchId": "fetchBench",
  "DELETE /projects/:projectId/benches/:benchId": "teardownBench",
  "POST /projects/:projectId/benches/:benchId/assign-container": "assignContainer",
  "DELETE /projects/:projectId/benches/:benchId/assign-container/:component": "unassignContainer",
  "POST /projects/:projectId/benches/:benchId/assign-issue": "assignIssue",
  "DELETE /projects/:projectId/benches/:benchId/assign-issue": "unassignIssue",
  "GET /projects/:projectId/benches/:benchId/audit-log": "fetchAuditLog",
  "POST /projects/:projectId/benches/:benchId/cleanup-and-retry": "cleanupAndRetryBench",
  "GET /projects/:projectId/benches/:benchId/components/:component/logs": "fetchComponentLogs",
  "POST /projects/:projectId/benches/:benchId/components/:component/start": "startComponent",
  "POST /projects/:projectId/benches/:benchId/components/:component/stop": "stopComponent",
  "GET /projects/:projectId/benches/:benchId/delivery": "fetchDelivery",
  "PUT /projects/:projectId/benches/:benchId/delivery/agent-params": "setDeliveryAgentParams",
  "POST /projects/:projectId/benches/:benchId/delivery/approve": "approveDelivery",
  "GET /projects/:projectId/benches/:benchId/delivery/crosscheck": "fetchDeliveryCrossCheck",
  "POST /projects/:projectId/benches/:benchId/delivery/decisions/:decisionId/accept":
    "acceptDeliveryDecision",
  "POST /projects/:projectId/benches/:benchId/delivery/decisions/:decisionId/answer":
    "answerDeliveryDecision",
  "POST /projects/:projectId/benches/:benchId/delivery/decisions/:decisionId/overturn":
    "overturnDeliveryDecision",
  "POST /projects/:projectId/benches/:benchId/delivery/decisions/:decisionId/thread":
    "sendDeliveryThreadMessage",
  "GET /projects/:projectId/benches/:benchId/delivery/digest": "fetchDeliveryDigest",
  "POST /projects/:projectId/benches/:benchId/delivery/digest/seen": "markDeliveryDigestSeen",
  "GET /projects/:projectId/benches/:benchId/delivery/events": "fetchDeliveryEvents",
  "POST /projects/:projectId/benches/:benchId/delivery/launch": "launchDelivery",
  "PUT /projects/:projectId/benches/:benchId/delivery/mode": "switchDeliveryMode",
  "POST /projects/:projectId/benches/:benchId/delivery/pause": "pauseDelivery",
  "POST /projects/:projectId/benches/:benchId/delivery/resume": "resumeDelivery",
  "PUT /projects/:projectId/benches/:benchId/delivery/roles": "changeDeliveryRole",
  "POST /projects/:projectId/benches/:benchId/delivery/sittings": "openDeliverySitting",
  "DELETE /projects/:projectId/benches/:benchId/delivery/sittings/current": "closeDeliverySitting",
  "GET /projects/:projectId/benches/:benchId/delivery/spec-summary": "fetchDeliverySpecSummary",
  "POST /projects/:projectId/benches/:benchId/delivery/steering": "sendDeliverySteeringNote",
  "GET /projects/:projectId/benches/:benchId/delivery/time": "fetchDeliveryTime",
  "GET /projects/:projectId/benches/:benchId/delivery/units/:unitId/diff": "fetchDeliveryUnitDiff",
  "POST /projects/:projectId/benches/:benchId/delivery/v3/controls": "sendDeliveryV3Control",
  "GET /projects/:projectId/benches/:benchId/delivery/v3/digest": "fetchDeliveryV3Digest",
  "POST /projects/:projectId/benches/:benchId/delivery/v3/digest/seen": "markDeliveryV3DigestSeen",
  "POST /projects/:projectId/benches/:benchId/delivery/v3/ledger-accept": "acceptDeliveryV3Ledger",
  "POST /projects/:projectId/benches/:benchId/delivery/v3/plan-confirm": "confirmDeliveryV3Plan",
  "GET /projects/:projectId/benches/:benchId/delivery/v3/timeline": "fetchDeliveryV3Timeline",
  "GET /projects/:projectId/benches/:benchId/delivery/view": "fetchDeliveryView",
  "POST /projects/:projectId/benches/:benchId/delivery/wind-down": "windDownDelivery",
  "POST /projects/:projectId/benches/:benchId/inject-jig": "injectJig",
  "DELETE /projects/:projectId/benches/:benchId/notifications": "dismissBenchNotifications",
  "DELETE /projects/:projectId/benches/:benchId/notifications/:notificationId":
    "dismissNotification",
  "POST /projects/:projectId/benches/:benchId/restart-with-config": "restartBenchWithConfig",
  "POST /projects/:projectId/benches/:benchId/start": "startBench",
  "POST /projects/:projectId/benches/:benchId/stop": "stopBench",
  "GET /projects/:projectId/benches/:benchId/terminals": "fetchTerminals",
  "POST /projects/:projectId/benches/:benchId/terminals": "createTerminal",
  "DELETE /projects/:projectId/benches/:benchId/terminals/:sessionId": "destroyTerminal",
  "PUT /projects/:projectId/benches/:benchId/testbench/cases/:caseId/lifecycle": "setCaseLifecycle",
  "POST /projects/:projectId/benches/:benchId/testbench/cases/:caseId/notes": "appendNote",
  "PUT /projects/:projectId/benches/:benchId/testbench/cases/:caseId/observations/:observationId":
    "markObservation",
  "POST /projects/:projectId/benches/:benchId/testbench/cases/:caseId/stage": "stageTestbenchCase",
  "PUT /projects/:projectId/benches/:benchId/testbench/cases/:caseId/status": "setStatusOverride",
  "PUT /projects/:projectId/benches/:benchId/testbench/focus": "setTestbenchFocus",
  "GET /projects/:projectId/benches/:benchId/testbench/plan": "fetchTestbenchPlan",
  "POST /projects/:projectId/benches/:benchId/testbench/reconcile": "reconcileTestbench",
  "GET /projects/:projectId/benches/:benchId/testbench/replacement-candidates":
    "fetchReplacementCandidates",
  "GET /projects/:projectId/benches/:benchId/tools": "fetchTools",
  "POST /projects/:projectId/benches/:benchId/tools/:index/execute": "executeTool",
  "PUT /projects/:projectId/benches/overrides": "updateProjectBenchOverrides",
  "GET /projects/:projectId/config": "fetchProjectConfig",
  "GET /projects/:projectId/config/raw": "fetchRawConfig",
  "PUT /projects/:projectId/config/raw": "saveRawConfig",
  "GET /projects/:projectId/gates": "fetchGates",
  "GET /projects/:projectId/gates/:gateId": "fetchGate",
  "POST /projects/:projectId/gates/:gateId/fix-issues": "fileFixIssue",
  "POST /projects/:projectId/gates/:gateId/sign-off": "signOffGate",
  "DELETE /projects/:projectId/gates/:gateId/sign-off": "reopenGate",
  "POST /projects/:projectId/gates/merge": "mergeGates",
  "DELETE /projects/:projectId/gates/overrides": "resetGateOverrides",
  "POST /projects/:projectId/gates/split": "splitGate",
  "GET /projects/:projectId/integration": "fetchProjectIntegration",
  "PUT /projects/:projectId/integration/config": "saveIntegrationConfig",
  "GET /projects/:projectId/integration/derived-sources": "fetchDerivedGithubSources",
  "GET /projects/:projectId/integration/facet-options": "fetchFacetOptions",
  "GET /projects/:projectId/integration/fields": "fetchIntegrationFields",
  "PUT /projects/:projectId/integration/fields": "saveIntegrationFields",
  "GET /projects/:projectId/integration/filter-facets": "fetchFilterFacets",
  "PUT /projects/:projectId/integration/override": "switchProjectIntegration",
  "POST /projects/:projectId/integration/promote": "promoteProjectIntegration",
  "GET /projects/:projectId/integration/source-options": "fetchSourceOptions",
  "GET /projects/:projectId/integration/sources": "fetchSourceCandidates",
  "PUT /projects/:projectId/integration/sources": "saveIntegrationSources",
  "GET /projects/:projectId/integration/status-categories": "fetchStatusCategories",
  "POST /projects/:projectId/integration/test": "testIntegrationConnection",
  "GET /projects/:projectId/issue-types": "fetchIssueTypes",
  "GET /projects/:projectId/issues": "fetchIssuesPage",
  "GET /projects/:projectId/issues/:externalId": "fetchIssue",
  "POST /projects/:projectId/issues/:externalId/assign": "assignIssueToUser",
  "DELETE /projects/:projectId/issues/:externalId/assign": "unassignIssueFromUser",
  "GET /projects/:projectId/issues/:externalId/comments": "fetchIssueComments",
  "POST /projects/:projectId/issues/:externalId/transitions": "applyTransition",
  "GET /projects/:projectId/issues/sort-fields": "fetchSortFields",
  "GET /projects/:projectId/jigs": "fetchJigs",
  "POST /projects/:projectId/jigs": "createProjectJig",
  "GET /projects/:projectId/jigs/:jigId": "fetchJig",
  "PUT /projects/:projectId/jigs/:jigId": "updateProjectJig",
  "DELETE /projects/:projectId/jigs/:jigId": "deleteProjectJig",
  "GET /projects/:projectId/jigs/default": "fetchProjectDefaultJig",
  "PUT /projects/:projectId/jigs/default": "updateProjectDefaultJig",
  "GET /projects/:projectId/jigs/issue-type-mappings": "fetchProjectIssueTypeMappings",
  "PUT /projects/:projectId/jigs/issue-type-mappings": "updateProjectIssueTypeMappings",
  "GET /projects/:projectId/labels": "fetchLabels",
  "GET /projects/:projectId/permissions": "fetchProjectPermissions",
  "PUT /projects/:projectId/permissions": "updateProjectPermissions",
  "GET /projects/:projectId/permissions/capabilities": "fetchAgentPermissionsCapabilities",
  "POST /projects/:projectId/permissions/resync": "resyncProjectPermissions",
  "POST /projects/:projectId/reload-config": "reloadProjectConfig",
  "GET /projects/:projectId/settings": "fetchProjectSettings",
  "PUT /projects/:projectId/settings": "updateProjectSettings",
  "GET /projects/:projectId/specbench/specs/:slug/summary": "fetchSpecBenchSpecSummary",
  "GET /projects/:projectId/testbench/specs": "fetchSpecs",
  "PUT /projects/:projectId/testbench/specs/:slug/lifecycle": "setSpecLifecycle",
  "POST /projects/:projectId/testbench/specs/validate": "validateSpecPath",
  "POST /projects/check-config": "checkConfig",
  "GET /projects/demo/benches/fixture/delivery/screens/:screen": "fetchScreenFixture",
  "POST /projects/save-config": "saveConfig",
  "POST /projects/scan": "scanRepo",
  "POST /projects/validate-config": "validateConfig",
  "GET /settings": "fetchSettings",
  "PUT /settings": "updateSettings",
  "GET /settings/env-keys": "fetchEnvKeys",
  "GET /system/status": "fetchSystemStatus",
} as const satisfies Record<string, keyof typeof api>;

type Route = keyof typeof ROUTES;
type AnswerOf<R extends Route> = (typeof api)[(typeof ROUTES)[R]] extends (
  ...args: never[]
) => infer Result
  ? Awaited<Result>
  : never;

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

type RefusalBody = { error?: string; code?: string; [detail: string]: unknown };

class Refusal {
  constructor(
    readonly status: number,
    readonly body: RefusalBody | string,
  ) {}

  toResponse(): Response {
    const { status, body } = this;
    return typeof body === "string"
      ? new Response(body, { status, statusText: STATUS_CODES[status] })
      : Response.json(body, { status });
  }
}

/**
 * The server answers with an error: `refusal(409, { error: "In use", code: "plugin-in-use" })`.
 * A rate limit, and a route that throws, answer with a text and no JSON:
 * `refusal(500, "Internal Server Error")`.
 */
export function refusal(status: number, body: RefusalBody | string): Refusal {
  return new Refusal(status, body);
}

type Answer<R extends Route> = AnswerOf<R> | Refusal;
type AnswerSource<R extends Route> =
  Answer<R> | ((request: RequestDetails) => Answer<R> | Promise<Answer<R>>);

/** The parts of the path: a text, or `:name` for any text. */
const partsOf = (route: Route) => route.slice(route.indexOf(" ") + 1).split("/");
const isParam = (part: string) => part.startsWith(":");
const params = (route: Route) => partsOf(route).filter(isParam).length;

/** Each route, the one with the fewest `:name` parts first: `/jigs/default` goes before `/jigs/:jigId`. */
const bySpecificity = (Object.keys(ROUTES) as Route[]).sort((a, b) => params(a) - params(b));

/** The answers of each route. The next answer is the first one, and the last one stays. */
let answersOf = new Map<Route, unknown[]>();
let received: { route: Route; request: ServerRequest }[] = [];

function find(method: string, pathname: string): Route | undefined {
  const texts = pathname.split("/");
  return bySpecificity.find((route) => {
    const parts = partsOf(route);
    return (
      route.startsWith(`${method} `) &&
      parts.length === texts.length &&
      parts.every((part, i) => (isParam(part) ? texts[i] !== "" : part === texts[i]))
    );
  });
}

async function serve(
  route: Route,
  answers: unknown[],
  request: ServerRequest,
  url: URL,
): Promise<Response> {
  const source = answers.length > 1 ? answers.shift() : answers[0];
  const texts = url.pathname.slice("/api".length).split("/");
  const params = Object.fromEntries(
    partsOf(route).flatMap((part, i) =>
      isParam(part) ? [[part.slice(1), decodeURIComponent(texts[i])]] : [],
    ),
  );
  const answer: unknown =
    typeof source === "function"
      ? await source({ ...request, params, query: url.searchParams })
      : source;
  if (answer instanceof Refusal) return answer.toResponse();
  return answer === undefined ? new Response(null, { status: 204 }) : Response.json(answer);
}

const withoutServer = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input), "http://client.test");
  const route = url.pathname.startsWith("/api/")
    ? find(init?.method ?? "GET", url.pathname.slice("/api".length))
    : undefined;
  if (route === undefined) return withoutServer(input, init);
  const request: ServerRequest = { path: `${url.pathname.slice("/api".length)}${url.search}` };
  if (typeof init?.body === "string") request.body = JSON.parse(init.body);
  const ifMatch = new Headers(init?.headers).get("If-Match");
  if (ifMatch !== null) request.ifMatch = ifMatch;
  received.push({ route, request });
  const answers = answersOf.get(route);
  return answers === undefined ? withoutServer(input, init) : serve(route, answers, request, url);
}) as typeof fetch;

beforeEach(() => {
  answersOf = new Map();
  received = [];
});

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
    answersOf.set(route, answers.length > 0 ? [...answers] : [undefined]);
  },

  /** Keep each request to `route` waiting, until `release` gives the answer. */
  hold<R extends Route>(route: R): { release: (answer: Answer<R>) => void } {
    let release: (answer: Answer<R>) => void = () => undefined;
    const held = new Promise<Answer<R>>((resolve) => (release = resolve));
    answersOf.set(route, [() => held]);
    return { release };
  },

  /** The requests to `route` that came in, answered or not, the oldest first. */
  requests(route: Route): ServerRequest[] {
    return received.filter((entry) => entry.route === route).map((entry) => entry.request);
  },

  /** `routes` in the order in which their requests came in, one entry for each request. */
  order(...routes: Route[]): Route[] {
    return received.map((entry) => entry.route).filter((route) => routes.includes(route));
  },
};
