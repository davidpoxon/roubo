import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import type { AgentCapabilities } from "@roubo/shared/agent-launch-descriptor-schema";
import type { Bench, ProjectPermissions } from "@roubo/shared";
import router from "./permissions.js";
import { removeConsent } from "../services/plugin-consent-state.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import { useScriptedAgent } from "../test/live-agents.js";
import { useLiveProjects } from "../test/live-projects.js";

const live = useLiveProjects();
const agent = useScriptedAgent({
  id: "acme-agent",
  name: "Acme",
  agentPermissionRuleTiers: ["allow", "deny"],
});
const app = appWith("/", router);
const url = "/project-1/permissions";
const permissionsDir = path.join(state.getRouboDir(), "permissions");
const NONE: ProjectPermissions = { allow: [], deny: [], ask: [] };

const put = (body: unknown) =>
  request(app)
    .put(url)
    .send(body as object);
const saved = async () => (await request(app).get(url).expect(200)).body as ProjectPermissions;

beforeEach(() => {
  fs.rmSync(permissionsDir, { recursive: true, force: true });
  live.addProject("project-1");
});

it.each([
  ["get", "/unknown/permissions"],
  ["put", "/unknown/permissions"],
  ["get", "/unknown/permissions/capabilities"],
  ["post", "/unknown/permissions/resync"],
] as const)("%s %s answers 404 for a project that is not there", async (method, target) => {
  const res = await request(app)[method](target).expect(404);
  expect(res.body).toEqual({ error: "Project not found" });
});

describe("the permissions of a project", () => {
  it("are empty until they are saved, and each save replaces all of them", async () => {
    expect(await saved()).toEqual(NONE);

    const first = {
      allow: ["Bash(npm run *)", "Read(./**)", "Edit(**/*.ts)", "mcp__*"],
      deny: ["Bash(rm:*)"],
      ask: ["Edit(.env*)"],
      posture: "auto-edit",
    };
    expect((await put(first).expect(200)).body).toEqual(first);
    expect(await saved()).toEqual(first);

    const second = { ...NONE, deny: ["Bash(rm:*)"] };
    expect((await put({ deny: second.deny }).expect(200)).body).toEqual(second);
    expect(await saved()).toEqual(second);

    expect((await put({}).expect(200)).body).toEqual(NONE);
    expect(await saved()).toEqual(NONE);
  });

  it.each([
    ["an allow that is no list", { allow: "tool:Bash" }],
    ["a deny that is no list", { deny: "Bash(rm:*)" }],
    ["an ask that is no list", { ask: "Edit(.env*)" }],
    ["an allow rule that is no string", { allow: [123, true] }],
    ["a deny rule that is no string", { deny: [123] }],
    ["more than 100 rules", { allow: Array(101).fill("Bash(*)") }],
    ["a rule of more than 512 characters", { allow: ["x".repeat(513)] }],
  ])("are refused with 400 for %s", async (_case, body) => {
    const res = await put(body).expect(400);
    expect(res.body.error).toMatch(/allow, deny, and ask must be arrays of strings/i);
    expect(await saved()).toEqual(NONE);
  });

  it("are refused with 400 for an unknown posture", async () => {
    const res = await put({ posture: "yolo" }).expect(400);
    expect(res.body.error).toMatch(/posture must be one of read-only, guarded/i);
    expect(await saved()).toEqual(NONE);
  });

  it.each([
    ["allow", "Read(../../../../etc/**)", /path segment/i],
    ["allow", "Read(/etc/**)", /absolute or home-rooted path/i],
    ["ask", "Edit(/var/log/**)", /absolute or home-rooted path/i],
  ])("AP-TC-081 refuse an %s rule that leaves the workspace: %s", async (group, rule, error) => {
    const res = await put({ [group]: [rule] }).expect(400);
    expect(res.body).toEqual({ error: expect.stringMatching(error), rule });
    expect(await saved()).toEqual(NONE);
  });

  // A deny rule cannot grant reach outside the workspace, only remove it, so
  // guarding it would take away the user's only way to forbid an outside path.
  it("keep a deny rule that names a path outside the workspace", async () => {
    const deny = ["Read(~/.ssh/**)", "Read(../../etc/**)"];
    await put({ deny }).expect(200);
    expect((await saved()).deny).toEqual(deny);
  });

  // An empty answer would show a project with no rules, and the next save would
  // write over the deny rules that are still in the file.
  it("answer 500 with the file to correct when it is not valid, and keep it", async () => {
    const file = path.join(permissionsDir, "project-1.json");
    const broken = '{ "deny": ["Bash(rm:*)"], }';
    fs.mkdirSync(permissionsDir, { recursive: true });
    fs.writeFileSync(file, broken);

    const read = await request(app).get(url).expect(500);
    expect(read.body.error).toContain(
      `The permissions file ${file} cannot be used: it is not valid JSON.`,
    );
    const resync = await request(app).post(`${url}/resync`).expect(500);
    expect(resync.body).toEqual(read.body);
    expect(fs.readFileSync(file, "utf-8")).toBe(broken);

    await put({ deny: ["Bash(rm:*)"] }).expect(200);
    expect((await saved()).deny).toEqual(["Bash(rm:*)"]);
  });

  it("answer 500 when they cannot be saved", async () => {
    fs.writeFileSync(permissionsDir, "not a folder");
    const res = await put({ allow: ["Read"] }).expect(500);
    expect(res.body.error).toMatch(/EEXIST|ENOTDIR/);
  });
});

