import "./test/fake-network.js";
import { useLiveServer } from "./test/live-server.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { COVERED_FILES } from "@roubo/shared/state-model/covered-files";
import * as runner from "@roubo/shared/state-runner";
import type { Step } from "@roubo/shared/state-steps/registry";
import { allowConsole } from "../shared/test/console.js";

/** What the start did, in its order: the steps, the end of `openState`, and each read by a service. */
const events = vi.hoisted((): string[] => []);

// The steps of the test, up to the format 5.
vi.mock("../shared/state-steps/registry.js", () => {
  const STEPS = [1, 2, 3, 4, 5].map((to): Step => ({
    to,
    title: "a step of the test",
    root: "roubo",
    touches: ["settings.json"],
    up: (files) => {
      events.push(`step ${to}`);
      return files;
    },
    oneWay: "A step of the test.",
  }));
  return { STEPS, HEAD_FORMAT: 5 };
});

vi.mock("@roubo/shared/state-runner", async (importActual) => {
  const actual = await importActual<typeof runner>();
  const openState: typeof actual.openState = (input) => {
    events.push("open");
    const result = actual.openState(input);
    events.push("opened");
    return result;
  };
  return { ...actual, openState };
});

const json = (file: string): unknown => JSON.parse(fs.readFileSync(file, "utf-8"));

/** A state folder at this format, with one project. */
function putState(folder: string, format: number, version: string): void {
  fs.mkdirSync(folder, { recursive: true });
  const put = (file: string, content: unknown) =>
    fs.writeFileSync(path.join(folder, file), JSON.stringify(content));
  put("state-format.json", { recordFormat: 1, format, writtenBy: { version } });
  put("projects.json", { projects: [{ id: "demo", repoPath: "/repos/demo" }] });
  put("state.json", { benches: [], schemaVersion: 1 });
  put("settings.json", { theme: "light" });
}

describe("the start of the server on state of an older format", () => {
  const server = useLiveServer((live) => {
    allowConsole("log", /^State format: step \d \(up\) done$/);
    const folder = path.dirname(live.stateFile("state.json"));
    putState(folder, 3, "0.5.0");
    const read = fs.readFileSync;
    const covered = COVERED_FILES.map((file) => path.join(folder, file.path));
    vi.spyOn(fs, "readFileSync").mockImplementation(((...args: Parameters<typeof read>) => {
      const file = String(args[0]);
      const isCovered = covered.some((each) => file === each || file.startsWith(each + path.sep));
      if (isCovered) events.push(`read ${path.relative(folder, file)}`);
      return read(...args);
    }) as typeof read);
  });

  it("PU-TC-051 runs the due steps one time, before a service reads a state file", () => {
    const started = [...events];
    // The reads between these two are those of the runner.
    const opened = started.indexOf("opened");
    expect(started.indexOf("open")).toBe(0);
    expect(started.slice(opened).filter((event) => event.startsWith("read"))).not.toEqual([]);

    expect(started.filter((event) => event.startsWith("step"))).toEqual(["step 4", "step 5"]);
    const { version } = json("package.json") as { version: string };
    const format = { format: 5, writtenBy: { version } };
    expect(json(server.stateFile("state-format.json"))).toMatchObject(format);

    const again = runner.openState({
      roots: { roubo: path.dirname(server.stateFile("state.json")) },
      build: { version },
      log: (_event, { step }) => events.push(`logged ${step}`),
    });

    expect(again).toEqual({ status: "ready" });
    expect(events.slice(started.length).filter((event) => /^(step|logged)/.test(event))).toEqual(
      [],
    );
    expect(json(server.stateFile("state-format.json"))).toMatchObject(format);
  });
});

describe("a server with no desktop app", () => {
  // The registry of the child, whose head format is 5.
  const STEP =
    '{ root: "roubo", touches: [], up: (files) => files, oneWay: "A step of the test." }';
  const REGISTRY = `export const STEPS = [1, 2, 3, 4, 5].map((to) => ({ to, ...${STEP} }));
    export const HEAD_FORMAT = 5;`;
  const HOOK = `import { registerHooks } from "node:module";
    registerHooks({
      load: (url, context, next) =>
        /state-steps\\/registry\\.ts/.test(url)
          ? { format: "module", source: ${JSON.stringify(REGISTRY)}, shortCircuit: true }
          : next(url, context),
    });`;

  let home = "";
  let folder = "";

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.homedir(), "alone-"));
    folder = path.join(home, ".roubo-dev", path.basename(path.resolve(import.meta.dirname, "..")));
  });

  const digests = () =>
    Object.fromEntries(
      ["projects.json", "state.json", "settings.json", "state-format.json"].map((file) => [
        file,
        crypto
          .createHash("sha256")
          .update(fs.readFileSync(path.join(folder, file)))
          .digest("hex"),
      ]),
    );

  it("PU-TC-123 stops with one message on state of a newer format, and changes no file", async () => {
    putState(folder, 7, "0.6.1");
    const before = digests();
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "--import",
        `data:text/javascript,${encodeURIComponent(HOOK)}`,
        path.join(import.meta.dirname, "index.ts"),
      ],
      {
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          SHELL: "/bin/sh",
          // Those of the terminal that runs this test, such as #877.
          ROUBO_PRODUCTION: undefined,
          ROUBO_PORT: undefined,
        },
      },
    );
    let output = "";
    child.stdout.on("data", (data: Buffer) => (output += data.toString()));
    child.stderr.on("data", (data: Buffer) => (output += data.toString()));
    const [code] = (await once(child, "close")) as [number | null];

    expect(output.trim().split("\n")).toEqual([expect.stringMatching(/Roubo 0\.6\.1 wrote /)]);
    expect(output).toContain(folder);
    expect(output).toContain("formats up to 5");
    expect(code).toBe(1);
    expect(digests()).toEqual(before);
    expect(fs.existsSync(path.join(folder, "state-copy"))).toBe(false);
  });
});
