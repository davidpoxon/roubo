// What the delivery journeys of the bench page have in common: the fixture
// project, the pages they render, the desktop bridge, the fake delivery tooling
// and the steps. The server that a journey talks to is in `spec-bench-server.ts`.
import "./bench-page-stubs";
import { act, render, screen, within } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, vi } from "vitest";
import type { Bench, RegisteredProject, SpecBenchDecisionMode } from "@roubo/shared";
import type { DeliveryLaunchDescriptor } from "@roubo/shared/delivery-bench";
import type { DeliveryEvent } from "@roubo/shared/delivery-observation-contract";
import { TEST_CASES_SCHEMA_ID, type TestCasesPlan } from "@roubo/shared/testbench-contracts";
import { DesktopListeners, StreamListener } from "./app-listeners";
import { stepsOf } from "../../../shared/test/journey";
import BenchDashboard from "../components/BenchDashboard";
import BenchDetail from "../components/BenchDetail";
import BenchesTab from "../components/BenchesTab";
import { useProjects } from "../hooks/useProjects";

export const PROJECT_ID = "demo";
export const SPEC_SLUG = "fixture-spec";
export const SPEC_FOLDER = `.specifications/${SPEC_SLUG}`;
export const BASE = `/api/projects/${PROJECT_ID}`;

/** The one project of a journey, with its checkout at `repoPath`. */
export function fixtureProject(repoPath: string): RegisteredProject {
  return {
    id: PROJECT_ID,
    repoPath,
    configValid: true,
    config: {
      project: { displayName: "Demo", name: "demo", repo: "" },
      layout: { type: "single-repo" },
      components: {},
      ports: {},
      benches: { max: 3 },
    } as unknown as RegisteredProject["config"],
    settings: { worktreeSource: { branchFromDefault: true, pullLatest: true } },
  } as RegisteredProject;
}

// ── The network ──

/** The part of a `Response` that `lib/api` reads. */
export interface ServerAnswer {
  ok: boolean;
  status: number;
  statusText: string;
  json: () => Promise<unknown>;
}

/** An answer of the server, with a body of its own as a network gives it. */
export function respond(status: number, body: unknown): ServerAnswer {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    json: () => Promise.resolve(text === undefined ? undefined : (JSON.parse(text) as unknown)),
  };
}

export interface FakeEventSource {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onopen: ((event: Event) => void) | null;
  readyState: number;
  close: () => void;
}

/** An open EventSource. `onClose` runs when the client closes it. */
export function openEventSource(onClose: () => void = () => undefined): FakeEventSource {
  const source: FakeEventSource = {
    onmessage: null,
    onerror: null,
    onopen: null,
    readyState: 1,
    close: () => {
      source.readyState = 2;
      onClose();
    },
  };
  return source;
}

/** The server that a journey talks to. */
export interface JourneyServer {
  /** Each request that nothing served, for the text of a step that fails. */
  unrouted: string[];
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<ServerAnswer | Response>;
  openStream(): FakeEventSource;
}

/** Send what the client asks for to `server`. The project list holds `project` alone. */
export function connectClient(server: JourneyServer, project: RegisteredProject): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => server.fetch(input, init)),
  );
  vi.stubGlobal(
    "EventSource",
    vi.fn(function FakeEventSourceCtor() {
      return server.openStream();
    }),
  );
  vi.mocked(useProjects).mockReturnValue({
    data: [project],
    isLoading: false,
  } as unknown as ReturnType<typeof useProjects>);
}

/** The body of the answer to one request, or an error that names the status. */
export async function requestJson<T>(
  what: string,
  status: number,
  url: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json()) as T;
  if (res.status !== status) {
    throw new Error(`${what} answered ${res.status}: ${JSON.stringify(body)}`);
  }
  return body;
}

/** Create the launch-mode Spec Bench of the fixture spec, and give its id. */
export async function createSpecBench(decisionMode?: SpecBenchDecisionMode): Promise<number> {
  const bench = await requestJson<Bench>("the create route", 201, `${BASE}/benches`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      variant: "specbench",
      focusedSpecPath: SPEC_FOLDER,
      delivery: { mode: "launch", decisionMode },
    }),
  });
  return bench.id;
}

