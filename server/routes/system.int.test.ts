import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import router from "./system.js";
import { importLoginShellEnv } from "../services/env.js";
import { appWith } from "../test/app.js";
import { consoleLines } from "../test/output.js";

const app = appWith("/", router);
let dir: string;

/** Import the environment of a login shell that is this script, as the server does at start. */
function startWithShell(script: string): string {
  const shell = path.join(dir, "test-shell");
  fs.writeFileSync(shell, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  vi.stubEnv("SHELL", shell);
  importLoginShellEnv();
  return shell;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-system-"));
  vi.stubEnv("PATH", process.env.PATH);
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("GET /status", () => {
  it("reports a successful login-shell import", async () => {
    startWithShell(`printf 'PATH=%s\\0' "$PATH"`);
    const res = await request(app).get("/status").expect(200);
    expect(res.body).toEqual({ loginShellImport: { state: "ok" } });
  });

  it("reports a failed login-shell import with its cause", async () => {
    const lines = consoleLines();
    const shell = startWithShell("exit 3");
    const res = await request(app).get("/status").expect(200);
    expect(res.body.loginShellImport).toEqual({
      state: "failed",
      reason: "error",
      shell,
      timeoutMs: 15_000,
      detail: expect.stringContaining("Command failed"),
    });
    expect(lines).toEqual([
      expect.stringContaining("could not import the login-shell environment"),
    ]);
  });
});
