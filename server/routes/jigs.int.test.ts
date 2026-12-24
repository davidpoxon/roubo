import { openAgentSession, openSession, useLiveTerminal } from "../test/live-terminal.js";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { AssignedIssue, Bench, RouboConfig } from "@roubo/shared";
import router from "./jigs.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import { APP_JIGS_DIR, JIG, useNoJigs } from "../test/jigs.js";
import { useScriptedAgent } from "../test/live-agents.js";
import { useLiveProjects } from "../test/live-projects.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { consoleLines } from "../test/output.js";

const live = useLiveProjects();
const tracker = useLiveTracker("tracker");
const agent = useScriptedAgent({ id: "acme-agent", name: "Acme" });
useNoJigs();
useLiveTerminal();
const app = appWith("/", router);
const jigs = "/project-1/jigs";
let repoPath: string;

const create = (body: object = JIG) => request(app).post(jigs).send(body);
const jigFile = (id: string) => path.join(repoPath, ".roubo", "jigs", `${id}.md`);
const configFile = () => path.join(repoPath, ".roubo", "roubo.yaml");
const savedConfig = () => parse(fs.readFileSync(configFile(), "utf8")) as RouboConfig;

/** Put this jig in the app folder, as a save in Settings does. */
function addAppJig(id: string, content = "app\n"): void {
  fs.mkdirSync(APP_JIGS_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(APP_JIGS_DIR, `${id}.md`),
    `---\nname: App ${id}\ndescription: Of the app\n---\n${content}`,
  );
}

/** Set the default jig of the app. */
function setAppDefault(defaultJigId: string): void {
  state.saveSettings({
    theme: "dark",
    jigs: { autoInject: true, autoExecute: true, defaultJigId },
  });
}

/** Make the save of roubo.yaml fail. */
function blockConfigFile(): void {
  fs.rmSync(configFile());
  fs.mkdirSync(configFile());
}

beforeEach(() => {
  repoPath = live.addProject("project-1").repoPath;
});

it.each([
  ["get", "/unknown/jigs"],
  ["get", "/unknown/jigs/my-jig"],
  ["post", "/unknown/jigs"],
  ["put", "/unknown/jigs/my-jig"],
  ["delete", "/unknown/jigs/my-jig"],
  ["get", "/unknown/jigs/default"],
  ["put", "/unknown/jigs/default"],
  ["get", "/unknown/jigs/issue-type-mappings"],
  ["put", "/unknown/jigs/issue-type-mappings"],
] as const)("%s %s answers 404 for a project that is not there", async (method, url) => {
  const res = await request(app)[method](url).send(JIG).expect(404);
  expect(res.body.error).toMatch(/project.*not found/i);
});

describe("GET /:projectId/jigs", () => {
  it("lists the built-in default, the app jigs and the project jigs, which win", async () => {
    addAppJig("my-jig");
    addAppJig("only-app");
    await create().expect(201);
    const res = await request(app).get(jigs).expect(200);
    expect(res.body).toMatchObject([
      { id: "__global_default__" },
      { id: "my-jig", source: "project", name: "My Jig" },
      { id: "only-app", source: "app" },
    ]);
  });
});

describe("GET /:projectId/jigs/:jigId", () => {
  it("returns the project jig in place of the app jig with its id", async () => {
    addAppJig("my-jig");
    const before = await request(app).get(`${jigs}/my-jig`).expect(200);
    expect(before.body).toMatchObject({ source: "app", content: "app\n" });

    await create().expect(201);
    const res = await request(app).get(`${jigs}/my-jig`).expect(200);
    expect(res.body).toMatchObject({ ...JIG, source: "project" });
  });

  it("returns 404 when jig not found", async () => {
    const res = await request(app).get(`${jigs}/nonexistent`).expect(404);
    expect(res.body.error).toMatch(/jig not found/i);
  });

  it.each(["..%2Fetc%2Fpasswd", "Feature-Dev"])("returns 400 for the id %s", async (id) => {
    const res = await request(app).get(`${jigs}/${id}`).expect(400);
    expect(res.body.error).toMatch(/invalid jig id/i);
  });
});

