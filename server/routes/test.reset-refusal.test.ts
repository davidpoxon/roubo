import fs from "node:fs";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// #1839: POST /test/__reset wipes the state directory of the server. A local
// e2e run used the dev state directory of the developer and removed the
// registered projects and benches. The reset now refuses a state directory of
// the account, before any of its steps runs.
//
// The throwaway home of this test file (server/test/setup-home.ts) stands for
// the home of the account here, so the state directory of the server is the
// dev state directory of that account.
vi.mock("../lib/e2e-state-dir.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/e2e-state-dir.js")>();
  const os = await import("node:os");
  return { ...actual, accountHome: () => os.homedir() };
});

vi.mock("../services/plugin-manager.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/plugin-manager.js")>();
  return { ...actual, shutdown: vi.fn(actual.shutdown) };
});

import * as pluginManager from "../services/plugin-manager.js";
import * as state from "../services/state.js";
import testRouter from "./test.js";

const app = express();
app.use(express.json());
app.use("/test", testRouter);

let saved: string | undefined;

beforeEach(() => {
  saved = process.env.ROUBO_E2E;
  process.env.ROUBO_E2E = "1";
});

afterEach(() => {
  if (saved === undefined) delete process.env.ROUBO_E2E;
  else process.env.ROUBO_E2E = saved;
  vi.restoreAllMocks();
});

describe("POST /test/__reset on a state directory of the account", () => {
  it("answers 500 with the reason, keeps the state files and runs no step of the reset", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const rouboDir = state.getRouboDir();
    const projects = path.join(rouboDir, "projects.json");
    const benches = path.join(rouboDir, "state.json");
    fs.mkdirSync(rouboDir, { recursive: true });
    fs.writeFileSync(projects, '{"projects":[{"id":"mine"}]}');
    fs.writeFileSync(benches, '{"benches":[{"id":1}]}');

    const res = await request(app).post("/test/__reset");

    expect(res.status).toBe(500);
    expect(res.body.error).toBe(
      `wipePersistedTestState refuses to wipe the state directory of this account: ${rouboDir}. Start the server of an e2e run with a throwaway home directory, as playwright.config.ts does.`,
    );
    expect(fs.readFileSync(projects, "utf8")).toBe('{"projects":[{"id":"mine"}]}');
    expect(fs.readFileSync(benches, "utf8")).toBe('{"benches":[{"id":1}]}');
    expect(pluginManager.shutdown).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith("/test/__reset failed:", res.body.error);
  });
});
