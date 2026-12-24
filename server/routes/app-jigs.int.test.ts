import fs from "node:fs";
import path from "node:path";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import router from "./app-jigs.js";
import * as state from "../services/state.js";
import { APP_JIGS_DIR, JIG, useNoJigs } from "../test/jigs.js";
import { useLiveProjects } from "../test/live-projects.js";

const live = useLiveProjects();
useNoJigs();
const app = express();
app.use(express.json({ limit: "210kb" }));
app.use("/", router);

const create = (body: object = JIG) => request(app).post("/").send(body);
const jigFile = (id: string) => path.join(APP_JIGS_DIR, `${id}.md`);
const listed = async () =>
  ((await request(app).get("/").expect(200)).body as { id: string }[]).map((jig) => jig.id);

describe("GET /", () => {
  it("lists the built-in default jig and each app jig, without the content", async () => {
    await create().expect(201);
    const res = await request(app).get("/").expect(200);
    expect(res.body).toMatchObject([
      { id: "__global_default__" },
      { id: "my-jig", name: JIG.name, description: JIG.description, source: "app" },
    ]);
    expect(res.body[1]).not.toHaveProperty("content");
  });
});

describe("POST /", () => {
  it("creates a jig in the app folder, and answers 201 with it", async () => {
    const res = await create({ ...JIG, icon: "bug", agentPluginId: "codex" }).expect(201);
    expect(res.body).toMatchObject({
      ...JIG,
      id: "my-jig",
      icon: "bug",
      agentPluginId: "codex",
      source: "app",
      sizeWarning: false,
    });
    expect((await request(app).get("/my-jig").expect(200)).body).toEqual(res.body);
    expect(fs.readFileSync(jigFile("my-jig"), "utf8")).toContain(JIG.content);
  });

  it.each([
    [400, "INVALID_NAME", { ...JIG, name: "" }],
    [400, "INVALID_DESCRIPTION", { ...JIG, description: " " }],
    [400, "INVALID_ICON", { ...JIG, icon: "" }],
    [400, "INVALID_AGENT_PLUGIN_ID", { ...JIG, agentPluginId: "Codex CLI" }],
    [400, "INVALID_CONTENT", { ...JIG, content: "x".repeat(200 * 1024 + 1) }],
    [400, "RESERVED_ID", { ...JIG, name: "Default" }],
  ])("answers %i with the code %s", async (status, code, body) => {
    const res = await create(body).expect(status);
    expect(res.body).toMatchObject({ code, error: expect.any(String) });
    expect(await listed()).toEqual(["__global_default__"]);
  });

  it("answers 409 for a second jig with the id or the name of a jig", async () => {
    await create().expect(201);
    expect((await create({ ...JIG, name: "My  Jig" }).expect(409)).body.code).toBe("DUPLICATE_ID");

    // A file that was renamed by hand keeps the name and has another id.
    fs.renameSync(jigFile("my-jig"), jigFile("other"));
    expect((await create().expect(409)).body.code).toBe("DUPLICATE_NAME");
  });

  it("answers 500 and no detail when the jig cannot be written", async () => {
    fs.writeFileSync(APP_JIGS_DIR, "not a folder");
    const res = await create().expect(500);
    expect(res.body).toEqual({ error: "Internal server error" });
  });
});

describe("GET /:id", () => {
  it("returns the built-in default jig for __global_default__", async () => {
    const res = await request(app).get("/__global_default__").expect(200);
    expect(res.body).toMatchObject({ id: "__global_default__", content: expect.any(String) });
  });

  it.each([
    [404, "ghost", "Jig not found"],
    [400, "..%2Fetc%2Fpasswd", "Invalid jig id"],
    [400, "MyJig", "Invalid jig id"],
  ])("returns %i for the id %s", async (status, id, error) => {
    const res = await request(app).get(`/${id}`).expect(status);
    expect(res.body).toEqual({ error });
  });
});

