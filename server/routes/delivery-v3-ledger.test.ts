// POST .../delivery/v3/ledger-accept over a bench workspace on disk
// (DCB-WU-030; DCB-TC-129, DCB-TC-130, DCB-TC-131).
//
// What runs for real: the ledger route, the v3 control route, the control read
// of the delivery hooks, the record service and the v3 control store. The
// bench manager, the state file write, the terminal service and the
// operator's git identity are stand-ins.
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
import deliveryV3LedgerRouter from "./delivery-v3-ledger.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const V3_RECORD = path.resolve(
  here,
  "../../shared/delivery-v3/fixtures/delivery-record.running.valid.json",
);
const TOKEN = "delivery-token-for-the-v3-controls";
const BASE = "/api/projects/demo/benches/1/delivery";

type Pending = NonNullable<DeliveryV3Record["ledger"]["pending"]>;

// A change of the ledger with `digest`, with no error unless one is given.
function pendingOf(digest: string, error: string | null = null): Pending {
  return {
    digest,
    since: "2026-12-15T09:57:00.000Z",
    error,
    changes: [
      { path: "units.WU-007.status", before: "open", after: "planned" },
      { path: "units.WU-007.round", before: 2, after: 0 },
      { path: "settings.round_limit", before: 3, after: 4 },
    ],
  };
}

// The record of a running delivery whose ledger holds `pending`.
function v3Record(
  pending: Pending | null,
  patch: Partial<DeliveryV3Record> = {},
): DeliveryV3Record {
  const base = JSON.parse(fs.readFileSync(V3_RECORD, "utf8")) as DeliveryV3Record;
  return { ...base, phase: "running", ledger: { pending, repairs: 2 }, ...patch };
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
  server.use("/api/projects", deliveryV3LedgerRouter);
  server.use("/api/hooks", deliveryHooksRouter);
  return server;
}

function postAccept(body: unknown) {
  return request(app)
    .post(`${BASE}/v3/ledger-accept`)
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

describe("POST /v3/ledger-accept", () => {
  it("test_dcb_tc_129_the_kernel_reads_one_ledger_accept_with_the_digest_that_the_view_showed", async () => {
    writeRecord(v3Record(pendingOf("b81d07c")));
    const res = await postAccept({ digest: "b81d07c" });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ control_seq: 1 });
    const read = await kernelRead(0);
    expect(read.body.controls).toHaveLength(1);
    expect(read.body.controls[0]).toMatchObject({
      contract: "3.0.0",
      control_seq: 1,
      kind: "ledger.accept",
      target: null,
      author: "Ada Operator",
      data: { digest: "b81d07c" },
    });
  });

  it("test_dcb_tc_130_refuses_each_accept_that_the_record_no_longer_matches_and_writes_no_control", async () => {
    // 1. The record holds D2: an accept of D1 is refused.
    writeRecord(v3Record(pendingOf("D2")));
    const changed = await postAccept({ digest: "D1" });
    expect(changed.status).toBe(409);
    expect(changed.body).toMatchObject({ code: "LEDGER_CHANGED", digest: "D2" });
    expect(storedCount()).toBe(0);

    // 2. The record holds no change: an accept of D2 is refused.
    writeRecord(v3Record(null));
    const none = await postAccept({ digest: "D2" });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe("NO_PENDING");
    expect(storedCount()).toBe(0);

    // 3. The record holds D3 with an error: an accept of D3 is refused.
    const error = 'units.WU-007.status cannot go from "published" to "planned".';
    writeRecord(v3Record(pendingOf("D3", error)));
    const invalid = await postAccept({ digest: "D3" });
    expect(invalid.status).toBe(409);
    expect(invalid.body).toMatchObject({ code: "LEDGER_INVALID", ledger_error: error });
    expect(invalid.body.error).not.toContain(error);
    expect(storedCount()).toBe(0);
    expect(persisted).toEqual([]);
    expect((await kernelRead(0)).body).toEqual({ controls: [], latestSeq: 0 });

    // 4. The record holds D2 with no error: the accept of D2 goes through.
    writeRecord(v3Record(pendingOf("D2")));
    const accepted = await postAccept({ digest: "D2" });
    expect(accepted.status).toBe(201);
    expect(accepted.body).toEqual({ control_seq: expect.any(Number) });
    const read = await kernelRead(0);
    expect(read.body.controls).toEqual([
      expect.objectContaining({ kind: "ledger.accept", data: { digest: "D2" } }),
    ]);
  });

  it("test_dcb_tc_131_a_change_with_an_error_answers_ledger_invalid_and_writes_no_control", async () => {
    writeRecord(v3Record(pendingOf("b81d07c", "The ledger has no such transition.")));
    const res = await postAccept({ digest: "b81d07c" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("LEDGER_INVALID");
    expect(storedCount()).toBe(0);
  });

  it.each([
    ["no digest", {}, "digest"],
    ["an empty digest", { digest: "" }, "digest"],
    ["a digest that is a number", { digest: 7 }, "digest"],
    ["another key", { digest: "b81d07c", unit: "WU-007" }, "unit"],
  ])("dcb_wu_030_answers_400_for_%s", async (_name, body, field) => {
    writeRecord(v3Record(pendingOf("b81d07c")));
    const res = await postAccept(body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field });
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_030_answers_400_for_a_body_that_is_a_list", async () => {
    writeRecord(v3Record(pendingOf("b81d07c")));
    const res = await postAccept(["b81d07c"]);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field: "body" });
  });

  it("dcb_wu_030_answers_409_in_a_phase_that_does_not_permit_an_accept", async () => {
    writeRecord(v3Record(pendingOf("b81d07c"), { phase: "complete" }));
    const res = await postAccept({ digest: "b81d07c" });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "PHASE_REFUSES", kind: "ledger.accept" });
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_030_answers_409_for_a_bench_with_no_v3_record", async () => {
    const res = await postAccept({ digest: "b81d07c" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("NOT_V3_DELIVERY");
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_030_answers_404_for_no_such_bench", async () => {
    const res = await request(app)
      .post("/api/projects/demo/benches/9/delivery/v3/ledger-accept")
      .send({ digest: "b81d07c" });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_FOUND");
  });

  it("dcb_wu_030_the_controls_route_sends_a_ledger_accept_to_its_own_route", async () => {
    writeRecord(v3Record(pendingOf("b81d07c")));
    const res = await postControl({
      kind: "ledger.accept",
      target: null,
      data: { digest: "b81d07c" },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("OWN_ROUTE");
    expect(res.body.error).toContain("/v3/ledger-accept");
    expect(storedCount()).toBe(0);
  });
});
