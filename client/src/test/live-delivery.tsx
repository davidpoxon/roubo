// One Spec Bench on a running server, for the `delivery-*-live.test.tsx` files.
//
// What runs for real on the server: an HTTP server on a loopback port with the
// delivery routes (routes/delivery.ts), the event and control routes of the
// tooling (routes/delivery-hooks.ts) with their body parser, the notification
// stream (routes/notifications.ts and services/sse.ts), the token check, the
// event log, the control outbox, the cross-check, and the record loader over a
// bench workspace on disk. The client reaches it over HTTP: `fetch` resolves a
// relative path against the server, and `EventSource`, which jsdom lacks, reads
// the stream of GET /api/notifications/stream.
//
// The stand-ins: a bench manager that knows the one bench, the write of the
// state file, the git identity of the operator, the session launcher, the
// terminals, and what git says of the branches, which agrees with the record.
//
// Import this module before any module of the server: its mocks hold for the
// modules that load after it.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import express from "express";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { Bench, DeliveryOutboxControl } from "@roubo/shared";
import {
  DELIVERY_CONTROLS_HOOK_PATH,
  DELIVERY_EVENT_HOOK_PATH,
  type DeliverySnapshotResponse,
} from "@roubo/shared/delivery-bench";
import type { DeliveryEvent, DeliveryRecord } from "@roubo/shared/delivery-observation-contract";
import {
  TEST_CASES_SCHEMA_ID,
  TEST_RESULTS_SCHEMA_ID,
  TEST_RESULTS_SCHEMA_VERSION,
  type TestCasesPlan,
} from "@roubo/shared/testbench-contracts";

vi.mock("../../../server/services/bench-manager.js", () => ({
  getBench: vi.fn(),
  isBenchLive: vi.fn(),
  whenWorkspaceProvisioned: vi.fn(async () => undefined),
}));
vi.mock("../../../server/services/state.js", async (importOriginal) => ({
  updateBench: vi.fn(),
  toPersistedBench: (await importOriginal<typeof import("../../../server/services/state.js")>())
    .toPersistedBench,
}));
vi.mock("../../../server/services/delivery-session-launcher.js", () => ({
  DeliveryLaunchBlockedError: class extends Error {},
  deliveryLaunchBlock: vi.fn(),
  handOutDeliveryToken: vi.fn(),
  launchDeliverySession: vi.fn(),
  whenDeliveryBound: vi.fn(async () => undefined),
}));
vi.mock("../../../server/services/terminal.js", () => ({ getSession: vi.fn() }));
vi.mock("../../../server/services/git-helpers.js", () => ({
  resolveGitIdentity: vi.fn(),
}));

import { computePlanHash } from "../../../server/lib/testbench-store.js";
import deliveryHooksRouter, {
  deliveryEventBodyParser,
} from "../../../server/routes/delivery-hooks.js";
import deliveryRouter from "../../../server/routes/delivery.js";
import notificationsRouter from "../../../server/routes/notifications.js";
import type { DeliveryGitObservation } from "../../../server/lib/delivery-cross-check.js";
import * as benchManager from "../../../server/services/bench-manager.js";
import { forgetDeliveryControlMemory } from "../../../server/services/delivery-control-outbox.js";
import {
  forgetDeliveryCrossCheck,
  setDeliveryCrossCheckDeps,
  whenDeliveryCrossCheckIdle,
} from "../../../server/services/delivery-cross-check-loader.js";
import { forgetDeliveryEventLog } from "../../../server/services/delivery-event-log.js";
import { hashDeliveryToken } from "../../../server/services/delivery-token-registry.js";
import { _resetClientsForTest } from "../../../server/services/sse.js";
import { resolveGitIdentity } from "../../../server/services/git-helpers.js";
import * as stateService from "../../../server/services/state.js";
import { getSession } from "../../../server/services/terminal.js";
import { BEFORE_UPDATE } from "../../../server/test/delivery-crosscheck-fixture.js";
import { postDeliveryEvents } from "../../../server/test/delivery-events.js";
import { writeDeliveryRecord } from "../../../server/test/delivery-workspace.js";
import { makeBench } from "../../../server/test/fixtures.js";
import { deliveryEventNow, deliveryRecord } from "../../../shared/test/delivery";
import DeliveryTabPanel from "../components/delivery/DeliveryTabPanel";
import { StreamListener } from "./app-listeners";

