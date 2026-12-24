import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPluginState, ResolvedAgentPreset } from "@roubo/shared";

// A probe is a process. Each one runs, until a test says what it gives.
vi.mock("../services/probe-spawn.js", { spy: true });

import router from "./agents.js";
import { DETECTION_TTL_MS, resetProbeRunnerCache } from "../services/agent-probe-runner.js";
import { probeAgentVersion, resetAgentVersionProbeCache } from "../services/agent-version-probe.js";
import { removeConsent, upsertConsent } from "../services/plugin-consent-state.js";
import { spawnProbe } from "../services/probe-spawn.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import {
  installListingCommand,
  LISTED_MODEL,
  LISTING_AGENT,
  useLiveAgents,
} from "../test/live-agents.js";

const app = appWith("/api/agents", router);
const agentsDir = path.join(state.getRouboDir(), "agents");

const closed = <T extends object>(properties: T) => ({
  type: "object",
  additionalProperties: false,
  properties,
});
const CLAUDE_SCHEMA = closed({ model: { type: "string", enum: ["sonnet", "opus"] } });
// As the shipped plugins do, it leaves `additionalProperties` out.
const CODEX_SCHEMA = {
  type: "object",
  properties: { reasoningEffort: { type: "string", enum: ["low", "high"] } },
};
const WINDOW = { minVersion: "2.1.111", testedCeiling: "2.1.205" };
const GUIDANCE = {
  install: { command: "acme-installer", url: "https://example.com/install" },
  update: { command: "acme update" },
};

async function agents(): Promise<AgentPluginState[]> {
  return (await request(app).get("/api/agents").expect(200)).body.agents;
}

async function agentOf(id: string): Promise<AgentPluginState> {
  const agent = (await agents()).find((entry) => entry.id === id);
  if (!agent) throw new Error(`${id} is not listed`);
  return agent;
}

it("AP-TC-012 GET /api/agents gives an empty list when no agent plugin is installed", async () => {
  expect(await agents()).toEqual([]);
});

