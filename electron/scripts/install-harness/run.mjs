#!/usr/bin/env node
// InstallHarness: installs updates with the real updater of macOS and the real updater code of
// Roubo. No CI job can run this, because it needs a Mac with Apple silicon and a signing
// identity. Run it from the root of the repository, after `npm ci`:
//
//   node electron/scripts/install-harness/run.mjs <scenario>... [--identity <name or hash>]
//
// The scenarios are in `scenarios.json`, and `all` runs each one. Without --identity, the
// harness signs with the first valid identity of your keychains, such as an "Apple
// Development" one. It ends with the exit code 0 when each scenario has the result PASS.
//
// Each scenario installs a small signed app, `Harness.app`, in its folder below
// `electron/out/install-harness`, and offers it a build in a local feed. That folder keeps the
// installed app and its events until the next run. The harness uses no file of Roubo and
// does not touch an installed Roubo.
//
// macOS also keeps files for `dev.roubo.install-harness` in `~/Library`, and a launchd job. The
// harness removes them after each scenario. When you stop it before that, the next run does.
// Do not start two runs at the same time, also not from two checkouts: they share those places.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  APP_NAME,
  buildApp,
  BUNDLE_ID,
  changeOneByte,
  clone,
  EXECUTABLE,
  findIdentity,
  makeOtherIdentity,
  readBundleVersion,
  verifySignature,
  zipApp,
} from "./build.mjs";
import { CHANNEL, serveFeed } from "./feed.mjs";
import scenarios from "./scenarios.json" with { type: "json" };

const OUT = path.resolve(import.meta.dirname, "../../out/install-harness");
const BUILDS = {
  earlier: { version: "0.9.0", buildDate: "2025-12-31T00:00:00Z", stateFormat: 1 },
  installed: { version: "1.0.0", buildDate: "2026-01-01T00:00:00Z", stateFormat: 2 },
  next: { version: "1.0.1", buildDate: "2026-01-02T00:00:00Z", stateFormat: 3 },
};

/** How long the app has for a download and a quit, and macOS for an install. */
const LIMIT_MS = 120_000;
const POLL_MS = 250;
/** A timer can end a little early. */
const TIMER_SLACK_MS = 10;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(what, condition) {
  const end = Date.now() + LIMIT_MS;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`${what}: not within ${LIMIT_MS / 1000} seconds`);
    await delay(POLL_MS);
  }
}

/** The processes that run from the installed bundle: the app, its helpers and the installer. */
function processesOf(bundle) {
  return execFileSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" })
    .split("\n")
    .map((line) => /^\s*(\d+) (.*)$/.exec(line))
    .filter((match) => match?.[2].startsWith(`${bundle}/`))
    .map((match) => Number(match[1]));
}

/** End what still runs from the installed bundle after a limit. */
function killAll(bundle) {
  for (const pid of processesOf(bundle)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It ended in the meantime.
    }
  }
}

/** Delete what macOS keeps for the harness outside its folder. Each name has its identifier. */
function forgetHarness() {
  const removals = [
    ["/bin/launchctl", "remove", `${BUNDLE_ID}.ShipIt`],
    // macOS writes the preferences some seconds after the app ended, unless it forgets them.
    ["/usr/bin/defaults", "delete", BUNDLE_ID],
  ];
  for (const [command, ...args] of removals) {
    try {
      execFileSync(command, args, { stdio: "ignore" });
    } catch {
      // There is nothing to remove.
    }
  }
  const library = path.join(os.homedir(), "Library");
  for (const folder of ["Caches", "HTTPStorages", "Preferences", "Preferences/ByHost"]) {
    const place = path.join(library, folder);
    if (!fs.existsSync(place)) continue;
    for (const name of fs.readdirSync(place)) {
      if (name !== BUNDLE_ID && !name.startsWith(`${BUNDLE_ID}.`)) continue;
      fs.rmSync(path.join(place, name), { recursive: true, force: true });
    }
  }
}

/** Run the installed app until it ends. */
async function runApp(bundle, folder) {
  const output = fs.openSync(path.join(folder, "app.log"), "a");
  const child = spawn(path.join(bundle, EXECUTABLE), [], { stdio: ["ignore", output, output] });
  fs.closeSync(output);
  let failure = null;
  child.once("error", (error) => (failure = error));
  try {
    await waitFor(
      "The end of the app",
      () => failure || child.exitCode !== null || child.signalCode,
    );
    if (failure) throw failure;
  } finally {
    child.kill("SIGKILL");
  }
}

