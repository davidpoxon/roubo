// The relaunch of a stopped host (DCB-WU-011). The relaunch of a delivery of
// contract 3 is POST /delivery/resume: it starts one host session in the bench
// workspace, refuses a second session while the
// session of the bench is live in Roubo, starts with the model and the effort
// that PUT /agent-params kept, and starts nothing with a kept model that the
// agent plugin no longer declares.
//
// What runs for real: the delivery routes, the agent-params route, the
// launcher, its block and its check of the kept model, and the record reader.
// The bench manager, the terminal service, the token registry, the state file
// and the agent registry are stand-ins, and the executor records each launch
// in place of a terminal.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench, PluginManifest } from "@roubo/shared";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";

const hoisted = vi.hoisted(() => ({
  bench: undefined as Bench | undefined,
  live: new Set<string>(),
  agents: [] as PluginManifest[],
  // The outcome that the choice probe keeps, which readChoiceProbe gives, and
  // the answer that a run of the probe gives. A run replaces the kept outcome.
  probeKept: undefined as unknown,
  probeRun: undefined as unknown,
}));

vi.mock("./bench-manager.js", () => ({
  getBench: vi.fn((projectId: string, benchId: number) =>
    hoisted.bench?.projectId === projectId && hoisted.bench.id === benchId
      ? hoisted.bench
      : undefined,
  ),
  isBenchLive: vi.fn(() => true),
  whenWorkspaceProvisioned: vi.fn(async () => undefined),
}));

vi.mock("./terminal.js", () => ({
  getSession: vi.fn((id: string) =>
    hoisted.live.has(id) ? { id, status: "live" } : { id, status: "exited" },
  ),
  createAgentSession: vi.fn(),
}));

vi.mock("./state.js", async (importOriginal) => ({
  loadSettings: vi.fn(() => ({ jigs: {} })),
  getProjectPermissions: vi.fn(() => ({ allow: [], deny: [], ask: [] })),
  updateBench: vi.fn(),
  toPersistedBench: (await importOriginal<typeof import("./state.js")>()).toPersistedBench,
}));

vi.mock("./project-registry.js", () => ({ getProject: vi.fn(() => undefined) }));
vi.mock("./notification.js", () => ({ createNotification: vi.fn() }));

vi.mock("./delivery-token-registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./delivery-token-registry.js")>()),
  mintDeliveryToken: vi.fn(() => "token-1"),
}));

vi.mock("./agent-plugin-registry.js", () => ({
  listAgents: vi.fn(() => hoisted.agents),
  resolveAgent: vi.fn((pluginId: string) =>
    hoisted.agents.some((m) => m.id === pluginId)
      ? { pluginId, manifest: {}, connection: {} }
      : { reason: "not-installed", pluginId },
  ),
  isAgentNotAvailable: (value: object) => "reason" in value,
  describeAgentNotAvailable: () => "not available",
}));

vi.mock("./agent-probe-runner.js", () => ({
  readChoiceProbe: vi.fn(() => hoisted.probeKept),
  refreshChoiceProbes: vi.fn(async () => {
    hoisted.probeKept = hoisted.probeRun;
    return hoisted.probeRun === undefined ? {} : { model: hoisted.probeRun };
  }),
}));

import * as stateService from "./state.js";
import { refreshChoiceProbes } from "./agent-probe-runner.js";
import { mintDeliveryToken } from "./delivery-token-registry.js";
import { makeSpecBench } from "../test/fixtures.js";
import { selectHost } from "@roubo/shared/delivery-v3/selectors/host";
import { readBenchDeliveryView } from "./delivery-v3/record-service.js";
import deliveryRouter from "../routes/delivery.js";
import agentParamsRouter from "../routes/delivery-v3-agent-params.js";
import {
  DeliveryAgentParamUndeclaredError,
  DeliveryLaunchBlockedError,
  deliveryLaunchPrompt,
  launchDeliverySession,
  resetDeliveryLaunchExecutor,
  setDeliveryLaunchExecutor,
  type DeliveryLaunchRequest,
} from "./delivery-session-launcher.js";

const SLUG = "fixture-spec";
const here = path.dirname(fileURLToPath(import.meta.url));
const OLD_RECORD = path.resolve(here, "../../shared/__fixtures__/delivery-record.json");
const V3_RECORD = path.resolve(
  here,
  "../../shared/delivery-v3/fixtures/delivery-record.running.valid.json",
);

