import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import type { PluginManifest, ResolvedAgentPreset } from "@roubo/shared";

vi.mock("../services/agent-plugin-registry.js", () => ({
  listAgents: vi.fn(),
  resolveAgent: vi.fn(),
  isAgentNotAvailable: (value: unknown) =>
    typeof value === "object" && value !== null && "reason" in value,
  describeAgentNotAvailable: (n: { reason: string; pluginId: string }) =>
    `Agent plugin "${n.pluginId}" is ${n.reason}.`,
}));

vi.mock("../services/agent-overrides.js", async () => {
  const actual = await vi.importActual<typeof import("../services/agent-overrides.js")>(
    "../services/agent-overrides.js",
  );
  return {
    ...actual,
    getEffectiveAgentConfig: vi.fn(),
    saveAgentConfig: vi.fn(),
  };
});

// GET /presets runs the real preset service, so only the service's own
// boundaries are stubbed: the settings read (which supplies the default agent
// and the app-level presets) and the launch pipeline's default-agent resolution.
// Stubbing `listAgentPresets` itself would pin nothing, because the degrade the
// route exists to surface is produced inside it (#1084).
vi.mock("../services/state.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/state.js")>();
  return { ...actual, loadSettings: vi.fn() };
});

vi.mock("../services/agent-launch-pipeline.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/agent-launch-pipeline.js")>();
  return { ...actual, resolveLaunchAgentId: vi.fn() };
});

// The choice probe is mocked at its two route-facing calls, so a case can set
// each field's cached outcome directly and assert the warm without spawning. The
// runner itself (which the version probe also uses) stays real.
vi.mock("../services/agent-probe-runner.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/agent-probe-runner.js")>();
  return { ...actual, warmChoiceProbes: vi.fn(), readChoiceProbe: vi.fn() };
});

import router from "./agents.js";
import { loadSettings } from "../services/state.js";
import { resolveLaunchAgentId } from "../services/agent-launch-pipeline.js";
import * as registry from "../services/agent-plugin-registry.js";
import * as overrides from "../services/agent-overrides.js";
import { probeAgentVersion, resetAgentVersionProbeCache } from "../services/agent-version-probe.js";
import { resetAgentConfigValidatorCache } from "../services/agent-config-validator.js";
import { readChoiceProbe, warmChoiceProbes } from "../services/agent-probe-runner.js";

function app() {
  const a = express();
  a.use(express.json());
  a.use("/api/agents", router);
  return a;
}

const CLAUDE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: { model: { type: "string", enum: ["sonnet", "opus"] } },
};

const CODEX_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: { reasoningEffort: { type: "string", enum: ["low", "high"] } },
};

function manifest(id: string, name: string, configSchema: unknown): PluginManifest {
  return { id, name, version: "1.0.0", kind: "agent", configSchema } as PluginManifest;
}

const CLAUDE = manifest("claude-code", "Claude Code", CLAUDE_SCHEMA);
const CODEX = manifest("codex-cli", "Codex CLI", CODEX_SCHEMA);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(registry.listAgents).mockReturnValue([]);
  vi.mocked(registry.resolveAgent).mockImplementation(
    (pluginId: string) =>
      ({ pluginId, manifest: CLAUDE, connection: {} }) as ReturnType<typeof registry.resolveAgent>,
  );
  vi.mocked(overrides.getEffectiveAgentConfig).mockReturnValue({});
  vi.mocked(overrides.saveAgentConfig).mockImplementation((_id, config) => ({
    schemaVersion: 1,
    config,
  }));
  resetAgentVersionProbeCache();
});

describe("GET /api/agents", () => {
  it("returns a clean empty list when no agent plugin is installed (AP-TC-012)", async () => {
    const res = await request(app()).get("/api/agents");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ agents: [] });
  });

  it("returns each installed agent with its own schema and saved config (AP-TC-004)", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([CLAUDE, CODEX]);
    vi.mocked(overrides.getEffectiveAgentConfig).mockImplementation((id: string) =>
      id === "claude-code" ? { model: "opus" } : { reasoningEffort: "high" },
    );

    const res = await request(app()).get("/api/agents");
    expect(res.status).toBe(200);
    expect(res.body.agents).toHaveLength(2);
    expect(res.body.agents[0]).toMatchObject({
      id: "claude-code",
      name: "Claude Code",
      configSchema: CLAUDE_SCHEMA,
      config: { model: "opus" },
      unavailable: null,
    });
    expect(res.body.agents[1]).toMatchObject({
      id: "codex-cli",
      configSchema: CODEX_SCHEMA,
      config: { reasoningEffort: "high" },
    });
  });

  it("keeps an unresolvable agent visible with its blocker named", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([CLAUDE]);
    vi.mocked(registry.resolveAgent).mockReturnValue({
      reason: "not-consented",
      pluginId: "claude-code",
    });

    const res = await request(app()).get("/api/agents");
    expect(res.body.agents[0].unavailable).toEqual({
      reason: "not-consented",
      message: 'Agent plugin "claude-code" is not-consented.',
    });
  });
});