describe("POST /:projectId/jigs", () => {
  it("creates a jig in the repository, and answers 201 with it", async () => {
    const res = await create().expect(201);
    expect(res.body).toMatchObject({ ...JIG, id: "my-jig", source: "project" });
    expect((await request(app).get(`${jigs}/my-jig`)).body).toEqual(res.body);
    expect(fs.readFileSync(jigFile("my-jig"), "utf8")).toContain(JIG.content);
  });

  it.each([
    [400, "INVALID_NAME", { ...JIG, name: "" }],
    [400, "INVALID_CONTENT", { ...JIG, content: "" }],
    [409, "DUPLICATE_ID", { ...JIG, name: "Taken" }],
    [409, "DUPLICATE_NAME", { ...JIG, name: "Renamed" }],
  ])("answers %i with the code %s", async (status, code, body) => {
    await create({ ...JIG, name: "Taken" }).expect(201);
    await create({ ...JIG, name: "Renamed" }).expect(201);
    fs.renameSync(jigFile("renamed"), jigFile("by-hand"));
    const res = await create(body).expect(status);
    expect(res.body).toMatchObject({ code });
  });

  it("answers 500 and no detail when the jig cannot be written", async () => {
    fs.writeFileSync(path.join(repoPath, ".roubo", "jigs"), "not a folder");
    const res = await create().expect(500);
    expect(res.body).toEqual({ error: "Internal server error" });
  });
});

describe("PUT /:projectId/jigs/:jigId", () => {
  it("changes the project jig, and not the app jig with its id", async () => {
    addAppJig("my-jig");
    await create().expect(201);
    const res = await request(app).put(`${jigs}/my-jig`).send({ description: "new" }).expect(200);
    expect(res.body).toMatchObject({ ...JIG, description: "new", source: "project" });
    expect((await request(app).get(`${jigs}/my-jig`)).body.description).toBe("new");
    expect(fs.readFileSync(path.join(APP_JIGS_DIR, "my-jig.md"), "utf8")).toContain("Of the app");
  });

  it.each([
    [400, "..%2Fetc%2Fpasswd", undefined],
    [400, "Invalid-ID", undefined],
    [400, "__global_default__", "RESERVED_ID"],
    [404, "ghost", "NOT_FOUND"],
  ])("answers %i for the id %s", async (status, id, code) => {
    const res = await request(app).put(`${jigs}/${id}`).send({ description: "x" }).expect(status);
    expect(res.body.code).toBe(code);
  });

  it("answers 409 for the name of another jig", async () => {
    await create().expect(201);
    await create({ ...JIG, name: "Other" }).expect(201);
    const res = await request(app).put(`${jigs}/my-jig`).send({ name: "Other" }).expect(409);
    expect(res.body.code).toBe("DUPLICATE_NAME");
  });
});

describe("DELETE /:projectId/jigs/:jigId", () => {
  it("deletes the project jig, and the app jig with its id shows again", async () => {
    addAppJig("my-jig");
    await create().expect(201);
    const res = await request(app).delete(`${jigs}/my-jig`).expect(204);
    expect(res.body).toEqual({});
    expect((await request(app).get(`${jigs}/my-jig`)).body.source).toBe("app");
  });

  it.each([
    [400, "Bad-ID", undefined],
    [400, "__global_default__", "RESERVED_ID"],
    [404, "ghost", "NOT_FOUND"],
  ])("answers %i for the id %s", async (status, id, code) => {
    const res = await request(app).delete(`${jigs}/${id}`).expect(status);
    expect(res.body.code).toBe(code);
  });

  it("answers 409 with the references while the project uses the jig", async () => {
    await create().expect(201);
    await request(app).put(`${jigs}/default`).send({ jigId: "my-jig" }).expect(200);
    const res = await request(app).delete(`${jigs}/my-jig`).expect(409);
    expect(res.body).toMatchObject({
      code: "JIG_REFERENCED",
      references: [
        { type: "project-default", projectId: "project-1", projectName: "Test Project" },
      ],
    });
    expect(fs.existsSync(jigFile("my-jig"))).toBe(true);
  });
});

describe("the default jig of a project", () => {
  const read = async () => (await request(app).get(`${jigs}/default`).expect(200)).body;
  const put = (jigId: unknown) => request(app).put(`${jigs}/default`).send({ jigId });

  it("is the one of the project, then of the app, then the built-in one", async () => {
    expect(await read()).toEqual({ jigId: "__global_default__", source: "global" });

    addAppJig("app-jig");
    await create().expect(201);
    setAppDefault("app-jig");
    expect(await read()).toEqual({ jigId: "app-jig", source: "app" });

    expect((await put("my-jig").expect(200)).body).toEqual({ jigId: "my-jig" });
    expect(savedConfig().jigs).toEqual({ defaultJig: "my-jig" });
    expect(await read()).toEqual({ jigId: "my-jig", source: "project" });

    expect((await put(null).expect(200)).body).toEqual({ jigId: null });
    expect(savedConfig()).not.toHaveProperty("jigs");
    expect(await read()).toEqual({ jigId: "app-jig", source: "app" });
  });

  it("can be the built-in one, also when the app has another default", async () => {
    addAppJig("app-jig");
    setAppDefault("app-jig");
    await put("__global_default__").expect(200);
    expect(await read()).toEqual({ jigId: "__global_default__", source: "project" });
  });

  it.each([
    ["My Jig!", /invalid jig id/i],
    ["nonexistent", /not found/i],
  ])("PUT returns 400 for the id %s", async (jigId, error) => {
    const res = await put(jigId).expect(400);
    expect(res.body.error).toMatch(error);
    expect(savedConfig()).not.toHaveProperty("jigs");
  });

  it("PUT returns 500 when roubo.yaml cannot be written", async () => {
    await create().expect(201);
    blockConfigFile();
    const res = await put("my-jig").expect(500);
    expect(res.body.error).toMatch(/roubo\.yaml/);
  });
});