// The delivery agent of the bench, which declares the models A and B and the
// efforts medium and high.
const AGENT: PluginManifest = {
  id: "agent-x",
  name: "Agent X",
  version: "1.0.0",
  kind: "agent",
  configSchema: {
    type: "object",
    properties: {
      model: { type: "string", enum: ["model-a", "model-b"] },
      effort: { type: "string", enum: ["medium", "high"] },
    },
  },
} as unknown as PluginManifest;

let workspace: string;
let launches: DeliveryLaunchRequest[];
let app: express.Express;
let deliveryId: string;
const base = "/api/projects/demo/benches/4/delivery";

// Writes the v3 record with the last beat `seconds` ago.
function writeRecord(seconds: number): void {
  const record = JSON.parse(fs.readFileSync(V3_RECORD, "utf8")) as {
    delivery_id: string;
    spec_slug: string;
    host: { run_seen_at: string };
  };
  record.spec_slug = SLUG;
  record.host.run_seen_at = new Date(Date.now() - seconds * 1000).toISOString();
  deliveryId = record.delivery_id;
  fs.writeFileSync(
    path.join(workspace, ".specifications", SLUG, DELIVERY_RECORD_FILE),
    `${JSON.stringify(record, null, 2)}\n`,
  );
}

function specBench(overrides: Partial<Bench> = {}): Bench {
  const bench = makeSpecBench(workspace, {
    deliveryAgentPluginId: AGENT.id,
    ...overrides,
  });
  hoisted.bench = bench;
  return bench;
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "dcb-wu-011-"));
  fs.mkdirSync(path.join(workspace, ".specifications", SLUG), { recursive: true });
  launches = [];
  hoisted.live = new Set();
  hoisted.agents = [AGENT];
  vi.clearAllMocks();
  hoisted.probeKept = undefined;
  hoisted.probeRun = undefined;
  setDeliveryLaunchExecutor({
    launch: async (req) => {
      launches.push(req);
      const sessionId = `session-${launches.length + 1}`;
      // The executor starts a terminal session, which runs until it ends.
      hoisted.live.add(sessionId);
      return { sessionId };
    },
  });
  app = express();
  app.use(express.json());
  app.use("/api/projects", deliveryRouter);
  app.use("/api/projects", agentParamsRouter);
});

afterEach(() => {
  resetDeliveryLaunchExecutor();
  hoisted.bench = undefined;
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("DCB-TC-097: start a stopped host again from the bench", () => {
  it("dcb_tc_097 the relaunch of an ended host with a last beat 121 seconds old starts one session in the workspace that resumes the delivery", async () => {
    // The host session in Roubo has ended.
    const bench = specBench({ deliverySessionId: "session-1" });
    writeRecord(121);

    const res = await request(app).post(`${base}/resume`);

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ resume: deliveryId, sessionId: "session-2" });
    expect(launches).toHaveLength(1);
    const launch = launches[0];
    if (launch === undefined) throw new Error("no launch");
    expect(launch.workspacePath).toBe(workspace);
    // A prefix of plain text: the delivery id comes from the record, so it is
    // compared as text and never read as a pattern.
    const prompt = `Use the skill /product-dev:deliver-spec to resume the delivery ${deliveryId} of the spec ${SLUG}.`;
    expect(deliveryLaunchPrompt(launch).slice(0, prompt.length)).toBe(prompt);
    expect(bench.deliverySessionId).toBe("session-2");
  });
});

describe("DCP-TC-093: one skill name", () => {
  it("DCP-TC-093 names /product-dev:deliver-spec in each launch prompt, and starts no session for a record of the old contract", async () => {
    const bench = specBench();
    const promptOf = async (options: { resume?: string }): Promise<string> => {
      await launchDeliverySession(bench, options);
      const launch = launches.at(-1);
      if (launch === undefined) throw new Error("no launch");
      // The host stops, so the next launch can start.
      hoisted.live.clear();
      return deliveryLaunchPrompt(launch);
    };

    // Step 1: a new delivery, a relaunch with no record, and a relaunch with a
    // record of contract 3.
    expect(await promptOf({})).toMatch(
      /^Use the skill \/product-dev:deliver-spec to deliver the spec fixture-spec\./,
    );
    expect(await promptOf({ resume: "delivery-a" })).toMatch(
      /^Use the skill \/product-dev:deliver-spec to resume the delivery delivery-a of the spec /,
    );
    writeRecord(121);
    expect(await promptOf({ resume: deliveryId })).toMatch(
      /^Use the skill \/product-dev:deliver-spec to resume the delivery /,
    );

    // Step 2: a record of the old contract that is not complete.
    launches = [];
    fs.copyFileSync(
      OLD_RECORD,
      path.join(workspace, ".specifications", SLUG, DELIVERY_RECORD_FILE),
    );
    const res = await request(app).post(`${base}/resume`);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "DELIVERY_OLD_CONTRACT", state: "running" });
    expect(launches).toHaveLength(0);
  });
});

