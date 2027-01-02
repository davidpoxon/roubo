// The app that the harness installs and updates. It runs in Electron, in a signed bundle.
//
// It has no page and no server, but the updater, its store, its log, the quit pipeline and the
// runner of the state steps are the modules of Roubo, connected as in `electron/src/main.ts`.
// `build.mjs` compiles them into the folder `updater`. The steps are its own, and so is the
// state, which is in the folder of the scenario.
//
// With a `plan.json` it takes an update or a return, one time. With none, as after an install,
// it only reports its version and quits. Each event is a line of `events.jsonl`.

import { app, autoUpdater } from "electron";
import fs from "node:fs";
import path from "node:path";

import { QuitPipeline } from "./updater/shutdown.js";
import { openState, markGoodStart, returnStatement, runDowns } from "./updater/state-runner.js";
import { UpdateEventLog } from "./updater/update-event-log.js";
import { readRunningBuild, UpdateStore } from "./updater/update-store.js";
import { FEED_URL, UpdaterController } from "./updater/updater-controller.js";

// The folder of the scenario, which holds `install/Harness.app`. macOS starts the app again
// after an install with no argument and no variable of the harness, so the place tells it.
const bundle = path.resolve(process.execPath, "../../..");
const root = path.resolve(bundle, "../..");
const planFile = path.join(root, "plan.json");
const resources = path.join(import.meta.dirname, "resources");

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

const plan = takePlan();
const running = readRunningBuild(resources, app.getVersion());
const { stateFormat } = JSON.parse(
  fs.readFileSync(path.join(resources, "roubo-build.json"), "utf8"),
);
const roots = { roubo: path.join(root, "state") };
const updateLog = new UpdateEventLog(path.join(root, "logs"));
const log = (event, details) => updateLog.write(event, details);

/** Each step adds its number to the settings, and its `down` takes the number away. */
const changeSteps = (change) => (files) => {
  const settings = files.get("settings.json");
  return new Map([["settings.json", { ...settings, steps: change(settings.steps ?? []) }]]);
};
const steps = Array.from({ length: stateFormat }, (_, index) => {
  const to = index + 1;
  return {
    to,
    title: "the steps in the settings",
    root: "roubo",
    touches: ["settings.json"],
    up: changeSteps((numbers) => [...numbers, to]),
    down: changeSteps((numbers) => {
      if (plan?.failsStep) throw new Error("The step fails, as the plan says");
      return numbers.filter((number) => number !== to);
    }),
    drops: [],
  };
});

/** Delete the build that macOS is to install, as a cleaner of the disk could. */
function loseBuild() {
  const cache = path.join(app.getPath("home"), "Library/Caches/dev.roubo.install-harness.ShipIt");
  for (const name of fs.readdirSync(cache)) {
    if (name.startsWith("update.")) fs.rmSync(path.join(cache, name), { recursive: true });
  }
}

function startUpdater() {
  /** Roubo has one fixed address for its feed, so the harness changes it on the way out. */
  const local = (url) => url.replace(FEED_URL, plan.feed);

  /** The maintainer deletes the release. Roubo reads the feed, and deletes its download. */
  async function withdraw() {
    const isGone = new Promise((resolve) => autoUpdater.once("update-not-available", resolve));
    await fetch(`${plan.feed}/withdraw`);
    await updater.check();
    await isGone;
    await updater.cancelEnd();
  }

  let hasChosen = false;
  let hasEnded = false;
  /** Do what the user does when the state of the updater is the one that the plan names. */
  function onState({ phase, error, ready, wanted, targets }) {
    report("state", { phase, error, wanted: wanted?.version, ready: ready?.version });
    if (!plan || hasEnded) return;
    const { target, offers, isHeld, end } = plan;
    if (target && !hasChosen) {
      // With an offer, the return replaces an update that is ready.
      if (offers ? !ready : !targets.some(({ version }) => version === target)) return;
      hasChosen = true;
      setImmediate(() => updater.chooseTarget(target));
      return;
    }
    if (phase !== "failed" && phase !== (isHeld ? "downloading" : "ready")) return;
    hasEnded = true;
    setImmediate(async () => {
      if (isHeld) await fetch(`${plan.feed}/held`);
      if (plan.isWithdrawn) await withdraw();
      report("end", { by: end });
      if (end === "force-install") autoUpdater.quitAndInstall();
      else if (phase === "ready" && end === "apply") updater.applyNow();
      else app.quit();
    });
  }

  autoUpdater.on("error", ({ message, domain, code }) =>
    report("native-error", { message, domain, code }),
  );
  autoUpdater.on("update-downloaded", (_event, _notes, name) =>
    report("native-downloaded", { name }),
  );
  autoUpdater.on("update-not-available", () => report("native-not-available"));

  const updater = new UpdaterController({
    install: { isPackaged: app.isPackaged, platform: process.platform, arch: process.arch },
    running,
    store: new UpdateStore(() => app.getPath("userData")),
    log: updateLog,
    fetchFeed: (url, init) =>
      plan ? fetch(local(url), init) : Promise.reject(new Error("There is no feed")),
    nativeUpdater: {
      setFeedURL: (options) => autoUpdater.setFeedURL({ ...options, url: local(options.url) }),
      checkForUpdates: () => autoUpdater.checkForUpdates(),
      on: (event, listener) => autoUpdater.on(event, listener),
      removeListener: (event, listener) => autoUpdater.removeListener(event, listener),
    },
    loadReturnLosses: async () => (format) => returnStatement(stateFormat, format, steps),
    quit: () => app.quit(),
    onState,
  });

  /** In place of the server of Roubo: it needs `serverStopMs` to stop. */
  const server = {
    port: 0,
    shutdown: async () => {
      report("server-stop");
      await new Promise((resolve) => setTimeout(resolve, plan?.serverStopMs ?? 0));
      report("server-stopped");
    },
  };
  const quitPipeline = new QuitPipeline({
    getServer: () => server,
    timeoutMs: SERVER_STOP_LIMIT_MS,
    updater,
    runDowns: async (targetFormat) => {
      const result = runDowns({ roots, targetFormat, log, steps });
      report("downs", { result });
      return result;
    },
    quitAndInstall: () => {
      report("quit-and-install");
      if (plan?.losesBuild) loseBuild();
      autoUpdater.quitAndInstall();
    },
    relaunch: () => app.relaunch(),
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

// Not `await`: Electron is ready only after it has loaded this module.
void app.whenReady().then(() => {
  startUpdater();
  const { version, buildDate } = running;
  const { status } = openState({ roots, build: { version, buildDate }, log, steps });
  if (status === "ready") markGoodStart({ roots });
  report("start", { status });
  if (!plan) app.quit();
});
