import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectAgentState } from "@roubo/shared";

// A probe is a process: each one runs, and a test can see that none did.
vi.mock("../services/probe-spawn.js", { spy: true });

import router from "./project-agents.js";
import { saveAgentConfig } from "../services/agent-overrides.js";
import { resetProbeRunnerCache } from "../services/agent-probe-runner.js";
import { saveProjectAgentOverride } from "../services/agent-project-overrides.js";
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
import { useLiveProjects } from "../test/live-projects.js";

const live = useLiveProjects();
const app = appWith("/api/projects", router);
const url = "/api/projects/project-1/agents";
const agentsDir = path.join(state.getRouboDir(), "agents");

const closed = (properties: object, required: string[] = []) => ({
  type: "object",
  additionalProperties: false,
  required,
  properties,
});
const CLAUDE_SCHEMA = closed({
  model: { type: "string", enum: ["sonnet", "opus", "haiku"] },
  effort: { type: "string", enum: ["low", "high"] },
  mode: { type: "string", enum: ["plan", "auto"] },
});
const APP_DEFAULTS = { model: "opus", effort: "high", mode: "plan" };

async function read(): Promise<{ agents: ProjectAgentState[]; orphanedOverrides: object[] }> {
  return (await request(app).get(url).expect(200)).body;
}

async function agentOf(id: string): Promise<ProjectAgentState> {
  const agent = (await read()).agents.find((entry) => entry.id === id);
  if (!agent) throw new Error(`${id} is not listed`);
  return agent;
}

beforeEach(() => {
  live.addProject("project-1");
});

it("gives an empty list when no agent plugin is installed", async () => {
  expect(await read()).toEqual({ agents: [], orphanedOverrides: [] });
});

