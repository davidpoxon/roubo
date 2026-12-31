/**
 * MBI-TC-009: in the packaged app, a popped window shows its bench within 1.5
 * seconds of the click at p95 of 20 samples, and with four windows open no popped
 * renderer holds more than 250 MB. The four windows are the main one and three benches,
 * each with a live terminal.
 *
 * It drives the app that `npm run electron:make` leaves in `electron/out`, on macOS, and
 * skips with the reason when there is none or when it is older than the code. The app
 * opens its windows on the screen, so leave the machine alone during the run. Its state,
 * its profile and the release that its updater downloads are in the throwaway home of the
 * test file. An unsigned package, which a local one is, refuses to install that release.
 *
 * Gated by RUN_PERF_HARNESS=1, as each performance harness.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import { afterAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { makeConfig, makePersistedBench } from "../../server/test/fixtures.js";
import { quiet } from "../../server/test/waits.js";
import { HEAD_FORMAT } from "../../shared/state-steps/registry.js";
import { p95 } from "../../shared/test/stats.js";

const RUN = process.env.RUN_PERF_HARNESS === "1";
const SAMPLES = 20;
const OPEN_BUDGET_MS = 1_500;
const MEMORY_BUDGET_MB = 250;
// With the main window, three benches make the four windows of the case.
const BENCHES = [1, 2, 3];
// A renderer still loads code and collects garbage after its first paint.
const SETTLE_MS = 10_000;
const PROJECT = "demo";

const ROOT = path.join(import.meta.dirname, "..", "..");
const CONTENTS = path.join(ROOT, `electron/out/Roubo-darwin-${process.arch}/Roubo.app`, "Contents");
// What the package holds of this repository, without what the build leaves out.
const SOURCES = ["client", "design-tokens", "electron/src", "server", "shared", "schema"];
// What sets the version of Electron, the dependencies and the settings of the package.
const PACKAGE_FILES = [
  "electron/package.json",
  "electron/forge.config.ts",
  "package.json",
  "package-lock.json",
];
const NOT_PACKAGED =
  /(^|\/)(node_modules|dist|test|__fixtures__)\/|\.test\.tsx?$|\.md$|\.tsbuildinfo$|(^|\/)\.[^/]*$/;

/**
 * Why there is no package of this code to measure, or undefined when there is one. The age
 * is the time of the file on disk, so a file that was only deleted does not show.
 */
function missingPackage(): string | undefined {
  const archive = path.join(CONTENTS, "Resources", "app.asar");
  const packaged = fs.statSync(archive, { throwIfNoEntry: false });
  if (!packaged) return "no packaged app for macOS: run `npm run electron:make`";
  const newer = SOURCES.flatMap((folder) =>
    fs
      .readdirSync(path.join(ROOT, folder), { recursive: true, encoding: "utf-8" })
      .map((file) => path.join(folder, file)),
  )
    .filter((file) => !NOT_PACKAGED.test(file))
    .concat(PACKAGE_FILES)
    .map((file) => ({ file, stat: fs.statSync(path.join(ROOT, file)) }))
    .find(({ stat }) => stat.isFile() && stat.mtimeMs > packaged.mtimeMs);
  return newer && `the packaged app is older than ${newer.file}: run \`npm run electron:make\``;
}

/** Print the record of the harness, which is all that a run shows of it. */
function report(result: object): void {
  process.stdout.write(
    `${JSON.stringify({ kind: "perf-evidence", tc: "MBI-TC-009", ...result })}\n`,
  );
}

/** Write the state of a user with one project that has the benches, and answer its home. */
function writeHome(): string {
  const home = fs.realpathSync(os.homedir());
  const repoPath = path.join(home, PROJECT);
  const { project, ...config } = makeConfig();
  const state = path.join(home, ".roubo");
  fs.mkdirSync(path.join(repoPath, ".roubo"), { recursive: true });
  fs.mkdirSync(state);
  fs.writeFileSync(
    path.join(repoPath, ".roubo", "roubo.yaml"),
    stringify({ ...config, project: { ...project, name: PROJECT } }),
  );
  const benches = BENCHES.map((id) => {
    const workspacePath = path.join(state, "workspaces", PROJECT, `bench-${id}`);
    fs.mkdirSync(workspacePath, { recursive: true });
    return makePersistedBench({ id, projectId: PROJECT, branch: `bench-${id}`, workspacePath });
  });
  fs.writeFileSync(
    path.join(state, "projects.json"),
    JSON.stringify({ projects: [{ id: PROJECT, repoPath }] }),
  );
  fs.writeFileSync(path.join(state, "state.json"), JSON.stringify({ benches }));
  // A local build has no build record, so it does not update the format of this folder.
  fs.writeFileSync(
    path.join(state, "state-format.json"),
    JSON.stringify({ recordFormat: 1, format: HEAD_FORMAT, writtenBy: { version: "0.0.0" } }),
  );
  return home;
}

