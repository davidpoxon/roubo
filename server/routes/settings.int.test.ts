import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserPreferences } from "@roubo/shared";
import router from "./settings.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import { useStreamedFrames } from "../test/sse-frames.js";

const app = appWith("/", router);
const frames = useStreamedFrames();
const settingsFile = path.join(state.getRouboDir(), "settings.json");
const envFile = path.join(state.getRouboDir(), ".env");

const put = (body: object) => request(app).put("/").send(body);
/** The settings that the file holds. */
const saved = () => JSON.parse(fs.readFileSync(settingsFile, "utf8")) as UserPreferences;

/** Save these settings, and expect them in the answer, in the file and in the next read. */
async function expectSaved(body: object, expected: object = body): Promise<void> {
  const res = await put(body).expect(200);
  expect(res.body).toMatchObject(expected);
  expect(saved()).toEqual(res.body);
  expect((await request(app).get("/").expect(200)).body).toMatchObject(expected);
}

/** Send these settings, and expect that they are refused and that the file does not change. */
async function expectRefused(body: object, error: RegExp): Promise<void> {
  const before = fs.readFileSync(settingsFile, "utf8");
  const res = await put(body).expect(400);
  expect(res.body.error).toMatch(error);
  expect(fs.readFileSync(settingsFile, "utf8")).toBe(before);
}

beforeEach(() => {
  state.saveSettings({ theme: "dark" });
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(envFile, { force: true });
});

describe("GET /", () => {
  it("returns the saved settings with the default context window", async () => {
    vi.stubEnv("ROUBO_CONTEXT_WINDOW", undefined);
    const res = await request(app).get("/").expect(200);
    expect(res.body).toMatchObject({ theme: "dark", contextWindow: 200_000 });
  });

  it("reflects a custom contextWindow when the environment sets one", async () => {
    vi.stubEnv("ROUBO_CONTEXT_WINDOW", "1000000");
    const res = await request(app).get("/").expect(200);
    expect(res.body.contextWindow).toBe(1_000_000);
  });
});

describe("PUT /", () => {
  it.each(["light", "dark", "system"])("saves the theme %s", (theme) => expectSaved({ theme }));

  it.each([{ theme: "purple" }, {}])("returns 400 for the theme of %j", (body) =>
    expectRefused(body, /invalid theme/i),
  );

  it("returns 500 when the settings file cannot be written", async () => {
    fs.mkdirSync(`${settingsFile}.tmp`);
    try {
      const res = await put({ theme: "light" }).expect(500);
      expect(res.body.error).toMatch(/settings\.json/);
    } finally {
      fs.rmdirSync(`${settingsFile}.tmp`);
    }
    expect(saved().theme).toBe("dark");
  });

  it("keeps the saved jig, bench and TestBench settings that a request leaves out", async () => {
    const kept = {
      jigs: { autoInject: false, autoExecute: false, defaultJigId: "push" },
      benches: { enforceIssueDependencies: false, autoStartComponents: true },
      testBench: { enabled: false },
    };
    state.saveSettings({ theme: "dark", ...kept });
    await expectSaved({ theme: "light" }, { theme: "light", ...kept });
  });
});

describe("PUT / jig settings", () => {
  const jigs = { autoInject: true, autoExecute: false };

  it("saves the default jig", () =>
    expectSaved({ theme: "dark", jigs: { ...jigs, defaultJigId: "cleanup" } }));

  // Untagged on purpose (#1097): this is the persistence half of AP-TC-018, not
  // the whole case. The bare id lives on the one test that asserts every
  // observation, e2e/agent-plugins/default-agent-tiles.spec.ts.
  it("saves the default agent", () =>
    expectSaved({ theme: "dark", jigs: { ...jigs, defaultAgentPluginId: "codex-cli" } }));

  it.each([
    ["absent", {}],
    ["null", { defaultJigId: null, defaultAgentPluginId: null }],
  ])("clears the default jig and the default agent when they are %s", async (_case, defaults) => {
    state.saveSettings({
      theme: "dark",
      jigs: { ...jigs, defaultJigId: "cleanup", defaultAgentPluginId: "codex-cli" },
    });
    const res = await put({ theme: "dark", jigs: { ...jigs, ...defaults } }).expect(200);
    expect(res.body.jigs).toEqual(jigs);
    expect(saved().jigs).toEqual(jigs);
  });

  it.each([
    ["autoInject is not a boolean", { autoInject: "yes" }],
    ["autoExecute is not a boolean", { autoExecute: 1 }],
    ["defaultJigId is not a string", { defaultJigId: 42 }],
    ["defaultJigId contains invalid characters", { defaultJigId: "My Jig!" }],
    ["defaultJigId is empty", { defaultJigId: "" }],
    ["defaultAgentPluginId is not a string", { defaultAgentPluginId: 42 }],
    ["defaultAgentPluginId is a name", { defaultAgentPluginId: "Codex CLI" }],
    ["defaultAgentPluginId is a path", { defaultAgentPluginId: "../evil" }],
  ])("returns 400 when %s", (_case, wrong) =>
    expectRefused({ theme: "dark", jigs: { ...jigs, ...wrong } }, /invalid jig/i),
  );
});

