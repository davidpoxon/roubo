import { lastSpawn, spawnMock } from "../test/fake-pty.js";
import { useLiveTerminal } from "../test/live-terminal.js";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AssignedIssue, Bench, JigCreateRequest, UserPreferences } from "@roubo/shared";
import { AGENT_STARTUP_DELAY_MS } from "@roubo/shared";
import router from "./terminal.js";
import { createAppJig } from "../services/jig-manager.js";
import { removeConsent } from "../services/plugin-consent-state.js";
import * as pluginManager from "../services/plugin-manager.js";
import * as projectRegistry from "../services/project-registry.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import { JIG, useNoJigs } from "../test/jigs.js";
import { useLiveAgents, useScriptedAgent } from "../test/live-agents.js";
import { useLiveProjects } from "../test/live-projects.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { expectConsole } from "../../shared/test/console.js";

const live = useLiveProjects();
const tracker = useLiveTracker("tracker");
// With two agents, neither is the default until the settings or a jig name one.
const agent = useScriptedAgent({ id: "acme-agent", name: "Acme" });
const other = useScriptedAgent({ id: "other-agent", name: "Other" });
useLiveAgents([{ id: "future-agent", roubo: "^99.0.0" }]);
useNoJigs();
useLiveTerminal();
const app = appWith("/", router);
const url = "/project-1/benches/1/terminals";
const NO_AGENT = /no ai coding agent is available.*ai agents/i;

const open = (body: object = {}) => request(app).post(url).send(body);
const started = () => spawnMock.mock.calls.length;
const alerts = () => live.persisted("project-1", 1)?.notifications ?? [];

function addBench(record: { assignedIssue?: AssignedIssue } = {}, runtime?: Partial<Bench>): Bench {
  return live.addBench(
    { id: 1, projectId: "project-1", branch: "feature/test", workspacePath: live.dir, ...record },
    runtime,
  );
}

function saveSettings(settings: Partial<UserPreferences>): void {
  state.saveSettings({ theme: "system", ...settings });
}

/** Settings with this default agent. */
function setDefaultAgent(defaultAgentPluginId: string, autoExecute = true): void {
  saveSettings({ jigs: { autoInject: true, autoExecute, defaultAgentPluginId } });
}

/** Save the jig `my-jig` in the app. */
function addJig(jig: Partial<JigCreateRequest> = {}): void {
  createAppJig({ ...JIG, content: "Push {{bench.branch}}", ...jig });
}

/** Let the agent take its first prompt as its last argument. */
function takePrompts(): void {
  for (const it of [agent, other]) it.launchWith({ initialPrompt: { mode: "argv-positional" } });
}

beforeEach(() => {
  saveSettings({});
  live.addProject("project-1");
  addBench();
});

describe("a terminal with no agent", () => {
  it("opens the login shell in the workspace, and is listed until it is deleted", async () => {
    const res = await open().expect(201);
    const { sessionId } = res.body;
    expect(res.body).toEqual({
      sessionId: expect.any(String),
      label: "Terminal 1 - Test Project #1",
      wsUrl: `/ws/terminal/${sessionId}`,
    });
    expect(lastSpawn()).toMatchObject({ args: ["-l"], cwd: live.dir });

    const listed = await request(app).get(url).expect(200);
    expect(listed.body).toMatchObject([{ id: sessionId, label: res.body.label, status: "live" }]);

    await request(app).delete(`${url}/${sessionId}`).expect(204);
    expect((await request(app).get(url).expect(200)).body).toEqual([]);
    const gone = await request(app).delete(`${url}/${sessionId}`).expect(404);
    expect(gone.body).toEqual({ error: "Terminal session not found" });
  });

  it("answers 500 with the cause when the shell cannot start", async () => {
    spawnMock.mockImplementationOnce(() => {
      throw new Error("no pty");
    });
    expectConsole("error", "[terminal] createSession failed for bench 1");
    const res = await open().expect(500);
    expect(res.body.error).toMatch(/^Terminal could not be started: .*no pty/s);
  });
});

