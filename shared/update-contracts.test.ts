// The bridge of the page has its types in an ambient file, which an import cannot load.
/// <reference types="../client/src/global" />
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkContractCompatibility, type JsonSchema } from "../scripts/contract-compatibility.js";
import { baselineText, generatedSchema } from "./test/contract-schemas.js";
import {
  BuildFileSchema,
  BuildRecordSchema,
  ChannelFeedSchema,
  NotesFileSchema,
  UpdateRecordSchema,
  type NotesFile,
  type UpdatesState,
} from "./update-contracts.js";

const DATE = "2026-01-02T03:04:05Z";

const buildFile = {
  url: "https://example.com/roubo-1.2.0.zip",
  name: "1.2.0",
  notes: "",
  pub_date: DATE,
  size: 1024,
  sha256: "a".repeat(64),
};

const feedBuild = {
  version: "1.2.0",
  kind: "stable",
  buildDate: DATE,
  url: buildFile.url,
  size: 1024,
  sha256: buildFile.sha256,
  stateFormat: 1,
};

/** Each contract, with a value that holds the required fields only. */
const contracts = [
  {
    name: "ChannelFeed",
    schema: ChannelFeedSchema,
    value: { feedFormat: 1, channel: "stable", head: "1.2.0", builds: [feedBuild] },
  },
  { name: "BuildFile", schema: BuildFileSchema, value: buildFile },
  {
    name: "NotesFile",
    schema: NotesFileSchema,
    value: { version: "1.2.0", reviewed: false, body: "A faster start." },
  },
  {
    name: "BuildRecord",
    schema: BuildRecordSchema,
    value: {
      recordFormat: 1,
      version: "1.2.0",
      kind: "stable",
      buildDate: DATE,
      stateFormat: 1,
      ...buildFile,
    },
  },
  {
    name: "UpdateRecord",
    schema: UpdateRecordSchema,
    value: { recordFormat: 1, channel: "edge", lastCheck: null },
  },
];

const addedLater = { by: "a later build" };

describe("PU-TC-078: the update contracts change only by added fields", () => {
  it.each(contracts)("$name keeps a field that it does not know", ({ schema, value }) => {
    const later = { ...value, addedLater };
    expect(schema.parse(later)).toEqual(later);
  });

  it("keeps a field that it does not know in a build of the feed", () => {
    const later = {
      feedFormat: 1,
      channel: "stable",
      head: "1.2.0",
      builds: [{ ...feedBuild, addedLater }],
    };
    expect(ChannelFeedSchema.parse(later)).toEqual(later);
  });

  it("keeps a field that it does not know in each part of the update record", () => {
    const build = { version: "1.2.0", kind: "draft", buildDate: DATE, size: 1024, addedLater };
    const later = {
      recordFormat: 1,
      channel: "edge",
      lastCheck: DATE,
      wanted: build,
      ready: build,
      runningBuild: { version: "1.2.0", kind: "draft", buildDate: DATE, addedLater },
      previousBuild: { version: "1.0.0", addedLater },
      returnedFrom: { version: "1.3.0", kind: "stable", buildDate: DATE, addedLater },
      notesShownFor: "1.2.0",
      startFailure: { version: "1.2.0", message: "No port is free", at: DATE, addedLater },
      failedReturn: { version: "1.1.0", addedLater },
      chosen: { version: "1.1.0", inRecovery: true, addedLater },
      droppedChoice: { version: "1.1.0", addedLater },
    };
    expect(UpdateRecordSchema.parse(later)).toEqual(later);
  });

  it.each(
    contracts.flatMap(({ name, schema, value }) =>
      Object.keys(value).map((field) => ({ name, schema, value, field })),
    ),
  )("$name refuses a value without $field", ({ schema, value, field }) => {
    const lacking = Object.fromEntries(Object.entries(value).filter(([key]) => key !== field));
    const paths = schema.safeParse(lacking).error?.issues.map((issue) => issue.path);
    expect(paths).toEqual([[field]]);
  });

  // The feed files have a baseline that shows such a change. The update record has none.
  it.each([
    ["wanted", { version: "1.2.0", kind: "draft", buildDate: DATE, size: 1024 }],
    ["ready", { version: "1.2.0", kind: "draft", buildDate: DATE, size: 1024 }],
    ["runningBuild", { version: "1.2.0" }],
    ["previousBuild", { version: "1.2.0" }],
    ["returnedFrom", { version: "1.2.0" }],
    ["startFailure", { version: "1.2.0", message: "No port is free", at: DATE }],
    ["failedReturn", { version: "1.2.0" }],
    ["chosen", { version: "1.2.0" }],
    ["droppedChoice", { version: "1.2.0" }],
  ])("the update record refuses a part %s without one of its fields", (part, value) => {
    const record = { recordFormat: 1, channel: "edge", lastCheck: null };
    const refused = UpdateRecordSchema.safeParse({ ...record, [part]: {} }).error?.issues;
    expect(refused?.map((issue) => issue.path)).toEqual(
      Object.keys(value).map((field) => [part, field]),
    );
    expect(UpdateRecordSchema.safeParse({ ...record, [part]: value }).success).toBe(true);
  });

  it("reads the feed of a channel that has no build", () => {
    const empty = { feedFormat: 1, channel: "stable", head: null, builds: [] };
    expect(ChannelFeedSchema.parse(empty)).toEqual(empty);
  });

  it.each([
    "update-channel-feed.schema.json",
    "update-build-file.schema.json",
    "update-notes-file.schema.json",
  ])("%s obeys the version rule against its published baseline", async (file) => {
    const baseline = JSON.parse(baselineText(file)) as JsonSchema;
    const report = checkContractCompatibility(baseline, await generatedSchema<JsonSchema>(file));
    expect(report.ok, `${report.message}\n${report.reasons.join("\n")}`).toBe(true);
  });
});

