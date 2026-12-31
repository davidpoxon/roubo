// The built desktop app, on a server, a home and a profile of its own. Its server, client,
// preload script and main process run together, and nothing stands in for one of them.
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  _electron,
  expect,
  test as base,
  type APIRequestContext,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import type { PersistedBench } from "@roubo/shared";
import { HEAD_FORMAT } from "@roubo/shared/state-steps/registry";

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

/**
 * The prompt of each shell of the app. A terminal drops a key that comes before its socket
 * is open, and the prompt comes through that socket.
 */
export const PROMPT = "journey-ready>";

/** The app from one start to its quit. */
export interface DesktopRun {
  app: ElectronApplication;
  main: Page;
  /** The address of the server of this run. Each start has another port. */
  origin: string;
  request: APIRequestContext;
}

type HomeBench = Pick<PersistedBench, "id" | "projectId" | "branch" | "assignedIssue"> &
  Partial<PersistedBench>;

/** Write the state of a user who has one bench. `config` adds to the `roubo.yaml` of its project. */
function writeHome(home: string, bench: HomeBench, config: object): void {
  const { projectId } = bench;
  const repoPath = path.join(home, projectId);
  const state = path.join(home, ".roubo");
  const workspacePath = path.join(state, "workspaces", projectId, `bench-${bench.id}`);
  for (const dir of [path.join(repoPath, ".roubo"), workspacePath]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(home, ".profile"), `PS1='${PROMPT} '\n`);
  // JSON is YAML too.
  const project = {
    project: { name: projectId, displayName: projectId, type: "web" },
    layout: { type: "single-repo" },
    components: {},
    benches: { max: 1 },
    ...config,
  };
  fs.writeFileSync(path.join(repoPath, ".roubo", "roubo.yaml"), JSON.stringify(project));
  const saved: PersistedBench = {
    workspacePath,
    ports: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    ...bench,
  };
  fs.writeFileSync(
    path.join(state, "projects.json"),
    JSON.stringify({ projects: [{ id: projectId, repoPath }] }),
  );
  fs.writeFileSync(path.join(state, "state.json"), JSON.stringify({ benches: [saved] }));
  // A build with no build record does not update the format of this folder.
  fs.writeFileSync(
    path.join(state, "state-format.json"),
    JSON.stringify({ recordFormat: 1, format: HEAD_FORMAT, writtenBy: { version: "0.0.0" } }),
  );
}

/** Start the built desktop app on the state in `home`. */
function launchApp(home: string): Promise<ElectronApplication> {
  // The app makes itself the handler of `roubo://` links for the account, not for the
  // home. Without this, a run would take the links from an installed Roubo.
  const keepLinks = path.join(home, "keep-links.cjs");
  fs.writeFileSync(
    keepLinks,
    'require("electron").app.setAsDefaultProtocolClient = () => false;\n',
  );
  const { PATH = "", DISPLAY, XAUTHORITY, TMPDIR = os.tmpdir() } = process.env;
  return _electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as string,
    args: ["-r", keepLinks, path.join(ROOT, "electron")],
    // Nothing else of the terminal that runs this test, such as ROUBO_PORT (#877).
    env: {
      HOME: home,
      // Electron on macOS reads this one for its profile.
      CFFIXED_USER_HOME: home,
      PATH: [path.join(ROOT, "e2e", "fixtures", "bin"), PATH].join(path.delimiter),
      SHELL: "/bin/sh",
      TMPDIR,
      ...(DISPLAY !== undefined && { DISPLAY }),
      ...(XAUTHORITY !== undefined && { XAUTHORITY }),
      // The app runs as a release does. These two let its server run on a test home only.
      ROUBO_E2E: "1",
      ROUBO_E2E_PACKAGED: "1",
      ROUBO_BUNDLED_PLUGINS_DIR: path.join(ROOT, "e2e", "fixtures", "bundled-overlays"),
    },
  });
}

/**
 * The page of the main window. A relaunch also opens the saved windows, and Playwright tells
 * of a window when its page answers. So on a slow machine, one of those can come first.
 */
async function findMainWindow(app: ElectronApplication): Promise<Page> {
  let main = await app.firstWindow();
  const readKeys = async () => {
    const keys: unknown[] = [];
    // Not a wait for each page: another window can load for longer than the main one.
    for (const page of app.windows().filter((win) => win.url().startsWith("http:"))) {
      const key = await page.evaluate(
        () => (window as { roubo?: { windowKey: string } }).roubo?.windowKey,
      );
      if (key === "main") main = page;
      keys.push(key);
    }
    return keys;
  };
  await expect.poll(readKeys, { timeout: 10_000 }).toContain("main");
  await main.waitForURL(/^http:/);
  return main;
}

export interface Desktop {
  /** Give the home one bench. Call this before the first `start`. */
  writeHome: (bench: HomeBench, config?: object) => void;
  /** Start the app. After a `quit`, this is a relaunch on the same home. */
  start: () => Promise<DesktopRun>;
  /** Quit the app as its Quit command does. */
  quit: () => Promise<void>;
  /** The app that runs, if one does. */
  run: () => DesktopRun | undefined;
}

/** A test with a desktop app, which quits after the test and leaves no home behind. */
export const test = base.extend<{ desktop: Desktop }>({
  desktop: async ({ playwright }, use) => {
    // CI must run this, so without a display it fails there and does not skip.
    base.skip(
      process.platform === "linux" && !process.env.DISPLAY && !process.env.CI,
      "The desktop app needs a display: run this file under `xvfb-run`",
    );
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-desktop-")));
    let app: ElectronApplication | undefined;
    let run: DesktopRun | undefined;
    let quitting = Promise.resolve();
    // A second call waits for the first one: when a quit takes longer than the test, the
    // home must stay until the app has ended.
    const quit = () => {
      const [oldApp, oldRun] = [app, run];
      app = run = undefined;
      quitting = quitting.then(async () => {
        await oldRun?.request.dispose();
        await oldApp?.close();
      });
      return quitting;
    };
    await use({
      writeHome: (bench, config = {}) => writeHome(home, bench, config),
      start: async () => {
        app = await launchApp(home);
        const main = await findMainWindow(app);
        const { origin } = new URL(main.url());
        const request = await playwright.request.newContext({ baseURL: origin });
        return (run = { app, main, origin, request });
      },
      quit,
      run: () => run,
    });
    await quit();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  },
});