describe("a request that opens nothing", () => {
  it.each([
    [400, "/project-1/benches/abc/terminals", {}, "Invalid bench id"],
    [404, "/project-1/benches/2/terminals", {}, "Bench not found"],
    [400, url, { jigId: "../etc/passwd" }, "Invalid jig id"],
    [404, url, { jigId: "ghost" }, "Jig not found"],
    [404, url, { jigId: "ghost", agentPluginId: agent.id }, "Jig not found"],
  ])("answers %i for %s with %j", async (status, target, body, error) => {
    const res = await request(app).post(target).send(body).expect(status);
    expect(res.body).toEqual({ error });
    expect(started()).toBe(0);
  });

  it("answers 400 to a list of a bench id that is no number", async () => {
    const res = await request(app).get("/project-1/benches/abc/terminals").expect(400);
    expect(res.body).toEqual({ error: "Invalid bench id" });
  });

  it("answers 400 for a bench with no valid workspace path", async () => {
    addBench({}, { workspacePath: "" });
    for (const body of [{}, { agentPluginId: agent.id }]) {
      const res = await open(body).expect(400);
      expect(res.body.error).toMatch(/no valid workspace path/i);
    }
    expect(started()).toBe(0);
  });

  it("AP-TC-103 answers 409 with the way out when a command or a jig finds no agent", async () => {
    addJig();
    for (const body of [{ command: "claude" }, { jigId: "my-jig" }]) {
      const res = await open(body).expect(409);
      expect(res.body.error).toMatch(NO_AGENT);
    }
    expect(started()).toBe(0);
  });
});

