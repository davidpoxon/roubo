// The kernel, the model and the effort of a Spec Bench's main delivery session
// (DCB-WU-008). The launch prompt names the skill of the kernel chosen at
// set-up while the bench has no record, and the skill of the record's kernel
// once it has one. The model and the effort chosen at set-up reach the agent as
// per-launch settings; with no choice, the settings of the project and of Roubo
// decide.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";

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
import { makeBench } from "../test/fixtures.js";
import {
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

let workspace: string;
let requests: DeliveryLaunchRequest[];

function specBench(overrides: Partial<Bench> = {}): Bench {
  return makeBench({
    id: 4,
    projectId: "demo",
    status: "active",
    variant: "specbench",
    workspacePath: workspace,
    focusedSpecPath: `/repo/.specifications/${SLUG}`,
    deliveryBindMode: "launch",
    ...overrides,
  });
}

function writeRecord(fixture: string): void {
  fs.copyFileSync(fixture, path.join(workspace, ".specifications", SLUG, DELIVERY_RECORD_FILE));
}

async function promptOf(bench: Bench, options: { resume?: string } = {}): Promise<string> {
  await launchDeliverySession(bench, options);
  const request = requests.at(-1);
  if (request === undefined) throw new Error("no launch");
  return deliveryLaunchPrompt(request);
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "dcb-wu-008-"));
  fs.mkdirSync(path.join(workspace, ".specifications", SLUG), { recursive: true });
  requests = [];
  setDeliveryLaunchExecutor({
    launch: async (request) => {
      requests.push(request);
      return { sessionId: `session-${requests.length}` };
    },
  });
  hoisted.appDefaults = {};
  hoisted.projectOverrides = {};
  vi.clearAllMocks();
});

afterEach(() => {
  resetDeliveryLaunchExecutor();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("DCB-TC-110: the launch prompt names the skill of the chosen kernel", () => {
  it("dcb_tc_110 a bench set up with the default kernel names /product-dev:deliver-spec", async () => {
    const prompt = await promptOf(specBench({ deliveryKernel: "current" }));
    expect(
      prompt.startsWith(`Use the skill /product-dev:deliver-spec to deliver the spec ${SLUG}.`),
    ).toBe(true);
  });

  it("dcb_tc_110 a bench set up with the new core names /product-dev:deliver-next", async () => {
    const prompt = await promptOf(specBench({ deliveryKernel: "next" }));
    expect(
      prompt.startsWith(`Use the skill /product-dev:deliver-next to deliver the spec ${SLUG}.`),
    ).toBe(true);
  });

  it("dcb_tc_110 a bench from before the choice, with no stored kernel and no record, names /product-dev:deliver-spec", async () => {
    const bench = specBench();
    expect(bench.deliveryKernel).toBeUndefined();
    const prompt = await promptOf(bench);
    expect(prompt).toMatch(/^Use the skill \/product-dev:deliver-spec to deliver the spec /);
    expect(prompt).not.toContain("deliver-next");
  });
});

describe("DCB-TC-111: the record decides the kernel of a relaunch", () => {
  it("dcb_tc_111 bench A stores the current kernel and has a record of contract 3.0.0: the relaunch names /product-dev:deliver-next", async () => {
    writeRecord(V3_RECORD);
    const prompt = await promptOf(specBench({ deliveryKernel: "current" }), {
      resume: "delivery-a",
    });
    expect(prompt).toMatch(
      /^Use the skill \/product-dev:deliver-next to resume the delivery delivery-a of the spec /,
    );
  });

  it("dcb_tc_111 bench B stores the new core and has a record of the old contract: the relaunch names /product-dev:deliver-spec", async () => {
    writeRecord(OLD_RECORD);
    const prompt = await promptOf(specBench({ deliveryKernel: "next" }), {
      resume: "delivery-b",
    });
    expect(prompt).toMatch(
      /^Use the skill \/product-dev:deliver-spec to resume the delivery delivery-b of the spec /,
    );
  });

  it("dcb_tc_111 a record of contract 3 that fails its check still names /product-dev:deliver-next", async () => {
    const record = JSON.parse(fs.readFileSync(V3_RECORD, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(
      path.join(workspace, ".specifications", SLUG, DELIVERY_RECORD_FILE),
      JSON.stringify({ ...record, phase: 123 }),
    );
    const bench = specBench();
    const reads = vi.fn(() => "current" as const);
    Object.defineProperty(bench, "deliveryKernel", { get: reads, configurable: true });
    await launchDeliverySession(bench, { resume: "delivery-a" });
    expect(requests.at(-1)?.kernel).toBe("next");
    expect(reads).not.toHaveBeenCalled();
  });

  it("dcb_tc_111 the stored kernel is not read once a record exists", async () => {
    writeRecord(V3_RECORD);
    const bench = specBench();
    const reads = vi.fn(() => "current" as const);
    Object.defineProperty(bench, "deliveryKernel", { get: reads, configurable: true });
    await launchDeliverySession(bench, { resume: "delivery-a" });
    expect(requests.at(-1)?.kernel).toBe("next");
    expect(reads).not.toHaveBeenCalled();
  });

  it("dcb_tc_111 a kernel that the caller read from the record wins, with no read of the stored kernel", async () => {
    // A record that cannot be read again stands in for a torn second read.
    fs.writeFileSync(path.join(workspace, ".specifications", SLUG, DELIVERY_RECORD_FILE), "{ torn");
    const bench = specBench();
    const reads = vi.fn(() => "current" as const);
    Object.defineProperty(bench, "deliveryKernel", { get: reads, configurable: true });
    await launchDeliverySession(bench, { resume: "delivery-a", kernel: "next" });
    expect(requests.at(-1)?.kernel).toBe("next");
    expect(reads).not.toHaveBeenCalled();
  });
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
    resetDeliveryLaunchExecutor();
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

  it.each(["current", "next"] as const)(
    "dcb_tc_113 with no choice on the kernel %s, the session starts with the model A and the effort medium",
    async (kernel) => {
      const bench = specBench({ deliveryKernel: kernel, deliveryAgentPluginId: "agent-x" });
      expect(await startedWith(bench)).toEqual({ model: "model-a", effort: "medium" });
      const options = vi.mocked(terminal.createAgentSession).mock.calls.at(-1)?.[0];
      expect(options).not.toHaveProperty("layers");
      expect(bench.deliveryAgentParams).toBeUndefined();
    },
  );

  it("dcb_tc_113 with the model B on the current kernel, the session starts with the model B, and the project keeps the model A", async () => {
    const bench = specBench({
      deliveryKernel: "current",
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
