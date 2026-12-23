// POST .../delivery/v3/plan-confirm and the plan.edit of a role over a bench
// workspace on disk (DCB-WU-009; DCB-TC-038, DCB-TC-040, DCB-TC-043,
// DCB-TC-044).
//
// What runs for real: the plan route, the v3 control route, the control read
// of the delivery hooks, the record service and the v3 control store. The bench manager, the state file write, the terminal
// service and the operator's git identity are stand-ins.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench, PersistedBench } from "@roubo/shared";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";

const persisted: PersistedBench[] = [];

vi.mock("../services/bench-manager.js", () => ({
  getBench: vi.fn(),
  isBenchLive: vi.fn(() => true),
  whenWorkspaceProvisioned: vi.fn(async () => undefined),
}));
vi.mock("../services/state.js", async (importOriginal) => ({
  updateBench: vi.fn((bench: PersistedBench) => {
    persisted.push(structuredClone(bench));
  }),
  toPersistedBench: (await importOriginal<typeof import("../services/state.js")>())
    .toPersistedBench,
}));
vi.mock("../services/terminal.js", () => ({
  getSession: vi.fn(),
}));
vi.mock("../services/git-helpers.js", () => ({
  resolveGitIdentity: vi.fn(),
}));

import * as benchManager from "../services/bench-manager.js";
import { getSession } from "../services/terminal.js";
import { resolveGitIdentity } from "../services/git-helpers.js";
import { forgetDeliveryControlMemory } from "../services/delivery-control-outbox.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { _resetClientsForTest } from "../services/sse.js";
import { _resetRecordServiceForTest } from "../services/delivery-v3/record-service.js";
import { makeBench } from "../test/fixtures.js";
import deliveryHooksRouter from "./delivery-hooks.js";
import deliveryV3Router from "./delivery-v3.js";
import deliveryV3ControlsRouter from "./delivery-v3-controls.js";
import deliveryV3PlanRouter from "./delivery-v3-plan.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const V3_RECORD = path.resolve(
  here,
  "../../shared/delivery-v3/fixtures/delivery-record.running.valid.json",
);
const TOKEN = "delivery-token-for-the-v3-controls";
const BASE = "/api/projects/demo/benches/1/delivery";

// The record of a delivery that waits for the confirmation of the plan `hash`.
function v3Record(patch: Partial<DeliveryV3Record> = {}, hash = "plan-A"): DeliveryV3Record {
  const base = JSON.parse(fs.readFileSync(V3_RECORD, "utf8")) as DeliveryV3Record;
  return {
    ...base,
    phase: "awaiting_confirmation",
    plan: { ...base.plan, hash, confirmed: false },
    ...patch,
  };
}

let tmp: string;
let specFolder: string;
let bench: Bench;
let app: express.Express;
let written = 0;

function writeRecord(record: unknown): void {
  // A new seq each time, so the stat of the file changes.
  written += 1;
  const file = path.join(specFolder, "delivery-observation.json");
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  const time = new Date(Date.now() + written * 1000);
  fs.utimesSync(file, time, time);
}

function appOf(): express.Express {
  const server = express();
  server.use(express.json());
  server.use("/api/projects", deliveryV3Router);
  server.use("/api/projects", deliveryV3ControlsRouter);
  server.use("/api/projects", deliveryV3PlanRouter);
  server.use("/api/hooks", deliveryHooksRouter);
  return server;
}

function postConfirm(body: unknown) {
  return request(app)
    .post(`${BASE}/v3/plan-confirm`)
    .send(body as object);
}

function postControl(body: unknown) {
  return request(app)
    .post(`${BASE}/v3/controls`)
    .send(body as object);
}

function kernelRead(after: number, wait?: number) {
  const query = wait === undefined ? "" : `&wait=${wait}`;
  return request(app)
    .get(`/api/hooks/delivery-controls?projectId=demo&benchId=1&after=${after}${query}`)
    .set("Authorization", `Bearer ${TOKEN}`);
}

function storedCount(): number {
  return bench.deliveryV3Controls?.controls.length ?? 0;
}

beforeEach(() => {
  persisted.length = 0;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-v3-controls-"));
  specFolder = path.join(tmp, ".specifications", "demo-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  bench = makeBench({
    id: 1,
    projectId: "demo",
    workspacePath: tmp,
    variant: "specbench",
    focusedSpecPath: path.join(tmp, ".specifications", "demo-spec"),
    deliveryBindMode: "launch",
    deliveryTokenHash: hashDeliveryToken(TOKEN),
  });
  vi.mocked(benchManager.getBench).mockImplementation((projectId, id) =>
    projectId === "demo" && id === 1 ? bench : undefined,
  );
  vi.mocked(getSession).mockReturnValue(undefined);
  vi.mocked(resolveGitIdentity).mockResolvedValue({
    name: "Ada Operator",
    email: "ada@example.test",
  });
  forgetDeliveryControlMemory();
  _resetClientsForTest();
  _resetRecordServiceForTest();
  app = appOf();
});