export const PROJECT_ID = "demo";
export const BENCH_ID = 1;
/** The path of the delivery of the bench. */
export const DELIVERY = `/api/projects/${PROJECT_ID}/benches/${BENCH_ID}/delivery`;
const TOKEN = "delivery-token-of-the-live-bench";
const RECORD_FILE = "delivery-observation.json";
/** Who the git identity of the machine names. */
export const OPERATOR = { name: "Ada Operator", email: "ada@example.test" };
const WAIT = { timeout: 3000 };

const nodeFetch = globalThis.fetch;

interface ClientRequest {
  method: string;
  path: string;
  status: number;
  reply: unknown;
}

/** The bench and its server, for the test that runs. `declareLiveDelivery` fills it in. */
export const live = {
  bench: undefined as unknown as Bench,
  origin: "",
  /** Each request of the client that the server answered, in order. */
  requests: [] as ClientRequest[],
  streams: [] as StreamEventSource[],
  /** The status of the session of the bench, for a bench that names one. */
  sessionStatus: "live" as "live" | "exited",
  nextSeq: 0,
};

// ── The delivery session, which has the token of the bench ──

/** The folder of the spec in the workspace of the bench. */
export const specFolder = () =>
  path.join(live.bench.workspacePath, ".specifications", "fixture-spec");
const specFile = (name: string) => path.join(specFolder(), name);

/** Write the record of the delivery. The next event follows its `last_event_seq`. */
export function writeRecord(record: DeliveryRecord): void {
  writeRawRecord(record);
  live.nextSeq = record.last_event_seq + 1;
}

/** Write a record that need not follow the contract. */
export function writeRawRecord(record: unknown): void {
  writeDeliveryRecord(specFolder(), record);
}

/** The gating cases of the fixture record, each with no step. */
const PLAN: TestCasesPlan = {
  $schema: TEST_CASES_SCHEMA_ID,
  schemaVersion: "1.2.0",
  specSlug: "fixture-spec",
  cases: ["DEMO-TC-001", "DEMO-TC-002", "DEMO-TC-003"].map((id) => ({
    id,
    title: id,
    area: "demo",
    level: 1,
    type: "functional",
    steps: [],
    tags: [],
    linked_requirement_ids: ["DEMO-FR-001"],
    linked_user_story_ids: [],
  })),
};
/** The gating cases of the fixture record. */
export const CASES = PLAN.cases.map((entry) => entry.id);
/** The hash of the plan that `writePlan` writes. */
export const PLAN_HASH = computePlanHash(PLAN);

/** Write the plan of the spec, with a passed result for each case of `met`. */
export function writePlan(met: readonly string[]): void {
  const passed = { observationMarks: {}, derivedStatus: "passed", notes: [] };
  const results = {
    $schema: TEST_RESULTS_SCHEMA_ID,
    schemaVersion: TEST_RESULTS_SCHEMA_VERSION,
    planHash: PLAN_HASH,
    caseResults: Object.fromEntries(met.map((id) => [id, passed])),
    updatedAt: "2026-10-16T09:30:00Z",
  };
  fs.writeFileSync(specFile("test-cases.json"), JSON.stringify(PLAN));
  fs.writeFileSync(specFile("test-results.json"), JSON.stringify(results));
}

/** The next event of the delivery. */
export function event(
  type: string,
  payload: Record<string, unknown>,
  unitId?: string,
): DeliveryEvent {
  const seq = live.nextSeq;
  live.nextSeq += 1;
  return deliveryEventNow(seq, type, payload, unitId);
}

/** Post events with the token, and give the last number that the bench accepted. */
export async function post(events: DeliveryEvent[]): Promise<number> {
  const res = await postDeliveryEvents(live.origin, TOKEN, events);
  expect(res.status).toBe(202);
  return ((await res.json()) as { acceptedSeq: number }).acceptedSeq;
}

interface ControlRead {
  controls: Array<Record<string, unknown>>;
  latestSeq: number;
}

/** Read the outbox of the bench with the token, from the control after `after`. */
export async function readControls(after?: number): Promise<ControlRead> {
  const query = after === undefined ? "" : `&after=${after}`;
  const res = await nodeFetch(
    `${live.origin}${DELIVERY_CONTROLS_HOOK_PATH}?projectId=${PROJECT_ID}&benchId=${BENCH_ID}${query}`,
    { headers: { Authorization: `Bearer ${TOKEN}` } },
  );
  expect(res.status).toBe(200);
  return (await res.json()) as ControlRead;
}

// ── The operator, with no client between ──