type Timed = Window & { clickedAt: number; benchPaintedAt: Promise<number> };

/** In each page: the time of the last click, and of the first frame that shows a bench. */
function recordTimes(): void {
  const page = window as unknown as Timed;
  addEventListener("click", () => (page.clickedAt = Date.now()), { capture: true });
  page.benchPaintedAt = new Promise((resolve) => {
    const look = (): void => {
      const content = document.querySelector<HTMLElement>("[role=tabpanel]");
      // The frame with the content is on the screen when the next one starts.
      if (content?.innerText.trim()) requestAnimationFrame(() => resolve(Date.now()));
      else requestAnimationFrame(look);
    };
    look();
  });
}

const paintedAt = (page: Page) => page.evaluate(() => (window as unknown as Timed).benchPaintedAt);

describe.runIf(RUN)("MBI-TC-009: a bench in a window of its own, in the packaged app", () => {
  let app: ElectronApplication | undefined;
  afterAll(() => app?.close(), 30_000);

  it("shows the bench within 1.5 s at p95, and costs at most 250 MB with four windows open", async ({
    skip,
  }) => {
    const missing = missingPackage();
    if (missing) report({ skipped: missing });
    skip(missing !== undefined, missing);

    const home = writeHome();
    // Nothing of the terminal that runs this test, such as ROUBO_PRODUCTION (#877).
    const { PATH = "", TMPDIR = os.tmpdir() } = process.env;
    app = await _electron.launch({
      executablePath: path.join(CONTENTS, "MacOS", "roubo"),
      // The server reads HOME. The profile and the updater of macOS read the other one.
      env: { HOME: home, CFFIXED_USER_HOME: home, PATH, TMPDIR, SHELL: "/bin/sh" },
    });
    await app.context().addInitScript(recordTimes);
    const main = await app.firstWindow();
    await main.waitForURL(/^http:/);
    const { origin } = new URL(main.url());

    const popOut = async (bench: number): Promise<{ popped: Page; ms: number }> => {
      await main.goto(`${origin}/projects/${PROJECT}/benches/${bench}`);
      const opened = app?.waitForEvent("window");
      await main.getByRole("button", { name: "Pop out" }).click();
      const popped = (await opened) as Page;
      const shownAt = await paintedAt(popped);
      const clickedAt = await main.evaluate(() => (window as unknown as Timed).clickedAt);
      return { popped, ms: shownAt - clickedAt };
    };
    const openWindows = () => main.evaluate(async () => (await window.roubo?.listWindows())?.keys);

    const openMs: number[] = [];
    while (openMs.length < SAMPLES) {
      const { popped, ms } = await popOut(1);
      openMs.push(ms);
      await popped.close();
      await expect.poll(openWindows).toEqual(["main"]);
    }

    const renderers: { bench: number; pid: number }[] = [];
    for (const bench of BENCHES) {
      const { popped } = await popOut(bench);
      await popped.getByRole("tab", { name: "Terminal" }).click();
      await popped.getByRole("button", { name: "New Terminal", exact: true }).click();
      await popped.getByRole("textbox", { name: "Terminal input" }).waitFor({ state: "attached" });
      const win = await app.browserWindow(popped);
      const pid = await win.evaluate(({ webContents }) => webContents.getOSProcessId());
      renderers.push({ bench, pid });
    }
    const benchKeys = BENCHES.map((bench) => `bench:${PROJECT}:${bench}`);
    expect(await openWindows()).toEqual(["main", ...benchKeys]);
    const atOpen = await app.evaluate(({ app: roubo }) => roubo.getAppMetrics());
    await quiet({ settleMs: SETTLE_MS });
    const settled = await app.evaluate(({ app: roubo }) => roubo.getAppMetrics());
    // A size is in KB. A renderer that is not in the list gives NaN, which no budget takes.
    const workingSetMb = renderers.map(({ bench, pid }) => {
      const sizes = [atOpen, settled].map(
        (metrics) => metrics.find((entry) => entry.pid === pid)?.memory.workingSetSize ?? NaN,
      );
      return { bench, atOpen: sizes[0] / 1024, settled: sizes[1] / 1024 };
    });

    report({
      samples: openMs.length,
      openMs,
      openP95Ms: p95(openMs),
      openBudgetMs: OPEN_BUDGET_MS,
      openWindows: 1 + renderers.length,
      workingSetMb,
      memoryBudgetMb: MEMORY_BUDGET_MB,
    });
    expect(p95(openMs)).toBeLessThanOrEqual(OPEN_BUDGET_MS);
    for (const { atOpen: first, settled: last } of workingSetMb) {
      expect(first).toBeLessThanOrEqual(MEMORY_BUDGET_MB);
      expect(last).toBeLessThanOrEqual(MEMORY_BUDGET_MB);
    }
  }, 180_000);
});
