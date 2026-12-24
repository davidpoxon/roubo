// The stage route of a gate sitting (SB-FR-025, SB-US-009): POST
// /testbench/cases/:caseId/stage reads the case's state recipe from the pin
// checkout, guards it against the pin commit, and replays it there. The pin
// checkout is a real folder and the steps run for real.
import fs from "node:fs";
import path from "node:path";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import type { Bench } from "@roubo/shared";
import {
  STATE_RECIPE_SCHEMA_ID,
  STATE_RECIPE_SCHEMA_VERSION,
  type StateRecipe,
} from "@roubo/shared/state-recipe-contract";
import router from "./testbench.js";
import { useLiveProjects } from "../test/live-projects.js";

const app = express();
app.use(express.json());
app.use("/", router);

const SLUG = "fixture-spec";
const CASE_ID = "FX-TC-001";
const PIN_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OTHER_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const STAGE = `/demo/benches/1/testbench/cases/${CASE_ID}/stage`;

const live = useLiveProjects();
let pin: string;
let bench: Bench;

function recipe(overrides: Partial<StateRecipe> = {}): StateRecipe {
  return {
    $schema: STATE_RECIPE_SCHEMA_ID,
    schemaVersion: STATE_RECIPE_SCHEMA_VERSION,
    caseId: CASE_ID,
    unitId: "FX-UNIT-B",
    commit: PIN_COMMIT,
    requires: [],
    steps: [
      { kind: "command", command: "printf staged > state.txt" },
      { kind: "copy-file", from: "state.txt", to: "seed/state-copy.txt" },
      { kind: "open-url", url: "http://localhost:5173/benches/1" },
    ],
    observation: { description: "The banner reads staged", url: "http://localhost:5173/" },
    ...overrides,
  };
}

function writeRecipe(content: unknown): void {
  const dir = path.join(pin, ".specifications", SLUG, "state-recipes");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${CASE_ID}.json`), JSON.stringify(content, null, 2));
}

beforeEach(() => {
  const { repoPath } = live.addProject("demo");
  pin = path.join(live.dir, "bench-1-pin");
  fs.mkdirSync(pin);
  bench = live.addBench({
    projectId: "demo",
    variant: "testbench",
    focusedSpecPath: path.join(repoPath, ".specifications", SLUG, "test-cases.json"),
    workspacePath: path.join(live.dir, "bench-1"),
    gatePin: {
      gateId: "gate-after-b",
      workspacePath: pin,
      commit: PIN_COMMIT,
      createdAt: "2026-10-16T09:00:00Z",
    },
  });
});

describe("POST /:projectId/benches/:id/testbench/cases/:caseId/stage", () => {
  it("SB-TC-062 stages a case with a state recipe: 200 with the step report after replaying it in the pin checkout", async () => {
    writeRecipe(recipe());
    const res = await request(app).post(STAGE);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      caseId: CASE_ID,
      unitId: "FX-UNIT-B",
      commit: PIN_COMMIT,
      observation: { description: "The banner reads staged" },
      steps: [
        { index: 0, kind: "command", status: "passed" },
        { index: 1, kind: "copy-file", status: "passed" },
        {
          index: 2,
          kind: "open-url",
          status: "passed",
          url: "http://localhost:5173/benches/1",
        },
      ],
    });
    // The staged state is in the pinned checkout.
    expect(fs.readFileSync(path.join(pin, "state.txt"), "utf8")).toBe("staged");
    expect(fs.readFileSync(path.join(pin, "seed", "state-copy.txt"), "utf8")).toBe("staged");
  });

  it("SB-TC-062 accepts a recipe whose commit abbreviates the pin commit", async () => {
    writeRecipe(recipe({ commit: PIN_COMMIT.slice(0, 7) }));
    const res = await request(app).post(STAGE);
    expect(res.status).toBe(200);
  });

  it("SB-TC-062 a case without a recipe opens cold: 404 RECIPE_NOT_FOUND", async () => {
    const res = await request(app).post(STAGE);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("RECIPE_NOT_FOUND");
    expect(res.body.error).toContain("opens cold");
  });

  it("SB-TC-062 a recipe recorded at another commit is refused with 409 naming the pin commit", async () => {
    writeRecipe(recipe({ commit: OTHER_COMMIT }));
    const res = await request(app).post(STAGE);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("RECIPE_COMMIT_MISMATCH");
    expect(res.body.pinCommit).toBe(PIN_COMMIT);
    expect(res.body.error).toContain(PIN_COMMIT);
    // Nothing ran.
    expect(fs.existsSync(path.join(pin, "state.txt"))).toBe(false);
  });

  it("SB-TC-062 a failing step answers 422 with the step report and skips the steps after it", async () => {
    writeRecipe(
      recipe({
        steps: [
          { kind: "command", command: "printf staged > state.txt" },
          { kind: "command", command: "echo seed failed >&2; exit 3" },
          { kind: "open-url", url: "http://localhost:5173/benches/1" },
        ],
      }),
    );
    const res = await request(app).post(STAGE);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("RECIPE_STEP_FAILED");
    expect(res.body.caseId).toBe(CASE_ID);
    expect(res.body.steps).toEqual([
      expect.objectContaining({ index: 0, kind: "command", status: "passed" }),
      expect.objectContaining({ index: 1, kind: "command", status: "failed" }),
      { index: 2, kind: "open-url", status: "skipped" },
    ]);
    expect(res.body.steps[1].detail).toContain("exited 3, expected 0: seed failed");
  });

  it("answers 409 NO_GATE_PIN when the bench has no gate pin to replay in", async () => {
    bench.gatePin = undefined;
    const res = await request(app).post(STAGE);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("NO_GATE_PIN");
  });

  it("answers 400 RECIPE_INVALID with the field errors for a recipe of an unknown step kind", async () => {
    writeRecipe({ ...recipe(), steps: [{ kind: "launch-rocket" }] });
    const res = await request(app).post(STAGE);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("RECIPE_INVALID");
    expect(res.body.errors.join("\n")).toContain("steps.0.kind");
  });

  it("answers 400 RECIPE_INVALID for a recipe file that is not valid JSON, and runs nothing", async () => {
    const dir = path.join(pin, ".specifications", SLUG, "state-recipes");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${CASE_ID}.json`), '{"caseId": "FX-TC-001", ');
    const res = await request(app).post(STAGE);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("RECIPE_INVALID");
    expect(res.body.errors.join("\n")).toContain("not valid JSON");
    expect(fs.existsSync(path.join(pin, "state.txt"))).toBe(false);
  });

  it("answers 400 RECIPE_INVALID for a recipe whose caseId names another case, and runs nothing", async () => {
    writeRecipe(recipe({ caseId: "FX-TC-002" }));
    const res = await request(app).post(STAGE);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("RECIPE_INVALID");
    expect(res.body.errors.join("\n")).toContain("the recipe is for case FX-TC-002");
    expect(fs.existsSync(path.join(pin, "state.txt"))).toBe(false);
  });

  it("answers 400 for a case id that would leave the recipe folder", async () => {
    const res = await request(app).post("/demo/benches/1/testbench/cases/..%2F..%2Fx/stage");
    expect(res.status).toBe(400);
  });

  it("answers 404 for a bench that does not exist", async () => {
    const res = await request(app).post(STAGE.replace("/benches/1/", "/benches/2/"));
    expect(res.status).toBe(404);
    expect(res.body.code).toBeUndefined();
  });
});