describe("with agents", () => {
  installListingCommand();
  useLiveAgents([
    { id: "claude-code", name: "Claude Code", configSchema: CLAUDE_SCHEMA },
    { id: "codex-cli", configSchema: closed({ effort: { type: "string", enum: ["low"] } }) },
    // A field that is required is the only way in which an agent is not configured.
    { id: "acme-agent", configSchema: closed({ apiKey: { type: "string" } }, ["apiKey"]) },
    LISTING_AGENT,
  ]);

  beforeEach(() => {
    fs.rmSync(agentsDir, { recursive: true, force: true });
    saveAgentConfig("claude-code", APP_DEFAULTS);
    upsertConsent(LISTING_AGENT.id, []);
    resetProbeRunnerCache();
    vi.mocked(spawnProbe).mockReset();
    // A read starts its probes in the background: they end with the test.
    return () => Promise.allSettled(vi.mocked(spawnProbe).mock.results.map(({ value }) => value));
  });

  const put = (id: string, body: object) => request(app).put(`${url}/${id}/config`).send(body);

  it("AP-TC-005 gives the config of the app with the overrides of the project over it", async () => {
    const effective = { ...APP_DEFAULTS, model: "sonnet" };
    const saved = await put("claude-code", { config: { model: "sonnet" } }).expect(200);
    expect(saved.body).toEqual({
      projectId: "project-1",
      pluginId: "claude-code",
      overrides: { model: "sonnet" },
      effective,
    });
    expect(await agentOf("claude-code")).toEqual({
      id: "claude-code",
      name: "Claude Code",
      version: "1.0.0",
      description: "A test plugin",
      configSchema: CLAUDE_SCHEMA,
      appDefaults: APP_DEFAULTS,
      overrides: { model: "sonnet" },
      effective,
      unavailable: null,
      misconfigured: null,
    });

    // An empty config clears each override (S004).
    const cleared = await put("claude-code", { config: {} }).expect(200);
    expect(cleared.body).toMatchObject({ overrides: {}, effective: APP_DEFAULTS });
    expect(await agentOf("claude-code")).toMatchObject({
      overrides: {},
      effective: APP_DEFAULTS,
    });
  });

  it("AP-TC-008 names the overrides of an agent that is not installed, and lists no such agent", async () => {
    saveProjectAgentOverride("project-1", "ghost-agent", { model: "sonnet" });
    const { agents, orphanedOverrides } = await read();
    expect(orphanedOverrides).toEqual([{ pluginId: "ghost-agent", reason: "not-installed" }]);
    expect(agents.map(({ id }) => id).sort()).toEqual([
      "acme-agent",
      "claude-code",
      "codex-cli",
      LISTING_AGENT.id,
    ]);
    expect(agents.find(({ id }) => id === "claude-code")?.effective).toEqual(APP_DEFAULTS);
  });

  it("AP-TC-038 names the field that keeps an agent from being configured", async () => {
    const agent = await agentOf("acme-agent");
    expect(agent.unavailable).toBeNull();
    expect(agent.misconfigured?.message).toContain("apiKey");
    await put("acme-agent", { config: { apiKey: "abc" } }).expect(200);
    expect((await agentOf("acme-agent")).misconfigured).toBeNull();
  });

  it("refuses a value that the schema of the agent does not have, and names the ones it has", async () => {
    const res = await put("claude-code", { config: { model: "gpt-5" } }).expect(400);
    expect(res.body.fieldErrors).toEqual([
      { path: "model", message: "Must be one of: sonnet, opus, haiku" },
    ]);
    await put("codex-cli", { config: { effort: "high" } }).expect(400);
    await put("claude-code", { config: { effort: "low" } }).expect(200);
    expect((await agentOf("codex-cli")).overrides).toEqual({});
    expect((await agentOf("claude-code")).overrides).toEqual({ effort: "low" });
  });

  it("answers 400 to a body with no config", async () => {
    const res = await put("claude-code", { model: "sonnet" }).expect(400);
    expect(res.body.error).toBe("Invalid body: { config: object } required");
  });

  it("answers 500 when an override cannot be saved", async () => {
    fs.writeFileSync(path.join(agentsDir, "project-1"), "not a folder");
    const res = await put("claude-code", { config: { model: "sonnet" } }).expect(500);
    expect(res.body.error).toMatch(/EEXIST|ENOTDIR/);
  });

  it.each([
    [404, "nope", "claude-code", "Project not found"],
    [400, "project-1", "Bad_Id", "Invalid plugin id"],
    [404, "project-1", "ghost-agent", "Unknown agent plugin: ghost-agent"],
  ])("answers %i to a save for %s and %s", async (status, projectId, pluginId, error) => {
    const res = await request(app)
      .put(`/api/projects/${projectId}/agents/${pluginId}/config`)
      .send({ config: { model: "sonnet" } })
      .expect(status);
    expect(res.body).toEqual({ error });
  });

  it("answers 404 to a list for a project that is not registered", async () => {
    const res = await request(app).get("/api/projects/nope/agents").expect(404);
    expect(res.body).toEqual({ error: "Project not found" });
  });

  describe("the choices that the command of an agent gives (#1273)", () => {
    const { id, configSchema } = LISTING_AGENT;

    it("load, and then are in the schema of the agent", async () => {
      expect(await agentOf(id)).toMatchObject({
        choiceProbes: { model: { state: "loading" } },
        configSchema,
      });
      await vi.waitFor(async () =>
        expect((await agentOf(id)).choiceProbes).toEqual({ model: { state: "resolved" } }),
      );
      expect((await agentOf(id)).configSchema).toEqual({
        ...configSchema,
        properties: { ...configSchema.properties, model: LISTED_MODEL },
      });
    });

    it("do not limit a save: the schema of the plugin does", async () => {
      await vi.waitFor(async () =>
        expect((await agentOf(id)).choiceProbes).toEqual({ model: { state: "resolved" } }),
      );
      await put(id, { config: { model: "custom-model" } }).expect(200);
      expect(await agentOf(id)).toMatchObject({
        overrides: { model: "custom-model" },
        misconfigured: null,
      });
    });

    it("do not load for an agent that the app refuses to run, and the list names the cause", async () => {
      removeConsent(id);
      expect(await agentOf(id)).toMatchObject({
        unavailable: {
          reason: "not-consented",
          message: expect.stringMatching(/^Agent plugin "cursor-cli" has not been consented/),
        },
        choiceProbes: { model: { state: "loading" } },
      });
      expect(spawnProbe).not.toHaveBeenCalled();
    });
  });
});