describe("the issue type mappings of a project", () => {
  const url = `${jigs}/issue-type-mappings`;
  const read = async () => (await request(app).get(url).expect(200)).body;
  const put = (mappings: unknown) => request(app).put(url).send({ mappings });

  it("are saved in roubo.yaml beside the default jig, and an empty map removes them", async () => {
    expect(await read()).toEqual({ mappings: {} });

    await create().expect(201);
    await request(app).put(`${jigs}/default`).send({ jigId: "my-jig" }).expect(200);
    const mappings = { Bug: "my-jig", Feature: "__global_default__" };
    expect((await put(mappings).expect(200)).body).toEqual({ mappings });
    expect(savedConfig().jigs).toEqual({ defaultJig: "my-jig", issueTypeMappings: mappings });
    expect(await read()).toEqual({ mappings });

    expect((await put({}).expect(200)).body).toEqual({ mappings: {} });
    expect(savedConfig().jigs).toEqual({ defaultJig: "my-jig" });
    expect(await read()).toEqual({ mappings: {} });
  });

  it("leave no jigs section when nothing else is in it", async () => {
    await put({ Bug: "__global_default__" }).expect(200);
    await put({}).expect(200);
    expect(savedConfig()).not.toHaveProperty("jigs");
  });

  it.each([
    [{ Bug: "nonexistent" }, /not found/i],
    [{ Bug: "My Jig!" }, /invalid jig id/i],
    [{ Bug: 7 }, /must be strings/i],
    [{ ["B".repeat(201)]: "__global_default__" }, /too long/i],
    ["bad", /object/i],
    [[], /object/i],
  ])("PUT returns 400 for %j", async (mappings, error) => {
    const res = await put(mappings).expect(400);
    expect(res.body.error).toMatch(error);
    expect(savedConfig()).not.toHaveProperty("jigs");
  });

  it("PUT returns 400 for more than 100 types", async () => {
    const types = Array.from({ length: 101 }, (_, i) => [`Type ${i}`, "__global_default__"]);
    const res = await put(Object.fromEntries(types)).expect(400);
    expect(res.body.error).toMatch(/max 100/);
  });

  it("PUT returns 500 when roubo.yaml cannot be written", async () => {
    blockConfigFile();
    const res = await put({ Bug: "__global_default__" }).expect(500);
    expect(res.body.error).toMatch(/roubo\.yaml/);
  });
});