describe("with agents", () => {
  installListingCommand();
  useLiveAgents([
    { id: "claude-code", name: "Claude Code", configSchema: CLAUDE_SCHEMA },
    { id: "codex-cli", name: "Codex CLI", configSchema: CODEX_SCHEMA },
    {
      id: "acme-agent",
      name: "Acme",
      configSchema: closed({ mode: { type: "string", enum: ["plan", "auto"] } }),
      agentCompatibility: WINDOW,
      agentInstallGuidance: GUIDANCE,
    },
    {
      ...LISTING_AGENT,
      agentCompatibility: {
        ...WINDOW,
        probe: {
          command: LISTING_AGENT.choiceProbes.model.command,
          args: ["2.1.180"],
          parse: "semver",
        },
      },
    },
  ]);

  beforeEach(() => {
    fs.rmSync(agentsDir, { recursive: true, force: true });
    state.saveSettings({ theme: "dark" });
    upsertConsent("cursor-cli", []);
    resetAgentVersionProbeCache();
    resetProbeRunnerCache();
    vi.mocked(spawnProbe).mockReset();
    // A read starts its probes in the background: they end with the test.
    return () => Promise.allSettled(vi.mocked(spawnProbe).mock.results.map(({ value }) => value));
  });

  describe("GET /api/agents", () => {
    it("AP-TC-004 gives each agent with its own schema and its saved config", async () => {
      await request(app)
        .put("/api/agents/claude-code/config")
        .send({ config: { model: "opus" } })
        .expect(200);
      const list = await agents();
      expect(list.map(({ id }) => id).sort()).toEqual([
        "acme-agent",
        "claude-code",
        "codex-cli",
        "cursor-cli",
      ]);
      expect(list.find(({ id }) => id === "claude-code")).toEqual({
        id: "claude-code",
        name: "Claude Code",
        version: "1.0.0",
        description: "A test plugin",
        configSchema: CLAUDE_SCHEMA,
        config: { model: "opus" },
        unavailable: null,
      });
      expect(list.find(({ id }) => id === "codex-cli")).toMatchObject({
        configSchema: CODEX_SCHEMA,
        config: {},
      });
    });

    it("gives the install and the update step of the manifest (APCC-NFR-003)", async () => {
      expect((await agentOf("acme-agent")).installGuidance).toEqual(GUIDANCE);
    });

    it("names what blocks an agent, and starts no probe for it", async () => {
      removeConsent("cursor-cli");
      const agent = await agentOf("cursor-cli");
      expect(agent).toMatchObject({
        unavailable: {
          reason: "not-consented",
          message: expect.stringMatching(/^Agent plugin "cursor-cli" has not been consented/),
        },
        compatibility: { ...WINDOW, status: "unknown" },
        choiceProbes: { model: { state: "loading" } },
      });
      expect(spawnProbe).not.toHaveBeenCalled();
    });
  });

  describe("the version of an agent (AP-TC-113, AP-TC-114)", () => {
    it("AP-TC-114 is not known until a launch has asked for it, and then has a verdict", async () => {
      const read = async () => (await agentOf("acme-agent")).compatibility;
      expect(await read()).toEqual({ ...WINDOW, status: "unknown" });

      await probeAgentVersion("acme-agent", "/bin/echo", {
        ...WINDOW,
        args: ["2.1.207"],
        parse: "semver",
      });
      expect(await read()).toMatchObject({
        detectedVersion: "2.1.207",
        status: "above-tested-ceiling",
      });
    });

    it("AP-TC-113 comes from the probe of the manifest with no launch", async () => {
      await vi.waitFor(async () =>
        expect((await agentOf("cursor-cli")).compatibility).toMatchObject({
          detectedVersion: "2.1.180",
          status: "within-tested-range",
        }),
      );
    });
  });

  describe("the choices that the CLI of an agent gives (#1268, APCC-TC-002, APCC-TC-024)", () => {
    const { model: DECLARED, effort } = LISTING_AGENT.configSchema.properties;
    const lists = () =>
      vi.mocked(spawnProbe).mock.calls.filter(([, args]) => args[0] !== "2.1.180").length;

    async function readModel() {
      const { choiceProbes, configSchema } = await agentOf("cursor-cli");
      const { properties } = configSchema as typeof LISTING_AGENT.configSchema;
      return { probe: choiceProbes?.model, model: properties.model };
    }

    const settled = (probeState: "resolved" | "failed") =>
      vi.waitFor(async () => {
        const read = await readModel();
        expect(read.probe?.state).toBe(probeState);
        return read;
      });

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      return () => vi.useRealTimers();
    });

    it("load once, and then have the shape of a list of the schema", async () => {
      expect(await readModel()).toEqual({ probe: { state: "loading" }, model: DECLARED });
      const { model } = await settled("resolved");
      expect(model).toEqual(LISTED_MODEL);
      expect(Object.keys(model).sort()).toEqual(Object.keys(effort).sort());
      expect(await readModel()).toMatchObject({ probe: { state: "resolved" } });
      expect(lists()).toBe(1);
    });

    // The first read after the window must not answer with the old list. It
    // reports loading, which is what keeps the client polling on this open.
    it.each([
      {
        gives: "the new list",
        output: { code: 0, stdout: "m-gamma - Gamma", stderr: "" },
        probe: { state: "resolved" },
        model: { ...DECLARED, oneOf: [{ const: "m-gamma", title: "Gamma" }] },
      },
      {
        gives: "the cause of a failure",
        output: { code: 1, stdout: "", stderr: "offline" },
        probe: {
          state: "failed",
          cause: "probe-error",
          reason: expect.stringContaining("offline"),
        },
        model: DECLARED,
      },
    ] as const)(
      "load again after a time, and then give $gives",
      async ({ output, probe, model }) => {
        await settled("resolved");
        vi.setSystemTime(Date.now() + DETECTION_TTL_MS + 1000);
        vi.mocked(spawnProbe).mockResolvedValue(output);
        expect(await readModel()).toEqual({ probe: { state: "loading" }, model: DECLARED });
        expect(await settled(probe.state)).toEqual({ probe, model });
      },
    );
  });

  // #1084: the client never resolves a preset itself, so these tests are about
  // the fields that it reads, and mostly the advisory `degraded` block.
  describe("GET /api/agents/presets", () => {
    const PLAN = "__builtin_agent_plan__";
    const BUILT_IN = ["__builtin_agent__", PLAN, "__builtin_agent_auto__"];

    async function presets(defaultAgentPluginId: string, tools = {}) {
      state.saveSettings({
        theme: "dark",
        jigs: { autoInject: true, autoExecute: true, defaultAgentPluginId },
        ...tools,
      });
      const res = await request(app).get("/api/agents/presets").expect(200);
      return res.body.presets as ResolvedAgentPreset[];
    }

    it("gives the built-in presets and then the ones of the app", async () => {
      const agentTools = [{ id: "at-1", name: "Deep work", agent: "claude-code" }];
      const list = await presets("claude-code", { agentTools });
      expect(list.map(({ id, source }) => [id, source])).toEqual([
        ...BUILT_IN.map((id) => [id, "builtin"]),
        ["at-1", "app"],
      ]);
    });

    // One schema refuses the param, and the other does not name it (#1149).
    it.each([
      ["refuses", "claude-code", "Claude Code"],
      ["does not name", "codex-cli", "Codex CLI"],
    ])(
      "tells which param a built-in preset loses when the schema %s it",
      async (_case, id, name) => {
        const list = await presets(id);
        const plan = list.find((preset) => preset.id === PLAN);
        expect(plan).toMatchObject({ params: {}, degraded: { droppedParams: ["mode"] } });
        expect(plan?.degraded?.message).toMatch(/Agent \(Plan\).*mode/);
        expect(plan?.degraded?.message).toContain(name);
        expect(plan).not.toHaveProperty("unresolved");
        expect(list.find((preset) => preset.id === BUILT_IN[0])).not.toHaveProperty("degraded");
      },
    );

    it("keeps the params that the schema of the agent takes", async () => {
      const list = await presets("acme-agent");
      expect(list.filter((preset) => preset.degraded)).toEqual([]);
      expect(list.find((preset) => preset.id === PLAN)?.params).toEqual({ mode: "plan" });
    });
  });

  describe("the config of an agent", () => {
    const read = async (id: string) =>
      (await request(app).get(`/api/agents/${id}/config`).expect(200)).body;
    const put = (id: string, body: object) =>
      request(app).put(`/api/agents/${id}/config`).send(body);

    it("AP-TC-009 is saved for each agent on its own", async () => {
      for (const [pluginId, config] of [
        ["claude-code", { model: "opus" }],
        ["codex-cli", { reasoningEffort: "low" }],
        ["claude-code", { model: "sonnet" }],
      ] as const) {
        const res = await put(pluginId, { config }).expect(200);
        expect(res.body).toEqual({ pluginId, config });
      }
      expect(await read("claude-code")).toEqual({
        pluginId: "claude-code",
        config: { model: "sonnet" },
      });
      expect(await read("codex-cli")).toEqual({
        pluginId: "codex-cli",
        config: { reasoningEffort: "low" },
      });
    });

    it("AP-TC-011 is refused with the field and its values when a value is not one of them", async () => {
      const res = await put("claude-code", { config: { model: "gpt-5" } }).expect(400);
      expect(res.body.fieldErrors).toEqual([
        { path: "model", message: "Must be one of: sonnet, opus" },
      ]);
      expect((await read("claude-code")).config).toEqual({});
    });

    it("AP-TC-003 is held against the schema of its own agent", async () => {
      await put("claude-code", { config: { reasoningEffort: "high" } }).expect(400);
      const res = await put("codex-cli", { config: { reasoningEffort: "high" } }).expect(200);
      expect(res.body.config).toEqual({ reasoningEffort: "high" });
    });

    it("is refused with 400 for a body with no config", async () => {
      const res = await put("claude-code", { model: "opus" }).expect(400);
      expect(res.body.error).toBe("Invalid body: { config: object } required");
    });

    it("answers 500 when it cannot be saved", async () => {
      fs.writeFileSync(agentsDir, "not a folder");
      const res = await put("claude-code", { config: { model: "opus" } }).expect(500);
      expect(res.body.error).toMatch(/EEXIST|ENOTDIR/);
    });

    it.each([
      [400, "Not_An_Id", "Invalid plugin id"],
      [404, "nope", "Unknown agent plugin: nope"],
    ])("answers %i for the id %s", async (status, id, error) => {
      const got = await request(app).get(`/api/agents/${id}/config`).expect(status);
      expect(got.body).toEqual({ error });
      const saved = await put(id, { config: {} }).expect(status);
      expect(saved.body).toEqual({ error });
    });
  });
});
