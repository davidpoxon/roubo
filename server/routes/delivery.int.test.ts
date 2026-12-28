// The routes that start, continue and hand out the delivery session of a Spec
// Bench, and the summary of its spec (SB-FR-002, SB-FR-003).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import type { Bench } from "@roubo/shared";
import { deliveryV3Record as v3Record, retiredDeliveryRecord } from "../../shared/test/delivery.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { appWith } from "../test/app.js";
import { useDeliveryLaunches } from "../test/delivery-launches.js";
import { writeDeliveryRecord } from "../test/delivery-workspace.js";
import { useLiveProjects } from "../test/live-projects.js";
import router from "./delivery.js";

const live = useLiveProjects();
const app = appWith("/api/projects", router);
let specFolder: string;
let bench: Bench;

const base = "/api/projects/demo/benches/1/delivery";

beforeEach(() => {
  const workspace = path.join(live.dir, "workspace");
  specFolder = path.join(workspace, ".specifications", "fixture-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  bench = live.addBench({
    projectId: "demo",
    variant: "specbench",
    focusedSpecPath: "/repo/.specifications/fixture-spec",
    workspacePath: workspace,
  });
});

describe("GET /:projectId/benches/:id/delivery/spec-summary", () => {
  const FIXTURE_UNITS = fileURLToPath(
    new URL("../../shared/__fixtures__/work-units.json", import.meta.url),
  );

  it("counts the units and gates of the spec in the bench workspace, with no delivery record", async () => {
    fs.copyFileSync(FIXTURE_UNITS, path.join(specFolder, "work-units.json"));

    const res = await request(app).get(`${base}/spec-summary`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ slug: "fixture-spec", units: 1, gates: 1 });
  });

  it("answers 0 units and 0 gates when the workspace has no work-units.json", async () => {
    const res = await request(app).get(`${base}/spec-summary`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ slug: "fixture-spec", units: 0, gates: 0 });
  });

  it("answers 400 WORK_UNITS_INVALID for a work-units.json that does not validate", async () => {
    fs.writeFileSync(path.join(specFolder, "work-units.json"), "{ not json");

    const res = await request(app).get(`${base}/spec-summary`);

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "WORK_UNITS_INVALID" });
  });

  it("answers 400 INVALID_SLUG for a spec path whose slug is unsafe", async () => {
    bench.focusedSpecPath = "/repo/.specifications/Not A Slug";

    const res = await request(app).get(`${base}/spec-summary`);

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_SLUG" });
  });

  it("answers 404 for a bench that does not exist", async () => {
    const res = await request(app).get("/api/projects/demo/benches/99/delivery/spec-summary");

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: "NOT_FOUND" });
  });
});

// DCB-WU-008: launch, resume and attach read the major version of the record
// first, so a record of contract 3 is a record of the new core and not a
// version mismatch. The launch port stands in for the terminal, and the skill of
// the relaunch is covered in services/delivery-session-launcher-relaunch.int.test.ts.
describe("launch, resume and attach over a record of contract 3", () => {
  const launches = useDeliveryLaunches();

  it("dcb_tc_111 resume accepts a v3 record and resumes its delivery", async () => {
    const record = v3Record();
    writeDeliveryRecord(specFolder, record);

    const res = await request(app).post(`${base}/resume`);

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ resume: record.delivery_id, sessionId: "host-2" });
    expect(launches.requests).toMatchObject([
      {
        workspacePath: bench.workspacePath,
        specSlug: "fixture-spec",
        descriptor: { resume: record.delivery_id },
      },
    ]);
  });

  it("resume refuses a complete v3 delivery with its phase", async () => {
    writeDeliveryRecord(specFolder, { ...v3Record(), phase: "complete" });

    const res = await request(app).post(`${base}/resume`);

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "WRONG_LIFECYCLE_STATE", state: "complete" });
    expect(launches.requests).toEqual([]);
  });

  it("launch answers DELIVERY_RECORD_PRESENT for a v3 record", async () => {
    bench.deliveryBindMode = "launch";
    writeDeliveryRecord(specFolder, v3Record());

    const res = await request(app).post(`${base}/launch`);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("DELIVERY_RECORD_PRESENT");
  });

  it("a record of the retired major is no delivery: launch starts a new one, and resume has nothing to resume", async () => {
    bench.deliveryBindMode = "launch";
    writeDeliveryRecord(specFolder, retiredDeliveryRecord());

    const resume = await request(app).post(`${base}/resume`);
    expect(resume.status).toBe(409);
    expect(resume.body.code).toBe("DELIVERY_RECORD_MISSING");
    expect(launches.requests).toEqual([]);

    const launch = await request(app).post(`${base}/launch`);
    expect(launch.status).toBe(202);
    expect(launches.requests).toHaveLength(1);
    expect(launches.requests[0]?.descriptor).not.toHaveProperty("resume");
  });

  it("answers 404 NOT_SPEC_BENCH for a bench of another variant", async () => {
    bench.variant = undefined;
    for (const route of ["launch", "resume", "attach"]) {
      const res = await request(app).post(`${base}/${route}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("NOT_SPEC_BENCH");
    }
  });

  it("attach hands out the token for a v3 record", async () => {
    writeDeliveryRecord(specFolder, v3Record());

    const res = await request(app).post(`${base}/attach`);

    expect(res.status).toBe(201);
    expect(live.persisted("demo", 1)?.deliveryTokenHash).toBe(hashDeliveryToken(res.body.token));
  });

  it("dcb_tc_111 launch and resume answer DELIVERY_INVALID with the error of a v3 record that fails its check", async () => {
    bench.deliveryBindMode = "launch";
    writeDeliveryRecord(specFolder, { ...v3Record(), phase: 123 });

    const launch = await request(app).post(`${base}/launch`);
    const resume = await request(app).post(`${base}/resume`);

    for (const res of [launch, resume]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("DELIVERY_INVALID");
      expect(res.body.error).toMatch(/^The delivery record of contract 3\.\d+\.\d+ is invalid/);
    }
    expect(launches.requests).toEqual([]);
  });

  it("launch, attach and resume refuse a record of a major that Roubo does not read", async () => {
    writeDeliveryRecord(specFolder, { ...v3Record(), contract: "4.0.0" });

    bench.deliveryBindMode = "launch";
    const launch = await request(app).post(`${base}/launch`);
    const attach = await request(app).post(`${base}/attach`);
    const resume = await request(app).post(`${base}/resume`);

    for (const res of [launch, attach, resume]) {
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: "DELIVERY_VERSION_MISMATCH", found: "4.0.0" });
    }
  });
});
