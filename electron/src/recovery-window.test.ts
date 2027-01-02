import { hash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { within } from "@testing-library/dom";
import { userEvent } from "@testing-library/user-event";
// @ts-expect-error jsdom has no types in this repository.
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as runner from "../../shared/state-runner.js";
import { openRecoveryPage, READ_INTERVAL_MS } from "./recovery/recovery-page.js";
import { type RecoveryBridge, RecoveryWindow, registerRecoveryIpc } from "./recovery-window.js";
import { StartGate } from "./start-gate.js";
import { UpdateEventLog } from "./update-event-log.js";
import { UpdateStore } from "./update-store.js";
import { CHECK_INTERVAL_MS, UpdaterController } from "./updater-controller.js";

// The recovery window with its page, the updater and the gate behind it. The feed host, the
// native updater of Electron and the clock are fakes. What the window shows when the whole
// app starts is in main-start.test.ts.

vi.mock("electron", () => ({
  BrowserWindow: class {
    webContents = { setWindowOpenHandler: vi.fn() };
    on = vi.fn();
    loadFile = () => Promise.resolve();
    close = () => undefined;
  },
}));

// The real one opens a socket, and `cancel-responder.int.test.ts` has its tests.
vi.mock("./cancel-responder.js", () => ({
  CancelResponder: class {
    cancel = async () => true;
  },
}));

const PAGE = fs.readFileSync(path.join(import.meta.dirname, "recovery", "recovery.html"), "utf-8");
const COVERED = ["projects.json", "settings.json", "state.json"];
const RUNNING = { version: "0.5.2", kind: "stable", buildDate: "2026-11-02T09:00:00Z" } as const;

const release = (version: string, day: string, stateFormat = 7) => ({
  version,
  kind: version.includes("-") ? "draft" : "stable",
  buildDate: `${day}T09:00:00Z`,
  url: `https://example.com/${version}.zip`,
  size: 142_000_000,
  sha256: "b".repeat(64),
  stateFormat,
});
type Release = ReturnType<typeof release>;

let folder: string;
/** The builds in the feed of each release channel. Null while the host refuses the connection. */
let feeds: { stable: Release[]; edge: Release[] } | null;
/** The host answers after this. */
let answerAfter: Promise<void>;

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-recovery-"));
  feeds = { stable: [], edge: [] };
  answerAfter = Promise.resolve();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(folder, { recursive: true, force: true });
});

async function fetchFeed(url: Parameters<typeof fetch>[0]): Promise<Response> {
  await answerAfter;
  if (!feeds) throw new TypeError("connect ECONNREFUSED");
  const channel = String(url).endsWith("/edge.json") ? "edge" : "stable";
  const builds = feeds[channel];
  return Response.json({ feedFormat: 1, channel, head: builds[0]?.version ?? null, builds });
}

const digestOf = (file: string) => hash("sha256", fs.readFileSync(path.join(folder, file)));

/** State of the format 7, which a later build wrote. The head format of the runner is lower. */
function putNewerState(version: string) {
  for (const file of COVERED) fs.writeFileSync(path.join(folder, file), `{ "file": "${file}" }`);
  const record = { recordFormat: 1, format: 7, writtenBy: { version } };
  fs.writeFileSync(path.join(folder, "state-format.json"), JSON.stringify(record));
}