// #1084: the app-scoped resolved-preset list Settings reads. The point of
// the route is that the client never re-derives resolution, so these cases pin
// the fields it consumes, in particular the advisory `degraded` block.
describe("GET /api/agents/presets", () => {
  beforeEach(() => {
    // Compiled validators are memoised by manifest id and version, so a case
    // below that reuses an id with a different schema would otherwise validate
    // against the previous one.
    resetAgentConfigValidatorCache();
    vi.mocked(loadSettings).mockReturnValue({ theme: "dark" });
    vi.mocked(resolveLaunchAgentId).mockReturnValue("claude-code");
  });

  it("returns the built-ins followed by the app-level presets, with no project layer", async () => {
    vi.mocked(loadSettings).mockReturnValue({
      theme: "dark",
      agentTools: [{ id: "at-1", name: "Deep work", agent: "claude-code" }],
    });

    const res = await request(app()).get("/api/agents/presets");
    expect(res.status).toBe(200);
    expect(
      res.body.presets.map((preset: ResolvedAgentPreset) => [preset.id, preset.source]),
    ).toEqual([
      ["__builtin_agent__", "builtin"],
      ["__builtin_agent_plan__", "builtin"],
      ["__builtin_agent_auto__", "builtin"],
      ["at-1", "app"],
    ]);
    expect(
      res.body.presets.some((preset: ResolvedAgentPreset) => preset.source === "project"),
    ).toBe(false);
  });

  it("reports a built-in that degraded, naming the dropped params", async () => {
    // Claude Code's schema closes `additionalProperties` and never declares
    // `mode`, so the two mode-setting built-ins drop it and launch as plain
    // agents. Advisory, so neither is `unresolved`.
    const res = await request(app()).get("/api/agents/presets");
    expect(res.status).toBe(200);
    const presets = res.body.presets as ResolvedAgentPreset[];
    const plan = presets.find((preset) => preset.id === "__builtin_agent_plan__");
    expect(plan?.degraded?.droppedParams).toEqual(["mode"]);
    expect(plan?.degraded?.message).toContain("Agent (Plan)");
    expect(plan?.degraded?.message).toContain("mode");
    expect(plan?.unresolved).toBeUndefined();
    expect(plan?.params).toEqual({});
    // Plain `Agent` sets no params at all, so it has nothing to drop.
    expect(presets.find((preset) => preset.id === "__builtin_agent__")?.degraded).toBeUndefined();
  });

  // #1149: the shipped agent plugins leave `additionalProperties` unset,
  // so the drop above never fired for them and the route reported no degrade at
  // all. A schema that just omits `mode` now reads the same as one refusing it.
  it("reports the same degrade when the bound agent's schema merely omits the param", async () => {
    const omits = {
      ...manifest("codex-cli", "Codex CLI", {
        type: "object",
        properties: { reasoningEffort: { type: "string", enum: ["low", "high"] } },
      }),
      version: "3.0.0",
    } as PluginManifest;
    vi.mocked(registry.resolveAgent).mockImplementation(
      (pluginId: string) =>
        ({ pluginId, manifest: omits, connection: {} }) as ReturnType<typeof registry.resolveAgent>,
    );
    vi.mocked(resolveLaunchAgentId).mockReturnValue("codex-cli");

    const res = await request(app()).get("/api/agents/presets");
    expect(res.status).toBe(200);
    const presets = res.body.presets as ResolvedAgentPreset[];
    const plan = presets.find((preset) => preset.id === "__builtin_agent_plan__");
    expect(plan?.degraded?.droppedParams).toEqual(["mode"]);
    expect(plan?.degraded?.message).toContain("Agent (Plan)");
    expect(plan?.degraded?.message).toContain("mode");
    expect(plan?.degraded?.message).toContain("Codex CLI");
    expect(plan?.unresolved).toBeUndefined();
    expect(plan?.params).toEqual({});
    expect(presets.find((preset) => preset.id === "__builtin_agent__")?.degraded).toBeUndefined();
  });

  it("leaves a built-in unmarked when the bound agent accepts its params", async () => {
    // A distinct version, so this open schema gets its own memoised validator
    // rather than overwriting the closed CLAUDE one other cases rely on.
    const permissive = {
      ...manifest("claude-code", "Claude Code", {
        type: "object",
        properties: { mode: { type: "string", enum: ["plan", "auto"] } },
      }),
      version: "2.0.0",
    } as PluginManifest;
    vi.mocked(registry.resolveAgent).mockImplementation(
      (pluginId: string) =>
        ({ pluginId, manifest: permissive, connection: {} }) as ReturnType<
          typeof registry.resolveAgent
        >,
    );

    const res = await request(app()).get("/api/agents/presets");
    const presets = res.body.presets as ResolvedAgentPreset[];
    expect(presets.every((preset) => preset.degraded === undefined)).toBe(true);
    expect(presets.find((preset) => preset.id === "__builtin_agent_plan__")?.params).toEqual({
      mode: "plan",
    });
  });
});