describe("DCB-TC-103: run one host session for each bench", () => {
  it("dcb_tc_103 the API refuses the relaunch while the session of the bench is live, and starts no second session", async () => {
    // The session is live in Roubo, and its last beat is 130 seconds old.
    specBench({ deliverySessionId: "session-1" });
    hoisted.live.add("session-1");
    writeRecord(130);

    const res = await request(app).post(`${base}/resume`);

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "DELIVERY_SESSION_LIVE", sessionId: "session-1" });
    expect(launches).toHaveLength(0);
    expect(mintDeliveryToken).not.toHaveBeenCalled();
  });

  it("dcb_tc_103 the launcher itself refuses a second session while the first one runs", async () => {
    const bench = specBench({ deliverySessionId: "session-1" });
    hoisted.live.add("session-1");
    writeRecord(130);

    await expect(launchDeliverySession(bench, { resume: deliveryId })).rejects.toBeInstanceOf(
      DeliveryLaunchBlockedError,
    );
    expect(launches).toHaveLength(0);
  });

  it("dcb_tc_103 two relaunches at once start one session", async () => {
    specBench({ deliverySessionId: "session-1" });
    writeRecord(121);

    const [first, second] = await Promise.all([
      request(app).post(`${base}/resume`),
      request(app).post(`${base}/resume`),
    ]);

    expect([first.status, second.status].sort()).toEqual([202, 409]);
    expect(launches).toHaveLength(1);
  });
});

describe("DCB-TC-106: change the model and the effort before a relaunch", () => {
  it("dcb_tc_106 a relaunch with no change starts with the kept model A", async () => {
    specBench({ deliverySessionId: "session-1", deliveryAgentParams: { model: "model-a" } });
    writeRecord(121);

    const res = await request(app).post(`${base}/resume`);

    expect(res.status).toBe(202);
    expect(launches.at(-1)?.agentParams).toEqual({ model: "model-a" });
  });

  it("dcb_tc_106 the model B and the effort high, written first, start the next session, and the bench keeps them for the relaunch after it", async () => {
    const bench = specBench({
      deliverySessionId: "session-1",
      deliveryAgentParams: { model: "model-a" },
    });
    writeRecord(121);

    const put = await request(app)
      .put(`${base}/agent-params`)
      .send({ model: "model-b", effort: "high" });
    expect(put.status).toBe(200);
    expect(bench.deliveryAgentParams).toEqual({ model: "model-b", effort: "high" });
    expect(stateService.updateBench).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryAgentParams: { model: "model-b", effort: "high" } }),
    );

    const first = await request(app).post(`${base}/resume`);
    expect(first.status).toBe(202);
    expect(launches.at(-1)?.agentParams).toEqual({ model: "model-b", effort: "high" });

    // The host stops again: the next relaunch keeps the choice.
    hoisted.live.clear();
    const again = await request(app).post(`${base}/resume`);
    expect(again.status).toBe(202);
    expect(launches).toHaveLength(2);
    expect(launches.at(-1)?.agentParams).toEqual({ model: "model-b", effort: "high" });
  });
});

