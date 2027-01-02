import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectConsole } from "../../shared/test/console.js";
import { diskWritesOf } from "../../shared/test/disk-writes.js";
import { LAYOUT_FILENAME, LAYOUT_WRITE_DELAY_MS, LayoutFileStore } from "./layout-file-store.js";

const BOUNDS = { x: 10, y: 20, width: 800, height: 600 };
const TREE = { direction: "row", children: [{ session: "s1" }, { session: "s2" }] };

let folder: string;
let file: string;
const makeStore = () => new LayoutFileStore(() => folder);
const written = () => JSON.parse(fs.readFileSync(file, "utf-8")) as unknown;

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-layout-"));
  file = path.join(folder, LAYOUT_FILENAME);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(folder, { recursive: true, force: true });
});

describe("LayoutFileStore", () => {
  it("writes the bounds and the split trees, and reads them on the next start", () => {
    const store = makeStore();
    store.setBounds("main", BOUNDS);
    store.setSplit("shop:7", TREE);
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    const layout = {
      version: 1,
      windows: [{ key: "main", bounds: BOUNDS }],
      splits: { "shop:7": TREE },
    };
    expect(written()).toEqual(layout);
    expect(makeStore().get()).toEqual(layout);
  });

  it("writes one time, after the last change of a series", () => {
    const store = makeStore();
    store.setBounds("main", BOUNDS);
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS - 1);
    store.setBounds("main", { ...BOUNDS, x: 11 });
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS - 1);
    expect(fs.existsSync(file)).toBe(false);
    const writes = diskWritesOf(folder, () => vi.advanceTimersByTime(1));
    expect(written()).toMatchObject({ windows: [{ key: "main", bounds: { x: 11 } }] });
    expect(writes).toEqual([`flush ${LAYOUT_FILENAME}.tmp`, `rename to ${LAYOUT_FILENAME}`]);
  });

  it("keeps the file that is there when a write stops before the end", () => {
    const store = makeStore();
    store.setBounds("main", BOUNDS);
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    const before = written();
    expectConsole("error", "window layout not written");
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw new Error("disk full");
    });
    store.setBounds("main", { ...BOUNDS, x: 99 });
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    expect(written()).toEqual(before);
  });

  it("writes the change that waits at once on quit, and not one that comes after", () => {
    const store = makeStore();
    store.setBounds("main", BOUNDS);
    store.pause();
    const layout = { version: 1, windows: [{ key: "main", bounds: BOUNDS }], splits: {} };
    expect(written()).toEqual(layout);
    store.removeWindow("main");
    store.pause();
    vi.advanceTimersByTime(10 * LAYOUT_WRITE_DELAY_MS);
    expect(written()).toEqual(layout);
  });

  it("writes a change that came during the quit when a page stops the quit", () => {
    const store = makeStore();
    store.pause();
    store.setBounds("main", BOUNDS);
    store.resume();
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    expect(written()).toMatchObject({ windows: [{ key: "main", bounds: BOUNDS }] });
  });

  it("refuses a split tree that the file cannot hold, and keeps the one before it", () => {
    const store = makeStore();
    store.setSplit("shop:7", TREE);
    expect(() => store.setSplit("shop:7", { size: 1n })).toThrow(TypeError);
    expect(store.get().splits).toEqual({ "shop:7": TREE });
  });

  it("removes a window that closed and a split tree that is gone", () => {
    const store = makeStore();
    store.setBounds("main", BOUNDS);
    store.setSplit("shop:7", TREE);
    store.removeWindow("main");
    store.setSplit("shop:7", null);
    expect(store.get()).toEqual({ version: 1, windows: [], splits: {} });
  });

  it.each(["not json", "[]", '{"version":2,"windows":[],"splits":{"shop:7":{}}}'])(
    "starts with an empty layout when the file holds %s",
    (text) => {
      fs.writeFileSync(file, text);
      expectConsole("warn", "starting with an empty one");
      expect(makeStore().get()).toEqual({ version: 1, windows: [], splits: {} });
    },
  );

  it("leaves out only the windows that have no usable bounds", () => {
    const windows = [{ key: "a" }, { bounds: BOUNDS }, null, { key: "b", bounds: BOUNDS }];
    fs.writeFileSync(file, JSON.stringify({ version: 1, windows, splits: {} }));
    expect(makeStore().get().windows).toEqual([{ key: "b", bounds: BOUNDS }]);
  });
});