describe("GET /api/agents/:id/config", () => {
  it("returns the saved config for an installed agent", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([CLAUDE]);
    vi.mocked(overrides.getEffectiveAgentConfig).mockReturnValue({ model: "opus" });

    const res = await request(app()).get("/api/agents/claude-code/config");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ pluginId: "claude-code", config: { model: "opus" } });
  });

  it("400s on a malformed plugin id", async () => {
    const res = await request(app()).get("/api/agents/Not_An_Id/config");
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid plugin id");
  });

  it("404s on an id that is not an installed agent plugin", async () => {
    const res = await request(app()).get("/api/agents/nope/config");
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Unknown agent plugin: nope");
  });
});

describe("PUT /api/agents/:id/config", () => {
  beforeEach(() => {
    vi.mocked(registry.listAgents).mockReturnValue([CLAUDE, CODEX]);
  });

  it("persists a valid config against the plugin's own file", async () => {
    const res = await request(app())
      .put("/api/agents/claude-code/config")
      .send({ config: { model: "opus" } });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ pluginId: "claude-code", config: { model: "opus" } });
    expect(overrides.saveAgentConfig).toHaveBeenCalledWith("claude-code", { model: "opus" });
  });

  it("rejects an out-of-enum value, naming the field and allowed values (AP-TC-011)", async () => {
    const res = await request(app())
      .put("/api/agents/claude-code/config")
      .send({ config: { model: "gpt-5" } });

    expect(res.status).toBe(400);
    expect(res.body.fieldErrors).toEqual([
      { path: "model", message: "Must be one of: sonnet, opus" },
    ]);
    expect(overrides.saveAgentConfig).not.toHaveBeenCalled();
  });

  it("validates against the addressed plugin's schema only (AP-TC-003)", async () => {
    // `reasoningEffort` is Codex's field, not Claude Code's.
    const rejected = await request(app())
      .put("/api/agents/claude-code/config")
      .send({ config: { reasoningEffort: "high" } });
    expect(rejected.status).toBe(400);

    const accepted = await request(app())
      .put("/api/agents/codex-cli/config")
      .send({ config: { reasoningEffort: "high" } });
    expect(accepted.status).toBe(200);
    expect(overrides.saveAgentConfig).toHaveBeenCalledWith("codex-cli", {
      reasoningEffort: "high",
    });
  });

  it("writes each plugin to its own id under interleaved saves (AP-TC-009)", async () => {
    await request(app())
      .put("/api/agents/claude-code/config")
      .send({ config: { model: "opus" } });
    await request(app())
      .put("/api/agents/codex-cli/config")
      .send({ config: { reasoningEffort: "low" } });
    await request(app())
      .put("/api/agents/claude-code/config")
      .send({ config: { model: "sonnet" } });

    expect(vi.mocked(overrides.saveAgentConfig).mock.calls).toEqual([
      ["claude-code", { model: "opus" }],
      ["codex-cli", { reasoningEffort: "low" }],
      ["claude-code", { model: "sonnet" }],
    ]);
  });

  it("400s on a body that is not { config: object }", async () => {
    const res = await request(app()).put("/api/agents/claude-code/config").send({ model: "opus" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid body: { config: object } required");
  });

  it("400s on a malformed plugin id before any write", async () => {
    const res = await request(app()).put("/api/agents/Bad_Id/config").send({ config: {} });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid plugin id");
    expect(overrides.saveAgentConfig).not.toHaveBeenCalled();
  });

  it("404s on an id that is not an installed agent plugin", async () => {
    const res = await request(app()).put("/api/agents/nope/config").send({ config: {} });
    expect(res.status).toBe(404);
  });
});

