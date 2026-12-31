import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotesFileSchema } from "../../shared/update-contracts.js";
import { NOTES_FOLDER, readNotes, UpdateNotes } from "./update-notes.js";

const NOTES = { version: "0.6.2", reviewed: true, body: "## New\n- A note." };

let folder: string;
/** The feed host. */
const fetchText = vi.fn(async (_version: string): Promise<string | null> => null);
/** What one run of Roubo has. */
const makeNotes = () => new UpdateNotes({ folder: () => folder, fetchText });

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-update-notes-"));
  fetchText.mockReset().mockResolvedValue(JSON.stringify(NOTES));
});

afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

describe("UpdateNotes", () => {
  it("fetches the notes of a version one time, also for two calls at the same time", async () => {
    const notes = makeNotes();
    expect(await Promise.all([notes.get("0.6.2"), notes.get("0.6.2")])).toEqual([NOTES, NOTES]);
    expect(await notes.get("0.6.2")).toEqual(NOTES);
    expect(fetchText.mock.calls).toEqual([["0.6.2"]]);
  });

  it("gives the kept notes after a restart with no network", async () => {
    await makeNotes().get("0.6.2");
    fetchText.mockReset().mockResolvedValue(null);
    expect(await makeNotes().get("0.6.2")).toEqual(NOTES);
    expect(fetchText).not.toHaveBeenCalled();
  });

  it("keeps the answer with the fields that this build does not know", async () => {
    const answer = JSON.stringify({ ...NOTES, added: "later" });
    fetchText.mockResolvedValue(answer);
    expect(await makeNotes().get("0.6.2")).toEqual(NOTES);
    const file = path.join(folder, NOTES_FOLDER, "0.6.2.json");
    expect(fs.readFileSync(file, "utf-8")).toBe(answer);
  });

  it("tries again after a fetch that gave no notes, and keeps nothing of it", async () => {
    const notes = makeNotes();
    for (const answer of [null, "<html>", JSON.stringify({ ...NOTES, version: "0.6.1" })]) {
      fetchText.mockResolvedValueOnce(answer);
      expect(await notes.get("0.6.2")).toBeNull();
    }
    expect(fs.readdirSync(folder)).toEqual([]);
    expect(await notes.get("0.6.2")).toEqual(NOTES);
  });

  it("fetches again when the kept file is not whole", async () => {
    await makeNotes().get("0.6.2");
    fs.writeFileSync(path.join(folder, NOTES_FOLDER, "0.6.2.json"), '{"version":"0.6');
    expect(await makeNotes().get("0.6.2")).toEqual(NOTES);
    expect(fetchText).toHaveBeenCalledTimes(2);
  });

  it("gives the notes of this run when it cannot write them", async () => {
    fs.writeFileSync(path.join(folder, NOTES_FOLDER), "a file in the place of the folder");
    const notes = makeNotes();
    expect(await notes.get("0.6.2")).toEqual(NOTES);
    expect(await notes.get("0.6.2")).toEqual(NOTES);
    expect(fetchText).toHaveBeenCalledTimes(1);
  });

  it("names no file outside its folder, whatever version a page sends", async () => {
    const version = "../../updates";
    fetchText.mockResolvedValue(JSON.stringify({ ...NOTES, version }));
    await makeNotes().get(version);
    expect(fs.readdirSync(folder)).toEqual([NOTES_FOLDER]);
    expect(fs.readdirSync(path.join(folder, NOTES_FOLDER))).toEqual(["..%2F..%2Fupdates.json"]);
  });
});

describe("readNotes", () => {
  // The desktop app cannot import the schema of the notes file, so its own check must agree.
  it.each([
    ["the notes of a version", NOTES, true],
    ["notes with no text", { ...NOTES, body: "" }, true],
    ["notes that nobody reviewed", { ...NOTES, reviewed: false }, true],
    ["no mark of a review", { ...NOTES, reviewed: undefined }, false],
    ["no body", { ...NOTES, body: undefined }, false],
    ["no version", { ...NOTES, version: undefined }, false],
    ["a list", [NOTES], false],
  ])("agrees with the schema of the notes file on %s", (_name, notes, valid) => {
    expect(NotesFileSchema.safeParse(notes).success).toBe(valid);
    expect(readNotes(JSON.stringify(notes), "0.6.2") !== null).toBe(valid);
  });
});
