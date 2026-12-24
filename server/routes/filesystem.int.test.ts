// The folders that the user can choose a project from, read from the disk.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import router from "./filesystem.js";
import { appWith } from "../test/app.js";

const app = appWith("/", router);
let dir: string;

/** Make these folders in the folder of the test, which is in the home folder. */
const makeDirs = (...names: string[]) =>
  names.forEach((name) => fs.mkdirSync(path.join(dir, name), { recursive: true }));
const browse = (folder: string, query: object = {}) =>
  request(app)
    .get("/")
    .query({ path: folder, ...query });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.homedir(), "browse-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("GET /", () => {
  it("lists the home folder when the request names none, with a rate limit", async () => {
    const res = await request(app).get("/").expect(200);
    expect(res.body.path).toBe(os.homedir());
    expect(res.body.entries).toContainEqual({
      name: path.basename(dir),
      path: dir,
      hasGit: false,
    });
    expect(res.headers["ratelimit-policy"]).toBe("30;w=60");
  });

  it("lists the folders and no file, with the repositories first and then by name", async () => {
    makeDirs("zebra", "beta/.git", "alpha", "gamma/.git");
    fs.writeFileSync(path.join(dir, "notes.txt"), "");
    const { body } = await browse(dir).expect(200);
    expect(body).toEqual({
      path: dir,
      entries: [
        { name: "beta", path: path.join(dir, "beta"), hasGit: true },
        { name: "gamma", path: path.join(dir, "gamma"), hasGit: true },
        { name: "alpha", path: path.join(dir, "alpha"), hasGit: false },
        { name: "zebra", path: path.join(dir, "zebra"), hasGit: false },
      ],
    });
  });

  it("lists a hidden folder only when the user asks for it", async () => {
    makeDirs(".hidden", "visible");
    expect((await browse(dir)).body.entries).toMatchObject([{ name: "visible" }]);
    const { body } = await browse(dir, { showHidden: "true" });
    expect(body.entries).toMatchObject([{ name: ".hidden" }, { name: "visible" }]);
  });

  it("lists a folder outside the home folder only when it is in ROUBO_FILESYSTEM_ROOTS", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-outside-"));
    try {
      const refused = await browse(outside).expect(403);
      expect(refused.body.error).toBe(`Path is outside the allowed roots: ${outside}`);
      await browse(`${dir}/../../${path.basename(outside)}`).expect(403);
      vi.stubEnv("ROUBO_FILESYSTEM_ROOTS", outside);
      expect((await browse(outside).expect(200)).body).toEqual({ path: outside, entries: [] });
    } finally {
      fs.rmdirSync(outside);
    }
  });

  it("answers 400 to a path that no folder can have", async () => {
    for (const wrong of [`${dir}/\0bad`, `${dir}/${"a".repeat(4096)}`]) {
      const { body } = await browse(wrong).expect(400);
      expect(body).toEqual({ error: "Invalid path" });
    }
  });

  it.each<[string, number, string, (folder: string) => void]>([
    ["is not there", 404, "Directory not found", () => undefined],
    ["is a file", 400, "Not a directory", (folder) => fs.writeFileSync(folder, "")],
    [
      "the user cannot read",
      403,
      "Permission denied",
      (folder) => fs.mkdirSync(folder, { mode: 0o000 }),
    ],
  ])("says so for a folder that %s, with %i", async (_what, status, error, make) => {
    const folder = path.join(dir, "folder");
    make(folder);
    try {
      const { body } = await browse(folder).expect(status);
      expect(body).toEqual({ error: `${error}: ${folder}` });
    } finally {
      // Nobody can remove a folder with its parent while they cannot read it.
      if (status === 403) fs.rmdirSync(folder);
    }
  });
});
