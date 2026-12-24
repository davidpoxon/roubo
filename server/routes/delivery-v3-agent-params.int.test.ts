// PUT /agent-params of a Spec Bench's delivery (DCB-WU-008): the model and the
// effort of the main session, checked against the values that the delivery
// agent declares in its configSchema.
//
// The server runs for real, with its state file and its agent plugins. The spawn
// of a choice probe is the one stand-in.
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";

vi.mock("../services/probe-spawn.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/probe-spawn.js")>()),
  spawnProbe: vi.fn(),
}));

import { resetProbeRunnerCache } from "../services/agent-probe-runner.js";
import { spawnProbe } from "../services/probe-spawn.js";
import { findUndeclaredAgentParam } from "../services/delivery-agent-params.js";
import * as stateService from "../services/state.js";
import { useLiveAgents, type AgentManifest } from "../test/live-agents.js";
import { useLiveProjects } from "../test/live-projects.js";
import router, {
  checkDeliveryAgentParams,
  declaredAgentParamChoices,
} from "./delivery-v3-agent-params.js";

// One declares a model and an effort, one declares other values, and one
// declares neither.
const DECLARES_BOTH: AgentManifest = {
  id: "agent-both",
  configSchema: {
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
  },
};
const DECLARES_OTHER: AgentManifest = {
  id: "agent-other",
  configSchema: {
    type: "object",
    properties: {
      model: { type: "string", enum: ["gpt-5", "gpt-5-mini"] },
      effort: { type: "string", oneOf: [{ const: "minimal" }, { const: "maximal" }] },
    },
  },
};
const DECLARES_NEITHER: AgentManifest = {
  id: "agent-neither",
  configSchema: {
    type: "object",
    properties: { extraArgs: { type: "string" }, model: { type: "string" } },
  },
};

// The models of this one come from a probe; its schema has a free-text model.
const PROBED: AgentManifest = {
  id: "agent-probed",
  configSchema: {
    type: "object",
    properties: { model: { type: "string" }, effort: { type: "string", enum: ["high"] } },
  },
  choiceProbes: {
    model: { command: process.execPath, args: ["--list-models"], parse: "dash-line-pairs" },
  },
};

const BASE = "/api/projects/demo/benches/1/delivery/agent-params";

const live = useLiveProjects();
useLiveAgents([DECLARES_BOTH, DECLARES_OTHER, DECLARES_NEITHER, PROBED]);
let bench: Bench;
let app: express.Express;

function setDefaultAgent(id: string): void {
  stateService.saveSettings({
    ...stateService.loadSettings(),
    jigs: { autoInject: false, autoExecute: false, defaultAgentPluginId: id },
  });
}

beforeEach(() => {
  setDefaultAgent("agent-both");
  bench = live.addBench({
    projectId: "demo",
    variant: "specbench",
    focusedSpecPath: "/repo/.specifications/demo-spec",
    deliveryBindMode: "launch",
  });
  resetProbeRunnerCache();
  vi.mocked(spawnProbe).mockReset();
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
    expect(live.persisted("demo", 1)?.deliveryAgentParams).toEqual({
      model: "sonnet",
      effort: "high",
    });
  });

  it("dcb_tc_112 answers 400 for a model that the agent does not declare, and keeps nothing", async () => {
    bench.deliveryAgentPluginId = "agent-other";
    bench.deliveryAgentParams = { model: "gpt-5" };
    const res = await request(app).put(BASE).send({ model: "opus" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_AGENT_PARAMS", field: "model" });
    expect(res.body.error).toMatch(/gpt-5, gpt-5-mini/);
    expect(bench.deliveryAgentParams).toEqual({ model: "gpt-5" });
    expect(live.persisted("demo", 1)?.deliveryAgentParams).toBeUndefined();
  });

  it("dcb_tc_112 answers 400 for an effort when the agent declares no effort", async () => {
    bench.deliveryAgentPluginId = "agent-neither";
    const res = await request(app).put(BASE).send({ effort: "high" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_AGENT_PARAMS", field: "effort" });
  });

  it("dcb_tc_112 checks the values of the default agent when the bench chose none", async () => {
    expect((await request(app).put(BASE).send({ model: "opus" })).status).toBe(200);
    setDefaultAgent("agent-other");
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
  beforeEach(() => {
    bench.deliveryAgentPluginId = PROBED.id;
  });

  it("dcb_tc_106 runs the probe first, and keeps the model when the run gives no answer", async () => {
    vi.mocked(spawnProbe).mockRejectedValue(new Error("the command did not start"));
    const res = await request(app).put(BASE).send({ model: "gpt-5", effort: "high" });
    expect(vi.mocked(spawnProbe).mock.calls.map(([, args]) => args)).toEqual([["--list-models"]]);
    expect(res.status).toBe(200);
    expect(bench.deliveryAgentParams).toEqual({ model: "gpt-5", effort: "high" });
  });

  it("dcb_tc_106 answers 200 and keeps the model when the probe failed", async () => {
    vi.mocked(spawnProbe).mockResolvedValue({ code: 1, stdout: "", stderr: "offline" });
    const res = await request(app).put(BASE).send({ model: "gpt-5" });
    expect(res.status).toBe(200);
    expect(bench.deliveryAgentParams).toEqual({ model: "gpt-5" });
  });

  it("dcb_tc_106 answers 400 for a model that a fresh answer of the probe does not list", async () => {
    vi.mocked(spawnProbe).mockResolvedValue({ code: 0, stdout: "gpt-6 - GPT 6\n", stderr: "" });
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