/** An agent whose rules go to `.acme/settings.json` of the workspace. */
function rulesCapability(resync: boolean): AgentCapabilities {
  return {
    workspaceWrites: [
      {
        relPath: ".acme/settings.json",
        format: "json",
        ops: [{ op: "unionArray", path: "permissions.allow", values: ["Bash(npm test:*)"] }],
      },
    ],
    permissions: {
      postures: { "read-only": { args: ["--plan"] }, "full-auto": {} },
      rules: { carrier: "workspace-write", resync },
    },
  };
}

describe("GET /:projectId/permissions/capabilities", () => {
  const read = async () => (await request(app).get(`${url}/capabilities`).expect(200)).body;

  it("reports what the agent of the project honours", async () => {
    agent.launchWith({ capabilities: rulesCapability(true) });
    expect(await read()).toEqual({
      agentPluginId: agent.id,
      agentName: "Acme",
      postures: ["read-only", "full-auto"],
      rules: true,
      // The tier list rides the same response, so the screen can hide a tier the
      // agent would drop without a second request (#1345).
      ruleTiers: ["allow", "deny"],
      resync: true,
    });
    expect(agent.requests()[0].context).toMatchObject({
      projectId: "project-1",
      workspacePath: path.join(live.dir, "repo-project-1"),
    });
  });

  // Each of the two fails open: a project that already uses a tier keeps it.
  it.each([
    ["has no agent", () => removeConsent(agent.id), false],
    ["has an agent that does not answer", () => agent.refuse("no launch"), true],
  ])("reports each rule tier when the project %s", async (_case, arrange, resync) => {
    arrange();
    expect(await read()).toEqual({
      agentPluginId: null,
      agentName: null,
      postures: [],
      rules: true,
      ruleTiers: ["allow", "ask", "deny"],
      resync,
    });
  });
});

describe("POST /:projectId/permissions/resync", () => {
  const resync = async () => (await request(app).post(`${url}/resync`).expect(200)).body;

  /** A bench with a workspace of its own, and the file that the agent keeps its rules in. */
  function addBench(id: number, runtime?: Partial<Bench>) {
    const workspacePath = path.join(live.dir, `bench-${id}`);
    fs.mkdirSync(workspacePath);
    live.addBench({ id, projectId: "project-1", workspacePath }, runtime);
    return { workspacePath, rules: path.join(workspacePath, ".acme", "settings.json") };
  }

  it("writes the rules of the project in the workspace of each bench", async () => {
    agent.launchWith({ capabilities: rulesCapability(true) });
    const permissions = { allow: ["Bash(npm test:*)"], deny: [], ask: [], posture: "read-only" };
    await put(permissions).expect(200);
    const benches = [addBench(1), addBench(2)];

    expect(await resync()).toEqual({ resynced: 2, skipped: 0, errors: [] });
    const { posture, ...rules } = permissions;
    expect(agent.requests()).toMatchObject(
      benches.map(({ workspacePath }, i) => ({
        config: { permissions: { posture, rules } },
        context: { projectId: "project-1", benchId: i + 1, workspacePath },
      })),
    );
    for (const { rules: file } of benches) {
      expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
        permissions: { allow: ["Bash(npm test:*)"] },
      });
    }
  });

  it("AP-TC-080 skips a bench that is being cleared", async () => {
    agent.launchWith({ capabilities: rulesCapability(true) });
    const { rules } = addBench(1, { status: "clearing" });
    expect(await resync()).toEqual({ resynced: 0, skipped: 1, errors: [] });
    expect(fs.existsSync(rules)).toBe(false);
  });

  it("counts a bench as skipped when the agent takes no rules after its launch", async () => {
    agent.launchWith({ capabilities: rulesCapability(false) });
    const { rules } = addBench(1);
    expect(await resync()).toEqual({ resynced: 0, skipped: 1, errors: [] });
    expect(fs.existsSync(rules)).toBe(false);
  });

  it("reports the bench that it cannot write, and writes the others", async () => {
    agent.launchWith({ capabilities: rulesCapability(true) });
    const [first, second] = [addBench(1), addBench(2)];
    fs.writeFileSync(path.dirname(first.rules), "not a folder");
    expect(await resync()).toEqual({
      resynced: 1,
      skipped: 0,
      errors: [{ benchId: 1, message: expect.stringMatching(/EEXIST|ENOTDIR/) }],
    });
    expect(fs.existsSync(second.rules)).toBe(true);
  });
});