/** Install the first build in a new folder, and run each part of the scenario on it. */
async function runScenario(name, builds) {
  const folder = path.join(OUT, name);
  const writeJson = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), JSON.stringify(value));
  };
  forgetHarness();
  clone(builds.installed.bundle, path.join(folder, "install", APP_NAME));
  writeJson("user-data/updates.json", { recordFormat: 1, channel: CHANNEL, lastCheck: null });
  writeJson("state/settings.json", { theme: "dark" });

  const checks = [];
  let before = BUILDS.installed;
  for (const run of scenarios[name].runs) {
    checks.push(...(await runPart(folder, { ...run, before, writeJson }, builds)));
    before = BUILDS[run.result.version];
  }
  return checks;
}

/** One start of the installed app, up to the next start by the user. */
async function runPart(folder, run, builds) {
  const { offer, target, feed: kind, end, result, before, writeJson } = run;
  const { serverStopMs = 0, losesBuild = false, failsStep = false } = run;
  const bundle = path.join(folder, "install", APP_NAME);
  const readText = (file) => fs.readFileSync(path.join(folder, file), "utf8");
  const readJson = (file) => JSON.parse(readText(file));
  const readLines = (file) =>
    fs.existsSync(path.join(folder, file))
      ? readText(file)
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  // The events and the log of an earlier part are not of this one.
  const [oldEvents, oldLines] = ["events.jsonl", "logs/updates.log"].map(
    (file) => readLines(file).length,
  );
  const readEvents = () => readLines("events.jsonl").slice(oldEvents);

  const targetVersion = target && BUILDS[target].version;
  const isHeld = kind === "holds-target" || kind === "withdraws-download";
  const isWithdrawn = kind === "withdraws-ready" || kind === "withdraws-download";
  const feed = await serveFeed(
    [offer, target].filter(Boolean).map((each) => builds[each]),
    {
      held: isHeld ? BUILDS[target ?? offer].version : undefined,
      missing: kind === "lacks-target" ? targetVersion : undefined,
    },
  );
  try {
    writeJson("plan.json", {
      feed: feed.url,
      offers: offer !== undefined,
      target: targetVersion,
      isHeld,
      isWithdrawn,
      end,
      serverStopMs,
      losesBuild,
      failsStep,
    });
    await runApp(bundle, folder);
    if (result.starts) {
      // The installer or Roubo starts the app again, and that app reports its start and quits.
      const starts = () => readEvents().filter(({ event }) => event === "start");
      await waitFor("The start after the quit", () => starts().length > 1);
    }
    await waitFor("The end of the installer", () => processesOf(bundle).length === 0);
  } finally {
    feed.close();
    killAll(bundle);
  }
  const events = readEvents();
  // A restart by the user, also after an install that failed.
  await runApp(bundle, folder);
  const restarted = readEvents()
    .filter(({ event }) => event === "start")
    .at(-1);

  const find = (event) => events.find((entry) => entry.event === event);
  const phases = events.filter(({ event }) => event === "state");
  const nativeError = find("native-error");
  const install = find("quit-and-install");
  const stopped = find("server-stopped");
  const log = readLines("logs/updates.log").slice(oldLines);
  const signature = verifySignature(bundle);
  const wanted = BUILDS[result.version];
  const installedVersion = readBundleVersion(bundle);
  const hasInstalled = wanted !== before;

  const checks = [["the app got the whole zip", feed.sentZips() > 0, `${feed.sentZips()} time(s)`]];
  if (hasInstalled) {
    const held = find("will-quit");
    const heldMs = install && held ? install.at - held.at : NaN;
    checks.push(
      ["no error event", !nativeError, nativeError?.message ?? "none"],
      [
        "will-quit held the quit for the stop of the server",
        held?.held === true && heldMs >= serverStopMs - TIMER_SLACK_MS,
        `${heldMs} ms`,
      ],
      ["the install came after the stop of the server", stopped?.at <= install?.at],
    );
  }
  if (result.isReturn) {
    const format = BUILDS[target].stateFormat;
    const downs = log.filter((line) => line.event === "step" && line.kind === "down");
    const returns = log.filter(({ event }) => event === "return");
    const ran = find("downs");
    checks.push(
      [
        "the down steps ran after the stop of the server and before the install",
        stopped?.at <= ran?.at && ran?.at <= install?.at && ran?.result.status === "ready",
      ],
      [
        "updates.log has one line for the return and one for each down step",
        returns.length === 1 && downs.length === before.stateFormat - format,
        `${returns.length} and ${downs.length}`,
      ],
    );
  }
  if (result.error) {
    const last = phases.at(-1);
    checks.push(
      [
        "an error event with the expected cause",
        nativeError !== undefined && new RegExp(result.error, "i").test(nativeError.message),
        nativeError?.message ?? "no error event",
      ],
      ["the phase is failed", last?.phase === "failed", last?.phase],
      ["no build was ready", !phases.some(({ ready }) => ready)],
    );
  }
  if (isWithdrawn) {
    checks.push(
      ["the native updater confirmed the cancel", find("native-not-available") !== undefined],
      ["no install started", !install],
      ["no build was ready at the end", !phases.at(-1)?.ready],
      [
        "updates.log has the deletion with its reason",
        log.some(({ result: end, reason }) => end === "cancelled" && reason === "feed"),
      ],
    );
  } else if (kind) {
    checks.push([
      "the ready update was gone before the end",
      phases.some(({ ready }) => ready) && !phases.at(-1)?.ready,
    ]);
  }
  if (failsStep) {
    checks.push(
      ["the native updater confirmed the cancel", find("native-not-available") !== undefined],
      ["no install started", !install],
    );
  }
  const { failedReturn } = readJson("user-data/updates.json");
  const failedVersion = result.fails ? targetVersion : undefined;
  const { format } = readJson("state/state-format.json");
  const settings = readJson("state/settings.json");
  checks.push(
    [
      `the record names ${failedVersion ?? "no version"} as a return that did not take place`,
      failedReturn?.version === failedVersion,
      failedReturn?.version,
    ],
    [
      `the installed app has the version ${wanted.version}`,
      installedVersion === wanted.version,
      installedVersion,
    ],
    [
      `after a restart, the app that runs has the version ${wanted.version}`,
      restarted.version === wanted.version && restarted.status === "ready",
      `${restarted.version}, ${restarted.status}`,
    ],
    [
      `the state has the format ${wanted.stateFormat}`,
      format === wanted.stateFormat &&
        settings.theme === "dark" &&
        settings.steps.length === wanted.stateFormat,
      `${format}, with the steps ${settings.steps}`,
    ],
    [
      "codesign --verify --deep --strict has the exit code 0",
      signature.code === 0,
      signature.message,
    ],
  );
  return checks;
}