describe("a launch of an agent (AP-FR-011)", () => {
  const launch = (body: object = {}) => open({ agentPluginId: agent.id, ...body });

  it("asks the plugin with each layer of the config, and starts the command that it answers", async () => {
    state.setProjectPermissions("project-1", { allow: ["Bash(npm test:*)"], deny: [], ask: [] });
    agent.launchWith({ args: ["--session", "{{sessionId}}"] });
    const res = await launch({
      presetOverrides: { model: "sonnet", effort: "high" },
      perLaunchOverrides: { model: "opus" },
    }).expect(201);

    const { sessionId } = res.body;
    expect(res.body).toEqual({
      sessionId: expect.any(String),
      label: "Acme 1 - Test Project #1",
      wsUrl: `/ws/terminal/${sessionId}`,
    });
    // AP-FR-016: the permissions of the project travel with every launch.
    const config = {
      model: "opus",
      effort: "high",
      permissions: { rules: { allow: ["Bash(npm test:*)"], ask: [], deny: [] } },
    };
    expect(agent.requests()).toMatchObject([
      { config, context: { projectId: "project-1", benchId: 1, workspacePath: live.dir } },
    ]);
    expect(lastSpawn()).toMatchObject({
      args: ["--session", sessionId],
      cwd: live.dir,
    });
  });

  it("starts no agent while the permissions file of the project is not valid", async () => {
    const dir = path.join(state.getRouboDir(), "permissions");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "project-1.json");
    fs.writeFileSync(file, '{ "deny": ["Bash(rm:*)"], }');
    onTestFinished(() => fs.rmSync(file));
    expectConsole("error", "createAgentSession failed");

    const res = await launch().expect(500);
    expect(res.body.error).toMatch(/permissions file .*project-1\.json cannot be used/);
    expect(started()).toBe(0);
  });

  it("AP-TC-066 raises an alert when the agent exits (#1053)", async () => {
    const res = await launch().expect(201);
    lastSpawn().pty._emit("exit", { exitCode: 0 });
    expect(alerts()).toMatchObject([{ type: "agent-exited", sourceSessionId: res.body.sessionId }]);
  });

  it("names the default agent for a command, never a built-in one (#1114)", async () => {
    setDefaultAgent(other.id);
    const res = await open({ command: "claude" }).expect(201);
    expect(res.body.label).toMatch(/^Other 1/);
    expect(other.requests()).toHaveLength(1);
  });

  it.each([
    ["is not installed", 404, "ghost-agent", undefined],
    ["is no agent", 400, tracker.id, undefined],
    ["needs another version of the app", 409, "future-agent", undefined],
    ["has no consent", 403, agent.id, async () => removeConsent(agent.id)],
    ["is disabled", 503, agent.id, () => pluginManager.disable(agent.id)],
  ])("answers for a plugin that %s with %i", async (_case, status, agentPluginId, arrange) => {
    await arrange?.();
    try {
      const res = await open({ agentPluginId }).expect(status);
      expect(res.body.error).toContain(agentPluginId);
      expect(started()).toBe(0);
    } finally {
      if (status === 503) await pluginManager.enable(agent.id);
    }
  });

  it.each([
    ["a descriptor of another shape", { args: "--all" }, /descriptor/i],
    [
      "a write outside the workspace",
      {
        capabilities: {
          workspaceWrites: [
            {
              relPath: "../../.ssh/config",
              format: "json",
              ops: [{ op: "set", path: "a", value: 1 }],
            },
          ],
        },
      },
      /escapes the bench workspace/,
    ],
  ])("answers 502 for %s", async (_case, descriptor, error) => {
    agent.launchWith(descriptor as never);
    const res = await launch().expect(502);
    expect(res.body.error).toMatch(error);
    expect(started()).toBe(0);
  });

  it("answers 500 when the plugin fails, and logs the cause", async () => {
    agent.refuse("no model is set");
    expectConsole("error", "[terminal] createAgentSession failed for bench 1 (agent: acme-agent)");
    const res = await launch().expect(500);
    expect(res.body.error).toMatch(/^Agent session could not be started: .*no model is set/);
  });

  // Both shapes: `error` for anything that reads the plain message, and the whole
  // failure for the error panel of the terminal (#1064, AP-TC-058, AP-TC-076).
  describe("answers with the structured failure", () => {
    it("409 when the command of the agent is not installed", async () => {
      agent.launchWith({ command: "no-such-agent-cli" });
      const { error, launchFailure } = (await launch().expect(409)).body;
      expect(launchFailure).toMatchObject({ class: "missing-binary", message: error });
      expect(error).toMatch(/"no-such-agent-cli" CLI was not found/);
      expect(started()).toBe(0);
    });

    it("500 when no program can start in a terminal", async () => {
      spawnMock.mockImplementationOnce(() => {
        throw new Error("posix_spawnp failed.");
      });
      const { error, launchFailure } = (await launch().expect(500)).body;
      expect(launchFailure).toMatchObject({ class: "host-install-broken", message: error });
    });
  });

  describe("of a CLI with a version", () => {
    function useVersion(version: string): void {
      const command = path.join(live.dir, `cli-${version}`);
      fs.writeFileSync(command, `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
      agent.launchWith({
        command,
        capabilities: {
          versionProbe: {
            args: ["--version"],
            parse: "semver",
            minVersion: "2.1.111",
            testedCeiling: "2.1.205",
          },
        },
      });
    }

    it("AP-TC-071 answers 409 for a version below the floor", async () => {
      useVersion("2.1.100");
      const { error, launchFailure } = (await launch().expect(409)).body;
      expect(error).toBe("Acme requires CLI version 2.1.111 or newer, but 2.1.100 is installed.");
      expect(launchFailure).toMatchObject({
        class: "below-floor-version",
        message: error,
        detectedVersion: "2.1.100",
        minVersion: "2.1.111",
        actions: ["open-plugin-settings", "retry"],
      });
      expect(started()).toBe(0);
    });

    it("AP-TC-070 tells of a version above the tested ones, and not of one in the range", async () => {
      useVersion("2.1.207");
      expect((await launch().expect(201)).body.compatibility).toMatchObject({
        status: "above-tested-ceiling",
        detectedVersion: "2.1.207",
      });
      useVersion("2.1.180");
      expect((await launch().expect(201)).body).not.toHaveProperty("compatibility");
    });
  });
});

describe("the theme of a terminal (#1383)", () => {
  it.each([
    ["the one of the request", { appTheme: "light" }, "dark", "light", "0;15"],
    [
      "the one of the request, when the app follows the system",
      { appTheme: "dark" },
      "system",
      "dark",
      "15;0",
    ],
    ["the one of the settings, when the request has none", {}, "light", "light", "0;15"],
    [
      "none, when the request has no theme name",
      { appTheme: "15;0\nEVIL=1" },
      "system",
      undefined,
      undefined,
    ],
  ] as const)("is %s", async (_case, body, theme, appTheme, hint) => {
    vi.stubEnv("COLORFGBG", undefined);
    saveSettings({ theme });
    await open(body).expect(201);
    expect(lastSpawn().env.COLORFGBG).toBe(hint);

    await open({ agentPluginId: agent.id, ...body }).expect(201);
    expect(lastSpawn().env.COLORFGBG).toBe(hint);
    expect(agent.requests()[0].context.appTheme).toBe(appTheme);
  });
});

describe("a launch with a jig", () => {
  const ISSUE: AssignedIssue = {
    number: 42,
    integrationId: tracker.id,
    externalId: "owner/repo#42",
    title: "Fix the widget",
  };
  const launch = (body: object = {}) => open({ jigId: "my-jig", ...body });
  /** The first prompt of the agent that started last, without the line end of the jig file. */
  const prompt = () => String(lastSpawn().args.at(-1)).trimEnd();

  beforeEach(() => {
    setDefaultAgent(agent.id);
    takePrompts();
  });

  it("AP-TC-037 gives the jig as the first prompt, with the values of the bench", async () => {
    addJig({ content: "Push {{bench.branch}} of {{project.name}}" });
    const res = await launch().expect(201);
    expect(res.body).toMatchObject({ jigInjected: true });
    expect(res.body).not.toHaveProperty("sizeWarning");
    expect(prompt()).toBe("Push feature/test of Test Project");
  });

  it("takes the default jig of the project for the id of the built-in one", async () => {
    addJig();
    const builtIn = await launch({ jigId: "__global_default__" }).expect(201);
    expect(builtIn.body).toMatchObject({ label: "Acme 1 - Test Project #1", jigInjected: true });
    expect(prompt()).toMatch(/^You are working on \*\*Test Project\*\* on branch `feature\/test`/);

    live.saveConfig("project-1", { jigs: { defaultJig: "my-jig" } });
    const res = await launch({ jigId: "__global_default__" }).expect(201);
    expect(res.body.jigInjected).toBe(true);
    expect(prompt()).toBe("Push feature/test");
  });

  // AP-FR-006 (#1051): the agent that the request names wins, then the one of
  // the jig, then the default one. AP-FR-007 (#1063): the jig is given in each case.
  it.each([
    ["the default agent", undefined, {}, "Acme"],
    ["the agent of the jig", other.id, {}, "Other"],
    ["the agent of the request", other.id, { agentPluginId: agent.id }, "Acme"],
    ["the default agent, when the one of the jig is gone", "ghost-agent", {}, "Acme"],
  ])("starts %s", async (_case, agentPluginId, body, name) => {
    addJig({ agentPluginId });
    const res = await launch(body).expect(201);
    expect(res.body).toMatchObject({ label: `${name} 1 - Test Project #1`, jigInjected: true });
    expect(prompt()).toBe("Push feature/test");
  });

  it("gives the issue of the bench as the tracker has it now", async () => {
    live.saveConfig("project-1", { integration: { plugin: tracker.id } });
    addJig({ content: "{{issueNumber}}|{{issueTitle}}|{{issueBody}}|{{comments}}" });
    addBench({ assignedIssue: ISSUE });
    tracker.addWithComment(
      { externalId: ISSUE.externalId, title: "Fix the big widget", body: "It is broken." },
      "I see it too",
    );
    await launch().expect(201);
    expect(prompt()).toBe(
      "42|Fix the big widget|It is broken.|## Comments\n\n**octocat:**\nI see it too",
    );
  });

  it("gives what the bench knows of an issue that no tracker answers for", async () => {
    addJig({ content: "{{issueKey}}|{{issueTitle}}|{{issueUrl}}" });
    const externalUrl = "https://jira.example.com/browse/PROJ-45";
    addBench({
      assignedIssue: {
        integrationId: "jira",
        externalId: "PROJ-45",
        title: "Billing",
        externalUrl,
      },
    });
    await launch().expect(201);
    expect(prompt()).toBe(`PROJ-45|Billing|${externalUrl}`);
  });

  // The bench keeps the alert with no secret in it, so the tracker is not asked.
  it("gives a security alert as the bench keeps it", async () => {
    live.saveConfig("project-1", { integration: { plugin: tracker.id } });
    addJig({ content: "{{issueNumber}}|{{issueTitle}}|{{issueUrl}}|{{issueBody}}" });
    const html_url = "https://github.com/owner/repo/security/code-scanning/117";
    addBench({
      assignedIssue: {
        number: 117,
        integrationId: tracker.id,
        externalId: "owner/repo#code-scanning-117",
        title: "SQL injection",
        issueType: "security-code-scanning",
        raw: {
          html_url,
          most_recent_instance: { location: { path: "src/db.ts", start_line: 12 } },
        },
      },
    });
    await launch().expect(201);
    expect(prompt()).toContain(`117|SQL injection|${html_url}|`);
    expect(prompt()).toContain("**Location:** src/db.ts:12");
    expect(tracker.calls()).toEqual([]);
  });

  it("drops the jig of a project whose config does not load", async () => {
    addJig();
    fs.writeFileSync(path.join(live.dir, "repo-project-1", ".roubo", "roubo.yaml"), "a: [");
    projectRegistry.__test.reset();
    projectRegistry.initialize();
    const res = await launch().expect(201);
    expect(res.body).not.toHaveProperty("jigInjected");
    expect(res.body.label).toBe("Acme 1 - project-1 #1");
    expect(lastSpawn().args).toEqual([]);
  });

  describe("that the settings do not let run", () => {
    beforeEach(() => {
      setDefaultAgent(agent.id, false);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      return () => vi.useRealTimers();
    });

    it("types the jig in the terminal after the start, and does not send it", async () => {
      addJig();
      const res = await launch().expect(201);
      expect(res.body).toMatchObject({ jigScheduled: true });
      expect(res.body).not.toHaveProperty("jigInjected");
      const { args, pty } = lastSpawn();
      expect(args).toEqual([]);
      expect(pty.write).not.toHaveBeenCalled();
      vi.advanceTimersByTime(AGENT_STARTUP_DELAY_MS);
      expect(pty.write.mock.calls).toEqual([["Push feature/test\n"]]);
    });

    // AP-TC-063: an agent that takes no prompt gets none by any route.
    it("AP-TC-063 gives nothing to an agent that takes no prompt", async () => {
      expectConsole("warn", "Jig file is large");
      addJig({ content: "x".repeat(60 * 1024) });
      agent.launchWith({});
      for (const autoExecute of [false, true]) {
        setDefaultAgent(agent.id, autoExecute);
        const res = await launch().expect(201);
        expect(res.body).not.toHaveProperty("jigInjected");
        expect(res.body).not.toHaveProperty("jigScheduled");
        // The warning is about the jig and not about the agent.
        expect(res.body.sizeWarning).toBe(true);
        const { args, pty } = lastSpawn();
        vi.advanceTimersByTime(AGENT_STARTUP_DELAY_MS);
        expect(args).toEqual([]);
        expect(pty.write).not.toHaveBeenCalled();
      }
    });
  });
});
