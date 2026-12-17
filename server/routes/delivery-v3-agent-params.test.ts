// PUT /agent-params of a Spec Bench's delivery (DCB-WU-008): the model and the
// effort of the main session, checked against the values that the delivery
// agent declares in its configSchema.
//
// What runs for real: the route, the check, the choice materializer and the
// resolution of the default agent. The agent registry, the bench manager, the
// state file and the probe cache are stand-ins.
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench, PluginManifest } from "@roubo/shared";

const hoisted = vi.hoisted(() => ({
  agents: [] as PluginManifest[],
  defaultAgent: undefined as string | undefined,
}));

vi.mock("../services/bench-manager.js", () => ({
  getBench: vi.fn(),
  isBenchLive: vi.fn(() => true),
}));
vi.mock("../services/state.js", async (importOriginal) => ({
  updateBench: vi.fn(),
  loadSettings: vi.fn(() => ({ jigs: { defaultAgentPluginId: hoisted.defaultAgent } })),
  toPersistedBench: (await importOriginal<typeof import("../services/state.js")>())
    .toPersistedBench,
}));
vi.mock("../services/agent-plugin-registry.js", () => ({
  listAgents: vi.fn(() => hoisted.agents),
  resolveAgent: vi.fn((pluginId: string) =>
    hoisted.agents.some((m) => m.id === pluginId)
      ? { pluginId, manifest: {}, connection: {} }
      : { reason: "not-installed", pluginId },
  ),
  isAgentNotAvailable: (value: object) => "reason" in value,
  describeAgentNotAvailable: () => "not available",
}));
vi.mock("../services/terminal.js", () => ({ getSession: vi.fn() }));
vi.mock("../services/agent-probe-runner.js", () => ({
  readChoiceProbe: vi.fn(() => undefined),
  // A run of the probe that leaves the outcome that readChoiceProbe gives.
  refreshChoiceProbes: vi.fn(async () => undefined),
}));

import { readChoiceProbe, refreshChoiceProbes } from "../services/agent-probe-runner.js";
import { findUndeclaredAgentParam } from "../services/delivery-agent-params.js";
import * as benchManager from "../services/bench-manager.js";
import * as stateService from "../services/state.js";
import { makeBench } from "../test/fixtures.js";
import router, {
  checkDeliveryAgentParams,
  declaredAgentParamChoices,
} from "./delivery-v3-agent-params.js";

function manifest(id: string, configSchema?: Record<string, unknown>): PluginManifest {
  return {
    id,
    name: id,
    version: "1.0.0",
    kind: "agent",
    ...(configSchema !== undefined && { configSchema }),
  } as unknown as PluginManifest;
}

// One declares a model and an effort, one declares other values, and one
// declares neither.
const DECLARES_BOTH = manifest("agent-both", {
  type: "object",
  properties: {
    model: {
      type: "string",
      oneOf: [
        { const: "opus", title: "Opus" },
        { const: "sonnet", title: "Sonnet" },
      ],
    },
    effort: { type: "string", enum: ["low", "medium", "high"] },
  },
});
const DECLARES_OTHER = manifest("agent-other", {
  type: "object",
  properties: {
    model: { type: "string", enum: ["gpt-5", "gpt-5-mini"] },
    effort: { type: "string", oneOf: [{ const: "minimal" }, { const: "maximal" }] },
  },
});
const DECLARES_NEITHER = manifest("agent-neither", {
  type: "object",
  properties: { extraArgs: { type: "string" }, model: { type: "string" } },
});

const BASE = "/api/projects/demo/benches/1/delivery/agent-params";

let bench: Bench;
let app: express.Express;

beforeEach(() => {
  hoisted.agents = [DECLARES_BOTH, DECLARES_OTHER, DECLARES_NEITHER];
  hoisted.defaultAgent = "agent-both";
  bench = makeBench({
    id: 1,
    projectId: "demo",
    status: "active",
    variant: "specbench",
    focusedSpecPath: "/repo/.specifications/demo-spec",
    deliveryBindMode: "launch",
  });
  vi.mocked(benchManager.getBench).mockImplementation((projectId, benchId) =>
    projectId === "demo" && benchId === 1 ? bench : undefined,
  );
  vi.mocked(stateService.updateBench).mockClear();
  vi.mocked(readChoiceProbe).mockReset();
  vi.mocked(readChoiceProbe).mockReturnValue(undefined);
  app = express();
  app.use(express.json());
  app.use("/api/projects", router);
});

describe("declaredAgentParamChoices", () => {
  it("dcb_tc_112 reads the model and the effort each agent declares, in either spelling", () => {
    expect(declaredAgentParamChoices("agent-both")).toEqual({
      model: ["opus", "sonnet"],
      effort: ["low", "medium", "high"],
    });
    expect(declaredAgentParamChoices("agent-other")).toEqual({
      model: ["gpt-5", "gpt-5-mini"],
      effort: ["minimal", "maximal"],
    });
  });

  it("dcb_tc_112 an agent with no closed list declares no such choice", () => {
    expect(declaredAgentParamChoices("agent-neither")).toEqual({});
    expect(declaredAgentParamChoices("agent-gone")).toEqual({});
    expect(declaredAgentParamChoices(undefined)).toEqual({});
  });
});