describe("PUT /:id", () => {
  it("changes the fields that it gets, and keeps the others", async () => {
    await create({ ...JIG, agentPluginId: "codex" }).expect(201);
    const res = await request(app).put("/my-jig").send({ description: "updated" }).expect(200);
    const expected = { ...JIG, agentPluginId: "codex", description: "updated" };
    expect(res.body).toMatchObject(expected);
    expect((await request(app).get("/my-jig")).body).toMatchObject(expected);
  });

  it.each([
    [400, "Invalid-ID", undefined],
    [400, "__global_default__", "RESERVED_ID"],
    [404, "ghost", "NOT_FOUND"],
  ])("answers %i for the id %s", async (status, id, code) => {
    const res = await request(app).put(`/${id}`).send({ description: "x" }).expect(status);
    expect(res.body.code).toBe(code);
  });

  it("answers 409 for the name of another jig", async () => {
    await create().expect(201);
    await create({ ...JIG, name: "Other" }).expect(201);
    const res = await request(app).put("/my-jig").send({ name: "other" }).expect(409);
    expect(res.body.code).toBe("DUPLICATE_NAME");
    expect((await request(app).get("/my-jig")).body.name).toBe("My Jig");
  });
});

describe("DELETE /:id", () => {
  it("deletes a jig and returns 204", async () => {
    await create().expect(201);
    const res = await request(app).delete("/my-jig").expect(204);
    expect(res.body).toEqual({});
    expect(await listed()).toEqual(["__global_default__"]);
  });

  it.each([
    [400, "Bad-ID", undefined],
    [400, "__global_default__", "RESERVED_ID"],
    [404, "ghost", "NOT_FOUND"],
  ])("answers %i for the id %s", async (status, id, code) => {
    const res = await request(app).delete(`/${id}`).expect(status);
    expect(res.body.code).toBe(code);
  });

  it("answers 409 with each reference while a setting or a project uses the jig", async () => {
    await create().expect(201);
    state.saveSettings({
      theme: "dark",
      jigs: { autoInject: true, autoExecute: true, defaultJigId: "my-jig" },
    });
    live.addProject("project-1", {
      jigs: { defaultJig: "my-jig", issueTypeMappings: { Bug: "my-jig" } },
    });
    const of = { projectId: "project-1", projectName: "Test Project" };

    const res = await request(app).delete("/my-jig").expect(409);
    expect(res.body).toMatchObject({
      code: "JIG_REFERENCED",
      references: [
        { type: "app-default" },
        { type: "project-default", ...of },
        { type: "issue-type-mapping", ...of, issueType: "Bug" },
      ],
    });
    expect(await listed()).toContain("my-jig");
  });
});

describe("POST /preview", () => {
  const content = "{{bench.id}} {{bench.branch}} {{project.name}} {{ports.web}} {{nope}}";
  const SAMPLE = "1 feature/my-change my-app {{ports.web}} {{nope}}";
  const preview = (body: object) => request(app).post("/preview").send(body);

  function addBench(): void {
    live.addProject("project-1", { ports: { web: { base: 4000 } } });
    live.addBench({ id: 2, projectId: "project-1", branch: "feature/real" });
  }

  it("resolves the variables of the bench, and names those that it does not know", async () => {
    addBench();
    const res = await preview({ content, projectId: "project-1", benchId: 2 }).expect(200);
    expect(res.body).toEqual({
      resolved: "2 feature/real Test Project 4001 {{nope}}",
      unresolvedVariables: ["{{nope}}"],
    });
  });

  it.each([
    ["names no bench", {}],
    ["names a project that is not there", { projectId: "missing", benchId: 2 }],
    ["names a bench that is not there", { projectId: "project-1", benchId: 99 }],
    ["has a project id that is no string", { projectId: 123, benchId: 2 }],
  ])("resolves sample values when the request %s", async (_case, body) => {
    addBench();
    const res = await preview({ content, ...body }).expect(200);
    expect(res.body).toEqual({
      resolved: SAMPLE,
      unresolvedVariables: ["{{ports.web}}", "{{nope}}"],
    });
  });

  it.each([{}, { content: "" }])("returns 400 for %j", async (body) => {
    const res = await preview(body).expect(400);
    expect(res.body).toEqual({ error: "content is required" });
  });

  it("returns 400 when content exceeds 200 KB", async () => {
    const res = await preview({ content: "x".repeat(200 * 1024 + 1) }).expect(400);
    expect(res.body.error).toMatch(/200 KB/);
  });
});
