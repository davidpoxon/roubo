// The kernel that a set-up of an earlier version chose has no meaning now: a
// state file that holds one loads without it, and a client that still sends one
// gets its bench. The state file, the benches, git and the launcher are the real ones.
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { PersistedBench } from "@roubo/shared";
import { git } from "../../shared/test/git.js";
import { registerSpecbenchVariantHost } from "../lib/specbench-variant-host.js";
import * as benchManager from "../services/bench-manager.js";
import { deliveryLaunchPrompt, whenDeliveryBound } from "../services/delivery-session-launcher.js";
import { updateProjectSettings } from "../services/project-registry.js";
import * as state from "../services/state.js";
import { unregisterVariantHost } from "../services/variant-host-registry.js";
import { appWith } from "../test/app.js";
import { useDeliveryLaunches } from "../test/delivery-launches.js";
import { useLiveProjects } from "../test/live-projects.js";
import { initRepository, useRepository } from "../test/repository.js";
import benchesRouter from "./benches.js";
import deliveryRouter from "./delivery.js";

const live = useLiveProjects();
const launches = useDeliveryLaunches();
const app = appWith("/", benchesRouter).use(deliveryRouter);

const SPEC = ".specifications/fixture-spec";
const PROMPT = /^Use the skill \/product-dev:deliver-spec to deliver the spec fixture-spec\./;

const copyRepository = useRepository((dir) => {
  initRepository(dir);
  fs.mkdirSync(path.join(dir, SPEC), { recursive: true });
  fs.writeFileSync(path.join(dir, SPEC, "test-cases.json"), '{"cases":[]}\n');
  git(dir, "add", SPEC);
  git(dir, "commit", "-q", "-m", "Add the spec");
});

beforeEach(() => {
  const repoPath = path.join(live.dir, "repo");
  copyRepository(repoPath);
  live.addProject("demo", {}, repoPath);
  // The repository has no remote to take the last commits from.
  updateProjectSettings("demo", {
    worktreeSource: { branchFromDefault: false, pullLatest: false },
  });
  registerSpecbenchVariantHost();
});

afterEach(() => {
  unregisterVariantHost("specbench");
  fs.rmSync(path.join(state.getRouboDir(), "workspaces"), { recursive: true, force: true });
});

const lastPrompt = () => {
  const launch = launches.requests.at(-1);
  if (!launch) throw new Error("no launch");
  return deliveryLaunchPrompt(launch);
};

it("DCP-TC-090 ignores a stored kernel choice, and the kernel of a set-up request", async () => {
  // Step 1: start with a state file in which each bench has a kernel.
  for (const [id, deliveryKernel] of [
    [1, "current"],
    [2, "next"],
  ] as const) {
    const workspacePath = path.join(live.dir, `bench-${id}`);
    fs.mkdirSync(path.join(workspacePath, SPEC), { recursive: true });
    live.addBench({
      id,
      projectId: "demo",
      variant: "specbench",
      deliveryBindMode: "launch",
      focusedSpecPath: path.join(live.dir, "repo", SPEC),
      workspacePath,
      ...({ deliveryKernel } as Partial<PersistedBench>),
    });
  }
  const listed = await request(app).get("/demo/benches").expect(200);
  expect(listed.body.map((bench: { id: number }) => bench.id)).toEqual([1, 2]);

  // No bench has the field after the load, in memory or in the state file.
  for (const id of [1, 2]) {
    const loaded = live.reload("demo", id);
    expect(loaded).not.toHaveProperty("deliveryKernel");
    expect(state.toPersistedBench(loaded)).not.toHaveProperty("deliveryKernel");
  }

  // Step 2: launch the delivery of each bench.
  for (const id of [1, 2]) {
    await request(app).post(`/demo/benches/${id}/delivery/launch`).expect(202);
    expect(launches.requests.at(-1)?.benchId).toBe(id);
    expect(lastPrompt()).toMatch(PROMPT);
  }

  // Step 3: set up a bench as a client of before the change does. The route
  // answers 201, as it does for each bench that it creates.
  const created = await request(app)
    .post("/demo/benches")
    .send({
      variant: "specbench",
      focusedSpecPath: SPEC,
      delivery: { mode: "launch", kernel: "current" },
    });
  expect(created.status).toBe(201);
  expect(created.body).not.toHaveProperty("deliveryKernel");
  await benchManager.whenWorkspaceProvisioned("demo", created.body.id);
  await whenDeliveryBound("demo", created.body.id);
  expect(launches.requests).toHaveLength(3);
  expect(lastPrompt()).toMatch(PROMPT);
  expect(live.persisted("demo", created.body.id)).not.toHaveProperty("deliveryKernel");
});

it("drops each field that an earlier version stored for the retired delivery contract", () => {
  const retired = {
    gatePin: { path: "/tmp/bench-1-pin", commit: "abc" },
    deliveryControlQueue: [],
    deliveryControlSeq: 3,
    deliverySitting: { gateId: "WU-1" },
    deliveryFirstSeenBlocking: {},
    deliveryFirstSeenBlockingClass: {},
    deliveryCrossCheckMemory: {},
  };
  live.addBench({
    id: 1,
    projectId: "demo",
    variant: "specbench",
    workspacePath: path.join(live.dir, "bench-1"),
    ...(retired as Partial<PersistedBench>),
  });

  const stored = state.loadState().benches.find((bench) => bench.id === 1);
  expect(stored).toMatchObject({ projectId: "demo", variant: "specbench" });
  expect(Object.keys(stored ?? {}).filter((key) => key in retired)).toEqual([]);
});
