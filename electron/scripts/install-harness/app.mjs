// The app that the harness installs and updates. It runs in Electron, in a signed bundle.
//
// It has no page and no server, but the updater, its store, its log and the quit pipeline are
// the modules of Roubo, connected as in `electron/src/main.ts`. `build.mjs` compiles them into
// the folder `updater`.
//
// With a `plan.json` it takes the update that the feed offers, one time. With none, as after an
// install, it only reports its version and quits. Each event is a line of `events.jsonl`.

import { app, autoUpdater } from "electron";
import fs from "node:fs";
import path from "node:path";

import { QuitPipeline } from "./updater/shutdown.js";
import { UpdateEventLog } from "./updater/update-event-log.js";
import { readRunningBuild, UpdateStore } from "./updater/update-store.js";
import { FEED_URL, UpdaterController } from "./updater/updater-controller.js";

// The folder of the scenario, which holds `install/Harness.app`. macOS starts the app again
// after an install with no argument and no variable of the harness, so the place tells it.
const bundle = path.resolve(process.execPath, "../../..");
const root = path.resolve(bundle, "../..");
const planFile = path.join(root, "plan.json");

/** As `SERVER_STOP_LIMIT_MS` of `main.ts`. */
const SERVER_STOP_LIMIT_MS = 20_000;

function report(event, details = {}) {
  const line = { at: Date.now(), pid: process.pid, version: app.getVersion(), event, ...details };
  fs.appendFileSync(path.join(root, "events.jsonl"), `${JSON.stringify(line)}\n`);
}

function takePlan() {
  if (!fs.existsSync(planFile)) return null;
  const plan = JSON.parse(fs.readFileSync(planFile, "utf8"));
  // The app that starts after the install must not run the plan again.
  fs.rmSync(planFile);
  return plan;
}

function runUpdate({ feed, end, serverStopMs }) {
  /** Roubo has one fixed address for its feed, so the harness changes it on the way out. */
  const local = (url) => url.replace(FEED_URL, feed);

  let hasEnded = false;
  /** Do what the user does when the update is ready, or has failed. */
  function onState({ phase, error, ready }) {
    report("state", { phase, error, ready: ready?.version });
    if (hasEnded || (phase !== "ready" && phase !== "failed")) return;
    hasEnded = true;
    setImmediate(() => {
      report("end", { by: end });
      if (phase === "ready" && end === "apply") updater.applyNow();
      else app.quit();
    });
  }

  autoUpdater.on("error", ({ message, domain, code }) =>
    report("native-error", { message, domain, code }),
  );
  autoUpdater.on("update-downloaded", (_event, _notes, name) =>
    report("native-downloaded", { name }),
  );

  const updateLog = new UpdateEventLog(path.join(root, "logs"));
  const updater = new UpdaterController({
    install: { isPackaged: app.isPackaged, platform: process.platform, arch: process.arch },
    running: readRunningBuild(path.join(import.meta.dirname, "resources"), app.getVersion()),
    store: new UpdateStore(() => app.getPath("userData")),
    log: updateLog,
    fetchFeed: (url, init) => fetch(local(url), init),
    nativeUpdater: {
      setFeedURL: (options) => autoUpdater.setFeedURL({ ...options, url: local(options.url) }),
      checkForUpdates: () => autoUpdater.checkForUpdates(),
      on: (event, listener) => autoUpdater.on(event, listener),
    },
    quit: () => app.quit(),
    onState,
  });

  /** In place of the server of Roubo: it needs `serverStopMs` to stop. */
  const server = {
    port: 0,
    shutdown: async () => {
      report("server-stop");
      await new Promise((resolve) => setTimeout(resolve, serverStopMs));
      report("server-stopped");
    },
  };
  const quitPipeline = new QuitPipeline({
    getServer: () => server,
    timeoutMs: SERVER_STOP_LIMIT_MS,
    hasReadyBuild: () => updater.getState().ready !== undefined,
    quitAndInstall: () => {
      const { ready } = updater.getState();
      if (ready) updateLog.write("apply", { version: ready.version });
      report("quit-and-install");
      autoUpdater.quitAndInstall();
    },
    quit: () => app.quit(),
  });
  autoUpdater.on("error", () => quitPipeline.onUpdaterError());
  app.on("will-quit", (event) => {
    updater.stop();
    quitPipeline.onWillQuit(event);
    report("will-quit", { held: event.defaultPrevented });
  });

  updater.start();
}

// With the keychain of the user, macOS could ask for a password.
app.commandLine.appendSwitch("use-mock-keychain");
app.setPath("userData", path.join(root, "user-data"));

const plan = takePlan();
// Not `await`: Electron is ready only after it has loaded this module.
void app.whenReady().then(() => {
  report("start");
  if (plan) runUpdate(plan);
  else app.quit();
});
