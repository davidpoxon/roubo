import fs from "node:fs";
import path from "node:path";
import { BUILD_RECORD_FILENAME } from "@roubo/shared/build-record";
import {
  emptyStateFiles,
  markGoodStart,
  openState,
  type StateBuild,
  type StateLog,
} from "@roubo/shared/state-runner";
import { HEAD_FORMAT } from "@roubo/shared/state-steps/registry";
import { BuildRecordSchema } from "@roubo/shared/update-contracts";
import { getRouboDir } from "./state.js";

/** The state is not one that this server can start on. The message is for the user. */
export class StateNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StateNotReadyError";
  }
}

// The record in the app has only what is known before the app is packaged, so not the size
// and the digest of the download. `readBuildRecord` refuses such a record.
const RunningBuildSchema = BuildRecordSchema.pick({
  recordFormat: true,
  version: true,
  buildDate: true,
});

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

/** The version in the `package.json` of the app, or of the checkout. */
function packageVersion(folder: string): string {
  try {
    const { version } = readJson(path.join(folder, "package.json")) as { version?: unknown };
    if (typeof version === "string" && version !== "") return version;
  } catch {
    // The version only names the build in a message and in the format record.
  }
  return "unknown";
}

/**
 * The build that runs, for a server whose module is in `moduleDir`: `server/` or
 * `server/dist/` of a checkout, or `resources/server/dist/` of the packaged app. A release
 * has its build record in `resources/`. A build with no valid record has only its version,
 * and then the runner does not change the installed state.
 */
export function readServerBuild(moduleDir: string): StateBuild {
  const serverRoot = path.basename(moduleDir) === "dist" ? path.dirname(moduleDir) : moduleDir;
  const parent = path.dirname(serverRoot);
  if (path.basename(parent) !== "resources") return { version: packageVersion(parent) };
  try {
    const { version, buildDate } = RunningBuildSchema.parse(
      readJson(path.join(parent, BUILD_RECORD_FILENAME)),
    );
    return { version, buildDate };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`[state-open] ${BUILD_RECORD_FILENAME} is not valid`);
    }
  }
  return { version: packageVersion(path.dirname(parent)) };
}

const logStep: StateLog = (_event, { kind, step, result }) => {
  console.log(`State format: step ${step} (${kind}) ${result}`);
};

/**
 * Take the state of the server to the format of this build. Call it before a service reads
 * a state file, and before the watch of the state folder: the watch applies each later
 * write as a hand edit.
 *
 * Throws a `StateNotReadyError` when the server must not start on the state.
 */
export function openServerState(moduleDir: string): void {
  const folder = getRouboDir();
  const build = readServerBuild(moduleDir);
  const result = openState({ roots: { roubo: folder }, build, log: logStep });
  if (result.status === "newer") {
    const writer = result.writtenBy.version;
    throw new StateNotReadyError(
      `Roubo ${build.version} did not start. Roubo ${writer} wrote the state in ${folder}, in ` +
        `the format ${result.found}. This build reads formats up to ${HEAD_FORMAT}. No state ` +
        `file was changed. Start Roubo ${writer} or a later version.`,
    );
  }
  if (result.status === "failed") {
    throw new StateNotReadyError(
      `Roubo ${build.version} did not start. It could not update the state in ${folder} ` +
        `(step ${result.step}): ${result.reason}. Correct the cause and start it again.`,
    );
  }
  warnOfEmptyFiles(folder);
}

/** Only a warning, so a file that this cannot read does not stop the start. */
function warnOfEmptyFiles(folder: string): void {
  try {
    for (const file of emptyStateFiles({ roots: { roubo: folder } })) {
      console.warn(`[state-open] the state file ${file} is empty`);
    }
  } catch (err) {
    console.warn(
      "[state-open] not each state file could be checked for its content:",
      (err as Error).message,
    );
  }
}

/**
 * Delete the safety copy of the steps after a good start. A server that runs alone calls
 * this. For the server in the desktop app, only the main process knows when the start is good.
 */
export function endServerStateOpen(): void {
  try {
    markGoodStart({ roots: { roubo: getRouboDir() } });
  } catch (err) {
    console.warn(
      "[state-open] the safety copy of the state was not deleted:",
      (err as Error).message,
    );
  }
}
