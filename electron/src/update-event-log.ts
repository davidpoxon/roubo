import fs from "node:fs";
import path from "node:path";

export const UPDATE_LOG_FILENAME = "updates.log";

/**
 * An event of the updater. A later part of the updater adds its own. `download`: Roubo asked
 * for the download of a build. `ready`: that download ended. `download-failed`: it failed, and
 * the line has no reason, because the one of the native updater can hold a path. `apply`: the
 * install of the build starts, or Roubo cancelled that install. `return`: the same for an
 * older build. `step`: a step of the state ran. `start-failed`: the server did not start.
 */
export type UpdateEvent =
  | "check"
  | "check-result"
  | "download"
  | "download-failed"
  | "ready"
  | "apply"
  | "return"
  | "step"
  | "start-failed";

/**
 * The log of the updater: one line of JSON for each event, in a file of its own, because
 * the log of the server holds only warnings and errors.
 *
 * Give it only words of Roubo, values of the feed, and the version and the build date of the
 * running build. The message of an error can hold a path, and so the name of the user: only
 * `start-failed` has one, with `~` in place of the home folder.
 */
export class UpdateEventLog {
  readonly #folder: string;

  /** `folder` is the folder `logs` of the state folder. */
  constructor(folder: string) {
    this.#folder = folder;
  }

  write(event: UpdateEvent, details: Record<string, string> = {}): void {
    const line = JSON.stringify({ at: new Date().toISOString(), event, ...details });
    try {
      fs.mkdirSync(this.#folder, { recursive: true });
      fs.appendFileSync(path.join(this.#folder, UPDATE_LOG_FILENAME), `${line}\n`);
    } catch {
      // The log helps to find a fault. A disk that is full must not stop the updater.
    }
  }
}
