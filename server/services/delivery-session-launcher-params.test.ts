// The model and the effort of a Spec Bench's main delivery session
// (DCB-WU-008). The ones chosen at set-up reach the agent as per-launch
// settings; with no choice, the settings of the project and of Roubo decide.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";

const hoisted = vi.hoisted(() => ({
  appDefaults: {} as Record<string, unknown>,
  projectOverrides: {} as Record<string, unknown>,
}));

vi.mock("./bench-manager.js", () => ({
  getBench: vi.fn(),
  whenWorkspaceProvisioned: vi.fn(async () => undefined),
}));

vi.mock("./project-registry.js", () => ({ getProject: vi.fn(() => undefined) }));

vi.mock("./state.js", () => ({
  loadSettings: vi.fn(() => ({ jigs: {} })),
  getProjectPermissions: vi.fn(() => ({ allow: [], deny: [], ask: [] })),
  updateBench: vi.fn(),
}));

vi.mock("./terminal.js", () => ({
  getSession: vi.fn(() => undefined),
  createAgentSession: vi.fn(async () => ({ session: { id: "session-1" } })),
}));

vi.mock("./notification.js", () => ({ createNotification: vi.fn() }));
vi.mock("./delivery-token-registry.js", () => ({ mintDeliveryToken: vi.fn(() => "token-1") }));

vi.mock("./agent-plugin-registry.js", () => ({
  resolveAgent: vi.fn((pluginId: string) => ({ pluginId, manifest: {}, connection: {} })),
  isAgentNotAvailable: (value: object) => "reason" in value,
  describeAgentNotAvailable: () => "not available",
  listAgents: vi.fn(() => []),
}));

// The stored layers beneath the launch: the settings of Roubo and of the project.
vi.mock("./agent-overrides.js", () => ({
  getEffectiveAgentConfig: vi.fn(() => hoisted.appDefaults),
}));

vi.mock("./agent-project-overrides.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agent-project-overrides.js")>()),
  getProjectAgentOverrides: vi.fn(() => hoisted.projectOverrides),
  saveProjectAgentOverride: vi.fn(),
}));

import * as terminal from "./terminal.js";
import { listAgents } from "./agent-plugin-registry.js";
import { saveProjectAgentOverride } from "./agent-project-overrides.js";
import { resolveEffectiveAgentConfig } from "./agent-launch-pipeline.js";
import { makeSpecBench } from "../test/fixtures.js";
import { launchDeliverySession } from "./delivery-session-launcher.js";

const specBench = (overrides: Partial<Bench> = {}) => makeSpecBench(workspace, overrides);

const SLUG = "fixture-spec";
let workspace: string;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "dcb-wu-008-"));
  fs.mkdirSync(path.join(workspace, ".specifications", SLUG), { recursive: true });
  hoisted.appDefaults = {};
  hoisted.projectOverrides = {};
  vi.clearAllMocks();
});

afterEach(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("DCB-TC-113: the settings of the project hold when the operator makes no choice", () => {
  beforeEach(() => {
    // The project sets the model A for the agent, and Roubo sets the effort medium.
    hoisted.appDefaults = { model: "model-r", effort: "medium" };
    hoisted.projectOverrides = { model: "model-a" };
    // The agent declares the models, so a kept model B passes the check of
    // the launch (DCB-TC-107).
    vi.mocked(listAgents).mockReturnValue([
      {
        id: "agent-x",
        name: "Agent X",
        configSchema: {
          type: "object",
          properties: { model: { type: "string", enum: ["model-a", "model-b", "model-r"] } },
        },
      },
    ] as unknown as ReturnType<typeof listAgents>);
  });

  afterEach(() => {
    vi.mocked(listAgents).mockReturnValue([]);
  });

  async function startedWith(bench: Bench): Promise<Record<string, unknown>> {
    await launchDeliverySession(bench);
    const options = vi.mocked(terminal.createAgentSession).mock.calls.at(-1)?.[0];
    if (options === undefined) throw new Error("no session started");
    return resolveEffectiveAgentConfig(bench.projectId, options.agentPluginId, options.layers);
  }

  it("dcb_tc_113 with no choice, the session starts with the model A and the effort medium", async () => {
    const bench = specBench({ deliveryAgentPluginId: "agent-x" });
    expect(await startedWith(bench)).toEqual({ model: "model-a", effort: "medium" });
    const options = vi.mocked(terminal.createAgentSession).mock.calls.at(-1)?.[0];
    expect(options).not.toHaveProperty("layers");
    expect(bench.deliveryAgentParams).toBeUndefined();
  });

  it("dcb_tc_113 with the model B, the session starts with the model B, and the project keeps the model A", async () => {
    const bench = specBench({
      deliveryAgentPluginId: "agent-x",
      deliveryAgentParams: { model: "model-b" },
    });
    expect(await startedWith(bench)).toEqual({ model: "model-b", effort: "medium" });
    const options = vi.mocked(terminal.createAgentSession).mock.calls.at(-1)?.[0];
    expect(options?.layers).toEqual({ perLaunch: { model: "model-b" } });
    expect(hoisted.projectOverrides).toEqual({ model: "model-a" });
    expect(saveProjectAgentOverride).not.toHaveBeenCalled();
  });
});
