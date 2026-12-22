// The screen fixtures of the Delivery tab (DCB-WU-028) are for development and
// tests: with ROUBO_E2E=1 the server registers the project `demo` with the
// bench `fixture`. These tests are about the app that a user gets: without
// ROUBO_E2E=1 the server registers nothing, and the routes of the fixture
// bench pass each request on.
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import screenFixturesRouter from "../../routes/screen-fixtures.js";
import {
  registerScreenFixturesAtStart,
  screenFixtureRegistration,
  unregisterScreenFixtures,
} from "./screen-fixtures.js";

function appOf() {
  const app = express();
  app.use("/api/projects", screenFixturesRouter);
  // What a server with no fixture bench answers: no route takes the path.
  app.use((_req, res) => res.status(404).json({ error: "Project not found" }));
  return app;
}

afterEach(() => {
  unregisterScreenFixtures();
});

describe("DCB-WU-028 the registration of the fixture project", () => {
  it("dcb_wu_028_without_roubo_e2e_the_server_registers_no_project_demo", () => {
    expect(registerScreenFixturesAtStart({})).toBeUndefined();
    expect(registerScreenFixturesAtStart({ ROUBO_E2E: "0" })).toBeUndefined();
    expect(screenFixtureRegistration()).toBeUndefined();
  });
});

describe("DCB-WU-028 the routes of the fixture bench", () => {
  const base = "/api/projects/demo/benches/fixture";

  it("dcb_wu_028_without_the_registration_each_route_passes_the_request_on", async () => {
    const app = appOf();
    for (const url of [
      base,
      `${base}/delivery/screens/delivery`,
      "/api/projects/demo/benches/0/delivery/v3/timeline",
      "/api/projects/demo/benches/0/delivery/v3/digest",
      "/api/projects/demo/testbench/specs",
      "/api/projects/demo/agents",
    ]) {
      const res = await request(app).get(url);
      expect(res.status, url).toBe(404);
      expect(res.body, url).toEqual({ error: "Project not found" });
    }
  });
});