describe("DCB-TC-107: a kept model that the agent plugin no longer declares", () => {
  it("dcb_tc_107 the relaunch answers the error of the plugin and starts no session", async () => {
    specBench({
      deliverySessionId: "session-1",
      deliveryAgentParams: { model: "model-gone", effort: "high" },
    });
    writeRecord(121);

    const res = await request(app).post(`${base}/resume`);

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: "AGENT_PARAM_UNDECLARED",
      error:
        "The agent plugin Agent X no longer declares the model 'model-gone'. Choose one of model-a, model-b.",
      agentPluginId: "agent-x",
      field: "model",
      value: "model-gone",
      declared: ["model-a", "model-b"],
    });
    expect(launches).toHaveLength(0);
    expect(mintDeliveryToken).not.toHaveBeenCalled();
  });

  it("dcb_tc_107 an agent that declares no model at all refuses the kept model too", async () => {
    hoisted.agents = [{ ...AGENT, configSchema: { type: "object", properties: {} } }];
    const bench = specBench({ deliveryAgentParams: { model: "model-a" } });
    writeRecord(121);

    const err = await launchDeliverySession(bench, { resume: deliveryId }).catch(
      (error: unknown) => error,
    );

    expect(err).toBeInstanceOf(DeliveryAgentParamUndeclaredError);
    expect((err as Error).message).toBe(
      "The agent plugin Agent X no longer declares the model 'model-a', and declares no model to choose.",
    );
    expect(launches).toHaveLength(0);
  });

  it("dcb_tc_107 once the operator chooses a declared model, the relaunch starts with it", async () => {
    specBench({ deliveryAgentParams: { model: "model-gone" } });
    writeRecord(121);

    const put = await request(app).put(`${base}/agent-params`).send({ model: "model-b" });
    expect(put.status).toBe(200);
    const res = await request(app).post(`${base}/resume`);

    expect(res.status).toBe(202);
    expect(launches.at(-1)?.agentParams).toEqual({ model: "model-b" });
  });

  describe("an agent whose models come from a choice probe", () => {
    const PROBED = {
      ...AGENT,
      id: "agent-probed",
      name: "Agent Probed",
      configSchema: { type: "object", properties: { model: { type: "string" } } },
      choiceProbes: { model: { command: "agent-cli", args: ["--list-models"], parse: "lines" } },
    } as unknown as PluginManifest;

    const FAILED = { status: "failed", reason: "the command exited with 1", at: Date.now() };
    const LISTS_GPT_6 = {
      status: "ok",
      value: [
        { value: "gpt-6", label: "GPT 6" },
        { value: "gpt-6-mini", label: "GPT 6 mini" },
      ],
      at: Date.now(),
    };

    it("dcb_tc_107 the launch runs the probe, so a model that no screen read for a minute still refuses the start", async () => {
      hoisted.agents = [PROBED];
      // No screen read the agents list in the last minute, so the probe keeps
      // no answer, and a run of it lists other models now.
      hoisted.probeKept = undefined;
      hoisted.probeRun = LISTS_GPT_6;
      specBench({ deliveryAgentPluginId: PROBED.id, deliveryAgentParams: { model: "gpt-5" } });
      writeRecord(121);

      const res = await request(app).post(`${base}/resume`);

      expect(vi.mocked(refreshChoiceProbes)).toHaveBeenCalledWith(
        PROBED.id,
        PROBED.choiceProbes,
        undefined,
      );
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        code: "AGENT_PARAM_UNDECLARED",
        value: "gpt-5",
        declared: ["gpt-6", "gpt-6-mini"],
      });
      expect(launches).toHaveLength(0);
    });

    it("dcb_tc_107 the check reads the outcome of the run, even when the kept answer expired since", async () => {
      hoisted.agents = [PROBED];
      // The run took a success from the cache that passed the TTL while a
      // slower field ran, so the probe keeps no answer to read after the run.
      vi.mocked(refreshChoiceProbes).mockImplementationOnce(async () => ({
        model: LISTS_GPT_6 as never,
      }));
      specBench({ deliveryAgentPluginId: PROBED.id, deliveryAgentParams: { model: "gpt-5" } });
      writeRecord(121);

      const res = await request(app).post(`${base}/resume`);

      expect(hoisted.probeKept).toBeUndefined();
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: "AGENT_PARAM_UNDECLARED", value: "gpt-5" });
      expect(launches).toHaveLength(0);
    });

    it("dcb_tc_103 an attach handout is refused while a relaunch waits on the probe", async () => {
      hoisted.agents = [PROBED];
      let answer: (outcomes: Record<string, never>) => void = () => undefined;
      vi.mocked(refreshChoiceProbes).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
      const bench = specBench({
        deliveryAgentPluginId: PROBED.id,
        deliveryAgentParams: { model: "gpt-5" },
        deliverySessionId: "session-1",
      });
      writeRecord(121);

      const launch = launchDeliverySession(bench, { resume: deliveryId });
      await vi.waitFor(() => expect(vi.mocked(refreshChoiceProbes)).toHaveBeenCalled());
      const attach = await request(app).post(`${base}/attach`);
      answer({ model: FAILED as never });
      await launch;

      // The launch had marked the bench before it waited, so the handout found
      // it starting: it minted no token and kept the session of the launch.
      expect(attach.status).toBe(409);
      expect(attach.body).toMatchObject({ code: "DELIVERY_SESSION_LIVE" });
      expect(mintDeliveryToken).toHaveBeenCalledTimes(1);
      expect(launches).toHaveLength(1);
      expect(bench.deliverySessionId).toBe("session-2");
    });

    it("dcb_tc_107 a kept model still starts the host while a run of the probe fails", async () => {
      hoisted.agents = [PROBED];
      hoisted.probeRun = FAILED;
      specBench({ deliveryAgentPluginId: PROBED.id, deliveryAgentParams: { model: "gpt-5" } });
      writeRecord(121);

      const res = await request(app).post(`${base}/resume`);

      expect(res.status).toBe(202);
      expect(launches.at(-1)?.agentParams).toEqual({ model: "gpt-5" });
    });

    it("dcb_tc_106 the dialog writes the kept model of a failed probe and the host starts with it", async () => {
      hoisted.agents = [PROBED];
      hoisted.probeRun = FAILED;
      specBench({ deliveryAgentPluginId: PROBED.id, deliveryAgentParams: { model: "gpt-5" } });
      writeRecord(121);

      const put = await request(app).put(`${base}/agent-params`).send({ model: "gpt-5" });
      expect(put.status).toBe(200);
      const res = await request(app).post(`${base}/resume`);

      expect(res.status).toBe(202);
      expect(launches.at(-1)?.agentParams).toEqual({ model: "gpt-5" });
    });

    it("dcb_tc_106 the dialog cannot keep a model that a run of the probe does not list", async () => {
      hoisted.agents = [PROBED];
      hoisted.probeKept = undefined;
      hoisted.probeRun = LISTS_GPT_6;
      specBench({ deliveryAgentPluginId: PROBED.id });
      writeRecord(121);

      const put = await request(app).put(`${base}/agent-params`).send({ model: "gpt-5" });

      expect(put.status).toBe(400);
      expect(put.body).toMatchObject({ code: "INVALID_AGENT_PARAMS", field: "model" });
    });

    it("dcb_tc_107 a fresh answer of the probe that no longer lists the kept model refuses the start", async () => {
      hoisted.agents = [PROBED];
      hoisted.probeKept = LISTS_GPT_6;
      hoisted.probeRun = LISTS_GPT_6;
      specBench({ deliveryAgentPluginId: PROBED.id, deliveryAgentParams: { model: "gpt-5" } });
      writeRecord(121);

      const res = await request(app).post(`${base}/resume`);

      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        code: "AGENT_PARAM_UNDECLARED",
        value: "gpt-5",
        declared: ["gpt-6", "gpt-6-mini"],
      });
      expect(launches).toHaveLength(0);
    });
  });
});

describe("DCB-TC-104: a host that takes the attach token after the session in Roubo ended", () => {
  it("dcb_tc_104 the handout forgets the ended session, so the fresh beats show a host outside Roubo", async () => {
    const bench = specBench({ deliveryBindMode: "attach", deliverySessionId: "session-1" });
    writeRecord(5);

    const res = await request(app).post(`${base}/attach`);

    expect(res.status).toBe(201);
    expect(bench.deliverySessionId).toBeUndefined();
    const view = readBenchDeliveryView(bench);
    if (view.contract !== "v3") throw new Error("no v3 view");
    expect(view.session).toEqual({ id: null, state: "none", attention: null });
    expect(selectHost(view.record, view.session, view.now).place).toBe("outside");
  });

  it("dcb_tc_104 the handout keeps a live session of the bench, and refuses", async () => {
    hoisted.live.add("session-1");
    const bench = specBench({ deliveryBindMode: "attach", deliverySessionId: "session-1" });
    writeRecord(5);

    const res = await request(app).post(`${base}/attach`);

    expect(res.status).toBe(409);
    expect(bench.deliverySessionId).toBe("session-1");
  });
});