describe("GET /api/agents compatibility block (AP-TC-113, AP-TC-114)", () => {
  const PROBE = {
    args: ["--version"],
    parse: "semver" as const,
    minVersion: "2.1.111",
    testedCeiling: "2.1.205",
  };

  function withCompatibility(min?: string, ceiling?: string): PluginManifest {
    return {
      ...CLAUDE,
      agentCompatibility: {
        ...(min !== undefined && { minVersion: min }),
        ...(ceiling !== undefined && { testedCeiling: ceiling }),
      },
    } as PluginManifest;
  }

  it("renders the declared window with status unknown before any launch has probed", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([withCompatibility("2.1.111", "2.1.205")]);

    const res = await request(app()).get("/api/agents");

    expect(res.body.agents[0].compatibility).toEqual({
      minVersion: "2.1.111",
      testedCeiling: "2.1.205",
      status: "unknown",
    });
  });

  it("adds the detected version and its verdict once a probe has run, without re-probing", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([withCompatibility("2.1.111", "2.1.205")]);
    // A launch probed the CLI at some earlier point; the route reads the cache.
    await probeAgentVersion("claude-code", "/bin/echo", { ...PROBE, args: ["2.1.207"] });

    const res = await request(app()).get("/api/agents");

    expect(res.body.agents[0].compatibility).toMatchObject({
      detectedVersion: "2.1.207",
      testedCeiling: "2.1.205",
      status: "above-tested-ceiling",
    });
  });

  it("warms a detected version from the manifest probe, with no launch (AP-TC-113)", async () => {
    const manifest = {
      ...withCompatibility("2.1.111", "2.1.205"),
      agentCompatibility: {
        minVersion: "2.1.111",
        testedCeiling: "2.1.205",
        probe: { command: "/bin/echo", args: ["2.1.180"], parse: "semver" as const },
      },
    } as PluginManifest;
    vi.mocked(registry.listAgents).mockReturnValue([manifest]);

    // First read kicks the warm off in the background and answers from cache, so
    // the route never blocks on a spawn.
    await request(app()).get("/api/agents");
    await vi.waitFor(async () => {
      const res = await request(app()).get("/api/agents");
      expect(res.body.agents[0].compatibility).toMatchObject({
        detectedVersion: "2.1.180",
        status: "within-tested-range",
      });
    });
  });

  it("never probes an agent the host refuses to run", async () => {
    const manifest = {
      ...CLAUDE,
      agentCompatibility: {
        minVersion: "2.1.111",
        // A command that would be observable if it were ever spawned.
        probe: { command: "/bin/echo", args: ["9.9.9"], parse: "semver" as const },
      },
    } as PluginManifest;
    // An agent with the same probe that the host may run, listed after it: once
    // this one has its version, a probe of the refused one would have landed too.
    const allowed = { ...manifest, id: "allowed-agent" } as PluginManifest;
    vi.mocked(registry.listAgents).mockReturnValue([manifest, allowed]);
    const resolveAny = vi.mocked(registry.resolveAgent).getMockImplementation();
    vi.mocked(registry.resolveAgent).mockImplementation((id) =>
      id === "claude-code"
        ? ({ reason: "not-consented", pluginId: id } as ReturnType<typeof registry.resolveAgent>)
        : (resolveAny?.(id) as ReturnType<typeof registry.resolveAgent>),
    );

    const res = await vi.waitFor(async () => {
      const read = await request(app()).get("/api/agents");
      expect(read.body.agents[1].compatibility).toMatchObject({ detectedVersion: "9.9.9" });
      return read;
    });

    expect(res.body.agents[0].unavailable).toMatchObject({ reason: "not-consented" });
    // The declared floor still renders; only the detection is withheld.
    expect(res.body.agents[0].compatibility).toEqual({
      minVersion: "2.1.111",
      status: "unknown",
    });
  });

  it("omits the block entirely for an agent that declares nothing and was never probed", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([CODEX]);

    const res = await request(app()).get("/api/agents");

    expect(res.body.agents[0].compatibility).toBeUndefined();
  });
});

describe("GET /api/agents install guidance (APCC-NFR-003)", () => {
  it("passes the manifest's declared install and update steps through verbatim", async () => {
    const agentInstallGuidance = {
      install: { command: "acme-installer", url: "https://example.com/install" },
      update: { command: "acme update" },
    };
    vi.mocked(registry.listAgents).mockReturnValue([
      { ...CODEX, agentInstallGuidance } as PluginManifest,
    ]);

    const res = await request(app()).get("/api/agents");

    expect(res.body.agents[0].installGuidance).toEqual(agentInstallGuidance);
  });

  it("omits the field for an agent that declares none", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([CODEX]);

    const res = await request(app()).get("/api/agents");

    expect(res.body.agents[0]).not.toHaveProperty("installGuidance");
  });
});