describe("DCB-TC-112: PUT /agent-params takes only the values the delivery agent declares", () => {
  it("dcb_tc_112 answers 200 and keeps a model and an effort the agent declares", async () => {
    bench.deliveryAgentPluginId = "agent-both";
    const res = await request(app).put(BASE).send({ model: "sonnet", effort: "high" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ agentParams: { model: "sonnet", effort: "high" } });
    expect(bench.deliveryAgentParams).toEqual({ model: "sonnet", effort: "high" });
    expect(stateService.updateBench).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryAgentParams: { model: "sonnet", effort: "high" } }),
    );
  });

  it("dcb_tc_112 answers 400 for a model that the agent does not declare, and keeps nothing", async () => {
    bench.deliveryAgentPluginId = "agent-other";
    bench.deliveryAgentParams = { model: "gpt-5" };
    const res = await request(app).put(BASE).send({ model: "opus" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_AGENT_PARAMS", field: "model" });
    expect(res.body.error).toMatch(/gpt-5, gpt-5-mini/);
    expect(bench.deliveryAgentParams).toEqual({ model: "gpt-5" });
    expect(stateService.updateBench).not.toHaveBeenCalled();
  });

  it("dcb_tc_112 answers 400 for an effort when the agent declares no effort", async () => {
    bench.deliveryAgentPluginId = "agent-neither";
    const res = await request(app).put(BASE).send({ effort: "high" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_AGENT_PARAMS", field: "effort" });
  });

  it("dcb_tc_112 checks the values of the default agent when the bench chose none", async () => {
    expect((await request(app).put(BASE).send({ model: "opus" })).status).toBe(200);
    hoisted.defaultAgent = "agent-other";
    expect((await request(app).put(BASE).send({ model: "opus" })).status).toBe(400);
  });

  it("answers 400 INVALID_BODY for a key other than model and effort, or a value that is not a string", async () => {
    const extra = await request(app).put(BASE).send({ mode: "plan" });
    expect(extra.status).toBe(400);
    expect(extra.body).toMatchObject({ code: "INVALID_BODY", field: "mode" });
    const blank = await request(app).put(BASE).send({ model: "" });
    expect(blank.status).toBe(400);
    expect(blank.body).toMatchObject({ code: "INVALID_BODY", field: "model" });
  });

  it("answers 404 for a bench that is not a Spec Bench", async () => {
    bench.variant = undefined;
    const res = await request(app).put(BASE).send({});
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_SPEC_BENCH");
  });
});

describe("DCB-TC-113: no choice stores no key", () => {
  it("dcb_tc_113 an empty body answers 200 and clears the choice, so the stored params have no key", async () => {
    bench.deliveryAgentParams = { model: "opus" };
    const res = await request(app).put(BASE).send({});
    expect(res.status).toBe(200);
    expect(bench.deliveryAgentParams).toEqual({});
    expect(Object.keys(bench.deliveryAgentParams ?? {})).toHaveLength(0);
  });

  it("dcb_tc_113 the check of a body with no choice gives params with no key", () => {
    expect(checkDeliveryAgentParams({}, "agent-both")).toEqual({ ok: true, params: {} });
  });
});

describe("DCB-TC-106: a model that comes from a choice probe", () => {
  // The models of this agent come from a probe; its schema has a free-text model.
  const PROBED = {
    ...manifest("agent-probed", {
      type: "object",
      properties: { model: { type: "string" }, effort: { type: "string", enum: ["high"] } },
    }),
    choiceProbes: { model: { command: "agent-cli", args: ["--list-models"], parse: "lines" } },
  } as unknown as PluginManifest;

  beforeEach(() => {
    hoisted.agents = [PROBED];
    bench.deliveryAgentPluginId = PROBED.id;
  });

  it("dcb_tc_106 runs the probe first, and keeps the model when the run gives no answer", async () => {
    const res = await request(app).put(BASE).send({ model: "gpt-5", effort: "high" });
    expect(vi.mocked(refreshChoiceProbes)).toHaveBeenCalledWith(
      PROBED.id,
      PROBED.choiceProbes,
      undefined,
    );
    expect(res.status).toBe(200);
    expect(bench.deliveryAgentParams).toEqual({ model: "gpt-5", effort: "high" });
  });

  it("dcb_tc_106 answers 200 and keeps the model when the probe failed", async () => {
    vi.mocked(readChoiceProbe).mockReturnValue({
      status: "failed",
      reason: "the command exited with 1",
      at: Date.now(),
    } as unknown as ReturnType<typeof readChoiceProbe>);
    const res = await request(app).put(BASE).send({ model: "gpt-5" });
    expect(res.status).toBe(200);
    expect(bench.deliveryAgentParams).toEqual({ model: "gpt-5" });
  });

  it("dcb_tc_106 answers 400 for a model that a fresh answer of the probe does not list", async () => {
    vi.mocked(readChoiceProbe).mockReturnValue({
      status: "ok",
      value: [{ value: "gpt-6", label: "GPT 6" }],
      at: Date.now(),
    } as unknown as ReturnType<typeof readChoiceProbe>);
    const res = await request(app).put(BASE).send({ model: "gpt-5" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_AGENT_PARAMS", field: "model" });
    expect(res.body.error).toMatch(/gpt-6/);
  });
});

describe("DCB-TC-107: the check of a kept value at a launch", () => {
  it("dcb_tc_107 names the kept model that the agent plugin no longer declares", () => {
    expect(findUndeclaredAgentParam({ model: "opus" }, "agent-other")).toEqual({
      agentPluginId: "agent-other",
      agentName: "agent-other",
      field: "model",
      value: "opus",
      declared: ["gpt-5", "gpt-5-mini"],
    });
    expect(findUndeclaredAgentParam({ model: "gpt-5" }, "agent-other")).toBeUndefined();
  });

  it("dcb_tc_107 leaves an agent plugin that is not installed to the error of the launch", () => {
    expect(findUndeclaredAgentParam({ model: "opus" }, "agent-gone")).toBeUndefined();
  });
});
