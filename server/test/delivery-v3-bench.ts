// A spec bench with a delivery of contract 3, behind the routes of the operator
// and the control read of the kernel. All of it is real, except the process of a
// terminal session and the operator that git names. Import this module before any
// module of the server.
import "./git-identity.js";
import { openSession, useLiveTerminal } from "./live-terminal.js";
import fs from "node:fs";
import path from "node:path";
import express, { type Router } from "express";
import request from "supertest";
import { afterEach, beforeEach } from "vitest";
import type { Bench, PersistedBench } from "@roubo/shared";
import { releaseDeliveryControlWaiters } from "../services/delivery-control-wait.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { _resetClientsForTest } from "../services/sse.js";
import { _resetRecordServiceForTest } from "../services/delivery-v3/record-service.js";
import deliveryHooksRouter from "../routes/delivery-hooks.js";
import deliveryV3Router from "../routes/delivery-v3.js";
import deliveryV3ControlsRouter from "../routes/delivery-v3-controls.js";
import { useLiveProjects } from "./live-projects.js";
import { writeNextDeliveryRecord } from "./delivery-workspace.js";

const TOKEN = "delivery-token-for-the-v3-controls";
export const V3_BENCH_ROUTE = "/api/projects/demo/benches/1/delivery";

export interface V3Bench {
  bench: Bench;
  app: express.Express;
  specFolder: string;
  /** The token that `kernelRead` sends. A launch mints a new one and revokes this one. */
  token: string;
  writeRecord(record: unknown): void;
  post(route: string, body: unknown): request.Test;
  postControl(body: unknown): request.Test;
  kernelRead(after: number, wait?: number): request.Test;
  storedCount(): number;
  /** The record of the bench in the state file. */
  persisted(): PersistedBench | undefined;
  /** Give the delivery a live session in Roubo, and answer its id. */
  openHostSession(): string;
  /** A new app over the bench of the state file, as after a restart of the server. */
  restart(): void;
}

/** Give each test of the file a new bench `demo/1`. `routers` go beside the routes of the controls. */
export function useV3Bench(...routers: Router[]): V3Bench {
  const live = useLiveProjects();
  useLiveTerminal();

  function appOf(): express.Express {
    const app = express();
    app.use(express.json());
    for (const router of [deliveryV3Router, deliveryV3ControlsRouter, ...routers]) {
      app.use("/api/projects", router);
    }
    app.use("/api/hooks", deliveryHooksRouter);
    return app;
  }

  const v3 = {
    writeRecord: (record) => writeNextDeliveryRecord(v3.specFolder, record),
    post: (route, body) =>
      request(v3.app)
        .post(`${V3_BENCH_ROUTE}/v3/${route}`)
        .send(body as object),
    postControl: (body) => v3.post("controls", body),
    kernelRead: (after, wait) =>
      request(v3.app)
        .get("/api/hooks/delivery-controls")
        .query({ projectId: "demo", benchId: 1, after, wait })
        .set("Authorization", `Bearer ${v3.token}`),
    storedCount: () => v3.bench.deliveryV3Controls?.controls.length ?? 0,
    persisted: () => live.persisted("demo", 1),
    openHostSession: () => {
      const { id } = openSession(v3.bench);
      v3.bench.deliverySessionId = id;
      return id;
    },
    restart: () => {
      releaseDeliveryControlWaiters();
      _resetRecordServiceForTest();
      v3.bench = live.reload("demo", 1);
      v3.app = appOf();
    },
  } as V3Bench;

  beforeEach(() => {
    v3.token = TOKEN;
    v3.specFolder = path.join(live.dir, ".specifications", "demo-spec");
    fs.mkdirSync(v3.specFolder, { recursive: true });
    _resetClientsForTest();
    live.addBench({
      projectId: "demo",
      workspacePath: live.dir,
      variant: "specbench",
      focusedSpecPath: v3.specFolder,
      deliveryBindMode: "launch",
      deliveryTokenHash: hashDeliveryToken(TOKEN),
    });
    v3.restart();
  });

  afterEach(() => {
    releaseDeliveryControlWaiters();
    _resetRecordServiceForTest();
  });

  return v3;
}
