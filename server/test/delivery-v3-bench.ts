// A spec bench with a delivery of contract 3, behind the routes of the operator
// and the control read of the kernel. The test file mocks the bench manager, the
// state file, the terminal service and `git-helpers`. All else is real.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express, { type Router } from "express";
import request from "supertest";
import { afterEach, beforeEach, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import * as benchManager from "../services/bench-manager.js";
import { getSession } from "../services/terminal.js";
import { resolveGitIdentity } from "../services/git-helpers.js";
import { forgetDeliveryControlMemory } from "../services/delivery-control-outbox.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { _resetClientsForTest } from "../services/sse.js";
import { _resetRecordServiceForTest } from "../services/delivery-v3/record-service.js";
import deliveryHooksRouter from "../routes/delivery-hooks.js";
import deliveryV3Router from "../routes/delivery-v3.js";
import deliveryV3ControlsRouter from "../routes/delivery-v3-controls.js";
import { makeBench } from "./fixtures.js";
import { writeNextDeliveryRecord } from "./delivery-workspace.js";

const TOKEN = "delivery-token-for-the-v3-controls";
export const V3_BENCH_ROUTE = "/api/projects/demo/benches/1/delivery";

export interface V3Bench {
  bench: Bench;
  app: express.Express;
  specFolder: string;
  writeRecord(record: unknown): void;
  post(route: string, body: unknown): request.Test;
  postControl(body: unknown): request.Test;
  kernelRead(after: number, wait?: number): request.Test;
  storedCount(): number;
  /** A new app over the bench, as after a restart of the server. */
  restart(bench: Bench): void;
}

/** Give each test of the file a new bench `demo/1`. `routers` go beside the routes of the controls. */
export function useV3Bench(...routers: Router[]): V3Bench {
  let tmp: string;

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
        .set("Authorization", `Bearer ${TOKEN}`),
    storedCount: () => v3.bench.deliveryV3Controls?.controls.length ?? 0,
    restart: (bench) => {
      v3.bench = bench;
      v3.app = appOf();
    },
  } as V3Bench;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-v3-controls-"));
    v3.specFolder = path.join(tmp, ".specifications", "demo-spec");
    fs.mkdirSync(v3.specFolder, { recursive: true });
    vi.mocked(benchManager.getBench).mockImplementation((projectId, id) =>
      projectId === "demo" && id === 1 ? v3.bench : undefined,
    );
    vi.mocked(getSession).mockReturnValue(undefined);
    vi.mocked(resolveGitIdentity).mockResolvedValue({
      name: "Ada Operator",
      email: "ada@example.test",
    });
    forgetDeliveryControlMemory();
    _resetClientsForTest();
    _resetRecordServiceForTest();
    v3.restart(
      makeBench({
        id: 1,
        projectId: "demo",
        workspacePath: tmp,
        variant: "specbench",
        focusedSpecPath: v3.specFolder,
        deliveryBindMode: "launch",
        deliveryTokenHash: hashDeliveryToken(TOKEN),
      }),
    );
  });

  afterEach(() => {
    forgetDeliveryControlMemory();
    _resetRecordServiceForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  return v3;
}