describe("PUT / bench settings", () => {
  // The route replaces the whole benches block, so each payload carries the two
  // required booleans. The abbreviated { benches: { maxGlobal } } of the spec
  // would fail on the missing booleans, and not on the maxGlobal rule.
  const benches = { enforceIssueDependencies: true, autoStartComponents: false };

  it.each([
    benches,
    { enforceIssueDependencies: false, autoStartComponents: true },
    { ...benches, maxGlobal: 5 },
  ])("saves %j", async (value) => {
    await expectSaved({ theme: "dark", benches: value });
    expect(saved().benches).toEqual(value);
  });

  it("saves no maxGlobal for null (unlimited)", async () => {
    state.saveSettings({ theme: "dark", benches: { ...benches, maxGlobal: 5 } });
    await expectSaved({ theme: "dark", benches: { ...benches, maxGlobal: null } }, { benches });
    expect(saved().benches).toEqual(benches);
  });

  it.each([
    ["benches is null", null],
    ["enforceIssueDependencies is missing", { autoStartComponents: false }],
    ["enforceIssueDependencies is not a boolean", { ...benches, enforceIssueDependencies: "yes" }],
    ["autoStartComponents is missing", { enforceIssueDependencies: false }],
    ["autoStartComponents is not a boolean", { ...benches, autoStartComponents: "yes" }],
  ])("returns 400 when %s", (_case, value) =>
    expectRefused({ theme: "dark", benches: value }, /invalid bench/i),
  );

  it.each([0, -3, 2.5, "5"])("returns 400 for the maxGlobal %j", (maxGlobal) =>
    expectRefused(
      { theme: "dark", benches: { ...benches, maxGlobal } },
      /benches\.maxGlobal.*positive integer/,
    ),
  );

  it("returns 400 when benches.maxGlobal coerces to Infinity", async () => {
    // JSON has no Infinity literal, but a numeric literal over the double range
    // (1e999) parses to Infinity, which is the wire form that a hostile client
    // would use. NaN has no JSON form at all, so it cannot reach the route.
    const body = JSON.stringify({ theme: "dark", benches: { ...benches, maxGlobal: 0 } });
    const res = await request(app)
      .put("/")
      .set("Content-Type", "application/json")
      .send(body.replace('"maxGlobal":0', '"maxGlobal":1e999'))
      .expect(400);
    expect(res.body.error).toMatch(/benches\.maxGlobal/);
  });
});

describe("PUT / testBench and github settings", () => {
  it.each([
    { testBench: { enabled: false } },
    { testBench: { enabled: true } },
    { github: { issueTypesCacheTtlSeconds: 60 } },
    // 0 turns the cache off.
    { github: { issueTypesCacheTtlSeconds: 0 } },
  ])("saves %j", (value) => expectSaved({ theme: "dark", ...value }));

  it.each([
    { testBench: { enabled: "yes" } },
    { testBench: {} },
    { testBench: null },
    { github: { issueTypesCacheTtlSeconds: -1 } },
    { github: { issueTypesCacheTtlSeconds: 1.5 } },
    { github: { issueTypesCacheTtlSeconds: "fast" } },
    { github: {} },
    { github: null },
  ])("returns 400 for %j", (value) =>
    expectRefused({ theme: "dark", ...value }, new RegExp(`invalid ${Object.keys(value)[0]}`, "i")),
  );
});