/** Build only what the scenarios need. */
function makeBuilds(names, identity) {
  const runs = names.flatMap((name) => scenarios[name].runs);
  const needed = new Set(runs.flatMap(({ offer, target }) => [offer, target]));
  if (needed.has("changed-byte")) needed.add("next");
  const folder = path.join(OUT, "builds");
  const builds = {};
  for (const [name, build] of Object.entries(BUILDS)) {
    if (name !== "installed" && !needed.has(name)) continue;
    const bundle = buildApp(path.join(folder, name), { ...build, identity });
    builds[name] = { bundle, ...(needed.has(name) && zipApp(bundle, build)) };
  }
  if (needed.has("changed-byte")) {
    builds["changed-byte"] = changeOneByte(builds.next, path.join(folder, "changed-byte.zip"));
  }
  if (needed.has("other-identity")) {
    const other = makeOtherIdentity(path.join(OUT, "identity"));
    try {
      const app = buildApp(path.join(folder, "other"), {
        ...BUILDS.next,
        identity: other.identity,
      });
      builds["other-identity"] = zipApp(app, BUILDS.next);
    } finally {
      other.remove();
    }
  }
  return builds;
}

function stop(message) {
  console.error(message);
  process.exit(2);
}

function readArguments() {
  try {
    return parseArgs({ allowPositionals: true, options: { identity: { type: "string" } } });
  } catch (error) {
    return stop(error.message);
  }
}

const { values, positionals } = readArguments();
const names = positionals.includes("all") ? Object.keys(scenarios) : [...new Set(positionals)];
const unknown = names.find((name) => !Object.hasOwn(scenarios, name));
if (names.length === 0 || unknown !== undefined) {
  const list = Object.entries(scenarios).map(([name, { about }]) => `  ${name}: ${about}`);
  stop(
    [
      unknown === undefined ? "Name a scenario, or all." : `There is no scenario ${unknown}.`,
      ...list,
    ].join("\n"),
  );
}
if (process.platform !== "darwin" || process.arch !== "arm64") {
  stop("The harness needs a Mac with Apple silicon, because Roubo updates itself only there.");
}
const identity = findIdentity(values.identity);
if (!identity) {
  stop("No valid signing identity. See: security find-identity -v -p codesigning");
}

console.log(`Signing the builds with ${identity.name}`);
fs.rmSync(OUT, { recursive: true, force: true });
const builds = makeBuilds(names, identity);

const failed = [];
for (const name of names) {
  console.log(`\n${name}: ${scenarios[name].about}`);
  let passed = false;
  try {
    const checks = await runScenario(name, builds);
    for (const [what, ok, detail] of checks) {
      console.log(`  ${ok ? "ok  " : "FAIL"} ${what}${detail ? ` (${detail})` : ""}`);
    }
    passed = checks.every(([, ok]) => ok);
  } catch (error) {
    console.log(`  FAIL ${error.message}`);
  } finally {
    forgetHarness();
  }
  console.log(`${passed ? "PASS" : "FAIL"} ${name}`);
  console.log(`  The installed app and its events: ${path.join(OUT, name)}`);
  if (!passed) failed.push(name);
}
process.exitCode = failed.length === 0 ? 0 : 1;