/** Start 0.5.2, whose recovery window opens with its page. */
async function startApp({ platform = "darwin", serverError = "" } = {}) {
  const store = new UpdateStore(() => folder);
  const nativeUpdater = Object.assign(new EventEmitter(), {
    setFeedURL: vi.fn((_options: { url: string }) => undefined),
    checkForUpdates: vi.fn(),
  });
  const quit = vi.fn();
  const updater = new UpdaterController({
    install: { isPackaged: true, platform: platform as NodeJS.Platform, arch: "arm64" },
    running: RUNNING,
    store,
    log: new UpdateEventLog(folder),
    fetchFeed,
    nativeUpdater,
    loadReturnLosses: async () => (format) => runner.returnStatement(runner.HEAD_FORMAT, format),
    quit,
    onState: () => undefined,
  });
  const recovery = new RecoveryWindow({
    running: RUNNING,
    store,
    updater,
    logFile: "~/updates.log",
    windowOpenHandler: () => ({ action: "deny" }),
  });
  const startServer = vi.fn(async () => ({ url: "http://127.0.0.1:4711", serverHandle: null }));
  const gate = new StartGate({
    store,
    running: RUNNING,
    roots: () => ({ roubo: folder }),
    log: vi.fn(),
    loadRunner: async () => runner,
    startServer,
    openApp: async () => {
      recovery.close();
      return true;
    },
    showProblem: (problem) => recovery.show(problem),
    startAgain: vi.fn(),
  });
  if (serverError) {
    store.update({ startFailure: { version: RUNNING.version, message: serverError, at: "" } });
  }

  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: (channel: string, handler: (...args: never[]) => unknown) =>
      void handlers.set(channel, handler as (...args: unknown[]) => unknown),
  };
  registerRecoveryIpc(ipcMain, { recovery, updater, tryAgain: () => gate.tryAgain() });
  const call = (name: string) =>
    vi.fn(async (...args: unknown[]) => handlers.get(`recovery:${name}`)?.({}, ...args));
  const bridge = {
    getState: call("getState") as RecoveryBridge["getState"],
    chooseTarget: call("chooseTarget"),
    applyNow: call("applyNow"),
    tryAgain: call("tryAgain"),
  };

  updater.start();
  await gate.start();
  const document = new JSDOM(PAGE).window.document as Document;
  await openRecoveryPage(document, bridge as unknown as RecoveryBridge);
  const page = within(document.body);
  /** The time after which the page shows what changed in the app. */
  const passTime = () => vi.advanceTimersByTimeAsync(READ_INTERVAL_MS);
  await passTime();
  const user = userEvent.setup({ document, advanceTimers: vi.advanceTimersByTimeAsync });
  return {
    store,
    updater,
    bridge,
    nativeUpdater,
    page,
    passTime,
    quit,
    startServer,
    press: (name: string) => user.click(page.getByRole("button", { name })),
    buttons: () => page.getAllByRole("button").map(({ textContent }) => textContent),
    /** The paragraph with this text, which can have elements in it. */
    text: (text: RegExp) =>
      page.queryByText(
        (_text, element) => element?.tagName === "P" && text.test(element.textContent ?? ""),
      ),
    isHeld: (name: string) => (page.getByRole("button", { name }) as HTMLButtonElement).disabled,
    /** The build whose file the native updater points at. */
    pointedAt: () =>
      path.basename(nativeUpdater.setFeedURL.mock.calls.at(-1)?.[0].url ?? "", ".json"),
  };
}

const NOT_READ = "This build cannot read your state";
const UNREACHABLE = "Roubo could not reach the update feed";