const TOOL = {
  id: "at-1",
  name: "Deep work",
  agent: "claude-code",
  params: { mode: "plan" },
  jig: "__none__",
};

// App-level agent tool presets (AP-FR-008, #1057).
describe("PUT / agentTools", () => {
  const withTools = (agentTools: unknown) => ({ theme: "dark", agentTools });

  it.each([TOOL, { id: "at-2", name: "Agent", agent: "default" }])(
    "saves the preset of the agent $agent",
    (preset) => expectSaved(withTools([preset])),
  );

  it("saves an empty list, which is how the last preset is deleted", async () => {
    state.saveSettings({ theme: "dark", agentTools: [TOOL] });
    await put(withTools([])).expect(200);
    expect(saved().agentTools).toEqual([]);
  });

  it("keeps the saved presets when agentTools is absent", async () => {
    state.saveSettings({ theme: "dark", agentTools: [TOOL] });
    await expectSaved({ theme: "dark" }, { agentTools: [TOOL] });
  });

  it.each([
    ["agentTools is not an array", {}, /must be an array/i],
    ["a preset has no name", [{ ...TOOL, name: "  " }], /agentTools\[0\]\.name/],
    [
      "the agent is neither 'default' nor a plugin id",
      [{ ...TOOL, agent: "Claude Code" }],
      /agentTools\[0\]\.agent/,
    ],
    ["two presets have one id", [TOOL, { ...TOOL, name: "B" }], /duplicate id/i],
    ["params is not an object", [{ ...TOOL, params: "plan" }], /agentTools\[0\]\.params/],
  ])("returns 400 when %s", (_case, agentTools, error) =>
    expectRefused(withTools(agentTools), error),
  );
});

// The rejection notice that such a save clears is in state-dir-watch-race.int.test.ts.
describe("PUT / applied notice", () => {
  const jigs = { autoInject: true, autoExecute: true };

  beforeEach(() => {
    state.saveSettings({ theme: "dark", jigs: { ...jigs, defaultAgentPluginId: "claude-code" } });
  });

  it("names each setting a save changes, without the default agent and the agent tools", async () => {
    await put({
      theme: "light",
      jigs: { ...jigs, autoExecute: false, defaultAgentPluginId: "codex" },
      agentTools: [TOOL],
    }).expect(200);
    expect(frames).toEqual([
      {
        type: "input-changed",
        surface: "settings",
        outcome: "applied",
        input: "settings.json",
        summary: "Settings applied: theme, jig auto-execute.",
      },
    ]);
  });

  it("HR-TC-023 a change of the default agent sends no notice, since its tiles confirm it (#1729)", async () => {
    await put({ theme: "dark", jigs: { ...jigs, defaultAgentPluginId: "codex" } }).expect(200);
    expect(saved().jigs?.defaultAgentPluginId).toBe("codex");
    expect(frames).toEqual([]);
  });

  it("sends no notice for a save of the agent tools only, since their editor confirms it (AP-TC-024)", async () => {
    await put({ theme: "dark", agentTools: [TOOL] }).expect(200);
    expect(saved().agentTools).toEqual([TOOL]);
    expect(frames).toEqual([]);
  });

  it("sends no notice for a save that changes no setting", async () => {
    await put({ theme: "dark" }).expect(200);
    expect(frames).toEqual([]);
  });

  it("sends no notice for a save that is refused", async () => {
    await put({ theme: "neon" }).expect(400);
    expect(frames).toEqual([]);
  });
});

describe("GET /env-keys", () => {
  it("returns the keys of the env file, and none of their values", async () => {
    fs.writeFileSync(envFile, "# secrets\nDB_PASSWORD=hunter2\nAPI_KEY='abc'\n");
    const res = await request(app).get("/env-keys").expect(200);
    expect(res.body).toEqual({ keys: ["DB_PASSWORD", "API_KEY"] });
  });

  it("returns empty array when there is no env file", async () => {
    const res = await request(app).get("/env-keys").expect(200);
    expect(res.body).toEqual({ keys: [] });
  });
});
