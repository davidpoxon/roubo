import "./test/fake-network.js";
import { useLiveServer } from "./test/live-server.js";
import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expectConsole } from "../shared/test/console.js";

const VALID_ID = "11111111-2222-4333-8444-555555555555";
const BROKEN_FILE = "66666666-7777-4888-8999-000000000000.json";

const sha256 = (file: string) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

describe("a start with a terminal session file that cannot be read", () => {
  let broken = "";
  let digestBefore = "";
  let warnings: string[] = [];

  const server = useLiveServer((live) => {
    const dir = live.stateFile("terminal-sessions");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${VALID_ID}.json`),
      JSON.stringify({
        session: {
          id: VALID_ID,
          benchKey: "demo:1",
          label: "Terminal 1",
          createdAt: "2026-01-01T00:00:00.000Z",
          status: "live",
        },
        buffer: ["data"],
        persistedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    broken = path.join(dir, BROKEN_FILE);
    fs.writeFileSync(broken, '{"session": {');
    digestBefore = sha256(broken);
    warnings = expectConsole("warn", /session file/);
  });

  it("PU-TC-060 lists the valid session, logs the other file and keeps it", async () => {
    const res = await fetch(`${server.origin}/api/projects/demo/benches/1/terminals`);

    expect(await res.json()).toEqual([expect.objectContaining({ id: VALID_ID })]);
    expect(warnings).toEqual([expect.stringContaining(broken)]);
    expect(sha256(broken)).toBe(digestBefore);
  });
});