// ── The fake delivery tooling ──

export interface ControlRead {
  control_seq: number;
  kind: string;
  target_id?: string;
  body: Record<string, unknown>;
  status: string;
}

/** The delivery session of a bench: it acts with the token of its launch alone. */
export class FakeDeliveryTooling {
  descriptor: DeliveryLaunchDescriptor | undefined;

  launched(descriptor: DeliveryLaunchDescriptor): void {
    this.descriptor = descriptor;
  }

  protected held(): DeliveryLaunchDescriptor {
    const { descriptor } = this;
    if (descriptor === undefined) {
      throw new Error("the delivery session was never launched: the tooling holds no token");
    }
    return descriptor;
  }

  /** Post `events` to the event endpoint, and give the status it answered. */
  async post(events: DeliveryEvent[]): Promise<number> {
    const { eventUrl, token } = this.held();
    await requestJson("the event endpoint", 202, eventUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ events }),
    });
    return 202;
  }

  async readControls(): Promise<ControlRead[]> {
    const { controlsUrl, token } = this.held();
    const { controls } = await requestJson<{ controls: ControlRead[] }>(
      "the controls endpoint",
      200,
      controlsUrl,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    return controls;
  }
}

// ── The desktop shell ──

export interface ShownNotification {
  title: string;
  body: string;
  routeTo?: string;
}

/** The bridge of the desktop shell. It keeps each notification that it is asked to show. */
export class DesktopBridge {
  shown: ShownNotification[] = [];
  private follow: ((url: string) => void) | undefined;

  install(): void {
    Object.defineProperty(window, "roubo", {
      configurable: true,
      value: {
        onDeepLink: (callback: (url: string) => void) => {
          this.follow = callback;
          return () => {
            if (this.follow === callback) this.follow = undefined;
          };
        },
        onNavigate: () => () => undefined,
        getAppVersion: () => Promise.resolve("0.0.0"),
        platform: "darwin",
        setTitleBarOverlayTheme: () => undefined,
        setBadgeCount: () => undefined,
        writeClipboard: () => Promise.resolve(true),
        showNotification: (req: ShownNotification) => {
          this.shown.push(req);
        },
      },
    });
  }

  uninstall(): void {
    Object.defineProperty(window, "roubo", { configurable: true, value: undefined });
  }

  /** The shell hands a link to the deep-link listener of the client. */
  followLink(url: string): void {
    const follow = this.follow;
    if (follow === undefined) throw new Error("no deep-link listener is registered");
    act(() => follow(url));
  }
}

// ── The pages ──

function renderAt(route: string, dashboard: boolean, deepLinks: boolean) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>
        {deepLinks ? <DesktopListeners /> : <StreamListener />}
        <Routes>
          {dashboard && (
            <Route path="/projects/:projectId" element={<BenchDashboard />}>
              <Route index element={<BenchesTab />} />
            </Route>
          )}
          <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

/** Render the client on the Benches page. `deepLinks` adds the listener of the desktop links. */
export function renderBenchesPage({ deepLinks = false } = {}) {
  return renderAt(`/projects/${PROJECT_ID}`, true, deepLinks);
}

/** Render the client on the page of one bench. */
export function renderBenchPage(benchId: number, { deepLinks = false } = {}) {
  return renderAt(`/projects/${PROJECT_ID}/benches/${benchId}`, false, deepLinks);
}

type User = ReturnType<typeof userEvent.setup>;

/** Follow the card of a bench on the Benches page, and wait for its Delivery tab. */
export async function openBenchFromCard(user: User, benchId: number): Promise<void> {
  const name = new RegExp(`Bench ${benchId}`);
  await user.click(await screen.findByRole("link", { name }, { timeout: 3000 }));
  const deliveryTab = await screen.findByRole("tab", { name: /delivery/i });
  expect(deliveryTab).toHaveAttribute("aria-selected", "true");
}

// ── The Spec Bench dialog of the Benches page ──

