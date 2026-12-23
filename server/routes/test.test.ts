import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The /test router is mounted in every build (server/index.ts), so that an e2e
// run can reset and seed the app. Each of its handlers answers 404 unless
// ROUBO_E2E is "1". That gate is production behaviour: without it, a request to
// the app of a user could reset its state. This file tests the gate of each
// route, and nothing of what a handler does in an e2e run.
//
// A handler that lost its gate would run here. Its services then resolve their
// state below the throwaway home directory that server/test/setup-home.ts gives
// each test file, and not in the home of this machine.

import testRouter from "./test.js";

interface RouteLayer {
  route?: { path: string; methods: Record<string, boolean> };
}

type Method = "get" | "post" | "put" | "patch" | "delete";

// Each route of the router, read from the router itself, so that a route added
// later is checked with no edit of this file.
const routes = (testRouter as unknown as { stack: RouteLayer[] }).stack.flatMap((layer) =>
  layer.route === undefined
    ? []
    : Object.keys(layer.route.methods).map((method) => ({
        method: method as Method,
        path: layer.route?.path ?? "",
      })),
);

const app = express();
app.use(express.json());
app.use("/test", testRouter);

let saved: string | undefined;

beforeEach(() => {
  saved = process.env.ROUBO_E2E;
});

afterEach(() => {
  if (saved === undefined) delete process.env.ROUBO_E2E;
  else process.env.ROUBO_E2E = saved;
});

describe("the /test router outside an e2e run (IP-TC-140)", () => {
  it("has the reset route among its routes", () => {
    expect(routes).toContainEqual({ method: "post", path: "/__reset" });
  });

  it.each(routes)("$method $path answers 404 while ROUBO_E2E is not set", async (route) => {
    delete process.env.ROUBO_E2E;

    const res = await request(app)[route.method](`/test${route.path}`);

    expect(res.status).toBe(404);
    expect(res.text).toBe("");
  });

  // The router caps the requests of one address in a minute, and lifts the cap
  // for an e2e run only. Outside an e2e run the cap must hold.
  it("counts a request against the rate limit while ROUBO_E2E is not set", async () => {
    delete process.env.ROUBO_E2E;

    const res = await request(app).post("/test/__reset");

    expect(res.status).toBe(404);
    expect(res.headers["ratelimit-policy"]).toBe("120;w=60");
  });

  it.each(routes)("$method $path answers 404 while ROUBO_E2E is not 1", async (route) => {
    process.env.ROUBO_E2E = "true";

    const res = await request(app)[route.method](`/test${route.path}`);

    expect(res.status).toBe(404);
    expect(res.text).toBe("");
  });
});
