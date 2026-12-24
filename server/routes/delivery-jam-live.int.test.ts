// A jam event raises the bench's delivery-jam notification, through the real
// ingest path (SB-TC-047, SB-FR-019, SB-US-007).
//
// What runs for real: an HTTP server on a loopback port with the delivery
// event route (routes/delivery-hooks.ts) and its body parser, the notification
// stream (routes/notifications.ts and services/sse.ts), the delivery token
// check, the bench's event log, the record loader over a record in a bench
// workspace on disk, the jam rule (services/delivery-jam.ts) and the
// notification store (services/notification.ts). The tooling posts a
// `unit.changed` with status `held`, the jam word of the delivery observation
// contract, and the test reads the bench's notifications and the frame that the
// stream sends the client.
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
const TOKEN = "delivery-token-for-the-jam-notification";

let tmp: string;
let server: http.Server;
let origin: string;
let bench: Bench;
let stream: AbortController;

const unitChanged = (seq: number, unitId: string, status: string) =>
  deliveryEventNow(seq, "unit.changed", { status }, unitId);

const post = (events: DeliveryEvent[]) => postDeliveryEvents(origin, TOKEN, events);

const jamsOf = (notifications: readonly BenchNotification[]) =>
  notifications.filter((n) => n.type === "delivery-jam");

beforeEach(async () => {
  stream = new AbortController();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-jam-live-"));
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

describe("Jam notification over the live event path", () => {
  it("SB-TC-047 a posted unit.changed that holds B raises a delivery-jam notification for B, and one that resumes B clears it", async () => {
    const frames = await openNotificationsStream(origin, stream.signal);
    expect(jamsOf(getNotifications(bench))).toEqual([]);

    // Step 1: the tooling posts a jam event for B with the token.
    const first = fixtureRecord().last_event_seq + 1;
    const jammed = await post([unitChanged(first, "B", "held")]);
    expect(jammed.status).toBe(202);
    expect(await jammed.json()).toEqual({ acceptedSeq: first });

    // The bench's notifications hold one delivery-jam, for B, that needs action.
    const jams = jamsOf(getNotifications(bench));
    expect(jams).toHaveLength(1);
    expect(jams[0]).toMatchObject({
      type: "delivery-jam",
      priority: "action-needed",
      dedupeKey: "B",
      metadata: { unitId: "B", status: "held" },
    });

    // The stream sends the client the bench's notifications with it.
    await vi.waitFor(
      () => {
        const last = frames.at(-1);
        expect(last).toMatchObject({ projectId: PROJECT_ID, benchId: BENCH_ID });
        expect(jamsOf(last?.notifications ?? []).map((n) => n.dedupeKey)).toEqual(["B"]);
      },
      { timeout: 2000 },
    );

    // A second jam event for B updates its notification rather than adding one.
    const again = await post([unitChanged(first + 1, "B", "jammed")]);
    expect(again.status).toBe(202);
    expect(jamsOf(getNotifications(bench))).toHaveLength(1);
    expect(jamsOf(getNotifications(bench))[0].metadata).toEqual({
      unitId: "B",
      status: "jammed",
    });

    // Step 2: B resumes, and its notification goes.
    const resumed = await post([unitChanged(first + 2, "B", "running")]);
    expect(resumed.status).toBe(202);
    expect(jamsOf(getNotifications(bench))).toEqual([]);
    await vi.waitFor(
      () => {
        expect(jamsOf(frames.at(-1)?.notifications ?? [])).toEqual([]);
      },
      { timeout: 2000 },
    );
  });
});