type Bridge = NonNullable<Window["roubo"]>["updates"];

// The page and the desktop app read the ambient types, and the rest reads the types of
// the contracts. The type check fails here when the two differ, also in an optional field.
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
/** Each object as one plain list of its fields, with no intersection and no unknown field. */
type Plain<T> = T extends object
  ? { [K in keyof T as string extends K ? never : K]: Plain<T[K]> }
  : T;
type Holds<T extends true> = T;
export type BridgeAgrees = [
  Holds<Same<Plain<RouboUpdatesState>, Plain<UpdatesState>>>,
  Holds<Same<Plain<RouboUpdateNotes>, Plain<NotesFile>>>,
];

describe("the updates bridge of a page", () => {
  const invoke = vi.fn();
  const channels = new EventEmitter();
  let updates: Bridge;

  beforeEach(async () => {
    const exposeInMainWorld = vi.fn(
      (_name: string, _api: NonNullable<Window["roubo"]>): void => undefined,
    );
    vi.resetModules();
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: Object.assign(channels, { invoke, send: vi.fn() }),
    }));
    await import("../electron/src/preload.cjs");
    updates = exposeInMainWorld.mock.calls[0][1].updates;
  });

  it.each<[Exclude<keyof Bridge, "onState">, ...string[]]>([
    ["getState"],
    ["check"],
    ["setChannel", "edge"],
    ["chooseTarget", "1.2.0"],
    ["cancelReady"],
    ["applyNow"],
    ["getNotes", "1.2.0"],
    ["markNotesShown", "1.2.0"],
  ])("sends %s to its own channel and gives back the answer", async (call, ...args) => {
    const answer = { from: "the main process" };
    invoke.mockResolvedValue(answer);
    const send = updates[call] as (...values: string[]) => Promise<unknown>;
    expect(await send(...args)).toBe(answer);
    expect(invoke.mock.calls).toEqual([[`updates:${call}`, ...args]]);
  });

  it("gives each pushed state to onState, until the page stops it", () => {
    const seen = vi.fn();
    const stop = updates.onState(seen);
    channels.emit("updates:onState", {}, "first");
    stop();
    channels.emit("updates:onState", {}, "second");
    expect(seen.mock.calls).toEqual([["first"]]);
  });
});