afterEach(() => {
  forgetDeliveryControlMemory();
  _resetRecordServiceForTest();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("POST /v3/plan-confirm", () => {
  it("test_dcb_tc_038_the_kernel_reads_one_plan_confirm_with_the_override_the_budget_the_mode_and_the_hash", async () => {
    writeRecord(v3Record());
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [{ unit: "WU-003", model: "model-b", effort: "medium" }],
      soft_budget_usd: 60,
      mode: "auto",
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ control_seq: 1 });
    const read = await kernelRead(0);
    expect(read.body.controls).toHaveLength(1);
    expect(read.body.controls[0]).toMatchObject({
      kind: "plan.confirm",
      target: null,
      data: {
        plan_hash: "plan-A",
        overrides: [{ unit: "WU-003", model: "model-b", effort: "medium" }],
        soft_budget_usd: 60,
        mode: "auto",
      },
    });
  });

  it("test_dcb_tc_043_answers_409_plan_changed_and_writes_no_control", async () => {
    writeRecord(v3Record({}, "plan-B"));
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: null,
      mode: "attended",
    });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "PLAN_CHANGED", plan_hash: "plan-B" });
    expect(storedCount()).toBe(0);
    expect(persisted).toEqual([]);
    expect((await kernelRead(0)).body).toEqual({ controls: [], latestSeq: 0 });
  });

  it("test_dcb_tc_044_a_confirmation_with_no_change_and_no_budget_sends_empty_overrides", async () => {
    writeRecord(v3Record());
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: null,
      mode: "attended",
    });
    expect(res.status).toBe(201);
    const read = await kernelRead(0);
    // Contract 3.0.0 has a number for the soft budget, and reads 0 as none.
    expect(read.body.controls[0].data).toEqual({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: 0,
      mode: "attended",
    });
  });

  it("test_dcb_tc_044_a_soft_budget_of_minus_5_answers_400_and_writes_no_control", async () => {
    writeRecord(v3Record());
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: -5,
      mode: "attended",
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field: "soft_budget_usd" });
    expect(storedCount()).toBe(0);
  });

  it.each([
    ["no hash", { overrides: [], soft_budget_usd: null, mode: "auto" }, "plan_hash"],
    [
      "another key",
      { plan_hash: "plan-A", overrides: [], soft_budget_usd: null, mode: "auto", x: 1 },
      "x",
    ],
    [
      "an override of two keys",
      {
        plan_hash: "plan-A",
        overrides: [{ unit: "WU-001", model: "m" }],
        soft_budget_usd: null,
        mode: "auto",
      },
      "overrides.0",
    ],
    [
      "a mode of another name",
      { plan_hash: "plan-A", overrides: [], soft_budget_usd: null, mode: "fast" },
      "mode",
    ],
    [
      "a budget that is text",
      { plan_hash: "plan-A", overrides: [], soft_budget_usd: "60", mode: "auto" },
      "soft_budget_usd",
    ],
  ])("dcb_wu_009_answers_400_for_%s", async (_name, body, field) => {
    writeRecord(v3Record());
    const res = await postConfirm(body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field });
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_009_answers_400_for_an_override_of_a_unit_that_the_plan_does_not_hold", async () => {
    writeRecord(v3Record());
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [{ unit: "WU-099", model: "model-b", effort: "high" }],
      soft_budget_usd: null,
      mode: "auto",
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field: "overrides.0.unit" });
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_009_answers_409_in_a_phase_that_does_not_permit_a_confirmation", async () => {
    writeRecord(v3Record({ phase: "running" }));
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: null,
      mode: "auto",
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PHASE_REFUSES");
    expect(storedCount()).toBe(0);
  });
});

describe("DCB-TC-040: the plan.edit of a role", () => {
  it("test_dcb_tc_040_the_kernel_reads_one_plan_edit_and_the_confirmation_then_has_the_new_hash", async () => {
    writeRecord(v3Record());
    const edit = await postControl({
      kind: "plan.edit",
      target: null,
      data: { role: "coder", model: "model-a", effort: "high" },
    });
    expect(edit.status).toBe(201);
    const read = await kernelRead(0);
    expect(read.body.controls).toEqual([
      expect.objectContaining({
        kind: "plan.edit",
        data: { role: "coder", model: "model-a", effort: "high" },
      }),
    ]);
    // The kernel applies the edit and writes a new plan hash. A confirmation
    // of the old hash is refused; one of the new hash goes through.
    writeRecord(v3Record({ controls: { handled_seq: 1, refused: [] } }, "plan-A2"));
    const old = await postConfirm({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: null,
      mode: "attended",
    });
    expect(old.status).toBe(409);
    const confirm = await postConfirm({
      plan_hash: "plan-A2",
      overrides: [],
      soft_budget_usd: null,
      mode: "attended",
    });
    expect(confirm.body).toEqual({ control_seq: 2 });
    const next = await kernelRead(1);
    expect(
      next.body.controls.map((c: { data: { plan_hash?: string } }) => c.data.plan_hash),
    ).toEqual(["plan-A2"]);
  });
});