describe("POST /:projectId/benches/:benchId/inject-jig", () => {
  const url = "/project-1/benches/1/inject-jig";
  const content =
    "{{bench.id}}|{{bench.branch}}|{{project.name}}|{{issueNumber}}|{{issueKey}}|{{issueTitle}}|{{issueUrl}}|{{issueBody}}|{{comments}}";
  const inject = (body: object = { jigId: "my-jig" }) => request(app).post(url).send(body);
  const ISSUE_URL = "https://github.com/owner/repo/issues/42";
  const ISSUE: AssignedIssue = {
    number: 42,
    integrationId: tracker.id,
    externalId: "owner/repo#42",
    title: "Fix the widget",
  };

  function addBench(assignedIssue?: AssignedIssue): Bench {
    return live.addBench({
      projectId: "project-1",
      branch: "feature/test",
      workspacePath: live.dir,
      ...(assignedIssue && { assignedIssue }),
    });
  }

  /** Inject the jig in a session of a bench with this issue, and answer the text that it got. */
  async function injected(assignedIssue?: AssignedIssue): Promise<string> {
    const { pty } = await openAgentSession(addBench(assignedIssue), agent.id);
    const res = await inject().expect(200);
    expect(pty.write).toHaveBeenCalledTimes(1);
    const text = String(pty.write.mock.calls[0][0]);
    expect(text.endsWith("\n\r")).toBe(true);
    expect(res.body).toEqual({ success: true, resolvedLength: text.length - 1 });
    return text.trimEnd();
  }

  beforeEach(async () => {
    await create({ ...JIG, content }).expect(201);
  });

  it("writes the jig with the values of the bench, and calls no tracker without an issue", async () => {
    live.saveConfig("project-1", { integration: { plugin: tracker.id } });
    expect(await injected()).toBe("1|feature/test|Test Project||||||");
    expect(tracker.calls()).toEqual([]);
  });

  it("does not press Enter when the settings turn auto-execute off", async () => {
    state.saveSettings({ theme: "dark", jigs: { autoInject: true, autoExecute: false } });
    const { pty } = await openAgentSession(addBench(), agent.id);
    await inject().expect(200);
    expect(String(pty.write.mock.calls[0][0])).not.toContain("\r");
  });

  it("writes the issue and its comments as the tracker has them now", async () => {
    live.saveConfig("project-1", { integration: { plugin: tracker.id } });
    tracker.addWithComment(
      {
        externalId: ISSUE.externalId,
        externalUrl: ISSUE_URL,
        title: "Fix the big widget",
        body: "It is broken.",
      },
      "I see it too",
    );
    expect(await injected(ISSUE)).toBe(
      `1|feature/test|Test Project|42||Fix the big widget|${ISSUE_URL}|It is broken.|## Comments\n\n**octocat:**\nI see it too`,
    );
  });

  it("writes what the bench knows of the issue when the tracker does not answer", async () => {
    live.saveConfig("project-1", { integration: { plugin: tracker.id } });
    tracker.refuse("getIssue", "the tracker is down");
    const lines = consoleLines();
    expect(await injected({ ...ISSUE, externalUrl: ISSUE_URL })).toBe(
      `1|feature/test|Test Project|42||Fix the widget|${ISSUE_URL}||`,
    );
    expect(lines.join("\n")).toContain("Failed to fetch owner/repo#42");
  });

  it("writes what the bench knows of an issue that has a key and no number", async () => {
    const issue = {
      integrationId: "jira-self-hosted",
      externalId: "PROJ-45",
      title: "Add billing dashboard",
      externalUrl: "https://jira.example.com/browse/PROJ-45",
    };
    expect(await injected(issue)).toBe(
      "1|feature/test|Test Project||PROJ-45|Add billing dashboard|https://jira.example.com/browse/PROJ-45||",
    );
  });

  it("writes an alert from what the bench keeps of it, and calls no tracker", async () => {
    live.saveConfig("project-1", { integration: { plugin: tracker.id } });
    const alertUrl = "https://github.com/owner/repo/security/code-scanning/117";
    const text = await injected({
      number: 117,
      integrationId: tracker.id,
      externalId: "owner/repo#code-scanning-117",
      title: "SQL injection",
      issueType: "security-code-scanning",
      raw: {
        html_url: alertUrl,
        rule: { description: "SQL injection", security_severity_level: "high" },
        most_recent_instance: { location: { path: "src/db.ts", start_line: 12 } },
      },
    });
    expect(text).toContain(`|117||SQL injection|${alertUrl}|`);
    expect(text).toContain("**Location:** src/db.ts:12");
    expect(tracker.calls()).toEqual([]);
  });

  it("writes to the session that the request names, and else to the first agent session", async () => {
    const bench = addBench();
    openSession(bench);
    const first = await openAgentSession(bench, agent.id);
    const second = await openAgentSession(bench, agent.id);
    await inject({ jigId: "my-jig", sessionId: second.session.id }).expect(200);
    expect(first.pty.write).not.toHaveBeenCalled();
    expect(second.pty.write).toHaveBeenCalledTimes(1);

    await inject().expect(200);
    expect(first.pty.write).toHaveBeenCalledTimes(1);
    expect(second.pty.write).toHaveBeenCalledTimes(1);
  });

  it("returns 404 when no session of the bench is a live agent", async () => {
    const bench = addBench();
    openSession(bench);
    const { session, pty } = await openAgentSession(bench, agent.id);
    pty._emit("exit", { exitCode: 0 });
    for (const body of [
      { jigId: "my-jig" },
      { jigId: "my-jig", sessionId: session.id },
      { jigId: "my-jig", sessionId: "nonexistent" },
    ]) {
      const res = await inject(body).expect(404);
      expect(res.body.error).toMatch(/no active agent session/i);
    }
  });

  it.each([
    [400, /jigId/, url, {}],
    [400, /invalid jig id/i, url, { jigId: "../etc/passwd" }],
    [400, /invalid jig id/i, url, { jigId: "Feature-Dev" }],
    [400, /invalid bench id/i, "/project-1/benches/notanumber/inject-jig", { jigId: "my-jig" }],
    [404, /project not found/i, "/unknown/benches/1/inject-jig", { jigId: "my-jig" }],
    [404, /bench not found/i, "/project-1/benches/2/inject-jig", { jigId: "my-jig" }],
    [404, /jig not found/i, url, { jigId: "nonexistent" }],
  ])("returns %i with %s for %s and %j", async (status, error, target, body) => {
    addBench();
    const res = await request(app).post(target).send(body).expect(status);
    expect(res.body.error).toMatch(error);
  });
});