describe("GET /api/agents probed choices (#1268, APCC-TC-002, APCC-TC-003)", () => {
  const CHOICE_PROBES = {
    model: { command: "agent", args: ["models"], parse: "dash-line-pairs" as const },
  };

  const PROBED_SCHEMA = {
    type: "object",
    additionalProperties: false,
    properties: {
      model: { type: "string", title: "Model" },
      effort: {
        type: "string",
        title: "Effort",
        oneOf: [
          { const: "low", title: "Low" },
          { const: "high", title: "High" },
        ],
      },
    },
  };

  const PROBED = {
    ...manifest("cursor-cli", "Cursor CLI", PROBED_SCHEMA),
    choiceProbes: CHOICE_PROBES,
    agentInstallLocations: ["~/.local/bin"],
  } as PluginManifest;

  it("warms the declared choice probes and reports a field with no outcome yet as loading", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([PROBED]);
    vi.mocked(readChoiceProbe).mockReturnValue(undefined);

    const res = await request(app()).get("/api/agents");

    expect(vi.mocked(warmChoiceProbes)).toHaveBeenCalledWith("cursor-cli", CHOICE_PROBES, [
      "~/.local/bin",
    ]);
    expect(res.body.agents[0].choiceProbes).toEqual({ model: { state: "loading" } });
    expect(res.body.agents[0].configSchema).toEqual(PROBED_SCHEMA);
  });

  it("serves resolved choices in the same oneOf shape a static choice field uses", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([PROBED]);
    vi.mocked(readChoiceProbe).mockImplementation((pluginId, field) =>
      pluginId === "cursor-cli" && field === "model"
        ? {
            status: "ok",
            value: [
              { value: "gpt-5", label: "GPT-5" },
              { value: "sonnet-4", label: "Sonnet 4" },
            ],
            at: Date.now(),
          }
        : undefined,
    );

    const res = await request(app()).get("/api/agents");
    const { model, effort } = res.body.agents[0].configSchema.properties;

    expect(res.body.agents[0].choiceProbes).toEqual({ model: { state: "resolved" } });
    expect(model).toEqual({
      type: "string",
      title: "Model",
      oneOf: [
        { const: "gpt-5", title: "GPT-5" },
        { const: "sonnet-4", title: "Sonnet 4" },
      ],
    });
    // Same keys, same branch shape: the form cannot tell the two apart.
    expect(Object.keys(model).sort()).toEqual(Object.keys(effort).sort());
    expect(Object.keys(model.oneOf[0]).sort()).toEqual(Object.keys(effort.oneOf[0]).sort());
    // The shared registry object is never rewritten by a read.
    expect(PROBED_SCHEMA.properties.model).toEqual({ type: "string", title: "Model" });
  });

  it("reports a failed probe with its cause and serves the declared property unchanged", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([PROBED]);
    vi.mocked(readChoiceProbe).mockReturnValue({
      status: "failed",
      cause: "command-not-found",
      reason: "Command not found: agent",
      at: Date.now(),
    });

    const res = await request(app()).get("/api/agents");

    expect(res.body.agents[0].choiceProbes).toEqual({
      model: { state: "failed", cause: "command-not-found", reason: "Command not found: agent" },
    });
    expect(res.body.agents[0].configSchema).toEqual(PROBED_SCHEMA);
  });

  it("omits the state map for a manifest that declares no choice probes", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([CLAUDE]);

    const res = await request(app()).get("/api/agents");

    expect(res.body.agents[0]).not.toHaveProperty("choiceProbes");
    expect(res.body.agents[0].configSchema).toEqual(CLAUDE_SCHEMA);
    expect(vi.mocked(readChoiceProbe)).not.toHaveBeenCalled();
  });

  it("never warms a choice probe for an agent the host refuses to run", async () => {
    vi.mocked(registry.listAgents).mockReturnValue([PROBED]);
    vi.mocked(registry.resolveAgent).mockReturnValue({
      reason: "not-consented",
      pluginId: "cursor-cli",
    } as ReturnType<typeof registry.resolveAgent>);
    vi.mocked(readChoiceProbe).mockReturnValue(undefined);

    const res = await request(app()).get("/api/agents");

    expect(vi.mocked(warmChoiceProbes)).not.toHaveBeenCalled();
    expect(res.body.agents[0].unavailable).toMatchObject({ reason: "not-consented" });
  });
});
