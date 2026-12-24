// A raised decision raises the bench's delivery-decision notification, through
// the real ingest path (SB-TC-036, SB-FR-014, SB-US-005).
//
// What runs for real: an HTTP server on a loopback port with the delivery
// event route (routes/delivery-hooks.ts) and its body parser, the notification
// stream (routes/notifications.ts and services/sse.ts), the delivery token
// check, the bench's event log, the record loader over a record in a bench
// workspace on disk, the decision rule (services/delivery-decision.ts) and the
// notification store (services/notification.ts). The tooling posts
// `decision.raised` events, and the test reads the bench's notifications and
// the frames that the stream sends the client.
//
// The bench manager is a stand-in that knows the one Spec Bench, the state
// file write is a stand-in, and the session launcher and terminals stay out.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench, BenchNotification } from "@roubo/shared";
import { DELIVERY_EVENT_HOOK_PATH } from "@roubo/shared/delivery-bench";
import type { DeliveryEvent } from "@roubo/shared/delivery-observation-contract";

vi.mock("../services/bench-manager.js", () => ({
  getBench: vi.fn(),
  isBenchLive: vi.fn(() => true),
  whenWorkspaceProvisioned: vi.fn(async () => undefined),
}));

vi.mock("../services/state.js", async (importOriginal) => ({
  updateBench: vi.fn(),
  toPersistedBench: (await importOriginal<typeof import("../services/state.js")>())
    .toPersistedBench,
}));

vi.mock("../services/delivery-session-launcher.js", () => ({
  DeliveryLaunchBlockedError: class extends Error {},
  deliveryLaunchBlock: vi.fn(),
  handOutDeliveryToken: vi.fn(),
  launchDeliverySession: vi.fn(),
  whenDeliveryBound: vi.fn(async () => undefined),
}));

vi.mock("../services/terminal.js", () => ({
  getSession: vi.fn(),
}));

import * as benchManager from "../services/bench-manager.js";
import { forgetDeliveryEventLog } from "../services/delivery-event-log.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { getNotifications } from "../services/notification.js";
import { _resetClientsForTest } from "../services/sse.js";
import { makeBench } from "../test/fixtures.js";
import deliveryHooksRouter, { deliveryEventBodyParser } from "./delivery-hooks.js";
import notificationsRouter from "./notifications.js";
import { deliveryRecord as fixtureRecord, deliveryEventNow } from "../../shared/test/delivery.js";
import { openNotificationsStream } from "../test/notifications-stream.js";
import { postDeliveryEvents } from "../test/delivery-events.js";

const PROJECT_ID = "demo";
const BENCH_ID = 1;
const TOKEN = "delivery-token-for-the-decision-notification";

let tmp: string;
let server: http.Server;
let origin: string;
let bench: Bench;
let stream: AbortController;

const decisionEvent = (seq: number, type: string, payload: Record<string, unknown>) =>
  deliveryEventNow(seq, type, payload, "B");

function raised(seq: number, decisionId: string): DeliveryEvent {
  return decisionEvent(seq, "decision.raised", {
    decision_id: decisionId,
    question: `Which layout for ${decisionId}?`,
    options: ["one file per unit", "one file per stack"],
    default: "one file per unit",
  });
}

const post = (events: DeliveryEvent[]) => postDeliveryEvents(origin, TOKEN, events);

const decisionsOf = (notifications: readonly BenchNotification[]) =>
  notifications.filter((n) => n.type === "delivery-decision");

beforeEach(async () => {
  stream = new AbortController();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-decision-live-"));
  const workspace = path.join(tmp, "workspace");
  const specFolder = path.join(workspace, ".specifications", "fixture-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  fs.writeFileSync(
    path.join(specFolder, "delivery-observation.json"),
    `${JSON.stringify(fixtureRecord(), null, 2)}\n`,
  );
  bench = makeBench({
    id: BENCH_ID,
    projectId: PROJECT_ID,
    status: "active",
    variant: "specbench",
    focusedSpecPath: "/repo/.specifications/fixture-spec",
    workspacePath: workspace,
    deliveryBindMode: "launch",
    deliveryTokenHash: hashDeliveryToken(TOKEN),
  });
  vi.mocked(benchManager.getBench).mockImplementation((projectId, benchId) =>
    projectId === bench.projectId && benchId === bench.id ? bench : undefined,
  );
  vi.mocked(benchManager.isBenchLive).mockReturnValue(true);
  forgetDeliveryEventLog();
  _resetClientsForTest();

  const app = express();
  app.use(DELIVERY_EVENT_HOOK_PATH, deliveryEventBodyParser);
  app.use(express.json({ limit: "210kb" }));
  app.use("/api/hooks", deliveryHooksRouter);
  app.use("/api/notifications", notificationsRouter);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  stream.abort();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  _resetClientsForTest();
  forgetDeliveryEventLog();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("Decision notification over the live event path", () => {
  it("SB-TC-036 a posted decision.raised raises one delivery-decision notification per decision, deduplicated by the decision id", async () => {
    const frames = await openNotificationsStream(origin, stream.signal);
    expect(decisionsOf(getNotifications(bench))).toEqual([]);

    // Step 1: the tooling raises a decision with the token.
    const first = fixtureRecord().last_event_seq + 1;
    const posted = await post([raised(first, "decision-3")]);
    expect(posted.status).toBe(202);
    expect(await posted.json()).toEqual({ acceptedSeq: first });

    const decisions = decisionsOf(getNotifications(bench));
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      type: "delivery-decision",
      priority: "action-needed",
      dedupeKey: "decision-3",
      metadata: {
        decisionId: "decision-3",
        question: "Which layout for decision-3?",
        unitId: "B",
      },
    });
    await vi.waitFor(
      () => {
        const last = frames.at(-1);
        expect(last).toMatchObject({ projectId: PROJECT_ID, benchId: BENCH_ID });
        expect(decisionsOf(last?.notifications ?? []).map((n) => n.dedupeKey)).toEqual([
          "decision-3",
        ]);
      },
      { timeout: 2000 },
    );

    // Step 2: a repeated event for the same decision adds no notification.
    const repeated = await post([raised(first + 1, "decision-3")]);
    expect(repeated.status).toBe(202);
    expect(decisionsOf(getNotifications(bench))).toHaveLength(1);

    // Step 3: a second decision adds its own.
    const second = await post([raised(first + 2, "decision-4")]);
    expect(second.status).toBe(202);
    expect(decisionsOf(getNotifications(bench)).map((n) => n.dedupeKey)).toEqual([
      "decision-3",
      "decision-4",
    ]);
    await vi.waitFor(
      () => {
        expect(decisionsOf(frames.at(-1)?.notifications ?? []).map((n) => n.dedupeKey)).toEqual([
          "decision-3",
          "decision-4",
        ]);
      },
      { timeout: 2000 },
    );

    // An answer settles the decision and dismisses its notification.
    const answered = await post([
      decisionEvent(first + 3, "decision.answered", {
        decision_id: "decision-3",
        answer: "one file per unit",
      }),
    ]);
    expect(answered.status).toBe(202);
    expect(decisionsOf(getNotifications(bench)).map((n) => n.dedupeKey)).toEqual(["decision-4"]);
  });
});