/** Send a request to a route of the delivery. */
export function operator(method: string, route: string, body: unknown = {}): Promise<Response> {
  return nodeFetch(`${live.origin}${DELIVERY}/${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Read the snapshot of the delivery, or the route below it. */
export function readDelivery(route = ""): Promise<Response> {
  return nodeFetch(`${live.origin}${DELIVERY}${route}`);
}

/** The snapshot of the delivery, which must load. */
export async function readSnapshot(): Promise<DeliverySnapshotResponse> {
  const res = await readDelivery();
  expect(res.status).toBe(200);
  return (await res.json()) as DeliverySnapshotResponse;
}

// ── The client ──

/** Render `ui` as the app does: with the query client and the listener on the stream. */
export function renderLive(ui: ReactNode, queryClient = makeQueryClient()): QueryClient {
  render(
    <QueryClientProvider client={queryClient}>
      <StreamListener />
      {ui}
    </QueryClientProvider>,
  );
  return queryClient;
}

export function makeQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** Render the Delivery tab of the bench. */
export function renderTab(): QueryClient {
  return renderLive(<DeliveryTabPanel bench={live.bench} />);
}

export async function snapshotShown(): Promise<void> {
  await screen.findByTestId("delivery-snapshot", {}, WAIT);
}

/** Wait until the server answered a request of the client on the delivery with `status`. */
export async function requestAnswered(
  method: string,
  route: string,
  status: number,
): Promise<void> {
  const wanted = { method, path: route === "" ? DELIVERY : `${DELIVERY}/${route}`, status };
  await waitFor(() => expect(live.requests).toContainEqual(expect.objectContaining(wanted)), WAIT);
}

/** Wait until each open stream is connected, so that the next broadcast reaches it. */
export async function streamsOpen(): Promise<void> {
  await waitFor(() => {
    expect(live.streams.length).toBeGreaterThan(0);
    expect(live.streams.every((stream) => stream.readyState === 1)).toBe(true);
  }, WAIT);
}

export type StreamFrame = { type: string } & Record<string, unknown>;

/** Open one more stream, and give the list that each of its frames goes to. */
export async function openStream(): Promise<StreamFrame[]> {
  const frames: StreamFrame[] = [];
  const stream = new StreamEventSource("/api/notifications/stream");
  stream.onmessage = (message) => frames.push(JSON.parse(message.data) as StreamFrame);
  await streamsOpen();
  return frames;
}

// An EventSource over a streamed fetch: it hands the data of each block of the
// text/event-stream body to onmessage, as the EventSource of a browser does.
class StreamEventSource {
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = 0;
  private reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  constructor(url: string) {
    live.streams.push(this);
    void this.run(new URL(url, live.origin).toString()).catch((cause: unknown) => {
      if (this.readyState === 2) return;
      this.readyState = 2;
      this.onerror?.(new ErrorEvent("error", { error: cause }));
    });
  }

  private async run(url: string): Promise<void> {
    const res = await nodeFetch(url, { headers: { Accept: "text/event-stream" } });
    if (res.body === null) throw new Error("the stream answered no body");
    this.reader = res.body.getReader();
    if (this.readyState === 2) return this.reader.cancel();
    this.readyState = 1;
    this.onopen?.(new Event("open"));
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await this.reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const lines = block.split("\n").filter((line) => line.startsWith("data:"));
        const data = lines.map((line) => line.slice(5).trimStart()).join("\n");
        if (data.length > 0) this.onmessage?.(new MessageEvent("message", { data }));
      }
    }
  }

  close(): void {
    this.readyState = 2;
    void this.reader?.cancel().catch(() => undefined);
  }
}

// The requests of the client have relative paths; they reach the server here.
// The AbortSignal of jsdom is not the one that Node's fetch takes, so it goes.
async function clientFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), live.origin);
  const res = await nodeFetch(url.toString(), { ...init, signal: undefined });
  const text = await res.clone().text();
  live.requests.push({
    method: init?.method ?? "GET",
    path: url.pathname,
    status: res.status,
    reply: text === "" ? undefined : (JSON.parse(text) as unknown),
  });
  return res;
}

// ── The server ──

/** The outbox that the last write of the state file holds. */
export function savedQueue(): DeliveryOutboxControl[] {
  return vi.mocked(stateService.updateBench).mock.calls.at(-1)?.[0].deliveryControlQueue ?? [];
}

/** Start the server again: what it holds in memory is gone, and each file stays. */
export function restartServer(): void {
  forgetDeliveryEventLog();
  forgetDeliveryControlMemory();
}

// What git says of the branches: each unit with a branch is at the head that
// the record names. GitHub is not read, as for a checkout with no GitHub remote.
async function gitOfTheRecord(): Promise<DeliveryGitObservation> {
  const record = JSON.parse(fs.readFileSync(specFile(RECORD_FILE), "utf8")) as DeliveryRecord;
  return Object.fromEntries(
    record.units
      .filter((unit) => unit.branch !== undefined)
      .map(({ branch, head = "0".repeat(40) }) => [
        branch,
        { localHead: head, remoteHead: null, committedAt: BEFORE_UPDATE },
      ]),
  );
}

const sessionOfBench = () => ({ id: live.bench.deliverySessionId, status: live.sessionStatus });

/**
 * Give each test of the file a bench with `record` and a plan of which no case is
 * met, its server, and a client that reaches it.
 */
export function declareLiveDelivery(record: () => DeliveryRecord, bench: Partial<Bench> = {}) {
  let scratch: string;
  let server: http.Server;

  beforeEach(async () => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "live-delivery-"));
    live.bench = makeBench({
      id: BENCH_ID,
      projectId: PROJECT_ID,
      status: "active",
      variant: "specbench",
      focusedSpecPath: "/repo/.specifications/fixture-spec",
      workspacePath: path.join(scratch, "workspace"),
      deliveryBindMode: "launch",
      deliveryTokenHash: hashDeliveryToken(TOKEN),
      ...bench,
    });
    live.requests = [];
    live.streams = [];
    live.sessionStatus = "live";
    writeRecord(record());
    writePlan([]);
    vi.mocked(benchManager.getBench).mockImplementation((projectId, benchId) =>
      projectId === PROJECT_ID && benchId === BENCH_ID ? live.bench : undefined,
    );
    vi.mocked(benchManager.isBenchLive).mockReturnValue(true);
    vi.mocked(stateService.updateBench).mockClear();
    vi.mocked(getSession).mockImplementation((id) =>
      id === live.bench.deliverySessionId
        ? (sessionOfBench() as ReturnType<typeof getSession>)
        : undefined,
    );
    vi.mocked(resolveGitIdentity).mockResolvedValue(OPERATOR);
    setDeliveryCrossCheckDeps({
      readGit: gitOfTheRecord,
      resolveGitHubRepository: async () => null,
    });
    restartServer();
    _resetClientsForTest();

    const app = express();
    app.use(DELIVERY_EVENT_HOOK_PATH, deliveryEventBodyParser);
    app.use(express.json({ limit: "210kb" }));
    app.get(`/api/projects/${PROJECT_ID}/benches/${BENCH_ID}/terminals`, (_req, res) => {
      const createdAt = "2026-10-16T10:00:00Z";
      const session = { ...sessionOfBench(), projectId: PROJECT_ID, benchId: BENCH_ID, createdAt };
      res.json(session.id === undefined ? [] : [{ ...session, label: "main" }]);
    });
    app.use("/api/projects", deliveryRouter);
    app.use("/api/hooks", deliveryHooksRouter);
    app.use("/api/notifications", notificationsRouter);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    live.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    vi.stubGlobal("fetch", vi.fn(clientFetch));
    vi.stubGlobal("EventSource", StreamEventSource);
  });

  afterEach(async () => {
    cleanup();
    for (const stream of live.streams) stream.close();
    vi.unstubAllGlobals();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // The folder goes last, and no refresh of the cross-check may read a folder
    // that is gone: wait for each refresh, then disarm.
    await whenDeliveryCrossCheckIdle(PROJECT_ID, BENCH_ID);
    forgetDeliveryCrossCheck();
    setDeliveryCrossCheckDeps();
    restartServer();
    _resetClientsForTest();
    fs.rmSync(scratch, { recursive: true, force: true });
  });
}

/**
 * The fixture record with no decision and no review. A gate with each of its
 * cases in `met` has passed, and each other gate is pending, so the record agrees
 * with `writePlan(met)`. `over` replaces fields of the record.
 */
export function quietRecord(
  over: Partial<DeliveryRecord> = {},
  met: readonly string[] = [],
): DeliveryRecord {
  const record = deliveryRecord();
  const gates = record.stack.gates.map(({ id, after, cases = [] }) => ({
    id,
    after,
    status: cases.every((entry) => met.includes(entry)) ? "passed" : "pending",
    cases,
  }));
  return {
    ...record,
    plan_hash: PLAN_HASH,
    review: { status: "none", unreviewed: [] },
    decisions: [],
    stack: { ...record.stack, gates },
    ...over,
  };
}