/** The control that opens the dialog, on the page or in the menu of an empty slot. */
export async function findSetUpSpecBench(user: User): Promise<HTMLElement> {
  const name = /set up spec bench/i;
  const offered = () =>
    screen.queryByRole("button", { name }) ?? screen.queryByRole("menuitem", { name });
  const onPage = offered();
  if (onPage) return onPage;
  const slots = await screen.findAllByRole("button", { name: /available/i });
  await user.click(slots[0]);
  const inMenu = offered();
  if (inMenu) return inMenu;
  throw new Error(
    "the Benches page offers no Set up Spec Bench control, neither on the page nor in an empty slot's menu",
  );
}

export function setupDialog(): HTMLElement {
  const dialog = screen.queryByRole("dialog", { name: /spec bench/i });
  if (!dialog) throw new Error("no dialog named Spec Bench is open");
  return dialog;
}

/** Choose the spec `slug` in the dialog. */
export async function pickSpec(user: User, dialog: HTMLElement, slug: string): Promise<void> {
  await user.click(await within(dialog).findByRole("button", { name: /specification/i }));
  await user.click(await screen.findByRole("option", { name: new RegExp(`^${slug} `) }));
}

/** The control of the dialog that offers the choice `name`, whatever its role. */
export function choice(dialog: HTMLElement, name: RegExp): HTMLElement {
  const scope = within(dialog);
  const found =
    scope.queryByRole("tab", { name }) ??
    scope.queryByRole("radio", { name }) ??
    scope.queryByRole("option", { name }) ??
    scope.queryByRole("button", { name }) ??
    scope.queryByRole("menuitemradio", { name });
  if (found) return found;
  throw new Error(`the setup dialog offers no control named ${String(name)}`);
}

/** The fixture spec of the checkout at `repoPath`, as the spec list names it. */
export function discoveredFixtureSpec(repoPath: string, caseCount = 2) {
  return {
    slug: SPEC_SLUG,
    path: `${repoPath}/${SPEC_FOLDER}/test-cases.json`,
    caseCount,
    verification: {
      classification: "needs-attention",
      statusCounts: { not_started: caseCount, in_progress: 0, passed: 0, failed: 0, blocked: 0 },
      resultsPresent: false,
      resultsValid: true,
      planHashMatch: true,
      recoveryReason: null,
      aggregationError: false,
    },
    lifecycle: { archived: false, reason: null, supersededBy: null, recordError: null },
  };
}

/** The plan of the fixture spec: each case of `linked` with the requirement that it covers. */
export function fixturePlan(linked: Record<string, string>): TestCasesPlan {
  return {
    $schema: TEST_CASES_SCHEMA_ID,
    schemaVersion: "1.2.0",
    specSlug: SPEC_SLUG,
    cases: Object.entries(linked).map(([id, requirement]) => ({
      id,
      title: id,
      area: "fixture",
      level: 1,
      type: "functional",
      steps: [],
      tags: [],
      linked_requirement_ids: [requirement],
      linked_user_story_ids: [],
    })),
  };
}

// ── The steps ──

/**
 * Make the `step` of one journey. A step that fails names the case, the step,
 * both values, the slices that own it, and each request that nothing served.
 */
export function journeySteps(caseId: string, unrouted: () => string[]) {
  const step = stepsOf(caseId, "", () => {
    const requests = unrouted();
    return requests.length > 0 ? `\n  unserved requests: ${requests.join(", ")}` : "";
  });
  return <T,>(
    label: string,
    expectation: string,
    owningSlices: string,
    body: () => T | Promise<T>,
  ): Promise<T> => step(label, expectation, body, owningSlices);
}

/**
 * Make the `owners` of one journey: the text that names the owning slices of a
 * step. `blockedBy` is the blocked-by set of the journey. A slice that a step
 * also crosses and that is not in that set is in `outside`, and is named apart.
 */
export function ownersOf<In extends string, Out extends string>(
  blockedBy: Record<In, string>,
  outside: Record<Out, string>,
) {
  return (owning: In[], crossed: Out[] = []): string => {
    const named = owning.map((key) => blockedBy[key]).join("; ");
    if (crossed.length === 0) return named;
    const also = crossed.map((key) => outside[key]).join("; ");
    return `${named}\n  also crossed, outside the blocked-by set: ${also}`;
  };
}
