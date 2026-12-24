// A spec bench with a running delivery, behind a server on a loopback port that
// takes the events of the delivery tooling.
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import express, { type Router } from "express";
import { afterEach, beforeEach } from "vitest";
import type { Bench, PersistedBench } from "@roubo/shared";
import { DELIVERY_EVENT_HOOK_PATH } from "@roubo/shared/delivery-bench";
import deliveryHooksRouter, { deliveryEventBodyParser } from "../routes/delivery-hooks.js";
import { forgetDeliveryEventLog } from "../services/delivery-event-log.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { _resetClientsForTest } from "../services/sse.js";
import { deliveryRecord } from "../../shared/test/delivery.js";
import { postDeliveryEvents } from "./delivery-events.js";
import { writeDeliveryRecord } from "./delivery-workspace.js";
import { useLiveProjects } from "./live-projects.js";

const TOKEN = "delivery-token-of-the-live-delivery";

export interface LiveDelivery {
  bench: Bench;
  specFolder: string;
  origin: string;
  /** Post events with the token of the bench, as the delivery tooling does. */
  post(events: unknown[]): Promise<Response>;
  /** The record of the bench in the state file. */
  persisted(): PersistedBench | undefined;
}

/** Give each test of the file the bench `demo/1` and a server with `routes`, by their mount path. */
export function useLiveDelivery(routes: Record<string, Router>): LiveDelivery {
  const live = useLiveProjects();
  let server: http.Server;
  const delivery = {
    post: (events) => postDeliveryEvents(delivery.origin, TOKEN, events),
    persisted: () => live.persisted("demo", 1),
  } as LiveDelivery;

  beforeEach(async () => {
    delivery.specFolder = path.join(live.dir, ".specifications", "fixture-spec");
    writeDeliveryRecord(delivery.specFolder, deliveryRecord());
    delivery.bench = live.addBench({
      projectId: "demo",
      variant: "specbench",
      focusedSpecPath: "/repo/.specifications/fixture-spec",
      workspacePath: live.dir,
      deliveryBindMode: "launch",
      deliveryTokenHash: hashDeliveryToken(TOKEN),
    });
    forgetDeliveryEventLog();
    _resetClientsForTest();

    const app = express();
    app.use(DELIVERY_EVENT_HOOK_PATH, deliveryEventBodyParser);
    app.use(express.json({ limit: "210kb" }));
    app.use("/api/hooks", deliveryHooksRouter);
    for (const [mount, router] of Object.entries(routes)) app.use(mount, router);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    delivery.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    _resetClientsForTest();
    forgetDeliveryEventLog();
  });

  return delivery;
}
