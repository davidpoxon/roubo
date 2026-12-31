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
const INSTALLED = { version: "1.0.0", buildDate: "2026-01-01T00:00:00Z" };
const NEXT = { version: "1.0.1", buildDate: "2026-01-02T00:00:00Z" };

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

async function runScenario(name, builds) {
  const { offer, end, serverStopMs, installs, error } = scenarios[name];
  const folder = path.join(OUT, name);
  const bundle = path.join(folder, "install", APP_NAME);
  const eventsFile = path.join(folder, "events.jsonl");
  const readEvents = () =>
    fs
      .readFileSync(eventsFile, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

  forgetHarness();
  clone(builds.installed, bundle);
  const writeJson = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), JSON.stringify(value));
  };
  writeJson("user-data/updates.json", { recordFormat: 1, channel: CHANNEL, lastCheck: null });

  const feed = await serveFeed(builds[offer]);
  try {
    writeJson("plan.json", { feed: feed.url, end, serverStopMs });
    await runApp(bundle, folder);
    if (installs) {
      // The installer starts the app again, and that app reports its start and quits.
      const starts = () => readEvents().filter(({ event }) => event === "start");
      await waitFor("The start after the install", () => starts().length > 1);
    }
    await waitFor("The end of the installer", () => processesOf(bundle).length === 0);
  } finally {
    feed.close();
    killAll(bundle);
  }
  const events = readEvents();
  // A restart by the user, also after an install that failed.
  await runApp(bundle, folder);
  const restarted = readEvents().at(-1);

  const find = (event) => events.find((entry) => entry.event === event);
  const phases = events.filter(({ event }) => event === "state");
  const nativeError = find("native-error");
  const signature = verifySignature(bundle);
  const version = installs ? NEXT.version : INSTALLED.version;
  const installedVersion = readBundleVersion(bundle);

  const checks = [["the app got the whole zip", feed.sentZips() > 0, `${feed.sentZips()} time(s)`]];
  if (installs) {
    const held = find("will-quit");
    const install = find("quit-and-install");
    const heldMs = install && held ? install.at - held.at : NaN;
    checks.push(
      ["no error event", !nativeError, nativeError?.message ?? "none"],
      [
        "will-quit held the quit for the stop of the server",
        held?.held === true && heldMs >= serverStopMs - TIMER_SLACK_MS,
        `${heldMs} ms`,
      ],
      ["the install came after the stop of the server", find("server-stopped")?.at <= install?.at],
    );
  } else {
    const last = phases.at(-1);
    checks.push(
      [
        "an error event with the expected cause",
        nativeError !== undefined && new RegExp(error, "i").test(nativeError.message),
        nativeError?.message ?? "no error event",
      ],
      ["the phase is failed", last?.phase === "failed", last?.phase],
      ["no build was ready", !phases.some(({ ready }) => ready)],
    );
  }
  checks.push(
    [
      `the installed app has the version ${version}`,
      installedVersion === version,
      installedVersion,
    ],
    [
      `after a restart, the app that runs has the version ${version}`,
      restarted.event === "start" && restarted.version === version,
      restarted.version,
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
  const offers = new Set(names.map((name) => scenarios[name].offer));
  const folder = path.join(OUT, "builds");
  const builds = {
    installed: buildApp(path.join(folder, "installed"), { ...INSTALLED, identity }),
  };
  if (offers.has("next") || offers.has("changed-byte")) {
    const next = zipApp(buildApp(path.join(folder, "next"), { ...NEXT, identity }), NEXT);
    builds.next = next;
    builds["changed-byte"] = changeOneByte(next, path.join(folder, "changed-byte.zip"));
  }
  if (offers.has("other-identity")) {
    const other = makeOtherIdentity(path.join(OUT, "identity"));
    try {
      const app = buildApp(path.join(folder, "other"), { ...NEXT, identity: other.identity });
      builds["other-identity"] = zipApp(app, NEXT);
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