describe("the install of a build from the recovery window", () => {
  it("PU-TC-062 downloads and installs the build that reads the state, and changes no state", async () => {
    // The updater also downloads the head of the feed, before the user chooses 0.6.1.
    feeds = { stable: [release("0.6.2", "2026-12-29"), release("0.6.1", "2026-12-21")], edge: [] };
    putNewerState("0.6.1");
    const before = COVERED.map(digestOf);
    const app = await startApp();
    const { page, bridge, nativeUpdater, passTime, press, buttons } = app;
    expect(page.getByRole("heading", { name: NOT_READ })).toBeTruthy();
    expect(app.startServer).not.toHaveBeenCalled();
    expect(app.pointedAt()).toBe("0.6.2");
    expect(buttons()).toEqual(["Quit", "Install 0.6.1"]);

    await press("Install 0.6.1");
    expect(bridge.chooseTarget.mock.calls).toEqual([["0.6.1"]]);
    expect(app.pointedAt()).toBe("0.6.1");
    const status = within(page.getByRole("status"));
    expect(status.getByText("downloading")).toBeTruthy();
    expect(page.getByRole("status").textContent).toContain("Roubo downloads 0.6.1 (142 MB).");
    expect(buttons()).toEqual(["Quit", "Restart to install"]);
    expect(app.isHeld("Restart to install")).toBe(true);

    nativeUpdater.emit("update-downloaded", {}, "", "0.6.1");
    await passTime();
    expect(status.getByText("ready")).toBeTruthy();
    expect(app.isHeld("Restart to install")).toBe(false);
    await press("Restart to install");
    expect(bridge.applyNow).toHaveBeenCalledTimes(1);
    expect(app.quit).toHaveBeenCalledTimes(1);
    expect(app.startServer).not.toHaveBeenCalled();
    expect(COVERED.map(digestOf)).toEqual(before);
  });

  it("PU-TC-064 says that the feed is out of reach, until a try gets it", async () => {
    feeds = null;
    putNewerState("0.6.1");
    const { page, press, passTime, buttons } = await startApp();
    const callout = within(page.getByRole("alert"));
    expect(callout.getByText(UNREACHABLE)).toBeTruthy();
    expect(callout.getByText("Connect this Mac to a network, then try again.")).toBeTruthy();
    expect(buttons()).toEqual(["Quit", "Try again"]);

    feeds = { stable: [release("0.6.1", "2026-12-21")], edge: [] };
    await press("Try again");
    await passTime();
    expect(page.queryByRole("alert")).toBeNull();
    expect(buttons()).toEqual(["Quit", "Install 0.6.1"]);
  });

  it("PU-TC-124 offers a build that reads the state when no feed lists the one that wrote it", async () => {
    putNewerState("0.6.2-rc.a1b2c3d");
    const older = release("0.6.0", "2026-12-28", 5);
    feeds = { stable: [older, release("0.6.2", "2026-12-20")], edge: [] };
    const first = await startApp();
    expect(first.page.getByRole("heading", { name: NOT_READ })).toBeTruthy();
    expect(first.buttons()).toEqual(["Quit", "Install 0.6.2"]);

    const draft = release("0.6.3-rc.4c7b8a0", "2026-12-30");
    feeds = { stable: [older], edge: [draft, older] };
    const second = await startApp();
    expect(second.buttons()).toEqual(["Quit", "Install 0.6.3-rc.4c7b8a0"]);
    await second.press("Install 0.6.3-rc.4c7b8a0");
    expect(second.pointedAt()).toBe("0.6.3-rc.4c7b8a0");
    expect(second.buttons()).toEqual(["Quit", "Restart to install"]);
    expect(second.store.get().channel).toBe("stable");
  });

  it("offers the draft build that wrote the state on the stable release channel", async () => {
    putNewerState("0.6.2-rc.a1b2c3d");
    const stable = release("0.6.2", "2026-12-20");
    feeds = { stable: [stable], edge: [stable, release("0.6.2-rc.a1b2c3d", "2026-12-10")] };
    const { buttons } = await startApp();
    expect(buttons()).toEqual(["Quit", "Install 0.6.2-rc.a1b2c3d"]);
  });

  it("offers no build when no feed has one that reads the state", async () => {
    putNewerState("0.6.1");
    feeds = { stable: [release("0.6.0", "2026-12-01", 5)], edge: [] };
    const { page, buttons } = await startApp();
    expect(page.getByText("No build in the update feed reads this state")).toBeTruthy();
    expect(buttons()).toEqual(["Quit", "Try again"]);
  });

  it("downloads the chosen build again after a download that failed", async () => {
    feeds = { stable: [release("0.6.1", "2026-12-21")], edge: [] };
    putNewerState("0.6.1");
    const { page, press, passTime, buttons, nativeUpdater } = await startApp();
    await press("Install 0.6.1");
    nativeUpdater.emit("error", new Error("no space"));
    await passTime();
    expect(page.getByText("Roubo could not download 0.6.1")).toBeTruthy();
    expect(buttons()).toEqual(["Quit", "Try again"]);
    nativeUpdater.checkForUpdates.mockClear();
    await press("Try again");
    await passTime();
    expect(nativeUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(buttons()).toEqual(["Quit", "Restart to install"]);
  });

  it("still shows the download when a check for updates fails", async () => {
    feeds = { stable: [release("0.6.1", "2026-12-21")], edge: [] };
    putNewerState("0.6.1");
    const { page, press, passTime, updater } = await startApp();
    await press("Install 0.6.1");
    feeds = null;
    await updater.check();
    await passTime();
    expect(updater.getState().error?.reason).toBe("unreachable");
    expect(page.queryByText(/could not/)).toBeNull();
  });

  it("offers another build when the feed has dropped the chosen one", async () => {
    feeds = { stable: [release("0.6.1", "2026-12-21")], edge: [] };
    putNewerState("0.6.1");
    const { press, passTime, buttons, nativeUpdater, pointedAt } = await startApp();
    await press("Install 0.6.1");
    nativeUpdater.emit("error", new Error("not found"));
    await passTime();
    feeds = { stable: [], edge: [release("0.6.2", "2026-12-29")] };
    await press("Try again");
    await passTime();
    expect(buttons()).toEqual(["Quit", "Install 0.6.2"]);
    await press("Install 0.6.2");
    expect(pointedAt()).toBe("0.6.2");
  });

  it("names no build when the feed has dropped the chosen one and has no other", async () => {
    feeds = { stable: [release("0.6.1", "2026-12-21")], edge: [] };
    putNewerState("0.6.1");
    const { page, press, passTime, nativeUpdater } = await startApp();
    await press("Install 0.6.1");
    nativeUpdater.emit("error", new Error("not found"));
    await passTime();
    feeds = { stable: [], edge: [] };
    await press("Try again");
    await passTime();
    expect(page.getByText("No build in the update feed reads this state")).toBeTruthy();
  });

  it("drops the build of another problem when the state is of a newer build", async () => {
    feeds = { stable: [release("0.5.1", "2026-10-01", 5)], edge: [] };
    fs.writeFileSync(path.join(folder, "state-format.json"), "{");
    new UpdateStore(() => folder).update({
      runningBuild: RUNNING,
      previousBuild: { version: "0.5.1" },
    });
    const { press, passTime, buttons, nativeUpdater, updater } = await startApp();
    await press("Return to 0.5.1");
    nativeUpdater.emit("update-downloaded", {}, "", "0.5.1");
    await passTime();
    putNewerState("0.6.1");
    await press("Try again");
    await passTime();
    expect(buttons()).toEqual(["Quit", "Try again"]);
    expect(updater.getState()).not.toHaveProperty("ready");
  });

  it("installs the chosen build when its download ends while the feed is out of reach", async () => {
    feeds = { stable: [release("0.6.1", "2026-12-21")], edge: [] };
    putNewerState("0.6.1");
    const { page, bridge, press, passTime, buttons, nativeUpdater } = await startApp();
    await press("Install 0.6.1");
    feeds = null;
    await bridge.tryAgain();
    await passTime();
    expect(page.getByText(UNREACHABLE)).toBeTruthy();
    nativeUpdater.emit("update-downloaded", {}, "", "0.6.1");
    await passTime();
    expect(page.queryByText(UNREACHABLE)).toBeNull();
    expect(page.getByRole("status").textContent).toContain("0.6.1 is downloaded.");
    expect(buttons()).toEqual(["Quit", "Restart to install"]);
  });

  it("starts no download at another try while the feed is out of reach", async () => {
    feeds = { stable: [release("0.5.1", "2026-10-01")], edge: [] };
    fs.writeFileSync(path.join(folder, "state-format.json"), "{");
    new UpdateStore(() => folder).update({
      runningBuild: RUNNING,
      previousBuild: { version: "0.5.1" },
    });
    const { page, press, passTime, nativeUpdater } = await startApp();
    await press("Return to 0.5.1");
    nativeUpdater.emit("error", new Error("no space"));
    await passTime();
    nativeUpdater.checkForUpdates.mockClear();
    feeds = null;
    await press("Try again");
    await passTime();
    expect(page.getByText(UNREACHABLE)).toBeTruthy();
    expect(nativeUpdater.checkForUpdates).not.toHaveBeenCalled();
  });

  it("gets the chosen build at another try of a step that fails again", async () => {
    feeds = null;
    fs.writeFileSync(path.join(folder, "state-format.json"), "{");
    new UpdateStore(() => folder).update({
      runningBuild: RUNNING,
      previousBuild: { version: "0.5.1" },
    });
    const { page, press, passTime, buttons } = await startApp();
    await press("Return to 0.5.1");
    expect(page.getByText(UNREACHABLE)).toBeTruthy();
    feeds = { stable: [release("0.5.1", "2026-10-01")], edge: [] };
    await press("Try again");
    await passTime();
    expect(page.queryByText(UNREACHABLE)).toBeNull();
    expect(buttons()).toEqual(["Quit", "Try again", "Restart to install"]);
  });

  it("returns to the build before when the server does not start, also after a check that failed", async () => {
    feeds = null;
    new UpdateStore(() => folder).update({
      runningBuild: RUNNING,
      previousBuild: { version: "0.5.1" },
    });
    const app = await startApp({ serverError: "Error: no port" });
    expect(app.buttons()).toEqual(["Quit", "Return to 0.5.1", "Try again"]);
    await app.press("Return to 0.5.1");
    expect(app.page.getByText(UNREACHABLE)).toBeTruthy();

    feeds = { stable: [release("0.6.2", "2026-12-29"), release("0.5.1", "2026-10-01")], edge: [] };
    await app.press("Return to 0.5.1");
    expect(app.pointedAt()).toBe("0.5.1");
    expect(app.buttons()).toEqual(["Quit", "Try again", "Restart to install"]);
  });

  it("says at the next start that it did not install the chosen build", async () => {
    feeds = { stable: [release("0.5.1", "2026-10-01")], edge: [] };
    new UpdateStore(() => folder).update({
      runningBuild: RUNNING,
      previousBuild: { version: "0.5.1" },
    });
    const first = await startApp({ serverError: "Error: no port" });
    await first.press("Return to 0.5.1");
    first.updater.stop();
    const { page, press } = await startApp({ serverError: "Error: no port" });
    const isText = (_text: string, element: Element | null) =>
      element?.textContent === "You chose 0.5.1, and Roubo did not install it.";
    expect(page.getByText(isText)).toBeTruthy();
    await press("Return to 0.5.1");
    expect(page.queryByText(isText)).toBeNull();
  });

  it("says when the feed does not have the build before", async () => {
    new UpdateStore(() => folder).update({
      runningBuild: RUNNING,
      previousBuild: { version: "0.5.1" },
    });
    const { page, press, buttons } = await startApp({ serverError: "Error: no port" });
    await press("Return to 0.5.1");
    expect(page.getByText("The update feed does not have 0.5.1")).toBeTruthy();
    expect(buttons()).toEqual(["Quit", "Return to 0.5.1", "Try again"]);
  });

  it("offers no build in an install that cannot update itself", async () => {
    putNewerState("0.6.1");
    const { page, buttons } = await startApp({ platform: "linux" });
    expect(page.getByText("Install 0.6.1 to continue with this state.")).toBeTruthy();
    expect(buttons()).toEqual(["Quit"]);
  });
});

describe("the build before, when the server does not start", () => {
  const PREVIOUS = "0.5.1";
  /** The first step of the state is one-way, so no return reaches the format 0. */
  const blocked = release(PREVIOUS, "2026-10-01", 0);
  const open = release(PREVIOUS, "2026-10-01", runner.HEAD_FORMAT);

  async function startWithFailure() {
    new UpdateStore(() => folder).update({
      runningBuild: RUNNING,
      previousBuild: { version: PREVIOUS },
    });
    return startApp({ serverError: "Error: no port" });
  }

  it("is not offered when a one-way step stands between", async () => {
    feeds = { stable: [blocked], edge: [] };
    const { page, buttons } = await startWithFailure();
    expect(buttons()).toEqual(["Quit", "Try again"]);
    const text = "Roubo cannot return to 0.5.1 with this state.";
    expect(page.getByText((_text, element) => element?.textContent === text)).toBeTruthy();
  });

  it("is not downloaded when only the feed that the press reads says so", async () => {
    feeds = { stable: [], edge: [blocked] };
    const app = await startWithFailure();
    await app.press(`Return to ${PREVIOUS}`);
    expect(app.nativeUpdater.setFeedURL).not.toHaveBeenCalled();
    expect(app.buttons()).toEqual(["Quit", "Try again"]);
  });

  /** The step to the format 3 drops a part of the state when it goes back. */
  const lossy = release(PREVIOUS, "2026-10-01", 2);
  const LOSS = /^A return to 0\.5\.1 loses each choice .*[^.]\.$/;

  it("names what the return loses before its download", async () => {
    feeds = { stable: [lossy], edge: [] };
    const app = await startWithFailure();
    expect(app.text(LOSS)).toBeTruthy();
    expect(app.nativeUpdater.setFeedURL).not.toHaveBeenCalled();
    await app.press(`Return to ${PREVIOUS}`);
    expect(app.pointedAt()).toBe(PREVIOUS);
  });

  it("downloads nothing when only the feed that the press reads names a loss, until the next press", async () => {
    feeds = { stable: [], edge: [lossy] };
    const app = await startWithFailure();
    expect(app.text(LOSS)).toBeNull();
    await app.press(`Return to ${PREVIOUS}`);
    expect(app.text(LOSS)).toBeTruthy();
    expect(app.page.getByRole("status").textContent).toMatch(/^Roubo downloads nothing yet\./);
    expect(app.nativeUpdater.setFeedURL).not.toHaveBeenCalled();
    await app.press(`Return to ${PREVIOUS}`);
    expect(app.pointedAt()).toBe(PREVIOUS);
  });

  it("forgets a choice that waits for its losses when Roubo starts", async () => {
    feeds = { stable: [], edge: [lossy] };
    const app = await startWithFailure();
    await app.press(`Return to ${PREVIOUS}`);
    await app.press("Try again");
    // The updater does not know the build any more, so it is no choice of the recovery window.
    app.updater.chooseTarget(PREVIOUS);
    expect(app.nativeUpdater.setFeedURL).not.toHaveBeenCalled();
  });

  it("says nothing of a loss when no step drops anything", async () => {
    feeds = { stable: [open], edge: [] };
    const { text } = await startWithFailure();
    expect(text(/loses/)).toBeNull();
  });

  it("says that the last return did not take place, until the user chooses one again", async () => {
    feeds = { stable: [open], edge: [] };
    new UpdateStore(() => folder).update({ failedReturn: { version: PREVIOUS } });
    const { page, press } = await startWithFailure();
    expect(page.getByText("The return to 0.5.1 did not take place")).toBeTruthy();
    await press(`Return to ${PREVIOUS}`);
    expect(page.queryByText("The return to 0.5.1 did not take place")).toBeNull();
  });

  it.each(["downloads", "is ready"])(
    "is forgotten after a good try while it %s",
    async (progress) => {
      feeds = { stable: [open], edge: [] };
      const app = await startWithFailure();
      await app.press(`Return to ${PREVIOUS}`);
      expect(app.pointedAt()).toBe(PREVIOUS);
      if (progress === "is ready") app.nativeUpdater.emit("update-downloaded", {}, "", PREVIOUS);
      // The feed gets another head, which ends the choice of the user in the updater.
      feeds = { stable: [release("0.5.3", "2026-12-01"), open], edge: [] };
      await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
      await app.press("Try again");
      expect(app.store.get()).toMatchObject({ wanted: { version: "0.5.3" }, ready: undefined });
      expect(app.pointedAt()).toBe("0.5.3");
    },
  );

  it("is forgotten after a good try with its download that failed", async () => {
    feeds = { stable: [release("0.5.3", "2026-12-01"), open], edge: [] };
    const app = await startWithFailure();
    await app.press(`Return to ${PREVIOUS}`);
    app.nativeUpdater.emit("error", new Error("no space"));
    await app.press("Try again");
    const wanted = { version: "0.5.3" };
    expect(app.updater.getState()).toMatchObject({ phase: "downloading", wanted });
  });

  it("is not downloaded when Roubo starts while the search for it runs", async () => {
    feeds = { stable: [open], edge: [] };
    const app = await startWithFailure();
    let answer: () => void = () => undefined;
    answerAfter = new Promise((resolve) => (answer = resolve));
    const chosen = app.bridge.chooseTarget(PREVIOUS);
    await app.bridge.tryAgain();
    answer();
    await chosen;
    expect(app.nativeUpdater.setFeedURL).not.toHaveBeenCalled();
  });

  it("stays when the updater offers it too", async () => {
    feeds = { stable: [release("0.6.1", "2026-12-21")], edge: [] };
    putNewerState("0.6.1");
    const app = await startApp();
    await app.press("Install 0.6.1");
    app.nativeUpdater.emit("update-downloaded", {}, "", "0.6.1");
    fs.rmSync(path.join(folder, "state-format.json"));
    await app.bridge.tryAgain();
    expect(app.startServer).toHaveBeenCalledTimes(1);
    expect(app.updater.getState().ready?.version).toBe("0.6.1");
  });
});
