import { beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { parse } from "yaml";
import type { RouboConfig } from "@roubo/shared";
import router from "./benches-settings.js";
import { appWith } from "../test/app.js";
import { useLiveProjects } from "../test/live-projects.js";
import { whileWriteFails } from "../test/write-fails.js";
import { expectConsole } from "../../shared/test/console.js";

const live = useLiveProjects();
const app = appWith("/", router);
const url = "/project-1/benches/overrides";
let configPath: string;

const saved = () => parse(fs.readFileSync(configPath, "utf8")) as RouboConfig;

beforeEach(() => {
  const project = live.addProject("project-1", { benches: { max: 3 } });
  configPath = path.join(project.repoPath, ".roubo", "roubo.yaml");
});

describe("GET /:projectId/benches/overrides", () => {
  it("returns null when no bench override is set", async () => {
    const res = await request(app).get(url).expect(200);
    expect(res.body).toEqual({ enforceIssueDependencies: null });
  });

  it("returns the value of the project config", async () => {
    live.saveConfig("project-1", { benches: { max: 3, enforceIssueDependencies: false } });
    const res = await request(app).get(url).expect(200);
    expect(res.body).toEqual({ enforceIssueDependencies: false });
  });

  it("returns 404 when project is not found", async () => {
    const res = await request(app).get("/nonexistent/benches/overrides").expect(404);
    expect(res.body).toEqual({ error: "Project not found" });
  });
});

describe("PUT /:projectId/benches/overrides", () => {
  it("saves enforceIssueDependencies in roubo.yaml, and the next read gives it", async () => {
    const res = await request(app).put(url).send({ enforceIssueDependencies: true }).expect(200);
    expect(res.body).toEqual({ enforceIssueDependencies: true });
    expect(saved().benches).toEqual({ max: 3, enforceIssueDependencies: true });
    const read = await request(app).get(url).expect(200);
    expect(read.body).toEqual({ enforceIssueDependencies: true });
  });

  it("removes the key when null is sent, and keeps the other benches fields", async () => {
    live.saveConfig("project-1", { benches: { max: 3, enforceIssueDependencies: true } });
    const res = await request(app).put(url).send({ enforceIssueDependencies: null }).expect(200);
    expect(res.body).toEqual({ enforceIssueDependencies: null });
    expect(saved().benches).toEqual({ max: 3 });
    const read = await request(app).get(url).expect(200);
    expect(read.body).toEqual({ enforceIssueDependencies: null });
  });

  it.each([
    ["the body is empty", "benches:\n  max: 3\n", {}],
    [
      "null is sent and there is no benches section",
      "jigs: {}\n",
      { enforceIssueDependencies: null },
    ],
  ])("leaves the file as it is when %s", async (_case, content, body) => {
    fs.writeFileSync(configPath, content);
    const res = await request(app).put(url).send(body).expect(200);
    expect(res.body).toEqual({ enforceIssueDependencies: null });
    expect(fs.readFileSync(configPath, "utf8")).toBe(content);
  });

  it("returns 404 when project is not found", async () => {
    const res = await request(app)
      .put("/nonexistent/benches/overrides")
      .send({ enforceIssueDependencies: true })
      .expect(404);
    expect(res.body).toEqual({ error: "Project not found" });
  });

  it.each(["yes", 1])("returns 400 for the value %j", async (enforceIssueDependencies) => {
    const res = await request(app).put(url).send({ enforceIssueDependencies }).expect(400);
    expect(res.body.error).toMatch(/boolean/);
    expect(saved().benches).toEqual({ max: 3 });
  });

  it("returns 500 when the file cannot be written", async () => {
    const res = await whileWriteFails(configPath, async () =>
      request(app).put(url).send({ enforceIssueDependencies: true }).expect(500),
    );
    expect(res.body.error).toMatch(/roubo\.yaml/);
  });

  it("saves over a file that holds no object, although the project does not load it", async () => {
    fs.writeFileSync(configPath, "just a string\n");
    const lines = expectConsole("info", "outcome=rejected");
    const res = await request(app).put(url).send({ enforceIssueDependencies: true }).expect(200);
    expect(res.body).toEqual({ enforceIssueDependencies: true });
    expect(saved()).toEqual({ benches: { enforceIssueDependencies: true } });
    expect(lines).toHaveLength(1);
  });

  // The PUT handler reads and writes roubo.yaml, so it is rate-limited (CodeQL
  // js/missing-rate-limiting #86). The draft-7 headers show that the limiter is
  // on the route.
  it("attaches RateLimit response headers (limiter is mounted)", async () => {
    const res = await request(app).put(url).send({ enforceIssueDependencies: true }).expect(200);
    expect(res.headers["ratelimit"]).toBeDefined();
    expect(res.headers["ratelimit-policy"]).toBeDefined();
  });
});
