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

interface RouteLayer {
  route?: { path: string; methods: Record<string, boolean> };
}

type Method = "get" | "post" | "put" | "patch" | "delete";

// Each route of the router, read from the router itself, so that a route added
// later is checked with no edit of this file.
const routes = (screenFixturesRouter as unknown as { stack: RouteLayer[] }).stack.flatMap(
  (layer) =>
    layer.route === undefined
      ? []
      : Object.keys(layer.route.methods).map((method) => ({
          method: method as Method,
          path: layer.route?.path ?? "",
        })),
);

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
  it("has the route of the fixture bench among its routes", () => {
    expect(routes).toContainEqual({ method: "get", path: "/demo/benches/fixture" });
  });

  it.each(routes)(
    "dcb_wu_028_without_the_registration $method $path passes the request on",
    async (route) => {
      // A path parameter takes any value: the route passes the request on
      // before it reads one.
      const url = `/api/projects${route.path.replace(/:[A-Za-z]+/g, "any")}`;

      const res = await request(appOf())[route.method](url);

      expect(res.status, url).toBe(404);
      expect(res.body, url).toEqual({ error: "Project not found" });
    },
  );
});
